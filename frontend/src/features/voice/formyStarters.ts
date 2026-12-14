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
  const medical = user?.capabilities?.[String(business)]?.modules?.medical_records === true;
  const options = (keys: (string | false | undefined)[]) => {
    const choices = keys.filter((key): key is string => Boolean(key));
    // No extra CRM authority is required to describe the currently visible page.
    return choices.length ? choices : ["voice.starter.overview"];
  };
  const myTasks = tasks && "voice.starter.myTasks";

  if (medicalRole === "doctor") {
    return options([
      appointments && "voice.starter.myTodayVisits",
      appointments && "voice.starter.lastCompletedVisit",
      medical && appointments && onAppointment ? "voice.starter.previsit" : myTasks,
    ]);
  }
  if (medicalRole === "reception") {
    return options([
      dentalBooking && appointments && patients && "voice.starter.waitlist",
      messages && "voice.starter.attention",
      dentalBooking && appointments ? "voice.starter.shift" : myTasks,
    ]);
  }
  if (medicalRole === "head") {
    return options([
      medical && appointments && patients && allowed("medical_documents", "approve") && "voice.starter.documentGaps",
      appointments && "voice.starter.todayVisits",
      myTasks,
    ]);
  }
  if (medicalRole === "assistant") {
    return options([medical && "voice.starter.preparation", myTasks]);
  }
  return options([
    appointments && "voice.starter.todayVisits",
    messages && "voice.starter.attention",
    myTasks,
  ]);
}
