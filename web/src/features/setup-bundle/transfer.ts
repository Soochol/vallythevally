import type { DocumentConflict } from "../../api/generated/contract/DocumentConflict";
import type { DocumentWrite } from "../../api/generated/contract/DocumentWrite";
import type { StoredDocument } from "../../api/generated/contract/StoredDocument";
import { ApiRequestError } from "../../api/http";
import { withReadRetry } from "../../api/retry";
import { useServerClock } from "../../api/serverClock";
import { accountFetch } from "../../session/accountFetch";
import { documentPath, DOCUMENTS_PATH, isRecord, itemsOf, SINGLETON_ID } from "../../session/documents";
import { bodyWithRevision, documentsToBundle, hashDocuments, specForDocumentKind, type HashableDocument } from "./codec";
import {
  BUNDLE_FORMAT_VERSION,
  BundleError,
  MAX_RETRY_ATTEMPTS,
  SUPPORTED_KIND_SPECS,
  WRITE_INTERVAL_MS,
  type ExistingDocumentSnapshot,
  type ExportResult,
  type ImportFailureItem,
  type ImportPreview,
  type ImportResult,
  type KindImportOutcome,
  type KindPreview,
  type OverlapPolicies,
  type ParsedBundle,
  type SupportedBundleItem,
  type SupportedDocumentKind,
  type VerificationKindSummary,
} from "./types";

export interface BundleTransferDeps {
  readonly fetcher?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly nowMs?: () => number;
  readonly writeIntervalMs?: number;
  readonly signal?: AbortSignal;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function defaultOverlapPolicies(): OverlapPolicies {
  return {
    watchlists: "skip",
    screens: "skip",
    settings: "skip",
    heatmap_themes: "skip",
    layouts: "skip",
    drawings: "skip",
    strategies: "skip",
    similar_patterns: "skip",
    custom_indicators: "skip",
    journal: "skip",
  };
}

async function readErrorBody(res: Response): Promise<{ code: string; message: string; retryAt: number | null; latest: StoredDocument | null }> {
  const raw: unknown = await res.json().catch(() => null);
  let code = "internal";
  let message = `요청이 실패했습니다 (HTTP ${res.status})`;
  let retryAt: number | null = null;
  let latest: StoredDocument | null = null;
  if (isRecord(raw)) {
    if (isRecord(raw.error)) {
      if (typeof raw.error.code === "string") code = raw.error.code;
      if (typeof raw.error.message === "string") message = raw.error.message;
      if (typeof raw.error.retryAt === "number" && Number.isFinite(raw.error.retryAt)) retryAt = raw.error.retryAt;
    } else {
      if (typeof raw.code === "string") code = raw.code;
      if (typeof raw.message === "string") message = raw.message;
      if (typeof raw.retryAt === "number" && Number.isFinite(raw.retryAt)) retryAt = raw.retryAt;
      if ("latest" in raw) latest = (raw as Partial<DocumentConflict>).latest ?? null;
    }
  }
  return { code, message, retryAt, latest };
}

function retryWaitMs(res: Response, retryAtSec: number | null, nowMs: number): number {
  if (retryAtSec !== null) {
    const targetMs = retryAtSec > 1e12 ? retryAtSec : retryAtSec * 1000;
    return Math.max(0, Math.min(60_000, targetMs - nowMs));
  }
  const header = res.headers.get("retry-after");
  if (header !== null) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(60_000, Math.ceil(seconds * 1000));
    const parsedDate = Date.parse(header);
    if (Number.isFinite(parsedDate)) return Math.max(0, Math.min(60_000, parsedDate - nowMs));
  }
  return 1_000;
}

function failureReason(status: number, code: string, message: string): string {
  if (status === 413 || code === "payload_too_large" || code === "account_documents_full") {
    return `크기 초과: ${message}`;
  }
  if (status === 400 || status === 415 || code === "invalid_request") {
    return `형식 오류: ${message}`;
  }
  if (status === 409 || code === "version_conflict" || code === "document_gone") {
    return `버전 충돌: ${message}`;
  }
  return message;
}

async function readKindDocuments(kind: SupportedDocumentKind, fetcher: typeof fetch, signal?: AbortSignal): Promise<StoredDocument[]> {
  const spec = specForDocumentKind(kind);
  const path = spec.singleton ? documentPath(kind, SINGLETON_ID) : `${DOCUMENTS_PATH}/${kind}`;
  const pending: { wrapped: { readonly sentinel: ApiRequestError; readonly bundle: BundleError } | null } = { wrapped: null };
  try {
    return await withReadRetry(async (attemptSignal) => {
      let res: Response;
      try {
        res = await fetcher(path, { method: "GET", headers: { Accept: "application/json" }, signal: attemptSignal });
      } catch (error) {
        if (attemptSignal?.aborted) throw error;
        const sentinel = new ApiRequestError("network", "서버에 연결하지 못했습니다");
        pending.wrapped = { sentinel, bundle: new BundleError("network", "서버에 연결하지 못했습니다") };
        throw sentinel;
      }
      useServerClock.getState().observe(res.headers.get("Date"), performance.now());
      if (res.ok) {
        if (spec.singleton) {
          const doc = (await res.json()) as StoredDocument;
          return [doc];
        }
        return (await res.json()) as StoredDocument[];
      }
      const err = await readErrorBody(res);
      if (spec.singleton && (res.status === 404 || err.code === "document_not_found")) return [];
      const bundle = new BundleError("network", failureReason(res.status, err.code, err.message));
      const sentinel = new ApiRequestError("internal", err.message, {
        reason: res.status === 429 ? "rate_limited" : null,
        retryAt: err.retryAt,
      });
      pending.wrapped = { sentinel, bundle };
      throw sentinel;
    }, signal);
  } catch (error) {
    if (pending.wrapped !== null && error === pending.wrapped.sentinel) throw pending.wrapped.bundle;
    throw error;
  }
}

export async function readAllAccountDocuments(deps: BundleTransferDeps = {}): Promise<ExistingDocumentSnapshot> {
  const fetcher = deps.fetcher ?? accountFetch;
  const byKind = new Map<SupportedDocumentKind, Map<string, StoredDocument>>();
  for (const spec of SUPPORTED_KIND_SPECS) {
    const docs = await readKindDocuments(spec.documentKind, fetcher, deps.signal);
    const map = new Map<string, StoredDocument>();
    for (const doc of docs) map.set(doc.id, doc);
    byKind.set(spec.documentKind, map);
  }
  return { byKind };
}

export async function exportBundle(deps: BundleTransferDeps = {}): Promise<ExportResult> {
  const snapshot = await readAllAccountDocuments(deps);
  const listsByKind = new Map<SupportedDocumentKind, readonly StoredDocument[]>();
  const hashables: HashableDocument[] = [];
  const summary: Record<string, VerificationKindSummary> = {};

  for (const spec of SUPPORTED_KIND_SPECS) {
    const docs = [...(snapshot.byKind.get(spec.documentKind)?.values() ?? [])].filter((doc) => !doc.deleted && isRecord(doc.body));
    listsByKind.set(spec.documentKind, docs);
    let count = 0;
    if (spec.documentKind === "drawings") {
      for (const doc of docs) {
        for (const [itemId, item] of Object.entries(itemsOf(doc))) {
          count += 1;
          hashables.push({ kind: "drawings", id: itemId, body: item });
        }
      }
    } else {
      for (const doc of docs) {
        count += 1;
        hashables.push({ kind: spec.documentKind, id: doc.id, body: doc.body });
      }
    }
    if (count > 0) summary[spec.documentKind] = { count, written: 0, skipped: 0, failed: 0 };
  }

  const bundle = documentsToBundle(listsByKind);
  const documents = await hashDocuments(hashables);
  return {
    bundle,
    verification: { version: BUNDLE_FORMAT_VERSION, summary, documents },
  };
}

export function buildImportPreview(parsed: ParsedBundle, existing: ExistingDocumentSnapshot): ImportPreview {
  const kinds: KindPreview[] = [];
  for (const spec of SUPPORTED_KIND_SPECS) {
    const incoming = parsed.items.filter((item) => item.documentKind === spec.documentKind);
    if (incoming.length === 0) continue;
    const storedMap = existing.byKind.get(spec.documentKind);
    let overlapCount = 0;
    if (spec.documentKind === "drawings") {
      for (const item of incoming) {
        const symbol = String(item.body.symbol);
        const symbolDoc = storedMap?.get(symbol) ?? null;
        if (symbolDoc !== null && !symbolDoc.deleted && Object.hasOwn(itemsOf(symbolDoc), item.id)) {
          overlapCount += 1;
        }
      }
    } else {
      for (const item of incoming) {
        const current = storedMap?.get(item.id);
        if (current !== undefined && !current.deleted) overlapCount += 1;
      }
    }
    kinds.push({
      documentKind: spec.documentKind,
      label: spec.label,
      incomingCount: incoming.length,
      overlapCount,
    });
  }
  return {
    parsed,
    existing,
    kinds,
    desktopOnly: parsed.desktopOnly,
    unimported: parsed.unimported,
    strippedJournalMarketFields: parsed.strippedJournalMarketFields,
  };
}

export async function inspectImport(parsed: ParsedBundle, deps: BundleTransferDeps = {}): Promise<ImportPreview> {
  const existing = await readAllAccountDocuments(deps);
  return buildImportPreview(parsed, existing);
}

interface DrawingMergeResult {
  readonly body: { readonly items: Record<string, unknown> };
  readonly writtenCount: number;
  readonly skippedCount: number;
  readonly hashItems: readonly HashableDocument[];
}

function mergeDrawingsForSymbol(
  baseDoc: StoredDocument | null,
  symbolItems: readonly SupportedBundleItem[],
  policy: "skip" | "overwrite",
): DrawingMergeResult {
  const merged: Record<string, unknown> = Object.assign(Object.create(null) as Record<string, unknown>, baseDoc !== null && !baseDoc.deleted ? itemsOf(baseDoc) : {});
  const hashItems: HashableDocument[] = [];
  let writtenCount = 0;
  let skippedCount = 0;
  for (const item of symbolItems) {
    const exists = Object.hasOwn(merged, item.id);
    if (exists && policy === "skip") {
      skippedCount += 1;
      continue;
    }
    const withRev = bodyWithRevision(item.body, item.revision);
    merged[item.id] = withRev;
    writtenCount += 1;
    hashItems.push({ kind: "drawings", id: item.id, body: withRev });
  }
  return { body: { items: merged }, writtenCount, skippedCount, hashItems };
}

interface WriteTask {
  readonly documentKind: SupportedDocumentKind;
  readonly id: string;
  readonly initialReadVersion: number;
  readonly body: unknown;
  readonly itemCount: number;
  readonly hashItems: readonly HashableDocument[];
  readonly policy: "skip" | "overwrite";
  readonly drawingItems?: readonly SupportedBundleItem[];
}

function buildWritePlan(preview: ImportPreview, policies: OverlapPolicies): {
  tasks: WriteTask[];
  skippedByKind: Map<SupportedDocumentKind, number>;
} {
  const tasks: WriteTask[] = [];
  const skippedByKind = new Map<SupportedDocumentKind, number>();
  const addSkipped = (kind: SupportedDocumentKind, n: number) => skippedByKind.set(kind, (skippedByKind.get(kind) ?? 0) + n);

  for (const spec of SUPPORTED_KIND_SPECS) {
    const incoming = preview.parsed.items
      .filter((item) => item.documentKind === spec.documentKind)
      .sort((a, b) => a.id.localeCompare(b.id));
    if (incoming.length === 0) continue;
    const policy = policies[spec.documentKind] ?? "skip";
    const storedMap = preview.existing.byKind.get(spec.documentKind);

    if (spec.documentKind === "drawings") {
      const grouped = new Map<string, SupportedBundleItem[]>();
      for (const item of incoming) {
        const symbol = String(item.body.symbol);
        const list = grouped.get(symbol) ?? [];
        list.push(item);
        grouped.set(symbol, list);
      }
      for (const [symbol, symbolItems] of [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        const current = storedMap?.get(symbol) ?? null;
        const initial = mergeDrawingsForSymbol(current, symbolItems, policy);
        if (initial.writtenCount > 0) {
          tasks.push({
            documentKind: "drawings",
            id: symbol,
            initialReadVersion: current?.version ?? 0,
            body: initial.body,
            itemCount: initial.writtenCount,
            hashItems: initial.hashItems,
            policy,
            drawingItems: symbolItems,
          });
        } else if (initial.skippedCount > 0) {
          addSkipped("drawings", initial.skippedCount);
        }
      }
      continue;
    }

    for (const item of incoming) {
      const current = storedMap?.get(item.id);
      const isLive = current !== undefined && !current.deleted;
      if (isLive && policy === "skip") {
        addSkipped(spec.documentKind, 1);
        continue;
      }
      const body = bodyWithRevision(item.body, item.revision);
      tasks.push({
        documentKind: spec.documentKind,
        id: item.id,
        initialReadVersion: current?.version ?? 0,
        body,
        itemCount: 1,
        hashItems: [{ kind: spec.documentKind, id: item.id, body }],
        policy,
      });
    }
  }

  return { tasks, skippedByKind };
}

type PutOutcome =
  | { readonly status: "written"; readonly writtenCount: number; readonly skippedCount: number; readonly hashItems: readonly HashableDocument[] }
  | { readonly status: "skipped"; readonly skippedCount: number }
  | { readonly status: "failed"; readonly failedCount: number; readonly skippedCount: number; readonly reason: string };

async function putWithThrottle(
  task: WriteTask,
  state: { lastWriteAt: number },
  fetcher: typeof fetch,
  sleep: (ms: number) => Promise<void>,
  nowMs: () => number,
  writeIntervalMs: number,
  signal?: AbortSignal,
): Promise<PutOutcome> {
  let readVersion = task.initialReadVersion;
  let body = task.body;
  let writtenCount = task.itemCount;
  let skippedCount = task.drawingItems !== undefined ? task.drawingItems.length - task.itemCount : 0;
  let hashItems = task.hashItems;
  let rateRetries = 0;
  let conflictRetried = false;

  for (;;) {
    const elapsed = nowMs() - state.lastWriteAt;
    if (state.lastWriteAt >= 0 && elapsed < writeIntervalMs) {
      await sleep(writeIntervalMs - elapsed);
    }
    state.lastWriteAt = nowMs();

    let res: Response;
    try {
      res = await fetcher(documentPath(task.documentKind, task.id), {
        method: "PUT",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ readVersion, body } satisfies DocumentWrite),
        signal,
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      return { status: "failed", failedCount: writtenCount, skippedCount, reason: "서버에 연결하지 못했습니다" };
    }

    if (res.ok) return { status: "written", writtenCount, skippedCount, hashItems };

    const err = await readErrorBody(res);

    if (res.status === 429 || res.status === 503) {
      if (rateRetries >= MAX_RETRY_ATTEMPTS) {
        return { status: "failed", failedCount: writtenCount, skippedCount, reason: err.message };
      }
      rateRetries += 1;
      const waitMs = retryWaitMs(res, err.retryAt, nowMs());
      if (waitMs > 0) await sleep(waitMs);
      state.lastWriteAt = -1;
      continue;
    }

    if (res.status === 409 && err.code === "version_conflict" && !conflictRetried) {
      const latest = err.latest;
      if (latest !== null) {
        if (task.drawingItems !== undefined) {
          const merged = mergeDrawingsForSymbol(latest, task.drawingItems, task.policy);
          if (merged.writtenCount === 0) {
            return { status: "skipped", skippedCount: merged.skippedCount };
          }
          body = merged.body;
          writtenCount = merged.writtenCount;
          skippedCount = merged.skippedCount;
          hashItems = merged.hashItems;
          conflictRetried = true;
          readVersion = latest.version;
          continue;
        }
        if (latest.deleted) {
          conflictRetried = true;
          readVersion = latest.version;
          continue;
        }
        if (task.policy === "skip") return { status: "skipped", skippedCount: writtenCount };
        conflictRetried = true;
        readVersion = latest.version;
        continue;
      }
    }

    return { status: "failed", failedCount: writtenCount, skippedCount, reason: failureReason(res.status, err.code, err.message) };
  }
}

export async function executeImport(
  preview: ImportPreview,
  policies: OverlapPolicies,
  deps: BundleTransferDeps = {},
): Promise<ImportResult> {
  const fetcher = deps.fetcher ?? accountFetch;
  const sleep = deps.sleep ?? defaultSleep;
  const nowMs = deps.nowMs ?? Date.now;
  const writeIntervalMs = deps.writeIntervalMs ?? WRITE_INTERVAL_MS;

  const { tasks, skippedByKind } = buildWritePlan(preview, policies);
  const writtenByKind = new Map<SupportedDocumentKind, number>();
  const failedByKind = new Map<SupportedDocumentKind, number>();
  const failures: ImportFailureItem[] = [];
  const writtenHashables: HashableDocument[] = [];
  const throttleState = { lastWriteAt: -1 };

  for (const task of tasks) {
    const outcome = await putWithThrottle(task, throttleState, fetcher, sleep, nowMs, writeIntervalMs, deps.signal);
    if (outcome.status === "written") {
      writtenByKind.set(task.documentKind, (writtenByKind.get(task.documentKind) ?? 0) + outcome.writtenCount);
      if (outcome.skippedCount > 0) {
        skippedByKind.set(task.documentKind, (skippedByKind.get(task.documentKind) ?? 0) + outcome.skippedCount);
      }
      writtenHashables.push(...outcome.hashItems);
    } else if (outcome.status === "skipped") {
      skippedByKind.set(task.documentKind, (skippedByKind.get(task.documentKind) ?? 0) + outcome.skippedCount);
    } else {
      failedByKind.set(task.documentKind, (failedByKind.get(task.documentKind) ?? 0) + outcome.failedCount);
      if (outcome.skippedCount > 0) {
        skippedByKind.set(task.documentKind, (skippedByKind.get(task.documentKind) ?? 0) + outcome.skippedCount);
      }
      failures.push({ documentKind: task.documentKind, id: task.id, reason: outcome.reason });
    }
  }

  const outcomes: KindImportOutcome[] = preview.kinds.map((entry) => ({
    documentKind: entry.documentKind,
    label: entry.label,
    written: writtenByKind.get(entry.documentKind) ?? 0,
    skipped: skippedByKind.get(entry.documentKind) ?? 0,
    failed: failedByKind.get(entry.documentKind) ?? 0,
  }));

  const summary: Record<string, VerificationKindSummary> = {};
  for (const outcome of outcomes) {
    summary[outcome.documentKind] = {
      count: outcome.written + outcome.skipped + outcome.failed,
      written: outcome.written,
      skipped: outcome.skipped,
      failed: outcome.failed,
    };
  }

  const documents = await hashDocuments(writtenHashables);
  return {
    outcomes,
    failures,
    desktopOnly: preview.desktopOnly,
    unimported: preview.unimported,
    strippedJournalMarketFields: preview.strippedJournalMarketFields,
    verification: {
      version: BUNDLE_FORMAT_VERSION,
      summary,
      documents,
    },
  };
}
