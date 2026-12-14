import type { FinancialReport, Id } from "./index";

export type AnalyticsPeriod = { start: string; end: string };

export type FinanceOverviewFilters = AnalyticsPeriod & { branch?: string };
export type FinanceOverviewMetricKey = "receipts" | "refunds" | "net" | "accruals" | "receivables" | "advances" | "material_costs" | "margin";
export type FinanceOverviewReport = AnalyticsPeriod & {
  currency: string; revision: string; branch: number | null; branches: { id: number; name: string }[];
  metrics: Record<FinanceOverviewMetricKey, {
    state: "partial" | "empty" | "unavailable" | "access_limited" | "too_many";
    amount: string | null; count: number | null; unknown: number | null;
  }>;
  cash_groups: (CashflowTotals & { date: string })[];
};

export type MaterialCostStatus = "known" | "partial" | "unknown";
export type MaterialCostFilters = AnalyticsPeriod & {
  branch?: string; visit?: string; status?: MaterialCostStatus;
  client?: string; specialist?: string; service?: string; room?: string;
};
export type MaterialCostPart = {
  movement: number; date: string; material_id: number; material: string; unit: "piece" | "pair" | "pack" | "ml" | "gram";
  quantity: string | null; lot: string | null; receipt: number | null; unit_cost: string | null; cost: string | null;
  kind?: "consumption" | "return"; source_movement?: number | null;
};
export type MaterialCostReport = {
  start: string; end: string; currency: string; revision: string; branches: { id: number; name: string }[];
  specialists: { id: number; name: string }[]; services: { id: number; name: string }[]; rooms: { id: number; name: string }[];
} & ({ state: "too_many"; limit: number } | {
  state: "ready"; coverage: "issued_materials_only" | "issued_and_returned_materials"; known_cost: string | null; incomplete_visits: number;
  rows: { visit: number; branch: number; status: MaterialCostStatus; known_cost: string | null;
    recognized_revenue?: string | null; revenue_fact_count?: number; parts: MaterialCostPart[] }[];
});

export type CashflowMethod = "cash" | "card" | "transfer" | "other";
export type CashflowGroup = "day" | "week" | "month";
export type CashflowExportFormat = "csv" | "xlsx" | "pdf";
export type CashflowFilters = AnalyticsPeriod & { branch?: string; method?: CashflowMethod; group_by: CashflowGroup;
  doctor_id?: string; registrar_id?: string };
export type CashflowTotals = { opening: null; closing: null; receipts: string; refunds: string; expenses?: string; net: string };
export type CashflowShiftScope = AnalyticsPeriod & { branch?: string };
export type CashflowShift = {
  id: number; currency: string; opened_at: string; counted_at: string; closed_at: string;
  register: { id: number; name: string; branch: number; branch_name: string };
};
export type CashflowShiftCheck = CashflowShift & {
  state: "balanced" | "difference" | "incomplete"; opening: string; counted: string;
  receipts: string | null; refunds: string | null; net: string | null;
  expenses?: string;
  closing: string | null; difference: string | null;
};
export type CashflowMovement = {
  id: number; payment: number | null; client: number | null; branch: number | null; method: CashflowMethod;
  kind: "receipt" | "refund" | "expense"; expense?: number; amount: string; source_date: string; posting_date: string; group: string;
  doctor_id: number | null; doctor_name: string | null; fiscal_status: "unknown";
  registrar_id?: number | null; registrar_name?: string | null;
};
export type CashflowReport = {
  start: string; end: string; currency: string; group_by: CashflowGroup; revision: string;
  branches: { id: number; name: string }[];
  doctors: { id: number; name: string | null }[];
  registrars?: { id: number; name: string | null }[];
} & ({ state: "too_many"; limit: number } | {
  state: "ready"; coverage: "confirmed_crm_movements"; totals: CashflowTotals;
  groups: (CashflowTotals & { date: string; revision: string })[]; rows: CashflowMovement[];
});

export type BalanceRegister = "receivables" | "advances";
export const receivableAgingStates = ["overdue", "on_time", "no_due_date", "unverified"] as const;
export const advanceBalanceStates = ["available", "zero", "unverified"] as const;
export type BalanceFilters = { as_of: string; start?: string; branch?: string; client?: string; plan?: number;
  aging?: typeof receivableAgingStates[number]; balance_state?: typeof advanceBalanceStates[number]; doctor_id?: string };
export const advancePeriodFields = ["opening", "received", "allocated", "refunded", "closing"] as const;
export type AdvancePeriodAmounts = Record<typeof advancePeriodFields[number], string | null>;
export type BalanceRow = {
  id: number;
  client: number;
  client_name: string;
  branch: number | null;
  source_fact: number;
  source_date: string;
  posting_date: string;
  principal: string;
  applied: string;
  reversed: string;
  balance: string | null;
  issue: "missing_source" | "review_required" | "pending_review" | null;
  pending_amount?: string;
  due_date?: string | null;
  days_overdue?: number | null;
  term_revision?: number | null;
} & Partial<AdvancePeriodAmounts>;
export type BalanceReport = {
  as_of: string;
  start?: string;
  currency: string;
  branches: { id: number; name: string }[];
  doctors?: { id: number; name: string }[];
  revision: string;
} & ({ state: "too_many"; limit: number } | {
  state: "ready"; rows: BalanceRow[]; total: string | null; unknown_count: number; coverage: "known_posted_facts";
  terms_state?: "ready" | "setup_required";
  period_totals?: AdvancePeriodAmounts;
});

export const reconciliationSources = [
  "receipts", "refunds", "charges", "allocations", "allocation_reversals",
  "booked_charge", "plan_charge", "plan_charge_reversal", "normalized_input",
] as const;
type ReconciliationSource = typeof reconciliationSources[number];
export type ReconciliationFilters = AnalyticsPeriod & { branch?: number; source?: ReconciliationSource };
export type ReconciliationIssueKind = "missing" | "conflict" | "source_conflict"
  | "no_candidate" | "review_required" | "ambiguous_candidates";
export type ReconciliationInputDraft = {
  branch_id: number;
  reference: string;
  source_date: string;
  kind: "receipt" | "refund";
  amount: string;
};
export type ReconciliationStatementResult = { created: number; row_count: number };
export type ReconciliationIssue = {
  section: string;
  issue: ReconciliationIssueKind;
  source_id: number | null;
  fact_id: number | null;
  branch: string | null;
  occurred_at: string;
  expected: string | null;
  recorded: string | null;
  difference: string | null;
  payment_reference?: { client: number; payment: number; original: number | null };
  reference?: string;
  input_kind?: ReconciliationInputDraft["kind"];
  input_origin?: "manual" | "statement_csv";
  candidate_count?: number;
  candidate_payments?: number[];
};
type ReconciliationBranch = { id: number; name: string };
export type FinancialReconciliation =
  | { state: "too_many"; limit: number; branches: ReconciliationBranch[] }
  | {
    state: "ready";
    currency: string;
    timezone: string;
    branches: ReconciliationBranch[];
    sections: { key: string; checked_count: number; matched_count: number; conflicting_count: number; missing_count: number | null }[];
    rows: ReconciliationIssue[];
    issue_count: number;
    other_currency_count: number;
    revision: string;
    can_add_input?: boolean;
    input_branches?: ReconciliationBranch[];
  };

export type AccrualRow = {
  id: number;
  kind: "charge" | "booked_charge" | "plan_charge" | "plan_charge_reversal";
  effective_date: string;
  service_ended_at: string;
  occurred_at: string;
  business_timezone: string;
  branch: string | null;
  visit_id: number | null;
  reverses_fact_id: number | null;
  amount: string;
  currency: string;
};

export type AccrualRegister =
  | { state: "too_many"; limit: number }
  | { state: "unknown"; total: null; revision: string; rows: [] }
  | { state: "partial"; total: string; revision: string; rows: AccrualRow[] };
export type WorkspaceReport = "records_overview" | "records_sources" | "records_team" | "workspace_overview" | "workspace_sources" | "workspace_services" | "workspace_team" | "workspace_finance";
export type AnalyticsExportJob = {
  id: Id; status: "pending" | "running" | "succeeded" | "failed";
  download_url: string | null;
  kind: "entity" | "analytics_report";
  export_key: string;
  created_at: string;
  row_count: number;
  parameters_json: {
    start?: string;
    end?: string;
    expected_rows?: number;
    cashflow_control?: CashflowTotals & { currency: string; sha256: string };
  };
};
export type AnalyticsWorkspace = {
  business: Id;
  period: AnalyticsPeriod & { timezone: string; max_days?: number };
  generated_at: string;
  availability: Record<"leads" | "deals" | "appointments" | "tasks" | "conversations", boolean>;
  leads: { total: number | null; converted: number | null; conversion_rate: number | null };
  deals: { won: number | null; lost: number | null; open_now: number | null };
  appointments: { completed: number | null; repeat_clients?: number | null; completion_rate: number | null; total: number | null;
    by_status: Record<string, number> | null; no_show_rate: number | null };
  service_estimate?: { known_amount: string | null; unknown_prices: number } | null;
  record_sources: { source: string; total: number; completed: number; cancelled: number; no_show: number }[];
  sources: { source: string; leads: number; converted: number | null; conversion_rate: number | null }[];
  services: { service_id: Id | null; service__name: string | null; total: number; completed: number; no_show: number }[];
  team: { available: boolean; scope: string; rows: {
    appointments: number | null; completed_appointments: number | null;
    id: Id; name: string; role: string; leads: number | null; converted: number | null; conversion_rate: number | null;
    won: number | null; lost: number | null; open_tasks: number | null; overdue_tasks: number | null; unanswered: number | null;
  }[] };
  current: { pending_records: number | null; new_leads: number | null; overdue_tasks: number | null; unanswered: number | null };
  financial: FinancialReport;
  comparison?: WorkspaceComparison;
};

export type WorkspaceComparison = { available: false; reason: string; period: null } | {
  available: true;
  period: AnalyticsPeriod & { timezone: string };
  appointments: AnalyticsWorkspace["appointments"];
  services: AnalyticsWorkspace["services"];
  record_sources: AnalyticsWorkspace["record_sources"];
  team: { id: Id; appointments: number | null; completed_appointments: number | null }[];
  financial: FinancialReport;
  financial_changes: Record<"receipts" | "refunds" | "net_receipts", string | null>;
};

export type WorkspaceRecordFilter = {
  metric?: "total" | "completed" | "cancelled" | "no_show" | "planned";
  service?: Id; without_service?: true; source?: string; responsible_user?: Id; service_estimate?: true;
};
export type WorkspaceRecordSelection = { title: string; period: AnalyticsPeriod; filters: WorkspaceRecordFilter };
export type WorkspaceEntityKind = "converted_leads" | "won_deals";
export type WorkspaceEntitySelection = { title: string; period: AnalyticsPeriod; kind: WorkspaceEntityKind };
export type WorkspaceEntity = { id: Id; created_at?: string; title?: string; won_at?: string };
export type WorkspaceRecord = {
  id: Id; client: Id | null; client_name: string; service: Id; service_name: string;
  start_at: string; end_at: string; status: string; source: string;
  responsible_user: Id | null; responsible_user_name: string; is_archived: boolean;
  service_estimate?: string | null;
};
