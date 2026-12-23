import type { AnswerHeaders, AnswerPaging, BrokerTransport, TransportRequest } from "./brokerTransport";
import type { EngineEndpoints } from "./endpoints";
import type { EngineHttpCall } from "./types";

const KIWOOM_ORDER_PATHS: ReadonlySet<string> = new Set(["/api/dostk/ordr", "/api/dostk/crdordr"]);

function requestOf(restUrl: string, call: EngineHttpCall): TransportRequest {
  const headers: Record<string, string> = { "api-id": call.apiId, "content-type": "application/json;charset=UTF-8" };
  if (call.token !== null) headers.authorization = `Bearer ${call.token}`;
  if (call.continueKey !== undefined) {
    headers["cont-yn"] = "Y";
    headers["next-key"] = call.continueKey;
  }
  return { url: `${restUrl}${call.path}`, method: "POST", headers, body: call.body };
}

function pagingOf(headers: AnswerHeaders): AnswerPaging {
  if (headers?.get("cont-yn") !== "Y") return {};
  const nextKey = headers.get("next-key")?.trim();
  return nextKey ? { nextKey } : { continuesWithoutKey: true };
}

export const kiwoomTransport = ({ restUrl, wsUrl }: EngineEndpoints): BrokerTransport => ({
  request: (call) => requestOf(restUrl, call),
  socket: () => ({ url: wsUrl }),
  carriesOrder: (path) => KIWOOM_ORDER_PATHS.has(path),
  pagingOf,
});
