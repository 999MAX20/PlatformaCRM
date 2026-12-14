import { skipToken, useQuery } from "@tanstack/react-query";
import { Phone, ShieldCheck, ShieldQuestion } from "lucide-react";
import type { ReactNode } from "react";
import { medicalPatientsApi, type PatientAdministration } from "../../../api/medicalPatients";
import { normalizeAppError } from "../../../api/appError";
import { bookingPhoneKey, bookingPhoneOptions } from "../../../components/forms/BookingVisitExtras";
import { isMinorOnVisit } from "../../../components/forms/bookingDateRules";
import { BookingReadFailure } from "../../../components/forms/BookingReadFailure";
import { LoadingState } from "../../../components/ui/StateViews";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { hasPermission } from "../../../lib/permissions";
import type { Client } from "../../../types";
import type { BookingContacts } from "../../../types/crm";
import { useAuth } from "../../auth/AuthProvider";
import "./bookingPatientInfo.css";

function contactLabel(phone?: string) {
  return phone?.replace(/^(\+7)(\d{3})(\d{3})(\d{2})(\d{2})$/, "$1 $2 $3 $4 $5");
}

function familyRows(client: Client, profile: PatientAdministration, t: (key: string) => string) {
  const contacts = client.booking_contacts?.phones ?? [];
  const options = bookingPhoneOptions(client.phone || "", contacts);
  const preferred = bookingPhoneKey(client.booking_contacts?.preferred_phone ?? "");
  const rows = new Map<string, { title: string; labels: Set<string> }>();
  const roleLabel = (role: string) => t(`medical.booking.contactRole.${role}`);
  if (!options.size) rows.set("missing", { title: t("clients.phoneMissing"), labels: new Set([client.full_name]) });
  for (const [key, entry] of options) {
    const label = entry.role === "patient" ? client.full_name : roleLabel(entry.role);
    rows.set(key, { title: contactLabel(entry.phone) || entry.phone, labels: new Set([label]) });
  }
  for (const entry of contacts) {
    if (entry.role !== "patient") rows.get(bookingPhoneKey(entry.phone))?.labels.add(roleLabel(entry.role));
  }
  for (const parent of ["mother", "father"] as const) {
    const parentName = profile.demographics?.[`${parent}_name`]?.trim();
    const number = profile.demographics?.[`${parent}_phone`]?.trim();
    if (!parentName && !number) continue;
    const key = bookingPhoneKey(number ?? "") || parent;
    const role = roleLabel(parent);
    const row = rows.get(key);
    if (row) {
      // Keep an explicitly recorded role, never infer a family link from a shared number.
      row.labels.delete(role);
      row.labels.add([role, parentName].filter(Boolean).join(" / "));
    } else {
      rows.set(key, { title: parentName || contactLabel(number) || "",
        labels: new Set([[role, parentName && contactLabel(number)].filter(Boolean).join(" / ")]) });
    }
  }
  // Only an available booking number can be preferred. Keep the rest in original order.
  return options.has(preferred)
    ? [...rows].sort(([a], [b]) => Number(b === preferred) - Number(a === preferred))
    : [...rows];
}

function FamilyContacts({ profile, client }: { profile: PatientAdministration; client: Client }) {
  const { t } = useI18n();
  return <>{familyRows(client, profile, t).map(([key, row], index) =>
    <div key={key} className="bk-info-item">
      {index === 0 && <Phone size={18} aria-hidden />}
      <div><strong>{row.title}</strong><small>{[...row.labels].join(" · ")}</small></div>
    </div>)}</>;
}

function DraftFamilyContacts({ profile, userId, edits }: { profile: PatientAdministration; userId: number; edits?: BookingContacts }) {
  const { t } = useI18n();
  // AppointmentForm owns this query and stays mounted while the Family tab is open.
  const source = useQuery<Client>({
    queryKey: ["clients", "picker-value", profile.business_id, userId, String(profile.client_id)],
    queryFn: skipToken,
  });
  const client = source.data;
  const current = source.isSuccess && !source.isPlaceholderData && source.fetchStatus === "idle" && !source.error &&
    client && client.business === profile.business_id && client.id === profile.client_id && !client.is_archived;
  if (source.isFetching) return <LoadingState />;
  if (!current || !client) return <small>{t("medical.form058.identityUnavailable")}</small>;
  return <FamilyContacts profile={profile} client={edits ? { ...client, booking_contacts: edits } : client} />;
}

export function BookingPatientInfo({ family, business, branch, patient, identity, name, phone, masked, incompleteIin, prepareAction, draftBirth, child, visitDate, timeZone, nextAction, ready, guard, draft, action, contactDraft, savedClient }: {
  family: boolean; business: number; branch?: number | null; patient?: number | null;
  identity?: PatientAdministration; name?: string; phone?: string; masked?: string; ready?: string;
  draftBirth?: string; child?: boolean; visitDate?: string; timeZone?: string;
  incompleteIin?: boolean; prepareAction?: ReactNode; nextAction?: ReactNode;
  guard?: ReactNode; draft?: boolean; action?: ReactNode;
  contactDraft?: BookingContacts; savedClient?: Client | null;
}) {
  const { user } = useAuth();
  const { t, language } = useI18n();
  const canRead = !family || !draft || (!!user?.id && hasPermission(user, business, "clients", "view"));
  const access = useQuery({
    queryKey: ["medical-patient-admin-access", business, branch, user?.id],
    queryFn: ({ signal }) => medicalPatientsApi.access({ business_id: business, branch_id: branch! }, signal),
    enabled: Boolean(draft && branch && patient && canRead), retry: false,
  });
  const inScope = (access.data?.business_id === business && access.data.branch_id === branch && !access.isPlaceholderData);
  const allowed = draft && patient && branch && canRead && inScope && !access.error && access.data?.actions.view;
  const read = useQuery({
    queryKey: ["booking-patient", business, branch, user?.id, patient],
    queryFn: ({ signal }) => medicalPatientsApi.byClient(patient!, { business_id: business, branch_id: branch! }, signal),
    enabled: Boolean(allowed), gcTime: 0, retry: false,
  });
  const candidate = draft ? allowed && !read.error ? read.data : undefined : identity;
  const profile = candidate && candidate.business_id === business && candidate.client_id === patient ? candidate : undefined;
  const fields = profile?.demographics;
  const contact = contactLabel(profile?.phone || phone);
  const loadingAccess = draft && patient && branch && canRead && access.isPending;
  const missingProfile = allowed && read.error && normalizeAppError(read.error).category === "not_found";
  const feedback = guard || (loadingAccess || (allowed && read.isPending) ? <LoadingState /> :
    draft && patient && branch && canRead && access.error ?
      <BookingReadFailure accessOnly error={access.error} retry={() => void access.refetch()} busy={access.isFetching} /> :
    allowed && read.error && !missingProfile ?
      <BookingReadFailure error={read.error} retry={() => void read.refetch()} busy={read.isFetching} /> : null);
  const denied = draft && patient && branch && (!canRead || (access.data && (!inScope || !access.data.actions.view)));
  if (family) {
    const checking = access.isFetching || read.isFetching;
    const currentProfile = allowed && access.isSuccess && read.isSuccess && !read.isPlaceholderData &&
      access.fetchStatus === "idle" && read.fetchStatus === "idle" && !feedback ? profile : undefined;
    return <div className="bk-dual bk-patient-info">
      <section>
        <h3>{t("booking.contacts")}</h3>
        {draft ? !feedback && !denied && (checking ? <LoadingState /> :
          currentProfile && user?.id ? <DraftFamilyContacts profile={currentProfile} userId={user.id}
            edits={hasPermission(user, business, "clients", "update") ? contactDraft : undefined} /> :
          <small>{t("medical.form058.identityUnavailable")}</small>) :
          !feedback && (profile && savedClient && !savedClient.is_archived && savedClient.id === patient &&
            savedClient.business === business && hasPermission(user, business, "clients", "view") ?
            <FamilyContacts profile={profile} client={savedClient} /> :
            <small>{t("medical.form058.identityUnavailable")}</small>)}
        <small>{t("booking.familyNotice")}</small>
        {feedback}
        {denied && <small>{t("medical.page.accessDenied")}</small>}
        {action}
      </section>
      <section>
        <h3>{t("medical.booking.draft.relatedPatients")}</h3>
        <p className="bk-empty">{t("booking.noLinks")}</p>
      </section>
    </div>;
  }

  const birth = fields?.date_of_birth || (!patient && draft ? draftBirth : undefined);
  const showDraft = !!draft && !patient && (!!name || !!contact || child || !!birth || !!masked || !!incompleteIin);
  const minor = child || isMinorOnVisit(birth, visitDate);
  const iin = profile?.iin ? "•••• " + profile.iin.slice(-4) : !patient ? masked : undefined;
  const hint = !showDraft ? "" : !name?.trim() ? "medical.booking.draft.patientNameRequired" : incompleteIin ? "booking.incompleteIin"
    : minor && !masked ? "booking.needIin" : "booking.identifiedFields";
  const date = birth && Number.isFinite(Date.parse(birth))
    ? new Intl.DateTimeFormat(language, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(new Date(birth))
    : birth;
  const verified = profile?.identity_status === "verified";
  const StatusIcon = verified ? ShieldCheck : ShieldQuestion;
  const status = profile ? t(verified ? "medical.verified" : "medical.unverified")
    : denied ? t("medical.page.accessDenied") : missingProfile ? t("medical.preparation.profileNeeded")
    : patient ? t("medical.form058.identityUnavailable") : t("medical.unverified");
  const checkedAt = verified && profile.verified_at ? formatDateTime(profile.verified_at, timeZone, true, language) : null;
  const line = (key: string, value?: string | null) =>
    <div><dt>{t(key)}</dt><dd>{value || t("medical.booking.unspecified")}</dd></div>;
  return <div className="bk-dual bk-patient-info">
    <section>
      <h3>{t("medical.pagePatientData")}</h3>
      <dl>
        {line("medical.fullName", name)}
        {line("medical.search.phone", contact)}
        {(profile || (draft && !patient)) && <>
          {line("medical.birth", date || "—")}
          {line("medical.iin", iin || (incompleteIin ? "—" : t(minor ? "booking.childIin" : "booking.optional")))}
        </>}
      </dl>
      {hint && <small role="status">{t(hint)}</small>}
      {action}
    </section>
    <section>
      <h3>{t("medical.booking.draft.identityTitle")}</h3>
      {feedback || <div className="bk-info-item">
        <StatusIcon size={18} aria-hidden />
        <div>
          <strong>{status}</strong>
          {checkedAt && <small>{checkedAt}</small>}
          {draft && !patient && !name && !contact && <small>{t("medical.preparation.profileNeeded")}</small>}
        </div>
      </div>}
      {allowed && !feedback && !verified && (profile || missingProfile) && prepareAction}
      {draft && !verified && !denied && !missingProfile && !feedback && <small>{t("medical.booking.draft.identityHint")}</small>}
      {ready && <p role="status" className="bk-empty">{ready}</p>}
      {!feedback && nextAction}
    </section>
  </div>;
}
