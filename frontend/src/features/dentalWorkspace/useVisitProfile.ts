import { useQuery } from "@tanstack/react-query";
import { useContext } from "react";
import { medicalPatientsApi } from "../../api/medicalPatients";
import { medicalRepresentativesApi } from "../../api/medicalRepresentatives";
import type { AppointmentClinicalContext } from "../../api/medicalClinical";
import { useAuth } from "../auth/AuthProvider";
import { VisitScope } from "./VisitScope";

// A contact used for booking is not proof of the person's authority.
// Keep this read separate from clinical readiness and never enable a medical command here.
export function useVisitProfile(present: boolean, context?: AppointmentClinicalContext) {
  const { user } = useAuth();
  const { visit, canProfile } = useContext(VisitScope)!;
  const branch = visit.branch;
  const business = visit.business;
  const clinical = context && context.business_id === business && context.appointment.id === visit.id &&
    context.appointment.branch_id === branch && (!visit.client || context.patient.client_id === visit.client) ? context : null;
  const canRead = !!(present && canProfile && visit.client && branch && user);
  const basis = { business_id: business, branch_id: branch! };
  const profile = useQuery({
    queryKey: ["visit-profile-summary", user?.id, business, branch, visit.id, visit.client, visit.updated_at,
      clinical?.patient.id, clinical?.patient.revision],
    enabled: canRead, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      const access = await medicalPatientsApi.access(basis, signal);
      if (!access.actions.view) return null;
      const result = await medicalPatientsApi.byClient(visit.client!, basis, signal);
      if (result.client_id !== visit.client || result.business_id !== business ||
          clinical && clinical.patient.id !== result.id) return null;
      return { id: result.id, birth: result.demographics.date_of_birth, complete: !!(result.iin && result.demographics.date_of_birth) };
    },
  });
  const person = canRead && !profile.error && !profile.isFetching ? profile.data : undefined;
  const patient = canRead ? person?.id : clinical?.patient.id;
  const allowed = !!patient && present && !!user && (canRead || !!clinical);
  const reps = useQuery({
    queryKey: ["dental-representatives", user?.id, business, branch, visit.id, patient, canRead],
    enabled: allowed, gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const page = canRead ? await medicalRepresentativesApi.list(patient!, basis, 0, signal) :
        await medicalRepresentativesApi.clinicalList({ business_id: business, patient_id: patient!, appointment_id: visit.id }, 0, signal);
      return page.results[0] ?? null;
    },
  });
  return { person, representative: allowed && !reps.error && !reps.isFetching ? reps.data : undefined,
    error: canRead && profile.error ? profile : allowed && reps.error ? reps : null };
}
