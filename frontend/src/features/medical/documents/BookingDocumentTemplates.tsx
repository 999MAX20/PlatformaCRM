import { useInfiniteQuery } from "@tanstack/react-query";
import { BookingDocumentSection, BookingTemplateOptions } from "./BookingDocumentCatalog";
import { useContext, useState } from "react";
import { medicalTemplatesApi, type TemplateSearch } from "../../../api/medicalTemplates";
import { Button } from "../../../components/ui/Button";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useDebouncedValue } from "../../../hooks/useDebouncedValue";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";

export function BookingDocumentTemplates({ businessId, hasPreparedTemplate, onCreate, disabled }: {
  businessId: number; hasPreparedTemplate: boolean; onCreate: (versionId?: number) => void; disabled: boolean;
}) {
  const { t } = useI18n();
  const expanded = useContext(BookingDocumentSection) === "templates";
  const { user } = useAuth();
  const [search, setSearch] = useState("");
  const [language, setLanguage] = useState<TemplateSearch["language"]>();
  const [scope, setScope] = useState<TemplateSearch["scope"]>("all");
  const [selected, setSelected] = useState<number>();
  const term = useDebouncedValue(search.trim(), 250);
  const templates = useInfiniteQuery({
    queryKey: ["booking-document-template-catalog", businessId, user?.id, term, language, scope],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => medicalTemplatesApi.approved(businessId, pageParam, signal, { q: term, language, scope }),
    getNextPageParam: page => page.next_before_id ?? undefined,
    retry: false,
    gcTime: 0,
  });
  const rows = templates.data?.pages.flatMap(page => page.results) ?? [];
  const selection = rows.find(row => row.version_id === selected);
  const waiting = templates.isPending || search.trim() !== term;
  return <div className="bd-group" data-testid="booking-document-template-catalog">
    {expanded && <>
      <input className="bd-search" aria-label={t("medical.booking.docs.search")} type="search" placeholder={t("medical.booking.docs.search")}
        value={search} maxLength={120} onChange={event => { setSelected(undefined); setSearch(event.target.value); }} />
      <details>
        <summary className="platforma-focus-ring min-h-9 cursor-pointer py-2 text-sm text-platforma-subtle">{t("crmFilters.filters")}</summary>
        <div className="grid gap-3 pb-2">
          <Select portal label={t("medical.templates.language")} value={language ?? ""} onChange={event => {
            setSelected(undefined);
            setLanguage((event.target.value || undefined) as TemplateSearch["language"]);
          }} options={[{ value: "", label: t("medical.templates.allLanguages") },
            ...(["ru", "kk", "en"] as const).map(value => ({ value, label: t(`language.${value}`) }))]} />
          <Select portal label={t("medical.templates.scope")} value={scope ?? "all"} onChange={event => {
            setSelected(undefined);
            setScope(event.target.value as TemplateSearch["scope"]);
          }} options={(["all", "personal", "common"] as const).map(value => ({
            value, label: t(value === "all" ? "medical.templates.allAvailable" : `medical.templates.${value}`),
          }))} />
        </div>
      </details>
    </>}
    {hasPreparedTemplate && <Button data-focus-return-id="booking-prepared-document" variant="secondary" disabled={disabled} onClick={() => onCreate()}>
      {t("medical.booking.openPreparedTemplate")}
    </Button>}
    {waiting ? <LoadingState /> : templates.error ? <ErrorState error={templates.error} inFlow onReadRetry={() => templates.refetch()} />
      : <BookingTemplateOptions rows={rows} value={selection} filtered={!!term || !!language || scope !== "all"}
          disabled={disabled} onChange={row => setSelected(row?.version_id)}
          nextPage={templates.hasNextPage && <Button variant="secondary" disabled={disabled || waiting} isLoading={templates.isFetchingNextPage}
            onClick={() => void templates.fetchNextPage()}>{t("medical.templates.more")}</Button>} />}
    {rows.length > 0 && <Button className="w-full" data-focus-return-id="medical-document-create" disabled={disabled || waiting || !!templates.error || !selection}
      onClick={() => { if (selection) onCreate(selection.version_id); }}>{t("medical.booking.createFromTemplate")}</Button>}
  </div>;
}
