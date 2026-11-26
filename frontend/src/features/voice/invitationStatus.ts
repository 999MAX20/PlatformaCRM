import type { BusinessInvitation, Id } from "../../types";

export function invitationStatus(rows: BusinessInvitation[], business: Id, email: string) {
  const matches = rows.filter(row => String(row.business) === String(business)
    && row.email.trim().toLocaleLowerCase() === email.trim().toLocaleLowerCase());
  return matches.find(row => row.status === "pending")
    || matches.sort((left, right) => right.created_at.localeCompare(left.created_at))[0];
}
