import axios from "axios";
import { Download, Eye, FileText, ShieldCheck } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { patientSmsApi as api, type PatientSigningStatus } from "../../api/medicalIssuance";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Dialog } from "../../components/ui/Overlay";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";

const PdfPreview = lazy(() => import("./files/MedicalPdfPreview"));
type Action = "status" | "request" | "preview" | "download" | "confirm";
type Failure = "unavailable" | "invalidIin" | "invalidCode" | "reviewFirst" | "throttled" | "retry";

export default function PatientSmsSigningPage() {
  const token = useLocation().hash.slice(1);
  return <PatientSmsSigning key={token} token={token} />;
}

function PatientSmsSigning({ token }: { token: string }) {
  const { t, language } = useI18n();
  const [iin, setIin] = useState("");
  const [session, setSession] = useState<PatientSigningStatus | null>(null);
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [preview, setPreview] = useState<Blob | null>(null);
  const [pending, setPending] = useState<Action | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const expiry = session?.expires_at;
  useEffect(() => {
    if (!expiry) return;
    const timer = window.setTimeout(() => {
      active.current?.abort();
      setSession(null);
      setPreview(null);
      setIin("");
      setCode("");
      setFailure("unavailable");
    }, Math.max(0, Date.parse(expiry) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiry]);

  async function run(action: Action) {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setPending(action);
    setFailure(null);
    try {
      if (action === "status" || action === "confirm") {
        const result = action === "status" ? await api.status(token, iin, request.signal)
          : await api.confirm(token, iin, code, request.signal);
        if (!request.signal.aborted) {
          setSession(result);
          setCode("");
        }
      } else if (action === "request") {
        await api.requestCode(token, iin, request.signal);
        if (!request.signal.aborted) {
          setSent(true);
          setCode("");
        }
      } else {
        const blob = await api.pdf(action, token, iin, request.signal);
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
      } else if (status === 409 && action === "confirm") {
        setFailure("reviewFirst");
      } else {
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
        <p className="text-xs text-platforma-subtle">{t("medical.sms.pilot")}</p>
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
            <p className="text-sm text-platforma-subtle">{t("medical.iin")} {session.iin_masked}</p>
          </header>
          <section className={card}>
            <h2 role="status" className={signed ? "font-semibold text-platforma-primary" : "font-semibold"}>
              {t(signed ? "medical.sms.signed" : "medical.sms.awaiting")}
            </h2>
            {signedDate ? <dl className="mt-3 space-y-2 text-sm">
              <div className="flex flex-wrap justify-between gap-2"><dt>{t("medical.sms.signedAt")}</dt><dd>{signedDate}</dd></div>
              <div className="flex flex-wrap justify-between gap-2"><dt>{t("medical.sms.method")}</dt><dd>{t("medical.sms.methodSms")}</dd></div>
            </dl> : null}
          </section>
          <section className={card}>
            <div className="flex items-start gap-3">
              <FileText size={21} className="mt-0.5 shrink-0 text-platforma-primary" aria-hidden="true" />
              <div className="min-w-0"><h2 className="break-words font-semibold">{session.title}</h2>
                <p className="mt-1 text-sm text-platforma-subtle">{t("medical.sms.version", { version: session.revision })}</p>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-2 min-[375px]:grid-cols-2">
              <Button id="patient-sms-open-pdf" data-focus-return-id="patient-sms-open-pdf"
                type="button" disabled={pending !== null} isLoading={pending === "preview"}
                onClick={() => void run("preview")}><Eye size={17} aria-hidden="true" />{t("medical.issue.view")}</Button>
              {download}
            </div>
          </section>
          {!signed ? <section className={card}>
            <h2 className="font-semibold">{t("medical.sms.signByCode")}</h2>
            <p className="mb-4 mt-2 text-sm text-platforma-subtle">{t("medical.sms.instructions")}</p>
            <Button type="button" variant="secondary" disabled={pending !== null} isLoading={pending === "request"}
              onClick={() => void run("request")}>{t(sent ? "medical.sms.resend" : "medical.sms.request")}</Button>
            {sent ? <form className="mt-4 space-y-3" onSubmit={event => { event.preventDefault(); void run("confirm"); }}>
              <p className="text-sm text-platforma-subtle">{t("medical.sms.sent")}</p>
              <Input label={t("medical.sms.code")} value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                disabled={pending !== null} onChange={event => { setCode(event.target.value.replace(/[^0-9]/g, "")); setFailure(null); }} />
              <Button type="submit" disabled={pending !== null || code.length !== 6 || !session.reviewed}
                isLoading={pending === "confirm"}>{t("medical.sms.confirm")}</Button>
              {!session.reviewed ? <p className="text-sm text-platforma-subtle">{t("medical.sms.reviewFirst")}</p> : null}
            </form> : null}
          </section> : null}
          {!preview ? message : null}
          {preview ? <Dialog open title={session.title} size="lg" mobileFullScreen focusReturnId="patient-sms-open-pdf"
            testId="patient-sms-preview" backdropClassName="p-0 sm:p-5"
            className="h-dvh! rounded-none! sm:h-[calc(100dvh-2.5rem)]! sm:max-h-[52rem]! sm:max-w-[56rem] sm:rounded-2xl!"
            bodyClassName="flex flex-col overflow-hidden! p-0!"
            onClose={() => setPreview(null)} footer={<div className="flex flex-wrap justify-end gap-2">
              {download}<Button type="button" variant="secondary" onClick={() => setPreview(null)}>{t("common.close")}</Button>
            </div>}>
            {message}
            <Suspense fallback={<LoadingState />}><PdfPreview reader blob={preview} name={session.title}
              onRetry={() => void run("preview")} /></Suspense>
          </Dialog> : null}
        </>}
    </div>
  </main>;
}
