import { createPortal } from "react-dom";
import { ClinicalPageSlots } from "./clinicalPageSlots";
import { Fragment, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronRight } from "lucide-react";
import type { ClinicalContent, ClinicalField } from "../../api/medicalClinical";
import { useI18n } from "../../lib/i18n";
import { formatDateTime } from "../../lib/format";
import { localeByLanguage } from "../calendar/calendarConstants";

const visitSections = [
  { id: "history", title: "complaintsAndHistory", fields: ["anamnesis", "concomitant_conditions", "allergies", "contraindications"] },
  { id: "exam", title: "exam", fields: ["examination", "bite", "oral_tissues"] },
  { id: "diagnosis", title: "investigationsAndDiagnosis", fields: ["investigation_results", "diagnosis"] },
  { id: "treatment", title: "treatmentAndRecommendations", fields: ["procedures", "plan", "epicrisis", "recommendations"] },
] as const;

export function AppointmentExamOverview({ content, onChange, renderField, chart, treatment, startedAt, inProgress }: {
  content: ClinicalContent; onChange: (content: ClinicalContent) => void;
  renderField: (field: ClinicalField, value: ClinicalContent, change: (value: ClinicalContent) => void) => ReactNode;
  chart?: ReactNode;
  treatment?: ReactNode;
  startedAt?: string;
  inProgress: boolean;
}) {
  const { t, language } = useI18n();
  const sectionPrefix = useId();
  const [activeSection, setActiveSection] = useState<string>(visitSections[0].id);
  useEffect(() => {
    const headings = visitSections.map(({ id }) => document.getElementById(`${sectionPrefix}-${id}`));
    function updateActiveSection() {
      let active: (typeof visitSections)[number]["id"] = visitSections[0].id;
      for (const [index, heading] of headings.entries()) {
        if (!heading) continue;
        const offset = parseFloat(getComputedStyle(heading).scrollMarginBlockStart);
        if (heading.getBoundingClientRect().top <= offset + 2) active = visitSections[index].id;
      }
      const lastHeading = headings[headings.length - 1];
      const scroller = document.scrollingElement;
      if (lastHeading && scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2
        && lastHeading.getBoundingClientRect().top < window.innerHeight / 2) {
        active = visitSections[visitSections.length - 1].id;
      }
      setActiveSection(active);
    }
    updateActiveSection();
    window.addEventListener("scroll", updateActiveSection, { passive: true });
    window.addEventListener("resize", updateActiveSection);
    return () => {
      window.removeEventListener("scroll", updateActiveSection);
      window.removeEventListener("resize", updateActiveSection);
    };
  }, [sectionPrefix]);
  const warningsSlot = useContext(ClinicalPageSlots)?.warnings;
  const warningFields = (["allergies", "contraindications"] as const).filter(field => content[field]?.trim());
  const warnings = warningFields.length > 0 ? <div className="mb-3 grid min-w-0 gap-2">
    {warningFields.map(field => <div className="appointment-warning" key={field} role="note">
      <AlertTriangle size={20} aria-hidden />
      <p className="min-w-0"><strong>{t(`medical.clinical.${field}`)}:</strong>{" "}{content[field]}</p>
    </div>)}
  </div> : null;
  return <>
    {warningsSlot ? createPortal(warnings, warningsSlot) : warnings}
    <section className="appointment-exam-card">
      <div className="appointment-exam-heading">
        <h2>{t("medical.page.exam")}</h2>
        {startedAt && <time dateTime={startedAt}>{formatDateTime(startedAt, undefined, true, localeByLanguage[language])}</time>}
        {inProgress && <span role="status" className="appointment-exam-status" data-testid="encounter-in-progress">{t("medical.clinical.inProgress")}</span>}
      </div>
      {renderField("complaints", content, onChange)}
      {chart}
    </section>
    {treatment}
    {(["plan", "recommendations"] as const).map(field => {
      const targetId = `clinical-field-${field}`;
      const summary = content.not_applicable?.[field] || content[field] || (field === "plan" ? content.plan_steps?.[0]?.description : undefined);
      return <a key={field} className="appointment-summary-card appointment-field-shortcut platforma-focus-ring" href={`#${targetId}`} onClick={event => {
        const input = document.getElementById(targetId);
        if (!input) return;
        event.preventDefault();
        input.focus({ preventScroll: true });
        input.scrollIntoView({ block: "center" });
      }}><strong>{t(`medical.clinical.${field}`)}</strong><span>{summary || t("medical.clinical.notRecorded")}</span><ChevronRight size={16} aria-hidden /></a>;
    })}
    <div className="appointment-visit-sections">
      <nav className="appointment-visit-navigation" aria-label={t("medical.page.encounter")}>
        {visitSections.map(({ id, title }) => {
          const targetId = `${sectionPrefix}-${id}`;
          return <a key={id} className="platforma-focus-ring" href={`#${targetId}`}
            aria-current={activeSection === id ? "location" : undefined} onClick={event => {
            const heading = document.getElementById(targetId);
            if (!heading) return;
            event.preventDefault();
            setActiveSection(id);
            heading.focus({ preventScroll: true });
            heading.scrollIntoView({ block: "start" });
          }}>{t(`medical.page.${title}`)}</a>;
        })}
      </nav>
      <div className="appointment-visit-section-list">
        {visitSections.map(({ id, title, fields }) => <section key={id} className="appointment-summary-card space-y-3"
          aria-labelledby={`${sectionPrefix}-${id}`}>
          <h2 id={`${sectionPrefix}-${id}`} tabIndex={-1}>{t(`medical.page.${title}`)}</h2>
          {fields.map(field => <Fragment key={field}>{renderField(field, content, onChange)}</Fragment>)}
        </section>)}
      </div>
    </div>
  </>;
}
