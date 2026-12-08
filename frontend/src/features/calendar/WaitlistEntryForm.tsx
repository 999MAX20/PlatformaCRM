import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { branchesApi } from "../../api/branches";
import { waitlistApi } from "../../api/waitlist";
import { ClientPicker } from "../../components/forms/ClientPicker";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { shiftDateValue } from "./calendarUtils";

export function WaitlistEntryForm({ business, user, day, onClose, onSaved }: {
  business: number; user: number; day: string; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [client, setClient] = useState("");
  const [branch, setBranch] = useState("");
  const [service, setService] = useState("");
  const [resource, setResource] = useState("");
  const [fromDate, setFromDate] = useState(day);
  const [toDate, setToDate] = useState(() => shiftDateValue(day, 30));
  const [fromTime, setFromTime] = useState("");
  const [toTime, setToTime] = useState("");
  const branches = useQuery({ queryKey: ["branches", "waitlist", business, user],
    queryFn: () => branchesApi.listAll({ business }), select: rows => rows.filter(row => row.can_book && row.is_active && !row.archived_at) });
  const selectedBranch = branch || (branches.data?.length === 1 ? String(branches.data[0].id) : "");
  const catalog = useQuery({ queryKey: ["branch-catalog", Number(selectedBranch), business, user],
    queryFn: () => branchesApi.catalog(Number(selectedBranch)), enabled: Boolean(selectedBranch) });
  const save = useMutation({
    mutationFn: () => waitlistApi.add({ business_id: business, branch: Number(selectedBranch), client: Number(client),
      service: Number(service), resource: Number(resource) || null, from_date: fromDate, to_date: toDate,
      from_time: fromTime || null, to_time: toTime || null }),
    onSuccess: onSaved,
  });
  const none = { value: "", label: t("dental.waitlist.select") };
  const canSave = Boolean(client && selectedBranch && service && fromDate && toDate && fromDate <= toDate &&
    ((!fromTime && !toTime) || (fromTime && toTime && fromTime < toTime)));
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSave && !save.isPending) save.mutate();
  }
  return <Modal open size="lg" title={t("dental.waitlist.add")} onClose={() => !save.isPending && onClose()} closeOnBackdrop={false}>
    <form className="space-y-4" onSubmit={submit}>
      <ClientPicker businessId={business} value={client} onChange={setClient} />
      <Select label={t("records.branch")} value={selectedBranch} disabled={branches.isPending}
        onChange={event => { setBranch(event.target.value); setService(""); setResource(""); }}
        options={[none, ...(branches.data || []).map(item => ({ value: item.id, label: item.name }))]} />
      {catalog.isLoading && <LoadingState />}
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label={t("appointment.service")} value={service} disabled={!catalog.data}
          onChange={event => { setService(event.target.value); setResource(""); }}
          options={[none, ...(catalog.data?.offers || []).filter(item => item.is_active).map(item => ({ value: item.service, label: item.service_name }))]} />
        <Select label={t("appointment.resource")} value={resource} disabled={!service}
          onChange={event => setResource(event.target.value)}
          options={[{ value: "", label: t("dental.waitlist.anyDoctor") }, ...(catalog.data?.assignments || [])
            .filter(item => item.is_active && item.service_ids.includes(Number(service)))
            .map(item => ({ value: item.resource, label: item.resource_name }))]} />
        <Input label={t("dental.waitlist.fromDate")} type="date" value={fromDate} onChange={event => setFromDate(event.target.value)} required />
        <Input label={t("dental.waitlist.toDate")} type="date" value={toDate} min={fromDate} onChange={event => setToDate(event.target.value)} required />
        <Input label={t("dental.waitlist.fromTime")} type="time" value={fromTime} onChange={event => setFromTime(event.target.value)} />
        <Input label={t("dental.waitlist.toTime")} type="time" value={toTime} onChange={event => setToTime(event.target.value)} />
      </div>
      {branches.error && <ErrorState inFlow error={branches.error} onReadRetry={() => branches.refetch()} />}
      {catalog.error && <ErrorState inFlow error={catalog.error} onReadRetry={() => catalog.refetch()} />}
      {save.error && <ErrorState inFlow error={save.error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={save.isPending} onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" isLoading={save.isPending} disabled={!canSave}>{t("common.save")}</Button>
      </div>
    </form>
  </Modal>;
}
