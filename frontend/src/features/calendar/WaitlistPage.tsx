import { useEffect, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ListPlus } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { waitlistApi } from "../../api/waitlist";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { DateRangePicker } from "../../components/ui/DateRangePicker";
import { ErrorState, ForbiddenState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { refreshAppointmentQueries } from "../../lib/appointmentCache";
import { todayInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import type { Business } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { formatFormyDate } from "../voice/formyDates";
import { getQueryDate } from "./calendarUtils";
import { WaitlistEntryForm } from "./WaitlistEntryForm";
import { WaitlistOpeningCard } from "./WaitlistOpeningCard";

export default function WaitlistPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user || user.capabilities?.[String(business.id)]?.profile?.key !== "dentistry" ||
      !hasPermission(user, business.id, "appointments") || !hasPermission(user, business.id, "clients")) return <ForbiddenState />;
  return <WaitlistWorkspace key={`${business.id}:${user.id}`} business={business} userId={user.id}
    canBook={hasPermission(user, business.id, "appointments", "create")} />;
}

function WaitlistWorkspace({ business, userId, canBook }: { business: Business; userId: number; canBook: boolean }) {
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const cache = useQueryClient();
  const confirm = useActionConfirm();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const today = todayInTimeZone(business.timezone);
  const day = getQueryDate(params.get("date"), today);
  const slotId = Number(params.get("slot"));
  useEffect(() => {
    setPageHeader({ title: t("dental.waitlist.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  const entries = useInfiniteQuery({ queryKey: ["waitlist", business.id, userId], initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => waitlistApi.list(business.id, pageParam), getNextPageParam: page => page.next_before ?? undefined });
  const openings = useQuery({ queryKey: ["appointments", "waitlist-openings", business.id, userId, day],
    queryFn: () => waitlistApi.openings(business.id, day) });
  const slots = openings.isError ? [] : [...(openings.data || [])].sort((left, right) => Number(right.id === slotId) - Number(left.id === slotId));
  const queue = entries.data?.pages.flatMap(page => page.items) || [];
  const refresh = () => Promise.all([
    cache.invalidateQueries({ queryKey: ["waitlist", business.id, userId] }), refreshAppointmentQueries(cache),
  ]).then(() => undefined);
  const close = useMutation({ mutationFn: (id: number) => waitlistApi.closeEntry(business.id, id), onSuccess: refresh });
  async function closeEntry(id: number) {
    if ((await confirm({ title: t("dental.waitlist.closeEntry"), confirmLabel: t("dental.waitlist.closeConfirm"), tone: "warning" })).confirmed) close.mutate(id);
  }
  return <section className="mx-auto min-w-0 max-w-[1760px] space-y-4 p-4 sm:p-6" data-testid="waitlist-page">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Link className="entity-text-link inline-flex min-h-11 items-center gap-1 text-sm" to={`/app/dashboard?date=${day}`}>
          <ArrowLeft size={16} aria-hidden="true" />{t("dental.waitlist.back")}
        </Link>
        <DateRangePicker label={t("calendar.selectedDay")} hideLabel longDate range={false} allowClear={false}
          value={{ from: day, to: day }} today={today} onChange={next => setParams({ date: next.from })} />
      </div>
      {canBook && <Button type="button" onClick={() => setCreating(true)}><ListPlus size={17} aria-hidden="true" />{t("dental.waitlist.add")}</Button>}
    </div>
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(19rem,2fr)]">
      <section className="min-w-0 space-y-3" aria-label={t("dental.waitlist.queue")}>
        <h2 className="text-base font-semibold">{t("dental.waitlist.queue")}</h2>
        {entries.isPending ? <LoadingState /> : entries.isError ? <ErrorState inFlow error={entries.error} onReadRetry={() => entries.refetch()} />
          : !queue.length ? <p className="rounded-card border border-platforma-border p-4 text-sm text-platforma-subtle">{t("dental.waitlist.empty")}</p>
            : <div className="rounded-card border border-platforma-border bg-surface-card sm:overflow-x-auto">
              <table role="table" className="block w-full text-left text-sm sm:table sm:min-w-[36rem]">
                <thead role="rowgroup" className="sr-only bg-surface-muted sm:not-sr-only"><tr role="row">{["common.client", "appointment.service", "records.branch", "dental.waitlist.preferences", "records.status"].map(key =>
                  <th role="columnheader" scope="col" key={key} className="px-3 py-3 font-medium">{t(key)}</th>)}</tr></thead>
                <tbody role="rowgroup" className="block divide-y divide-platforma-border sm:table-row-group">
                  {queue.map(row => <tr role="row" key={row.id} className="grid grid-cols-2 gap-x-3 gap-y-1 p-3 sm:table-row sm:p-0">
                    <td role="cell" className="col-span-2 break-words font-medium sm:px-3 sm:py-3">{row.client}</td>
                    <td role="cell" className="min-w-0 break-words sm:px-3 sm:py-3">{row.service}{row.resource && <span className="block text-platforma-subtle">{row.resource}</span>}</td>
                    <td role="cell" className="min-w-0 break-words sm:px-3 sm:py-3">{row.branch}</td>
                    <td role="cell" className="col-span-2 sm:px-3 sm:py-3">{formatFormyDate(row.from_date, business.timezone)}
                      {row.to_date !== row.from_date && ` – ${formatFormyDate(row.to_date, business.timezone)}`}
                      {row.from_time && row.to_time && <span className="block text-platforma-subtle">{row.from_time.slice(0, 5)}–{row.to_time.slice(0, 5)}</span>}
                    </td>
                    <td role="cell" className="col-span-2 sm:px-3 sm:py-3"><span>{t(`dental.waitlist.state.${row.state}`)}</span>
                      {row.appointment_id && <Link className="entity-text-link block" to={`/app/appointments/${row.appointment_id}`}>
                        {t(row.state === "moved" ? "dental.waitlist.openMoved" : "dental.waitlist.openBooking")}</Link>}
                      {canBook && row.state !== "booked" && row.state !== "moved" && row.state !== "closed" && <Button type="button" variant="ghost" size="sm" disabled={close.isPending}
                        onClick={() => void closeEntry(row.id)}>{t("dental.waitlist.remove")}</Button>}
                    </td>
                  </tr>)}
                </tbody>
              </table>
            </div>}
        {close.error && <ErrorState error={close.error} inFlow />}
        {entries.hasNextPage && <Button type="button" variant="secondary" isLoading={entries.isFetchingNextPage}
          onClick={() => void entries.fetchNextPage()}>{t("dental.waitlist.more")}</Button>}
      </section>
      <section className="min-w-0 space-y-3" aria-label={t("dental.waitlist.openings")}>
        <h2 className="text-base font-semibold">{t("dental.waitlist.openings")}</h2>
        {openings.isPending ? <LoadingState /> : openings.isError ? <ErrorState inFlow error={openings.error} onReadRetry={() => openings.refetch()} />
          : slots.length ? slots.map(slot => <WaitlistOpeningCard key={`${slot.id}:${slot.offer?.id || "new"}`} slot={slot}
            business={business.id} zone={business.timezone} canBook={canBook} onChanged={refresh} />)
            : <p className="rounded-card border border-platforma-border p-4 text-sm text-platforma-subtle">{t("dental.waitlist.emptyOpenings")}</p>}
      </section>
    </div>
    {creating && <WaitlistEntryForm business={business.id} user={userId} day={day} onClose={() => setCreating(false)}
      onSaved={async () => { await refresh(); setCreating(false); }} />}
  </section>;
}
