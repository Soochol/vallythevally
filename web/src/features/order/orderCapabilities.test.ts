import { expect, test } from "vitest";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import { BROKERS } from "../system-settings/brokers";
import { canAmend, capabilitiesOf, orderVenueOf, priceKindSupported, routeSupported, settleRoute, supportedRoutes } from "./orderCapabilities";

const FULL = BROKERS.kiwoom.trading;
const SOR_ONLY: TradingCapabilities = { ...FULL, venues: ["sor"], prices: ["limit"], amend: "none" };
const KRX_ONLY: TradingCapabilities = { ...FULL, venues: ["krx"] };

test("증권사 기능 집합은 생성 프로필에서 온다", () => {
  expect(capabilitiesOf("kiwoom")).toBe(BROKERS.kiwoom.trading);
  expect(capabilitiesOf("kis").prices).toEqual(["limit", "market", "best_limit"]);
});

test("주문 경로는 거래소 집합과 통합(SOR) 이름을 맞춰 거른다", () => {
  expect(orderVenueOf("combined")).toBe("sor");
  expect(supportedRoutes(FULL)).toEqual(["combined", "krx", "nxt"]);
  expect(supportedRoutes(SOR_ONLY)).toEqual(["combined"]);
  expect(supportedRoutes(KRX_ONLY)).toEqual(["krx"]);
  expect(routeSupported(KRX_ONLY, "nxt")).toBe(false);
});

test("지원하는 경로는 그대로 두고 안내도 없다", () => {
  expect(settleRoute(FULL, "nxt", false, "kiwoom")).toEqual({ venue: "nxt", notice: null });
});

test("계좌를 바꿔 사라진 경로는 지원하는 경로로 바꾸고 증권사 이름 없이 한 줄로 알린다", () => {
  expect(settleRoute(KRX_ONLY, "combined", false, "kis")).toEqual({ venue: "krx", notice: "이 계좌는 SOR 경로를 지원하지 않아 KRX로 바꿨습니다" });
  expect(settleRoute(SOR_ONLY, "krx", false, "kis")).toEqual({ venue: "combined", notice: "이 계좌는 KRX 경로를 지원하지 않아 SOR로 바꿨습니다" });
  expect(settleRoute(KRX_ONLY, "nxt", false, "kiwoom")).toEqual({ venue: "krx", notice: "이 계좌는 NXT 경로를 지원하지 않아 KRX로 바꿨습니다" });
});

test("모의 환경은 늘 KRX이고 안내하지 않는다", () => {
  expect(settleRoute(FULL, "combined", true, "kiwoom")).toEqual({ venue: "krx", notice: null });
});

test("주문 유형과 정정 지원 여부를 집합으로 읽는다", () => {
  expect(priceKindSupported(FULL, "best_limit")).toBe(true);
  expect(priceKindSupported(SOR_ONLY, "market")).toBe(false);
  expect(canAmend(FULL)).toBe(true);
  expect(canAmend({ ...FULL, amend: "price_only" })).toBe(true);
  expect(canAmend(SOR_ONLY)).toBe(false);
});
