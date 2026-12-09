import type { VoiceCardReference } from "../../api/aiConversations";

export function voiceCardContext(pathname: string, search: string): VoiceCardReference | undefined {
  const patient = /^\/app\/patients\/(\d+)(?:\/[^/]+)?\/?$/.exec(pathname);
  if (patient) {
    const id = Number(patient[1]);
    return Number.isSafeInteger(id) && id > 0 ? { entity: "clients", id } : undefined;
  }
  const match = /^\/app\/(clients|tasks|appointments|calendar|leads)(?:\/(\d+))?\/?$/.exec(pathname);
  if (!match) return undefined;
  const entity = match[1] === "calendar" ? "appointments" : match[1] as VoiceCardReference["entity"];
  const parameter = { clients: "client", tasks: "task", appointments: "appointment", leads: "lead" }[entity];
  const value = match[2] || new URLSearchParams(search).get(parameter) || "";
  const id = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(id) && id > 0 ? { entity, id } : undefined;
}

export function voiceBranchContext(pathname: string, search: string): number | undefined {
  if (!/^\/app\/(calendar|appointments)\/?$/.test(pathname)) return undefined;
  return branchIdFromSearch(search);
}

export function branchIdFromSearch(search: string): number | undefined {
  const value = new URLSearchParams(search).get("branch") || "";
  const id = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(id) && id > 0 ? id : undefined;
}
