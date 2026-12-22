// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../../test/domSetup";
import { RiverPlot } from "./RiverPlot";
import { withOther, type RiverSector } from "./riverModel";

resetDomAfterEach();

const sector = (code: string, name: string, foreign: number, institution: number, individual: number): RiverSector => ({
  code,
  name,
  changeRate: 1,
  tradeValueEok: 5_000,
  net: withOther(foreign, institution, individual),
  members: [],
});

beforeEach(() => {
  installDomShims();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1_400, 600));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => vi.restoreAllMocks());

test("고정한 투자자가 새 자료에서 반대쪽으로 넘어가면 고정이 풀리고 처음 안내로 돌아온다", () => {
  const selling = [sector("013", "전기전자", -500, 200, 300), sector("021", "금융", -100, 50, 50)];
  const buying = [sector("013", "전기전자", 500, -200, -300), sector("021", "금융", 100, -50, -50)];
  const view = render(<RiverPlot label="코스피" sectors={selling} total={withOther(-600, 250, 350)} />);
  act(() => void fireEvent.pointerUp(view.container.querySelector('.rv-bank[data-investor="foreign"][data-side="sell"]')!));
  expect(screen.getByTestId("river-readout").textContent).toContain("외국인이 많이 판 업종");

  view.rerender(<RiverPlot label="코스피" sectors={buying} total={withOther(600, -250, -350)} />);
  expect(screen.getByTestId("river-readout").textContent).toContain("왼쪽은 판 쪽, 오른쪽은 산 쪽입니다");
  expect(view.container.querySelectorAll('.rv-bank[data-dimmed="true"], .rv-block[data-dimmed="true"]')).toHaveLength(0);
});
