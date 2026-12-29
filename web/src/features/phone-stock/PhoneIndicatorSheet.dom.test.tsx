// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PhoneIndicatorSheet } from "./PhoneIndicatorSheet";
import { usePhoneStockStore } from "./store";

installDomShims();
resetDomAfterEach();
beforeEach(() => localStorage.clear());

const traded = () => usePhoneStockStore.getState().chartSettings.indicators.filter((item) => item.spec.kind === "tradedValue");

it("지표 판에서 거래대금을 켜고 끈다", () => {
  render(<PhoneIndicatorSheet open onClose={() => {}} />);
  const row = screen.getByRole("button", { name: /거래대금/ });
  expect(row.getAttribute("aria-pressed")).toBe("false");
  expect(traded()).toEqual([]);
  fireEvent.click(row);
  expect(row.getAttribute("aria-pressed")).toBe("true");
  expect(traded()).toEqual([expect.objectContaining({ spec: { kind: "tradedValue", maPeriod: 20 }, visible: true })]);
  expect(traded()[0]!.panel).not.toBe("price");
  fireEvent.click(row);
  expect(traded()).toEqual([]);
});
