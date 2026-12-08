import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router";
import { normalizeAppError } from "../../api/appError";
import { waitlistApi, type ConsentChannel, type WaitlistCandidate, type WaitlistOpening } from "../../api/waitlist";
import { Button } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { formatFormyDate } from "../voice/formyDates";

type Command = { kind: "propose"; candidate: WaitlistCandidate } | { kind: "consent"; offer: number; channel: ConsentChannel }
  | { kind: "book" | "close"; offer: number };

export function WaitlistOpeningCard({ slot, business, zone, canBook, onChanged }: {
  slot: WaitlistOpening; business: number; zone: string; canBook: boolean; onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [channel, setChannel] = useState<ConsentChannel>("phone");
  const [agreed, setAgreed] = useState(false);
  const offer = slot.offer;
  const run = useMutation({
    mutationFn: async (command: Command) => {
      switch (command.kind) {
        case "propose": await waitlistApi.propose(business, slot.id, command.candidate); break;
        case "consent": await waitlistApi.consent(business, command.offer, command.channel); break;
        case "book": await waitlistApi.book(business, command.offer); break;
        case "close": await waitlistApi.closeOffer(business, command.offer); break;
      }
    },
    onSuccess: async () => { setAgreed(false); await onChanged(); },
    onError: async error => {
      const { code } = normalizeAppError(error);
      if (code === "schedule_conflict" || code === "invalid_transition") await onChanged();
    },
  });
  const errorCode = run.error && normalizeAppError(run.error).code;
  const slotConflict = errorCode === "schedule_conflict" || (Boolean(offer?.source) && errorCode === "invalid_transition");
  const formatWindow = (starts: string, ends: string) => `${formatFormyDate(starts, zone)} – ${formatFormyDate(ends, zone).slice(0, 5)}`;
  const commonInterval = Boolean(offer) || slot.candidates.every(row => row.end_at === slot.end_at);
  const when = commonInterval ? formatWindow(offer?.start_at || slot.start_at, offer?.end_at || slot.end_at)
    : formatFormyDate(slot.start_at, zone);
  const channels = (["phone", "message", "in_person"] as const).map(value => ({ value, label: t(`dental.waitlist.channel.${value}`) }));
  return <section className="space-y-3 rounded-card border border-platforma-border bg-surface-card p-4" data-testid={`waitlist-opening-${slot.id}`}>
    <div className="space-y-1">
      <h3 className="font-semibold">{offer?.source ? t("dental.waitlist.earlierOpening") : when}</h3>
      <p className="break-words text-sm text-platforma-subtle">{slot.branch} · {slot.resource} · {slot.service}</p>
    </div>
    {!offer && <>
      <p className="text-sm font-medium">{t("dental.waitlist.suggestion")}</p>
      <ul className="divide-y divide-platforma-border">
        {slot.candidates.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div className="min-w-0 break-words text-sm">
            <p>{row.client}</p>
            {row.source && <p className="text-platforma-subtle">{t("dental.waitlist.currentAppointment")} · {formatFormyDate(row.source.start_at, zone)}</p>}
            {!commonInterval && <p className="text-platforma-subtle">{formatWindow(slot.start_at, row.end_at)}</p>}
          </div>
          {canBook && <Button type="button" variant="secondary" size="sm" disabled={run.isPending} onClick={() =>
            run.mutate({ kind: "propose", candidate: row })}>{t(row.source ? "dental.waitlist.offerMove" : "dental.waitlist.offer")}</Button>}
        </li>)}
      </ul>
    </>}
    {offer && <div className="space-y-3 border-t border-platforma-border pt-3">
      <p className="break-words font-medium">{offer.client}</p>
      {offer.source && <dl className="grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
        <dt className="text-platforma-subtle">{t("dental.waitlist.currentAppointment")}</dt>
        <dd><Link className="entity-text-link" to={`/app/appointments/${offer.source.id}`}>{formatFormyDate(offer.source.start_at, zone)}</Link></dd>
        <dt className="text-platforma-subtle">{t("dental.waitlist.earlierAppointment")}</dt>
        <dd>{when}</dd>
      </dl>}
      <p role="status" className="text-sm text-platforma-subtle">{t(offer.state === "accepted" ? "dental.waitlist.accepted" : "dental.waitlist.awaiting")}</p>
      {(slotConflict || !slot.available) && <p role={slotConflict ? "alert" : "status"}
        className={slotConflict ? "text-sm text-platforma-danger" : "text-sm text-platforma-warning"}>
        {t(offer.source ? "dental.waitlist.moveUnavailable" : "dental.waitlist.unavailable")}</p>}
      {canBook && offer.state === "offered" && slot.available && <>
        <Select label={t("dental.waitlist.contactMethod")} options={channels} value={channel} disabled={run.isPending}
          onChange={event => setChannel(event.target.value as ConsentChannel)} />
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-brand-600" checked={agreed} disabled={run.isPending}
            onChange={event => setAgreed(event.target.checked)} />
          {t("dental.waitlist.patientAgreed")}
        </label>
        <Button type="button" disabled={!agreed || run.isPending} onClick={() => run.mutate({ kind: "consent", offer: offer.id, channel })}>
          {t("dental.waitlist.recordConsent")}
        </Button>
      </>}
      {offer.state === "accepted" && offer.consent_channel && <p className="text-sm">{t(`dental.waitlist.channel.${offer.consent_channel}`)}</p>}
      {canBook && <div className="flex flex-wrap items-center gap-2">
        {offer.state === "accepted" && <Button type="button" disabled={!slot.available || run.isPending}
          onClick={() => run.mutate({ kind: "book", offer: offer.id })}>{t(offer.source ? "dental.waitlist.move" : "dental.waitlist.book")}</Button>}
        <Button type="button" variant="ghost" disabled={run.isPending}
          onClick={() => run.mutate({ kind: "close", offer: offer.id })}>{t("dental.waitlist.closeOffer")}</Button>
      </div>}
    </div>}
    {run.error && (!slotConflict || !offer) && <ErrorState error={run.error} inFlow />}
  </section>;
}
