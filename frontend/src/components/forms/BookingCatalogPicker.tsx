import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { appointmentsApi, type DentalBookingOption } from "../../api/appointments";
import { useAuth } from "../../features/auth/AuthProvider";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { ErrorState } from "../ui/StateViews";

export function BookingCatalogPicker({ business, kind, label, value, onChange, disabled, error }: {
  business: number; kind: DentalBookingOption["kind"]; label: string; value: string;
  onChange: (value: string) => void; disabled?: boolean; error?: string;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const cache = useQueryClient();
  const key = ["dental-booking-catalog", business, user?.id];
  const catalog = useQuery({ queryKey: key, queryFn: ({ signal }) => appointmentsApi.dentalBookingCatalog(business, signal), retry: false });
  const [newLabel, setNewLabel] = useState<string | null>(null);
  const [visitOnly, setVisitOnly] = useState(false);
  const canAdd = hasPermission(user, business, "appointments", "create");
  const create = useMutation({
    mutationFn: (name: string) => appointmentsApi.addDentalBookingOption(business, kind, name),
    onSuccess: (row) => {
      cache.setQueryData<DentalBookingOption[]>(key, (rows = []) => [...rows.filter(existing => existing.id !== row.id), row]);
      void cache.invalidateQueries({ queryKey: key });
      onChange(row.label);
      setNewLabel(null);
    },
  });
  const labels = new Set([
    ...(kind === "reason" ? [t("medical.booking.draft.reasonConsultation"), t("medical.booking.draft.reasonFollowUp")] : []),
    ...(kind === "status" ? [t("medical.booking.mode.new"), t("medical.booking.statusRegular"), t("medical.booking.statusLoyal"), "VIP"] : []),
    ...(catalog.data ?? []).filter(row => row.kind === kind).map(row => row.label),
    ...(value ? [value] : []),
  ]);
  const options = [...labels].map(name => ({ value: `option:${name}`, label: name }));
  const save = () => {
    const next = newLabel?.trim();
    if (!next || create.isPending) return;
    if (visitOnly) {
      onChange(next);
      setNewLabel(null);
    } else create.mutate(next);
  };
  return <div className="grid min-w-0 gap-1.5">
    <Select portal label={label} error={error} disabled={disabled || create.isPending} value={value ? `option:${value}` : ""}
      options={[{ value: "", label: t("medical.booking.unspecified") }, ...options,
        ...(kind === "reason" ? [{ value: "visit-text", label: t("medical.booking.catalog.visitText") }] : []),
        ...(canAdd ? [{ value: "add", label: t("medical.booking.catalog.add") }] : [])]}
      onChange={event => {
        if (event.target.value === "add" || event.target.value === "visit-text") {
          create.reset();
          setVisitOnly(event.target.value === "visit-text");
          setNewLabel("");
        } else {
          setNewLabel(null);
          onChange(event.target.value.slice("option:".length));
        }
      }} />
    {newLabel !== null && <div className="grid min-w-0 gap-1.5">
      <Input label={t(visitOnly ? "medical.booking.reason" : "medical.booking.catalog.label")} value={newLabel} autoFocus maxLength={255} disabled={disabled || create.isPending}
        onChange={event => setNewLabel(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); save(); } }} />
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="sm" onClick={save} disabled={disabled || !newLabel.trim()} isLoading={create.isPending}>{t(visitOnly ? "medical.booking.catalog.useText" : "medical.booking.catalog.addAction")}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={create.isPending} onClick={() => setNewLabel(null)}>{t("common.cancel")}</Button>
      </div>
      {create.error && <ErrorState inFlow error={create.error} />}
    </div>}
    {catalog.error && <ErrorState inFlow error={catalog.error} onReadRetry={() => catalog.refetch()} retrying={catalog.isFetching} />}
  </div>;
}
