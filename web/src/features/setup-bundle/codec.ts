import type { StoredDocument } from "../../api/generated/contract/StoredDocument";
import { isRecord, itemsOf, revisionOf, SINGLETON_ID } from "../../public-mode/documents";
import {
  BUNDLE_FORMAT_VERSION,
  BundleError,
  DESKTOP_ONLY_MESSAGE,
  MAX_BUNDLE_BYTES,
  SUPPORTED_KIND_SPECS,
  type BundleDocument,
  type DesktopOnlyGroup,
  type KindSpec,
  type ParsedBundle,
  type SetupBundle,
  type SupportedBundleItem,
  type SupportedDocumentKind,
  type UnimportedEntry,
  type VerificationDocumentHash,
} from "./types";

const SPEC_BY_DOCUMENT_KIND = new Map<SupportedDocumentKind, KindSpec>(
  SUPPORTED_KIND_SPECS.map((spec) => [spec.documentKind, spec]),
);

const SPEC_BY_WIRE_KIND = new Map<string, KindSpec>(
  SUPPORTED_KIND_SPECS.map((spec) => [spec.wireKind, spec]),
);

const DESKTOP_ONLY_LABELS: Readonly<Record<string, string>> = {
  accumulate_rule: "모으기 규칙",
  accumulate_rules: "모으기 규칙",
  auto_order: "자동감시 규칙",
  auto_orders: "자동감시 규칙",
  auto_order_rule: "자동감시 규칙",
  auto_order_rules: "자동감시 규칙",
  order_command: "주문 명령",
  order_commands: "주문 명령",
  order_journal: "주문 명령",
};

const JOURNAL_MONTH_ID_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

const JOURNAL_ENTRY_ALLOWED_KEYS = new Set(["accountRef", "day", "orderNo", "code", "memo", "tags", "chart"]);

function sanitizeJournalChart(raw: unknown): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, unknown> = {};
  if (typeof raw.period === "string" && raw.period.trim() !== "") out.period = raw.period;
  if (Array.isArray(raw.indicators)) {
    const indicators = raw.indicators.filter((x): x is string => typeof x === "string" && x.trim() !== "");
    if (indicators.length > 0) out.indicators = indicators;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeJournalBody(body: Record<string, unknown>): { clean: Record<string, unknown>; stripped: number } {
  let stripped = 0;
  for (const key of Object.keys(body)) {
    if (key !== "entries" && key !== "revision") stripped += 1;
  }
  const rawEntries = Array.isArray(body.entries) ? body.entries : [];
  const entries: Record<string, unknown>[] = [];
  for (const rawEntry of rawEntries) {
    if (!isRecord(rawEntry)) continue;
    for (const key of Object.keys(rawEntry)) {
      if (!JOURNAL_ENTRY_ALLOWED_KEYS.has(key)) stripped += 1;
    }
    if (typeof rawEntry.accountRef !== "string" || typeof rawEntry.day !== "string" || typeof rawEntry.orderNo !== "string") {
      continue;
    }
    const cleanEntry: Record<string, unknown> = {
      accountRef: rawEntry.accountRef,
      day: rawEntry.day,
      orderNo: rawEntry.orderNo,
      memo: typeof rawEntry.memo === "string" ? rawEntry.memo : "",
      tags: Array.isArray(rawEntry.tags) ? rawEntry.tags.filter((x): x is string => typeof x === "string") : [],
    };
    if (typeof rawEntry.code === "string" && rawEntry.code !== "") cleanEntry.code = rawEntry.code;
    const chart = sanitizeJournalChart(rawEntry.chart);
    if (chart !== undefined) cleanEntry.chart = chart;
    entries.push(cleanEntry);
  }
  return { clean: { entries }, stripped };
}

export function specForDocumentKind(kind: SupportedDocumentKind): KindSpec {
  const spec = SPEC_BY_DOCUMENT_KIND.get(kind);
  if (spec === undefined) throw new Error(`알 수 없는 문서 종류입니다: ${kind}`);
  return spec;
}

function stripRevision(body: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key !== "revision") result[key] = value;
  }
  return result;
}

export function bodyWithRevision(body: Record<string, unknown>, revision: number): Record<string, unknown> {
  return { ...body, revision };
}

function normalizedRevision(value: unknown, fallback: number): number {
  const rev = revisionOf(value);
  if (Number.isFinite(rev) && rev >= 0) return Math.floor(rev);
  return Math.max(0, Math.floor(fallback));
}

const KINDS_WITH_UPDATED_AT = new Set<SupportedDocumentKind>(["layouts", "drawings", "strategies", "similar_patterns"]);

function withUpdatedAtIfNeeded(kind: SupportedDocumentKind, body: Record<string, unknown>, updatedAtMs: number): Record<string, unknown> {
  if (!KINDS_WITH_UPDATED_AT.has(kind)) return body;
  if (typeof body.updatedAt === "number" && Number.isFinite(body.updatedAt)) return body;
  return { ...body, updatedAt: Math.max(0, Math.floor(updatedAtMs / 1000)) };
}

export function documentsToBundle(byKind: ReadonlyMap<SupportedDocumentKind, readonly StoredDocument[]>): SetupBundle {
  const documents: BundleDocument[] = [];
  for (const spec of SUPPORTED_KIND_SPECS) {
    const stored = [...(byKind.get(spec.documentKind) ?? [])]
      .filter((doc) => !doc.deleted && isRecord(doc.body))
      .sort((a, b) => a.id.localeCompare(b.id));
    if (spec.documentKind === "drawings") {
      const drawingEntries: BundleDocument[] = [];
      for (const doc of stored) {
        const items = itemsOf(doc);
        for (const [itemId, rawItem] of Object.entries(items)) {
          if (!isRecord(rawItem)) continue;
          const revision = normalizedRevision(rawItem, doc.version);
          const clean = withUpdatedAtIfNeeded("drawings", stripRevision(rawItem), doc.updatedAtMs);
          if (typeof clean.symbol !== "string" || clean.symbol === "") clean.symbol = doc.id;
          if (typeof clean.id !== "string" || clean.id === "") clean.id = itemId;
          drawingEntries.push({
            kind: spec.wireKind,
            id: itemId,
            revision,
            deleted: false,
            body: clean,
          });
        }
      }
      drawingEntries.sort((a, b) => a.id.localeCompare(b.id));
      documents.push(...drawingEntries);
      continue;
    }
    for (const doc of stored) {
      if (!isRecord(doc.body)) continue;
      const revision = normalizedRevision(doc.body, doc.version);
      documents.push({
        kind: spec.wireKind,
        id: spec.singleton ? SINGLETON_ID : doc.id,
        revision,
        deleted: false,
        body: withUpdatedAtIfNeeded(spec.documentKind, stripRevision(doc.body), doc.updatedAtMs),
      });
    }
  }
  return { version: BUNDLE_FORMAT_VERSION, documents };
}

export function parseBundleText(rawText: string): ParsedBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new BundleError("format", "형식 오류: JSON 파일이 올바르지 않습니다");
  }
  if (!isRecord(parsed)) {
    throw new BundleError("format", "형식 오류: 묶음 최상위는 객체여야 합니다");
  }
  const { version, documents } = parsed;
  if (typeof version !== "number" || !Number.isInteger(version) || version !== BUNDLE_FORMAT_VERSION) {
    throw new BundleError("format", `형식 오류: 지원하지 않는 묶음 버전입니다 (${String(version)})`);
  }
  if (!Array.isArray(documents)) {
    throw new BundleError("format", "형식 오류: documents 목록이 없습니다");
  }

  const unimported: UnimportedEntry[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (key !== "version" && key !== "documents") {
      unimported.push({ label: key, reason: "알 수 없는 묶음 칸", count: 1, raw: value });
    }
  }

  const items: SupportedBundleItem[] = [];
  const seenItemKeys = new Set<string>();
  const desktopCounts = new Map<string, number>();
  const unknownByKind = new Map<string, unknown[]>();
  const deletedDocs: unknown[] = [];
  let strippedJournalMarketFields = 0;

  for (const entry of documents) {
    if (!isRecord(entry) || typeof entry.kind !== "string" || typeof entry.id !== "string") {
      throw new BundleError("format", "형식 오류: 문서 항목의 kind 또는 id가 올바르지 않습니다");
    }
    if (typeof entry.revision !== "number" || !Number.isFinite(entry.revision) || entry.revision < 0) {
      throw new BundleError("format", `형식 오류: 문서 ${entry.kind}/${entry.id}의 revision이 올바르지 않습니다`);
    }
    if (typeof entry.deleted !== "boolean") {
      throw new BundleError("format", `형식 오류: 문서 ${entry.kind}/${entry.id}의 deleted 값이 올바르지 않습니다`);
    }
    if (entry.deleted) {
      deletedDocs.push(entry);
      continue;
    }

    if (Object.hasOwn(DESKTOP_ONLY_LABELS, entry.kind)) {
      desktopCounts.set(entry.kind, (desktopCounts.get(entry.kind) ?? 0) + 1);
      continue;
    }

    const resolvedWireKind = entry.kind === "entry_context" || entry.kind === "entry_contexts" ? "journal" : entry.kind;
    const spec = SPEC_BY_WIRE_KIND.get(resolvedWireKind);
    if (spec === undefined) {
      const bucket = unknownByKind.get(entry.kind) ?? [];
      bucket.push(entry);
      unknownByKind.set(entry.kind, bucket);
      continue;
    }

    if (!isRecord(entry.body)) {
      throw new BundleError("format", `형식 오류: 문서 ${entry.kind}/${entry.id}의 본문이 객체가 아닙니다`);
    }
    if (spec.singleton && entry.id !== SINGLETON_ID) {
      throw new BundleError("format", `형식 오류: 문서 ${entry.kind}의 id는 "${SINGLETON_ID}"여야 합니다`);
    }
    const dedupKey = `${spec.documentKind}\u001f${entry.id}`;
    if (seenItemKeys.has(dedupKey)) {
      throw new BundleError("format", `형식 오류: 문서 ${entry.kind}/${entry.id}가 중복되었습니다`);
    }
    seenItemKeys.add(dedupKey);
    if (spec.documentKind === "drawings" && (typeof entry.body.symbol !== "string" || entry.body.symbol.trim() === "")) {
      throw new BundleError("format", `형식 오류: 그리기 문서 ${entry.id}에 종목 코드가 없습니다`);
    }
    if (spec.documentKind === "journal") {
      if (!JOURNAL_MONTH_ID_PATTERN.test(entry.id)) {
        throw new BundleError("format", `형식 오류: 일지 문서 id는 YYYY-MM 형식이어야 합니다 (${entry.id})`);
      }
      const { clean, stripped } = sanitizeJournalBody(entry.body);
      strippedJournalMarketFields += stripped;
      items.push({
        documentKind: spec.documentKind,
        wireKind: spec.wireKind,
        id: entry.id,
        revision: Math.floor(entry.revision),
        body: clean,
      });
      continue;
    }
    items.push({
      documentKind: spec.documentKind,
      wireKind: spec.wireKind,
      id: entry.id,
      revision: Math.floor(entry.revision),
      body: entry.body,
    });
  }

  const desktopOnly: DesktopOnlyGroup[] = [...desktopCounts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([wireKind, count]) => ({
      wireKind,
      label: DESKTOP_ONLY_LABELS[wireKind] ?? wireKind,
      count,
      message: DESKTOP_ONLY_MESSAGE,
    }));

  for (const [wireKind, entries] of [...unknownByKind.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    unimported.push({ label: wireKind, reason: "지원하지 않는 문서 종류", count: entries.length, raw: entries });
  }
  if (deletedDocs.length > 0) {
    unimported.push({ label: "deleted", reason: "삭제 표시 문서", count: deletedDocs.length, raw: deletedDocs });
  }

  return { version, items, desktopOnly, unimported, strippedJournalMarketFields };
}

function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function gunzipText(bytes: Uint8Array, maxBytes: number): Promise<string> {
  if (typeof DecompressionStream === "undefined") {
    throw new BundleError("format", "형식 오류: 이 브라우저에서 압축 파일을 풀 수 없습니다");
  }
  const source = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer]);
  const stream = source.stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new BundleError("size_limit", `크기 초과: 압축을 푼 묶음이 ${Math.floor(maxBytes / (1024 * 1024))}MB를 넘습니다`);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function readBundleFile(file: Blob, maxBytes = MAX_BUNDLE_BYTES): Promise<ParsedBundle> {
  if (file.size > maxBytes) {
    throw new BundleError("size_limit", `크기 초과: 묶음 파일은 ${Math.floor(maxBytes / (1024 * 1024))}MB를 넘을 수 없습니다`);
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const text = isGzipBytes(bytes) ? await gunzipText(bytes, maxBytes) : new TextDecoder().decode(bytes);
  return parseBundleText(text);
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalJson(entryValue)}`).join(",")}}`;
}

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

const yieldMainThread = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export interface HashableDocument {
  readonly kind: SupportedDocumentKind;
  readonly id: string;
  readonly body: unknown;
}

export async function hashDocuments(documents: readonly HashableDocument[]): Promise<VerificationDocumentHash[]> {
  const sorted = [...documents].sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  const hashes: VerificationDocumentHash[] = [];
  let sliceStart = performance.now();
  for (const doc of sorted) {
    if (performance.now() - sliceStart >= 16) {
      await yieldMainThread();
      sliceStart = performance.now();
    }
    const sha256 = await sha256Hex(canonicalJson(doc.body));
    hashes.push({ kind: doc.kind, id: doc.id, sha256 });
  }
  return hashes;
}
