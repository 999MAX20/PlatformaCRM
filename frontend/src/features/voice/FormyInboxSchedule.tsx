import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { speechApi, type FormyInboxSchedule as Schedule } from "../../api/speech";
import { normalizeAppError } from "../../api/appError";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

export function FormyInboxSchedule({ business, user }: { business: Id; user: Id }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const queryKey = ["formy-inbox-schedule", user, business] as const;
  const [draft, setDraft] = useState<Schedule>();
  const query = useQuery({ queryKey, retry: false,
    queryFn: ({ signal }) => speechApi.inboxSchedule(business, signal) });
  const save = useMutation({ mutationFn: (value: Schedule) => speechApi.saveInboxSchedule(business,
    { enabled: value.enabled, local_time: value.local_time }),
  onSuccess: value => { cache.setQueryData(queryKey, value); setDraft(undefined); } });
  if ([403, 404].includes(normalizeAppError(query.error).status ?? 0)) return null;
  const value = draft ?? query.data;
  const dirty = Boolean(draft && (draft.enabled !== query.data?.enabled || draft.local_time !== query.data?.local_time));
  const change = (fields: Partial<Schedule>) => { if (value) setDraft({ ...value, ...fields }); save.reset(); };
  return <section className="space-y-3 border-t border-platforma-border pt-4" aria-label={t("voice.inboxSchedule.title")}>
    <h2 className="font-semibold">{t("voice.inboxSchedule.title")}</h2>
    <p className="text-sm text-platforma-subtle">{t("voice.inboxSchedule.description")}</p>
    {query.isPending ? <p role="status">{t("common.loading")}</p> : query.error ?
      <ErrorState error={query.error} onReadRetry={() => query.refetch()} /> : value ? <form className="space-y-3"
        onSubmit={event => { event.preventDefault(); if (dirty && !save.isPending) save.mutate(value); }}>
        <label className="flex min-h-10 items-center gap-2">
          <input type="checkbox" checked={value.enabled} disabled={save.isPending}
            onChange={event => change({ enabled: event.target.checked })} />
          {t("voice.inboxSchedule.enabled")}
        </label>
        <Input type="time" step={60} required label={t("voice.inboxSchedule.time", { timezone: value.timezone })}
          value={value.local_time} disabled={save.isPending} onChange={event => change({ local_time: event.target.value })} />
        {save.error ? <ErrorState error={save.error} /> : null}
        {save.isSuccess ? <p role="status">{t("voice.inboxSchedule.saved")}</p> : null}
        {(dirty || save.isPending) && <Button type="submit" isLoading={save.isPending} disabled={!value.local_time}>{t("common.save")}</Button>}
      </form> : null}
  </section>;
}
