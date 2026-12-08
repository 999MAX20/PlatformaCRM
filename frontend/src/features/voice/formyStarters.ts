import type { SpeechStatus } from "../../api/speech";
import { hasPermission } from "../../lib/permissions";
import type { CurrentUser } from "../../types";

export function formyStarters(
  user: CurrentUser | null, status: Pick<SpeechStatus, "business" | "medical_role">, dentalBooking: boolean, onAppointment: boolean,
) {
  const { business, medical_role: medicalRole } = status;
  const allowed = (resource: string, action = "view") => hasPermission(user, business, resource, action);
  const appointments = allowed("appointments");
  const patients = allowed("clients");
  const tasks = allowed("tasks");
  const messages = allowed("conversations");
  const myTasks = tasks && "voice.starter.myTasks";

  if (medicalRole === "doctor") {
    return [
      appointments && "voice.starter.myTodayVisits",
      appointments && "voice.starter.lastCompletedVisit",
      appointments && onAppointment && medicalRole === "doctor" ? "voice.starter.previsit" : myTasks,
    ].filter(Boolean) as string[];
  }
  if (medicalRole === "reception") {
    return [
      dentalBooking && appointments && patients && "voice.starter.waitlist",
      messages && "voice.starter.attention",
      dentalBooking && appointments && "voice.starter.shift" || myTasks,
    ].filter(Boolean) as string[];
  }
  if (medicalRole === "head") {
    return [
      appointments && patients && allowed("medical_documents", "approve") && "voice.starter.documentGaps",
      appointments && "voice.starter.todayVisits",
      myTasks,
    ].filter(Boolean) as string[];
  }
  if (medicalRole === "assistant") {
    return ["voice.starter.preparation", myTasks].filter(Boolean) as string[];
  }
  return [
    appointments && "voice.starter.todayVisits",
    messages && "voice.starter.attention",
    myTasks,
  ].filter(Boolean) as string[];
}
