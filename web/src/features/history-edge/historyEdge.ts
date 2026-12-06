export type HistoryAbsenceKind = "day_not_collected" | "symbol_not_collected" | "empty";

export const HISTORY_EDGE_TITLE = {
  beforeEarliest: "이 날짜 이전 자료는 없습니다",
  missingDay: "이 날은 자료가 없습니다",
  noSymbolData: "이 종목은 자료가 없습니다",
} as const;

export type HistoryEdge =
  | {
      readonly kind: "before_earliest";
      readonly title: typeof HISTORY_EDGE_TITLE.beforeEarliest;
      readonly detail: string;
    }
  | {
      readonly kind: "missing_day";
      readonly title: typeof HISTORY_EDGE_TITLE.missingDay;
      readonly detail: null;
    }
  | {
      readonly kind: "no_symbol_data";
      readonly title: typeof HISTORY_EDGE_TITLE.noSymbolData;
      readonly detail: null;
    };

export type HistoryEdgeInput =
  | {
      readonly requestedDate: string | null;
      readonly availableDays?: readonly string[] | null;
      readonly absence: HistoryAbsenceKind;
      readonly today: string;
    }
  | {
      readonly requestedDate?: undefined;
      readonly availableDays?: readonly string[] | null;
      readonly absence: HistoryAbsenceKind;
      readonly today?: string | null;
    };

export interface HistoryEdgeNotice {
  readonly edge: HistoryEdge;
  readonly reason: string;
}

interface ParsedCalendarDay {
  readonly raw: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly compact: string;
}

const CALENDAR_DAY_RE = /^(\d{4})(?:(\d{2})(\d{2})|-(\d{2})-(\d{2}))$/;

const pad2 = (value: number): string => String(value).padStart(2, "0");

function parseCalendarDay(raw: string | null | undefined): ParsedCalendarDay | null {
  if (raw === null || raw === undefined) return null;
  const match = CALENDAR_DAY_RE.exec(raw.trim());
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2] ?? match[4]);
  const day = Number(match[3] ?? match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day
  ) {
    return null;
  }
  return {
    raw: raw.trim(),
    year,
    month,
    day,
    compact: `${String(year).padStart(4, "0")}${pad2(month)}${pad2(day)}`,
  };
}

function formatDayShortLabel(day: string, referenceDate?: string | null): string {
  const parsed = parseCalendarDay(day);
  if (parsed === null) return day;
  const reference = parseCalendarDay(referenceDate);
  const mmdd = `${pad2(parsed.month)}/${pad2(parsed.day)}`;
  if (reference !== null && reference.year !== parsed.year) {
    return `${String(parsed.year).padStart(4, "0")}/${mmdd}`;
  }
  return mmdd;
}

export function formatHistoryStart(earliestDay: string, referenceDate?: string | null): string {
  return `${formatDayShortLabel(earliestDay, referenceDate)}부터 있습니다`;
}

export function formatHistoryEdgeLine(edge: HistoryEdge): string {
  return edge.detail !== null ? `${edge.title} · ${edge.detail}` : edge.title;
}

function earliestCalendarDay(availableDays: readonly string[] | null | undefined): ParsedCalendarDay | null {
  if (availableDays === undefined || availableDays === null) return null;
  let earliest: ParsedCalendarDay | null = null;
  for (const candidate of availableDays) {
    const parsed = parseCalendarDay(candidate);
    if (parsed !== null && (earliest === null || parsed.compact < earliest.compact)) {
      earliest = parsed;
    }
  }
  return earliest;
}

export function resolveHistoryEdge(input: HistoryEdgeInput): HistoryEdge {
  const earliest = earliestCalendarDay(input.availableDays);
  const requested = parseCalendarDay(input.requestedDate);

  if (requested !== null && earliest !== null && requested.compact < earliest.compact) {
    return {
      kind: "before_earliest",
      title: HISTORY_EDGE_TITLE.beforeEarliest,
      detail: formatHistoryStart(earliest.raw, input.today),
    };
  }

  if (
    earliest === null
    && (
      input.absence === "symbol_not_collected"
      || (input.absence === "empty" && input.availableDays !== undefined && input.availableDays !== null)
    )
  ) {
    return {
      kind: "no_symbol_data",
      title: HISTORY_EDGE_TITLE.noSymbolData,
      detail: null,
    };
  }

  return {
    kind: "missing_day",
    title: HISTORY_EDGE_TITLE.missingDay,
    detail: null,
  };
}

export function resolveHistoryEdgeNotice(input: HistoryEdgeInput): HistoryEdgeNotice {
  const edge = resolveHistoryEdge(input);
  return { edge, reason: formatHistoryEdgeLine(edge) };
}
