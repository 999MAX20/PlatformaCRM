import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { apiClient } from "../../../api/client";
import { financePreferencesApi, payrollVisibilityKey, type PayrollVisibility } from "../../../api/financePreferences";
import { Select } from "../../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { Switch } from "../../../components/ui/Switch";
import type { Id } from "../../../types";
import { SettingsSection } from "../components/SettingsLayout";
import type { SettingsModel } from "../useSettingsModel";

const links = {
  profile: ["settings.section.business-profile", "/app/settings#business-profile"],
  payments: ["payments.title", "/app/payments"],
  cash_shifts: ["cashShifts.title", "/app/finance/shifts"],
  periods: ["financePeriods.title", "/app/finance/periods"],
  materials: ["management.stock.title", "/app/business/stock"],
  kpi: ["kpiPreview.title", "/app/finance/kpi-preview"],
  sources: ["financeSources.title", "/app/finance/settings/integrations"],
  tax_rules: ["taxRules.title", "/app/finance/settings/taxes"],
} as const;

type CapabilityState = "available" | "setup_required" | "needs_review" | "unavailable";
type Capabilities = {
  currency: string;
  timezone: string;
  capabilities: { key: keyof typeof links; state: CapabilityState; can_open: boolean }[];
  payroll_visibility?: (PayrollVisibility & { can_change: boolean; can_open: boolean }) | null;
};

export function FinanceCapabilitiesSection({ model }: { model: SettingsModel }) {
  const { business, t, activeSettingsSection } = model;
  const id = "finance-capabilities";
  const cache = useQueryClient();
  const [filter, setFilter] = useState<"all" | "attention" | "available">("all");
  const report = useQuery({
    queryKey: ["finance-capabilities", business?.id],
    queryFn: async ({ signal }) => (await apiClient.get<Capabilities>("/api/analytics/finance-capabilities/",
      { params: { business: business!.id }, signal })).data,
    enabled: Boolean(business) && activeSettingsSection === id,
    retry: false,
    gcTime: 0,
  });
  const data = report.error ? undefined : report.data;
  const payroll = data?.payroll_visibility;
  const showPayroll = payroll && (filter === "all" || (filter === "available" && payroll.visible));
  const preference = useMutation({
    mutationFn: ({ businessId, ...next }: PayrollVisibility & { businessId: Id }) =>
      financePreferencesApi.setPayrollVisibility(businessId, next),
    onSuccess: (updated, { businessId }) => cache.setQueryData(payrollVisibilityKey(businessId), updated),
    onSettled: (_, __, { businessId }) => cache.invalidateQueries({ queryKey: ["finance-capabilities", businessId] }),
  });
  const sameBusiness = preference.variables?.businessId === business?.id;
  const items = data?.capabilities.filter(row => filter === "all" || (filter === "available"
    ? row.state === "available" : row.state === "setup_required" || row.state === "needs_review")) ?? [];
  return <SettingsSection id={id} active={activeSettingsSection} title={t("settings.section.finance-capabilities")}>
    <div className="space-y-4 p-4 sm:p-5">
      {report.isPending && activeSettingsSection === id && <LoadingState />}
      {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} retrying={report.isFetching} />}
      {data && <>
        <p className="text-sm text-platforma-subtle">{data.currency} · {data.timezone}</p>
        <div className="max-w-sm">
          <Select label={t("financeCapabilities.filter")} value={filter} onChange={event => setFilter(event.target.value as typeof filter)}
            options={[{ value: "all", label: t("common.all") }, { value: "attention", label: t("financeCapabilities.attention") },
              { value: "available", label: t("financeCapabilities.available") }]} />
        </div>
        {sameBusiness && preference.error && <ErrorState inFlow error={preference.error} />}
        {items.length === 0 && !showPayroll ? <EmptyState title={t("financeCapabilities.empty")} /> :
          <ul className="grid min-w-0 gap-3 xl:grid-cols-2">
            {items.map(row => {
              const [label, href] = links[row.key];
              return <li key={row.key} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-platforma-border p-4">
                <div>
                  <h2 className="font-semibold">{t(label)}</h2>
                  <p className="mt-1 text-sm text-platforma-subtle">{t(`financeCapabilities.${row.state}`)}</p>
                </div>
                {row.can_open && <Link to={href} reloadDocument={row.key === "profile"} aria-label={`${t("financeCapabilities.open")} ${t(label)}`}
                  className="platforma-focus-ring inline-flex min-h-12 items-center text-sm font-medium underline underline-offset-4">
                  {t("financeCapabilities.open")}
                </Link>}
              </li>;
            })}
            {showPayroll && <li className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-platforma-border p-4">
              <div className="min-w-0 space-y-1">
                <h2 className="font-semibold">{t("payrollFixedTerms.title")}</h2>
                <p className="text-sm text-platforma-subtle">
                  {t(payroll.visible ? "financeCapabilities.payrollVisible" : "financeCapabilities.payrollHidden")}
                </p>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                {payroll.visible && payroll.can_open && model.allowedSettingsSectionIds.has("team-access") && <a href="#team-access"
                  aria-label={t("financeCapabilities.openPayroll")} className="platforma-focus-ring inline-flex min-h-12 items-center text-sm font-medium underline underline-offset-4">
                  {t("financeCapabilities.open")}
                </a>}
                {business && payroll.can_change && <Switch label={t("financeCapabilities.showPayroll")} checked={payroll.visible}
                  isLoading={sameBusiness && preference.isPending} disabled={report.isFetching}
                  onChange={visible => preference.mutate({ businessId: business.id, visible, revision: payroll.revision })} />}
              </div>
            </li>}
          </ul>}
      </>}
    </div>
  </SettingsSection>;
}
