import { routeMetadata } from "../../app/routeMetadata";

export type ClinicHomeWorkspace = "reception" | "assistant" | "schedule";

export function clinicHomePath(workspace: ClinicHomeWorkspace, search?: string | Record<string, string>) {
  const params = new URLSearchParams(search);
  params.set("workspace", workspace);
  return `${routeMetadata.dashboard.path}?${params}`;
}
