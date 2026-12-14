import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useEffect, useId, useMemo, useState } from "react";
import { LinkBtn, Row } from "../dentalWorkspace/elements";
import { useQuery } from "@tanstack/react-query";
import { Check, Pencil, Plus, Trash2 } from "lucide-react";
import { fillingIndications, type AppointmentClinicalContext, type ClinicalContent, type ClinicalProcedureItem } from "../../api/medicalClinical";
import { medicalToothApi } from "../../api/medicalTooth";
import { branchesApi } from "../../api/branches";
import { readForm057CatalogCategory } from "../../api/medicalForm057";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useAuth } from "../auth/AuthProvider";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { SearchableSelect } from "../../components/ui/SearchableSelect";
import { Select } from "../../components/ui/Select";
import { Textarea } from "../../components/ui/Textarea";
import { Modal } from "../../components/ui/Modal";
import { ClinicalPlanTeeth } from "./ClinicalPlanTeeth";
import { VersionReader } from "./ClinicalHistory";
import { confirmedSurgery, Form057SurgeryFields, Form057SurgerySummary, type SurgeryDraft } from "./documents/Form057SurgeryFields";
import { confirmedInstallation, Form057InstallationSummary, Form057OrthodonticInstallation,
  type InstallationDraft } from "./documents/Form057OrthodonticInstallation";
import { bridgeUnits, Form057ProstheticPlacement, Form057ProstheticPlacementSummary } from "./documents/Form057ProstheticFields";
import { useI18n } from "../../lib/i18n";

export function AppointmentTreatmentTable({ context, versionId, content, onChange, onDenied, disabled, readOnly, compact, onEditor }: {
  compact?: boolean; onEditor?: (open: boolean) => void;
  context: AppointmentClinicalContext; versionId?: number; content: ClinicalContent; onChange: (value: ClinicalContent) => void;
  onDenied: (cause: unknown) => void; disabled: boolean; readOnly: boolean;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<ClinicalProcedureItem | "new" | null>(null);
  const [savedVersion, setSavedVersion] = useState<number>();
  const scope = useMemo(() => ({ business_id: context.business_id, patient_id: context.patient.id,
    appointment_id: context.appointment.id }), [context.business_id, context.patient.id, context.appointment.id]);
  const items = content.procedure_items ?? [];
  function close() { setEditing(null); }
  useEffect(() => {
    onEditor?.(!!editing || !!savedVersion);
    return () => onEditor?.(false);
  }, [editing, savedVersion, onEditor]);
  if (readOnly && !items.length && !compact) return null;
  return <>
    {compact ? <section aria-label={t("medical.page.treatment")} className="exam-form">
      <div className="spread"><h3>{t("medical.page.treatment")}</h3>
        {!readOnly && <LinkBtn icon={Plus} disabled={disabled || items.length >= 100}
          onClick={() => setEditing("new")}>{t("dental.page.addService")}</LinkBtn>}
      </div>
      {items.map(item => <Row key={item.id} label={item.service_name}
        onClick={readOnly || disabled ? undefined : () => setEditing(item)}
        title={t("medical.page.editTreatment", { name: item.service_name })}
        detail={[item.teeth.length ? t("dental.page.stepsTeeth", { teeth: item.teeth.join(", ") }) : null,
          t("medical.page.minutes", { count: item.duration_minutes }), item.description,
          item.filling_indication && t(`medical.page.filling.${item.filling_indication}`),
          item.surface_observations?.map(row => row.tooth + " · " + row.surface).join(", ")].filter(Boolean).join(" / ")} />)}
      {versionId && items.some(item => item.surface_observations?.length) && <LinkBtn disabled={disabled}
        onClick={() => setSavedVersion(versionId)}>{t("medical.page.openSavedTreatment")}</LinkBtn>}
      {items.some(item => item.surgery || item.orthodontic_installation || item.prosthetic_placement) &&
        <details><summary>{t("medical.page.additional")}</summary><div className="pv-native">
          {items.filter(item => item.surgery || item.orthodontic_installation || item.prosthetic_placement).map(item =>
            <div key={item.id}><strong>{item.service_name}</strong>
              <Form057SurgerySummary value={item.surgery} /><Form057InstallationSummary value={item.orthodontic_installation} />
              <Form057ProstheticPlacementSummary value={item.prosthetic_placement} /></div>)}
        </div></details>}
      {content.procedures ? <p>{content.procedures}</p> : !items.length &&
        <small>{content.not_applicable?.procedures || t("dental.page.emptyTreatment")}</small>}
    </section> : <section className="appointment-summary-card">
    <div className="appointment-section-heading"><h3>{t("medical.page.treatment")}</h3>
      <div className="flex flex-wrap items-center gap-1">
        {versionId && items.some(item => item.surface_observations?.length) && <Button type="button" variant="ghost" size="sm"
          onClick={() => setSavedVersion(versionId)}>{t("medical.page.openSavedTreatment")}</Button>}
        {!readOnly && <Button type="button" variant="ghost" disabled={disabled || items.length >= 100} onClick={() => setEditing("new")}><Plus size={18} />{t("medical.page.addTreatment")}</Button>}
      </div>
    </div>
    <div className="appointment-treatment-scroll platforma-focus-ring" role="region" aria-label={t("medical.page.treatment")} tabIndex={0}><table className="appointment-treatment-table">
      <thead><tr><th>{t("appointment.service")}</th><th>{t("medical.tooth.tooth")}</th><th>{t("medical.page.description")}</th><th>{t("medical.page.duration")}</th><th>{t("medical.page.status")}</th><th><span className="sr-only">{t("appointments.actions")}</span></th></tr></thead>
      <tbody>{items.map(item => <tr key={item.id}>
        <td>{item.service_name}{item.filling_indication && <span className="block text-sm text-platforma-muted">
          {t(`medical.page.filling.${item.filling_indication}`)}
          </span>}<Form057SurgerySummary value={item.surgery} />
          <Form057InstallationSummary value={item.orthodontic_installation} />
          <Form057ProstheticPlacementSummary value={item.prosthetic_placement} /></td><td>{item.teeth.join(", ") || "—"}
          {item.surface_observations?.length ? <span className="block text-sm text-platforma-muted">
            {item.surface_observations.map(row => `${row.tooth} · ${row.surface}`).join(", ")}</span> : null}</td><td>{item.description || "—"}</td>
        <td>{t("medical.page.minutes", { count: item.duration_minutes })}</td><td><span className="appointment-treatment-done"><Check size={14} />{t("medical.page.done")}</span></td>
        <td>{!readOnly && <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label={t("medical.page.editTreatment", { name: item.service_name })} onClick={() => setEditing(item)}><Pencil size={16} /></Button>}</td>
      </tr>)}{!items.length && <tr><td colSpan={6}>{content.not_applicable?.procedures || t("medical.clinical.notRecorded")}</td></tr>}</tbody>
    </table></div>
    </section>}
    {savedVersion && <Modal open title={t("medical.page.savedTreatment")} onClose={() => setSavedVersion(undefined)}>
      <VersionReader versionId={savedVersion} scope={scope} onDenied={onDenied} />
    </Modal>}
    {editing && <TreatmentEditor compact={compact} key={editing === "new" ? "new" : editing.id} context={context} item={editing === "new" ? undefined : editing}
      orthodonticVisit={!!content.form_057_orthodontics}
      prostheticVisit={!!content.form_057_prosthetics}
      placedTeeth={items.filter(item => item.id !== (editing === "new" ? undefined : editing.id) && item.prosthetic_placement
          && !["post_tooth", "removable"].includes(item.prosthetic_placement.kind))
        .flatMap(item => item.teeth)}
      postTeeth={items.filter(item => item.id !== (editing === "new" ? undefined : editing.id) && item.prosthetic_placement?.kind === "post_tooth")
        .flatMap(item => item.teeth)}
      removedTeeth={items.filter(item => item.id !== (editing === "new" ? undefined : editing.id) && item.surgery?.kind === "extraction")
        .flatMap(item => item.teeth)}
      onClose={close} onApply={item => {
        const notApplicable = { ...content.not_applicable }; delete notApplicable.procedures;
        onChange({ ...content, not_applicable: notApplicable, procedure_items: editing === "new" ? [...items, item] : items.map(existing => existing.id === item.id ? item : existing) }); close();
      }} onRemove={editing === "new" ? undefined : () => { onChange({ ...content, procedure_items: items.filter(item => item.id !== editing.id) }); close(); }} />}
  </>;
}

function TreatmentEditor({ compact, context, item, removedTeeth, orthodonticVisit, prostheticVisit, placedTeeth, postTeeth, onClose, onApply, onRemove }: {
  compact?: boolean; context: AppointmentClinicalContext; item?: ClinicalProcedureItem; removedTeeth: number[];
  orthodonticVisit: boolean; prostheticVisit: boolean; placedTeeth: number[]; postTeeth: number[];
  onClose: () => void; onApply: (item: ClinicalProcedureItem) => void; onRemove?: () => void;
}) {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const { id: appointmentId, branch_id: branchId } = context.appointment;
  const formId = useId();
  const [initial] = useState<ClinicalProcedureItem>(() => item ?? { id: crypto.randomUUID(), service_name: "", teeth: [], description: "", duration_minutes: 0 });
  const [draft, setDraft] = useState(initial);
  const [surgery, setSurgery] = useState<SurgeryDraft | undefined>(initial.surgery);
  const [installation, setInstallation] = useState<InstallationDraft | undefined>(initial.orthodontic_installation);
  const [surfacePicker, setSurfacePicker] = useState(false);
  const selectedSurfaces = draft.surface_observations || [];
  const observations = useQuery({
    queryKey: ["treatment-surface-observations", context.business_id, user?.id, appointmentId, context.encounter?.id, draft.teeth],
    enabled: surfacePicker && draft.teeth.length > 0 && Boolean(context.encounter), retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      const choices: NonNullable<ClinicalProcedureItem["surface_observations"]> = [];
      let cursor: number | undefined;
      const asOf = new Date().toISOString();
      do {
        const result = await medicalToothApi.snapshot({ business_id: context.business_id, patient_id: context.patient.id,
          appointment_id: appointmentId, as_of: asOf, after_state_id: cursor }, signal);
        for (const row of result.observations) {
          if (row.encounter_id === context.encounter?.id && row.surface && draft.teeth.includes(row.tooth)) {
            choices.push({ history_id: row.history_id, tooth: row.tooth, surface: row.surface });
          }
        }
        cursor = result.next_after_state_id ?? undefined;
      } while (cursor !== undefined);
      return choices;
    },
  });
  const availableSurfaces = observations.data?.filter(row => !selectedSurfaces.some(selected => selected.tooth === row.tooth && selected.surface === row.surface)) || [];
  const placement = draft.prosthetic_placement;
  const catalog = useQuery({ queryKey: ["branch-catalog", branchId, business?.id, user?.id],
    queryFn: () => branchesApi.catalog(branchId), enabled: !!business?.id });
  const suggestion = useQuery({ queryKey: ["057-category", user?.id, business?.id, draft.service_id, appointmentId],
    queryFn: ({ signal }) => readForm057CatalogCategory(Number(business!.id), draft.service_id!, signal, appointmentId),
    enabled: !!business?.id && !!draft.service_id && !draft.filling_indication && !surgery && !installation && !placement,
    retry: false, gcTime: 0 });
  const offers = catalog.data?.offers ?? [];
  const close = async () => {
    if (JSON.stringify({ ...draft, surgery, orthodontic_installation: installation }) === JSON.stringify(initial)
      || (await confirmCrm(t("medical.clinical.discard")))) onClose();
  };
  const needsTooth = !!draft.filling_indication && !draft.teeth.length;
  const needsRemovedTooth = surgery?.kind === "extraction" && !draft.teeth.length;
  const duplicates = surgery?.kind === "extraction" && draft.teeth.some(tooth => removedTeeth.includes(tooth));
  const confirmed = confirmedSurgery(surgery);
  const installed = confirmedInstallation(installation);
  const needsPlacedTooth = !!placement && placement.kind !== "removable" && draft.teeth.length < (placement.kind === "bridge" ? 2 : 1);
  const duplicatePlacement = !!placement && placement.kind !== "removable"
    && draft.teeth.some(tooth => (placement.kind === "post_tooth" ? postTeeth : placedTeeth).includes(tooth));
  const incompleteDelivery = (placement?.kind === "removable" && (!placement.appliance || !placement.receipt))
    || (placement?.receipt?.funding === "free" && !placement.receipt.basis.trim());
  const invalid = needsTooth || needsRemovedTooth || duplicates || (!!surgery && !confirmed)
    || (!!installation && !installed) || needsPlacedTooth || duplicatePlacement || incompleteDelivery;
  const toothFields = <>
      <ClinicalPlanTeeth value={draft.teeth} disabled={false} readOnly={false} onChange={teeth => setDraft({
        ...draft, teeth, surface_observations: draft.surface_observations?.filter(row => teeth.includes(row.tooth)),
        prosthetic_placement: placement?.kind === "bridge" ? { ...placement, units: bridgeUnits(teeth, placement.units) } : placement,
      })} />
  </>;
  const minutes = <Input label={t("medical.page.durationMinutes")} type="number" min={1} max={1440} required value={draft.duration_minutes || ""} onChange={event => setDraft({ ...draft, duration_minutes: Number(event.target.value) })} />;
  const description = <Textarea label={t("medical.page.description")} value={draft.description} maxLength={4000} rows={3} onChange={event => setDraft({ ...draft, description: event.target.value })} />;
  return <Modal open title={t(item ? "medical.page.editTreatmentTitle" : "medical.page.addTreatment")} onClose={close} closeOnBackdrop={false} size="md" fitVisualViewport={compact} backdropClassName={compact ? "pv-shade" : undefined} className={compact ? "pv-dialog" : "appointment-field-modal"}
    footer={<><Button variant="secondary" onClick={close}>{t("common.cancel")}</Button><Button type="submit" form={formId} disabled={invalid}>{t("medical.page.apply")}</Button></>}>
    <form id={formId} className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (draft.service_name.trim() && !invalid) onApply({
        ...draft, surgery: confirmed, orthodontic_installation: installed, service_name: draft.service_name.trim(),
      });
    }}>
      <Input label={t("appointment.service")} required maxLength={255} value={draft.service_name} onChange={event => {
        const service = offers.find(value => value.service_name === event.target.value);
        setSurgery(undefined);
        setInstallation(undefined);
        setDraft({ ...draft, service_id: undefined, filling_indication: undefined, filling_catalog_version_id: undefined, prosthetic_placement: undefined,
          service_name: event.target.value, duration_minutes: service?.duration_minutes || draft.duration_minutes });
      }} />
      {(offers.length > 0 || draft.service_id !== undefined) && <SearchableSelect
        value={draft.service_id === undefined ? "" : String(draft.service_id)}
        selectedOption={draft.service_id === undefined ? undefined : { value: String(draft.service_id), label: draft.service_name }}
        placeholder={t("medical.reception.search.service")}
        options={offers.map(offer => ({ value: String(offer.service), label: offer.service_name }))}
        onChange={value => {
          const offer = offers.find(item => String(item.service) === value);
          if (!value) setDraft(current => ({ ...current, service_id: undefined, filling_indication: undefined, filling_catalog_version_id: undefined }));
          if (offer && offer.service !== draft.service_id) {
            setSurgery(undefined);
            setInstallation(undefined);
            setDraft(current => ({ ...current, service_id: offer.service, filling_indication: undefined,
              filling_catalog_version_id: undefined, prosthetic_placement: undefined,
              service_name: offer.service_name, duration_minutes: offer.duration_minutes || current.duration_minutes }));
          }
        }} />}
      {catalog.isError && <p role="status" className="text-sm">{t("medical.page.catalogUnavailable")} <Button type="button" variant="ghost" isLoading={catalog.isFetching} onClick={() => void catalog.refetch()}>{t("common.retry")}</Button></p>}
      {compact ? <><div className="pv-procedure-fields">{toothFields}{minutes}</div>{description}</> : toothFields}
      {draft.teeth.length > 0 && <div className="space-y-2">
        {selectedSurfaces.length > 0 && <ul className="space-y-1">
          {selectedSurfaces.map(row => <li key={row.history_id} className="flex items-center justify-between gap-2 text-sm">
            <span>{row.tooth} · {row.surface}</span>
            <Button type="button" variant="ghost" size="icon" aria-label={t("medical.page.unlinkTreatmentSurface", { tooth: row.tooth, surface: row.surface })}
              onClick={() => setDraft({ ...draft, surface_observations: selectedSurfaces.filter(link => link.history_id !== row.history_id) })}>
              <Trash2 size={16} />
            </Button>
          </li>)}
        </ul>}
        {!surfacePicker && <Button type="button" variant="secondary" onClick={() => setSurfacePicker(true)}>{t("medical.page.treatmentSurfaces")}</Button>}
        {surfacePicker && (observations.isPending ? <p role="status" className="text-sm">{t("common.loadingData")}</p>
          : observations.isError ? <Button type="button" variant="secondary" onClick={() => void observations.refetch()}>{t("common.retry")}</Button>
          : availableSurfaces.length ? <Select label={t("medical.page.treatmentSurfaces")} value="" options={[
            { value: "", label: t("medical.page.chooseTreatmentSurface") },
            ...availableSurfaces.map(row => ({ value: row.history_id, label: `${row.tooth} · ${row.surface}` })),
          ]} onChange={event => {
            const picked = availableSurfaces.find(row => row.history_id === Number(event.target.value));
            if (picked) setDraft({ ...draft, surface_observations: [...selectedSurfaces, picked] });
          }} /> : selectedSurfaces.length === 0 ? <p className="text-sm text-platforma-subtle">{t("medical.page.noTreatmentSurfaces")}</p> : null)}
      </div>}
      <Form057SurgeryFields value={surgery} onChange={value => {
        setSurgery(value);
        if (value) {
          setInstallation(undefined);
          setDraft(current => ({ ...current, filling_indication: undefined, filling_catalog_version_id: undefined, prosthetic_placement: undefined }));
        }
      }} />
      {needsRemovedTooth && <p role="status" className="text-sm text-platforma-muted">{t("medical.form057Surgery.needsTooth")}</p>}
      {duplicates && <p role="alert" className="text-sm text-platforma-danger">{t("medical.form057Surgery.duplicateTooth")}</p>}
      {orthodonticVisit && <Form057OrthodonticInstallation value={installation} onChange={value => {
        setInstallation(value);
        if (value) {
          setSurgery(undefined);
          setDraft(current => ({ ...current, filling_indication: undefined, filling_catalog_version_id: undefined, prosthetic_placement: undefined }));
        }
      }} />}
      {prostheticVisit && <Form057ProstheticPlacement value={placement} teeth={draft.teeth} onChange={value => {
        if (value) {
          setSurgery(undefined);
          setInstallation(undefined);
        }
        setDraft(current => value ? { ...current, prosthetic_placement: value, filling_indication: undefined,
          filling_catalog_version_id: undefined } : { ...current, prosthetic_placement: undefined });
      }} />}
      {needsPlacedTooth && <p role="status" className="text-sm text-platforma-muted">
        {t(placement?.kind === "bridge" ? "medical.form057ImplantBridge.needsBridgeTeeth" : "medical.form057Prosthetics.needsTooth")}
      </p>}
      {duplicatePlacement && <p role="alert" className="text-sm text-platforma-danger">{t("medical.form057Prosthetics.duplicateTooth")}</p>}
      {!surgery && !installation && !placement && <Select label={t("medical.page.fillingIndication")} value={draft.filling_indication ?? ""}
        options={[{ value: "", label: t("medical.page.fillingUnspecified") },
          ...fillingIndications.map(value => ({ value, label: t(`medical.page.filling.${value}`) }))]}
        onChange={event => setDraft({ ...draft, filling_catalog_version_id: undefined,
          filling_indication: fillingIndications.find(value => value === event.target.value) })} />}
      {!surgery && !installation && !placement && !draft.filling_indication && suggestion.data?.indication && <Button type="button" variant="secondary"
        onClick={() => setDraft(current => ({ ...current, filling_indication: suggestion.data?.indication ?? undefined,
          filling_catalog_version_id: suggestion.data?.version_id ?? undefined }))}>
        {t("medical.registry.form057UseCatalog", { indication: t(`medical.page.filling.${suggestion.data.indication}`) })}
      </Button>}
      {needsTooth && <p role="status" className="text-sm text-platforma-muted">{t("medical.page.fillingNeedsTooth")}</p>}
      {!compact && <>{description}{minutes}</>}
      <p className="appointment-treatment-done"><Check size={16} />{t("medical.page.done")}</p>
      {onRemove && <Button type="button" variant="ghost" onClick={async () => { if ((await confirmCrm(t("medical.page.removeTreatmentConfirm")))) onRemove(); }}><Trash2 size={16} />{t("medical.page.removeTreatment")}</Button>}
    </form>
  </Modal>;
}
