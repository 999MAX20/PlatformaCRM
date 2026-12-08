import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { fillingIndications, type FillingIndication } from "../../../api/medicalClinical";
import { readForm057CatalogCategory, saveForm057CatalogCategory, type Form057CatalogCategory as Category } from "../../../api/medicalForm057";
import { Button } from "../../../components/ui/Button";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";

export function Form057CatalogCategory({ businessId, serviceId }: { businessId: number; serviceId: number }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const cache = useQueryClient();
  const queryKey = ["057-category", user?.id, businessId, serviceId] as const;
  const [draft, setDraft] = useState<Category>();
  const category = useQuery({ queryKey, queryFn: ({ signal }) => readForm057CatalogCategory(businessId, serviceId, signal),
    retry: false, gcTime: 0 });
  const save = useMutation({ mutationFn: (value: Category) => saveForm057CatalogCategory(businessId, serviceId, value.indication, value.version_id),
    onSuccess: async result => {
      cache.setQueryData(queryKey, result);
      setDraft(undefined);
      await cache.invalidateQueries({ queryKey });
    },
  });
  if (isAxiosError(category.error) && category.error.response?.status === 403) return null;
  if (category.error) return <ErrorState inFlow error={category.error} onReadRetry={() => category.refetch()} />;
  if (!category.data) return null;
  const current = category.data;
  const changed = draft && draft.indication !== current.indication;
  const stale = isAxiosError(save.error) && save.error.response?.status === 409;

  return <section className="space-y-2 border-t border-platforma-border pt-3" onChange={event => event.stopPropagation()}>
    <div className="flex flex-wrap items-end gap-2">
      <Select label={t("medical.registry.form057CatalogLabel")} value={(draft ?? current).indication ?? ""}
        disabled={save.isPending || stale} options={[{ value: "", label: t("medical.page.fillingUnspecified") },
          ...fillingIndications.map(value => ({ value, label: t(`medical.page.filling.${value}`) }))]}
        onChange={event => {
          save.reset();
          const indication: FillingIndication | null = fillingIndications.find(value => value === event.target.value) ?? null;
          setDraft({ version_id: draft ? draft.version_id : current.version_id, indication });
        }} />
      <Button type="button" variant="secondary" isLoading={save.isPending} disabled={!changed || stale}
        onClick={() => { if (draft) save.mutate(draft); }}>{t("medical.registry.form057SaveCategory")}</Button>
    </div>
    {save.isSuccess && <p role="status" className="text-sm">{t("medical.registry.form057CategorySaved")}</p>}
    {save.error && <ErrorState inFlow error={save.error} onReadRetry={stale ? async () => {
      const response = await category.refetch();
      if (response.isSuccess) {
        setDraft(undefined);
        save.reset();
      }
    } : undefined} />}
  </section>;
}
