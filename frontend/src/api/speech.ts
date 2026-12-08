import { apiClient } from "./client";
import type { Id } from "../types";

export type FormyMedicalRole = "doctor" | "head" | "assistant" | "reception";
export type SpeechStatus = { business: Id; ready: boolean; realtime_ready?: boolean; max_seconds: number; max_bytes: number;
  medical_role?: FormyMedicalRole | null; synthesis_ready?: boolean };
export type SpeechLanguage = "auto" | "ru" | "kk";
export type FormyInboxSchedule = { enabled: boolean; local_time: string; timezone: string };
export const speechApi = {
  async inboxSchedule(business: Id, signal: AbortSignal) {
    return (await apiClient.get<FormyInboxSchedule>("/api/ai/formy/inbox-schedule/", { params: { business }, signal })).data;
  },
  async saveInboxSchedule(business: Id, schedule: Pick<FormyInboxSchedule, "enabled" | "local_time">) {
    return (await apiClient.put<FormyInboxSchedule>("/api/ai/formy/inbox-schedule/", schedule, { params: { business } })).data;
  },
  async session(business: Id, signal: AbortSignal) {
    return (await apiClient.post<{ token: string; max_seconds: number }>("/api/ai/speech/session/", { business }, { signal, timeout: 15000 })).data;
  },
  async status(business: Id) {
    return (await apiClient.get<SpeechStatus>("/api/ai/speech/", { params: { business } })).data;
  },
  async transcribe(business: Id, audio: Blob, language: SpeechLanguage, signal: AbortSignal,
    currentEntity?: { entity: "clients" | "tasks" | "appointments"; id: number }) {
    const form = new FormData();
    form.append("business", String(business)); form.append("language", language);
    form.append("audio", audio, "recording.wav"); form.append("format_text", "false");
    if (currentEntity) form.append("current_entity", JSON.stringify(currentEntity));
    return (await apiClient.post<{ text: string }>("/api/ai/speech/", form,
      { signal, timeout: 65000, headers: { "Content-Type": undefined } })).data;
  },
};
