import { apiClient } from "./client";
import type { FileAttachment, Id } from "../types";

type AttachmentListParams = {
  business?: Id;
  entity_type?: string;
  entity_id?: Id | string;
  page?: number;
};

type AttachmentPage<T> = { results: T[]; next: string | null; previous: string | null };
export type StockMaterialReceiptFile = Pick<FileAttachment,
  "id" | "entity_id" | "original_name" | "created_at" | "scan_status" | "download_url">;

async function listPage(params: AttachmentListParams, signal?: AbortSignal) {
  const { data } = await apiClient.get<FileAttachment[] | AttachmentPage<FileAttachment>>(
    "/api/file-attachments/", { params, signal },
  );
  return Array.isArray(data) ? { results: data, next: null, previous: null } : data;
}

export const fileAttachmentsApi = {
  list: async (params: AttachmentListParams = {}) => (await listPage(params)).results,
  listPage,
  stockMaterialReceipts: async (scope: { business: Id; branch: Id; material: Id }, page: number, signal?: AbortSignal) =>
    (await apiClient.get<AttachmentPage<StockMaterialReceiptFile>>("/api/file-attachments/stock-material-receipts/", {
      params: { ...scope, page }, signal,
    })).data,
  upload: async ({
    business,
    entityType,
    entityId,
    file,
  }: {
    business: Id;
    entityType: string;
    entityId: Id | string;
    file: File;
  }) => {
    const form = new FormData();
    form.append("business", String(business));
    form.append("entity_type", entityType);
    form.append("entity_id", String(entityId));
    form.append("file", file);
    const { data } = await apiClient.post<FileAttachment>("/api/file-attachments/", form, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return data;
  },
  downloadBlob: async (id: Id) => {
    const { data } = await apiClient.get<Blob>(`/api/file-attachments/${id}/download/`, {
      responseType: "blob",
    });
    return data;
  },
  rename: async ({ id, originalName }: { id: Id; originalName: string }) => {
    const { data } = await apiClient.post<FileAttachment>(`/api/file-attachments/${id}/rename/`, {
      original_name: originalName,
    });
    return data;
  },
};
