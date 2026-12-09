import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { CrmListAppliedFilters, CrmListFilterDialog, CrmListToolbar, CrmListWorkspace } from "../components/crm/CrmListWorkspace";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { Select } from "../components/ui/Select";
import { EmptyState } from "../components/ui/StateViews";
import { useI18n } from "../lib/i18n";

function ListExample({ advanced }: { advanced: boolean }) {
  const { t } = useI18n();
  const [number, setNumber] = useState(advanced ? "12" : "");
  const [draftNumber, setDraftNumber] = useState("");
  const [kind, setKind] = useState("");
  const [appliedKind, setAppliedKind] = useState("");

  return <CrmListWorkspace title={t("financeJournal.title")} testId="catalog-finance-list">
    <CrmListToolbar compactFilters testId="catalog-finance-toolbar" onSubmit={event => {
      event.preventDefault();
      setAppliedKind(kind);
    }}>
      <div className="col-span-2 min-w-0 sm:w-48">
        <Select label={t("financeJournal.kind")} value={kind}
          options={[{ value: "", label: t("common.all") }, { value: "receipt", label: t("financeJournal.receipt") }]}
          onChange={event => setKind(event.target.value)} />
      </div>
      <div className="col-span-2 flex flex-wrap gap-2">
        {advanced && <CrmListFilterDialog onOpen={() => setDraftNumber(number)} onApply={() => {
          setNumber(draftNumber);
          setAppliedKind(kind);
        }}>
          <Input label={t("financeJournal.number")} inputMode="numeric" value={draftNumber}
            onChange={event => setDraftNumber(event.target.value)} />
        </CrmListFilterDialog>}
        <Button type="submit" className="min-h-11">{t("financeCashflow.show")}</Button>
      </div>
    </CrmListToolbar>
    <CrmListAppliedFilters filters={[
      ...(appliedKind ? [{ key: "kind", label: t("financeJournal.receipt"), clear: () => { setKind(""); setAppliedKind(""); } }] : []),
      ...(number ? [{ key: "number", label: `${t("financeJournal.number")} №${number}`, clear: () => setNumber("") }] : []),
    ]} />
    <EmptyState title={t("financeJournal.empty")} />
  </CrmListWorkspace>;
}

const meta = { title: "PlatformaCRM/CrmListWorkspace", component: ListExample } satisfies Meta<typeof ListExample>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Compact: Story = { args: { advanced: false } };
export const AdditionalFilters: Story = { args: { advanced: true } };
