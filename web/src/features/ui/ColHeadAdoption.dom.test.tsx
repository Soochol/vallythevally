// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { TableView } from "../brokers/TableView";
import { OrderReplayBanner } from "../order/OrderLadder";
import { DateListPane } from "../premarket/DateListPane";

resetDomAfterEach();

const ignore = () => {};

test("장전 날짜 목록의 열 이름 줄은 공용 열 머리다", () => {
  render(
    <DateListPane
      rangeDates={[]}
      series={[]}
      focusDate={null}
      isFocusToday={false}
      hoveredDate={null}
      pinnedDate={null}
      range={5}
      onHoverDate={ignore}
      onTogglePin={ignore}
      onClearPin={ignore}
    />,
  );
  expect(screen.getByText("마감").parentElement!.classList.contains("ui-colhead")).toBe(true);
});

test("호가 복기 경고 띠는 열 머리 자리에 놓이지만 열 머리 모양을 받지 않는다", () => {
  render(<OrderReplayBanner onUnlock={ignore} />);
  const banner = screen.getByTestId("order-replay-banner");
  expect(banner.classList.contains("od-colhead")).toBe(true);
  expect(banner.classList.contains("ui-colhead")).toBe(false);
});

test("거래원 표 머리의 예외는 매도·매수 이름 색과 절반 구분선뿐이다", () => {
  render(<TableView snapshots={[]} cursor={null} />);
  const head = screen.getByRole("row");
  expect(head.classList.contains("ui-colhead")).toBe(true);
  expect([...head.children].map((cell) => cell.className)).toEqual([
    "br-tbl-side-sell",
    "br-tbl-num",
    "br-tbl-num br-tbl-split",
    "br-tbl-side-buy",
    "br-tbl-num",
    "br-tbl-num",
  ]);
});
