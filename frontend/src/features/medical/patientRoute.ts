export function patientRoute(path: string, dental: boolean): string {
  const source = dental ? "clients" : "patients";
  const target = dental ? "patients" : "clients";
  return path.replace(new RegExp(`^/app/${source}(?=/|\\?|#|$)`), `/app/${target}`);
}
