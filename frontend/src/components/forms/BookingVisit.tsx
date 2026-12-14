import { ArrowUpRight, ChevronDown } from "lucide-react";
import { createContext, useContext, useId, useState, type ReactNode } from "react";

import type { PatientAdministration } from "../../api/medicalPatients";
import type { BookingContacts } from "../../types/crm";
import { useI18n } from "../../lib/i18n";
import { Modal } from "../ui/Modal";
import { Select } from "../ui/Select";
import { Input } from "../ui/Input";
import { BookingContactsEditor, bookingPhoneKey, bookingPhoneOptions, BookingWhatsAppLink, type BookingContactControls } from "./BookingVisitExtras";

// The trigger lives in the dialog's More menu. Fields stay bound to their owning form.
export const VisitDetailsContext = createContext<null | (() => void)>(null);

export function VisitDetails({ children }: { children: ReactNode }) {
  const close = useContext(VisitDetailsContext);
  const { t } = useI18n();
  if (!close) return null;
  return <Modal open title={t("booking.visitUI.moreFields")} onClose={close}>
    <div className="grid gap-3">{children}</div>
  </Modal>;
}

export function VisitHead({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="visit-head"><h3>{title}</h3>{children}</div>;
}

export function VisitPatient({ controls, children }: { controls?: ReactNode; children: ReactNode }) {
  const { t } = useI18n();
  return <section className="visit-column visit-patient" data-testid="booking-patient-card">
    <VisitHead title={t("appointment.client")}>{controls}</VisitHead>
    {children}
  </section>;
}

export function VisitLinks({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return <section className="visit-column visit-links">
    <VisitHead title={t("medical.booking.catalog.links")} />
    {children}
  </section>;
}

export function VisitIdentity({ name, cardId, birth, description }: {
  name: string; cardId?: number | string; birth?: string; description?: string;
}) {
  const { t } = useI18n();
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  return <div className="bk-person visit-identity">
    <span aria-hidden="true" className="bk-avatar">{initials}</span>
    <div><strong>{name}</strong>
      {(cardId || description) && <small>{[
        cardId && t("booking.visitUI.identityLine", { id: cardId }),
        birth?.split("-").reverse().join("."), description,
      ].filter(Boolean).join(" / ")}</small>}
    </div>
  </div>;
}

function displayPhone(phone: string) {
  const digits = phone.replace(/[\s()-]/g, "");
  return /^\+7\d{10}$/.test(digits) ? digits.replace(/^(\+7)(\d{3})(\d{3})(\d{2})(\d{2})$/, "$1 $2 $3 $4 $5") : phone;
}

// Parent fields can duplicate a labelled phone. Keep the name and phone together
// when expanding that contact, without inferring any legal relationship.
function VisitParents({ identity, contacts, withContact = false }: {
  identity?: PatientAdministration; contacts?: BookingContacts; withContact?: boolean;
}) {
  const { t } = useI18n();
  const data = identity?.demographics;
  return <>{(["mother", "father"] as const).map(parent => {
    const name = data?.[`${parent}_name`];
    const phone = data?.[`${parent}_phone`];
    const listed = !!phone && !!contacts?.phones.some(row => row.role === parent && bookingPhoneKey(row.phone) === bookingPhoneKey(phone));
    return listed === withContact && (name || phone) ? <Input key={parent} label={t(`calendar.card.${parent}_name`)}
      value={[name, phone].filter(Boolean).join(" · ")} readOnly /> : null;
  })}</>;
}

export function VisitContact({ phone, contacts, identity, editor }: {
  phone: string; contacts: BookingContacts; identity?: PatientAdministration; editor?: BookingContactControls;
}) {
  const { t } = useI18n();
  const controls = useId();
  const [expanded, setExpanded] = useState(!contacts.phones.length);
  const visible = expanded || !contacts.phones.length;
  const preferred = !visible ? bookingPhoneOptions(phone, contacts.phones).get(contacts.preferred_phone) : undefined;
  const number = preferred?.phone || phone;
  const role = preferred && preferred.role !== "patient" ? t(`medical.booking.contactRole.${preferred.role}`) : "";
  const label = [t("medical.booking.draft.contactPhone"), role].filter(Boolean).join(" · ");
  return <>
    <div className="visit-contact">
      <Input label={label} value={displayPhone(number)} type="tel" readOnly />
      {contacts.phones.length > 0 && <button className="visit-more-phones platforma-focus-ring" type="button"
        aria-controls={controls} aria-expanded={visible} aria-label={t("medical.booking.contacts") + " (" + contacts.phones.length + ")"}
        title={t("medical.booking.contacts")} onClick={() => setExpanded(!visible)}>
        +{contacts.phones.length} <ChevronDown size={14} aria-hidden />
      </button>}
      <BookingWhatsAppLink phone={number} />
    </div>
    <div id={controls} className="contents">
      <BookingContactsEditor primary={phone} value={contacts} {...editor} collapsed={!visible} onExpand={() => setExpanded(true)} />
      {visible && <VisitParents identity={identity} contacts={contacts} withContact />}
    </div>
  </>;
}

export function VisitLockedSelect({ label, value }: { label: string; value?: string | null }) {
  const { t } = useI18n();
  return <Select label={label} value={value || ""} disabled
    options={[{ value: value || "", label: value || t("medical.booking.unspecified") }]} />;
}

// An empty response does not distinguish a missing record from a restricted number.
export function VisitRecordNumber({ number }: { number?: string | null }) {
  const { t } = useI18n();
  if (number === undefined) return null;
  const visibleNumber = number?.trim();
  return <Input label={t("booking.visitUI.cardNumber")} value={visibleNumber ? `№ ${visibleNumber}` : ""}
    placeholder={visibleNumber ? undefined : t("booking.visitUI.numberUnavailable")} readOnly />;
}

export function VisitDemographics({ identity, contacts }: { identity: PatientAdministration; contacts?: BookingContacts }) {
  const { t } = useI18n();
  const data = identity.demographics;
  const sex = data?.sex;
  return <>
    <div className="visit-pair">
      <Input className="visit-birth" label={t("medical.birth")} value={data?.date_of_birth?.split("-").reverse().join(".") || ""} readOnly />
      <VisitLockedSelect label={t("medical.sex")} value={sex === "male" || sex === "female" ? t(`medical.booking.${sex}`) : sex || ""} />
    </div>
    <Input label={t("medical.iin")} value={identity.iin ? `•••• ${identity.iin.slice(-4)}` : ""}
      placeholder={t("booking.visitUI.notProvided")} readOnly />
    <Input label={t("medical.address")} value={data?.address || ""} readOnly />
    <VisitParents identity={identity} contacts={contacts} />
  </>;
}

export function VisitCardActions({ identity, open }: { identity?: PatientAdministration; open?: () => void }) {
  const { t } = useI18n();
  const verified = identity?.identity_status === "verified";
  if (!identity && !open) return null;
  return <div className="visit-card-actions">
    {identity && <span className="visit-verification" data-verified={verified}>
      {t(verified ? "medical.verified" : "booking.visitUI.needsCheck")}
    </span>}
    {open && <button className="visit-link" type="button" onClick={open}>
      {t("booking.visitUI.openCard")} <ArrowUpRight size={14} aria-hidden />
    </button>}
  </div>;
}

export function VisitNotesToggle({ patient, onChange }: { patient: boolean; onChange: (value: boolean) => void }) {
  const { t } = useI18n();
  return <div className="bk-segment" role="group" aria-label={t("appointment.notes")}>
    <button type="button" aria-pressed={!patient} onClick={() => onChange(false)}>{t("medical.booking.visitNote")}</button>
    <button type="button" aria-pressed={patient} onClick={() => onChange(true)}>{t("medical.booking.surface.aboutPatient")}</button>
  </div>;
}
