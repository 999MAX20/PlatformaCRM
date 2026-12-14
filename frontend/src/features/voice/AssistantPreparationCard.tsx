import { Link } from "react-router";
import type { AssistantPreparation } from "../../api/medicalAssistants";
import { useI18n } from "../../lib/i18n";
import { formatFormyDate } from "./formyDates";
import { clinicHomePath } from "../medical/clinicHomePath";

export function AssistantPreparationCard({ briefing, timeZone, onOpenSource }: {
  briefing: AssistantPreparation; timeZone: string; onOpenSource?: () => void;
}) {
  const { t } = useI18n();
  const title = t("medical.formy.preparationTitle");
  return <section aria-label={title} className="min-w-0 space-y-2" data-testid="formy-assistant-preparation">
    <h3 className="font-semibold">{title} · {formatFormyDate(briefing.day, timeZone)}</h3>
    {briefing.results.length ? <ul className="min-w-0 divide-y divide-platforma-border">
      {briefing.results.map(row => <li key={row.invitation_id} className="space-y-1 break-words py-2 text-sm">
        <p className="font-medium"><time dateTime={row.start_at}>{formatFormyDate(row.start_at, timeZone).slice(0, 5)}</time>{" · "}{row.branch_name}</p>
        <p>{row.clinician_name}</p>
        <p className={row.rooms.length ? "" : "text-platforma-warning"}>{row.rooms.length ? row.rooms.join(", ") : t("medical.formy.preparationRoomMissing")}</p>
        <Link className="platforma-focus-ring entity-text-link inline-flex min-h-8 items-center" onClick={onOpenSource}
          to={clinicHomePath("assistant", { invitation: String(row.invitation_id) })}>{t("medical.formy.preparationOpenVisit")}</Link>
      </li>)}
    </ul> : <p role="status">{t("medical.formy.preparationEmpty")}</p>}
    {briefing.has_more && <Link className="entity-text-link" onClick={onOpenSource} to={clinicHomePath("assistant")}>
      {t("medical.formy.openAssistant")}
    </Link>}
  </section>;
}
