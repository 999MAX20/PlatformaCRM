import type { AgentTurn, ScheduleEntry } from "../../api/aiConversations";
import { aiConversationsApi } from "../../api/aiConversations";
import { formyCommand } from "./navigationCommand";
import { runFormyCommand, type FormyCommandResult, type VisitList } from "./formyCommands";

type LocalExchange = { result?: FormyCommandResult; sentAt: string; afterSequence: number; question: string };
type Pick = { index: number } | { filter: "cancelled" | "south" | "north" };
type Source = { question: string; at: string; ids: number[]; filters: Pick[]; turn?: number };
export type FilteredResult =
  | { filtered: ScheduleEntry[]; source: Source }
  | { filteredVisits: VisitList; source: Source }
  | { repeatList: true };
export type FollowUp = { kind: "listFollowUp"; pick: Pick; source?: Source };
const expired = { repeatList: true } as const;

function parse(message: string): Pick | undefined {
  const text = message.toLowerCase().replace(/ё/g, "е").replace(/[.,!?]/g, " ").trim().replace(/\s+/g, " ");
  const number = /^(?:(?:открой(?:те)?|покажи(?:те)?|open) )?(?:(?:из списка|тізімдегі|тізімнен|the) )?(перв(?:ый|ую|ого|ое)|втор(?:ой|ую|ого|ое)|трет(?:ий|ью|ьего|ье)|бірінші(?:ні|сін)?|екінші(?:ні|сін)?|үшінші(?:ні|сін)?|first|second|third)(?: из списка| из них| in the list| one| аш| көрсет)?$/u.exec(text);
  if (number) return { index: /^(перв|бір|first)/.test(number[1]) ? 0 : /^(втор|екі|second)/.test(number[1]) ? 1 : 2 };
  if (/^(?:(?:покажи(?:те)? |а )?только отмененн(?:ые|ых)(?: приемы| записи)?|(?:тек )?(?:күші жойылған|бас тартылған)(?:дар(?:ды)?| қабылдауларды)?(?: көрсет)?|(?:show )?only cancel(?:l)?ed)$/.test(text)) return { filter: "cancelled" };
  const branch = /^(?:а |покажи |только |тек )?(?:в |по |in the )?(южн(?:ом|ый|ому)|северн(?:ом|ый|ому)|оңтүстік|солтүстік|south|north) (?:филиал(?:е|у|ында|ындағы)?|бөлімшесінде|branch)(?: көрсет)?$/.exec(text);
  if (branch) return { filter: /^(юж|оң|south)/.test(branch[1]) ? "south" : "north" };
}

export function listFollowUp(message: string, last: LocalExchange | undefined, latest: AgentTurn | undefined): FollowUp | undefined {
  const pick = parse(message);
  if (!pick) return;
  const action: FollowUp = { kind: "listFollowUp", pick };
  if (last && last.afterSequence === (latest?.sequence ?? 0)) {
    if (!last.result) return action;
    const answer = last.result;
    if ("filtered" in answer || "filteredVisits" in answer) action.source = answer.source;
    else if ("patients" in answer || "visits" in answer) {
      const rows = "patients" in answer ? answer.patients : answer.visits;
      action.source = { question: last.question, at: last.sentAt, filters: [], ids: rows.map(row => row.id) };
    }
  } else if (latest?.schedule && !latest.redacted && !latest.schedule.changed) {
    action.source = { question: "", at: latest.created_at, ids: [], filters: [], turn: latest.id };
  }
  return action;
}

function select<T extends { status: string; branch_name?: string | null; branch?: string | number | null }>(rows: T[], filters: Pick[]) {
  for (const item of filters) {
    if ("index" in item) continue;
    if (item.filter === "cancelled") rows = rows.filter(row => row.status === "cancelled" || row.status === "canceled");
    else {
      const name = (row: T) => (row.branch_name ?? String(row.branch ?? "")).toLowerCase().trim();
      const pattern = item.filter === "south" ? /^(юг|южный|оңтүстік|south)( |$)/ : /^(север|северный|солтүстік|north)( |$)/;
      rows = rows.filter(row => pattern.test(name(row)));
      if (new Set(rows.map(name)).size > 1) return;
    }
  }
  return rows;
}

export async function resolveListFollowUp({ pick, source }: FollowUp, conversation: string,
  input: Parameters<typeof runFormyCommand>[1], signal: AbortSignal): Promise<FormyCommandResult> {
  if (!source || !(Date.now() - Date.parse(source.at) < 15 * 60_000)) return expired;
  const filters = "filter" in pick ? [...source.filters, pick] : source.filters;
  const next = { ...source, filters };
  if (source.turn) {
    if (!conversation || !input.allowed("appointments", "view")) return expired;
    const all: ScheduleEntry[] = [];
    let offset: number | null = 0;
    while (offset !== null && !signal.aborted) {
      const turn: AgentTurn = await aiConversationsApi.schedulePage(conversation, source.turn, offset);
      const page = turn.schedule;
      if (turn.redacted || !page || page.changed || page.offset !== offset) return expired;
      all.push(...page.rows);
      if (page.next_offset !== null && (page.next_offset <= offset || all.length >= 1000)) return expired;
      offset = page.next_offset;
    }
    const rows = select(all, filters);
    if (!rows || signal.aborted) return expired;
    if ("index" in pick) return rows[pick.index] ? { path: "/app/appointments/" + rows[pick.index].id } : expired;
    return { filtered: rows, source: next };
  }
  const command = formyCommand(source.question);
  if (!command || !["patient", "bookPatient", "patientVisits", "today", "myTodayVisits"].includes(command.kind)) return expired;
  const result = await runFormyCommand(command, input, signal);
  const same = (rows: { id: number }[]) => rows.length === source.ids.length && rows.every((row, i) => row.id === source.ids[i]);
  if ("patients" in result && "index" in pick && same(result.patients)) {
    return result.patients[pick.index] ? { path: result.patients[pick.index].path } : expired;
  }
  if (!("visits" in result) || !same(result.visits) || result.count !== result.visits.length) return expired;
  const rows = select(result.visits, filters);
  if (!rows) return expired;
  if ("index" in pick) return rows[pick.index] ? { path: "/app/appointments/" + rows[pick.index].id } : expired;
  return { filteredVisits: { ...result, visits: rows, count: rows.length }, source: next };
}
