import { useQuery } from "@tanstack/react-query";
import { CalendarClock, ChevronRight, Copy, Mail, Pencil, Phone, Plus, TriangleAlert, Wallet } from "lucide-react";
import { useState, type ReactNode } from "react";
import { analyticsApi } from "../../api/analytics";
import { BookingAllergyProbes } from "../../components/forms/BookingAllergyProbes";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { isManualDentalFinance } from "../../lib/financePilot";
import { useI18n } from "../../lib/i18n";
import { canViewFinanceAmounts, hasPermission } from "../../lib/permissions";
import { taskTitle } from "../../lib/taskCopy";
import type { Appointment, Client, Task } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { Banner, Block, Button, Head, Icon, LinkBtn, Row, Sheet, Status } from "./elements";
import { useVisitLabels } from "./visitContext";

export function VisitRows({ items, zone, compact = false, onVisit, onBooking }: {
  items: Appointment[]; zone: string; compact?: boolean; onVisit: (visit: Appointment) => void; onBooking?: (visit: Appointment) => void;
}) {
  const { t } = useI18n();
  const { date, interval, reason } = useVisitLabels(zone);
  return <div className={"record-list " + (compact ? "compact" : "")} role="list">
    {items.map(visit => <div role="listitem" className="record-line" key={visit.id}>
      <button type="button" className="record" data-visit-id={visit.id} onClick={() => onVisit(visit)}>
        <span className="rec-date"><strong>{date(visit.start_at, true)}</strong><small>{interval(visit)}{!compact && " / № " + visit.id}</small></span>
        <span className="rec-desc"><strong>{compact ? visit.service_name || reason(visit) : reason(visit)}</strong>
          <small>{compact ? visit.resource_name : visit.service_name === reason(visit)
            ? <span className="provider-extra">{visit.resource_name}</span> : visit.service_name || t("dental.page.noService")}</small></span>
        <small className="provider-mobile">{[compact ? null : visit.resource_name, visit.branch_name].filter(Boolean).join(" / ")}</small>
        <span className="rec-provider">{compact ? <span>{visit.branch_name}</span> : <><strong>{visit.resource_name}</strong><small>{visit.branch_name}</small></>}</span>
        <Status visit={visit} /><ChevronRight className="right-chev" size={17} aria-hidden />
      </button>
      {!compact && onBooking && <Icon label={t("dental.page.recordWindow", { id: visit.id })} icon={CalendarClock} onClick={() => onBooking(visit)} />}
    </div>)}
  </div>;
}

export function Contacts({ client, edit, profile }: { client: Client; edit?: () => void; profile?: () => void }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [copy, setCopy] = useState("");
  const [copied, setCopied] = useState(false);
  const phones = client.booking_contacts?.phones ?? [];
  const preferred = phones.find(item => item.phone === client.booking_contacts?.preferred_phone);
  const phone = preferred?.phone || client.phone || phones[0]?.phone;
  const channel = [client.whatsapp_id && "WhatsApp", client.telegram_id && "Telegram", client.instagram_id && "Instagram"].filter(Boolean);
  const note = hasPermission(user, client.business, "clients", "view_notes") && client.notes;
  async function copyText(value: string) {
    try { await navigator.clipboard.writeText(value); setCopied(true); }
    catch { setCopy(value); }
  }
  const displayPhone = (value: string) => {
    const digits = value.replace(/[\s()-]/g, "");
    return /^\+7\d{10}$/.test(digits) ? digits.replace(/^(\+7)(\d{3})(\d{3})(\d{2})(\d{2})$/, "$1 $2 $3 $4 $5") : value;
  };
  const number = (value: string, label: string) => <div className="phone-row" key={value}><Phone size={18} aria-hidden />
    <div className="grow"><strong><a href={"tel:" + value.replace(/[^+\d]/g, "")}>{displayPhone(value)}</a></strong><small>{label}</small></div>
    <Icon icon={Copy} label={t("dental.page.copyPhone")} onClick={() => void copyText(value)} /></div>;
  const email = client.email && <div className="flex email"><Mail size={17} aria-hidden />
    <span className="grow"><a href={"mailto:" + client.email}>{client.email}</a></span>
    <Icon icon={Copy} label={t("dental.page.copyEmail")} onClick={() => void copyText(client.email)} /></div>;
  const contacts = [...new Set([client.phone, ...phones.map(item => item.phone)].filter(Boolean))];
  return <Block className="contacts">
    <Head title={t("dental.page.contacts")}>{edit && <Icon icon={Pencil} label={t("dental.page.editContact")} onClick={edit} />}</Head>
    {phone ? number(phone, [preferred ? t(`dental.page.role.${preferred.role}`) : t("dental.page.phone"), ...channel].join(" / "))
      : <p className="hint">{t("dental.page.noPhone")}</p>}
    {email}
    {note && <p className="hint personal-note">{note}</p>}
    {copied && <span className="sr" role="status">{t("dental.page.copied")}</span>}
    <div className="spread">
      <LinkBtn onClick={() => setOpen(true)}>{t("dental.page.allContacts")} <ChevronRight size={15} aria-hidden /></LinkBtn>
      {profile && <LinkBtn onClick={profile}>{t("dental.page.representatives")}</LinkBtn>}
    </div>
    {open && <Sheet title={t("dental.page.allContacts")} desc={client.full_name} onClose={() => setOpen(false)}
      footer={edit && <Button icon={Pencil} onClick={() => { setOpen(false); edit(); }}>{t("dental.page.editContact")}</Button>}>
      {contacts.map(value => {
        const entry = phones.find(item => item.phone === value);
        return number(value, [entry ? t(`dental.page.role.${entry.role}`) : t("dental.page.phone"),
          value === phone && t("dental.page.primaryPhone")].filter(Boolean).join(" / "));
      })}
      {email}
      {!contacts.length && !email && !channel.length && <p>{t("dental.page.contactAbsent")}</p>}
      {channel.length > 0 && <p>{channel.join(", ")}</p>}
      {note && <p>{note}</p>}
    </Sheet>}
    {copy && <Sheet title={t("dental.page.contacts")} onClose={() => setCopy("")}>
      <input readOnly aria-label={t("dental.page.contacts")} onFocus={event => event.currentTarget.select()} value={copy} />
    </Sheet>}
  </Block>;
}

export function Allergy({ visit, zone, text, compact = false, allowProbes = true }: {
  visit?: Appointment; zone: string; text?: string; compact?: boolean; allowProbes?: boolean;
}) {
  const { t } = useI18n();
  const { date } = useVisitLabels(zone);
  const { user } = useAuth();
  const summary = text && <Banner kind="alert" icon={TriangleAlert} title={text} desc={t("dental.page.fromCard")} />;
  if (!visit?.client || !visit.branch || !allowProbes || !user?.capabilities?.[String(visit.business)]?.medical_workspace?.record_registry) return summary || null;
  return <BookingAllergyProbes appointmentId={visit.id} businessId={visit.business} branchId={visit.branch} clientId={visit.client}
    timeZone={zone} renderTrigger={({ latest, open, disabled, available }) => {
      if (!text && !latest) return available && !compact ? <LinkBtn onClick={open} disabled={disabled}>{t("dental.page.probes")}</LinkBtn> : null;
      return <Banner title={text || t("dental.page.probesPresent")} icon={TriangleAlert} kind={"alert" + (compact ? " short" : "")}
        desc={compact ? undefined : latest ? t("dental.page.lastProbe", { date: date(latest, true) }) : t("dental.page.fromCard")}>
        {available && <LinkBtn onClick={open} disabled={disabled} data-testid="booking-allergy-probes" aria-haspopup="dialog">
          {t(compact ? "dental.page.details" : "dental.page.probes")}<ChevronRight size={15} aria-hidden />
        </LinkBtn>}
      </Banner>;
    }} />;
}

export function Tasks({ tasks, count, zone, add, all, failed, inspect }: {
  tasks: Task[]; inspect: (id: number) => void; count?: number; zone: string; add?: () => void; all?: () => void; failed?: boolean;
}) {
  const { t } = useI18n();
  const { day, today, date, clock } = useVisitLabels(zone);
  const active = tasks.filter(item => !["done", "cancelled"].includes(item.status));
  const total = count ?? active.length;
  return <Block className="tasks">
    <Head title={t("nav.tasks") + (!failed && total ? " (" + total + ")" : "")}>
      {add && <Icon icon={Plus} label={t("dental.page.newTask")} onClick={add} />}
    </Head>
    {failed ? <small>{t("dental.page.unavailable")}</small> : !active.length && all && <small>{t("dental.page.noTasks")}</small>}
    {active.slice(0, 2).map(task => {
      const late = task.due_at && Date.parse(task.due_at) < Date.now();
      const due = task.due_at;
      return <Row key={task.id} className="task-row" label={taskTitle(task, t)} detail={<>
        <span className={late ? "error" : ""}>{late && t("dental.page.late") + ", "}
          {due ? (day(due) === today ? t("dental.page.today") : date(due)) + ", " + clock(due) : t("tasks.dueNone")}</span>
        {task.assignee_name && " / " + task.assignee_name}</>} onClick={() => inspect(task.id)} />;
    })}
    {all && <LinkBtn onClick={all}>{t("dental.page.allTasks")} <ChevronRight size={15} aria-hidden /></LinkBtn>}
  </Block>;
}

// The journal is paginated. Only use the same complete balance reports as BookingAccount.
function AccountValue({ business, client, user, zone, kind, visit }: {
  business: number; client: number; user: number; zone: string; kind: "advances" | "receivables"; visit?: number;
}) {
  const { t, language } = useI18n();
  const filters = { client: String(client), as_of: useVisitLabels(zone).today };
  const report = useQuery({
    queryKey: ["finance-balance", kind, user, business, filters],
    queryFn: ({ signal }) => analyticsApi.balances(business, kind, filters, signal), retry: false, gcTime: 0,
  });
  const rows = !report.error && !report.isFetching && report.data?.state === "ready"
    ? report.data.rows.filter(item => item.client === client && (kind === "advances" || item.id !== visit)) : undefined;
  const amount = rows && rows.every(item => !item.issue && item.balance != null && Number.isFinite(Number(item.balance)))
    ? rows.reduce((sum, item) => sum + Math.round(Number(item.balance) * 100), 0) / 100 : undefined;
  const currency = report.data?.currency;
  return <div><small>{t(kind === "advances" ? "dental.page.advance" : visit ? "booking.debt" : "dental.page.debt")}</small>
    <b className={kind === "receivables" && amount ? "debt" : ""}>{amount !== undefined && currency
      ? amount.toLocaleString(language, { maximumFractionDigits: 2 }) + " " + (currency === "KZT" ? "₸" : currency)
      : report.isFetching ? "…" : t("dental.page.notKnown")}</b>
    {report.error && <LinkBtn disabled={report.isFetching} onClick={() => void report.refetch()}>{t("common.retry")}</LinkBtn>}
  </div>;
}

export function Balance({ client, link, visit, pay, children }: {
  client: Client; link?: () => void; visit?: Appointment; pay?: () => void; children?: ReactNode;
}) {
  const { t } = useI18n();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  if (!business || business.id !== client.business || !user || !hasPermission(user, business.id, "payments") || !hasPermission(user, business.id, "clients")) return null;
  const amounts = isManualDentalFinance(business) && canViewFinanceAmounts(user, business.id) && hasPermission(user, business.id, "analytics");
  if (!amounts && !link && !pay && !children) return null;
  return <Block className="balance">
    <Head title={t("dental.page.patientBalance")}>
      {children}
      {link && <LinkBtn onClick={link}>{t("dental.page.toPayment")} <ChevronRight size={15} aria-hidden /></LinkBtn>}
    </Head>
    {amounts && <div className="metrics">{(["receivables", "advances"] as const).map(kind =>
      <AccountValue key={kind} business={business.id} user={user.id} client={client.id} zone={business.timezone} kind={kind} visit={visit?.id} />)}</div>}
    {visit && pay && <Button icon={Wallet} onClick={pay}>{t("dental.page.manageBalance", { id: visit.id })}</Button>}
  </Block>;
}
