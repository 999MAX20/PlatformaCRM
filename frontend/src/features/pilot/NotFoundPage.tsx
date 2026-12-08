import { Link } from "react-router";

import { PageFallbackLayout } from "../../components/ui/FallbackSurfaces";
import { useI18n } from "../../lib/i18n";
import { useAuth } from "../auth/AuthProvider";

const homeClass = "platforma-focus-ring inline-flex min-h-11 items-center rounded-control bg-brand-500 px-5 text-sm font-semibold text-white hover:bg-brand-600";

export function NotFoundPage() {
  const { isPlatformUser, isMerchantUser, isAuthenticated } = useAuth();
  const { t } = useI18n();
  const homePath = isPlatformUser ? "/platform" : isMerchantUser ? "/app" : "/";

  return <PageFallbackLayout scene="404" title={t("notFound.title")} message={t("notFound.text")}
    actions={<>
      <Link className={homeClass} to={homePath}>{t("notFound.backWorkspace")}</Link>
      {!isAuthenticated ? <Link className="platforma-focus-ring px-4 py-3 text-sm font-semibold" to="/login">{t("auth.submit")}</Link> : null}
    </>} />;
}
