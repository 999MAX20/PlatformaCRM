import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { aiConversationsApi, type AgentTurn, type FormyChoice, type VoiceCardReference } from "../../api/aiConversations";
import type { Id } from "../../types";
import { apiClient } from "../../api/client";
import { isAxiosError } from "axios";

export function useVoiceConversation(userId: Id, businessId: Id, initialConversation?: string) {
  const storageKey = `voice-thread:v2:${userId}:${businessId}`;
  const [selected, setSelected] = useState(() => { if (initialConversation !== undefined) return initialConversation; try { return sessionStorage.getItem(storageKey) || ""; } catch { return ""; } });
  useEffect(() => {
    if (initialConversation === undefined) return;
    try { if (initialConversation) sessionStorage.setItem(storageKey, initialConversation); else sessionStorage.removeItem(storageKey); } catch { /* Session storage is optional. */ }
  }, [initialConversation, storageKey]);
  const selectedRef = useRef(selected);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const client = useQueryClient();
  const [accessRevision, setAccessRevision] = useState(0);
  useEffect(() => {
    // Only exchange an invalidation signal between tabs. Never broadcast data or tokens.
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(storageKey) : undefined;
    let listening = true;
    function purge() {
      if (!listening) return;
      setAccessRevision(value => value + 1);
      for (const name of ["voice-conversation", "voice-history"]) {
        const filter = { queryKey: [name, userId, businessId] };
        void client.cancelQueries(filter);
        void client.resetQueries(filter);
      }
    }
    if (channel) channel.onmessage = event => { if (event.data === "invalidate") purge(); };
    const intercept = apiClient.interceptors.response.use(undefined, (error: unknown) => {
      const url = isAxiosError(error) && error.config?.url;
      if (listening && url && isAxiosError(error) && [403, 404].includes(error.response?.status ?? 0)
          && /^\/api\/(inbox|clients|appointments|tasks|crm|leads|deals|payments|procurement|medical|ai\/conversations)\//.test(url)
          // The independent allergy-test panel can be forbidden on an otherwise
          // accessible completed visit. It isn't a Formy data source.
          && !/^\/api\/medical\/patients\/allergy-probes\/(?:\?|$)/.test(url)
          && !/^\/api\/ai\/conversations\/(?:[^/?]+\/)?(?:\?|$)/.test(url)) {
        purge();
        channel?.postMessage("invalidate");
      }
      return Promise.reject(error);
    });
    return () => { listening = false; channel?.close(); apiClient.interceptors.response.eject(intercept); };
  }, [businessId, userId, client, storageKey]);
  const history = useQuery({ queryKey: ["voice-conversation", userId, businessId, selected], enabled: Boolean(selected), retry: false,
    refetchOnWindowFocus: "always", refetchOnReconnect: "always",
    queryFn: async ({ signal }) => {
      const page = await aiConversationsApi.get(selected, undefined, signal);
      if (page.conversation.business !== businessId || page.conversation.kind !== "voice" || page.conversation.agent !== null) throw new Error("voice_context_unavailable");
      return page;
    }, refetchInterval: query => {
      const rows = query.state.data?.turns;
      if (["preparing", "executing"].includes(rows?.at(-1)?.status || "")) return 1200;
      // Re-authorize displayed sources even if the stream is unavailable.
      return rows?.some(turn => !turn.redacted && (turn.sources.length || turn.actions.length ||
        turn.callback_workflow || turn.shift_handoff || turn.schedule || turn.visit_report)) ? 5000 : false;
    } });
  const turns = history.isError ? [] : history.data?.turns || [];
  const latest = turns.at(-1);
  const refreshedTurn = useRef<string>("");
  useEffect(() => {
    if (!latest || latest.status !== "completed" || !latest.actions.some(action => action.status === "executed")) return;
    const key = `${selected}:${latest.id}:${latest.updated_at}`;
    if (refreshedTurn.current === key) return;
    refreshedTurn.current = key;
    const executed = latest.actions.filter(action => action.status === "executed");
    const appointments = executed.filter(action => action.output_json.entity === "appointments");
    const tasks = executed.filter(action => action.output_json.entity === "tasks");
    void Promise.all([
      ...["clients", "tasks", "appointments", "calendar", "records", "visit-plans", "voice-history", "activity-events", "notifications"].map(name => client.invalidateQueries({ queryKey: [name] })),
      ...appointments.map(action => client.invalidateQueries({ queryKey: ["crm-card", "appointment", action.output_json.entity_id, businessId, userId] })),
      ...tasks.flatMap(action => ["task", "task-activity"].map(name =>
        client.invalidateQueries({ queryKey: [name, businessId, action.output_json.entity_id] }))),
    ]);
  }, [latest, selected, client, businessId, userId]);
  const request = useRef<{ message: string; context: string; key: string } | null>(null);
  const retryKeys = useRef(new Map<Id, string>());
  const refresh = () => Promise.all(["voice-conversation", "voice-history"].map(name => client.invalidateQueries({ queryKey: [name, userId, businessId] })));
  function select(id: string) {
    selectedRef.current = id;
    try { if (id) sessionStorage.setItem(storageKey, id); else sessionStorage.removeItem(storageKey); } catch { /* Private history remains available on the server. */ }
    if (alive.current) setSelected(id);
  }
  const send = useMutation({ mutationFn: async ({ message, currentEntity, currentBranch, choice }: { message: string; currentBranch?: number; currentEntity?: VoiceCardReference; choice?: FormyChoice }) => {
    let id = selectedRef.current;
    if (!id) {
      id = (await aiConversationsApi.create({ business: businessId, kind: "voice", mode: "work" })).id;
      select(id);
      if (!alive.current) return;
    }
    const context = JSON.stringify({ currentEntity, currentBranch, choice });
    if (request.current?.message !== message || request.current?.context !== context) request.current = { message, context, key: crypto.randomUUID() };
    const turn = await aiConversationsApi.send(id, { message, idempotency_key: request.current.key, mode: "work", origin: "voice", execution: "direct", current_entity: currentEntity, current_branch: currentBranch, clarification_choice: choice });
    request.current = null;
    return { id, turnId: turn.id, presentation: turn.presentation };
  }, onSettled: refresh });
  const action = useMutation({ mutationFn: async ({ kind, turn }: { kind: "confirm" | "cancel" | "retry"; turn: AgentTurn }) => {
    if (kind === "cancel") return aiConversationsApi.cancel(selected, turn.id);
    if (kind === "retry") {
      const retryKey = retryKeys.current.get(turn.id) || crypto.randomUUID(); retryKeys.current.set(turn.id, retryKey);
      return aiConversationsApi.retry(selected, turn.id, retryKey);
    }
    if (!history.data || history.isError) throw new Error("voice_context_unavailable");
    return aiConversationsApi.confirm(selected, turn.id, history.data.conversation.revision,
      turn.actions.filter(item => item.status === "suggested").map(item => ({ id: item.id, fingerprint: item.fingerprint })));
  }, onSuccess: async (_, variables) => {
    retryKeys.current.delete(variables.turn.id);
    await Promise.all(["clients", "tasks", "appointments", "calendar", "records", "visit-plans", "voice-history", "activity-events", "notifications"].map(name => client.invalidateQueries({ queryKey: [name] })));
  }, onSettled: refresh });
  return { history, turns, latest, send, action, selected, accessRevision,
    busy: send.isPending || action.isPending || ["preparing", "executing"].includes(latest?.status || ""),
    newConversation: () => { select(""); request.current = null; send.reset(); action.reset(); } };
}
