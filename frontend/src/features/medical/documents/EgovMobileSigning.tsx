import { useState } from "react";
import type { DocumentReadScope } from "../../../api/medicalDocuments";
import { medicalSigningApi, type EgovSigningState } from "../../../api/medicalSigning";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { Button } from "../../../components/ui/Button";
import { localeByLanguage } from "../../calendar/calendarConstants";
import { MedicalRoleCommand, type RoleFormControl } from "../roles/MedicalRoleCommand";

type Invitation = { id: string; link: string };

export function EgovMobileSigning({ state, scope, versionId, cleanArtifactId, control, invite, onInvite }: {
  state: EgovSigningState;
  scope: DocumentReadScope;
  versionId: number;
  cleanArtifactId?: number;
  control: RoleFormControl;
  invite: Invitation | null;
  onInvite: (value: Invitation | null) => void;
}) {
  const { t, language } = useI18n();
  const [copyResult, setCopyResult] = useState<"copied" | "copyError" | null>(null);
  const [phoneChecked, setPhoneChecked] = useState(false);
  const current = state.current;
  const active = current && ["invited", "pending", "starting", "cancelling"].includes(current.state);
  const invited = current?.state === "invited" && !current.locked;
  const link = invited && invite?.id === current.id ? invite.link : null;
  const artifactId = current?.state === "invited" ? current.artifact_id : cleanArtifactId;

  return <section className="min-w-0 space-y-3 rounded-xl border border-platforma-border p-3 sm:p-4" data-testid="egov-mobile-signing">
    <h5 className="text-sm font-semibold">{t("medical.egov.title")}</h5>
    {!active && state.can_start ? <p className="text-sm text-platforma-subtle md:min-h-10">{t("medical.egov.approvalHint")}</p> : null}
    {current ? <p role="status" className="text-sm font-medium">{t(current.locked ? "medical.egov.locked" : `medical.egov.state.${current.state}`)}</p> : null}
    {state.too_large ? <p className="text-sm">{t("medical.egov.size")}</p> : null}
    {active ? <p className="text-sm text-platforma-subtle">{t("medical.egov.deadline")} {formatDateTime(current.expires_at, undefined, true, localeByLanguage[language])}</p> : null}
    {current?.signed_at ? <p className="text-sm text-platforma-subtle">{formatDateTime(current.signed_at, undefined, true, localeByLanguage[language])}</p> : null}
    {state.can_start && artifactId && !link ? <MedicalRoleCommand payload={{ ...scope, artifact_id: artifactId }}
      dirty={false} control={control} label={t(current?.state === "invited" ? "medical.egov.showLink" : "medical.egov.invite")}
      submit={async (data, key) => onInvite(await medicalSigningApi.inviteEgov(versionId, data, key))}>{null}</MedicalRoleCommand> : null}
    {link ? <div className="space-y-2">
      <input aria-label={t("medical.egov.patientLink")} className="platforma-focus-ring w-full rounded-control border border-platforma-border bg-platforma-bg p-2 text-sm"
        readOnly value={link} onFocus={event => event.currentTarget.select()} />
      <Button type="button" variant="secondary" onClick={async () => {
        try { await navigator.clipboard.writeText(link); setCopyResult("copied"); }
        catch { setCopyResult("copyError"); }
      }}>{t("medical.egov.copy")}</Button>
      {copyResult ? <p role="status" className="text-sm">{t(`medical.egov.${copyResult}`)}</p> : null}
    </div> : null}
    {invited && state.can_send_sms && !current.sms_sent ? <MedicalRoleCommand
      payload={phoneChecked ? { ...scope, session_id: current.id, personally_verified: true } : null}
      dirty={phoneChecked} control={control} label={t("medical.sms.sendLink")}
      submit={data => medicalSigningApi.egovInviteAction(versionId, "send", data)}>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={phoneChecked} onChange={event => setPhoneChecked(event.target.checked)} />
        {t("medical.sms.phoneChecked")}
      </label>
    </MedicalRoleCommand> : null}
    {current?.sms_sent && !current.locked && active ? <p className="text-sm">{t("medical.sms.linkAccepted")}</p> : null}
    {current?.state === "pending" ? <MedicalRoleCommand payload={{ ...scope, session_id: current.id }}
      dirty={false} control={control} label={t("medical.egov.checkResult")}
      submit={data => medicalSigningApi.egovInviteAction(versionId, "refresh", data)}>{null}</MedicalRoleCommand> : null}
    {active ? <MedicalRoleCommand payload={{ ...scope, session_id: current.id }} dirty={false} control={control}
      label={t(current.state === "cancelling" ? "medical.egov.retryCancel" : "medical.egov.revoke")}
      submit={async data => {
        await medicalSigningApi.egovInviteAction(versionId, "revoke", data);
        onInvite(null);
      }}>{null}</MedicalRoleCommand> : null}
  </section>;
}
