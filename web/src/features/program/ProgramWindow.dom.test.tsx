// @vitest-environment happy-dom
import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { ProgramWindow } from "./ProgramWindow";

resetDomAfterEach();

test("순매수 수량이 양수이고 금액이 음수면 금액 표식은 down 방향을 따른다", async () => {
  stubFetch((call) => {
    if (call.pathname === "/api/symbols/005930/program-trades") {
      return {
        body: {
          symbol: "005930",
          skippedRows: 0,
          points: [
            {
              time: "09:10:00",
              price: 70_000,
              buyQuantity: 500,
              sellQuantity: 400,
              netQuantity: 100,
              buyAmount: 30_000_000,
              sellAmount: 153_000_000,
              netAmount: -123_000_000,
            },
          ],
        },
      };
    }
    if (call.pathname === "/api/symbols/005930/day-summary") {
      return {
        body: {
          symbol: "005930",
          venue: "combined",
          price: 70_000,
          previousClose: 70_000,
          open: null,
          high: null,
          low: null,
          volume: null,
          tradeValueWon: null,
          t: null,
        },
      };
    }
    if (call.pathname === "/api/symbols/005930") {
      return { body: { code: "005930", name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
    }
    return { body: {} };
  });

  const cell = windowId("cell-0");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  const programId = useLayoutStore.getState().openWindow("program", undefined, { link: null })!;
  useSelectionStore.setState({ activeCell: cell });

  const { client } = renderWithProviders(<ProgramWindow id={programId} />);
  const amount = await screen.findByTestId("program-net-amount");
  const head = amount.closest(".pg-head");

  expect(head?.getAttribute("data-direction")).toBe("up");
  expect(amount.getAttribute("data-dir")).toBe("down");
  expect(amount.textContent).toBe("−1.23억원");
  client.clear();
});
