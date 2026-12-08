import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { inboxApi, inboxHandoffCategories } from "../../../api/inbox";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { hasPermission } from "../../../lib/permissions";
import type { Bot } from "../../../types";
import { useAuth } from "../../auth/AuthProvider";

export function CustomerAgentActivity({ bot }: { bot: Bot }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const allowed = hasPermission(user, bot.business, "conversations", "view");
  const summary = useQuery({ queryKey: ["agent-inbox-summary", bot.business, bot.id],
    queryFn: () => inboxApi.getAgentSummary(bot.id), enabled: allowed });
  if (!allowed) return null;
  return <section className="space-y-3 border-b border-platforma-border pb-4" data-testid="agent-activity">
    <h3 className="text-base font-semibold text-platforma-ink">{t("aiAgents.activity.title")}</h3>
    {summary.isLoading ? <LoadingState /> : summary.error ? <ErrorState error={summary.error}
      onReadRetry={() => summary.refetch({ cancelRefetch: false })} retrying={summary.isFetching} />
      : summary.data && <>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 text-center sm:grid-cols-3">
          {(["total", "unread", "handoff_required"] as const).map(key => <div key={key} className="min-w-0">
            <dt className="text-sm text-platforma-subtle">{t(`aiAgents.activity.${key}`)}</dt>
            <dd><Link className="platforma-focus-ring inline-flex min-h-11 min-w-11 items-center justify-center text-lg font-semibold underline" to={`/app/conversations?bot=${bot.id}&preset=all${key === "total" ? "" : `&status=open&${key}=true`}`}
              aria-label={`${t(`aiAgents.activity.${key}`)}: ${summary.data[key]}`}>{summary.data[key]}</Link></dd>
          </div>)}
        </dl>
        {summary.data.handoff_required > 0 && summary.data.handoff_categories && <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label={t("aiAgents.activity.handoffTitle")}>
          {inboxHandoffCategories.map(category => {
            const count = summary.data?.handoff_categories?.[category];
            return count ? <li key={category}>
              <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm text-brand-800 underline"
                to={`/app/conversations?bot=${bot.id}&preset=all&status=open&handoff_required=true&handoff_category=${category}`}>
                {t(`aiAgents.activity.handoff.${category}`)} · {count}
              </Link>
            </li> : null;
          })}
        </ul>}
        {summary.data.total === 0 && <p className="text-sm text-platforma-subtle">{t("aiAgents.activity.empty")}</p>}
      </>}
  </section>;
}
