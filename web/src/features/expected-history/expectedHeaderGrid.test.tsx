import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { CallAuctionViewState } from "../../stores/callAuctionSession";
import type { ViViewState } from "../../stores/viSession";
import { ExpectedHeaderBar } from "../order/ExpectedHeaderBar";

const INACTIVE_VI: ViViewState = { kind: "inactive" };
const OPENING: CallAuctionViewState = {
  kind: "active",
  sessionKey: "005930:20400:opening",
  auction: { kind: "opening", market: "krx", tinyLabel: "장전", shortLabel: "장전동시", fullLabel: "장전 동시호가 · KRX", startSecond: 30_600, endSecond: 32_400 },
  remainingSec: 252,
  endAt: 1_800_000_000,
  expectedSeries: [{ t: 1_799_999_000, price: 70_300, qty: 12_400 }],
  coverageFrom: 1_799_999_000,
};

const render = (variant: "grid" | "book"): string =>
  renderToStaticMarkup(<ExpectedHeaderBar viState={INACTIVE_VI} auctionState={OPENING} previousClose={70_000} variant={variant} />);

test("그리드 모양 띠는 배지·남은 시간·예상가·등락·수량을 싣고 추이선은 싣지 않는다", () => {
  const html = render("grid");
  expect(html).toContain("od-xhead-grid");
  expect(html).toContain('data-testid="order-auction-countdown"');
  expect(html).toContain("04:12");
  expect(html).toContain("70,300");
  expect(html).toContain("od-xbar-rate");
  expect(html).toContain("od-xbar-qty");
  expect(html).not.toContain("order-auction-sparkline");
});

test("10호가창 모양 띠는 그대로 추이선을 싣는다", () => {
  const html = render("book");
  expect(html).not.toContain("od-xhead-grid");
  expect(html).toContain("order-auction-sparkline");
});
