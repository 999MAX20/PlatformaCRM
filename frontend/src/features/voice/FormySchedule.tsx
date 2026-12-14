import { useContext, useState } from "react";
import { isAxiosError } from "axios";
import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router";
import { aiConversationsApi, type AgentTurn, type ScheduleEntry, type SchedulePage } from "../../api/aiConversations";
import { useI18n } from "../../lib/i18n";
import { usePatientRoute } from "../medical/PatientWorkspaceScope";
import { FormyList, FormyListContext } from "./FormyList";

const showDate = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");
const clock = (iso: string) => iso.slice(11, 16);

export function ScheduleRows({ rows, total, load, branch, groupDates }: {
  rows: ScheduleEntry[]; total: number; load?: (shown: number) => Promise<boolean>; branch?: string | null; groupDates?: boolean;
}) {
  const { t } = useI18n();
  const patientPath = usePatientRoute();
  return <FormyList label={t("voice.list.title")} count={total} load={load}>
    {rows.map((row, index) => {
      const overnight = row.start.slice(0, 10) !== row.end.slice(0, 10);
      const interval = overnight ? `${clock(row.start)} ${showDate(row.start)} — ${clock(row.end)} ${showDate(row.end)}`
        : `${clock(row.start)}–${clock(row.end)}`;
      const details = [row.specialist, branch ? "" : row.branch].filter(Boolean).join(", ");
      return <li key={row.id} className={`formy-visit${overnight ? " formy-overnight" : ""}`}>
        {groupDates && row.start.slice(0, 10) !== rows[index - 1]?.start.slice(0, 10)
          && <p className="formy-date font-semibold">{showDate(row.start)}</p>}
        <Link to={`/app/appointments/${row.id}`} className="formy-slot platforma-focus-ring font-medium tabular-nums text-brand-700"
          aria-label={[t("voice.list.visit"), interval, row.patient?.name, row.service, details].filter(Boolean).join(", ")}>
          {overnight ? <><span>{clock(row.start)} {showDate(row.start)}</span> — <span>{clock(row.end)} {showDate(row.end)}</span></> : interval}
        </Link>
        <span className="formy-status text-xs font-medium text-platforma-subtle">{t(`status.${row.status}`)}</span>
        {row.patient ? <Link to={patientPath(`/app/clients/${row.patient.id}`)} className="formy-person platforma-focus-ring font-medium text-brand-700"
          aria-label={t("voice.list.client") + " · " + row.patient.name}>
          {row.patient.name}
          <ArrowUpRight size={14} className="ms-0.5 inline" aria-hidden="true" />
        </Link> : null}
        <div className="formy-visit-description text-platforma-subtle">
          {row.service && <p>{row.service}</p>}{details && <p>{details}</p>}
        </div>
      </li>;
    })}
  </FormyList>;
}

export function FormySchedule({ page, turn }: { page: SchedulePage; turn: AgentTurn["id"] }) {
  const { t } = useI18n();
  const { conversation } = useContext(FormyListContext);
  const [extra, setExtra] = useState<ScheduleEntry[]>([]);
  const [hidden, setHidden] = useState<"denied" | "changed">();
  if (hidden) return <p role="status">{t(hidden === "changed" ? "voice.list.changed" : "voice.list.denied")}</p>;
  const rows = [...page.rows, ...extra];
  const first = page.rows[0];
  const offset = first && first.start.slice(-6);
  const tz = offset && (offset.startsWith("-") ? -1 : 1) * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4)));
  const different = first && tz !== -new Date(first.start).getTimezoneOffset();
  async function load(shown: number) {
    const offset = shown < rows.length ? 0 : rows.length;
    try {
      const reply = await aiConversationsApi.schedulePage(conversation, turn, offset);
      if (reply.redacted) { setHidden("denied"); return false; }
      const next = reply.schedule;
      if (!next || next.changed || next.count !== page.count || next.offset !== offset || !next.rows.length) {
        setHidden("changed");
        return false;
      }
      if (offset) setExtra(previous => [...previous, ...next.rows]);
      return true;
    } catch (error) {
      if (!isAxiosError(error) || ![401, 403, 404].includes(error.response?.status ?? 0)) throw error;
      setHidden("denied");
      return false;
    }
  }
  return <section data-formy-schedule="" className="min-w-0 space-y-1 leading-5">
    <div className="flex items-baseline justify-between gap-2 font-semibold">
      <h3>{t("voice.list.title")}</h3><span className="tabular-nums">{page.count}</span>
    </div>
    <p className="text-platforma-subtle">{showDate(page.date)} · {page.branch || t("voice.list.scope")}</p>
    {different && <p className="text-xs text-platforma-subtle">{t("voice.list.time")} (UTC{offset})</p>}
    {page.count ? <ScheduleRows rows={rows} total={page.count} branch={page.branch} load={conversation ? load : undefined} />
      : <p role="status">{t("voice.command.noToday")}</p>}
  </section>;
}
