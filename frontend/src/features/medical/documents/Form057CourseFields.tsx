import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  form057CourseCategories, readForm057CourseSources, type AppointmentClinicalContext,
  type ClinicalContent, type Form057CourseCategory, type Form057CourseEvent,
} from "../../../api/medicalClinical";
import { Button } from "../../../components/ui/Button";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { Textarea } from "../../../components/ui/Textarea";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { localeByLanguage } from "../../calendar/calendarConstants";

const states = ["started", "continued", "completed", "completed_here"] as const;
const prefix = "medical.form057Courses";

function CourseList({ events, onRemove }: { events: Form057CourseEvent[]; onRemove?: (index: number) => void }) {
  const { t } = useI18n();
  return <ul className="divide-y divide-platforma-border text-sm">
    {events.map((event, index) => <li key={`${event.state}-${"source_id" in event ? event.source_id : event.category}`}
      className="flex flex-wrap items-start justify-between gap-2 py-2">
      <div className="min-w-0 break-words">
        <span className="font-medium">{t(`${prefix}.${event.category}`)}</span>
        <span className="block text-platforma-muted">
          {t(`${prefix}.${event.state}`)}{"source_id" in event && ` · №${event.source_id}`}
        </span>
        {"outcome" in event && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{event.outcome}</p>}
      </div>
      {onRemove && <Button type="button" size="sm" variant="secondary"
        onClick={() => onRemove(index)}>{t(`${prefix}.remove`)}</Button>}
    </li>)}
  </ul>;
}

export function Form057CourseRead({ content }: { content: ClinicalContent }) {
  const { t } = useI18n();
  if (!content.form_057_courses?.length) return null;
  return <section className="rounded-md border border-platforma-border p-3">
    <h3 className="text-sm font-semibold">{t(`${prefix}.editor`)}</h3>
    <CourseList events={content.form_057_courses} />
  </section>;
}

export function Form057CourseFields({ context, content, disabled, onChange }: {
  context: AppointmentClinicalContext; content: ClinicalContent; disabled: boolean;
  onChange: (content: ClinicalContent) => void;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const [state, setState] = useState<Form057CourseEvent["state"] | "">("");
  const [category, setCategory] = useState<Form057CourseCategory | "">("");
  const [sourceId, setSourceId] = useState("");
  const [outcome, setOutcome] = useState("");
  const linking = state === "continued" || state === "completed";
  const finishing = state === "completed" || state === "completed_here";
  const events = content.form_057_courses ?? [];
  const encounterId = context.encounter!.id;
  const scope = { business_id: context.business_id, patient_id: context.patient.id };
  const sources = useQuery({
    queryKey: ["form-057-course-sources", user?.id, scope.business_id, scope.patient_id, encounterId],
    enabled: linking, retry: false, gcTime: 0,
    queryFn: ({ signal }) => readForm057CourseSources(encounterId, scope, signal),
  });
  const options = (sources.isError ? [] : sources.data?.results ?? [])
    .filter(item => !events.some(event => "source_id" in event && event.source_id === item.id));
  const source = options.find(item => String(item.id) === sourceId);
  const usedCategories = new Set(events.filter(event => !("source_id" in event)).map(event => event.category));
  const placeholder = { value: "", label: t(`${prefix}.choose`) };
  const unavailable = disabled || !state || (linking ? !source : !category || usedCategories.has(category))
    || (finishing && !outcome.trim());

  function update(next: Form057CourseEvent[]) {
    const result = { ...content };
    if (next.length) result.form_057_courses = next;
    else delete result.form_057_courses;
    onChange(result);
  }

  function addEvent() {
    if (unavailable) return;
    let event: Form057CourseEvent;
    if (source && state === "continued") event = { state, source_id: source.id, category: source.category };
    else if (source && state === "completed") event = { state, source_id: source.id, category: source.category, outcome: outcome.trim() };
    else if (category && state === "started") event = { state, category };
    else if (category && state === "completed_here") event = { state, category, outcome: outcome.trim() };
    else return;
    update([...events, event]);
    setState(""); setSourceId(""); setCategory(""); setOutcome("");
  }

  return <details className="rounded-md border border-platforma-border p-3">
    <summary className="cursor-pointer text-sm font-semibold">{t(`${prefix}.editor`)}</summary>
    <div className="mt-3 space-y-3">
      {!!events.length && <CourseList events={events}
        onRemove={disabled ? undefined : index => update(events.filter((_, position) => position !== index))} />}
      {events.length < 16 && <>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select label={t(`${prefix}.event`)} value={state} disabled={disabled}
            options={[placeholder, ...states.map(value => ({ value, label: t(`${prefix}.${value}`) }))]}
            onChange={e => {
              const next = states.find(value => value === e.target.value) ?? "";
              setState(next); setCategory(""); setSourceId(""); setOutcome("");
            }} />
          {linking ? <Select label={t(`${prefix}.source`)} value={source ? sourceId : ""} disabled={disabled}
            options={[placeholder, ...options.map(item => ({
              value: String(item.id),
              label: t(`${prefix}.sourceOption`, {
                category: t(`${prefix}.${item.category}`), id: item.id,
                date: formatDateTime(item.started_at, sources.data?.timezone, true, localeByLanguage[language]),
              }),
            }))]} onChange={e => setSourceId(e.target.value)} />
            : !!state && <Select label={t(`${prefix}.category`)} value={category} disabled={disabled}
              options={[placeholder, ...form057CourseCategories.filter(value => !usedCategories.has(value))
                .map(value => ({ value, label: t(`${prefix}.${value}`) }))]}
              onChange={e => setCategory(form057CourseCategories.find(value => value === e.target.value) ?? "")} />}
        </div>
        {linking && sources.isFetching && <p role="status" className="text-sm">{t(`${prefix}.loading`)}</p>}
        {linking && sources.error && <ErrorState error={sources.error} onReadRetry={() => sources.refetch()} retrying={sources.isFetching} />}
        {linking && sources.isSuccess && !options.length && <p className="text-sm text-platforma-muted">{t(`${prefix}.noSources`)}</p>}
        {finishing && <Textarea label={t(`${prefix}.outcome`)} value={outcome} maxLength={500} disabled={disabled}
          onChange={event => setOutcome(event.target.value)} />}
        {!!state && <Button type="button" variant="secondary" disabled={unavailable} onClick={addEvent}>
          {t(`${prefix}.add`)}
        </Button>}
      </>}
    </div>
  </details>;
}
