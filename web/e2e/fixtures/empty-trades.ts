import type { ProgramTradeTimeline } from "../../src/api/generated/ProgramTradeTimeline";
import type { TradeTape } from "../../src/api/generated/TradeTape";
import type { Scenario } from "./scenario";

const TRADES_PATH = /^\/api\/symbols\/([^/]+)\/trades$/;
const PROGRAM_TRADES_PATH = /^\/api\/symbols\/([^/]+)\/program-trades$/;

export function serveEmptyTrades(scenario: Scenario): void {
  scenario.on((url) => TRADES_PATH.test(url.pathname), (request) => {
    const symbol = decodeURIComponent(TRADES_PATH.exec(new URL(request.url()).pathname)![1]!);
    return { body: { symbol, venue: "combined", trades: [], skippedRows: 0 } satisfies TradeTape };
  });
}

export function serveEmptyProgramTrades(scenario: Scenario): void {
  scenario.on((url) => PROGRAM_TRADES_PATH.test(url.pathname), (request) => {
    const symbol = decodeURIComponent(PROGRAM_TRADES_PATH.exec(new URL(request.url()).pathname)![1]!);
    return { body: { symbol, points: [], skippedRows: 0 } satisfies ProgramTradeTimeline };
  });
}
