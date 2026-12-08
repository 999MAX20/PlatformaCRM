import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { clientsApi } from "../../api/clients";
import { normalizeAppError } from "../../api/appError";
import { sourceLabel } from "../../features/clients/utils";
import { useAuth } from "../../features/auth/AuthProvider";
import { hasPermission } from "../../lib/permissions";
import { useI18n } from "../../lib/i18n";
import type { Client, DuplicateClient, Id } from "../../types";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { ErrorState } from "../ui/StateViews";
import { StatusNotice } from "../ui/StatusNotice";
import { Textarea } from "../ui/Textarea";

function createSchema(t: (key: string) => string, requirePhone: boolean) {
  return z.object({
    full_name: z.string().min(2, t("validation.name")),
    phone: requirePhone ? z.string().trim().min(1, t("validation.phone")) : z.string().optional(),
    email: z.string().email(t("validation.email")).or(z.literal("")),
    source: z.string(),
    source_detail: z.string().optional(),
    notes: z.string().optional(),
  });
}

type Values = z.infer<ReturnType<typeof createSchema>>;
export type ClientFormHandle = { hasChanges: () => boolean; submit: () => Promise<void> };
const clientEditFields = ["full_name", "phone", "email", "source", "source_detail", "notes"] as const;
const fieldLabels = { full_name: "clients.name", phone: "clients.phone", email: "common.email", source: "appointment.source", source_detail: "clients.sourceDetail", notes: "clients.notes" };
function clientValues(client?: Partial<Client>): Values {
  return { full_name: client?.full_name || "", phone: client?.phone || "", email: client?.email || "", source: client?.source || "manual", source_detail: client?.source_detail || "", notes: client?.notes || "" };
}

export function ClientForm({
  businessId,
  initial,
  onSubmit,
  onOpenClient,
  onMergeDuplicate,
  submitError,
  disabled = false,
  showSubmit = true,
  onStateChange,
  compactCreate = false,
  showContactEmail = !compactCreate,
  pinActions = false,
  onCancel,
  existingClientActionLabel,
  checkBeforeCreate = false,
  submitLabel,
  formHandle,
  bookingProfile,
  onPhoneChange,
  onRequestSubmit,
  bookingDetailsTarget,
  bookingNotesTarget,
  onNameChange,
}: {
  businessId: Id;
  initial?: Partial<Client>;
  disabled?: boolean;
  showSubmit?: boolean;
  compactCreate?: boolean;
  showContactEmail?: boolean;
  pinActions?: boolean;
  onCancel?: () => void;
  existingClientActionLabel?: string;
  checkBeforeCreate?: boolean;
  submitLabel?: string;
  formHandle?: Ref<ClientFormHandle>;
  bookingProfile?: ReactNode;
  onPhoneChange?: (phone: string) => void;
  onRequestSubmit?: () => void;
  bookingDetailsTarget?: HTMLElement | null;
  bookingNotesTarget?: HTMLElement | null;
  onNameChange?: (name: string) => void;
  onStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
  submitError?: unknown;
  onSubmit: (payload: Partial<Client>) => Promise<unknown>;
  onOpenClient?: (id: Id) => void;
  onMergeDuplicate?: (duplicateId: Id) => void;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const canViewNotes = hasPermission(user, businessId, "clients", "view_notes");
  const canEditNotes = hasPermission(user, businessId, "clients", "edit_notes");
  const [additional, setAdditional] = useState(false);
  const [duplicates, setDuplicates] = useState<DuplicateClient[]>([]);
  const [reviewedContact, setReviewedContact] = useState("");
  const [checkedContact, setCheckedContact] = useState("");
  const [duplicateError, setDuplicateError] = useState("");
  const [baseline, setBaseline] = useState(initial);
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<Client>();
  const [reviewPending, setReviewPending] = useState(false);
  const [localError, setLocalError] = useState<unknown>();
  const [submitted, setSubmitted] = useState(false);
  const form = useForm<Values>({
    resolver: zodResolver(createSchema(t, checkBeforeCreate && !onRequestSubmit)),
    defaultValues: {
      full_name: initial?.full_name || "",
      phone: initial?.phone || "",
      email: initial?.email || "",
      source: initial?.source || "manual",
      source_detail: initial?.source_detail || "",
      notes: initial?.notes || "",
    },
  });
  const phone = form.watch("phone");
  const name = form.watch("full_name");
  useEffect(() => { onPhoneChange?.(phone || ""); }, [onPhoneChange, phone]);
  useEffect(() => { onNameChange?.(name); }, [name, onNameChange]);
  const email = form.watch("email");
  const contactKey = JSON.stringify([phone?.trim() ?? "", email.trim()]);
  const displayedDuplicates = checkedContact === contactKey ? duplicates : [];
  const submitting = useRef(false);
  const { getValues, formState: { isDirty, isSubmitting } } = form;

  async function reviewLatest() {
    if (!initial?.id) return;
    setReviewPending(true);
    setLocalError(undefined);
    try { setLatest(await clientsApi.get(initial.id)); }
    catch (error) { setLocalError(error); }
    finally { setReviewPending(false); }
  }

  function continueEditing() {
    if (!latest) return;
    const draft = form.getValues();
    const previous = clientValues(baseline);
    form.reset(clientValues(latest));
    for (const field of clientEditFields) {
      if (draft[field] !== previous[field]) form.setValue(field, draft[field], { shouldDirty: true });
    }
    setBaseline(latest);
    setConflict(false);
    setLatest(undefined);
    setLocalError(undefined);
    requestAnimationFrame(() => form.setFocus("full_name"));
  }

  useEffect(() => {
    onStateChange?.({ dirty: isDirty, pending: isSubmitting });
  }, [isDirty, isSubmitting, onStateChange]);
  useEffect(() => {
    return () => onStateChange?.({ dirty: false, pending: false });
  }, [onStateChange]);

  useEffect(() => {
    const hasContact = Boolean(phone?.trim() || email?.trim());
    if (disabled || !hasContact) {
      setCheckedContact("");
      setDuplicateError("");
      return;
    }
    let current = true;
    const timeout = window.setTimeout(() => {
      clientsApi
        .checkDuplicates({
          business: businessId,
          phone,
          email,
          exclude_client_id: initial?.id,
        })
        .then((result) => {
          if (!current || submitting.current) return;
          setCheckedContact(contactKey);
          setDuplicates(result.duplicates);
          setDuplicateError("");
        })
        .catch(() => {
          if (current && !submitting.current) setDuplicateError(t("clients.duplicateError"));
        });
    }, 450);
    return () => {
      current = false;
      window.clearTimeout(timeout);
    };
  }, [businessId, contactKey, disabled, email, initial?.id, phone, t]);

  const submit = form.handleSubmit(async (values) => {
        if (disabled || conflict || reviewPending || submitting.current) return;
        submitting.current = true;
        setSubmitted(true);
        setLocalError(undefined);
        try {
          if (checkBeforeCreate && !initial?.id && (values.phone?.trim() || values.email.trim())) {
            const result = await clientsApi.checkDuplicates({ business: businessId, phone: values.phone, email: values.email });
            setDuplicateError("");
            setCheckedContact(contactKey);
            setDuplicates(result.duplicates);
            const reviewed = JSON.stringify(displayedDuplicates);
            if (result.duplicates.length && (reviewed !== JSON.stringify(result.duplicates) ||
                (onRequestSubmit && reviewedContact !== contactKey))) return;
          }
          const previous = clientValues(baseline);
          const payload = initial?.id
            ? { ...Object.fromEntries(clientEditFields.filter(field => values[field] !== previous[field]).map(field => [field, values[field]])), expected_updated_at: baseline?.updated_at }
            : { ...values, business: businessId };
          if (!canEditNotes) delete (payload as Partial<Client>).notes;
          await onSubmit(payload as Partial<Client>);
        } catch (error) {
          if (normalizeAppError(error).code === "client_edit_conflict") {
            setConflict(true);
            setLatest(undefined);
          } else setLocalError(error);
        } finally {
          submitting.current = false;
        }
  }, errors => { if (errors.email) setAdditional(true); });
  useImperativeHandle(formHandle, () => ({
    hasChanges: () => {
      const values = getValues();
      const defaults = clientValues(baseline);
      return clientEditFields.some((field) => (values[field] ?? "") !== defaults[field]);
    },
    submit: () => submit(),
  }));

  const patientNotes = canEditNotes ? <Textarea label={t(bookingProfile ? "calendar.card.patientNotes" : "clients.notes")} {...form.register("notes")} />
    : canViewNotes && initial?.notes && <p className="whitespace-pre-wrap text-sm">{initial.notes}</p>;
  const contactDetails = <div className={bookingProfile ? "grid min-w-0 grid-cols-2 gap-3" : "grid gap-4"}>
      {!bookingProfile && <Select
        label={t(bookingProfile ? "calendar.card.patientSource" : "appointment.source")}
        options={[
          { value: "manual", label: t("clients.sourceManual") },
          { value: "website", label: t("clients.sourceWebsite") },
          { value: "telegram", label: "Telegram" },
          { value: "whatsapp", label: "WhatsApp" },
          { value: "instagram", label: "Instagram" },
          { value: "parser", label: t("clients.sourceParser") },
          { value: "other", label: t("clients.sourceOther") },
        ]}
        {...form.register("source")}
        value={form.watch("source")}
      />}
      {compactCreate && !showContactEmail && <Input label={t("common.email")} error={form.formState.errors.email?.message} {...form.register("email")} />}
      {!bookingProfile && <Input label={t("clients.sourceDetail")} {...form.register("source_detail")} />}
      </div>;
  return (
    <form
      data-testid="client-action-form"
      className={pinActions ? "flex min-h-0 flex-1 flex-col" : "grid gap-4"}
      onSubmit={onRequestSubmit ? event => { event.preventDefault(); onRequestSubmit(); } : submit}
    >
      <fieldset disabled={disabled || reviewPending || form.formState.isSubmitting}
        className={pinActions ? "flex min-h-0 flex-1 flex-col" : "grid gap-4"}>
      <div className={pinActions ? "grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4 sm:p-5" : "grid gap-4"}>
      {bookingProfile ? <div className="grid min-w-0 gap-2">
        <Input label={t("medical.fullName")} placeholder={t("medical.booking.draft.nameHint")}
          error={form.formState.errors.full_name?.message} {...form.register("full_name")} />
        <Input label={t("medical.booking.draft.contactPhone")} placeholder="+7 (___) ___-__-__" type="tel"
          error={form.formState.errors.phone?.message} {...form.register("phone")} />
      </div> : <>
      <Input label={t("clients.name")} error={form.formState.errors.full_name?.message} {...form.register("full_name")} />
      <div className={showContactEmail ? "grid gap-4 sm:grid-cols-2" : "grid gap-4"}>
        <Input label={t("clients.phone")} type="tel" aria-required={checkBeforeCreate || undefined} error={form.formState.errors.phone?.message} {...form.register("phone")} />
        {showContactEmail && <Input label={t("common.email")} error={form.formState.errors.email?.message} {...form.register("email")} />}
      </div>
      </>}
      {bookingProfile}
      {displayedDuplicates.length ? (
        <StatusNotice
          tone="warning"
          title={t("clients.duplicateTitle")}
          description={t("clients.duplicateText")}
          details={<div className="space-y-2">
            {displayedDuplicates.filter((client): client is DuplicateClient & { id: Id } => client.id !== null).slice(0, 3).map((client) => (
              <div key={client.id} className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-platforma-warning/[0.18] bg-surface-card p-3">
                <span className="font-semibold">{client.full_name} · {client.phone || client.email || t("clients.noContact")}</span>
                {onOpenClient ? (
                  <Button type="button" variant="secondary" className="h-9 rounded-xl px-3 text-xs" onClick={() => onOpenClient(client.id)}>
                    {existingClientActionLabel ?? t("clients.openExisting")}
                  </Button>
                ) : null}
                {initial && onMergeDuplicate ? (
                  <Button type="button" variant="ghost" className="h-9 rounded-xl px-3 text-xs" onClick={() => onMergeDuplicate(client.id)}>
                    {t("clients.mergeCurrent")}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>}
        />
      ) : null}
      {duplicateError ? <ErrorState message={duplicateError} /> : null}
      {onRequestSubmit && displayedDuplicates.length > 0 && <label className="flex items-center gap-2 text-sm">
        <input className="platforma-focus-ring accent-brand-600" type="checkbox" checked={reviewedContact === contactKey}
          onChange={event => setReviewedContact(event.target.checked ? contactKey : "")} />
        {t("medical.registration.separate")}
      </label>}
      <div className="grid gap-4">
      {compactCreate && !bookingProfile && <Button type="button" variant="ghost" className="justify-self-start" aria-expanded={additional}
        onClick={() => setAdditional(value => !value)}>{t("common.additionalDetails")}</Button>}
      <div className={compactCreate && !additional && !bookingProfile ? "hidden" : "grid gap-4"}>
      {bookingDetailsTarget ? createPortal(<fieldset disabled={disabled || form.formState.isSubmitting}>{contactDetails}</fieldset>, bookingDetailsTarget) : contactDetails}
      {bookingNotesTarget ? createPortal(<fieldset disabled={disabled || form.formState.isSubmitting}>{patientNotes}</fieldset>, bookingNotesTarget) : patientNotes}
      </div>
      </div>
      {conflict && <StatusNotice tone="warning" title={t("clients.editConflictTitle")} description={t("clients.editConflictDescription")}
        details={latest ? <dl className="space-y-2 break-words">{clientEditFields.map(field => <div key={field}><dt className="font-semibold">{t(fieldLabels[field])}</dt><dd className="whitespace-pre-wrap">{field === "source" ? sourceLabel(latest.source, t) : latest[field] || "—"}</dd></div>)}</dl> : undefined}
        action={latest
          ? <Button type="button" variant="secondary" size="lg" onClick={continueEditing}>{t("clients.editConflictContinue")}</Button>
          : <Button type="button" variant="secondary" size="lg" isLoading={reviewPending} onClick={() => void reviewLatest()}>{t("clients.editConflictReview")}</Button>} />}
      {localError || (!submitted && submitError) ? <ErrorState error={localError || submitError} /> : null}
      </div>
      {showSubmit && <div className={pinActions
        ? "flex shrink-0 flex-wrap justify-end gap-2 border-t border-platforma-border bg-surface-card p-4 sm:px-5"
        : compactCreate ? "flex flex-wrap justify-end gap-2 border-t border-platforma-border pt-4" : "grid"}>
        {compactCreate && onCancel && <Button type="button" variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>}
        <Button data-testid="client-action-submit" type="submit" disabled={conflict || reviewPending} isLoading={form.formState.isSubmitting}>
          {displayedDuplicates.length && !initial ? t("clients.createAnyway") : submitLabel ?? t(compactCreate ? "clients.create" : "clients.save")}
        </Button></div>}
      </fieldset>
    </form>
  );
}
