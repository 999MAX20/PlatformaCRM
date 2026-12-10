import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { stockApi, type StockKitIdentity, type StockKitVersion } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { CursorButtons } from "./StockForms";

export function StockKitPicker({ business, branch, service, applied, hasMaterials, disabled, onApply }: {
  business: Id; branch: Id; service?: Id; applied?: StockKitIdentity; hasMaterials: boolean;
  disabled: boolean; onApply: (version: StockKitVersion) => void;
}) {
  const { t } = useI18n();
  const [cursors, setCursors] = useState([0]);
  const [selection, setSelection] = useState("");
  const before = cursors.at(-1) || undefined;
  const query = useQuery({
    queryKey: ["stock", "material-kits", business, branch, service, before],
    queryFn: ({ signal }) => stockApi.materialKits({ business, branch, service }, before, signal),
    retry: false,
  });
  if (query.error) return <ErrorState inFlow error={query.error} onReadRetry={() => query.refetch()} />;
  if (!applied && !query.data?.items.length && cursors.length === 1) return null;
  const label = (version: StockKitIdentity) => t("stock.kit.versionLabel", { name: version.name, version: version.revision });
  const choices = query.data?.items.filter(item => item.available) || [];
  const selected = choices.find(item => String(item.id) === selection);
  return <div className="space-y-2">
    {applied && <p className="break-words text-sm font-medium">{label(applied)}</p>}
    {choices.length > 0 && <>
      <Select portal label={t("stock.kit.title")} value={selection} disabled={disabled}
        options={[{ value: "", label: t("stock.kit.chooseVersion") }, ...choices.map(item => ({
          value: String(item.id), label: service ? label(item) : `${item.service_name} · ${label(item)}`,
        }))]} onChange={event => setSelection(event.target.value)} />
      <Button type="button" variant="secondary" disabled={disabled || !selected} onClick={() => selected && onApply(selected)}>
        {t(hasMaterials ? "stock.kit.replace" : "stock.kit.apply")}
      </Button>
    </>}
    <CursorButtons cursors={cursors} next={query.data?.next ?? null}
      previousPage={() => { setCursors(cursors.slice(0, -1)); setSelection(""); }}
      nextPage={cursor => { setCursors([...cursors, cursor]); setSelection(""); }} />
  </div>;
}
