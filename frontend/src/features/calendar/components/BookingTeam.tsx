import { CalendarClock, Stethoscope, UserRound, UsersRound } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { BookingPreview } from "../../../components/forms/AppointmentForm";
import { BookingSecondAssignment, type SecondDraft } from "../../../components/forms/BookingVisitExtras";
import { VisitLockedSelect } from "../../../components/forms/BookingVisit";
import { Select } from "../../../components/ui/Select";
import { useI18n } from "../../../lib/i18n";
import type { Appointment } from "../../../types";
import "./bookingPlanTeam.css";

type TeamDraft = {
  preview?: BookingPreview;
  assistant: string;
  setAssistant: (id: string) => void;
  second: SecondDraft;
  setSecond: (value: SecondDraft) => void;
  changeSlot: (doctor?: number) => void;
};
type SavedTeam = {
  appointment: Appointment;
  scheduleTarget: (target: HTMLDivElement | null) => void;
  actions: ReactNode;
  participation: ReactNode;
};

function Assignment({ title, detail, assistant }: { title: string; detail: string; assistant?: boolean }) {
  const Icon = assistant ? UserRound : Stethoscope;
  return <div className="bt-row">
    <Icon aria-hidden size={18} />
    <div><strong>{title}</strong>{detail && <small>{detail}</small>}</div>
  </div>;
}

export function BookingTeam({ draft, saved, summary, busy }: {
  draft?: TeamDraft; saved?: SavedTeam; summary: string; busy: boolean;
}) {
  const { t } = useI18n();
  const [more, setMore] = useState(false);
  const visit = saved?.appointment;
  const preview = draft?.preview;
  const doctor = visit?.resource_name || preview?.doctor || "";
  const room = visit?.reserved_resources?.filter(item => item.resource !== visit.second_room)
    .map(item => item.resource_name).join(", ") || preview?.room;
  const assistants = preview?.assistants || [];
  const assistant = visit?.booking_assistant_name || assistants.find(item => String(item.id) === draft?.assistant)?.name;
  const doctor2 = visit?.second_resource_name || preview?.secondDoctors?.find(item => String(item.id) === draft?.second.doctor)?.name;
  const room2 = visit?.second_room_name || preview?.secondRooms?.find(item => String(item.id) === draft?.second.room)?.name;
  const showSecond = !!visit?.second_resource || !!draft?.second.enabled;
  const canChoose = draft && preview?.canChooseSlot;
  return <div className="book-pt">
    <div className="bk-dual bt-team">
      <section>
        <h3>{t("medical.booking.draft.visitTeam")}</h3>
        <small>{summary}</small>
        <div className="bt-pair">
          {canChoose ? <Select portal label={t("medical.booking.draft.doctor")} value={preview.doctorId || ""} disabled={busy}
            options={[...(!preview.doctorId ? [{ value: "", label: t("appointment.selectResource") }] : []),
              ...(preview.doctors || []).map(row => ({ value: row.id, label: row.name }))]}
            onChange={event => {
              const id = Number(event.target.value);
              if (id && id !== preview.doctorId) draft.changeSlot(id);
            }} /> : <VisitLockedSelect label={t("medical.booking.draft.doctor")} value={doctor} />}
          {draft ? <Select portal label={t("medical.booking.assistant")} value={draft.assistant} disabled={busy}
            options={[{ value: "", label: t(assistants.length ? "medical.booking.unspecified" : "medical.booking.draft.noAssistants") },
              ...assistants.map(row => ({ value: row.id, label: row.name }))]}
            onChange={event => draft.setAssistant(event.target.value)} />
            : <VisitLockedSelect label={t("medical.booking.assistant")} value={assistant} />}
        </div>
        {draft ? <BookingSecondAssignment second={draft.second} setSecond={draft.setSecond} doctors={preview?.secondDoctors || []}
          rooms={preview?.secondRooms || []} disabled={busy} showOvertime={false} bookingTeam />
          : <>
            <label className="bt-check"><input type="checkbox" disabled checked={showSecond} />{t("medical.booking.team.second")}</label>
            {showSecond && <div className="bt-pair">
              <VisitLockedSelect label={t("medical.booking.team.second")} value={doctor2} />
              <VisitLockedSelect label={t("medical.booking.secondRoom")} value={room2} />
            </div>}
          </>}
        {canChoose && <button type="button" className="bt-btn" disabled={busy} onClick={() => draft.changeSlot()}>
          <CalendarClock size={16} aria-hidden />{t("booking.slot")}
        </button>}
        {saved && <div className="bt-reschedule" ref={saved.scheduleTarget} />}
      </section>
      <section>
        <div className="bt-head">
          <h3>{t("medical.booking.team.assignments")}</h3>
          {saved && <button type="button" className="bt-more" aria-expanded={more} disabled={busy}
            title={t("medical.booking.team.more")} aria-label={t("medical.booking.team.more")} onClick={() => setMore(!more)}>
            <UsersRound size={17} aria-hidden />
          </button>}
        </div>
        <Assignment title={doctor || t("appointment.selectResource")} detail={[t("medical.booking.team.main"), room].filter(Boolean).join(" / ")} />
        {assistant && <Assignment title={assistant} detail={t("medical.booking.assistant")} assistant />}
        {showSecond && <Assignment title={doctor2 || t("medical.booking.team.choose")} detail={room2 || t("medical.booking.secondRoom")} />}
      </section>
    </div>
    {saved && <div hidden={!more} className="bt-extra">
      {saved.actions}
      {more && <section><h3>{t("booking.actualTeam")}</h3>{saved.participation}</section>}
    </div>}
  </div>;
}
