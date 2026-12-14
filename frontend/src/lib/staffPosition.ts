import type { BusinessMembershipSummary, TeamMember } from "../types";

export const staffPositions = ["administrator", "doctor", "assistant", "accountant"] as const;

export function memberPosition(member?: Pick<TeamMember, "staff_position" | "suggested_staff_position">) {
  return member?.staff_position || member?.suggested_staff_position || "";
}

export function staffLabelKey(member: Pick<BusinessMembershipSummary, "role"> &
  Pick<TeamMember, "staff_position" | "suggested_staff_position">, dental: boolean) {
  if (member.role === "owner") return "settings.role.owner";
  if (!dental) return "settings.redesign.employee";
  const position = memberPosition(member);
  return position ? `settings.table.position.${position}` : "settings.table.unclassified";
}
