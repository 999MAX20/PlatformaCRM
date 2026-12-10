import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ManagementCatalog, ManagementService } from "../../api/management";
import { stockApi, type StockKitVersion } from "../../api/stock";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { FormShell } from "./FormShell";
import { stockAmount, useStockError, useStockKey } from "./StockForms";
import { VisitStockPicker, type PickedStock } from "./VisitStockPanel";

export function kitBranches(data: ManagementCatalog, service: Id) {
  return data.branches.filter(branch => branch.is_active && !branch.archived_at &&
    (branch.uses_business_defaults || data.offers.some(offer => offer.is_active && offer.service === service && offer.branch === branch.id)));
}

export function StockServiceKitDialog({ business, data, service, initialBranch, onClose }: {
  business: Id; data: ManagementCatalog; service: ManagementService; initialBranch?: Id; onClose: () => void;
}) {
  const { t } = useI18n();
  const branches = kitBranches(data, service.id);
  const [selected, selectBranch] = useState(() => branches.find(branch => branch.id === initialBranch)?.id
    ?? (branches.length === 1 ? branches[0].id : undefined));
  const branch = branches.find(item => item.id === selected);
  const query = useQuery({
    queryKey: ["stock", "material-kits", business, branch?.id, service.id, undefined],
    queryFn: ({ signal }) => stockApi.materialKits({ business, branch: branch!.id, service: service.id }, undefined, signal),
    enabled: !!branch,
    retry: false,
  });
  if (branch && !query.error && query.data?.available) {
    return <StockKitVersionForm key={branch.id} business={business} branch={branch.id}
      branchName={branch.name} service={service} versions={query.data.items} onClose={onClose} />;
  }
  return <Modal open title={t("stock.kit.title")} onClose={onClose}>
    <p className="mb-4 break-words font-semibold">{service.name}</p>
    {!branch ? <Select label={t("branches.branch")} value="" options={[
      { value: "", label: t("stock.kit.chooseBranch") }, ...branches.map(item => ({ value: item.id, label: item.name })),
    ]} onChange={event => selectBranch(Number(event.target.value))} /> :
      query.isPending ? <LoadingState /> : query.error ?
      <ErrorState inFlow error={query.error} onReadRetry={() => query.refetch()} /> :
      <p className="text-sm text-platforma-subtle">{t("stock.kit.schemaUnavailable")}</p>}
  </Modal>;
}

function StockKitVersionForm({ business, branch, branchName, service, versions, onClose }: {
  business: Id; branch: Id; branchName: string; service: ManagementService;
  versions: StockKitVersion[]; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const [current] = useState(() => versions[0]);
  const [name, setName] = useState(current?.name ?? "");
  const [items, setItems] = useState<PickedStock>(current?.items ?? []);
  const error = useStockError();
  const key = useStockKey();
  const packed = (picked: PickedStock) => picked.map(({ material, quantity }) => ({ material: material.id, quantity }));
  const lines = packed(items);
  const changed = name.trim() !== (current?.name ?? "") || JSON.stringify(lines) !== JSON.stringify(packed(current?.items ?? []));
  return <FormShell title={t("stock.kit.title")} onClose={onClose} errorMessage={error}
    dirty={changed} canSubmit={changed && !!name.trim() && !!items.length && items.every(item => Number(item.quantity) > 0)}
    queryKeys={["stock"]} submitLabel={t("stock.kit.saveVersion")} fitVisualViewport save={() => {
      const body = { name: name.trim(), lines, expected_revision: current?.revision ?? 0 };
      return stockApi.saveMaterialKit({ business, branch, service: service.id }, body, key(body));
    }}>
    <p className="break-words font-semibold">{service.name} · {branchName}</p>
    <Input label={t("stock.kit.name")} maxLength={120} value={name} onChange={event => setName(event.target.value)} />
    <VisitStockPicker business={business} scope={{ branch }} picked={items} onChange={setItems} />
    {versions.length > 0 && <details>
      <summary className="platforma-focus-ring min-h-11 cursor-pointer py-3 text-sm">{t("stock.kit.history")}</summary>
      <ul className="divide-y divide-platforma-border">
        {versions.map(version => <li key={version.id} className="break-words py-2 text-sm">
          <p className="font-semibold">{t("stock.kit.versionLabel", { name: version.name, version: version.revision })}</p>
          <ul>{version.items.map(item => <li key={item.material.id}>{item.material.name} · {stockAmount(item.quantity, language)} {t(`stock.unit.${item.material.unit}`)}</li>)}</ul>
        </li>)}
      </ul>
    </details>}
  </FormShell>;
}
