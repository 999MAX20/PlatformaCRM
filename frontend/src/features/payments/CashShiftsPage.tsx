import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";

import { cashShiftsApi, type CashShift, type CashShiftCommand } from "../../api/cashShifts";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatDateTime, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";

export default function CashShiftsPage() {
  const { business, error, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <CashShiftsWorkspace key={`${business.id}:${user.id}`} business={business} userId={user.id} />;
}

function CashShiftsWorkspace({ business, userId }: { business: Business; userId: Id }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const cache = useQueryClient();
  const [selection, setSelection] = useState<Id | null>(null);
  const [setup, setSetup] = useState<"register" | "open" | null>(null);
  const [registerName, setRegisterName] = useState("");
  const [branch, setBranch] = useState("");
  const [register, setRegister] = useState("");
  const [opening, setOpening] = useState("");
  const lastSubmission = useRef<{ payload: string; key: string } | null>(null);
  const queryKey = ["cash-shifts", userId, business.id];
  const list = useQuery({
    queryKey, queryFn: ({ signal }) => cashShiftsApi.list(business.id, signal), retry: false,
  });
  const selected = selection ?? list.data?.shifts[0]?.id;
  const detail = useQuery({
    queryKey: [...queryKey, selected],
    queryFn: ({ signal }) => cashShiftsApi.detail(business.id, selected!, signal),
    enabled: selected !== undefined && !list.error, retry: false, gcTime: 0,
  });
  const submit = useMutation({
    mutationFn: (command: CashShiftCommand) => {
      const payload = JSON.stringify(command);
      if (lastSubmission.current?.payload !== payload) lastSubmission.current = { payload, key: crypto.randomUUID() };
      return cashShiftsApi.command(business.id, command, lastSubmission.current.key);
    },
    onSuccess: result => {
      if ("state" in result) setSelection(result.id);
      setSetup(null);
      return cache.invalidateQueries({ queryKey });
    },
  });
  useEffect(() => {
    setPageHeader({ title: t("cashShifts.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  function openSetup(mode: "register" | "open") {
    submit.reset();
    setRegisterName("");
    setOpening("");
    setSetup(mode);
  }

  if (list.isPending) return <LoadingState scope="page" />;
  if (list.error) return <ErrorState error={list.error} onReadRetry={() => list.refetch()} />;
  const data = list.data;
  const activeRegisters = new Set(data.shifts.filter(shift => shift.state !== "closed").map(shift => shift.register.id));
  const availableRegisters = data.registers.filter(item => !activeRegisters.has(item.id));
  const branchValue = branch || String(data.branches[0]?.id ?? "");
  const registerValue = register && availableRegisters.some(item => String(item.id) === register)
    ? register : String(availableRegisters[0]?.id ?? "");
  const money = (amount: string | null) => amount === null ? "—" : formatMoney(amount, "KZT", language);
  return <section className="min-w-0 space-y-4">
    <h1 className="sr-only">{t("cashShifts.title")}</h1>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-platforma-border pb-3">
      <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4" to="/app/payments">{t("payments.title")}</Link>
      <div className="flex flex-wrap gap-2">
        {data.can_manage && data.branches.length > 0 && <Button variant="secondary" onClick={() => openSetup("register")}>{t("cashShifts.addRegister")}</Button>}
        {data.can_operate && <Button disabled={!availableRegisters.length} onClick={() => openSetup("open")}>{t("cashShifts.open")}</Button>}
      </div>
    </div>
    {data.shifts.length === 0 ? <EmptyState title={t("cashShifts.empty")} description={t("cashShifts.scope")} /> :
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(220px,1fr)_minmax(0,2fr)]">
        <Surface padding="md" as="section">
          <Select label={t("cashShifts.selectShift")} value={String(selected)} onChange={event => {
            submit.reset();
            setSelection(Number(event.target.value));
          }} options={data.shifts.map(shift => ({ value: String(shift.id),
            label: `${shift.register.name} · #${shift.id} · ${t(`cashShifts.state.${shift.state}`)}` }))} />
          <p className="mt-3 text-sm text-platforma-subtle">{t("cashShifts.scope")}</p>
        </Surface>
        {detail.isPending ? <LoadingState /> : detail.error ? <ErrorState error={detail.error} onReadRetry={() => detail.refetch()} /> :
          detail.data && <CashShiftDetail key={detail.data.id} shift={detail.data} business={business} canOperate={data.can_operate}
            canManage={data.can_manage} busy={submit.isPending}
            error={setup ? null : submit.error} money={money}
            onRefresh={() => { submit.reset(); void detail.refetch(); }}
            submit={command => submit.mutate(command)} />}
      </div>}
    <Dialog title={t(setup === "register" ? "cashShifts.addRegister" : "cashShifts.open")}
      open={setup !== null} onClose={() => { if (!submit.isPending) { submit.reset(); setSetup(null); } }} size="sm">
      {setup && <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        if (setup === "register") submit.mutate({ action: setup, branch_id: Number(branchValue), name: registerName.trim() });
        else submit.mutate({ action: setup, register_id: Number(registerValue), opening_amount: opening });
      }}>
        {setup === "register" ? <>
          <Select required label={t("branches.branch")} value={branchValue} onChange={event => setBranch(event.target.value)}
            options={data.branches.map(item => ({ value: String(item.id), label: item.name }))} />
          <Input required label={t("cashShifts.registerName")} maxLength={100} value={registerName} onChange={event => setRegisterName(event.target.value)} />
        </> : <>
          <Select required label={t("cashShifts.register")} value={registerValue} onChange={event => setRegister(event.target.value)}
            options={availableRegisters.map(item => ({ value: String(item.id), label: `${item.name} · ${item.branch_name}` }))} />
          <Input label={t("cashShifts.opening_amount")} type="number" min="0" step="0.01" required value={opening}
            onChange={event => setOpening(event.target.value)} />
        </>}
        {submit.error && <ErrorState error={submit.error} />}
        <Button type="submit" isLoading={submit.isPending} disabled={setup === "register" ? !registerName.trim() || !branchValue : !registerValue || !opening}>
          {t(setup === "register" ? "common.save" : "cashShifts.open")}
        </Button>
      </form>}
    </Dialog>
  </section>;
}

function CashShiftDetail({ shift, business, canOperate, canManage, busy, error, money, onRefresh, submit }: {
  shift: CashShift & { candidate_payments: { id: Id; kind: "receipt" | "refund"; amount: string; occurred_at: string }[] };
  business: Business; canOperate: boolean; canManage: boolean; busy: boolean; error: unknown;
  money: (amount: string | null) => string; onRefresh: () => void; submit: (command: CashShiftCommand) => void;
}) {
  const { t, language } = useI18n();
  const [counted, setCounted] = useState("");
  const [reason, setReason] = useState("");
  const [payment, setPayment] = useState("");
  const scope = { shiftId: shift.id, revision: shift.revision };
  const hasCandidates = shift.candidate_payments.length > 0;
  const differs = counted !== "" && Number(counted) !== Number(shift.expected_amount);
  return <Surface padding="md" as="section" className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 className="break-words text-lg font-semibold">{shift.register.name}</h2>
        <p className="text-sm text-platforma-subtle">{shift.register.branch_name} · #{shift.id}</p>
      </div>
      <p role="status" className="text-sm font-semibold">{t(`cashShifts.state.${shift.state}`)}</p>
    </div>
    <p className="text-sm text-platforma-subtle">{formatDateTime(shift.opened_at, business.timezone, true, language)}
      {shift.closed_at && ` – ${formatDateTime(shift.closed_at, business.timezone, true, language)}`}</p>
    <dl className="grid gap-3 sm:grid-cols-3">
      {(["opening_amount", "receipts", "refunds", "expected_amount", "counted_amount", "difference"] as const).map(metric => (
        <div key={metric}><dt className="text-sm text-platforma-subtle">{t(`cashShifts.${metric}`)}</dt>
          <dd className="break-words font-semibold tabular-nums">{money(shift[metric])}</dd></div>
      ))}
    </dl>
    {shift.reason && <p className="break-words text-sm text-platforma-subtle">{shift.reason}</p>}
    {error != null && <ErrorState error={error} action={<Button variant="secondary" onClick={onRefresh}>{t("analyticsWorkspace.refresh")}</Button>} />}
    {shift.state === "open" && canOperate && (
      hasCandidates ? <form className="space-y-3 border-t border-platforma-border pt-3" onSubmit={event => {
        event.preventDefault();
        submit({ action: "link", ...scope, payment_id: Number(payment) });
        setPayment("");
      }}>
        <p className="text-sm text-platforma-subtle">{t("cashShifts.linkHelp")}</p>
        <Select label={t("cashShifts.payment")} required value={payment} onChange={event => setPayment(event.target.value)}
          options={[{ value: "", label: t("cashShifts.selectPayment") }, ...shift.candidate_payments.map(item => ({
            value: String(item.id), label: `#${item.id} · ${t(item.kind === "receipt" ? "payments.receipt" : "payments.refundKind")} · ${money(item.amount)} · ${formatDateTime(item.occurred_at, business.timezone, true, language)}`,
          }))]} />
        <Button type="submit" variant="secondary" disabled={!payment} isLoading={busy}>{t("cashShifts.link")}</Button>
      </form> : <form className="space-y-3 border-t border-platforma-border pt-3" onSubmit={event => {
        event.preventDefault();
        submit({ action: "count", ...scope, counted_amount: counted, reason });
      }}>
        <Input label={t("cashShifts.counted_amount")} type="number" min="0" step="0.01" required
          value={counted} onChange={event => setCounted(event.target.value)} />
        {differs && <Input label={t("cashShifts.reason")} maxLength={300} required value={reason} onChange={event => setReason(event.target.value)} />}
        <Button type="submit" disabled={!counted || (differs && !reason.trim())} isLoading={busy}>{t("cashShifts.count")}</Button>
      </form>
    )}
    {shift.state === "review" && canManage && <Button isLoading={busy}
      onClick={() => submit({ action: "confirm", ...scope })}>{t("cashShifts.confirm")}</Button>}
  </Surface>;
}
