import { useSectionQueriesFailure } from "../../components/ui/SectionReadFailure";
import { useQuery } from "@tanstack/react-query";

import { businessConnectorsApi } from "../../api/connectors";
import { getApiErrorMessage } from "../../api/client";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import { ProviderCard } from "./components/ProviderCard";
import { integrationProviderCatalog } from "./config/providerCatalog";
import { GoogleSheetsCard } from "./components/GoogleSheetsCard";
import { GoogleCalendarCard } from "./components/GoogleCalendarCard";
import { DataTransferCard } from "./components/DataTransferCard";
import { OneCConnectionCard } from "./components/OneCConnectionCard";

export function IntegrationsPage({ embedded = false }: { embedded?: boolean }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { business, isLoading: isBusinessLoading } = useActiveBusiness();
  const canManage = hasPermission(user, business?.id, "integrations", "manage");
  const capabilities = useQuery({
    queryKey: ["connector-capabilities"],
    queryFn: businessConnectorsApi.capabilities,
  });
  const connectors = useQuery({
    queryKey: ["business-connectors", business?.id],
    queryFn: () => businessConnectorsApi.listAll({ business: business?.id }),
    enabled: Boolean(business?.id),
  });

  const sectionFailure = useSectionQueriesFailure([capabilities, connectors]);
  if (sectionFailure) return sectionFailure;
  if (isBusinessLoading || capabilities.isLoading || connectors.isLoading) {
    return <LoadingState scope="page" />;
  }

  if (!business) {
    return <EmptyState title={t("integrations.page.noBusinessTitle")} description={t("integrations.page.noBusinessDescription")} />;
  }

  const pageError = capabilities.error || connectors.error;
  const businessConnectors = connectors.data?.filter((item) => String(item.business) === String(business.id));
  const scopeKey = `${user?.id}:${business.id}`;

  return (
    <div className={embedded ? "w-full min-w-0 space-y-4 p-4 sm:p-5" : "mx-auto w-full max-w-5xl space-y-4 p-4"}>
      {pageError ? <ErrorState error={pageError} message={getApiErrorMessage(pageError)} /> : null}
      <div key={scopeKey} className="grid items-stretch gap-3 lg:grid-cols-2">
        {canManage && <DataTransferCard businessId={business.id} />}
        {canManage && <GoogleSheetsCard businessId={business.id} />}
        {canManage && <GoogleCalendarCard businessId={business.id} />}
        {integrationProviderCatalog.map((provider) => provider.provider === "1c" ? (
          <OneCConnectionCard key={provider.provider} businessId={business.id} canManage={canManage}
            connector={businessConnectors?.find((item) => item.provider === "1c")} />
        ) : (
          <ProviderCard
            key={provider.provider}
            businessId={business.id}
            canManage={canManage}
            capability={capabilities.data?.find((item) => item.provider === provider.provider)}
            connector={businessConnectors?.find((item) => item.provider === provider.provider)}
            provider={provider}
          />
        ))}
      </div>
    </div>
  );
}
