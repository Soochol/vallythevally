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
