// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import type { OrderSession } from "../order/useOrderSession";
import { SignalPane } from "./SignalPane";

vi.mock("../order/useStopLimitGate", () => ({ useStopLimitGate: () => ({ kind: "open" }) }));
resetDomAfterEach();

const ignore = () => {};
const session = {
  access: { open: true, reason: null },
  writable: true,
  sessionBlock: null,
  accountRef: "synthetic-account",
  nxtNotTraded: false,
  quotes: undefined,
  holding: null,
  route: { capabilities: {} },
  data: { capacity: { sellableQuantity: 50, buying: null } },
  checkPriced: () => ({ block: null, maxQuantity: null, requiredAmount: 0, margin: null }),
} as unknown as OrderSession;

const pane = (price: number, last: number | null, onPlace: () => void = ignore) => (
  <SignalPane price={price} last={last} krxLast={last} rule="stock" bounds={{ lower: null, upper: null }} session={session}
    input="10" mode="amount" buyRatio={null} amountPresets={[100]} amountPick={null} onMode={ignore} onInput={ignore} onBuyRatio={ignore} onAmountPick={ignore} onPlace={onPlace} />
);
const signal = () => document.querySelector<HTMLButtonElement>(".cpo-side")!;

test("연 뒤 현재가가 그 가격을 지나면 반대 매매로 바뀌지 않고 꺼진다", () => {
  const onPlace = vi.fn();
  const { rerender } = render(pane(69_500, 70_000, onPlace));
  expect(signal().textContent).toContain("내리면 매도");
  expect(signal().disabled).toBe(false);

  rerender(pane(69_500, 69_400, onPlace));
  expect(signal().textContent).toContain("내리면 매도");
  expect(signal().textContent).toContain("현재가가 이미 지난 가격");
  expect(signal().disabled).toBe(true);
  fireEvent.click(signal());
  expect(onPlace).not.toHaveBeenCalled();
});

test("현재가를 받기 전에 열면 받은 뒤에 방향이 정해진다", () => {
  const { rerender } = render(pane(70_500, null));
  expect(signal().disabled).toBe(true);
  rerender(pane(70_500, 70_000));
  expect(screen.getByRole("button", { name: /^오르면 매수/ })).toBeTruthy();
});
