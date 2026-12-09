import type { Id } from "../types";
import { saveCsv } from "./analyticsExports";
import { apiClient } from "./client";

export type PayablesInputs = {
  ordered_quantity: string;
  received_quantity: string | null;
  requested_quantity: string | null;
  contract_amount: string | null;
  accepted_amount: string | null;
  paid_amount: string | null;
  applied_amount: string | null;
};

type PayablesResult = PayablesInputs & {
  currency: "KZT";
  pending_quantity: string | null;
  unrequested_quantity: string | null;
  fulfilled_percent: string | null;
  unapplied_advance: string | null;
  payable_amount: string | null;
};

const path = "/api/payments/payables-preview/";

export const payablesPreviewApi = {
  calculate: async (business: Id, facts: PayablesInputs) =>
    (await apiClient.post<PayablesResult>(path, { business, ...facts })).data,
  download: async (business: Id, facts: PayablesInputs) => {
    const { data } = await apiClient.post<Blob>(path + "csv/", { business, ...facts }, { responseType: "blob" });
    saveCsv(data, "supplier-payables-preview.csv");
  },
};
