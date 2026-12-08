import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Monitor, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { getAccountSessions, getMfaStatus, revokeAccountSession, revokeMfaSessions, type AccountSession } from "../../api/auth";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { usePageLoading } from "../../components/ui/PageLoadingBoundary";
import { formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { useAuth } from "../auth/AuthProvider";

const sessionsPerPage = 5;

type SessionGroup = { key: string; sessions: AccountSession[]; isCurrent: boolean };

function groupSessions(sessions: AccountSession[]) {
  const groups = new Map<string, SessionGroup>();
  for (const session of sessions) {
    // An IP alone can be shared by different devices. Incomplete rows stay separate.
    const key = session.ip_address && session.user_agent
      ? JSON.stringify([session.ip_address, session.user_agent]) : session.id;
    const group = groups.get(key);
    if (group) {
      group.sessions.push(session);
      group.isCurrent ||= session.is_current;
    } else {
      groups.set(key, { key, sessions: [session], isCurrent: session.is_current });
    }
  }
  return Array.from(groups.values());
}

function deviceName(agent: string, fallback: string) {
  const browser = /Edg\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Firefox\/|FxiOS\//.test(agent) ? "Firefox" : /Chrome\/|CriOS\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "";
  const system = /Android/.test(agent) ? "Android" : /iPhone|iPad/.test(agent) ? "iOS" : /Windows/.test(agent) ? "Windows" : /Macintosh/.test(agent) ? "macOS" : /Linux/.test(agent) ? "Linux" : "";
  return [browser, system].filter(Boolean).join(" · ") || fallback;
}

export function ActiveSessions() {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const client = useQueryClient();
  const sessions = useQuery({ queryKey: ["account-sessions", user?.id], queryFn: getAccountSessions, enabled: Boolean(user?.id), refetchInterval: 60_000 });
  usePageLoading(sessions.isLoading);
  const mfa = useQuery({ queryKey: ["mfa-status"], queryFn: getMfaStatus });
  const [target, setTarget] = useState<SessionGroup | "others" | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [code, setCode] = useState("");
  const [requestedPage, setRequestedPage] = useState(1);
  const rows = sessions.data?.sessions || [];
  const groups = groupSessions(rows);
  const totalPages = Math.max(1, Math.ceil(groups.length / sessionsPerPage));
  const page = Math.min(requestedPage, totalPages);
  const visible = groups.slice((page - 1) * sessionsPerPage, page * sessionsPerPage);
  useEffect(() => {
    if (sessions.isSuccess && requestedPage !== page) setRequestedPage(page);
  }, [sessions.isSuccess, requestedPage, page]);
  const mutation = useMutation({
    mutationFn: async () => {
      if (target === "others") await revokeMfaSessions(code);
      else if (target) await revokeAccountSession(selectedSessionId, code);
    },
    onSuccess: async () => {
      await Promise.all([client.invalidateQueries({ queryKey: ["account-sessions"] }), client.invalidateQueries({ queryKey: ["mfa-status"] })]);
      setTarget(null); setCode("");
    },
  });
  const others = rows.filter(session => !session.is_current).length + (sessions.data?.legacy_count || 0);
  function open(group: SessionGroup | "others") {
    mutation.reset();
    setCode("");
    setTarget(group);
    setSelectedSessionId(group === "others" ? "" : group.sessions[0].id);
  }
  return <section className="mt-2 border-t border-platforma-border pt-4" aria-labelledby="active-sessions-title">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h3 id="active-sessions-title" className="text-sm font-semibold">{t("account.sessionsTitle")}</h3>
      {others > 0 ? <Button size="sm" variant="ghost" onClick={() => open("others")}>{t("account.sessionsEndOthers")}</Button> : null}
    </div>
    {sessions.isLoading ? <LoadingState /> : sessions.error ? <ErrorState error={sessions.error} message={getApiErrorMessage(sessions.error)} action={<Button size="sm" variant="secondary" onClick={() => void sessions.refetch()}>{t("common.retry")}</Button>} /> : !sessions.data?.available ? <p className="py-2 text-sm text-platforma-subtle">{t("account.sessionsUnavailable")}</p> : <div className="divide-y divide-platforma-border">
      {visible.map(group => {
        const session = group.sessions[0];
        const name = deviceName(session.user_agent, t("account.sessionsUnknown"));
        return <div key={group.key} className="flex items-center justify-between gap-3 py-3" data-testid="account-session">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-platforma-bg text-platforma-subtle" aria-hidden="true">{/Android|iPhone|iPad/.test(session.user_agent) ? <Smartphone size={19} /> : <Monitor size={19} />}</span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="text-sm font-medium">{name}</span>{group.isCurrent ? <span className="rounded-full bg-[var(--platforma-success-soft)] px-2 py-0.5 text-xs font-medium text-platforma-success">{t("account.sessionsCurrent")}</span> : null}</div>
              <p className="mt-1 text-xs text-platforma-subtle">{t("account.sessionsLastSeen")}: {formatDateTime(session.last_seen_at, user?.preferences?.timezone, false, language)}</p>
              {session.ip_address ? <p className="mt-0.5 break-all text-xs text-platforma-subtle">IP: {session.ip_address}</p> : null}
            </div>
          </div>
          {!group.isCurrent ? <Button size="sm" variant="ghost" className="shrink-0" aria-label={`${t("account.sessionsEnd")} ${name}`} onClick={() => open(group)}>{t("account.sessionsEnd")}</Button> : null}
        </div>;
      })}
      {totalPages > 1 && <nav aria-label={t("account.sessionsTitle")} className="flex justify-end py-2">
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={page === 1} onClick={() => setRequestedPage(page - 1)} aria-label={t("pagination.previous")}><ChevronLeft size={18} aria-hidden="true" /></Button>
          <span aria-live="polite" aria-current="page" className="whitespace-nowrap text-sm tabular-nums text-platforma-subtle">{t("pagination.currentPage", { page, pages: totalPages })}</span>
          <Button type="button" variant="ghost" size="sm" disabled={page === totalPages} onClick={() => setRequestedPage(page + 1)} aria-label={t("pagination.next")}><ChevronRight size={18} aria-hidden="true" /></Button>
        </div>
      </nav>}
    </div>}
    <Modal title={t(target === "others" ? "account.sessionsEndOthers" : "account.sessionsEnd")} open={target !== null} onClose={() => { if (!mutation.isPending) { setTarget(null); setCode(""); } }} size="sm">
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); mutation.mutate(); }}>
        {target && target !== "others" && <>
          <p className="text-sm font-semibold">{deviceName(target.sessions[0].user_agent, t("account.sessionsUnknown"))}</p>
          {target.sessions.length > 1 && <Select label={t("account.sessionsSelect")} value={selectedSessionId} disabled={mutation.isPending}
            options={target.sessions.map(session => ({
              value: session.id,
              label: formatDateTime(session.created_at, user?.preferences?.timezone, true, language),
            }))}
            onChange={event => setSelectedSessionId(event.target.value)} />}
        </>}
        <p className="text-sm text-platforma-subtle">{t(target === "others" ? "account.sessionsConfirmOthers" : "account.sessionsConfirmOne")}</p>
        {mfa.isLoading ? <LoadingState /> : mfa.error ? <ErrorState error={mfa.error} message={getApiErrorMessage(mfa.error)} action={<Button type="button" variant="secondary" onClick={() => void mfa.refetch()}>{t("common.retry")}</Button>} /> : mfa.data?.enabled ? <Input label={t("mfa.codeLabel")} autoComplete="one-time-code" value={code} onChange={event => setCode(event.target.value)} required disabled={mutation.isPending} /> : null}
        {mutation.error ? <ErrorState error={mutation.error} message={getApiErrorMessage(mutation.error)} /> : null}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" disabled={mutation.isPending} onClick={() => { setTarget(null); setCode(""); }}>{t("common.cancel")}</Button><Button type="submit" variant="warning" disabled={mfa.isLoading || Boolean(mfa.error)} isLoading={mutation.isPending}>{t("account.sessionsEnd")}</Button></div>
      </form>
    </Modal>
  </section>;
}
