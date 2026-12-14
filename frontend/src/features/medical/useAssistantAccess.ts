import { useQuery } from "@tanstack/react-query";
import { medicalAssistantsApi } from "../../api/medicalAssistants";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { getActiveMembership, hasPermission } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";

export function useAssistantAccess() {
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const enabled = !!business && !!user && !user.is_platform_user &&
    getActiveMembership(user, business.id)?.staff_position === "assistant" &&
    hasPermission(user, business.id, "medical_records", "view");
  const query = useQuery({ queryKey: ["medical-assistant-access", user?.id, business?.id],
    queryFn: ({ signal }) => medicalAssistantsApi.mine({ business_id: Number(business?.id), limit: 1 }, signal),
    enabled, retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: true });
  return { ...query, allowed: enabled && query.isSuccess && !query.isError };
}
