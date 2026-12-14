import { medicalPatientsApi } from "./medicalPatients";
import { medicalClinicalApi, type ClinicalReadScope } from "./medicalClinical";
import { medicalToothApi, type ToothObservation } from "./medicalTooth";
import { normalizeAppError } from "./appError";

export type ClinicalVisitHint = { id: number; branch?: number | null };

export async function resolveClientClinicalScope(businessId: number, clientId: number, signal: AbortSignal, visit?: ClinicalVisitHint) {
  const branches = await medicalPatientsApi.cardBranches(businessId, signal);
  let scope: ClinicalReadScope | undefined;
  // A reading basis grants access to the chart. It never selects the visit to edit.
  for (const branch of visit?.branch ? branches.filter(item => item.id === visit.branch) : branches) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      const access = await medicalClinicalApi.clientAppointments({ business_id: businessId, client_id: clientId, branch_id: branch.id }, signal);
      const preferred = visit && access.results.find(item => item.id === visit.id);
      if (!preferred && access.participation) {
        scope = { business_id: businessId, patient_id: access.participation.patient_id, participation_id: access.participation.id };
      } else if (access.results.length) {
        const context = await medicalClinicalApi.appointmentContext({ business_id: businessId, appointment_id: preferred?.id ?? access.results[0].id }, signal);
        if (context.patient.client_id !== clientId || context.business_id !== businessId ||
          context.appointment.branch_id !== branch.id || context.appointment.id !== (preferred?.id ?? access.results[0].id)) throw new Error("Patient context mismatch");
        scope = { business_id: businessId, patient_id: context.patient.id, appointment_id: context.appointment.id };
      }
      if (scope) break;
    } catch (error) {
      if (![403, 404].includes(normalizeAppError(error).status ?? 0)) throw error;
    }
  }
  return scope;
}

export async function getClientMedicalSummary(businessId: number, clientId: number, signal: AbortSignal, basis?: ClinicalReadScope | null) {
  const scope = basis === undefined ? await resolveClientClinicalScope(businessId, clientId, signal) : basis;
  if (!scope) return null;
  const overview = await medicalClinicalApi.overview(scope, signal);
  if (overview.patient_id !== scope.patient_id) throw new Error("Patient context mismatch");
  if (basis && overview.latest_encounter && overview.latest_encounter.state !== "finalized") {
    const page = await medicalClinicalApi.workspace({ ...scope, state: "finalized", limit: 1 }, signal);
    overview.latest_encounter = page.encounters[0] ?? null;
  }
  const latest = overview.latest_encounter;
  const version = latest ? await medicalClinicalApi.version(latest.version_id, scope, signal) : null;
  if (version && (version.encounter_id !== latest?.id || version.version_id !== latest.version_id)) throw new Error("Encounter mismatch");
  const chart = basis && !latest?.ended_at ? { teeth: [], asOf: undefined }
    : await readTeeth(scope, signal, basis ? latest?.ended_at ?? undefined : undefined, !!basis);
  return { overview, version, ...chart };
}

export async function readTeeth(scope: ClinicalReadScope, signal: AbortSignal, at?: string, completed = true) {
  const teeth: ToothObservation[] = [];
  let cursor: number | undefined;
  let asOf = at;
  do {
    const page = await medicalToothApi.snapshot({
      ...scope, after_state_id: cursor, as_of: asOf, completed_only: completed || undefined,
    }, signal);
    asOf ??= page.as_of;
    teeth.push(...page.observations);
    if (cursor !== undefined && cursor === page.next_after_state_id) throw new Error("Invalid tooth cursor");
    cursor = page.next_after_state_id ?? undefined;
  } while (cursor !== undefined);
  return { teeth, asOf };
}
