import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { financePreferencesApi, payrollVisibilityKey, type PayrollVisibility } from "../../../api/financePreferences";
import FinanceLayout from "../../analytics/finance/FinanceWorkspace";
import { FinanceScreen, Records, Segments } from "../../analytics/finance/FinancePanels";
import { FinancialSourceSettings } from "../../integrations/components/FinancialSourceSettings";
import { SettingsNavigation } from "../components/SettingsNavigation";
import { Button } from "../../../components/ui/Button";
import { Dialog } from "../../../components/ui/Overlay";
import { EmptyState, ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { Switch } from "../../../components/ui/Switch";
import type { Id } from "../../../types";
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

export function FinanceCapabilitiesSection({ model }: { model: SettingsModel }) {
  const { business, t, activeSettingsSection } = model;
  const id = "finance-capabilities";
  const cache = useQueryClient();
  const [navigation, setNavigation] = useState(false);
  const [filter, setFilter] = useState<"all" | "attention" | "available">("all");
  const report = useQuery({
    queryKey: ["finance-capabilities", business?.id],
    queryFn: ({ signal }) => financePreferencesApi.capabilities(business!.id, signal),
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
    onSettled: (_, __, { businessId }) => Promise.all([
      cache.invalidateQueries({ queryKey: ["finance-capabilities", businessId] }),
      cache.invalidateQueries({ queryKey: ["finance-pilot-access", businessId] }),
    ]),
  });
  const sameBusiness = preference.variables?.businessId === business?.id;
  const items = data?.capabilities.filter(row => filter === "all" || (filter === "available"
    ? row.state === "available" : row.state === "setup_required" || row.state === "needs_review")) ?? [];
  if (activeSettingsSection !== id) return null;
  return <FinanceLayout page="capabilities">
    <div id={id}>
      <FinanceScreen title={t("settings.section.finance-capabilities")} busy={report.isFetching} actions={<>
        <Segments label={t("financeCapabilities.filter")} value={filter} onChange={setFilter}
          options={[{ value: "all", label: t("common.all") }, { value: "attention", label: t("financeCapabilities.attention") },
            { value: "available", label: t("financeCapabilities.available") }]} />
        <Button variant="secondary" aria-haspopup="dialog" onClick={() => setNavigation(true)}>{t("settings.navigationTitle")}</Button>
      </>}>
      {business && data?.capabilities.some(item => item.key === "profile" && item.can_open) &&
        data.capabilities.some(item => item.key === "sources" && item.can_open) &&
        <FinancialSourceSettings key={business.id} business={business} />}
      {report.isPending && activeSettingsSection === id && <LoadingState />}
      {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} retrying={report.isFetching} />}
      {data && <>
        {sameBusiness && preference.error && <ErrorState inFlow error={preference.error} />}
        <section className="fin-group">
          <div className="fin-bar"><h2>{t("fin.companySettings")}</h2><span className="fin-note">{data.currency} · {data.timezone}</span></div>
          {items.length === 0 && !showPayroll ? <EmptyState title={t("financeCapabilities.empty")} /> :
            <Records rows={items} label={t("fin.capabilities")} rowKey={row => row.key} columns={[
              { title: t("fin.section"), cell: row => <strong>{t(links[row.key][0])}</strong> },
              { title: t("fin.status"), cell: row => <span className={"fin-tag " + (row.state === "available" ? "ok" :
                row.state === "setup_required" || row.state === "needs_review" ? "warn" : "")}>{t(`financeCapabilities.${row.state}`)}</span> },
              { title: t("fin.actions"), cell: row => {
                const [label, href] = links[row.key];
                return row.can_open ? <Link to={href} className="fin-ctrl" reloadDocument={row.key === "profile"}
                  aria-label={t("financeCapabilities.open") + " " + t(label)}>{t("financeCapabilities.open")}</Link> : "—";
              } },
            ]} />}
          {showPayroll && <div className="fin-bar">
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
          </div>}
        </section>
      </>}
      </FinanceScreen>
      <Dialog title={t("settings.navigationTitle")} size="sm" open={navigation} onClose={() => setNavigation(false)} backdropBlur={false} fitVisualViewport>
        <SettingsNavigation activeSettingsSection={model.activeSettingsSection} navigationTitle={model.t("settings.navigationTitle")}
          setActiveSettingsSection={next => { setNavigation(false); model.setActiveSettingsSection(next); }}
          employeeDraft={model.employeeDraftState} translatedSettingsGroups={model.translatedSettingsGroups}
          translatedSettingsSections={model.translatedSettingsSections} />
      </Dialog>
    </div>
  </FinanceLayout>;
}
