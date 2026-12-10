import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { normalizeAppError } from "../../../api/appError";
import { bookingPreparationApi, type BookingTemplateOption } from "../../../api/bookingPreparation";
import type { StockKitIdentity, StockKitVersion } from "../../../api/stock";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { Textarea } from "../../../components/ui/Textarea";
import type { BookingPreview } from "../../../components/forms/AppointmentForm";
import { BookingSecondAssignment, type SecondDraft } from "../../../components/forms/BookingVisitExtras";
import { formatMoney } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { VisitStockPicker, type PickedStock } from "../../management/VisitStockPanel";
import { StockKitPicker } from "../../management/StockKitPicker";
import type { PaymentPreparation } from "../../payments/PaymentForm";
import { CalendarPatientPlans } from "./CalendarPatientPlans";

export const extraBookingTabs = ["tasks", "family", "identity", "referrals"] as const;
export type ExtraBookingTab = typeof extraBookingTabs[number];
export type BookingPreviewTab = ExtraBookingTab | "payment" | "materials" | "plan" | "team" | "documents";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="min-w-0 space-y-2 rounded-card border border-platforma-border bg-surface-card p-4">
    <h4 className="font-semibold">{title}</h4>
    {children}
  </section>;
}

const Empty = ({ children }: { children: ReactNode }) => <p className="rounded-control bg-surface-muted px-3 py-2 text-sm text-platforma-subtle">{children}</p>;

export function CalendarBookingPreview({ tab, value, businessId, userId, currency, openChild, assistant, onAssistantChange, second,
  onSecondChange, busy, preparationEnabled, payment, onPayment, stock, canPrepareStock, onStock, kit, onKit, template, onTemplate }: {
  tab: BookingPreviewTab; value?: BookingPreview; currency: string; openChild?: () => void;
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
  const inactive = (key: string) => <Button type="button" disabled>{copy(key)}</Button>;
  const description = (key: string) => <p className="text-sm text-platforma-subtle">{copy(key)}</p>;
  const heading = (title: string, hint: string, action?: string) => <header className="flex flex-wrap items-start justify-between gap-2">
    <div><h3 className="text-base font-semibold">{copy(title)}</h3>{description(hint)}</div>
    {action && inactive(action)}
  </header>;
  const emptySection = (title: string, message: string) => <Section title={copy(title)}><Empty>{copy(message)}</Empty></Section>;
  const facts = (rows: Array<[string, string | undefined]>) => <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm">
    {rows.map(([label, text]) => <div key={label} className="min-w-0 break-words">
      <dt className="text-platforma-subtle">{label}</dt><dd>{text || t("medical.booking.unspecified")}</dd>
    </div>)}
  </dl>;
  switch (tab) {
    case "payment": {
      const draft = payment ?? { amount: value?.service?.price ?? "", note: "", method: "cash" };
      const price = Number(value?.service?.price ?? 0);
      return <>
        {heading("calculation", !preparationEnabled ? "preparationUnavailable" : onPayment ? "paymentPreparationHint" : "paymentHint")}
        <dl className="grid grid-cols-3 gap-2">
          {([["charged", price], ["paid", 0], ["due", price]] as const).map(([key, amount]) => <div key={key} className="min-w-0 rounded-control bg-surface-muted p-3 last:bg-brand-50">
            <dt className="text-xs text-platforma-subtle">{copy(key)}</dt>
            <dd className="break-words text-base font-semibold sm:text-xl">{formatMoney(amount, currency, language)}</dd>
          </div>)}
        </dl>
        <Section title={copy("charges")}><Empty>{value?.service?.title || copy("noCharges")}</Empty></Section>
        {onPayment && <Section title={copy("paymentPreparation")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label={`${t("payments.amount")} (${currency})`} inputMode="decimal" maxLength={16} value={draft.amount} disabled={busy}
              onChange={event => onPayment({ ...draft, amount: event.target.value })} />
            <Select portal label={t("payments.method")} disabled={busy} value={draft.method}
              options={(["cash", "card", "transfer", "other"] as const).map(value => ({ value, label: t(`payments.method.${value}`) }))}
              onChange={event => onPayment({ ...draft, method: event.target.value as PaymentPreparation["method"] })} />
          </div>
          <Textarea label={t("payments.note")} rows={2} maxLength={1000} value={draft.note} disabled={busy}
            onChange={event => onPayment({ ...draft, note: event.target.value })} />
        </Section>}
        {emptySection("paymentLog", "noPayments")}
      </>;
    }
    case "materials":
      return <>
        {heading("visitMaterials", !preparationEnabled ? "preparationUnavailable" : canPrepareStock ? "stockPreparationHint" : "materialsHint")}
        <Section title={copy("branchStock")}>
          {value?.branchId && canPrepareStock ? <>
            <StockKitPicker key={`${value.branchId}:${value.service?.id ?? ""}`}
              business={businessId} branch={value.branchId} service={value.service?.id} applied={kit}
              hasMaterials={stock.length > 0} disabled={busy} onApply={onKit} />
            <VisitStockPicker key={value.branchId} business={businessId} scope={{ branch: value.branchId }}
              picked={stock} onChange={onStock} disabled={busy} />
          </> : <Empty>{canPrepareStock ? copy("chooseBranch") : t("medical.clinical.readOnly")}</Empty>}
        </Section>
        {emptySection("stockLog", "noStockMoves")}
      </>;
    case "plan":
      return <>
        {heading("treatmentPlan", "planHint")}
        {value?.patientId && <CalendarPatientPlans key={value.patientId} businessId={businessId} clientId={value.patientId} userId={userId} />}
        {emptySection("linkedSteps", "noSteps")}
      </>;
    case "team":
      return <>
        {heading("visitTeam", "teamEditHint")}
        <Section title={copy("scheduleAssignment")}>
          {facts([[t("medical.booking.draft.doctor"), value?.doctor], [t("calendar.shiftRoom"), value?.room]])}
          <Select portal label={t("medical.booking.assistant")} value={assistant} disabled={busy}
            options={[{ value: "", label: t(value?.assistants?.length ? "medical.booking.unspecified" : "medical.booking.draft.noAssistants") },
              ...(value?.assistants || []).map(row => ({ value: row.id, label: row.name }))]}
            onChange={event => onAssistantChange(event.target.value)} />
          <BookingSecondAssignment second={second} setSecond={onSecondChange} doctors={value?.secondDoctors || []}
            rooms={value?.secondRooms || []} disabled={busy} showOvertime={false} />
        </Section>
      </>;
    case "documents":
      return <>
        {heading("visitDocuments", "documentsHint")}
        {emptySection("currentVisit", "noDocuments")}
        <Section title={copy("templates")}>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface-muted p-3">
            <div><p className="font-semibold">{copy("consent")}</p>{description("consentHint")}</div>
          </div>
          {!preparationEnabled ? description("preparationUnavailable") : value?.branchId ?
            <BookingTemplatePicker key={value.branchId} business={businessId} branch={value.branchId} userId={userId}
              value={template} onChange={onTemplate} disabled={busy} /> : description("chooseTemplateBranch")}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface-muted p-3">
            <div><p className="font-semibold">{copy("dentalForm")}</p>{description("dentalFormHint")}</div>
            <span className="rounded-full border border-platforma-border px-2 py-1 text-xs">{copy("awaitingCompletion")}</span>
          </div>
        </Section>
      </>;
    case "tasks":
      return <>
        {heading("visitTasks", "tasksHint", "createTask")}
        {emptySection("activeTasks", "noTasks")}
      </>;
    case "family":
      return <>
        {heading("familyTitle", "familyHint")}
        <div className="grid gap-4 sm:grid-cols-2">
          {emptySection("relatedPatients", "relatedHint")}
          <Section title={copy("authority")}>
            {value?.child ? <>
              {facts([[t("medical.booking.representativeName"), value.representative],
                [t("medical.booking.relationship"), value.relationship ? t(`medical.booking.${value.relationship}`) : undefined]])}
              {description("requiresReview")}
            </> : <Button type="button" variant="secondary" onClick={openChild} disabled={!openChild}>{copy("openChild")}</Button>}
          </Section>
        </div>
      </>;
    case "identity":
      return <>
        {heading("identityTitle", "identityHint")}
        <Section title={copy("enteredData")}>
          {facts([[t("appointment.client"), value?.patient], [t("medical.iin"), value?.maskedIin], [copy("identity"), copy("requiresReview")]])}
        </Section>
        <Section title={copy("externalLookup")}><Empty>{copy("noProvider")}</Empty></Section>
      </>;
    case "referrals":
      return <>
        {heading("referrals", "referralsHint")}
        <div className="grid gap-4 sm:grid-cols-2">
          {emptySection("referralList", "noReferrals")}
          {emptySection("labWork", "noLabWork")}
        </div>
      </>;
  }
}

function BookingTemplatePicker({ business, branch, userId, value, onChange, disabled }: {
  business: number; branch: number; userId?: number; value?: BookingTemplateOption;
  onChange: (value?: BookingTemplateOption) => void; disabled: boolean;
}) {
  const { t } = useI18n();
  const [before, setBefore] = useState<number[]>([]);
  const cursor = before.at(-1);
  const templates = useQuery({ queryKey: ["calendar-booking-templates", business, branch, userId, cursor], retry: false, gcTime: 0,
    queryFn: ({ signal }) => bookingPreparationApi.templates(business, branch, cursor, signal) });
  if (templates.isPending) return <LoadingState />;
  if (templates.error && normalizeAppError(templates.error).category === "permission") {
    return <p className="text-sm text-platforma-subtle" role="status">{t("medical.booking.draft.templateAccess")}</p>;
  }
  if (templates.error) return <ErrorState inFlow error={templates.error} onReadRetry={() => templates.refetch()} />;
  if (!templates.data.results.length && !cursor && !value) {
    return <p className="text-sm text-platforma-subtle" role="status">{t("medical.documents.noTemplates")}</p>;
  }
  const rows = value && !templates.data.results.some(row => row.version_id === value.version_id) ? [value, ...templates.data.results] : templates.data.results;
  return <>
    <Select portal label={t("medical.booking.draft.chooseTemplate")} disabled={disabled || !rows.length} value={value?.version_id ?? ""}
      options={[{ value: "", label: t(rows.length ? "medical.booking.unspecified" : "medical.documents.noTemplates") },
        ...rows.map(row => ({ value: row.version_id, label: `${row.title} · ${t("medical.templates.version", { revision: row.revision })}` }))]}
      onChange={event => onChange(rows.find(row => row.version_id === Number(event.target.value)))} />
    {(before.length > 0 || templates.data.next_before_id) && <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" disabled={disabled || !before.length} onClick={() => setBefore(before.slice(0, -1))}>{t("pagination.previous")}</Button>
      <Button type="button" variant="secondary" disabled={disabled || !templates.data.next_before_id}
        onClick={() => { if (templates.data.next_before_id) setBefore([...before, templates.data.next_before_id]); }}>{t("pagination.next")}</Button>
    </div>}
  </>;
}
