import { CircleHelp } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useI18n } from "../../lib/i18n";
import { useAuth } from "../auth/AuthProvider";

export function FormyLearningTrigger() {
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const { t } = useI18n();
  if (!user || !business) return null;

  return <Button type="button" variant="ghost" size="icon" disabled
    className="h-11 w-11 min-h-11 min-w-11 shrink-0 rounded-control px-0"
    title={t("voice.learn.title")} aria-label={t("voice.learn.title")}>
    <CircleHelp size={20} aria-hidden="true" />
  </Button>;
}
