import type { BarsPage } from "../api/generated/BarsPage";
import type { ApiErrorReason } from "../api/generated/ApiErrorReason";
import type { BarVenue } from "../api/generated/contract/BarVenue";
import type { GatewayError } from "../api/generated/contract/GatewayError";
import type { GatewayBar } from "../api/generated/contract/GatewayBar";
import type { BarsQuery } from "../api/bars";
import { ApiRequestError } from "../api/http";
import { UPSTREAM_MAINTENANCE } from "../features/status/upstreamOutage";
import { GatewayUnanswered } from "./client";
import type { GatewayCaller } from "./orders";

const FALLBACK_TEXT = "운영자 키로 봉을 받지 못했고 내 키로도 받지 못했습니다";
const BROKER_DOWN_REASON = UPSTREAM_MAINTENANCE as string as ApiErrorReason;
export const MAX_SEEK_PAGES = 5;

const retryAtOf = (error: GatewayError) => (error.retryAtMs === undefined ? null : Math.ceil(error.retryAtMs / 1000));

function failureOf(error: GatewayError): ApiRequestError {
  const retryAt = retryAtOf(error);
  switch (error.code) {
    case "rate_limited":
      return new ApiRequestError("kiwoom_unavailable", "내 키의 봉 조회 한도에 걸렸습니다", { reason: "rate_limited", retryAt });
    case "broker_unavailable":
      return new ApiRequestError("kiwoom_unavailable", "내 키로도 받지 못했습니다. 증권사가 점검 중이거나 응답하지 않습니다", { reason: BROKER_DOWN_REASON, retryAt });
    case "not_connected":
      return new ApiRequestError("kiwoom_unavailable", "내 키가 연결되어 있지 않습니다. 키를 연결한 뒤 다시 시도하세요", { reason: "not_connected" });
    case "token_invalid":
      return new ApiRequestError("kiwoom_unavailable", "내 키의 토큰이 만료되었습니다. 키를 다시 연결하세요", { reason: "token_invalid" });
    case "auth_blocked":
      return new ApiRequestError("kiwoom_unavailable", "내 키가 증권사에서 차단되었습니다. 증권사 설정을 확인하세요", { reason: "auth_blocked" });
    default:
      return new ApiRequestError("kiwoom_unavailable", FALLBACK_TEXT);
  }
}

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
    if (outcome.status !== "ok") throw failureOf(outcome.error);
    if (outcome.reply.type !== "bars") throw new ApiRequestError("kiwoom_unavailable", FALLBACK_TEXT);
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
