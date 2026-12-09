import { apiClient } from "./client";
import type { Id } from "../types";

export const taxKinds = ["vat", "income", "turnover"] as const;
export const taxApplicability = ["taxable", "exempt", "zero_rate", "not_applicable", "unknown"] as const;
export type TaxKind = typeof taxKinds[number];
export type TaxApplicability = typeof taxApplicability[number];

export type TaxTerms = {
  applicability: TaxApplicability; basis: string; rate: string | null; fixed_amount: string | null;
  vat_price: "" | "included" | "excluded"; starts_on: string; ends_on: string | null; evidence: string;
};
export type TaxRuleDraft = TaxTerms & {
  rule: Id; name: string; tax_kind: TaxKind; revision: number; state: "draft"; author: Id | null; created_at: string;
};
type DraftPage = { items: TaxRuleDraft[]; next: number | null };
type RuleList = DraftPage & { state: "ready" | "setup_required"; currency: "KZT"; organization: string };
type TaxRuleCommand = { name: string; tax_kind: TaxKind } | { rule: Id; expected_revision: number };
type VATDraftExample = {
  state: "example" | "insufficient_rule"; currency: "KZT"; draft: TaxRuleDraft; price: string;
  revenue_without_vat: string | null; output_vat: string | null; price_with_vat: string | null;
};

const path = "/api/tax-rule-drafts/";

export const taxRulesApi = {
  list: async (business: Id, tax_kind?: TaxKind, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<RuleList>(path, { params: { business, tax_kind, before }, signal })).data,
  history: async (business: Id, rule: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<DraftPage>(`${path}${rule}/`, { params: { business, before }, signal })).data,
  vatExample: async (business: Id, rule: Id, revision: number, price: string) =>
    (await apiClient.post<VATDraftExample>(`${path}${rule}/vat-example/`, { business, revision, price })).data,
  save: async (business: Id, terms: TaxTerms, input: TaxRuleCommand, key: string) => {
    const route = "rule" in input ? `${path}${input.rule}/revisions/` : path;
    const data = "rule" in input ? { expected_revision: input.expected_revision } : input;
    return (await apiClient.post<TaxRuleDraft>(route, { business, terms, ...data }, { headers: { "Idempotency-Key": key } })).data;
  },
};
