import type { useAuth } from "../../features/auth/AuthProvider";
import type { useActiveBusiness } from "../../hooks/useBusiness";
import { PersonalNotificationArrivals } from "../notifications/PersonalNotificationArrivals";

type Props = {
  user: ReturnType<typeof useAuth>["user"];
  business: ReturnType<typeof useActiveBusiness>["business"];
  activeMembership:
    | NonNullable<
        NonNullable<ReturnType<typeof useAuth>["user"]>["memberships"]
      >[number]
    | undefined;
};
export function InboxNotificationEffects({ user, business }: Props) {
  return user && business ? <PersonalNotificationArrivals
    key={`${user.id}:${business.id}`} userId={user.id} businessId={business.id} /> : null;
}
