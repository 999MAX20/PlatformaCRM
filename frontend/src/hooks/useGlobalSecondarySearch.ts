import { useInfiniteQuery } from "@tanstack/react-query";
import type { PaginatedResponse } from "../api/client";
import { tasksApi } from "../api/tasks";
import { inboxApi } from "../api/inbox";
import { useAuth } from "../features/auth/AuthProvider";
import { useI18n } from "../lib/i18n";
import { hasPermission } from "../lib/permissions";
import { useActiveBusiness } from "./useBusiness";
import { useDebouncedValue } from "./useDebouncedValue";

function useSearch<T>(resource: string, query: string, enabled: boolean,
  load: (business: number, term: string, page: number, language: string, signal: AbortSignal) => Promise<PaginatedResponse<T>>) {
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const { language } = useI18n();
  const term = useDebouncedValue(query.trim(), 300);
  const allowed = Boolean(business && hasPermission(user, business.id, resource, "view"));
  const result = useInfiniteQuery({
    queryKey: ["global-search", resource, business?.id, user?.id, term, language],
    queryFn: ({ pageParam, signal }) => load(business!.id, term, pageParam, language, signal),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => last.next ? pages.length + 1 : undefined,
    enabled: enabled && allowed,
    retry: false,
  });
  const waiting = term !== query.trim();
  return { ...result, allowed,
    rows: allowed && enabled && !waiting && !result.isError ? result.data?.pages.flatMap(page => page.results) ?? [] : [],
    loading: allowed && enabled && (waiting || result.isPending),
  };
}

export function useGlobalSecondarySearch(query: string, enabled: boolean) {
  const tasks = useSearch("tasks", query, enabled, (business, search, page, locale, signal) =>
    tasksApi.listPage({ business, search, page, locale }, signal));
  const conversations = useSearch("conversations", query, enabled, (business, search, page, _language, signal) =>
    inboxApi.listConversations({ business, search, page }, signal));
  return { tasks, conversations };
}
