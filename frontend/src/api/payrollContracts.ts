import { apiClient } from "./client";
import type { Id } from "../types";

export type PayrollContractTerms = {
  kind: "contract" | "addendum";
  number: string;
  signed_on: string;
  ends_on: string;
};

export type PayrollContractDraft = Omit<PayrollContractTerms, "signed_on" | "ends_on"> & {
  id: Id; revision: number; filename: string; size: number; signed_on: string | null; ends_on: string | null;
  scan_status: "pending" | "scanning" | "clean" | "infected" | "error"; can_download: boolean;
  created_by: Id | null; created_at: string;
};

type ContractList = {
  state: "ready" | "setup_required"; member: Id; can_upload: boolean; items: PayrollContractDraft[]; next: number | null;
};

const root = "/api/payroll/contracts/";

export const payrollContractsApi = {
  list: async (business: Id, member: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<ContractList>(root, { params: { business, member, before }, signal })).data,
  upload: async (business: Id, member: Id, file: File, terms: PayrollContractTerms, key: string) => {
    const body = new FormData();
    body.append("business", String(business));
    body.append("member", String(member));
    body.append("file", file);
    for (const [name, value] of Object.entries(terms)) if (value) body.append(name, value);
    return (await apiClient.post<PayrollContractDraft>(root, body, {
      headers: { "Content-Type": "multipart/form-data", "Idempotency-Key": key },
    })).data;
  },
  download: async (business: Id, member: Id, contract: PayrollContractDraft) => {
    const { data } = await apiClient.get<Blob>(`${root}${contract.id}/download/`, {
      params: { business, member }, responseType: "blob",
    });
    const url = URL.createObjectURL(data);
    const link = document.createElement("a");
    link.href = url;
    link.download = contract.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
