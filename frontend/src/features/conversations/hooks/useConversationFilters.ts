import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SetURLSearchParams } from "react-router";

import { inboxHandoffCategories, normalizeFilters, type InboxFilters } from "../../../api/inbox";
import { useDebouncedValue } from "../../../hooks/useDebouncedValue";
import { CONVERSATIONS_PRESET_STORAGE_KEY } from "../conversationConstants";
import type { InboxPreset, InboxSort } from "../conversationTypes";
import {
  getPresetFilters,
  getSavedConversationsFilterState,
  isValidPreset,
} from "../conversationUtils";

const FILTER_QUERY_KEYS = [
  "status",
  "bot",
  "channel",
  "assigned_to",
  "priority",
  "unread",
  "unanswered",
  "handoff_required",
  "handoff_category",
  "bot_enabled",
  "search",
  "preset",
  "sort",
];

type UseConversationFiltersArgs = {
  businessId?: number;
  searchParams: URLSearchParams;
  setSearchParams: SetURLSearchParams;
};

export function useConversationFilters({
  businessId,
  searchParams,
  setSearchParams,
}: UseConversationFiltersArgs) {
  const queryClient = useQueryClient();
  const searchKey = ["inbox-search-input", businessId];
  const urlSearch = searchParams.get("search");
  const { data: searchInput = "" } = useQuery<string>({ queryKey: searchKey, enabled: false });
  const setSearchInput = (value: string) => queryClient.setQueryData(searchKey, value);
  useEffect(() => {
    if (businessId && urlSearch !== null) queryClient.setQueryData(["inbox-search-input", businessId], urlSearch);
  }, [businessId, queryClient, urlSearch]);
  const search = useDebouncedValue(searchInput, 350);
  const savedState = getSavedConversationsFilterState();
  const isFilterUrlPresent = FILTER_QUERY_KEYS.some((key) =>
    searchParams.get(key),
  );
  const [activePreset, setActivePreset] = useState<InboxPreset>(() => {
    const presetFromUrl = searchParams.get("preset");
    if (isValidPreset(presetFromUrl)) return presetFromUrl;
    if (!isFilterUrlPresent && savedState?.preset) return savedState.preset;
    return "all";
  });
  const [sortBy, setSortBy] = useState<InboxSort>(() => {
    const sortFromUrl = searchParams.get("sort");
    if (
      sortFromUrl === "latest" ||
      sortFromUrl === "unread" ||
      sortFromUrl === "first_response"
    )
      return sortFromUrl;
    if (savedState?.sortBy) return savedState.sortBy;
    return "latest";
  });
  const [filters, setFilters] = useState<InboxFilters>(() => {
    const base: InboxFilters = {
      status: searchParams.get("status") || "",
      bot: searchParams.get("bot") || (!isFilterUrlPresent ? savedState?.filters?.bot : undefined),
      channel:
        searchParams.get("channel") ||
        (!isFilterUrlPresent ? savedState?.filters?.channel : undefined) ||
        undefined,
      assigned_to:
        searchParams.get("assigned_to") ||
        (!isFilterUrlPresent ? savedState?.filters?.assigned_to : undefined) ||
        undefined,
      priority:
        searchParams.get("priority") ||
        (!isFilterUrlPresent ? savedState?.filters?.priority : undefined) ||
        undefined,
      unread: searchParams.get("unread") || undefined,
      unanswered: searchParams.get("unanswered") || undefined,
      handoff_required: searchParams.get("handoff_required") || undefined,
      handoff_category: inboxHandoffCategories.find(category => category === searchParams.get("handoff_category")),
      bot_enabled: searchParams.get("bot_enabled") || undefined,
    };
    const presetFromUrl = searchParams.get("preset");
    if (
      !isFilterUrlPresent &&
      isValidPreset(presetFromUrl) &&
      presetFromUrl !== "custom"
    ) {
      return getPresetFilters(presetFromUrl, base);
    }
    if (!isFilterUrlPresent && savedState?.preset) {
      return getPresetFilters(savedState.preset, base);
    }
    return base;
  });

  function persistFilterState(
    nextFilters: InboxFilters,
    preset: InboxPreset,
    nextSort?: InboxSort,
  ) {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(
      CONVERSATIONS_PRESET_STORAGE_KEY,
      JSON.stringify({
        preset,
        sortBy: nextSort || sortBy,
        filters: { ...nextFilters, search: undefined },
      }),
    );
  }

  function applyFilters(
    nextFilters: InboxFilters,
    preset: InboxPreset = activePreset,
    nextSortBy?: InboxSort,
    replaceHistory = true,
  ) {
    setFilters(nextFilters);
    setActivePreset(preset);
    if (nextSortBy) {
      setSortBy(nextSortBy);
    }
    persistFilterState(nextFilters, preset, nextSortBy);

    const params = new URLSearchParams();
    if (searchParams.get("page") && searchParams.get("page") !== "1") {
      params.set("page", searchParams.get("page") || "");
    }

    Object.entries(nextFilters).forEach(([key, value]) => {
      if (value && key !== "search") params.set(key, String(value));
    });
    params.set("sort", nextSortBy || sortBy);
    if (preset !== "custom") params.set("preset", preset);

    setSearchParams(params, { replace: replaceHistory });
  }

  useEffect(() => {
    const hasFilterQuery = FILTER_QUERY_KEYS.some((key) =>
      searchParams.get(key),
    );
    if (!hasFilterQuery) return;

    const nextFilters: InboxFilters = {
      status: searchParams.get("status") || "",
      bot: searchParams.get("bot") || undefined,
      channel: searchParams.get("channel") || undefined,
      assigned_to: searchParams.get("assigned_to") || undefined,
      priority: searchParams.get("priority") || undefined,
      unread: searchParams.get("unread") || undefined,
      unanswered: searchParams.get("unanswered") || undefined,
      handoff_required: searchParams.get("handoff_required") || undefined,
      handoff_category: inboxHandoffCategories.find(category => category === searchParams.get("handoff_category")),
      bot_enabled: searchParams.get("bot_enabled") || undefined,
    };

    const nextSort: InboxSort =
      (searchParams.get("sort") as InboxSort) || "latest";
    const presetFromUrl = searchParams.get("preset");

    if (presetFromUrl && isValidPreset(presetFromUrl)) {
      setActivePreset(presetFromUrl);
    }
    setSortBy((prev) =>
      nextSort === "latest" ||
      nextSort === "unread" ||
      nextSort === "first_response"
        ? nextSort
        : prev,
    );
    setFilters(nextFilters);
  }, [searchParams]);

  const normalizedFilters = useMemo(() => normalizeFilters({ ...filters, search: search || undefined }), [filters, search]);

  return {
    activePreset,
    applyFilters,
    filters,
    normalizedFilters,
    searchInput,
    setSearchInput,
    sortBy,
  };
}
