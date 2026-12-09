import type { Id } from "../types";
import { apiClient } from "./client";

export const taxExamplePriceModes = ["included", "excluded", "not_applicable"] as const;
export type TaxExamplePriceMode = typeof taxExamplePriceModes[number];
export type TaxExampleInputs = {
  price_mode: TaxExamplePriceMode;
  price: string;
  vat_rate: string | null;
  deductible_vat: string | null;
  direct_cost: string | null;
  operating_cost: string | null;
  income_tax: string | null;
};

export type TaxExampleResult = {
  revenue_without_vat: string | null;
  output_vat: string | null;
  price_with_vat: string | null;
  vat_difference: string | null;
  margin: string | null;
  margin_percent: string | null;
  operating_result: string | null;
  income_tax: string | null;
  net_result: string | null;
};

export const calculateTaxExample = async (business: Id, facts: TaxExampleInputs) =>
  (await apiClient.post<TaxExampleResult>("/api/analytics/reports/tax-example/", { business, ...facts })).data;
