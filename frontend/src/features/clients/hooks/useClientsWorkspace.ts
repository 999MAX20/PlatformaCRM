import { useCrmFilters, crmFilterParams, privateClientFilterKeys, type CrmFilterValues } from "../../../components/crm/useCrmFilters";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearchParams } from "react-router";

import { clientsApi } from "../../../api/clients";
import { unwrapList } from "../../../api/client";
import {
  segmentsApi,
  taggedObjectsApi,
  tagsApi,
} from "../../../api/activities";
import type {
  CrmCardTab,
  CrmDrawerEntity,
} from "../../../components/crm/CrmEntityDrawer";
import type { Client, Id, Segment, Tag, TaggedObject } from "../../../types";
import { useDebouncedValue } from "../../../hooks/useDebouncedValue";
import { useClientRows } from "./useClientRows";
import type {
  ClientQuickFilter,
  ClientTableColumn,
  ClientTag,
  SegmentDraft,
  Translate,
} from "../types";
import { clientSourceOptions } from "../utils";
import { usePatientRoute } from "../../medical/PatientWorkspaceScope";

const DEFAULT_CLIENTS_PAGE_SIZE = 20;
const RELATED_PAGE_SIZE = 100;
const CLIENT_PAGE_SIZES = [10, 20, 30, 50, 100];
type ClientListReturn = {
  privateFilters: CrmFilterValues;
  clientId: number;
  page: number;
  pageSize: number;
  ordering: string;
  scrollTop: number;
  tableScrollLeft: number;
};

export function useClientsWorkspace({
  businessId,
  currentUserId,
  t,
}: {
  businessId?: Id;
  currentUserId?: Id | null;
  t: Translate;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const patientPath = usePatientRoute();
  const listRef = useRef<HTMLDivElement>(null);
  const returnQueryKey = (key: string) => ["client-list-return", businessId, currentUserId, key];
  const referencedKey = typeof location.state?.clientListReturnKey === "string" ? location.state.clientListReturnKey : location.key;
  const savedList = queryClient.getQueryData<ClientListReturn>(returnQueryKey(location.key))
    ?? queryClient.getQueryData<ClientListReturn>(returnQueryKey(referencedKey));
  const restoredKey = useRef<string | null>(null);
  const privateScope = `${businessId}:${currentUserId}`;
  const startingFilters = savedList?.privateFilters ?? Object.fromEntries(privateClientFilterKeys.map(key => [key, searchParams.get(key) || ""]));
  const [privateState, setPrivateState] = useState(() => ({ scope: privateScope, values: startingFilters }));
  const privateValues = privateState.scope === privateScope ? privateState.values : startingFilters;
  useEffect(() => {
    if (!privateClientFilterKeys.some(key => searchParams.has(key))) return;
    const safeParams = new URLSearchParams(searchParams);
    privateClientFilterKeys.forEach(key => safeParams.delete(key));
    setSearchParams(safeParams, { replace: true, state: location.state });
  }, [location.state, searchParams, setSearchParams]);
  const [createOpen, setCreateOpen] = useState(false);
  const [segmentOpen, setSegmentOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [editing, setEditing] = useState<Client | undefined>();
  const [drawerEntity, setDrawerEntity] = useState<CrmDrawerEntity | null>(
    null,
  );
  const [selectedClientId, setSelectedClientId] = useState<Id | null>(null);
  const [actionClient, setActionClient] = useState<Client | null>(null);
  const clientFilters = useCrmFilters("clients", {
    values: privateValues,
    setValues: values => setPrivateState({ scope: privateScope, values }),
  });
  const { state: filterState, update: updateFilter, reset: resetFilters, hasFilters } = clientFilters;
  const { search, source, tag: selectedTag, segment: selectedSegment } = filterState;
  const quickFilter = filterState.quick as ClientQuickFilter;
  const setSearch = (search: string) => updateFilter({ search }, true);
  const setSource = (source: string) => updateFilter({ source });
  const setSelectedTag = (tag: string) => updateFilter({ tag });
  const setSelectedSegment = (segment: string) => updateFilter({ segment });
  const setQuickFilter = (quick: ClientQuickFilter) => updateFilter({ quick });
  const debouncedSearch = useDebouncedValue(search, 350);
  const filterParams = crmFilterParams("clients", { ...filterState, search: debouncedSearch });
  const [ordering, setOrdering] = useState(savedList?.ordering ?? (searchParams.get("ordering") || "-created_at"));
  const [page, setPage] = useState(savedList?.page ?? Math.max(1, Number(searchParams.get("page")) || 1));
  const requestedPageSize = Number(searchParams.get("page_size"));
  const [pageSize, setPageSize] = useState(savedList?.pageSize ?? (CLIENT_PAGE_SIZES.includes(requestedPageSize) ? requestedPageSize : DEFAULT_CLIENTS_PAGE_SIZE));
  const [visibleClientColumns, setVisibleClientColumns] = useState<
    Set<ClientTableColumn>
  >(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem("platforma.clients.columns") || "null");
      if (Array.isArray(saved)) return new Set(saved.filter((item): item is ClientTableColumn => item === "source" || item === "manager"));
    } catch { /* Use the default view when stored preferences cannot be read. */ }
    return new Set(["source", "manager"]);
  });
  useEffect(() => {
    try { localStorage.setItem("platforma.clients.columns", JSON.stringify([...visibleClientColumns])); } catch { /* Keep the current view usable when storage is blocked. */ }
  }, [visibleClientColumns]);
  const [tagDraft, setTagDraft] = useState("");
  const [segmentDraft, setSegmentDraft] = useState<SegmentDraft>({
    name: "",
    field: "source",
    operator: "equals",
    value: "",
  });

  const filteredClients = useQuery({
    queryKey: [
      "clients",
      "filtered",
      businessId,
      currentUserId,
      filterParams,
      ordering,
      page,
      pageSize,
    ],
    queryFn: () =>
      clientsApi.listFiltered({
        ...filterParams,
        business: businessId,
        ordering,
        page,
        page_size: pageSize,
      }),
    enabled: Boolean(businessId),
    placeholderData: (previous, previousQuery) => previousQuery?.queryKey[2] === businessId && previousQuery?.queryKey[3] === currentUserId ? previous : undefined,
  });

  const clientList = filteredClients.isError ? [] : filteredClients.data?.clients || [];
  const filtersPending = search !== debouncedSearch || filteredClients.isLoading || filteredClients.isPlaceholderData;
  const clientIds = useMemo(
    () => clientList.map((client) => client.id),
    [clientList],
  );
  const clientIdList = clientIds.join(",");
  const totalClients = filteredClients.data?.count || 0;
  const serverSummary = filteredClients.data?.summary;
  const totalPages = Math.max(1, Math.ceil(totalClients / pageSize));

  const tagsQuery = useQuery<Tag[]>({
    queryKey: ["tags"],
    queryFn: () => tagsApi.list(),
    enabled: Boolean(businessId),
  });

  const taggedObjects = useQuery<TaggedObject[]>({
    queryKey: [
      "tagged-objects",
      "clients",
      businessId,
      clientIdList,
      RELATED_PAGE_SIZE,
    ],
    queryFn: () =>
      taggedObjectsApi.list({
        entity_type: "client",
        entity_id__in: clientIdList,
        page_size: RELATED_PAGE_SIZE,
      }),
    enabled: Boolean(businessId && clientIds.length > 0),
    placeholderData: keepPreviousData,
  });

  const segments = useQuery<Segment[]>({
    queryKey: ["segments"],
    queryFn: () => segmentsApi.list(),
    enabled: Boolean(businessId),
  });

  const clearCreateParam = useCallback(() => {
    if (!searchParams.get("create")) return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("create");
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams]);

  const clearSearchFilter = () => updateFilter({ search: "" });
  const clearAllFilters = resetFilters;

  const openCreateClient = useCallback(() => {
    setEditing(undefined);
    setCreateOpen(true);
  }, []);

  const openEditClient = useCallback((client: Client) => {
    setEditing(client);
    setCreateOpen(true);
  }, []);

  const returnParams = new URLSearchParams(searchParams);
  for (const key of ["client", "tab", "create", ...privateClientFilterKeys]) returnParams.delete(key);
  returnParams.set("page", String(page)); returnParams.set("page_size", String(pageSize)); returnParams.set("ordering", ordering);
  const clientReturnTo = patientPath(`/app/clients?${returnParams}`);
  function openClientCard(clientId: number, initialTab?: CrmCardTab) {
    const snapshot: ClientListReturn = {
      privateFilters: privateValues,
      clientId, page, pageSize, ordering,
      scrollTop: window.scrollY,
      tableScrollLeft: listRef.current?.querySelector("[data-client-table-scroll]")?.scrollLeft ?? 0,
    };
    queryClient.setQueryData(returnQueryKey(location.key), snapshot);
    setSelectedClientId(clientId);
    navigate(patientPath(`/app/clients/${clientId}${initialTab ? `?tab=${initialTab}` : ""}`), {
      state: { clientReturnTo, clientListReturnKey: location.key },
    });
  }

  const closeClientCard = useCallback(() => {
    setDrawerEntity(null);
    const nextParams = new URLSearchParams(searchParams);
    if (nextParams.has("client") || nextParams.has("tab")) {
      nextParams.delete("client");
      nextParams.delete("tab");
      setSearchParams(nextParams, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const toggleClientColumn = useCallback((column: ClientTableColumn) => {
    setVisibleClientColumns((current) => {
      const next = new Set(current);
      if (next.has(column)) next.delete(column);
      else next.add(column);
      return next;
    });
  }, []);

  const goToPage = useCallback(
    (nextPage: number) => {
      if (filtersPending) return;
      const normalized = Math.min(Math.max(1, nextPage), totalPages);
      setPage(normalized);
    },
    [filtersPending, totalPages],
  );

  useEffect(() => {
    const clientId = Number(searchParams.get("client") || "");
    if (clientId) {
      setSelectedClientId(clientId);
      const requestedTab = searchParams.get("tab");
      if (
        requestedTab === "timeline" ||
        requestedTab === "tasks" ||
        requestedTab === "appointments" ||
        requestedTab === "deals" ||
        requestedTab === "files" ||
        requestedTab === "messages" ||
        requestedTab === "notes"
      ) {
        setDrawerEntity({
          type: "client",
          id: clientId,
          initialTab: requestedTab,
        });
        return;
      }
      setDrawerEntity(null);
      navigate(`/app/clients/${clientId}`, { replace: true });
      return;
    }
    if (searchParams.get("create") === "1") {
      setEditing(undefined);
      setCreateOpen(true);
    }
  }, [searchParams]);

  const previousFilters = useRef(JSON.stringify([filterParams, ordering]));
  useEffect(() => {
    const next = JSON.stringify([filterParams, ordering]);
    if (previousFilters.current !== next) setPage(1);
    previousFilters.current = next;
  }, [JSON.stringify(filterParams), ordering]);

  useEffect(() => {
    if (!filteredClients.isSuccess || filteredClients.isPlaceholderData) return;
    const safePage = Math.min(page, totalPages);
    if (safePage !== page) setPage(safePage);
  }, [page, totalPages, filteredClients.isSuccess, filteredClients.isPlaceholderData]);

  const tagList = unwrapList<Tag>(tagsQuery.data);
  const taggedObjectList = unwrapList<TaggedObject>(taggedObjects.data);
  const segmentList = unwrapList<Segment>(segments.data);

  const clientTags = useMemo(() => {
    const map: Record<string, ClientTag[]> = {};
    taggedObjectList.forEach((item) => {
      if (item.entity_type !== "client") return;
      map[item.entity_id] = map[item.entity_id] || [];
      map[item.entity_id]?.push({
        id: item.id,
        tag_name: item.tag_name,
        tag_color: item.tag_color,
      });
    });
    return map;
  }, [taggedObjectList]);

  const { rows, kpi } = useClientRows({
    clients: clientList,
    tagsByClient: clientTags,
    currentUserId,
    totalOverride: totalClients,
    serverSummary,
    t,
  });

  const selectedRow =
    rows.find((row) => row.client.id === selectedClientId) || null;
  const selectedClient = actionClient || selectedRow?.client || null;
  const sourceOptions = useMemo(
    () =>
      clientSourceOptions.map((option) => ({
        value: option.value,
        label: option.label.startsWith("clients.")
          ? t(option.label)
          : option.label,
      })),
    [t],
  );
  const tagOptions = [
    { value: "", label: t("clients.allTags") },
    ...tagList.map((tag) => ({ value: tag.id, label: tag.name })),
  ];
  const segmentOptions = [
    { value: "", label: t("clients.allSegments") },
    ...segmentList.map((segment) => ({
      value: segment.id,
      label: `${segment.name} (${segment.cached_count})`,
    })),
  ];

  const pageLoading =
    filteredClients.isLoading ||
    tagsQuery.isLoading ||
    segments.isLoading ||
    taggedObjects.isLoading;

  useEffect(() => {
    if (!savedList || pageLoading || filtersPending || restoredKey.current === location.key) return;
    const frame = window.requestAnimationFrame(() => {
      const list = listRef.current;
      if (!list) return;
      restoredKey.current = location.key;
      window.scrollTo({ top: savedList.scrollTop, behavior: "instant" });
      const table = list.querySelector("[data-client-table-scroll]");
      if (table) table.scrollLeft = savedList.tableScrollLeft;
      const buttons = list.querySelectorAll<HTMLButtonElement>(`button[data-client-id="${savedList.clientId}"]`);
      const visible = Array.from(buttons).find(button => button.getClientRects().length > 0);
      (visible ?? list).focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [savedList, pageLoading, filtersPending, location.key]);

  return {
    actionClient,
    hasFilters,
    ordering,
    setOrdering,
    clearAllFilters,
    clearCreateParam,
    clearSearchFilter,
    closeClientCard,
    clientFilters,
    createOpen,
    drawerEntity,
    editing,
    filteredClients,
    filtersPending,
    goToPage,
    listRef,
    kpi,
    openClientCard,
    openCreateClient,
    openEditClient,
    page,
    pageLoading,
    pageSize,
    quickFilter,
    rows,
    search,
    segmentDraft,
    segmentList,
    segmentOpen,
    segmentOptions,
    segments,
    selectedClient,
    selectedClientId,
    selectedRow,
    selectedSegment,
    selectedTag,
    setActionClient,
    setCreateOpen,
    setEditing,
    setPage,
    setPageSize,
    setQuickFilter,
    setSearch,
    setSegmentDraft,
    setSegmentOpen,
    setSelectedClientId,
    setSelectedSegment,
    setSelectedTag,
    setSource,
    setTagDraft,
    setTagOpen,
    source,
    sourceOptions,
    tagDraft,
    tagList,
    tagOpen,
    tagOptions,
    taggedObjects,
    tagsQuery,
    toggleClientColumn,
    totalClients,
    visibleClientColumns,
  };
}
