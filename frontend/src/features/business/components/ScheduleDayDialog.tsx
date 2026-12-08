import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link } from "react-router";
import { branchesApi, type Branch, type BranchConfiguration, type Interval } from "../../../api/branches";
import { scheduleExceptionsApi, workingHoursApi } from "../../../api/workingHours";
import { useActionConfirm } from "../../../components/actions/ActionConfirmProvider";
import { DraftGuard } from "../../../components/actions/DraftGuard";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Modal } from "../../../components/ui/Modal";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { Switch } from "../../../components/ui/Switch";
import { useI18n } from "../../../lib/i18n";
import type { ScheduleException, WorkingHours } from "../../../types";
import type { ScheduleTarget } from "../BusinessSchedulePage";
import { scheduleCell, validDate, weekdayKeys, weekdayLabelKeys, weekdayOf } from "../schedule";
import { FormyScheduleHint } from "../../voice/FormyScheduleHint";
import { scheduleComparisonDates } from "../../voice/scheduleWarnings";

export function ScheduleDayDialog({ branch, target, targets, date, weekly, config, hours, exceptions, dental = false, shiftToday, onClose }: {
  branch: Branch; target: ScheduleTarget; targets: ScheduleTarget[]; date: string; weekly: boolean;
  config: BranchConfiguration; hours: WorkingHours[]; exceptions: ScheduleException[]; dental?: boolean;
  shiftToday?: string; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const confirm = useActionConfirm();
  const cache = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const formId = useId();
  const automatic = !!branch.uses_business_defaults;
  const canManage = (branch.can_edit_schedule ?? branch.can_manage) && !branch.archived_at;
  const shiftEditor = shiftToday !== undefined;
  const weekday = weekdayOf(date);
  const defaultInterval = { start: "09:00", end: "18:00" };
  const [selectedTarget, setSelectedTarget] = useState(target);
  const [isWeekly, setIsWeekly] = useState(weekly);
  const [days, setDays] = useState([weekday]);
  const [effectiveFrom, setEffectiveFrom] = useState(shiftToday ?? date);
  const [dirty, setDirty] = useState(false);
  const resolve = (next: ScheduleTarget, asWeek: boolean) => scheduleCell({ automatic, config, hours, exceptions, resource: next.id,
    date: asWeek ? shiftToday ?? date : date, recurringWeekday: asWeek ? weekday : undefined });
  const current = resolve(selectedTarget, isWeekly);
  const [intervals, setIntervals] = useState<Interval[]>(() =>
    shiftEditor && canManage && !current.intervals.length ? [defaultInterval] : current.intervals);
  const [dayOff, setDayOff] = useState(shiftEditor && current.configured && !current.intervals.length);
  const activeIntervals = dayOff ? [] : intervals;
  const mutation = useMutation({
    mutationFn: async (remove: boolean) => {
      if (!automatic) {
        if (isWeekly) return branchesApi.weekdays(branch.id, { resource: selectedTarget.id, weekdays: days, intervals: activeIntervals, effective_from: effectiveFrom });
        return branchesApi.day(branch.id, { resource: selectedTarget.id, date, intervals: activeIntervals, remove });
      }
      const times = { start_time: activeIntervals[0]?.start || "09:00", end_time: activeIntervals[0]?.end || "18:00", is_day_off: !activeIntervals.length };
      if (isWeekly) return workingHoursApi.bulkUpsertWeek({ business: branch.business, resource: selectedTarget.id, days: days.map(weekday => ({ weekday, ...times })) });
      if (selectedTarget.id === null) throw new Error(t("business.automaticOpeningWeek"));
      const existing = exceptions.find(row => row.resource === selectedTarget.id && row.date === date);
      if (remove) return existing ? scheduleExceptionsApi.remove(existing.id) : undefined;
      const payload = { business: branch.business, resource: selectedTarget.id, date, ...times };
      return existing ? scheduleExceptionsApi.update({ id: existing.id, payload }) : scheduleExceptionsApi.create(payload);
    },
    onSuccess: async () => {
      setDirty(false);
      await Promise.all(["working-hours", "schedule-exceptions", "branch-configuration", "branch-catalog", "available-slots", "branches"].map(key => cache.invalidateQueries({ queryKey: [key] })));
      onClose();
    },
  });
  async function changeTarget(next: ScheduleTarget, nextWeekly: boolean) {
    if (dirty && !(await confirm({ title: t("workingHours.discardChanges"), confirmLabel: t("actions.discardChanges"), tone: "warning" })).confirmed) return;
    setSelectedTarget(next); setIsWeekly(nextWeekly); setIntervals(resolve(next, nextWeekly).intervals); setDays([weekday]); setDirty(false);
  }
  async function close() {
    if (mutation.isPending) return;
    if (dirty && !(await confirm({ title: t("workingHours.discardChanges"), confirmLabel: t("actions.discardChanges"), tone: "warning" })).confirmed) return;
    onClose();
  }
  const sorted = [...activeIntervals].sort((left, right) => left.start.localeCompare(right.start));
  const invalid = sorted.some(interval => !interval.start || !interval.end || interval.start >= interval.end)
    || sorted.some((interval, index) => index > 0 && sorted[index - 1].end > interval.start);
  const roomOptions = config.physical_resources.filter(room => room.resource_type === "room" && room.is_active);
  const assignRoom = dental && !automatic && selectedTarget.kind === "staff";
  const dateLabel = new Intl.DateTimeFormat(language, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
  const datesValid = !shiftToday || validDate(effectiveFrom, "") >= shiftToday;
  const canSave = canManage && !invalid && (!isWeekly || (days.length > 0 && (automatic || datesValid)));
  const dayChoices = (additional: boolean) => weekdayKeys.map((key, index) => additional && index === weekday ? null :
    <label key={key} className="flex min-h-10 cursor-pointer items-center gap-1.5 rounded-control border border-platforma-border px-2 text-sm">
      <input type="checkbox" className="platforma-focus-ring accent-brand-600" checked={days.includes(index)}
        onChange={event => { setDirty(true); setDays(event.target.checked ? [...days, index] : days.filter(day => day !== index)); }} />{t(key)}
    </label>);
  const fromDate = <Input label={t("management.effectiveFrom")} type="date" required min={shiftToday} value={effectiveFrom}
    onChange={event => { setEffectiveFrom(event.target.value); setDirty(true); }} />;
  const title = shiftEditor ? <>
    <span className="block">{selectedTarget.name}</span>
    <span className="mt-1 block text-sm font-normal text-platforma-subtle">
      {branch.name} / {isWeekly ? t(weekdayLabelKeys[weekday]) : dateLabel}
    </span>
  </> : `${selectedTarget.name} · ${isWeekly ? t("workingHours.weekTitle") : dateLabel}`;
  return <Modal title={title} open size="lg" className="management-schedule-dialog" onClose={() => void close()} closeOnBackdrop={!mutation.isPending}
    footer={<div className="flex flex-wrap items-center justify-end gap-2">
      {canManage && !isWeekly && current.override && <Button type="button" variant="secondary" className="sm:mr-auto" disabled={mutation.isPending} onClick={async () => {
        if (dirty && !(await confirm({ title: t("workingHours.discardChanges"), confirmLabel: t("actions.discardChanges"), tone: "warning" })).confirmed) return;
        mutation.mutate(true);
      }}>{t("branches.removeOverride")}</Button>}
      <Button type="button" variant="secondary" disabled={mutation.isPending} onClick={() => void close()}>{t("common.close")}</Button>
      {canManage && <Button type="submit" form={formId} isLoading={mutation.isPending} disabled={!canSave}>{t("common.save")}</Button>}
    </div>}>
    <DraftGuard dirty={dirty} pending={mutation.isPending} />
    <form id={formId} ref={form} className="space-y-4" onSubmit={event => { event.preventDefault(); if (canSave && !mutation.isPending) mutation.mutate(false); }}>
      {mutation.error && <ErrorState inFlow error={mutation.error} />}
      {!shiftEditor && <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Select label={t("branches.scheduleFor")} value={selectedTarget.id ?? "opening"} disabled={mutation.isPending}
          options={targets.map(item => ({ value: item.id ?? "opening", label: item.name }))}
          onChange={event => { const next = targets.find(item => String(item.id ?? "opening") === event.target.value); if (next) void changeTarget(next, automatic && next.id === null ? true : isWeekly); }} />
        {automatic && selectedTarget.id === null ? <p className="self-end text-sm text-platforma-subtle">{t("business.automaticOpeningWeek")}</p> : <Select label={t("nav.workingHours")} value={isWeekly ? "weekly" : "date"} disabled={mutation.isPending}
          options={[{ value: "date", label: t("branches.dateOverride") }, { value: "weekly", label: t("workingHours.weekTitle") }]}
          onChange={event => void changeTarget(selectedTarget, event.target.value === "weekly")} />}
      </div>}
      <fieldset disabled={!canManage || mutation.isPending} className="space-y-4">
        {isWeekly && !shiftEditor && <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          {!automatic && <div className="w-full sm:w-44">{fromDate}</div>}
          <fieldset className="flex flex-wrap gap-1.5"><legend className="mb-2 text-sm font-medium">{t("branches.weekday")}</legend>
            {dayChoices(false)}
          </fieldset>
        </div>}
        {shiftEditor && <div className="flex items-center gap-2 text-sm font-medium">
          <Switch id={`${formId}-day-off`} size="dense" label={t("workingHours.dayOff")} checked={dayOff}
            onChange={checked => { setDayOff(checked); setDirty(true); }} />
          <label htmlFor={`${formId}-day-off`}>{t("workingHours.dayOff")}</label>
        </div>}
        {activeIntervals.map((interval, index) => <div key={index} className={assignRoom ? "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto]" : "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2"}>
          <Input label={t("branches.start")} type="time" required value={interval.start} onChange={event => { setDirty(true); setIntervals(intervals.map((item, i) => i === index ? { ...item, start: event.target.value } : item)); }} />
          <Input label={t("branches.end")} type="time" required value={interval.end} onChange={event => { setDirty(true); setIntervals(intervals.map((item, i) => i === index ? { ...item, end: event.target.value } : item)); }} />
          {assignRoom && <div className="col-span-2 sm:col-span-1">
            <Select label={t("calendar.shiftRoom")} value={interval.room || ""}
              options={[{ value: "", label: t("calendar.dayUnassignedRoom") }, ...roomOptions.map(room => ({ value: room.id, label: room.name }))]}
              onChange={event => {
                setDirty(true);
                setIntervals(items => items.map((item, itemIndex) => itemIndex === index
                  ? { ...item, room: Number(event.target.value) || null } : item));
              }} />
          </div>}
          {(!shiftEditor || activeIntervals.length > 1) && <Button type="button" variant="secondary" aria-label={t("branches.removeInterval")}
            onClick={() => { setDirty(true); setIntervals(intervals.filter((_, i) => i !== index)); }}>−</Button>}
        </div>)}
        {!activeIntervals.length && !dayOff && <p className="text-sm text-platforma-subtle">{t(shiftEditor ? "branches.scheduleMissing" : "workingHours.dayOff")}</p>}
        {!dayOff && (!automatic || !intervals.length) && <Button type="button" variant={shiftEditor ? "ghost" : "secondary"} disabled={intervals.length >= 24}
          onClick={() => { setDirty(true); setIntervals([...intervals, shiftEditor ? { start: sorted.at(-1)?.end ?? "", end: "" } : defaultInterval]); }}>
          {t(shiftEditor ? "management.shiftAddPart" : "branches.addInterval")}
        </Button>}
        {shiftEditor && isWeekly && canManage && <div className="space-y-3 border-t border-platforma-border pt-3">
          <details>
            <summary className="platforma-focus-ring cursor-pointer text-sm font-medium">{t("management.shiftCopyDays")}</summary>
            <fieldset className="mt-3 flex flex-wrap gap-1.5" aria-label={t("management.shiftCopyDays")}>{dayChoices(true)}</fieldset>
          </details>
          {!automatic && <details>
            <summary className="platforma-focus-ring cursor-pointer text-sm font-medium">{t("management.shiftPlanChange")}</summary>
            <div className="mt-3 w-full sm:w-44">{fromDate}</div>
          </details>}
        </div>}
        {shiftEditor && isWeekly && !invalid && (dayOff || activeIntervals.length > 0) &&
          <div className="space-y-1 rounded-control bg-surface-muted p-3 text-sm">
            <p className="font-medium">{t("management.shiftRepeats", { days: [...days].sort().map(index => t(weekdayLabelKeys[index])).join(", ") })}</p>
            {dayOff ? <p>{t("workingHours.dayOff")}</p> : sorted.map(interval => <p key={interval.start}>
              {interval.start}–{interval.end}{assignRoom && `, ${roomOptions.find(room => room.id === interval.room)?.name ?? t("calendar.dayUnassignedRoom")}`}
            </p>)}
            {!automatic && datesValid && effectiveFrom !== shiftToday &&
              <p>{t("management.shiftStartsOn", { date: new Intl.DateTimeFormat(language, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${effectiveFrom}T12:00:00Z`)) })}</p>}
          </div>}
        {invalid && <p role="alert" className="text-sm text-platforma-danger">{t("business.invalidIntervals")}</p>}
        {!invalid && selectedTarget.kind === "staff" && <FormyScheduleHint branch={branch} config={config} hours={hours} exceptions={exceptions}
          dates={isWeekly ? scheduleComparisonDates(effectiveFrom, days) : [date]} intervals={activeIntervals} canEdit={canManage} disabled={mutation.isPending}
          onEdit={() => form.current?.querySelector<HTMLInputElement>('input[type="time"]')?.focus()} />}
      </fieldset>
      {selectedTarget.kind === "staff" && <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm text-brand-700 underline" to={`/app/business/staff?branch=${branch.id}&resource=${selectedTarget.id}&absence=1`}>{t("branches.absences")}</Link>}
    </form>
  </Modal>;
}
