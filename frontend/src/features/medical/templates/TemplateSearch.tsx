import { useEffect, useId, useState } from "react";
import type { CatalogBranch, CatalogSearch, TemplateService } from "../../../api/medicalTemplates";
import { ServiceOptions } from "./TemplateServices";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { useI18n } from "../../../lib/i18n";

type Filters = CatalogSearch & { service?: TemplateService };

export function TemplateSearch({ value, onApply, disabled = false, approved = false, review = false, businessId, onDenied, branches }: {
  branches?: CatalogBranch[];
  review?: boolean; businessId?: number; onDenied?: (cause: unknown) => void;
  value: Filters; onApply: (value: Filters) => void; disabled?: boolean; approved?: boolean;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(value);
  const service = draft.service;
  const [choosing, setChoosing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const filterId = useId();
  const compact = branches !== undefined;
  const advanced = [draft.category, draft.specialty, draft.language, draft.review_state].filter(Boolean).length;
  useEffect(() => { setDraft(value); setChoosing(false); }, [value]);
  return <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (!disabled) onApply({ ...draft }); }}
    aria-label={t("medical.templates.search")}>
    <div className={branches?.length ? "grid gap-3 lg:grid-cols-[2fr_1fr]" : ""}>
      <Input label={t("medical.templates.searchText")} value={draft.q ?? ""} maxLength={255}
        onChange={event => setDraft({ ...draft, q: event.target.value })} />
      {branches?.length ? <Select label={t("medical.catalog.branch")} value={draft.branch_id ?? ""}
        options={[{ value: "", label: t("medical.catalog.branches") }, ...branches.map(branch => ({ value: branch.id, label: branch.name }))]}
        onChange={event => setDraft({ ...draft, branch_id: Number(event.target.value) || undefined })} /> : null}
    </div>
    {branches?.length && value.branch_id ? <p className="text-sm text-platforma-subtle">{t("medical.catalog.branchHelp")}</p> : null}
    {compact && <Button type="button" variant="secondary" className="w-full sm:hidden" aria-controls={filterId}
      aria-expanded={expanded} onClick={() => setExpanded(open => !open)}>
      {t("medical.catalog.filters")}{advanced > 0 && ` (${advanced})`}
    </Button>}
    <div id={filterId} className={`${compact && !expanded ? "hidden sm:grid" : "grid"} gap-3 sm:grid-cols-2 ${review ? "xl:grid-cols-4" : businessId ? "xl:grid-cols-3" : ""}`}>
      <Input label={t("medical.templates.category")} value={draft.category ?? ""} maxLength={255}
        onChange={event => setDraft({ ...draft, category: event.target.value })} />
      <Input label={t("medical.templates.specialty")} value={draft.specialty ?? ""} maxLength={255}
        onChange={event => setDraft({ ...draft, specialty: event.target.value })} />
      <Select label={t("medical.templates.language")} value={draft.language ?? ""}
        options={[{ value: "", label: t("medical.templates.allLanguages") }, ...(["ru", "kk", "en"] as const).map(language => ({ value: language, label: t(`language.${language}`) }))]}
        onChange={event => setDraft({ ...draft, language: event.target.value as Filters["language"] })} />
      {review ? <Select label={t("medical.catalog.status")} value={draft.review_state ?? "all"}
        options={["all", "draft", "pending", "approved", "rejected"].map(value => ({ value, label: t(value === "all" ? "medical.templates.allStatuses" : `medical.templates.state.${value}`) }))}
        onChange={event => setDraft({ ...draft, review_state: event.target.value === "all" ? undefined : event.target.value as Filters["review_state"] })} /> : null}
      {approved ? <Select label={t("medical.templates.scope")} value={draft.scope ?? "all"}
        options={(["all", "personal", "common"] as const).map(scope => ({ value: scope, label: t(scope === "all" ? "medical.templates.allAvailable" : `medical.templates.${scope}`) }))}
        onChange={event => setDraft({ ...draft, scope: event.target.value as Filters["scope"] })} /> : null}
    </div>
    {choosing && businessId && onDenied ? <ServiceOptions businessId={businessId} selected={service ? [service] : []}
      onDenied={onDenied} onChange={items => {
        const selected = items.at(-1);
        setDraft({ ...draft, service: selected, service_id: selected?.id }); setChoosing(false);
      }} /> : null}
    <div className="flex flex-wrap gap-2">
      {businessId ? <Button type="button" variant="secondary" disabled={disabled} className="disabled:cursor-wait" aria-expanded={choosing} onClick={() => setChoosing(value => !value)}>
        <span className="min-w-0 break-words">{service?.name ?? t("medical.catalog.chooseService")}</span>
      </Button> : null}
      <Button type="submit" variant="secondary" disabled={disabled}>{t("medical.templates.search")}</Button>
      <Button type="button" variant="ghost" disabled={disabled} onClick={() => { setDraft({}); setChoosing(false); onApply({}); }}>{t("medical.templates.resetSearch")}</Button>
    </div>
  </form>;
}
