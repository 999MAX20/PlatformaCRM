import { useQuery } from "@tanstack/react-query";
import { resolveClientClinicalScope } from "../../api/clientMedicalSummary";

export function usePatientClinicalScope(businessId: number, clientId: number, userId: number, enabled: boolean) {
  return useQuery({
    queryKey: ["patient-clinical-scope", businessId, clientId, userId], enabled, retry: false,
    queryFn: async ({ signal }) => (await resolveClientClinicalScope(businessId, clientId, signal)) ?? null,
  });
}
