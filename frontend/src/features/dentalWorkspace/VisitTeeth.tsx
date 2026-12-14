import { ChevronLeft, ChevronRight, Images } from "lucide-react";
import { useContext, useState, type ReactNode, type RefObject } from "react";
import type { ToothObservation } from "../../api/medicalTooth";
import { useI18n } from "../../lib/i18n";
import { DentalChart, toothState, type Dentition } from "./DentalChart";
import { Button, Icon, LinkBtn, Row, Sheet, Switch } from "./elements";
import { VisitScope } from "./VisitScope";
import { useVisitLabels } from "./visitContext";

type VisitTeethProps = {
  chart: RefObject<HTMLDivElement | null>; mode: Dentition; asOf?: string; focused?: number;
  rows: ToothObservation[]; select: (tooth: number) => void; selected: number | null; sequence: number[];
  close: () => void; files?: () => void; links?: ReactNode; history: ReactNode;
  editor?: (footer: HTMLDivElement | null) => ReactNode; guard?: ReactNode;
};

export function VisitTeeth({ chart, mode, asOf, focused, rows, select, selected, sequence,
  close, files, links, history, editor, guard }: VisitTeethProps) {
  const { t } = useI18n();
  const d = (key: string) => t(`dental.page.${key}`);
  const [list, setList] = useState(false);
  const [section, choose] = useState<"item" | "history">("item");
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const page = useContext(VisitScope)!;
  const { interval, date, clock } = useVisitLabels(page.zone);
  const current = selected ?? focused;
  const name = (tooth: number) => t("dental.page.toothWhere", { n: tooth });
  const status = (tooth: number) => t(`medical.tooth.status.${toothState(rows, tooth)}`);
  function open(tooth: number) {
    setList(false);
    choose("item");
    select(tooth);
  }
  function move(delta: number) {
    if (selected === null) return;
    const index = sequence.indexOf(selected);
    select(sequence[(index + delta + sequence.length) % sequence.length]);
  }
  return <div className="pv-slot" ref={chart}>
    <DentalChart rows={rows} mode={mode} selected={current} onSelect={open} onStatus={!asOf && page.canChart ? open : undefined} />
    <div className="chart-foot">
      <small>{current ? name(current) + ", " + status(current) :
        d(asOf || !page.canChart ? "readOnly" : "selectTeeth")}</small>
      {!!rows.length && <LinkBtn onClick={() => setList(true)}>{d("observationList")}<ChevronRight size={15} aria-hidden /></LinkBtn>}
    </div>
    {list && <Sheet title={d("observationList")} onClose={() => setList(false)}>
      {rows.map(row => <Row key={row.history_id}
        label={[name(row.tooth), row.surface, t(`medical.tooth.status.${row.tooth_status || "observation"}`)].filter(Boolean).join(" · ")}
        detail={[row.diagnosis, row.observation, row.author_name, date(row.observed_at, true)].filter(Boolean).join(" / ")}
        onClick={sequence.includes(row.tooth) ? () => open(row.tooth) : undefined} />)}
    </Sheet>}
    {selected !== null && <Sheet kind="drawer" title={name(selected)} onClose={close}
      desc={asOf ? t("dental.page.toothSnapshot", { date: date(asOf, true) + ", " + clock(asOf) }) :
        t("dental.page.toothExam", { id: page.visit.id }) + " / " + date(page.visit.start_at) + ", " + interval(page.visit)}
      footer={<><Button onClick={close}>{t(editor ? "common.cancel" : "common.close")}</Button>
        <div className="pv-slot" hidden={section !== "item"} ref={setFooter} /></>}>
      <div className="spread">
        <Icon icon={ChevronLeft} label={t("medical.page.previousTooth")} onClick={() => move(-1)} />
        <Switch name={name(selected)} value={section} opts={{ item: editor ? t("medical.tooth.observation") : d("toothStatus"),
          history: d("history") }} choose={choose} />
        <Icon icon={ChevronRight} label={t("medical.page.nextTooth")} onClick={() => move(1)} />
      </div>
      <div hidden={section !== "item"} className="pv-slot">
        {editor ? editor(footer) : <>
          <div><small>{d("toothStatus")}</small><strong className="block">{status(selected)}</strong></div>
          {rows.filter(row => row.tooth === selected).map(row => <Row key={row.history_id}
            label={row.surface || t("medical.tooth.whole")} detail={[row.diagnosis, row.observation].filter(Boolean).join(" / ")} />)}
          <small>{t("medical.tooth.readOnly")}</small>
        </>}
        {files && <LinkBtn icon={Images} onClick={files}>{d("toothFiles")}</LinkBtn>}
        <details><summary>{d("toothLinks")}</summary><div className="pv-native">{links}</div></details>
      </div>
      {section === "history" && <div className="pv-native">{history}</div>}
      {guard}
    </Sheet>}
  </div>;
}
