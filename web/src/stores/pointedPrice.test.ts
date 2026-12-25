import { afterEach, describe, expect, it, vi } from "vitest";
import { windowId } from "../layout/kinds";
import { clearPointedPrice, pointedPrice, pointPrice, priceFromOtherWindow } from "./pointedPrice";

const A = windowId("a");
const B = windowId("b");

afterEach(() => pointedPrice.set(null));

describe("가리킨 가격", () => {
  it("같은 종목의 다른 창에만 보인다", () => {
    pointPrice(A, "005930", 70_000);
    expect(priceFromOtherWindow(pointedPrice.get(), B, "005930")).toBe(70_000);
    expect(priceFromOtherWindow(pointedPrice.get(), A, "005930")).toBeNull();
    expect(priceFromOtherWindow(pointedPrice.get(), B, "000660")).toBeNull();
  });

  it("같은 가격을 다시 가리키면 알리지 않는다", () => {
    const listener = vi.fn();
    const stop = pointedPrice.subscribe(listener);
    pointPrice(A, "005930", 70_000);
    pointPrice(A, "005930", 70_000);
    stop();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("가리킨 창만 지운다", () => {
    pointPrice(A, "005930", 70_000);
    clearPointedPrice(B);
    expect(pointedPrice.get()).not.toBeNull();
    clearPointedPrice(A);
    expect(pointedPrice.get()).toBeNull();
  });
});
