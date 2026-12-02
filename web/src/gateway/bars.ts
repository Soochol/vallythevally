import type { BarsPage } from "../api/generated/BarsPage";
import type { BarVenue } from "../api/generated/contract/BarVenue";
import type { BarsQuery } from "../api/bars";
import { ApiRequestError } from "../api/http";
import type { GatewayCaller } from "./orders";

const FALLBACK_TEXT = "운영자 키로 봉을 받지 못했고 내 키로도 받지 못했습니다";

export class GatewayBars {
  private readonly cursors = new Map<string, string>();

  constructor(private readonly gateway: GatewayCaller) {}

  async page(query: BarsQuery): Promise<BarsPage> {
    if (query.venue === null) throw new ApiRequestError("kiwoom_unavailable", FALLBACK_TEXT);
    const series = `${query.symbol}|${query.venue}|${query.period}`;
    const cursor = query.before === undefined ? null : this.cursors.get(`${series}|${query.before}`);
    if (cursor === undefined) throw new ApiRequestError("kiwoom_unavailable", FALLBACK_TEXT);
    const outcome = await this.gateway.call({ type: "bars", symbol: query.symbol, venue: query.venue as BarVenue, period: query.period, cursor });
    if (outcome.status !== "ok" || outcome.reply.type !== "bars") throw new ApiRequestError("kiwoom_unavailable", FALLBACK_TEXT);
    if (outcome.reply.unknownSymbol) throw new ApiRequestError("unknown_symbol", `종목 ${query.symbol}을 찾을 수 없습니다`);
    const bars = outcome.reply.bars.map((bar) => ({ t: bar.t, o: bar.openCenti / 100, h: bar.highCenti / 100, l: bar.lowCenti / 100, c: bar.closeCenti / 100, v: bar.volume }));
    const oldest = bars[0];
    const nextBefore = outcome.reply.next !== null && oldest !== undefined ? oldest.t : null;
    if (nextBefore !== null) this.cursors.set(`${series}|${nextBefore}`, outcome.reply.next!);
    return { symbol: query.symbol, venue: query.venue, period: query.period, bars, current: null, nextBefore, seq: null };
  }
}
