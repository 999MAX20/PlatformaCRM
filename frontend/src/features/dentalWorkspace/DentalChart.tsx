import { useEffect, useId, useState, type KeyboardEvent } from "react";
import type { ToothObservation, ToothStatus } from "../../api/medicalTooth";
import { useI18n } from "../../lib/i18n";
import { Switch, useWidth } from "./elements";

export type Dentition = "primary" | "permanent" | "mixed";
export const tones: Record<ToothStatus, string> = {
  not_examined: "none", no_findings: "normal", caries: "caries", treated: "treated", filling: "fill",
  crown: "crown", implant: "implant", absent: "absent", observation: "watch",
};
const bounds = [[25, 290], [320, 525], [570, 790], [820, 1060], [1080, 1320], [1325, 1615], [1615, 1890], [1890, 2172]];
const legend: ToothStatus[] = ["caries", "filling", "crown", "implant", "absent", "observation", "treated", "no_findings", "not_examined"];
const tinted = legend.filter(state => !["not_examined", "no_findings", "absent"].includes(state));

function paired(right: number, left: number) {
  const length = right > 4 ? 5 : 8;
  return Array.from({ length }, (_, i) => right * 10 + length - i)
    .concat(Array.from({ length }, (_, i) => left * 10 + i + 1));
}
const permanent = [paired(1, 2), paired(4, 3)];
const primary = [paired(5, 6), paired(8, 7)];
const mixed = [permanent[0], primary[0], primary[1], permanent[1]];
const leftSide = (n?: number) => [2, 3, 6, 7].includes(Math.floor((n ?? 0) / 10));

export function observedDentition(rows: ToothObservation[]): Dentition {
  if (!rows.some(row => row.tooth > 50)) return "permanent";
  return rows.some(row => row.tooth < 50) ? "mixed" : "primary";
}

export function toothState(rows: ToothObservation[], tooth: number): ToothStatus {
  return rows.find(row => row.tooth === tooth && !row.surface)?.tooth_status ??
    (rows.some(row => row.tooth === tooth) ? "observation" : "not_examined");
}

function ToothPicture({ number, state, id }: { number: number; state: ToothStatus; id: string }) {
  const index = number % 10;
  const [left, right] = bounds[index - 1 + (number > 50 && index >= 4 ? 2 : 0)];
  return <svg className={"tooth-image color-" + tones[state]} aria-hidden viewBox={left + " 0 " + (right - left) + " 724"} preserveAspectRatio="none">
    {state === "absent" ? <g stroke="currentColor" strokeWidth="14">
      <path d={"M" + (left + 32) + " 220L" + (right - 32) + " 500M" + (left + 32) + " 500L" + (right - 32) + " 220"} />
    </g> : <use href={"#" + id} filter={tinted.includes(state) ? "url(#" + id + state + ")" : undefined} />}
  </svg>;
}

export function DentalChart({ rows, onSelect, overview = false, selected, mode = observedDentition(rows), disabled, onStatus }: {
  rows: ToothObservation[]; onSelect: (tooth: number) => void; selected?: number; overview?: boolean; mode?: Dentition;
  disabled?: boolean; onStatus?: (tooth: number, anchor: HTMLButtonElement) => void;
}) {
  const { t } = useI18n();
  const compact = useWidth() < 760;
  const [side, setSide] = useState(leftSide(selected) ? "left" : "right");
  const id = useId().replace(/[^A-Za-z0-9_-]/g, "") + "-chart";
  const arches = mode === "mixed" ? mixed : mode === "primary" ? primary : permanent;
  const half = Number(side === "left");
  const visible = arches.map(row => compact ? row.slice(half * row.length / 2, (half + 1) * row.length / 2) : row);
  const states = new Map(arches.flat().map(n => [n, toothState(rows, n)]));
  const present = new Set(states.values());
  useEffect(() => { if (selected) setSide(leftSide(selected) ? "left" : "right"); }, [selected]);
  function move(event: KeyboardEvent<HTMLButtonElement>, row: number, column: number) {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nextRow = row + Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
    if (!arches[nextRow]) return;
    const base = column + (compact ? half * visible[row].length : 0);
    const target = event.key === "Home" ? 0 : event.key === "End" ? arches[nextRow].length - 1 :
      nextRow !== row ? Math.floor((base + 0.5) * arches[nextRow].length / arches[row].length) :
        base + (event.key === "ArrowLeft" ? -1 : 1);
    const number = arches[nextRow][target];
    if (!number) return;
    setSide(leftSide(number) ? "left" : "right");
    requestAnimationFrame(() => document.getElementById(id + number)?.focus());
  }
  return <div className={"teeth-ui " + (overview ? "mini-teeth" : "")} aria-label={t("medical.tooth.status")} role="group">
    <svg aria-hidden className="atlas-source" width="0" height="0"><defs>
      <image id={id} width="2172" height="724" href="/assets/dental/tooth-atlas.png" />
      {tinted.map(state => <filter key={state} id={id + state} colorInterpolationFilters="sRGB">
        <feFlood floodColor={"var(--" + tones[state] + ")"} floodOpacity=".54" />
        <feComposite in2="SourceAlpha" operator="in" /><feBlend in2="SourceGraphic" mode="normal" />
      </filter>)}
    </defs></svg>
    {compact && <Switch className="teeth-switch" name={t("dental.page.side")} opts={{ right: t("dental.page.right"), left: t("dental.page.left") }}
      value={side} choose={setSide} />}
    <div className="arc">{visible.map((row, k) => <div className={"arch " + (k >= visible.length / 2 ? "low" : "high")} key={k}>
      {row.map((n, j) => {
        const state = states.get(n)!;
        const label = t("medical.tooth.tooth") + " " + n + ", " + t(`medical.tooth.status.${state}`).toLocaleLowerCase();
        return <button type="button" id={id + n} key={n} aria-label={label} title={label} className={"tooth color-" + tones[state]}
          aria-pressed={selected === n} data-tooth-state={state} data-tooth-focused={selected === n} data-tooth={n} data-focus-return-id={"tooth-" + n}
          disabled={disabled} onClick={() => onSelect(n)} onKeyDown={e => move(e, k, j)}
          onContextMenu={onStatus ? event => { event.preventDefault(); onStatus(n, event.currentTarget); } : undefined}>
          <ToothPicture number={n} state={state} id={id} /><span>{n}</span>
        </button>;
      })}
    </div>)}</div>
    <div className="legend">{legend.filter(state => present.has(state))
      .map(state => <span key={state} className={"color-" + tones[state]}><i />{t(state === "no_findings" ? "dental.page.normal" : "medical.tooth.status." + state)}</span>)}</div>
  </div>;
}
