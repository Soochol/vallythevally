import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { isPublicMode } from "./serverMode";
import type { CatalogConflict } from "./generated/contract/CatalogConflict";
import type { CatalogTheme } from "./generated/contract/CatalogTheme";
import type { HeatmapCatalog } from "./generated/contract/HeatmapCatalog";
import type { HeatmapCatalogChanges } from "./generated/contract/HeatmapCatalogChanges";
import type { HeatmapCatalogPublish } from "./generated/contract/HeatmapCatalogPublish";
import { ApiRequestError, getJson, responseError } from "./http";

export const HEATMAP_CATALOG_PATH = "/v1/heatmap/catalog";
export const HEATMAP_CATALOG_CHANGES_PATH = "/v1/heatmap/catalog/changes";
export const HEATMAP_CATALOG_KEY = ["heatmap-catalog"] as const;
export const HEATMAP_CATALOG_STALE_MS = 5 * 60_000;

export function fetchHeatmapCatalog(signal?: AbortSignal): Promise<HeatmapCatalog> {
  return getJson<HeatmapCatalog>(HEATMAP_CATALOG_PATH, signal);
}

export function fetchHeatmapCatalogChanges(since: number, signal?: AbortSignal): Promise<HeatmapCatalogChanges> {
  return getJson<HeatmapCatalogChanges>(`${HEATMAP_CATALOG_CHANGES_PATH}?since=${since}`, signal);
}

export const heatmapCatalogQuery = (enabled: boolean = isPublicMode()) =>
  queryOptions({
    queryKey: HEATMAP_CATALOG_KEY,
    queryFn: ({ signal }) => fetchHeatmapCatalog(signal),
    staleTime: HEATMAP_CATALOG_STALE_MS,
    enabled,
  });

export type PublishCatalogResult =
  | { readonly ok: true; readonly catalog: HeatmapCatalog }
  | { readonly ok: false; readonly kind: "conflict"; readonly latest: HeatmapCatalog };

function isCatalogPayload(value: unknown): value is HeatmapCatalog {
  if (typeof value !== "object" || value === null) return false;
  const record = value as { version?: unknown; updatedAtMs?: unknown; themes?: unknown };
  return typeof record.version === "number" && Number.isFinite(record.version)
    && typeof record.updatedAtMs === "number" && Number.isFinite(record.updatedAtMs)
    && Array.isArray(record.themes);
}

function parseConflict(body: unknown): CatalogConflict | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as { code?: unknown; latest?: unknown };
  if (typeof record.code !== "string" || !isCatalogPayload(record.latest)) return null;
  return { code: record.code, latest: record.latest };
}

export async function publishCatalog(
  client: QueryClient,
  baseVersion: number,
  themes: readonly CatalogTheme[],
  note?: string,
  signal?: AbortSignal,
): Promise<PublishCatalogResult> {
  const trimmedNote = note?.trim();
  const payload: HeatmapCatalogPublish = {
    baseVersion,
    themes: themes.map((theme) => ({ id: theme.id, name: theme.name, symbols: [...theme.symbols] })),
    ...(trimmedNote ? { note: trimmedNote } : {}),
  };
  let response: Response;
  try {
    response = await fetch(HEATMAP_CATALOG_PATH, {
      method: "PUT",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiRequestError("network", "서버에 연결하지 못했습니다");
  }
  if (response.status === 409) {
    const body: unknown = await response.json().catch(() => null);
    const conflict = parseConflict(body);
    if (conflict !== null) {
      client.setQueryData(HEATMAP_CATALOG_KEY, conflict.latest);
      return { ok: false, kind: "conflict", latest: conflict.latest };
    }
    throw new ApiRequestError("conflict", "다른 곳에서 먼저 게시했습니다");
  }
  if (!response.ok) throw await responseError(response);
  const saved: unknown = await response.json();
  if (!isCatalogPayload(saved)) throw new ApiRequestError("internal", "카탈로그 응답이 올바르지 않습니다");
  client.setQueryData(HEATMAP_CATALOG_KEY, saved);
  return { ok: true, catalog: saved };
}
