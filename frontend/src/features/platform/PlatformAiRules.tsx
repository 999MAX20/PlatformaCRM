import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { normalizeAppError } from "../../api/appError";
import { issueMfaStepUp } from "../../api/auth";
import { platformAiApi, policyFields, type PolicyField, type RulesInput, type RulesSnapshot } from "../../api/platformAi";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { platformDate, PlatformLoadError } from "./PlatformData";

const key = ["platform-ai-rules"];

function RulesForm({ snapshot, reload }: { snapshot: RulesSnapshot; reload: () => Promise<boolean> }) {
  const { t, language } = useI18n();
  const queryClient = useQueryClient();
  const [changes, setChanges] = useState<Partial<Record<PolicyField, boolean>>>({});
  const [mfa, setMfa] = useState("");
  const [editRevision, setEditRevision] = useState<number | null>(null);
  const save = useMutation({
    mutationFn: async (values: RulesInput) => {
      const { step_up_token } = await issueMfaStepUp(mfa);
      return platformAiApi.save(values, step_up_token);
    },
    onSuccess: next => {
      setChanges({});
      setEditRevision(null);
      queryClient.setQueryData(key, next);
    },
    onSettled: () => setMfa(""),
  });
  const { history, ...saved } = snapshot;
  const draft = { ...saved, ...changes, revision: editRevision ?? saved.revision };
  const dirty = policyFields.some(field => draft[field] !== saved[field]);
  const error = save.error ? normalizeAppError(save.error) : null;

  async function reloadRules() {
    if (await reload()) {
      setChanges({});
      setEditRevision(null);
      save.reset();
    }
  }

  return <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
    <Card padding="md">
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        if (dirty && mfa.trim() && !save.isPending && error?.category !== "conflict") save.mutate(draft);
      }}>
        <div><h2 className="text-lg font-semibold">{t("platformAi.rules")}</h2>
          <p className="mt-1 text-sm text-platforma-subtle">{t("platformAi.rulesHelp")}</p></div>
        <fieldset disabled={save.isPending} className="divide-y divide-platforma-border">
          {policyFields.map(field => <label key={field} className="flex min-h-11 cursor-pointer items-start gap-3 py-3 text-sm">
            <input type="checkbox" className="platforma-focus-ring mt-1 h-4 w-4 shrink-0 accent-brand-700"
              checked={draft[field]} onChange={event => {
                setEditRevision(current => current ?? saved.revision);
                setChanges({ ...changes, [field]: event.target.checked });
                if (error?.category !== "conflict") save.reset();
              }} />
            <span><span className="block font-semibold">{t(`platformAi.${field}`)}</span>
              <span className="text-platforma-subtle">{t(`platformAi.${field}.help`)}</span></span>
          </label>)}
        </fieldset>
        {dirty && error?.category !== "conflict" && <div className="max-w-xs"><Input label={t("mfa.codeLabel")} autoComplete="one-time-code"
          value={mfa} required disabled={save.isPending} onChange={event => setMfa(event.target.value)} /></div>}
        {error?.category === "conflict" ? <p role="alert" className="text-sm text-platforma-warning">{t("businessDetails.conflict")}</p>
          : error && <ErrorState inFlow error={save.error} />}
        {save.isSuccess && <p role="status" className="text-sm text-platforma-success">{t("common.saved")}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!dirty || !mfa.trim() || save.isPending || error?.category === "conflict"}
            isLoading={save.isPending}>{t("common.save")}</Button>
          {error?.category === "conflict" && <Button type="button" variant="secondary" onClick={() => void reloadRules()}>{t("common.refresh")}</Button>}
        </div>
      </form>
    </Card>
    <Card padding="md" className="space-y-3">
      <h2 className="text-base font-semibold">{t("platformAi.history")}</h2>
      <p className="text-sm text-platforma-subtle">{t("platformAi.revision", { version: snapshot.revision })}</p>
      {history.length === 0 ? <p className="text-sm text-platforma-subtle">{t("platformAi.noChanges")}</p>
        : <ul className="divide-y divide-platforma-border">{history.map(item => <li key={item.revision} className="space-y-1 py-2 text-sm">
          <p className="font-medium">{t("platformAi.revision", { version: item.revision })} / {platformDate(item.changed_at, language)}</p>
          {item.actor_id && <p className="text-platforma-subtle">{t("platformAi.author", { id: item.actor_id })}</p>}
          <ul>{policyFields.filter(field => field in item.changes).map(field => <li key={field}>
            {t(`platformAi.${field}`)} — {t(item.changes[field] ? "clinicCrm.value.yes" : "clinicCrm.value.no")}
          </li>)}</ul>
        </li>)}</ul>}
    </Card>
  </div>;
}

export function PlatformAiRules() {
  const { t } = useI18n();
  const rules = useQuery({ queryKey: key, queryFn: platformAiApi.rules, refetchOnWindowFocus: false });
  if (rules.isPending) return <LoadingState />;
  if (rules.isError) return <PlatformLoadError error={rules.error} message={t("platformAi.loadFailed")} onRetry={() => void rules.refetch()} />;
  return <RulesForm snapshot={rules.data} reload={async () => (await rules.refetch()).isSuccess} />;
}
