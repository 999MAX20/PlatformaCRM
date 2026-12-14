import { useQuery } from "@tanstack/react-query";
import { medicalDocumentsApi } from "../../../api/medicalDocuments";
import { tasksApi } from "../../../api/tasks";

// Only retain the number, never cache a second copy of the patient's documents.
export function BookingRelatedCount({ kind, business, user, patient }: {
  kind: "tasks" | "documents"; business: number; user: number; patient: number;
}) {
  const { data, isError } = useQuery({
    queryKey: [kind === "tasks" ? "tasks" : "booking-patient-documents", "visit-count", business, user, patient],
    retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (kind === "tasks") {
        const page = await tasksApi.listPage({ business, status: "active", client_ids: String(patient), page_size: 1 }, signal);
        return String(page.count);
      }
      const page = await medicalDocumentsApi.registryList({ business_id: business, client_id: patient, limit: 8 }, signal);
      return String(page.results.length) + (page.next_before_id ? "+" : "");
    },
  });
  return isError ? null : data ?? null;
}
