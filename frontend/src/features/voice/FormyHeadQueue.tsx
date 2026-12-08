import { Link } from "react-router";
import type { DocumentHeadGaps, DocumentHeadQueue } from "../../api/medicalDocuments";
import { useI18n } from "../../lib/i18n";
import { documentFieldLabel } from "../medical/templates/TemplateFields";
import { formatFormyDate } from "./formyDates";

const sourceStyle = "entity-text-link platforma-focus-ring inline-flex min-h-8 items-center";

function headVersionPath({ version_id, patient_id, branch_id }: DocumentHeadQueue["results"][number] |
  Extract<DocumentHeadGaps["results"][number], { version_id: number }>) {
  return `/app/medical/document-review?version=${version_id}&patient=${patient_id}&branch=${branch_id}`;
}

export function FormyHeadQueue({ queue, timeZone, onOpenSource }: {
  queue: DocumentHeadQueue; timeZone: string; onOpenSource?: () => void;
}) {
  const { t } = useI18n();
  const title = t("medical.formy.headQueueTitle");
  return <section aria-label={title} className="space-y-2" data-testid="formy-head-queue">
    <h3 className="font-semibold">{title}</h3>
    {queue.results.length > 0 && <ul className="divide-y divide-platforma-border">
      {queue.results.map(row => <li key={row.version_id} className="break-words py-2 text-sm">
        <p>{row.branch_name} · <time dateTime={row.submitted_at}>{formatFormyDate(row.submitted_at, timeZone)}</time></p>
        <Link className={sourceStyle} onClick={onOpenSource} to={headVersionPath(row)}>
          {t("medical.formy.headQueueOpen", { revision: row.revision })}
        </Link>
      </li>)}
    </ul>}
    {queue.has_more ? <p role="status">{t("medical.formy.headQueuePartial")}</p>
      : queue.results.length === 0 ? <p role="status">{t("medical.formy.headQueueEmpty")}</p> : null}
  </section>;
}

export function FormyHeadGaps({ summary, timeZone, onOpenSource }: {
  summary: DocumentHeadGaps; timeZone: string; onOpenSource?: () => void;
}) {
  const { t } = useI18n();
  const title = t("medical.formy.headGapsTitle");
  return <section aria-label={title} className="space-y-2" data-testid="formy-head-gaps">
    <h3 className="font-semibold">{title}</h3>
    {summary.results.length > 0 ? <ul className="divide-y divide-platforma-border">
      {summary.results.map(row => {
        const fieldLabels = row.missing_fields.map(field => documentFieldLabel(field, t)).filter(Boolean).join(", ");
        return <li key={row.version_id ?? `missing-${row.appointment_id}-${row.kind_id}`} className="break-words py-2 text-sm">
          <p className="font-medium">{row.name}</p>
          <p>{t(`medical.formy.headGapsStatus.${row.status}`)}</p>
          {row.missing_fields.length > 0 ? <p>
            {t("medical.formy.headGapsMissingFields", { count: row.missing_fields.length })}
            {fieldLabels ? ` · ${fieldLabels}` : ""}
          </p> : null}
          <p className="text-platforma-subtle">{row.branch_name} · <time dateTime={row.started_at}>{formatFormyDate(row.started_at, timeZone)}</time></p>
          <Link className={sourceStyle} onClick={onOpenSource}
            to={row.status === "missing" ? `/app/appointments/${row.appointment_id}` :
              headVersionPath(row) + (row.missing_fields.length ? "&fields=1" : "")}>
            {row.status === "missing" ? t("medical.formy.headGapsOpenVisit") : t("medical.formy.headQueueOpen", { revision: row.revision })}
          </Link>
        </li>;
      })}
    </ul> : null}
    {summary.has_more ? <p role="status">{t("medical.formy.headGapsPartial")}</p>
      : summary.results.length === 0 ? <p role="status">{t("medical.formy.headGapsEmpty")}</p> : null}
  </section>;
}
