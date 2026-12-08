import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useForm } from "react-hook-form";
import { I18nProvider, useI18n } from "../../src/lib/i18n";
import { Input } from "../../src/components/ui/Input";
import { Button } from "../../src/components/ui/Button";
import { DatePickerPanel, DateRangePicker } from "../../src/components/ui/DateRangePicker";
import { ClinicalHistoryFilters } from "../../src/features/medical/ClinicalHistoryFilters";
import type { ClinicalHistoryFilters as Filters } from "../../src/api/medicalClinical";
import "@fontsource-variable/manrope";
import "../../src/styles.css";

function Fixture() {
  const { setLanguage, t } = useI18n();
  const [date, setDate] = useState("");
  const [dateTime, setDateTime] = useState("2026-11-26T12:00");
  const [periodOpen, setPeriodOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const [filters, setFilters] = useState<Filters>({ date_from: "2026-11-26", date_to: "2026-11-25" });
  const [applied, setApplied] = useState(0);
  const registration = useForm({ defaultValues: { date: "2000-01-02" } });
  const [submitted, setSubmitted] = useState("");
  const [range, setRange] = useState({ from: "2026-11-20", to: "2026-11-26" });
  const [retainedDate, setRetainedDate] = useState("2026-11-26");
  return <main className="mx-auto max-w-3xl space-y-4 p-4">
    <h1>Calendar consistency — synthetic fixture</h1>
    <nav>{(["ru", "kk", "en"] as const).map(language => <Button key={language} onClick={() => setLanguage(language)}>{language}</Button>)}</nav>
    <Input type="date" label="Birth date" calendarPurpose="birth-date" value={date} onChange={event => setDate(event.target.value)} />
    <Input type="datetime-local" label="Appointment time" value={dateTime} onChange={event => setDateTime(event.target.value)} />
    <output aria-label="Date-time value">{dateTime}</output>
    <output aria-label="Birth value">{date}</output>
    <DateRangePicker label="List period" today="2026-11-26" value={range} onChange={setRange} />
    <output aria-label="Range value">{JSON.stringify(range)}</output>
    <form onSubmit={registration.handleSubmit(value => setSubmitted(value.date))}>
      <Input type="date" label="Registered date" required min="1900-01-01" max="2026-11-26" {...registration.register("date")} />
      <Button type="submit">Submit registered date</Button>
      <Button type="button" onClick={() => registration.reset({ date: "1980-03-15" })}>Reset registered date</Button>
      <output aria-label="Submitted value">{submitted}</output>
    </form>
    <Input type="date" label="Disabled date" disabled value="2026-11-26" readOnly />
    <Input type="date" label="Schedule date" value={retainedDate} onChange={event => { if (event.target.value) setRetainedDate(event.target.value); }} />
    <output aria-label="Schedule value">{retainedDate}</output>
    <Button ref={anchor} onClick={() => setPeriodOpen(true)}>Operations period</Button>
    {periodOpen && <DatePickerPanel anchor={anchor} label="Operations period" value={{ from: "2025-11-25", to: "2026-11-26" }} today="2026-11-26" max="2026-11-26"
      validate={value => (Date.parse(value.to) - Date.parse(value.from)) / 86400000 <= 365}
      validationMessage={t("analyticsWorkspace.periodLimit", { days: 366 })}
      onApply={() => setPeriodOpen(false)} onClose={() => { setPeriodOpen(false); anchor.current?.focus(); }} />}
    <ClinicalHistoryFilters value={filters} options={{ branches: [], authors: [] }} loading={false} onChange={setFilters} onApply={() => setApplied(value => value + 1)} onReset={() => setFilters({})} />
    <output aria-label="Apply count">{applied}</output>
  </main>;
}
createRoot(document.getElementById("root")!).render(<I18nProvider><Fixture /></I18nProvider>);
