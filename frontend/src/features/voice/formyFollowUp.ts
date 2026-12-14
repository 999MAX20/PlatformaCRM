import { normalizeAppError } from "../../api/appError";
import { medicalPatientsApi } from "../../api/medicalPatients";
import { medicalReceptionApi, type FollowUpPlanStep, type FollowUpScope } from "../../api/medicalReception";
import { dateInTimeZone } from "../../lib/format";
import { clinicHomePath } from "../medical/clinicHomePath";

export type FormyFollowUpDraft = {
  scope: FollowUpScope;
  revision: number;
  planSteps?: FollowUpPlanStep[];
  period?: { from: string; until: string };
};

const denied = { message: "denied" } as const;

export async function prepareFormyFollowUp(business: number, appointment: number, zone: string, nextWeek: boolean, signal: AbortSignal) {
  try {
    const { revision, plan_steps, patient_id, encounter_id, participation_id } =
      await medicalReceptionApi.completedScope({ business_id: business, appointment_id: appointment }, signal);
    let period: FormyFollowUpDraft["period"];
    if (nextWeek) {
      const monday = new Date(`${dateInTimeZone(new Date(), zone)}T00:00:00Z`);
      monday.setUTCDate(monday.getUTCDate() + 7 - (monday.getUTCDay() + 6) % 7);
      const from = monday.toISOString().slice(0, 10);
      monday.setUTCDate(monday.getUTCDate() + 6);
      period = { from, until: monday.toISOString().slice(0, 10) };
    }
    return { followUp: { scope: { business_id: business, patient_id, encounter_id, participation_id },
      revision, planSteps: plan_steps, period } };
  } catch (error) {
    if ([401, 403, 404].includes(normalizeAppError(error).status ?? 0)) return denied;
    throw error;
  }
}

export async function openFormyReceptionQueue(business: number, branch: number | undefined, signal: AbortSignal) {
  try {
    const { branches } = await medicalPatientsApi.searchAccess(business, signal);
    if (!branches.length) return denied;
    const selected = branches.find(item => item.id === branch) ?? (branches.length === 1 ? branches[0] : undefined);
    return { path: clinicHomePath("reception", selected ? { branch: String(selected.id) } : undefined) };
  } catch (error) {
    if ([401, 403, 404].includes(normalizeAppError(error).status ?? 0)) return denied;
    throw error;
  }
}
