import type { BarsPage } from "../api/generated/BarsPage";
import type { BarVenue } from "../api/generated/contract/BarVenue";
import type { GatewayBar } from "../api/generated/contract/GatewayBar";
import type { BarsQuery } from "../api/bars";
import { ApiRequestError } from "../api/http";
import { GatewayUnanswered } from "./client";
import type { GatewayCaller } from "./orders";

const FALLBACK_TEXT = "운영자 키로 봉을 받지 못했고 내 키로도 받지 못했습니다";
export const MAX_SEEK_PAGES = 5;

const barOf = (bar: GatewayBar) => ({ t: bar.t, o: bar.openCenti / 100, h: bar.highCenti / 100, l: bar.lowCenti / 100, c: bar.closeCenti / 100, v: bar.volume });

export class GatewayBars {
  private readonly cursors = new Map<string, string>();

  constructor(private readonly gateway: GatewayCaller) {}

  private async read(query: BarsQuery, cursor: string | null) {
    let outcome;
    try {
      outcome = await this.gateway.call({ type: "bars", symbol: query.symbol, venue: query.venue as BarVenue, period: query.period, cursor });
    } catch (error) {
      if (error instanceof GatewayUnanswered) throw new ApiRequestError("network", FALLBACK_TEXT);
      throw error;
    }
    if (outcome.status !== "ok" && outcome.error.code === "rate_limited") throw new ApiRequestError("kiwoom_unavailable", "내 키의 봉 조회 한도에 걸렸습니다", { reason: "rate_limited", retryAt: outcome.error.retryAtMs === undefined ? null : Math.ceil(outcome.error.retryAtMs / 1000) });
    if (outcome.status !== "ok" || outcome.reply.type !== "bars") throw new ApiRequestError("kiwoom_unavailable", FALLBACK_TEXT);
    if (outcome.reply.unknownSymbol) throw new ApiRequestError("unknown_symbol", `종목 ${query.symbol}을 찾을 수 없습니다`);
    return outcome.reply;
  }

  async page(query: BarsQuery): Promise<BarsPage> {
    if (query.venue === null) throw new ApiRequestError("kiwoom_unavailable", FALLBACK_TEXT);
    const series = `${query.symbol}|${query.venue}|${query.period}`;
    const before = query.before;
    let cursor = before === undefined ? null : (this.cursors.get(`${series}|${before}`) ?? null);
    let reply = await this.read(query, cursor);
    let bars = reply.bars.map(barOf).filter((bar) => before === undefined || bar.t < before);
    for (let page = 1; before !== undefined && bars.length === 0 && reply.next !== null && page < MAX_SEEK_PAGES; page++) {
      cursor = reply.next;
      reply = await this.read(query, cursor);
      bars = reply.bars.map(barOf).filter((bar) => bar.t < before);
    }
    const oldest = bars[0];
    const nextBefore = reply.next === null ? null : (oldest?.t ?? before ?? null);
    if (nextBefore !== null) this.cursors.set(`${series}|${nextBefore}`, reply.next!);
    const current = before === undefined && reply.current !== null ? barOf(reply.current) : null;
    return { symbol: query.symbol, venue: query.venue, period: query.period, bars, current, nextBefore, seq: null };
  }
}
