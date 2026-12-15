import type { ApiErrorCode } from "../src/api/generated/ApiErrorCode.ts";
import type { BarField } from "../src/api/generated/BarField.ts";
import type { Condition } from "../src/api/generated/Condition.ts";
import type { ExcludeKind } from "../src/api/generated/ExcludeKind.ts";
import type { HeatmapTheme } from "../src/api/generated/HeatmapTheme.ts";
import type { HeatmapThemes } from "../src/api/generated/HeatmapThemes.ts";
import type { Layout } from "../src/api/generated/Layout.ts";
import type { LayoutInput } from "../src/api/generated/LayoutInput.ts";
import type { LayoutSummary } from "../src/api/generated/LayoutSummary.ts";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow.ts";
import type { Screen } from "../src/api/generated/Screen.ts";
import type { Screens } from "../src/api/generated/Screens.ts";
import type { ScreenPeriod } from "../src/api/generated/ScreenPeriod.ts";
import type { ScreenRankBy } from "../src/api/generated/ScreenRankBy.ts";
import type { Watchlist } from "../src/api/generated/Watchlist.ts";
import type { Watchlists } from "../src/api/generated/Watchlists.ts";

export const PAYLOAD_LIMIT_BYTES = 64 * 1024;
const SCREENS_LIMIT_BYTES = 2 * PAYLOAD_LIMIT_BYTES;
export const DEFAULT_LAYOUT_ID = "01900000-0000-7000-8000-000000000001";
export const FIRST_WATCHLIST_ID = "01900000-0000-7000-8000-000000000002";
const MAX_WATCHLISTS = 20;
const MAX_WATCHLIST_NAME = 20;
const MAX_SCREENS = 50;
const MAX_SCREEN_NAME = 40;
const MAX_SCREEN_CONDITIONS = 10;
const MAX_SCREEN_ID_BYTES = 64;
const MAX_U32 = 4_294_967_295;
const BAR_FIELDS: readonly string[] = ["open", "high", "low", "close", "volume", "traded_value"] satisfies BarField[];
const MARKETS: readonly string[] = ["kospi", "kosdaq"];
const EXCLUDE_KINDS: readonly string[] = [
  "etf",
  "preferred",
  "reit",
  "spac",
  "managed",
  "investment_caution_alert",
  "investment_warning",
  "investment_danger",
  "investment_caution",
  "short_term_overheated",
  "trading_halted",
  "etn",
  "infrastructure",
  "mutual_fund",
] satisfies ExcludeKind[];
const MAX_WINDOWS = 12;
const MAX_CHART_WINDOWS = 8;
const WINDOW_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const fail = (status: number, code: ApiErrorCode, message: string): Reply => ({ status, body: { error: { code, message } } });
const bytes = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length;
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isRevision = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x);
const isWatchlist = (x: unknown): x is Watchlist =>
  isObject(x) && typeof x.id === "string" && typeof x.name === "string" && Array.isArray(x.symbols) && x.symbols.every((s) => typeof s === "string");
const stale = (stored: number) => fail(409, "stale_revision", `더 새 편집(revision ${stored})이 이미 저장돼 있습니다`);
const MAX_MICRO_DAYS = 60;
const isU32 = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= MAX_U32;
const isFiniteBound = (x: unknown): x is number | null => x === null || (typeof x === "number" && Number.isFinite(x));
const isValidBounds = (min: unknown, max: unknown): boolean =>
  isFiniteBound(min) && isFiniteBound(max) && (min !== null || max !== null) && (min === null || max === null || min <= max);
const isMicroDays = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 1 && x <= MAX_MICRO_DAYS;
const isMicroCondition = (x: Record<string, unknown>): boolean => {
  if (x.kind === "program_net_buy" || x.kind === "whale_net_buy") {
    return isMicroDays(x.days) && isValidBounds(x.minMillionWon, x.maxMillionWon);
  }
  if (x.kind === "vi_triggered") {
    return isMicroDays(x.days) && isU32(x.minCount) && x.minCount >= 1;
  }
  return false;
};
const CONDITION_KINDS: readonly string[] = [
  "new_high",
  "new_low",
  "value_range",
  "change",
  "near_extreme",
  "surge",
  "volume_percent",
  "volume_pivot_breakout",
  "ma_position",
  "ma_alignment",
  "ma_cross",
  "rsi",
  "macd",
  "stochastic",
  "bollinger",
  "ichimoku",
  "market_cap",
  "program_net_buy",
  "whale_net_buy",
  "vi_triggered",
  "rank",
] satisfies Condition["kind"][];
const RANK_BYS: readonly string[] = ["traded_value", "volume", "gain", "loss"] satisfies ScreenRankBy[];
const SCREEN_PERIODS: readonly string[] = ["D", "W", "M"] satisfies ScreenPeriod[];
const isRecordKind = (kind: unknown) => kind === "new_high" || kind === "new_low";
const isCondition = (x: unknown): x is Condition => {
  if (!isObject(x) || typeof x.kind !== "string" || !CONDITION_KINDS.includes(x.kind)) return false;
  if (x.kind === "market_cap") return true;
  if (x.kind === "rank") return RANK_BYS.includes(x.by as string) && isU32(x.within) && x.within >= 1;
  if (x.kind === "program_net_buy" || x.kind === "whale_net_buy" || x.kind === "vi_triggered") {
    return isMicroCondition(x);
  }
  if (
    typeof x.period !== "string" ||
    !SCREEN_PERIODS.includes(x.period) ||
    typeof x.recentBars !== "number" ||
    !Number.isInteger(x.recentBars) ||
    x.recentBars < 1 ||
    x.recentBars > 4_294_967_296 ||
    "barRange" in x ||
    "m" in x
  ) {
    return false;
  }
  if (x.kind === "volume_percent") {
    return typeof x.minPct === "number" && Number.isFinite(x.minPct) && x.minPct > 0;
  }
  if (x.kind === "volume_pivot_breakout") {
    return isU32(x.n) && x.n >= 1;
  }
  return !isRecordKind(x.kind) || (typeof x.field === "string" && BAR_FIELDS.includes(x.field) && isU32(x.n));
};
const MAX_HEATMAP_THEME_NAME = 40;
const MAX_HEATMAP_THEME_SYMBOLS = 60;

const isHeatmapTheme = (x: unknown): x is HeatmapTheme =>
  isObject(x) && typeof x.id === "string" && x.id !== "" && typeof x.name === "string" && Array.isArray(x.symbols) && x.symbols.every((c) => typeof c === "string");

export const isScreen = (x: unknown): x is Screen =>
  isObject(x) &&
  typeof x.id === "string" &&
  typeof x.name === "string" &&
  Array.isArray(x.markets) &&
  x.markets.every((m) => typeof m === "string" && MARKETS.includes(m)) &&
  Array.isArray(x.exclude) &&
  x.exclude.every((k) => typeof k === "string" && EXCLUDE_KINDS.includes(k)) &&
  Array.isArray(x.conditions) &&
  x.conditions.every(isCondition);

function screensProblem(screens: readonly Screen[]): string | null {
  if (screens.length > MAX_SCREENS) return `조건식은 ${MAX_SCREENS}개까지 저장할 수 있습니다: ${screens.length}개`;
  const ids = new Set<string>();
  for (const s of screens) {
    const idBytes = new TextEncoder().encode(s.id).length;
    if (idBytes === 0 || idBytes > MAX_SCREEN_ID_BYTES || ids.has(s.id)) return `조건식 id가 비었거나 길거나 겹칩니다: ${s.id}`;
    ids.add(s.id);
    const nameChars = [...s.name.trim()].length;
    if (nameChars < 1 || nameChars > MAX_SCREEN_NAME) return `조건식 이름은 공백을 빼고 1~${MAX_SCREEN_NAME}자여야 합니다: ${JSON.stringify(s.name)}`;
    if (s.conditions.length > MAX_SCREEN_CONDITIONS) return `조건식 ${s.name}의 조건은 0~${MAX_SCREEN_CONDITIONS}줄이어야 합니다: ${s.conditions.length}줄`;
    if (new Set(s.markets).size !== s.markets.length) return `조건식 ${s.name}의 시장 목록에 같은 것이 두 번 있습니다`;
    if (new Set(s.exclude).size !== s.exclude.length) return `조건식 ${s.name}의 제외 목록에 같은 것이 두 번 있습니다`;
  }
  return null;
}

function layoutWindowsError(windows: LayoutWindow[]): string | null {
  if (windows.length < 1 || windows.length > MAX_WINDOWS) return `창은 1~${MAX_WINDOWS}개여야 합니다: ${windows.length}개`;
  const ids = windows.map((w) => w.id);
  if (!ids.every((id) => WINDOW_ID.test(id))) return "창 id는 1~64바이트의 A-Za-z0-9_-여야 합니다";
  if (new Set(ids).size !== ids.length) return "창 id가 겹칩니다";
  const charts = windows.filter((w) => w.kind === "chart").length;
  if (charts < 1 || charts > MAX_CHART_WINDOWS) return `차트 창은 1~${MAX_CHART_WINDOWS}개여야 합니다: ${charts}개`;
  const others = windows.filter((w) => w.kind !== "chart").map((w) => w.kind);
  if (new Set(others).size !== others.length) return "차트가 아닌 창은 종류마다 하나만 둘 수 있습니다";
  return null;
}

export function createUserData(seedWatchlist: string[], seedScreens: Screen[], nowSec: () => number = () => Math.floor(Date.now() / 1000)) {
  const layouts = new Map<string, Layout>([
    [
      DEFAULT_LAYOUT_ID,
      {
        id: DEFAULT_LAYOUT_ID,
        name: "기본",
        sync: { crosshair: true, scroll: true, crosshairScope: "all" },
        windows: [
          {
            id: "cell-0",
            link: null,
            kind: "chart",
            symbol: "IDX:001",
            venue: null,
            period: "D",
            chartSettings: { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] },
          },
          { id: "watchlist", link: null, kind: "watchlist" },
          { id: "screener", link: null, kind: "screener" },
        ],
        placement: {},
        updatedAt: 0,
        revision: 0,
      },
    ],
  ]);
  let uiState: Record<string, unknown> = { lastLayoutId: DEFAULT_LAYOUT_ID, theme: "dark", revision: 0 };
  let heatmapThemes: HeatmapThemes = {
    themes: [
      { id: "dev-chips", name: "반도체", symbols: seedWatchlist.filter((code) => code === "005930" || code === "000660") },
      { id: "dev-battery", name: "2차전지", symbols: seedWatchlist.filter((code) => code === "373220") },
      { id: "dev-internet", name: "인터넷", symbols: seedWatchlist.filter((code) => code === "035420") },
    ],
    revision: 0,
  };
  let watchlists: Watchlists = { lists: [{ id: FIRST_WATCHLIST_ID, name: "기본", symbols: [...seedWatchlist], groups: [] }], revision: 0 };
  let screens: Screens = { screens: seedScreens, revision: 0 };

  return {
    listLayouts: (): Reply =>
      ok([...layouts.values()].map(({ id, name, updatedAt }): LayoutSummary => ({ id, name, updatedAt }))),
    getLayout: (id: string): Reply => {
      const l = layouts.get(id);
      return l ? ok(l) : fail(404, "not_found", `레이아웃 ${id}이 없습니다`);
    },
    putLayout: (id: string, body: unknown): Reply => {
      if (!isObject(body) || !Array.isArray(body.windows) || !isObject(body.placement)) return fail(400, "bad_request", "레이아웃 본문이 아닙니다");
      const input = body as LayoutInput;
      if (input.id !== id) return fail(400, "bad_request", "주소의 id와 본문의 id가 다릅니다");
      if (!isRevision(input.revision)) return fail(400, "bad_request", "revision이 없습니다");
      if (typeof input.name !== "string" || [...input.name.trim()].length < 1 || [...input.name.trim()].length > 20) return fail(400, "bad_request", "레이아웃 이름은 1~20자여야 합니다");
      if ([...layouts.values()].some((layout) => layout.id !== id && layout.name === input.name.trim())) return fail(409, "conflict", "같은 이름의 레이아웃이 있습니다");
      const windowError = layoutWindowsError(input.windows);
      if (windowError) return fail(400, "bad_request", windowError);
      if (bytes(input.placement) > PAYLOAD_LIMIT_BYTES) return fail(413, "payload_too_large", "배치가 64KB를 넘습니다");
      for (const w of input.windows) {
        if (w.kind !== "chart") continue;
        if (bytes(w.chartSettings) > PAYLOAD_LIMIT_BYTES) return fail(413, "payload_too_large", "차트 설정이 64KB를 넘습니다");
        if (w.symbol.startsWith("IDX:") !== (w.venue === null)) return fail(400, "bad_request", "지수에는 거래소가 없고, 주식에는 있어야 합니다");
      }
      const stored = layouts.get(id);
      if (stored && input.revision <= stored.revision) return stale(stored.revision);
      const saved: Layout = { ...input, updatedAt: nowSec() };
      layouts.set(id, saved);
      return ok(saved);
    },
    deleteLayout: (id: string): Reply => {
      if (!layouts.delete(id)) return fail(404, "not_found", "레이아웃이 없습니다");
      return ok(null);
    },
    getUiState: (): Reply => ok(uiState),
    putUiState: (body: unknown): Reply => {
      if (!isObject(body)) return fail(400, "bad_request", "UiState는 객체여야 합니다");
      if (bytes(body) > PAYLOAD_LIMIT_BYTES) return fail(413, "payload_too_large", "UiState가 64KB를 넘습니다");
      if (!isRevision(body.revision)) return fail(400, "bad_request", "revision이 없습니다");
      if (body.revision <= (uiState.revision as number)) return stale(uiState.revision as number);
      uiState = body;
      return ok(uiState);
    },
    getWatchlists: (): Reply => ok(watchlists),
    getHeatmapThemes: (): HeatmapThemes => heatmapThemes,
    putHeatmapThemes: (body: unknown): Reply => {
      if (!isObject(body) || !Array.isArray(body.themes) || !body.themes.every(isHeatmapTheme)) return fail(400, "bad_request", "테마 본문이 아닙니다");
      const themes = body.themes as HeatmapTheme[];
      if (new Set(themes.map((t) => t.id)).size !== themes.length) return fail(400, "bad_request", "테마 id가 겹칩니다");
      if (new Set(themes.map((t) => t.name)).size !== themes.length) return fail(400, "bad_request", "같은 이름의 테마가 두 개 있습니다");
      if (themes.some((t) => t.name.trim() !== t.name || t.name === "" || [...t.name].length > MAX_HEATMAP_THEME_NAME)) return fail(400, "bad_request", "테마 이름이 틀렸습니다");
      if (themes.some((t) => t.symbols.length > MAX_HEATMAP_THEME_SYMBOLS || new Set(t.symbols).size !== t.symbols.length || t.symbols.some((c) => c.startsWith("IDX:")))) return fail(400, "bad_request", "테마 종목이 틀렸습니다");
      if (!isRevision(body.revision)) return fail(400, "bad_request", "revision이 없습니다");
      if (body.revision <= heatmapThemes.revision) return stale(heatmapThemes.revision);
      heatmapThemes = { themes, revision: body.revision };
      return ok(heatmapThemes);
    },
    getScreens: (): Reply => ok(screens),
    putScreens: (body: unknown): Reply => {
      if (bytes(body) > SCREENS_LIMIT_BYTES) return fail(413, "payload_too_large", "조건식 본문이 128KB를 넘습니다");
      if (!isObject(body) || !Array.isArray(body.screens) || !body.screens.every(isScreen)) return fail(400, "bad_request", "조건식 본문의 JSON이 틀렸습니다");
      if (!isRevision(body.revision)) return fail(400, "bad_request", "revision이 없습니다");
      const problem = screensProblem(body.screens);
      if (problem) return fail(400, "bad_request", problem);
      if (body.revision <= screens.revision) return stale(screens.revision);
      screens = { screens: body.screens, revision: body.revision };
      return ok(screens);
    },
    putWatchlists: (body: unknown): Reply => {
      if (!isObject(body) || !Array.isArray(body.lists) || !body.lists.every(isWatchlist)) return fail(400, "bad_request", "관심종목 본문이 아닙니다");
      if (bytes(body) > PAYLOAD_LIMIT_BYTES) return fail(413, "payload_too_large", "관심종목이 64KB를 넘습니다");
      const lists = body.lists as Watchlist[];
      if (lists.length === 0 || lists.length > MAX_WATCHLISTS) return fail(400, "bad_request", "관심종목 목록은 1~20개여야 합니다");
      if (new Set(lists.map((l) => l.id)).size !== lists.length) return fail(400, "bad_request", "목록 id가 겹칩니다");
      if (new Set(lists.map((l) => l.name)).size !== lists.length) return fail(400, "bad_request", "같은 이름의 목록이 두 개 있습니다");
      for (const l of lists) {
        if (l.name.trim() !== l.name || l.name === "" || [...l.name].length > MAX_WATCHLIST_NAME) return fail(400, "bad_request", "목록 이름이 틀렸습니다");
        if (new Set(l.symbols).size !== l.symbols.length) return fail(400, "bad_request", "관심종목에 같은 종목이 두 번 있습니다");
      }
      if (!isRevision(body.revision)) return fail(400, "bad_request", "revision이 없습니다");
      if (body.revision <= watchlists.revision) return stale(watchlists.revision);
      watchlists = { lists, revision: body.revision };
      return ok(watchlists);
    },
  };
}
