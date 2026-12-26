import { expect, test } from "vitest";
import { parseOrderCommand } from "./protocol";

const TARGET = { broker: "kiwoom", brokerAccount: "1234567890" };
const place = (price: unknown) => ({ type: "place", target: TARGET, symbol: "005930", side: "buy", venue: "krx", price, quantity: 3 });

test("금고는 시간외 종가 주문의 접수 구간을 읽고 모르는 구간은 받지 않는다", () => {
  expect(parseOrderCommand(place({ kind: "after_hours_close", session: "post" }))).toMatchObject({ price: { kind: "after_hours_close", session: "post" } });
  expect(parseOrderCommand(place({ kind: "after_hours_close", session: "pre" }))).toMatchObject({ price: { kind: "after_hours_close", session: "pre" } });
  expect(parseOrderCommand(place({ kind: "after_hours_close", session: "night" }))).toBeNull();
  expect(parseOrderCommand(place({ kind: "after_hours_close" }))).toBeNull();
});

test("스톱지정가는 도달 가격과 지정가가 모두 부호 없는 32비트 정수일 때만 읽는다", () => {
  expect(parseOrderCommand(place({ kind: "stop_limit", trigger: 197_000, limit: 198_000 }))).toMatchObject({ price: { kind: "stop_limit", trigger: 197_000, limit: 198_000 } });
  for (const price of [{ trigger: 197_000 }, { limit: 198_000 }, { trigger: -1, limit: 198_000 }, { trigger: 197_000, limit: 4_294_967_296 }, { trigger: "197000", limit: 198_000 }, { price: 198_000 }]) {
    expect(parseOrderCommand(place({ kind: "stop_limit", ...price }))).toBeNull();
  }
});
