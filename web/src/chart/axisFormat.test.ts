import { expect, test, vi } from "vitest";
import { AXIS_WIDTH, axisPriceFormat, distinctAxisTicks, financialAxisUnit, fitAxisValue, formatAxisTicks, formatAxisValue, NARROW_AXIS_WIDTH, resetAxisMeasureCache } from "./axisFormat";

test.each([
  [-48_054_251_000_000, "KRW", "−48.1조"],
  [1_648_000_000, "KRW", "16.48억"],
  [1_170.888888888889, "KRW", "1,171"],
  [3_120_000, "volume", "312만"],
  [-1_648_000_000, "volume", "−16.5억"],
  [-409_284_097.8888889, "volume", "−4.09억"],
  [128_000_000, "volume", "1.28억"],
  [0, "volume", "0"],
  [950, "volume", "950"],
  [1_300_000, "price", "1,300,000"],
  [1_300_000_000, "price", "1,300,000,000"],
  [1_300_000, "index", "1,300,000"],
  [44.23, "%", "44.23%"],
  [-12.5, "%", "−12.5%"],
  [1_200, "원/주", "1,200원/주"],
  [12_000, "원/주", "12K원/주"],
  [0, "원/주", "0원/주"],
  [120, "eok", "120억"],
  [-45, "eok", "−45억"],
  [12_000, "eok", "1.2조"],
  [0, "eok", "0"],
  [0.32, "eok", "3,200만"],
  [32.5, "eok", "32.5억"],
  [1_234, "eok", "1,234억"],
  [1_234, "millionWon", "12.34억"],
  [-75, "millionWon", "−7,500만"],
  [32_500.12, "number", "3.25만"],
  [-12_345.67, "number", "−1.23만"],
  [1_234_567, "number", "123만"],
  [3_250.12, "number", "3,250"],
  [45.3, "number", "45.3"],
  [0.52, "number", "0.52"],
  [2_650.12, "index", "2,650"],
  [95.25, "index", "95.25"],
  [325_000, "shares", "32.5만"],
  [32_500, "shares", "3.25만"],
  [-45_000, "shares", "−4.5만"],
  [3_500, "shares", "3,500"],
  [0, "shares", "0"],
  [12.34, "분", "12.3분"],
  [0, "분", "0분"],
  [1_500, "분", "1,500분"],
  [0.0005, "배", "0.0005배"],
  [0.001, "배", "0.001배"],
  [0.002, "배", "0.002배"],
  [0.005, "배", "0.005배"],
  [1, "배", "1.00배"],
  [2, "배", "2.00배"],
  [0.5, "배", "0.50배"],
  [1.34, "배", "1.34배"],
  [100, "배", "100배"],
  [1_234, "배", "1,234배"],
  [15_000, "배", "15K배"],
] as const)("축 %s %s → %s", (value, unit, expected) => {
  expect(formatAxisValue(value, unit)).toBe(expected);
});

test("금액은 원화와 다른 통화를 구별하고 비율·주당 배당 단위를 보존한다", () => {
  expect(financialAxisUnit("investing_cash_flow", "KRW")).toBe("KRW");
  expect(formatAxisValue(1_300_000, financialAxisUnit("revenue", "USD"))).toBe("1.3MUSD");
  expect(financialAxisUnit("owner_roe", "KRW")).toBe("%");
  expect(financialAxisUnit("debt_ratio", "KRW")).toBe("%");
  expect(financialAxisUnit("dps", "KRW")).toBe("원/주");
});

test("축 좌표로 로그와 선형의 충돌을 판정하고 눈금을 모두 지우지 않는다", () => {
  const geometry = { toCoordinate: (value: number) => Math.log10(value) * 30, lastCoordinates: () => [90] };
  expect(formatAxisTicks([10, 100, 1000, 10000], ["10", "100", "1000", "10000"], geometry, 11)).toEqual(["10", "100", "", "10000"]);
  const crowded = { toCoordinate: (value: number) => value, lastCoordinates: () => [20] };
  expect(formatAxisTicks([19, 20, 21], ["19", "20", "21"], crowded, 11).filter(Boolean)).toHaveLength(1);
  expect(formatAxisTicks([20], ["20"], crowded, 11)).toEqual(["20"]);
});

test("축에 들어가는 가격과 지수 눈금은 쉼표 숫자를 유지하며 축약하지 않는다", () => {
  const values = [1_080_000, 1_160_000, 1_200_000, 1_240_000, 1_280_000, 1_320_000, 1_360_000, 1_400_000, 1_440_000, 1_480_000, 1_520_000, 1_560_000, 1_600_000, 1_640_000];
  const wide = distinctAxisTicks(values, "price", () => true);
  expect(wide[0]).toBe("1,080,000");
  expect(wide.at(-1)).toBe("1,640,000");
  for (const label of wide) expect(label).not.toMatch(/[만KMBT]/);
  expect(fitAxisValue(-1234.56, "index")).toBe("−1,235");
});

test("고정 폭에 들어가지 않는 가격만 만·억 단위로 줄이고 눈금은 서로 다르다", () => {
  const fits = (text: string) => text.length <= 9;
  expect(fitAxisValue(1_200_000, "price", fits)).toBe("1,200,000");
  expect(fitAxisValue(12_345_000, "price", fits)).toBe("1,235만");
  expect(distinctAxisTicks([12_340_000, 12_345_000, 12_350_000], "price", fits)).toEqual(["1,234만", "1,234.5만", "1,235만"]);
});

test("백 이상의 지수와 일반 수치는 소수점을 쓰지 않고 정수가 아닌 눈금은 비운다", () => {
  expect(distinctAxisTicks([2_650, 2_650.5, 2_651, 2_651.5], "index")).toEqual(["2,650", "", "2,651", ""]);
  expect(distinctAxisTicks([3_250, 3_250.5, 3_251], "number")).toEqual(["3,250", "", "3,251"]);
  expect(distinctAxisTicks([-0.5, 0, 0.5], "number")).toEqual(["−0.5", "0", "0.5"]);
  expect(distinctAxisTicks([0, 5_000, 10_000, 15_000], "number")).toEqual(["0", "0.5만", "1만", "1.5만"]);
  expect(distinctAxisTicks([32_500, 32_550, 32_600], "number")).toEqual(["3.25만", "3.255만", "3.26만"]);
});

test("주식 수는 거래량과 같은 단위로, 금액은 억·조로 적는다", () => {
  const counts = [0, 100_000, 200_000, 300_000];
  expect(distinctAxisTicks(counts, "shares")).toEqual(distinctAxisTicks(counts, "volume"));
  expect(distinctAxisTicks([0, 5_000, 10_000, 15_000], "eok")).toEqual(["0", "5,000억", "1조", "1.5조"]);
  expect(distinctAxisTicks([0, 5_000, 10_000], "millionWon")).toEqual(["0", "50억", "100억"]);
});

test("거래량 눈금은 가장 큰 값의 만·억·조 단위 하나로 맞추고 영문 단위나 지수 표기로 바뀌지 않는다", () => {
  const always = () => true;
  const never = () => false;
  expect(distinctAxisTicks([0, 50_000_000, 100_000_000, 150_000_000, 200_000_000], "volume", always)).toEqual(["0", "0.5억", "1억", "1.5억", "2억"]);
  expect(distinctAxisTicks([0, 20_000, 40_000, 60_000, 80_000, 100_000], "volume", always)).toEqual(["0", "2만", "4만", "6만", "8만", "10만"]);
  expect(distinctAxisTicks([0, 500_000_000, 1_000_000_000, 1_500_000_000], "volume", always)).toEqual(["0", "5억", "10억", "15억"]);
  expect(distinctAxisTicks([0, 200, 400, 600], "volume", always)).toEqual(["0", "200", "400", "600"]);
  expect(distinctAxisTicks([3_120_000, 3_121_000, 3_122_000], "volume", never)).toEqual(["312만", "312.1만", "312.2만"]);
  for (const label of [...distinctAxisTicks([0, 30_000_000, 200_000_000], "volume", never), formatAxisValue(1_234_567_890_123, "volume")]) {
    expect(label).not.toMatch(/[KMBTe]/);
  }
});

test("큰 단위로 정확히 적을 수 없는 좁은 눈금은 한 단계 작은 단위로 내려 빈칸 없이 적는다", () => {
  expect(distinctAxisTicks([123_400_000, 123_420_000, 123_440_000, 123_460_000], "shares")).toEqual(["12,340만", "12,342만", "12,344만", "12,346만"]);
  expect(distinctAxisTicks([123_400_000, 123_450_000, 123_500_000, 123_550_000], "volume")).toEqual(["12,340만", "12,345만", "12,350만", "12,355만"]);
  expect(distinctAxisTicks([12_340, 12_345, 12_350], "volume")).toEqual(["12,340", "12,345", "12,350"]);
});

test("모든 단위는 좁은 fits 조건에서도 표기 체계를 바꾸지 않고 극단 값만 지수 표기로 남긴다", () => {
  const never = () => false;
  expect(fitAxisValue(-1_234, "eok", never)).toBe("−1,234억");
  expect(distinctAxisTicks([-1_234.5, -1_234, -1_233.5], "eok", never)).toEqual(["−1,234.5억", "−1,234억", "−1,233.5억"]);
  expect(distinctAxisTicks([12_345_000, 12_346_000, 12_347_000], "shares", never)).toEqual(["1,234.5만", "1,234.6만", "1,234.7만"]);
  expect(distinctAxisTicks([-48_140_000_000_000, -48_130_000_000_000, -48_120_000_000_000], "KRW", never)).toEqual(["−48.14조", "−48.13조", "−48.12조"]);
  expect(distinctAxisTicks([129_600, 129_610, 129_620], "%", never)).toEqual(["129.6K%", "129.61K%", "129.62K%"]);
  expect(distinctAxisTicks([1_200, 1_210, 1_220], "원/주", never)).toEqual(["1,200원/주", "1,210원/주", "1,220원/주"]);
  expect(distinctAxisTicks([1_200_000_000, 1_300_000_000, 1_400_000_000], { currency: "USD" }, never)).toEqual(["1.2BUSD", "1.3BUSD", "1.4BUSD"]);
  expect(fitAxisValue(1_234_567_890_000_000_000, "원/주", (text) => text.length <= 7)).toBe("1e18원/주");
});

test.each([
  ["KRW", [-48_140_000_000_000, -48_130_000_000_000, -48_120_000_000_000]],
  ["volume", [3120000, 3121000, 3122000]],
  ["KRW", [1_648_000_000, 1_649_000_000, 1_650_000_000]],
  [{ currency: "USD" }, [1_200_000_000, 1_300_000_000, 1_400_000_000]],
  ["price", [1296000, 1296100, 1296200]],
  ["index", [-12347, -12346, -12345]],
  ["millionWon", [1200, 1300, 1400]],
  ["number", [32500, 32550, 32600]],
  ["eok", [-1234.5, -1234, -1233.5]],
  ["shares", [12_345_000, 12_346_000, 12_347_000]],
  ["%", [129600, 129610, 129620]],
  ["원/주", [1200, 1210, 1220]],
  ["배", [0.001, 0.002, 0.005]],
  ["배", [0.5, 1, 2]],
  ["배", [100, 100.5, 101]],
] as const)("%s 눈금의 최종 표기는 모두 구분된다", (unit, values) => {
  const format = axisPriceFormat(unit, 0.01);
  const labels = format.tickmarksFormatter([...values]);
  expect(labels.every((label) => label.length > 0)).toBe(true);
  expect(new Set(labels).size).toBe(values.length);
});

test("극단 값이나 긴 통화 단위도 지수 표기로 남기고 다음 패널 표기를 계속한다", () => {
  const fits = (text: string) => text.length <= 8;
  for (const value of [Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE, -Number.MIN_VALUE]) {
    expect(fitAxisValue(value, { currency: "확인하지 못한 아주 긴 통화 단위" }, fits).length).toBeLessThanOrEqual(8);
  }
  expect(fitAxisValue(1_648_000_000, "KRW", fits)).toBe("16.48억");
});

test("충돌 보조 기능이 실패하면 폭에 맞춘 기본 눈금을 남기고 복구를 요청한다", () => {
  const failed = vi.fn();
  const formatted = vi.fn();
  const format = axisPriceFormat("KRW", 0.01, { lastCoordinates: () => { throw new Error("pane is changing"); }, toCoordinate: () => null, failed, formatted });
  expect(format.tickmarksFormatter([-48_100_000_000_000, -48_000_000_000_000])).toEqual(["−48.1조", "−48조"]);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(formatted).toHaveBeenCalledTimes(1);
});

test("맞는 첫 포맷 후보 뒤의 숫자 변환은 계산하지 않는다", () => {
  const locale = vi.spyOn(Number.prototype, "toLocaleString");
  const descriptor = Object.getOwnPropertyDescriptor(Intl.NumberFormat.prototype, "format");
  if (!descriptor?.get) throw new Error("Intl 숫자 포맷터 getter 없음");
  const get = descriptor.get;
  let formatCalls = 0;
  Object.defineProperty(Intl.NumberFormat.prototype, "format", { ...descriptor, get(this: Intl.NumberFormat) { formatCalls++; return get.call(this); } });
  try {
    expect(fitAxisValue(193400, "price", () => true)).toBe("193,400");
    expect(locale.mock.calls.length + formatCalls).toBe(1);
    locale.mockClear();
    formatCalls = 0;
    expect(distinctAxisTicks([190000, 200000, 210000], "price", () => true)).toEqual(["190,000", "200,000", "210,000"]);
    expect(locale.mock.calls.length + formatCalls).toBe(3);
  } finally {
    locale.mockRestore();
    Object.defineProperty(Intl.NumberFormat.prototype, "format", descriptor);
  }
});

function stubCanvasText(glyphEm: number) {
  resetAxisMeasureCache();
  let font = "";
  const context = {
    set font(value: string) { font = value; },
    measureText: (text: string) => ({ width: text.length * Number.parseFloat(font) * glyphEm }),
  };
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context, setAttribute: () => undefined }), body: { append: () => undefined }, documentElement: { dataset: {} } });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (name: string) => name === "--fs-xs" ? "11px" : "sans-serif" }));
  return { mockRestore: () => { resetAxisMeasureCache(); vi.unstubAllGlobals(); } };
}

test("고정 축 폭에 일곱 자리 가격은 그대로 들어가고 여덟 자리부터 줄인다", () => {
  const canvas = stubCanvasText(0.6);
  try {
    for (const width of [AXIS_WIDTH, NARROW_AXIS_WIDTH]) {
      const format = axisPriceFormat("price", 1, { width: () => width, toCoordinate: () => null, lastCoordinates: () => [] });
      expect(format.tickmarksFormatter([1_080_000, 1_160_000, 1_240_000])).toEqual(["1,080,000", "1,160,000", "1,240,000"]);
      expect(format.formatter(1_080_000)).toBe("1,080,000");
      expect(format.formatter(123_456_789)).toBe("1.23억");
    }
  } finally {
    canvas.mockRestore();
  }
});
