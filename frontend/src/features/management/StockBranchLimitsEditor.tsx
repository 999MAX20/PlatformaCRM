import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { normalizeAppError } from "../../api/appError";
import { stockApi, type StockMaterial } from "../../api/stock";
import { Input } from "../../components/ui/Input";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { FormShell } from "./FormShell";
import { quantityStep, useStockError, useStockKey } from "./StockForms";

function amount(value: string | null | undefined) {
  return value ? Number(value) : null;
}

export function StockBranchLimitsEditor({ business, branch, branchName, material, onClose }: {
  business: Id; branch: Id; branchName?: string; material: StockMaterial; onClose: () => void;
}) {
  const { t } = useI18n();
  const key = useStockKey();
  const stockError = useStockError();
  const cache = useQueryClient();
  const original = material.branch_limits;
  const [minimum, setMinimum] = useState(original?.minimum ?? "");
  const [maximum, setMaximum] = useState(original?.maximum ?? "");
  const min = amount(minimum);
  const max = amount(maximum);
  const changed = min !== amount(original?.minimum) || max !== amount(original?.maximum);
  const reversed = min !== null && max !== null && min > max;
  const unit = t(`stock.unit.${material.unit}`);
  const step = quantityStep(material.unit);

  return <FormShell title={t("stock.limits.title")} fitVisualViewport onClose={onClose} queryKeys={["stock"]}
    dirty={changed} canSubmit={changed && !reversed}
    errorMessage={error => normalizeAppError(error).code === "stock_limits_changed" ? t("stock.limits.changed") : stockError(error)}
    save={async () => {
      const scope = { business, branch, material: material.id };
      const body = { expected_revision: original?.revision ?? 0, minimum: minimum || null, maximum: maximum || null };
      try {
        await stockApi.saveBranchLimits(scope, body, key(body));
      } catch (error) {
        if (normalizeAppError(error).code === "stock_limits_changed") {
          await cache.invalidateQueries({ queryKey: ["stock", "catalog", business, branch] });
        }
        throw error;
      }
    }}>
    <p className="break-words font-medium">{[material.name, branchName].filter(Boolean).join(" · ")}</p>
    <Input label={t("stock.limits.minimum", { unit })} type="number" min="0" max="999999999.999" step={step}
      value={minimum} onChange={event => setMinimum(event.target.value)} />
    <Input label={t("stock.limits.maximum", { unit })} type="number" min="0" max="999999999.999" step={step}
      value={maximum} onChange={event => setMaximum(event.target.value)} />
    {reversed ? <p role="status" className="text-sm text-platforma-danger">{t("stock.error.stock_limits_order")}</p>
      : <p className="text-sm text-platforma-subtle">{t("stock.limits.optional")}</p>}
  </FormShell>;
}
