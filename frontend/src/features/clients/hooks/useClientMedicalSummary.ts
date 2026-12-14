import { useQuery } from "@tanstack/react-query";
import { getClientMedicalSummary } from "../../../api/clientMedicalSummary";

import type { ClinicalReadScope } from "../../../api/medicalClinical";

export function useClientMedicalSummary(businessId: number, clientId: number, userId: number, enabled: boolean, scope?: ClinicalReadScope | null) {
  return useQuery({
    queryKey: ["client-medical-overview", businessId, clientId, userId, scope], enabled, gcTime: 0,
    retry: false, staleTime: 0,
    queryFn: ({ signal }) => getClientMedicalSummary(businessId, clientId, signal, scope),
  });
}
