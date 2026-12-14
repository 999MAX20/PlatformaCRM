import axios from "axios";
import { Download, Eye, FileText, ShieldCheck } from "lucide-react";
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";
import { useLocation } from "react-router";
import { patientEgovApi, patientSmsApi as api, type PatientEgovStatus, type PatientSigningStatus } from "../../api/medicalIssuance";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Dialog } from "../../components/ui/Overlay";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";

const PdfPreview = lazy(() => import("./files/MedicalPdfPreview"));
type Action = "status" | "request" | "preview" | "download" | "confirm" | "start";
type Failure = "unavailable" | "invalidIin" | "invalidCode" | "reviewFirst" | "throttled" | "retry" | "failedDelivery";

function clockText(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function useCodeClock(session: PatientSigningStatus | null, offset: number) {
  const [now, setNow] = useState(Date.now);
  const validity = session?.code_expires_at ? Date.parse(session.code_expires_at) : 0;
  const resend = session?.retry_at ? Date.parse(session.retry_at) : 0;
  const until = Math.max(validity, resend);
  useEffect(() => {
    if (!until) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(() => {
      tick();
      if (Date.now() + offset >= until) window.clearInterval(timer);
    }, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [offset, until]);
  const left = (deadline: number) => Math.max(0, Math.ceil((deadline - now - offset) / 1000));
  return { valid: left(validity), retry: left(resend) };
}

export default function PatientSmsSigningPage() {
  const fragment = useLocation().hash.slice(1);
  const egov = fragment.startsWith("egov.");
  return <PatientSmsSigning key={fragment} token={egov ? fragment.slice(5) : fragment} egov={egov} />;
}

function PatientSmsSigning({ token, egov }: { token: string; egov: boolean }) {
  const { t, language } = useI18n();
  const [iin, setIin] = useState("");
  const [session, setSession] = useState<PatientSigningStatus | PatientEgovStatus | null>(null);
  const [code, setCode] = useState("");
  const [offset, setOffset] = useState(0);
  const [preview, setPreview] = useState<Blob | null>(null);
  const [pending, setPending] = useState<Action | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const expiry = session?.expires_at;
  const mobile = session && "state" in session ? session : null;
  const sms = session && "sends_left" in session ? session : null;
  const { valid, retry } = useCodeClock(sms, offset);
  const awaiting = mobile?.state === "pending" || mobile?.state === "cancelling";
  const poll = useEffectEvent(() => { if (!document.hidden) void run("status", true); });
  useEffect(() => {
    if (!awaiting) return;
    const timer = window.setInterval(() => poll(), 4000);
    const onVisible = () => poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [awaiting]);
  useEffect(() => {
    if (!expiry) return;
    const timer = window.setTimeout(() => {
      active.current?.abort();
      setSession(null);
      setPreview(null);
      setIin("");
      setCode("");
      setFailure("unavailable");
    }, Math.max(0, Date.parse(expiry) - Date.now() - offset));
    return () => window.clearTimeout(timer);
  }, [expiry, offset]);

  function restore(value: PatientSigningStatus | PatientEgovStatus) {
    setSession(value);
    setOffset(value.server_time ? Date.parse(value.server_time) - Date.now() : 0);
    setCode("");
    setFailure(null);
  }

  async function run(action: Action, quiet = false) {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    if (!quiet) { setPending(action); setFailure(null); }
    try {
      if (action === "status" || action === "confirm" || action === "start") {
        const result = egov && (action === "status" || action === "start")
          ? await patientEgovApi.command(action, token, iin, request.signal)
          : action === "status" ? await api.status(token, iin, request.signal)
          : await api.confirm(token, iin, code, request.signal);
        if (!request.signal.aborted) restore(result);
      } else if (action === "request") {
        setCode("");
        await api.requestCode(token, iin, request.signal);
        const updated = await api.status(token, iin, request.signal);
        if (!request.signal.aborted) restore(updated);
      } else {
        const blob = egov ? await patientEgovApi.pdf(token, iin, request.signal)
          : await api.pdf(action, token, iin, request.signal);
        if (request.signal.aborted) return;
        if (action === "preview") {
          setPreview(blob);
          setSession(value => value && { ...value, reviewed: true });
        } else {
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = "document.pdf";
          link.click();
          window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        }
      }
    } catch (error) {
      if (request.signal.aborted) return;
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (status === 403 || status === 404) {
        setFailure("unavailable");
        setSession(null);
        setPreview(null);
        setIin("");
        setCode("");
      } else if (status === 400) {
        setFailure(action === "confirm" ? "invalidCode" : "invalidIin");
      } else if (status === 409 && (action === "confirm" || action === "start")) {
        setFailure("reviewFirst");
      } else if (action === "request") {
        // A failed delivery still consumes a send slot. Re-read deadlines instead of restarting the countdown here.
        try {
          const updated = await api.status(token, iin, request.signal);
          if (request.signal.aborted) return;
          restore(updated);
          if (updated.code_expires_at || updated.signed_at) return;
        } catch {
          if (request.signal.aborted) return;
          setSession(null);
          setPreview(null);
        }
        setFailure(status === 429 ? "throttled" : "failedDelivery");
      } else if (!quiet) {
        setFailure(status === 429 ? "throttled" : "retry");
      }
    } finally {
      active.current = null;
      setPending(null);
    }
  }

  const signed = session?.signed_at;
  const signedDate = signed && new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(signed));
  const inaccessible = !/^[A-Za-z0-9_-]{43}$/.test(token) || failure === "unavailable";
  const message = failure && failure !== "unavailable" ? <ErrorState message={t(`medical.sms.${failure}`)} /> : null;
  const card = "rounded-2xl border border-platforma-border bg-platforma-surface p-5 shadow-sm sm:p-6";
  const download = <Button type="button" variant="secondary" disabled={pending !== null} isLoading={pending === "download"}
    onClick={() => void run("download")}><Download size={17} aria-hidden="true" />{t("medical.issue.download")}</Button>;

  return <main className="min-h-dvh bg-platforma-bg px-4 py-8 text-platforma-text sm:py-12">
    <div className="mx-auto max-w-lg space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold tracking-tight text-platforma-primary">PlatformaCRM</p>
        <p className="text-xs text-platforma-subtle">{t(egov ? "medical.egov.patientPilot" : "medical.sms.pilot")}</p>
      </div>
      {inaccessible ? <ErrorState message={t("medical.sms.unavailable")} /> : !session ?
        <section className={card}>
          <div className="mb-4 flex size-12 items-center justify-center rounded-xl bg-brand-50 text-platforma-primary">
            <ShieldCheck size={26} aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("medical.sms.identityTitle")}</h1>
          <p className="mb-5 mt-2 text-sm text-platforma-subtle">{t("medical.sms.identityHelp")}</p>
          <form className="space-y-4" onSubmit={event => { event.preventDefault(); void run("status"); }}>
            <Input label={t("medical.iin")} aria-label={t("medical.iin")} type="password" passwordReveal={false} inputMode="numeric" autoComplete="off"
              maxLength={12} value={iin} disabled={pending !== null} error={failure === "invalidIin" ? t("medical.sms.invalidIin") : undefined}
              onChange={event => { setIin(event.target.value.replace(/[^0-9]/g, "")); setFailure(null); }} />
            {failure !== "invalidIin" ? message : null}
            <Button type="submit" size="lg" className="w-full" disabled={pending !== null || iin.length !== 12}
              isLoading={pending === "status"}>{t("medical.sms.unlock")}</Button>
          </form>
        </section> : <>
          <header className="space-y-1">
            <h1 className="text-xl font-semibold">{t("medical.sms.title")}</h1>
            <p className="text-sm text-platforma-subtle">{session.clinic}</p>
          </header>
          <section className={card}>
            <h2 role="status" className={signed ? "font-semibold text-platforma-primary" : "font-semibold"}>
              {t(mobile ? `medical.egov.state.${mobile.state}` : signed ? "medical.sms.signed" : "medical.sms.awaiting")}
            </h2>
            {signedDate ? <dl className="mt-3 space-y-2 text-sm">
              <div className="flex flex-wrap justify-between gap-2"><dt>{t("medical.sms.signedAt")}</dt><dd>{signedDate}</dd></div>
              <div className="flex flex-wrap justify-between gap-2"><dt>{t("medical.sms.method")}</dt><dd>{t(egov ? "medical.egov.title" : "medical.sms.methodSms")}</dd></div>
            </dl> : null}
          </section>
          <section className={card}>
            <div className="flex items-start gap-3">
              <FileText size={21} className="mt-0.5 shrink-0 text-platforma-primary" aria-hidden="true" />
              <div className="min-w-0"><h2 className="break-words font-semibold">{session.title}</h2>
                <p className="mt-1 text-sm text-platforma-subtle">{t("medical.sms.version", { version: session.revision })}</p>
              </div>
            </div>
            {(!mobile || !["expired", "cancelled", "cancelling", "rejected"].includes(mobile.state)) ? <div className={egov
              ? "mt-4" : "mt-4 grid grid-cols-1 gap-2 min-[375px]:grid-cols-2"}>
              <Button id="patient-sms-open-pdf" data-focus-return-id="patient-sms-open-pdf"
                type="button" disabled={pending !== null} isLoading={pending === "preview"}
                onClick={() => void run("preview")}><Eye size={17} aria-hidden="true" />{t("medical.issue.view")}</Button>
              {!egov && download}
            </div> : null}
          </section>
          {mobile && (mobile.state === "invited" || mobile.state === "starting") ? <section className={card}>
            <Button type="button" size="lg" disabled={pending !== null || !session.reviewed}
              isLoading={pending === "start"} onClick={() => void run("start")}>{t("medical.egov.patientStart")}</Button>
            {!session.reviewed ? <p className="mt-2 text-sm text-platforma-subtle">{t("medical.egov.readFirst")}</p> : null}
          </section> : null}
          {mobile?.state === "pending" ? <section className={card}>
            {mobile.launch_url ? <a href={mobile.launch_url} target="_blank" rel="noopener noreferrer"
              className="platforma-focus-ring inline-flex min-h-11 items-center rounded-control font-semibold text-platforma-primary underline underline-offset-2 hover:decoration-2 active:text-platforma-text">{t("medical.egov.open")}</a> : null}
            <p className="my-2 text-sm text-platforma-subtle">{t(mobile.launch_url ? "medical.egov.return" : "medical.egov.offline")}</p>
            <Button type="button" variant="secondary" disabled={pending !== null} isLoading={pending === "status"}
              onClick={() => void run("status")}>{t("medical.egov.checkResult")}</Button>
          </section> : null}
          {sms && !signed ? <section className={card}>
            <h2 className="font-semibold">{t("medical.sms.signByCode")}</h2>
            <p className="mb-4 mt-2 text-sm text-platforma-subtle">{t("medical.sms.instructions")}</p>
            {!sms.reviewed ? <p className="mb-2 text-sm text-platforma-subtle">{t("medical.sms.reviewFirst")}</p> : null}
            {sms.sends_left > 0 ? <Button type="button" variant="secondary"
              disabled={pending !== null || !sms.reviewed || retry > 0} isLoading={pending === "request"}
              onClick={() => void run("request")}>{t(sms.requested ? "medical.sms.resend" : "medical.sms.request")}</Button>
              : !valid ? <p role="status" className="text-sm">{t("medical.sms.noMore")}</p> : null}
            {!valid && sms.code_expires_at && sms.sends_left > 0 ? <p className="mt-2 text-sm" role="status">{t("medical.sms.codeExpired")}</p> : null}
            {retry > 0 ? <p className="mt-2 text-sm tabular-nums text-platforma-subtle">
              {t("medical.sms.resendIn", { time: clockText(retry) })}
            </p> : null}
            {valid > 0 ? <form className="mt-4 space-y-3" onSubmit={event => { event.preventDefault(); void run("confirm"); }}>
              <p className="text-sm text-platforma-subtle">{t("medical.sms.sentHint")}</p>
              <p className="text-sm tabular-nums">{t("medical.sms.validFor", { time: clockText(valid) })}</p>
              <Input label={t("medical.sms.code")} value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                disabled={pending !== null} onChange={event => { setCode(event.target.value.replace(/[^0-9]/g, "")); setFailure(null); }} />
              <Button type="submit" disabled={pending !== null || code.length !== 6 || !session.reviewed}
                isLoading={pending === "confirm"}>{t("medical.sms.confirm")}</Button>
            </form> : null}
          </section> : null}
          {!preview ? message : null}
          {failure === "retry" && !preview && session ? <Button type="button" variant="secondary"
            disabled={pending !== null} onClick={() => void run("status")}>{t("medical.sms.reviewAgain")}</Button> : null}
          {preview ? <Dialog open title={session.title} size="lg" mobileFullScreen focusReturnId="patient-sms-open-pdf"
            testId="patient-sms-preview" backdropClassName="p-0 sm:p-5"
            className="h-dvh! rounded-none! sm:h-[calc(100dvh-2.5rem)]! sm:max-h-[52rem]! sm:max-w-[56rem] sm:rounded-2xl!"
            bodyClassName="flex flex-col overflow-hidden! p-0!"
            onClose={() => setPreview(null)} footer={<div className="flex flex-wrap justify-end gap-2">
              {!egov && download}<Button type="button" variant="secondary" onClick={() => setPreview(null)}>{t("common.close")}</Button>
            </div>}>
            {message}
            <Suspense fallback={<LoadingState />}><PdfPreview reader blob={preview} name={session.title}
              onRetry={() => void run("preview")} /></Suspense>
          </Dialog> : null}
        </>}
    </div>
  </main>;
}
