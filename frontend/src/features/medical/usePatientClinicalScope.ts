import { useQuery } from "@tanstack/react-query";
import { resolveClientClinicalScope, type ClinicalVisitHint } from "../../api/clientMedicalSummary";

export function usePatientClinicalScope(businessId: number, clientId: number, userId: number, enabled: boolean, visit?: ClinicalVisitHint) {
  return useQuery({
    queryKey: ["patient-clinical-scope", businessId, clientId, userId, visit?.id, visit?.branch], enabled, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => (await resolveClientClinicalScope(businessId, clientId, signal, visit)) ?? null,
  });
}
