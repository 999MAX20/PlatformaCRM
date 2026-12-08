import type { AgentPreviewResponse } from "../../api/bots";

export const previewScenarios = ["price", "booking", "handoff"] as const;
export type PreviewScenario = typeof previewScenarios[number];
export type PreviewStep = "price" | "offer" | "intake" | "confirmation" | "handoff";
export type StepResult = { passed: boolean; outcome: string; detail: string };
export const previewSteps: Record<PreviewScenario, PreviewStep[]> = {
  price: ["price"], booking: ["offer", "intake", "confirmation"], handoff: ["handoff"],
};

export function checkPreviewStep(step: PreviewStep, response: AgentPreviewResponse, selectedTime?: string, requestedName = false): StepResult | null {
  const outcome = response.outcome || (response.handoff_required ? "handoff" : "reply");
  if (step === "confirmation" && outcome === "booking_intake" && response.booking_intake_token) return null;
  const passed = {
    price: Boolean(response.price_source && response.reply),
    offer: Boolean(response.booking_offer?.options.length),
    intake: requestedName && Boolean(response.booking_intake_token),
    confirmation: outcome === "booking_confirmed" && Boolean(selectedTime && response.reply.includes(selectedTime)),
    handoff: response.handoff_required && response.reason === "human_request",
  }[step];
  const detail = step === "offer" && response.booking_offer ? response.booking_offer.options.join("\n") : response.reply || response.summary;
  return { passed, outcome, detail };
}
