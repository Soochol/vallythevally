// dev 서버 전용 가짜 /api. vite.config.ts가 VITE_FAKE_API=0이 아닐 때만 붙인다(apply: "serve").
// 999999는 어디서나 unknown_symbol이다. 555555(조회실패시험)의 봉은 kiwoom_unavailable,
// 888888(상장폐지시험)은 검색에는 나오지만 봉은 unknown_symbol로 답한다(칸 오류 화면 확인용).
// 005930은 NXT에서 거래되고 005935는 거래되지 않는다(NXT를 주면 400).
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import type { ApiError } from "../src/api/generated/ApiError.ts";
import type { ApiErrorCode } from "../src/api/generated/ApiErrorCode.ts";
import type { BarField } from "../src/api/generated/BarField.ts";
import type { Period } from "../src/api/generated/Period.ts";
import type { Screen } from "../src/api/generated/Screen.ts";
import type { ScreenPeriod } from "../src/api/generated/ScreenPeriod.ts";
import type { Resume } from "../src/api/http.ts";
import { PERIODS } from "../src/lib/symbol.ts";
import { barsPage, findSymbol, publicInfo, quoteOf, resolveVenue, search } from "./fakeMarket.ts";
import { boardOf, FAKE_KIWOOM_CATALOG, kiwoomBoardOf, parseOrder, parseSource } from "./fakeHeatmapBoard.ts";
import { createScreener, parseScenario } from "./fakeScreener.ts";
import { createUserData, type Reply } from "./fakeUserData.ts";

const LATEST_PAGE_DELAY_MS = 800;
const PAST_PAGE_DELAY_MS = 400;
const SCREENER_RUN_DELAY_MS = 600;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SEED_WATCHLIST = ["005930", "000660", "373220", "035420", "005935", "069500", "IDX:001", "IDX:101"];
const newHigh = (period: ScreenPeriod, field: BarField, n: number, m: number) => ({ kind: "new_high", period, recentBars: m, field, n }) as const;
const SEED_SCREENS: Screen[] = [
  { id: "01900000-0000-7000-8000-0000000000a1", name: "고가 200일 신고가", markets: [], exclude: [], conditions: [newHigh("D", "high", 200, 5)] },
  {
    id: "01900000-0000-7000-8000-0000000000a2",
    name: "52주 신고가와 신고거래량",
    markets: [],
    exclude: ["etf", "spac", "managed", "trading_halted"],
    conditions: [newHigh("W", "high", 52, 1), newHigh("W", "volume", 52, 4)],
  },
  { id: "01900000-0000-7000-8000-0000000000a3", name: "종가 12개월 신고가", markets: [], exclude: ["etf", "preferred", "reit", "spac"], conditions: [newHigh("M", "close", 12, 3)] },
  { id: "01900000-0000-7000-8000-0000000000a4", name: "종가 10년 신고가", markets: [], exclude: ["etf"], conditions: [newHigh("D", "close", 2500, 1)] },
  { id: "01900000-0000-7000-8000-0000000000a5", name: "고가 1,000일 신고가", markets: [], exclude: [], conditions: [newHigh("D", "high", 1000, 20)] },
  {
    id: "01900000-0000-7000-8000-0000000000a6",
    name: "코스피 주봉 신고가와 일봉 거래 급증",
    markets: ["kospi"],
    exclude: ["etf"],
    conditions: [
      newHigh("W", "high", 52, 1),
      { kind: "surge", period: "D", recentBars: 3, field: "volume", n: 20, times: 3 },
      { kind: "ma_cross", period: "D", recentBars: 5, method: "sma", fast: 5, slow: 20, direction: "up" },
      { kind: "market_cap", min: 300_000_000_000, max: null },
    ],
  },
];

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}
function fail(res: ServerResponse, status: number, code: ApiErrorCode, message: string, resume: Partial<Resume> = {}) {
  const body: ApiError = { error: { code, message, reason: null, retryAt: null, manualActionRequired: false, ...resume } };
  send(res, status, body);
}

export function fakeApi(screenerScenario: string | undefined): Plugin {
  const scenario = parseScenario(screenerScenario);
  return {
    name: "vv-fake-api",
    apply: "serve",
    configureServer(server) {
      const user = createUserData(SEED_WATCHLIST, SEED_SCREENS);
      const screener = createScreener(scenario);
      const reply = (res: ServerResponse, r: Reply) => send(res, r.status, r.body);
      server.middlewares.use("/api", async (req, res) => {
        const url = new URL(req.url ?? "/", "http://fake");
        const path = url.pathname;
        const method = req.method ?? "GET";
        if (path === "/layouts" && method === "GET") return reply(res, user.listLayouts());
        if (path.startsWith("/layouts/")) {
          const id = decodeURIComponent(path.slice("/layouts/".length));
          if (method === "GET") return reply(res, user.getLayout(id));
          if (method === "PUT") return reply(res, user.putLayout(id, await readJson(req)));
          if (method === "DELETE") return reply(res, user.deleteLayout(id));
        }
        if (path === "/ui-state") {
          if (method === "GET") return reply(res, user.getUiState());
          if (method === "PUT") return reply(res, user.putUiState(await readJson(req)));
        }
        if (path === "/watchlists") {
          if (method === "GET") return reply(res, user.getWatchlists());
          if (method === "PUT") return reply(res, user.putWatchlists(await readJson(req)));
        }
        if (path === "/heatmap/themes") {
          if (method === "GET") return send(res, 200, user.getHeatmapThemes());
          if (method === "PUT") return reply(res, user.putHeatmapThemes(await readJson(req)));
        }
        if (path === "/market-briefs" && method === "GET") return send(res, 200, { date: null, previous: null, next: null, briefs: [] });
        if (path === "/heatmap/leading-sectors" && method === "GET") return send(res, 200, { isToday: false, isShownDay: false, latest: null });
        if (path === "/heatmap/board" && method === "GET") {
          const venue = url.searchParams.get("venue") ?? "combined";
          const order = parseOrder(url.searchParams.get("order"));
          const source = parseSource(url.searchParams.get("source"));
          if ((venue !== "combined" && venue !== "krx" && venue !== "nxt") || order === null || source === null) return fail(res, 400, "bad_request", "venue, order, source가 틀렸습니다");
          const now = Date.now();
          const memberOf = (code: string) => {
            const s = findSymbol(code);
            const q = s && quoteOf(s, now, venue);
            return s && q ? { symbol: code, name: s.name, price: q.price, changeRate: q.changeRate, ...(q.tradedMillionWon === undefined ? {} : { tradedMillionWon: q.tradedMillionWon }) } : null;
          };
          const asOf = Math.floor(now / 1000);
          return send(res, 200, source === "kiwoom" ? kiwoomBoardOf(FAKE_KIWOOM_CATALOG, memberOf, order, asOf) : boardOf(user.getHeatmapThemes(), memberOf, order, asOf, source));
        }
        if (path === "/heatmap/flow" && method === "GET") {
          const used = (url.searchParams.get("symbols") ?? "").split(",").filter(Boolean);
          return send(res, 200, { date: new Date().toISOString().slice(0, 10), bucketMinutes: 5, points: [], used, missing: [], overLimit: [], limit: 60 });
        }
        if (path === "/screens") {
          if (method === "GET") return reply(res, user.getScreens());
          if (method === "PUT") return reply(res, user.putScreens(await readJson(req)));
        }
        if (path === "/screener/status" && method === "GET") return reply(res, screener.status());
        if (path === "/screener/update" && method === "POST") return reply(res, screener.start(await readJson(req)));
        if (path === "/screener/update/cancel" && method === "POST") return reply(res, screener.cancel());
        if (path === "/screener/run" && method === "POST") {
          const body = await readJson(req);
          await sleep(SCREENER_RUN_DELAY_MS);
          return reply(res, screener.run(body));
        }
        if (path === "/screener/live" && method === "POST") {
          const body = await readJson(req);
          await sleep(SCREENER_RUN_DELAY_MS);
          return reply(res, screener.live(body));
        }
        if (path === "/watch/micro" && method === "GET") {
          const codes = (url.searchParams.get("symbols") ?? "").split(",").filter(Boolean);
          if (codes.length > 200) return fail(res, 400, "bad_request", "종목은 한 번에 200개까지입니다");
          const rows = codes
            .filter((code) => !code.startsWith("IDX:") && findSymbol(code))
            .map((code) => {
              const seed = [...code].reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7);
              const program = ((seed % 900) - 350) * 2;
              const whale = (((seed >> 3) % 600) - 240);
              return { symbol: code, programNetMillionWon: program, whaleNetMillionWon: whale };
            });
          return send(res, 200, { state: "ready", rows });
        }
        if (path === "/quotes") {
          const codes = (url.searchParams.get("symbols") ?? "").split(",").filter(Boolean);
          if (codes.length > 200) return fail(res, 400, "bad_request", "종목은 한 번에 200개까지입니다");
          const venue = url.searchParams.get("venue") ?? "combined";
          if (venue !== "combined" && venue !== "krx" && venue !== "nxt") return fail(res, 400, "bad_request", "거래소는 combined, krx, nxt 중 하나입니다");
          const now = Date.now();
          return send(
            res,
            200,
            codes.flatMap((c) => {
              const s = findSymbol(c);
              const q = s && quoteOf(s, now, venue);
              return q ? [q] : [];
            }),
          );
        }
        if (path === "/symbols") return send(res, 200, search(url.searchParams.get("q") ?? ""));
        if (/^\/symbols\/[^/]+\/quote-totals$/.test(path) && method === "GET") {
          const venue = url.searchParams.get("venue") ?? "combined";
          if (venue !== "combined" && venue !== "krx" && venue !== "nxt") return fail(res, 400, "bad_request", "거래소는 combined, krx, nxt 중 하나입니다");
          return send(res, 200, { available: true, venue, days: [], points: [] });
        }
        if (/^\/symbols\/[^/]+\/story$/.test(path)) return send(res, 200, { story: null });
        if (path.startsWith("/symbols/")) {
          const code = decodeURIComponent(path.slice("/symbols/".length));
          const s = findSymbol(code);
          if (!s) return fail(res, 404, "unknown_symbol", `종목 ${code}을 찾을 수 없습니다`);
          return send(res, 200, publicInfo(s));
        }
        if (path === "/bars") {
          const code = url.searchParams.get("symbol") ?? "";
          const period = url.searchParams.get("period") as Period;
          const before = url.searchParams.get("before");
          const limit = Number(url.searchParams.get("limit") ?? 500);
          if (!PERIODS.includes(period) || !(limit >= 1 && limit <= 1000)) {
            return fail(res, 400, "bad_request", "symbol, period, limit(1~1000)을 확인하세요");
          }
          await sleep(before === null ? LATEST_PAGE_DELAY_MS : PAST_PAGE_DELAY_MS);
          const s = findSymbol(code);
          if (!s) return fail(res, 404, "unknown_symbol", `종목 ${code}을 찾을 수 없습니다`);
          if (s.fail === "unknown_symbol") return fail(res, 404, "unknown_symbol", `종목 ${code}을 찾을 수 없습니다`);
          if (s.fail === "kiwoom_unavailable") {
            return fail(res, 503, "kiwoom_unavailable", "키움 조회가 응답하지 않습니다. 잠시 뒤 다시 시도하세요.", {
              reason: "kiwoom_error",
              retryAt: Math.floor(Date.now() / 1000) + 5,
            });
          }
          const v = resolveVenue(s, url.searchParams.get("venue"));
          if ("error" in v) return fail(res, 400, "bad_request", v.error);
          return send(res, 200, barsPage(s, v.venue, period, limit, before === null ? null : Number(before), Date.now()));
        }
        return fail(res, 404, "not_found", "없는 API 경로입니다");
      });
    },
  };
}
