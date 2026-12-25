import type { DocumentKind } from "../../api/generated/contract/DocumentKind";
import type { StoredDocument } from "../../api/generated/contract/StoredDocument";

export const BUNDLE_FORMAT_VERSION = 1;
export const MAX_DOCUMENT_BYTES = 1024 * 1024;
export const WRITE_INTERVAL_MS = 200;
export const MAX_RETRY_ATTEMPTS = 5;

export const DESKTOP_ONLY_MESSAGE = "이 화면에서는 가져오지 않습니다. 데스크톱 앱에서 가져오세요";
export const BUNDLE_IMPORT_TITLE = "셋업 가져오기";

export const MARKET_VALUES_RECOMPUTED_MESSAGE = "시세 값은 다시 계산됩니다";

export type SupportedDocumentKind = DocumentKind;

export type BundleWireKind =
  | "watchlists"
  | "screens"
  | "ui_state"
  | "layout"
  | "drawing"
  | "heatmap_themes"
  | "similar_pattern"
  | "strategy"
  | "custom_indicator"
  | "journal";

export interface KindSpec {
  readonly documentKind: SupportedDocumentKind;
  readonly wireKind: BundleWireKind;
  readonly label: string;
  readonly singleton: boolean;
}

export const SUPPORTED_KIND_SPECS: readonly KindSpec[] = [
  { documentKind: "watchlists", wireKind: "watchlists", label: "관심종목", singleton: true },
  { documentKind: "screens", wireKind: "screens", label: "조건식", singleton: true },
  { documentKind: "settings", wireKind: "ui_state", label: "화면 상태", singleton: true },
  { documentKind: "heatmap_themes", wireKind: "heatmap_themes", label: "히트맵 테마", singleton: true },
  { documentKind: "layouts", wireKind: "layout", label: "레이아웃", singleton: false },
  { documentKind: "drawings", wireKind: "drawing", label: "그리기", singleton: false },
  { documentKind: "strategies", wireKind: "strategy", label: "전략", singleton: false },
  { documentKind: "similar_patterns", wireKind: "similar_pattern", label: "유사 패턴", singleton: false },
  { documentKind: "custom_indicators", wireKind: "custom_indicator", label: "내 지표", singleton: false },
  { documentKind: "journal", wireKind: "journal", label: "매매 복기 메모", singleton: false },
] as const;

export const MAX_BUNDLE_BYTES = MAX_DOCUMENT_BYTES * SUPPORTED_KIND_SPECS.length;

export type OverlapPolicy = "skip" | "overwrite";

export type OverlapPolicies = Record<SupportedDocumentKind, OverlapPolicy>;

export interface BundleDocument {
  readonly kind: string;
  readonly id: string;
  readonly revision: number;
  readonly deleted: boolean;
  readonly body?: Record<string, unknown>;
}

export interface SetupBundle {
  readonly version: number;
  readonly documents: readonly BundleDocument[];
}

export interface SupportedBundleItem {
  readonly documentKind: SupportedDocumentKind;
  readonly wireKind: BundleWireKind;
  readonly id: string;
  readonly revision: number;
  readonly body: Record<string, unknown>;
}

export interface DesktopOnlyGroup {
  readonly wireKind: string;
  readonly label: string;
  readonly count: number;
  readonly message: string;
}

export interface UnimportedEntry {
  readonly label: string;
  readonly reason: string;
  readonly count: number;
  readonly raw: unknown;
}

export interface ParsedBundle {
  readonly version: number;
  readonly items: readonly SupportedBundleItem[];
  readonly desktopOnly: readonly DesktopOnlyGroup[];
  readonly unimported: readonly UnimportedEntry[];
  readonly strippedJournalMarketFields: number;
}

export interface ExistingDocumentSnapshot {
  readonly byKind: ReadonlyMap<SupportedDocumentKind, ReadonlyMap<string, StoredDocument>>;
}

export interface KindPreview {
  readonly documentKind: SupportedDocumentKind;
  readonly label: string;
  readonly incomingCount: number;
  readonly overlapCount: number;
}

export interface ImportPreview {
  readonly parsed: ParsedBundle;
  readonly existing: ExistingDocumentSnapshot;
  readonly kinds: readonly KindPreview[];
  readonly desktopOnly: readonly DesktopOnlyGroup[];
  readonly unimported: readonly UnimportedEntry[];
  readonly strippedJournalMarketFields: number;
}

export interface KindImportOutcome {
  readonly documentKind: SupportedDocumentKind;
  readonly label: string;
  readonly written: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface ImportFailureItem {
  readonly documentKind: SupportedDocumentKind;
  readonly id: string;
  readonly reason: string;
}

export interface VerificationDocumentHash {
  readonly kind: SupportedDocumentKind;
  readonly id: string;
  readonly sha256: string;
}

export interface VerificationKindSummary {
  readonly count: number;
  readonly written: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface VerificationReport {
  readonly version: number;
  readonly summary: Readonly<Record<string, VerificationKindSummary>>;
  readonly documents: readonly VerificationDocumentHash[];
}

export interface ImportResult {
  readonly outcomes: readonly KindImportOutcome[];
  readonly failures: readonly ImportFailureItem[];
  readonly desktopOnly: readonly DesktopOnlyGroup[];
  readonly unimported: readonly UnimportedEntry[];
  readonly strippedJournalMarketFields: number;
  readonly verification: VerificationReport;
}

export interface ExportResult {
  readonly bundle: SetupBundle;
  readonly verification: VerificationReport;
}

export class BundleError extends Error {
  constructor(
    readonly kind: "size_limit" | "format" | "network" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "BundleError";
  }
}
