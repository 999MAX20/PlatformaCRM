import { ArrowLeft, CalendarCheck, Save, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { getApiErrorMessage } from "../../api/client";
import type { PatientAdministration, PatientDemographics } from "../../api/medicalPatients";
import { useI18n } from "../../lib/i18n";
import { DataPairs } from "./ChartView";
import { Field } from "./controls";
import { Banner, Block, Button, Head, LinkBtn, Row, Switch, useWidth } from "./elements";
import { usePatientPage } from "./PatientScope";
import { useVisitLabels } from "./visitContext";

export type ProfileActions = {
  representatives?: ReactNode; verify?: () => void; correct?: () => void; correctIin?: () => void;
  saved?: boolean; canChange: boolean;
};
type Fields = ReadonlyArray<readonly [keyof PatientDemographics, number]>;
type Form = ProfileActions & {
  patient: PatientAdministration | null; clientName: string; data: PatientDemographics;
  change: (key: keyof PatientDemographics, value: string) => void; sections: readonly { label: string; fields: Fields }[];
  iin: string; changeIin: (value: string) => void; reason: string; changeReason: (reason: string) => void;
  pending: boolean; dirty: boolean; conflict: boolean; error: unknown; reset: () => void; submit: () => void;
};

export function PatientProfile(props: Form) {
  const { t } = useI18n();
  const d = (name: string) => t(`dental.page.${name}`);
  const { selected, zone, openVisit, client, profileActions, cardNumber, reservation, go } = usePatientPage();
  const { visit } = selected;
  const { date, interval, birth } = useVisitLabels(zone);
  const width = useWidth();
  const location = useLocation();
  const navigate = useNavigate();
  const form = useId();
  const params = new URLSearchParams(location.search);
  const { patient, representatives, sections, data, canChange, saved, verify, dirty, pending, conflict, error, correct, correctIin } = props;
  const groups: Record<string, string> = {
    main: d("profileMain"), address: d("profileAddress"), job: t("medical.patientWork"),
    plan: t("medical.patientInsurance"), ...(representatives ? { reps: t("medical.representatives") } : {}),
  };
  const requested = params.get("section") || "";
  const focus = location.hash.match(/^#patient-field-([a-z_]+)$/)?.[1];
  const sourceGroup = focus === "address" ? "address" : focus ?
    Object.keys(groups)[sections.findIndex(group => group.fields.some(([key]) => key === focus))] || "main" : null;
  const active = sourceGroup || (Object.prototype.hasOwnProperty.call(groups, requested) ? requested : "main");
  const grouped = sections[Object.keys(groups).indexOf(active)];
  const [expanded, setExpanded] = useState(false);
  const [customSex, setCustomSex] = useState(false);
  const manualSex = customSex || !["", "male", "female"].includes(data.sex ?? "");
  const hasDetails = sections[0].fields.some(([key]) => key === focus);
  useEffect(() => { if (hasDetails) setExpanded(true); }, [hasDetails, focus]);
  const confirmed = patient?.identity_status === "verified";
  const from = params.get("from058");
  const fromForm = (from === "visit" && !!visit) || from === "patient";
  const back = () => {
    if (from === "visit" && visit) {
      navigate("/app/appointments/" + visit.id + "?tab=documents&section=form", { state: location.state });
    } else go("files", { section: "form" });
  };
  const choose = (section: string) => {
    params.set("section", section);
    navigate({ search: params.toString(), hash: "" }, { state: location.state, replace: true, preventScrollReset: true });
  };
  useEffect(() => {
    if (saved && fromForm && !pending && !dirty) back();
  }, [saved, fromForm, pending, dirty]);
  const groupsFields = (fields: Fields) => fields.map(([key, maxLength]) =>
    <Field key={key} label={t(`medical.${key}`)} value={data[key] ?? ""} maxLength={maxLength} id={"patient-field-" + key}
      readOnly={!canChange} onChange={value => props.change(key, value)} />);
  const locked = pending || conflict || !canChange;
  const change = (key: keyof PatientDemographics) => (value: string) => props.change(key, value);
  const name = patient?.full_name || props.clientName;
  const actions = canChange && (dirty || !patient || pending) ? <>
    {dirty && <Button disabled={pending} onClick={props.reset}>{t("common.cancel")}</Button>}
    <Button kind="primary" icon={Save} type="submit" form={form} disabled={pending || conflict}>
      {pending ? t("common.loadingData") : fromForm ? d("saveReturn") : d("saveProfile")}</Button>
  </> : verify ? <Button icon={ShieldCheck} kind="primary" onClick={verify}>{t("medical.verify")}</Button> : null;

  return <div className="split profile-grid">
    <div className="block-ui form-area">
      <Head title={d("profileTitle")} desc={visit && [t("dental.page.patientForVisit", { id: visit.id }), visit.branch_name].filter(Boolean).join(" / ")}>
        {active === "main" && <LinkBtn aria-expanded={expanded || hasDetails} onClick={() => {
          if (hasDetails) choose("main");
          setExpanded(!(expanded || hasDetails));
        }}>{d(expanded || hasDetails ? "shortFields" : "allFields")}</LinkBtn>}
        {fromForm && <LinkBtn icon={ArrowLeft} onClick={back}>{d("toForm")}</LinkBtn>}
      </Head>
      {width < 680 ? <Field hide label={d("profileSection")} options={Object.entries(groups)} value={active} onChange={choose} /> :
        <Switch name={d("profileSection")} opts={groups} value={active} choose={choose} />}
      <form id={form} autoComplete="off" onSubmit={event => {
        event.preventDefault();
        if (locked || (!dirty && patient)) return;
        if (props.iin && !/^[0-9]{12}$/.test(props.iin)) {
          choose("main");
          requestAnimationFrame(() => document.getElementById("patient-field-iin")?.focus());
          return;
        }
        props.submit();
      }}>
        <fieldset disabled={pending || conflict} className="form-grid">
          {active === "main" && <>
            <Field id="patient-field-full_name" label={t("medical.fullName")} value={name} readOnly required wide onChange={() => undefined} />
            <Field id="patient-field-date_of_birth" label={t("medical.birth")} type="date" value={data.date_of_birth ?? ""}
              readOnly={!canChange} onChange={change("date_of_birth")} />
            <Field id="patient-field-sex" label={t("medical.sex")} value={data.sex ?? ""} maxLength={32}
              options={manualSex ? undefined : [["", "—"], ["male", t("medical.booking.male")], ["female", t("medical.booking.female")], ["custom", d("otherValue")]]}
              disabled={!canChange} onChange={value => {
                if (!manualSex && value === "custom") {
                  setCustomSex(true);
                  requestAnimationFrame(() => document.getElementById("patient-field-sex")?.focus());
                } else change("sex")(value);
              }} />
            <Field id="patient-field-iin" label={t("medical.iin")} value={props.iin} maxLength={12} inputMode="numeric"
              pattern="[0-9]{12}" readOnly={!canChange} onChange={props.changeIin} />
            {(expanded || hasDetails) && <>
              <Field label={t("medical.patientAge")} value={data.date_of_birth && !isNaN(Date.parse(data.date_of_birth))
                ? birth(data.date_of_birth).split("(")[1]?.replace(")", "") || "" : ""} readOnly onChange={() => undefined} />
              {groupsFields(sections[0].fields)}
            </>}
          </>}
          {active === "address" && <Field wide rows={2} id="patient-field-address" value={data.address ?? ""} readOnly={!canChange}
            label={t("medical.address")} maxLength={2000} onChange={change("address")} />}
          {active !== "main" && grouped && groupsFields(grouped.fields)}
          {canChange && patient && dirty && <Field wide rows={2} value={props.reason} label={t("medical.reason")}
            onChange={props.changeReason} required maxLength={2000} />}
        </fieldset>
        {!!error && <div className="error" role="alert">{conflict ? t("medical.conflict") : getApiErrorMessage(error)}</div>}
        {dirty && <p className="hint pad-y" role="status">{d("profileChanges")}</p>}
        {!dirty && saved && <p role="status" className="hint pad-y">{t("common.saved")}</p>}
      </form>
      {active === "reps" && representatives}
      {profileActions && actions && createPortal(actions, profileActions)}
    </div>
    <div className="stack">
      <Block><Head title={d("identityCheck")} />
        <Banner icon={confirmed ? ShieldCheck : ShieldAlert} kind={confirmed ? "ok" : "warn"}
          title={d(confirmed ? "verified" : "verifyNeeded")} desc={d(confirmed ? "verifiedDetails" : verify ? "verifyDetails" : "identityWait")} />
        {(dirty || !patient) && <small>{d("profileFirst")}</small>}
        {!canChange && !correct && <p className="hint">{d("profileReadOnly")}</p>}
        {(correct || correctIin) && <div className="flex wrap pad-y">
          {correct && <Button onClick={correct}>{t("medical.correct")}</Button>}
          {correctIin && <Button onClick={correctIin}>{t("medical.correctIin")}</Button>}
        </div>}
        <DataPairs rows={[[d(cardNumber ? "medical" : "reservation"), cardNumber ?? reservation ?? (patient && !confirmed && verify ? d("reservationPending") : null)], [d("patientCRM"), "№ " + client.id]]} />
      </Block>
      {visit && <Block><Head title={d("profileReturn")} />
        <Row icon={CalendarCheck} label={"№ " + visit.id + ", " + date(visit.start_at) + ", " + interval(visit)}
          detail={[visit.branch_name, visit.resource_name].filter(Boolean).join(" / ")} onClick={() => openVisit(visit)} />
      </Block>}
    </div>
  </div>;
}
