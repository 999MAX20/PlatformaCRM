import { Button } from "../../../components/ui/Button";
import { StatusNotice } from "../../../components/ui/StatusNotice";
import { useI18n } from "../../../lib/i18n";
import type { BusinessKnowledgeItem } from "../../../types";
import type { AgentFormState, AgentSection, BotDraftState } from "../aiAgentsTypes";
import { customerActionsFromSettings } from "../customerActions";

// A hint, never an authority grant. Ignore prohibitions and unpublished materials.
const requestsTimes = /(?:предло[жг]|предлаг|покаж|показ|показыв|подбер|подбир|уточни доступн|проверь|проверя|offer|show|suggest|check).{0,64}(?:врем|слот|интервал|окн|расписан|times?|slots?|availability)|(?:бос уақыт|уақыт аралығ).{0,40}(?:ұсын|көрсет|тексер)/iu;
const requestsBooking = /(?:создай|создавай|оформляй|оформи|подтверди|подтверждай).{0,28}(?:визит|запис|при[её]м)|записывай (?:пациент|клиент)|(?:book|confirm|schedule|create) (?:an? |the )?(?:appointment|visit)|қабылдауға жаз/iu;
const prohibited = /(?:^|\s)(?:не|нельзя|запрещено|никогда|don't|never|not)\s|ұсынба|жазба|көрсетпе/iu;

export function AgentBookingNotice({ form, draft, items, section, navigate }: {
  form: AgentFormState; draft: BotDraftState; items: BusinessKnowledgeItem[];
  section: AgentSection; navigate: (section: AgentSection) => void;
}) {
  const { t } = useI18n();
  const settings = draft.settings_json;
  const pipeline = customerActionsFromSettings(settings);
  const creation = pipeline.create_appointment && form.allowed_tools.includes("create_appointment");
  const viewing = settings.view_availability === true && settings.use_management_data !== false;
  const instructions = [form.system_prompt, form.rules_text, form.role_description, String(settings.business_notes ?? "")];
  const knowledge = items.filter(item => item.is_active && item.customer_visible).map(item => item.content);
  function issue(texts: string[]) {
    const sentences = texts.flatMap(text => text.split(/[.!?;\n]/)).filter(text => !prohibited.test(text));
    if (!creation && !viewing && sentences.some(text => requestsTimes.test(text))) return "times";
    if ((!creation || pipeline.appointment_creation_policy !== "automatic")
      && sentences.some(text => requestsBooking.test(text))) return "booking";
  }
  const fromProfile = issue(instructions);
  const conflict = fromProfile || issue(knowledge);
  if (!conflict) return null;
  return <StatusNotice compact tone="warning" ariaLive="polite" className="mb-4"
    title={t(fromProfile ? "aiAgents.conflict.profile" : "aiAgents.conflict.knowledge")}
    description={t(conflict === "times" ? "aiAgents.conflict.times" : "aiAgents.conflict.booking")}
    action={section !== "actions" && <Button variant="secondary" onClick={() => navigate("actions")}>
      {t("aiAgents.overview.bookingLink")}
    </Button>} />;
}
