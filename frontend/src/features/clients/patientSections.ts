const sections = {
  overview: "",
  medical: "medical-record",
  visits: "visits",
  files: "documents",
  payments: "payments",
  administration: "patient-data",
} as const;

const legacyTabs: Record<string, string> = {
  clinical: "medical", appointments: "visits", files: "files", timeline: "history", tasks: "tasks",
};

export function legacyClientTab(search: string) {
  return legacyTabs[new URLSearchParams(search).get("tab") ?? ""] ?? "overview";
}

export function patientSectionTab(segment?: string) {
  return Object.entries(sections).find(([, suffix]) => suffix === (segment ?? ""))?.[0];
}

export function patientSectionPath(base: string, tab: string) {
  const suffix = sections[tab as keyof typeof sections];
  return suffix ? `${base}/${suffix}` : base;
}
