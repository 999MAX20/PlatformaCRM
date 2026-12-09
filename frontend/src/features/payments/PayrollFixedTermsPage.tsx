import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { normalizeAppError } from "../../api/appError";
import { payrollTermsApi, type FixedTermsDraft, type FixedTermsInput } from "../../api/payrollTerms";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Textarea } from "../../components/ui/Textarea";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate, formatDateTime } from "../../lib/format";
import { businessRoleLabelKeys } from "../../lib/permissions";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { useAuth } from "../auth/AuthProvider";
import { FormShell } from "../management/FormShell";
import { PayrollExampleDialog } from "./PayrollExampleDialog";
import { PayrollContractsDialog } from "./PayrollContractsDialog";

const settingsPath = "/app/settings#team-access";
const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

export default function PayrollFixedTermsPage() {
  const { user } = useAuth();
  const { business, isLoading, error } = useActiveBusiness();
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params] = useSearchParams();
  const input = params.get("member") ?? "";
  const member = Number(input);
  useEffect(() => {
    setPageHeader({ title: t("payrollFixedTerms.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("payrollFixedTerms.title")}</h1>
    <Link to={settingsPath} className={linkStyle}>{t("settings.redesign.employees")}</Link>
    {/^[1-9]\d*$/.test(input) && Number.isSafeInteger(member)
      ? <EmployeeTerms business={business} user={user.id} member={member} key={`${business.id}:${user.id}:${member}`} />
      : <EmptyState title={t("payrollFixedTerms.chooseEmployee")} />}
  </section>;
}

function EmployeeTerms({ business, user, member }: { business: Business; user: Id; member: Id }) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const [editing, setEditing] = useState(false);
  const [showExample, setShowExample] = useState(false);
  const [showContracts, setShowContracts] = useState(false);
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const queryKey = ["payroll-fixed-terms", business.id, user, member];
  const report = useQuery({
    queryKey: [...queryKey, cursors.at(-1)],
    queryFn: ({ signal }) => payrollTermsApi.list(business.id, member, cursors.at(-1), signal),
    retry: false, gcTime: 0,
  });
  if (report.isPending) return <LoadingState />;
  if (report.error) return <ErrorState error={report.error} onReadRetry={() => report.refetch()} />;
  const data = report.data;
  const roleLabel = businessRoleLabelKeys[data.role];
  return <>
    <Surface padding="md" className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="break-words font-semibold">{data.name} · № {data.member}</h2>
        {roleLabel && <p className="text-sm text-platforma-subtle">{t(roleLabel)}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={report.isFetching} onClick={() => setShowContracts(true)}>
          {t("payrollContracts.title")}
        </Button>
        <Button variant="secondary" disabled={report.isFetching} onClick={() => setShowExample(true)}>
          {t("payrollExample.title")}
        </Button>
        {data.state === "ready" && data.can_edit && <Button disabled={report.isFetching} onClick={() => setEditing(true)}>
          {t(data.latest ? "payrollFixedTerms.newVersion" : "payrollFixedTerms.prepare")}
        </Button>}
      </div>
    </Surface>
    {showExample && <PayrollExampleDialog business={business.id} member={member} close={() => setShowExample(false)} />}
    {showContracts && <PayrollContractsDialog business={business} user={user} member={member} close={() => setShowContracts(false)} />}
    {data.state === "setup_required"
      ? <StatusNotice tone="warning" title={t("payrollFixedTerms.setup")} />
      : <>
        {data.items.length === 0 ? <EmptyState title={t("payrollFixedTerms.empty")} /> :
          <ul className="space-y-2">{data.items.map(draft => <li key={draft.revision}>
            <Surface padding="md" className="space-y-1">
              <h3 className="font-semibold">{t("loyaltyPrograms.version", { revision: draft.revision })}</h3>
              <p>{money(draft.fixed_amount)} · {t(`payrollFixedTerms.${draft.basis}`)}</p>
              <p className="text-sm text-platforma-subtle">
                {t("kpiRules.starts")} {formatDate(draft.effective_on, "UTC", language)}
              </p>
              <p className="break-words text-sm text-platforma-subtle">{draft.reason}</p>
              <p className="text-sm text-platforma-subtle">
                {formatDateTime(draft.created_at, business.timezone, true, language)}
                {draft.created_by !== null && ` · ${t("payrollFixedTerms.author", { id: draft.created_by })}`}
              </p>
            </Surface>
          </li>)}</ul>}
        {(cursors.length > 1 || data.next !== null) && <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={cursors.length < 2}
            onClick={() => setCursors(cursors.slice(0, -1))}>{t("pagination.previous")}</Button>
          <Button variant="secondary" disabled={data.next === null} onClick={() => {
            if (data.next !== null) setCursors([...cursors, data.next]);
          }}>{t("pagination.next")}</Button>
        </div>}
        {editing && data.can_edit && <FixedTermsEditor business={business} member={member} latest={data.latest}
          refresh={() => report.refetch()}
          close={() => setEditing(false)} saved={() => { setEditing(false); setCursors([undefined]); }} />}
      </>}
  </>;
}

function FixedTermsEditor({ business, member, latest, refresh, close, saved }: {
  business: Business; member: Id; latest: FixedTermsDraft | null; refresh: () => Promise<unknown>; close: () => void; saved: () => void;
}) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const [fields, setFields] = useState<Omit<FixedTermsInput, "basis"> & { basis: FixedTermsInput["basis"] | "" }>({
    expected_revision: latest?.revision ?? 0, fixed_amount: latest?.fixed_amount ?? "", basis: latest?.basis ?? "",
    effective_on: latest?.effective_on ?? dateInTimeZone(new Date(), business.timezone), reason: "",
  });
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const stale = fields.expected_revision !== (latest?.revision ?? 0);
  const valid = !stale && /^\d{1,12}([.,]\d{1,2})?$/.test(fields.fixed_amount) &&
    isCalendarDate(fields.effective_on) && Boolean(fields.basis && fields.reason.trim());
  return <FormShell title={t("payrollFixedTerms.title")} submitLabel={t("kpiRules.save")} onClose={close}
    queryKeys={["payroll-fixed-terms"]} canSubmit={valid}
    errorMessage={error => normalizeAppError(error).status === 409 ? t("payrollFixedTerms.stale") : undefined}
    save={async () => {
      if (!fields.basis) return;
      const terms = { ...fields, basis: fields.basis, fixed_amount: fields.fixed_amount.replace(",", "."), reason: fields.reason.trim() };
      const body = JSON.stringify(terms);
      if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
      try {
        await payrollTermsApi.save(business.id, member, terms, attempt.current.key);
      } catch (error) {
        if (normalizeAppError(error).status === 409) await refresh();
        throw error;
      }
      saved();
    }}>
    {stale && latest && <Surface padding="md" className="space-y-2">
      <p>{t("loyaltyPrograms.version", { revision: latest.revision })} · {money(latest.fixed_amount)} · {t(`payrollFixedTerms.${latest.basis}`)}</p>
      <Button type="button" variant="secondary" onClick={() => setFields({ ...fields, expected_revision: latest.revision })}>
        {t("payrollFixedTerms.reviewedVersion")}
      </Button>
    </Surface>}
    <div className="grid gap-3 sm:grid-cols-2">
      <Input label={t("payrollFixedTerms.amount")} value={fields.fixed_amount} inputMode="decimal" maxLength={15} required
        onChange={event => setFields({ ...fields, fixed_amount: event.target.value })} />
      <Select label={t("payrollFixedTerms.basis")} value={fields.basis} options={[
        { value: "", label: t("payrollFixedTerms.chooseBasis") },
        { value: "gross", label: t("payrollFixedTerms.gross") }, { value: "net", label: t("payrollFixedTerms.net") },
      ]} onChange={event => {
        const basis = event.target.value;
        if (basis === "" || basis === "gross" || basis === "net") setFields({ ...fields, basis });
      }} />
      <Input label={t("kpiRules.starts")} type="date" value={fields.effective_on} required
        onChange={event => setFields({ ...fields, effective_on: event.target.value })} />
    </div>
    <Textarea label={t("kpiRules.reason")} value={fields.reason} required maxLength={300}
      onChange={event => setFields({ ...fields, reason: event.target.value })} />
  </FormShell>;
}
