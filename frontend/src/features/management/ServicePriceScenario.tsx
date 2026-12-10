import { useState } from "react";
import type { ManagementCatalog, ManagementService } from "../../api/management";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";

function toCents(value: string) {
  const match = /^(\d{1,8})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
}

function fromCents(value: bigint) {
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, "0")}`;
}

export function ServicePriceScenario({ service, data, initialBranch, currency, onClose }: {
  service: ManagementService; data: ManagementCatalog; initialBranch?: Id; currency: string; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const { decimal } = exactFinanceAmounts(language);
  const offers = data.offers.filter(offer => offer.service === service.id && offer.is_active);
  const branches = data.branches.filter(branch => branch.is_active && !branch.archived_at
    && offers.some(offer => offer.branch === branch.id));
  const [branch, setBranch] = useState(() => branches.find(item => item.id === initialBranch)?.id.toString()
    ?? (branches.length === 1 ? String(branches[0].id) : ""));
  const [price, setPrice] = useState("");
  const [volume, setVolume] = useState("1");

  const selected = branches.some(item => String(item.id) === branch);
  const baseline = toCents(offers.find(offer => String(offer.branch) === branch)?.price_from ?? "");
  const proposed = toCents(price);
  const count = /^[1-9]\d{0,8}$/.test(volume.trim()) ? BigInt(volume.trim()) : null;
  const format = (value: bigint | null) =>
    value === null ? t("management.notSpecified") : `${decimal(fromCents(value))} ${currency}`;

  return <Modal open title={t("management.servicePriceScenario.title")} onClose={onClose} fitVisualViewport>
    <p className="mb-4 break-words font-semibold">{service.name}</p>
    <div className="space-y-4">
      <Select label={t("branches.branch")} value={selected ? branch : ""} options={[
        { value: "", label: t("management.servicePriceScenario.selectBranch") },
        ...branches.map(item => ({ value: String(item.id), label: item.name })),
      ]} onChange={event => setBranch(event.target.value)} />
      {selected && <>
        <p className="text-sm">
          {t("management.servicePriceScenario.catalogPrice")} · <strong>{format(baseline)}</strong>
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label={t("management.servicePriceScenario.price", { currency })} inputMode="decimal"
            value={price} error={price && proposed === null ? t("management.servicePriceScenario.invalidPrice") : undefined}
            onChange={event => setPrice(event.target.value)} />
          <Input label={t("management.servicePriceScenario.volume")} inputMode="numeric"
            value={volume} error={volume && count === null ? t("management.servicePriceScenario.invalidVolume") : undefined}
            onChange={event => setVolume(event.target.value)} />
        </div>
        {proposed !== null && count !== null && <section className="space-y-3 border-t border-platforma-border pt-4" aria-live="polite">
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 text-sm">
            <dt>{t("management.servicePriceScenario.baseline")}</dt>
            <dd>{format(baseline === null ? null : baseline * count)}</dd>
            <dt className="font-semibold">{t("management.servicePriceScenario.projection")}</dt>
            <dd className="font-semibold">{format(proposed * count)}</dd>
            <dt>{t("management.servicePriceScenario.difference")}</dt>
            <dd>{format(baseline === null ? null : (proposed - baseline) * count)}</dd>
          </dl>
          <p className="text-sm text-platforma-subtle">{t("management.servicePriceScenario.costUnknown")}</p>
        </section>}
      </>}
    </div>
  </Modal>;
}
