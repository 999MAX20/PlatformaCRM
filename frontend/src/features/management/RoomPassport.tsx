import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import type { Branch } from "../../api/branches";
import { financePreferencesApi } from "../../api/financePreferences";
import type { ManagementCatalog, ManagementResource } from "../../api/management";
import { Modal } from "../../components/ui/Modal";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm text-brand-700 underline underline-offset-4";

export function RoomPassport({ room, branch, catalog, business, user, canOpenAppointments, onClose }: {
  room: ManagementResource; branch: Branch; catalog: ManagementCatalog; business: Id; user: Id;
  canOpenAppointments: boolean; onClose: () => void;
}) {
  const { t } = useI18n();
  const finance = useQuery({
    queryKey: ["finance-capabilities", business, user],
    queryFn: ({ signal }) => financePreferencesApi.capabilities(business, signal),
    retry: false,
    gcTime: 0,
  });
  const mayOpen = !finance.error && ["periods", "materials"].every(key =>
    finance.data?.capabilities.some(item => item.key === key && item.can_open));
  const services = catalog.services.filter(service => service.is_active && !service.is_archived &&
    catalog.room_options.some(link => link.branch_id === branch.id && link.resource_id === room.id && link.service_id === service.id));
  const visits = new URLSearchParams({ branch: String(branch.id), physical_resource: String(room.id) });
  const materials = new URLSearchParams({ branch: String(branch.id), room: String(room.id) });
  return <Modal open title={t("management.roomPassport")} onClose={onClose} fitVisualViewport>
    <div className="min-w-0 space-y-4">
      <h3 className="break-words text-lg font-semibold">{room.name}</h3>
      {room.public_description && <p className="whitespace-pre-wrap break-words text-sm">{room.public_description}</p>}
      <dl className="space-y-3 text-sm">
        <div><dt className="text-platforma-subtle">{t("branches.branch")}</dt><dd className="break-words">{branch.name}</dd></div>
        <div><dt className="text-platforma-subtle">{t("management.state")}</dt><dd>{t(room.is_active ? "management.active" : "management.inactive")}</dd></div>
        <div><dt className="text-platforma-subtle">{t("nav.services")}</dt>
          <dd className="break-words">{services.length ? services.map(service => service.name).join(", ") : t("management.notAssigned")}</dd>
        </div>
      </dl>
      {(canOpenAppointments || mayOpen) && <div className="flex flex-wrap gap-x-5">
        {canOpenAppointments && <Link className={linkStyle} to={`/app/appointments?${visits}`}>{t("management.appointments")}</Link>}
        {mayOpen && <Link className={linkStyle} to={`/app/finance/costs?${materials}`}>{t("financeMaterialCosts.title")}</Link>}
      </div>}
    </div>
  </Modal>;
}
