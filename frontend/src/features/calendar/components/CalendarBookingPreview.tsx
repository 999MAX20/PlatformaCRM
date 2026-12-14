import { BookingPatientInfo } from "./BookingPatientInfo";
import { BookingTasks } from "./BookingTasks";
import { BookingAccount, PatientLedger } from "./BookingAccount";
import { BookingDocumentSection, BookingTemplateOptions } from "../../medical/documents/BookingDocumentCatalog";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useContext, useState, type ReactNode } from "react";
import { normalizeAppError } from "../../../api/appError";
import { bookingPreparationApi, type BookingTemplateOption } from "../../../api/bookingPreparation";
import type { StockKitIdentity, StockKitVersion } from "../../../api/stock";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { Textarea } from "../../../components/ui/Textarea";
import type { BookingPreview } from "../../../components/forms/AppointmentForm";
import { BookingTeam } from "./BookingTeam";
import type { SecondDraft } from "../../../components/forms/BookingVisitExtras";
import { formatBookingMoney } from "./BookingPaymentSummary";
import { useI18n } from "../../../lib/i18n";
import { BookingMaterials } from "./BookingMaterials";
import type { PickedStock } from "../../management/VisitStockPanel";
import { StockKitPicker } from "../../management/StockKitPicker";
import type { PaymentPreparation } from "../../payments/PaymentForm";
import { CalendarPatientPlans } from "./CalendarPatientPlans";
import { CalendarDocumentTabs, CalendarPatientDocumentHistory, CalendarDraftSystemForms } from "./CalendarVisitDocuments";

export const extraBookingTabs = ["tasks", "family", "identity"] as const;
export type ExtraBookingTab = typeof extraBookingTabs[number];
export type BookingPreviewTab = ExtraBookingTab | "payment" | "materials" | "plan" | "team" | "documents";

const Empty = ({ children }: { children: ReactNode }) => <p className="rounded-control bg-surface-muted px-3 py-2 text-sm text-platforma-subtle">{children}</p>;

export function CalendarBookingPreview({ goVisit, changeSlot, schedule, tab, value, businessId, userId, currency, timezone, openLedger, openPatientPath, openPatientData, canSeePaymentAmounts, canReconcile, openChild, assistant, onAssistantChange, second,
  onSecondChange, busy, preparationEnabled, payment, onPayment, stock, canPrepareStock, onStock, kit, onKit, template, onTemplate }: {
  schedule: string; changeSlot: (doctor?: number) => void;
  goVisit: () => void; tab: BookingPreviewTab; value?: BookingPreview; currency: string; openChild?: () => void;
  timezone: string; canSeePaymentAmounts: boolean; canReconcile: boolean; openPatientPath?: (path: string) => void;
  openPatientData?: () => void;
  openLedger?: () => void;
  businessId: number; userId?: number;
  assistant: string; onAssistantChange: (value: string) => void; busy: boolean;
  preparationEnabled: boolean;
  second: SecondDraft; onSecondChange: (value: SecondDraft) => void;
  payment?: PaymentPreparation; onPayment?: (draft: PaymentPreparation) => void;
  stock: PickedStock; canPrepareStock: boolean; onStock: (draft: PickedStock) => void;
  kit?: StockKitIdentity; onKit: (version: StockKitVersion) => void;
  template?: BookingTemplateOption; onTemplate: (template?: BookingTemplateOption) => void;
}) {
  const { t, language } = useI18n();
  const copy = (key: string) => t(`medical.booking.draft.${key}`);
  const description = (key: string) => <p className="text-sm text-platforma-subtle">{copy(key)}</p>;
  switch (tab) {
    case "payment": {
      if (!canSeePaymentAmounts) return <Empty>{t("medical.page.accessDenied")}</Empty>;
      const draft = payment ?? { amount: value?.service?.price ?? "", note: "", method: "cash" };
      const price = Number(value?.service?.price ?? 0);
      return <div className="bk-payments">
        <div className="bk-dual"><section className="bk-payment-preparation">
          <h3>{copy("paymentPreparation")}</h3>
          {value?.service ? <div className="bk-line"><span>{value.service.title}</span><strong>{formatBookingMoney(price, currency, language)}</strong></div>
            : <p className="bk-empty">{t("booking.noPrice")}</p>}
          <small>{copy(!preparationEnabled ? "preparationUnavailable" : onPayment ? "paymentPreparationHint" : "paymentHint")}</small>
          {onPayment && <>
            <Input label={`${t("payments.amount")}, ${currency === "KZT" ? "₸" : currency}`} inputMode="decimal" maxLength={16}
              placeholder={language === "en" ? "0.00" : "0,00"} value={draft.amount} disabled={busy}
              onChange={event => onPayment({ ...draft, amount: event.target.value })} />
            <Select portal label={t("payments.method")} disabled={busy} value={draft.method}
              options={(["cash", "card", "transfer", "other"] as const).map(value => ({ value, label: t(`payments.method.${value}`) }))}
              onChange={event => onPayment({ ...draft, method: event.target.value as PaymentPreparation["method"] })} />
            <Textarea label={t("crmCard.comment")} rows={4} maxLength={1000} value={draft.note} disabled={busy}
              placeholder={t("booking.optional")} onChange={event => onPayment({ ...draft, note: event.target.value })} />
          </>}
        </section>
        <BookingAccount businessId={businessId} client={value?.patientId ? { id: value.patientId, label: value.patient || "" } : undefined} onChoose={goVisit} openLedger={openLedger} />
        </div>
        {value?.patientId && userId && <section className="bk-payment-history">
          <h3>{t("booking.history")}</h3>
          <PatientLedger key={value.patientId} scope={{ business: businessId, client: value.patientId, user: userId, zone: timezone }} />
        </section>}
      </div>;
    }
    case "materials": {
      if (!value?.branchId) return <Empty>{copy("chooseBranch")}</Empty>;
      if (!canPrepareStock) return <Empty>{preparationEnabled ? copy("materialsHint") : copy("preparationUnavailable")}</Empty>;
      return <BookingMaterials key={value.branchId} business={businessId} branch={value.branchId} branchName={value.branch}
        selectedPatient={!!value.patientId} picked={stock} onChange={onStock} disabled={busy}
        kit={<StockKitPicker key={value.service?.id ?? ""} business={businessId} branch={value.branchId}
          service={value.service?.id} applied={kit} hasMaterials={stock.length > 0} disabled={busy} onApply={onKit} />} />;
    }
    case "plan":
      return value?.patientId ? <CalendarPatientPlans key={value.patientId} businessId={businessId} clientId={value.patientId}
        userId={userId} patient={value.patient} timezone={timezone} /> : null;
    case "team":
      return <BookingTeam summary={schedule} busy={busy} draft={{ preview: value, assistant, setAssistant: onAssistantChange,
        second, setSecond: onSecondChange, changeSlot }} />;
    case "documents":
      return <CalendarDocumentTabs documents={<>
        <h3>{copy("visitDocuments")}</h3>
        {!value?.patientId ? <>
          <p className="bd-empty">{t("medical.booking.docs.choose")}</p>
          <button type="button" className="bd-button justify-self-start" onClick={goVisit}>{t("medical.booking.docs.pick")}</button>
        </> : <>
          <small>{t("medical.booking.docs.afterSave")}</small>
          {openPatientPath && <CalendarPatientDocumentHistory key={value.patientId} businessId={businessId}
            userId={userId} clientId={value.patientId} timezone={timezone} disabled={busy} openPath={openPatientPath} />}
        </>}
      </>} templates={!preparationEnabled ? description("preparationUnavailable") : value?.branchId ?
        <BookingTemplatePicker key={value.branchId} business={businessId} branch={value.branchId} userId={userId}
          value={template} onChange={onTemplate} disabled={busy} /> : description("chooseTemplateBranch")}
        system={<CalendarDraftSystemForms patientId={value?.patientId} openPath={openPatientPath}
          busy={busy} canViewPayments={canSeePaymentAmounts} canReconcile={canReconcile} />} />;
    case "tasks":
      return value?.patientId && <BookingTasks business={businessId} client={value.patientId} zone={timezone} />;
    case "family":
    case "identity":
      return <BookingPatientInfo draft business={businessId} branch={value?.branchId} patient={value?.patientId}
        name={value?.patient} phone={value?.phone} masked={value?.maskedIin} incompleteIin={value?.incompleteIin} family={tab === "family"}
        draftBirth={value?.birth} child={value?.child} visitDate={value?.date} timeZone={timezone}
        contactDraft={tab === "family" ? value?.contactDraft : undefined}
        prepareAction={openPatientData && <Button type="button" disabled={busy} variant="secondary" onClick={openPatientData}>{t("calendar.card.patientData")}</Button>}
        action={tab === "family" && openChild ? <Button variant="secondary" onClick={openChild}>{copy("openChild")}</Button>
          : <Button type="button" variant="secondary" onClick={event => {
              const root = event.currentTarget.closest('[role="dialog"]');
              goVisit();
              requestAnimationFrame(() => {
                const invalid = root?.querySelector<HTMLInputElement>('[data-testid="patient-registration"] input:invalid');
                const lookup = root?.querySelector<HTMLInputElement>(".bk-lookup input");
                const name = root?.querySelector<HTMLInputElement>('[data-booking-field="name"]');
                [invalid, lookup, name].find(input => input?.getClientRects().length)?.focus();
              });
            }}>{t(tab === "identity" ? "booking.toForm" : "medical.booking.surface.pick")}</Button>} />;
  }
}

export function BookingTemplatePicker({ business, branch, userId, value, onChange, disabled }: {
  business: number; branch: number; userId?: number; value?: BookingTemplateOption;
  onChange?: (value?: BookingTemplateOption) => void; disabled: boolean;
}) {
  const { t } = useI18n();
  const expanded = useContext(BookingDocumentSection) === "templates";
  const [filter, setFilter] = useState("");
  const query = expanded ? filter.trim().toLocaleLowerCase() : "";
  const templates = useInfiniteQuery({
    queryKey: ["calendar-booking-templates", business, branch, userId], retry: false, gcTime: 0,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => bookingPreparationApi.templates(business, branch, pageParam, signal),
    getNextPageParam: page => page.next_before_id ?? undefined,
  });
  if (templates.isPending) return <LoadingState />;
  if (templates.error && normalizeAppError(templates.error).category === "permission") {
    return <small role="status">{t("medical.booking.draft.templateAccess")}</small>;
  }
  if (templates.error) return <ErrorState inFlow error={templates.error} onReadRetry={() => templates.refetch()} />;
  const rows = templates.data.pages.flatMap(page => page.results).filter(row => row.title.toLocaleLowerCase().includes(query));
  return <>
    {expanded && <input type="search" className="bd-search" placeholder={t("medical.booking.docs.search")}
      aria-label={t("medical.booking.docs.search")} value={filter} maxLength={120} onChange={event => setFilter(event.target.value)} />}
    <BookingTemplateOptions rows={rows} value={value} onChange={onChange} disabled={disabled} filtered={!!query}
      nextPage={templates.hasNextPage && <Button variant="secondary" disabled={disabled || templates.isFetchingNextPage}
        onClick={() => void templates.fetchNextPage()}>{t("medical.templates.more")}</Button>} />
    {onChange && (rows.length > 0 || value) && <small>{t("medical.booking.docs.keep")}</small>}
    {!onChange && <small>{t("medical.booking.docs.requiresExam")}</small>}
  </>;
}
