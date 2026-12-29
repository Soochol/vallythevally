import { describe, expect, it } from "vitest";
import { DEFAULT_ORDER_SETTINGS, LADDER_SPACING_MODES, ladderRowHeightPx, ladderSpacingMode, MAX_PRESET_AMOUNT_MAN, ORDER_SETTINGS_VERSION, parseOrderSettings, resolveLadderDensity, withAmountPreset } from "./orderSettings";

describe("호가주문 설정", () => {
  it("없거나 깨진 값은 기본값이다", () => {
    expect(parseOrderSettings(undefined)).toBe(DEFAULT_ORDER_SETTINGS);
    expect(parseOrderSettings({ amountPresets: [1, 2] }).amountPresets).toEqual(DEFAULT_ORDER_SETTINGS.amountPresets);
    expect(parseOrderSettings({ rate: "yes" }).rate).toBe(true);
  });

  it("저장된 값을 읽는다", () => {
    expect(parseOrderSettings({ amountPresets: [5, 6, 7], presetMode: "sell", ladderDensity: "compact", averageDot: false, divider: false, rate: false, skipSpreadGap: true, maskAccount: false, keepLastEntry: false, sound: false, confirmOrders: true, venue: "nxt", account: "ref-b" })).toEqual({ version: ORDER_SETTINGS_VERSION, amountPresets: [5, 6, 7], presetMode: "sell", ladderDensity: "compact", averageDot: false, divider: false, rate: false, skipSpreadGap: true, maskAccount: false, keepLastEntry: false, sound: false, confirmOrders: true, venue: "nxt", account: "ref-b" });
  });

  it("호가 간격은 기본이 목록 밀도 따름이고 없거나 모르는 값이면 따름이며 따로 고정은 전역과 같은 6단계를 읽는다", () => {
    expect(LADDER_SPACING_MODES.map((option) => option.label)).toEqual(["목록 밀도 따름", "따로 고정"]);
    expect(ladderSpacingMode("auto")).toBe("auto");
    expect(ladderSpacingMode("micro")).toBe("fixed");
    expect(DEFAULT_ORDER_SETTINGS.ladderDensity).toBe("auto");
    expect(parseOrderSettings({}).ladderDensity).toBe("auto");
    expect(parseOrderSettings({ ladderDensity: "wide" }).ladderDensity).toBe("auto");
    expect(parseOrderSettings({ ladderDensity: 2 }).ladderDensity).toBe("auto");
    expect(parseOrderSettings({ ladderDensity: "auto" }).ladderDensity).toBe("auto");
    expect(parseOrderSettings({ ladderDensity: "system" }).ladderDensity).toBe("auto");
    for (const density of ["nano", "micro", "ultra", "compact", "normal", "spacious"] as const) {
      expect(parseOrderSettings({ version: ORDER_SETTINGS_VERSION, ladderDensity: density }).ladderDensity).toBe(density);
    }
    expect(resolveLadderDensity("auto", "micro")).toBe("micro");
    expect(resolveLadderDensity("auto", "ultra")).toBe("ultra");
    expect(resolveLadderDensity("auto", "compact")).toBe("compact");
    expect(resolveLadderDensity("auto", "normal")).toBe("normal");
    expect(resolveLadderDensity("auto", "spacious")).toBe("spacious");
    expect(resolveLadderDensity("auto", "nano")).toBe("nano");
    expect(resolveLadderDensity("ultra", "spacious")).toBe("ultra");
    expect(resolveLadderDensity("spacious", "micro")).toBe("spacious");
    expect(resolveLadderDensity("normal", "nano")).toBe("normal");
    expect(ladderRowHeightPx("nano")).toBe(14);
    expect(ladderRowHeightPx("micro")).toBe(16);
    expect(ladderRowHeightPx("ultra")).toBe(18);
    expect(ladderRowHeightPx("compact")).toBe(21);
    expect(ladderRowHeightPx("normal")).toBe(24);
    expect(ladderRowHeightPx("spacious")).toBe(28);
  });

  it("없앤 넓은 단계로 고정해 둔 호가 간격은 판 번호와 상관없이 여유로 읽는다", () => {
    for (const removed of ["relaxed", "max"]) {
      expect(parseOrderSettings({ version: ORDER_SETTINGS_VERSION, ladderDensity: removed }).ladderDensity).toBe("spacious");
      expect(parseOrderSettings({ ladderDensity: removed }).ladderDensity).toBe("spacious");
    }
  });

  it("판 번호 없이 저장된 옛 처음 값 보통만 목록 밀도 따름으로 한 번 옮기고 직접 고른 다른 값과 판 번호가 있는 보통은 그대로 둔다", () => {
    expect(parseOrderSettings({ ladderDensity: "normal" }).ladderDensity).toBe("auto");
    expect(parseOrderSettings({ ladderDensity: "normal" }).version).toBe(ORDER_SETTINGS_VERSION);
    expect(parseOrderSettings({ ladderDensity: "ultra" }).ladderDensity).toBe("ultra");
    expect(parseOrderSettings({ ladderDensity: "compact" }).ladderDensity).toBe("compact");
    expect(parseOrderSettings({ ladderDensity: "spacious" }).ladderDensity).toBe("spacious");
    expect(parseOrderSettings({ version: ORDER_SETTINGS_VERSION, ladderDensity: "normal" }).ladderDensity).toBe("normal");
    const migrated = parseOrderSettings({ ladderDensity: "normal" });
    expect(parseOrderSettings(JSON.parse(JSON.stringify({ ...migrated, ladderDensity: "normal" })))).toEqual({ ...migrated, ladderDensity: "normal" });
  });

  it("프리셋 기준은 기본이 금액이고 모르는 값이면 금액이며 금액·매수·매도는 그대로 읽는다", () => {
    expect(DEFAULT_ORDER_SETTINGS.presetMode).toBe("amount");
    expect(parseOrderSettings({}).presetMode).toBe("amount");
    expect(parseOrderSettings({ presetMode: "bogus" }).presetMode).toBe("amount");
    expect(parseOrderSettings({ presetMode: 1 }).presetMode).toBe("amount");
    expect(parseOrderSettings({ presetMode: "amount" }).presetMode).toBe("amount");
    expect(parseOrderSettings({ presetMode: "buy" }).presetMode).toBe("buy");
    expect(parseOrderSettings({ presetMode: "sell" }).presetMode).toBe("sell");
  });

  it("호가 사이 빈 가격 건너뛰기는 기본이 꺼짐이고 옛 저장값에 없거나 불이 아니면 꺼짐이며 있으면 그 값이다", () => {
    expect(DEFAULT_ORDER_SETTINGS.skipSpreadGap).toBe(false);
    expect(parseOrderSettings({ amountPresets: [1, 2, 3, 4] }).skipSpreadGap).toBe(false);
    expect(parseOrderSettings({ skipSpreadGap: "yes" }).skipSpreadGap).toBe(false);
    expect(parseOrderSettings({ skipSpreadGap: 1 }).skipSpreadGap).toBe(false);
    expect(parseOrderSettings({ skipSpreadGap: true }).skipSpreadGap).toBe(true);
    expect(parseOrderSettings({ skipSpreadGap: false }).skipSpreadGap).toBe(false);
  });

  it("마지막 수량 유지는 기본이 켜짐이고 옛 저장값에 없거나 깨졌으면 켜짐이며 있으면 그 값이다", () => {
    expect(DEFAULT_ORDER_SETTINGS.keepLastEntry).toBe(true);
    expect(parseOrderSettings({ amountPresets: [1, 2, 3, 4] }).keepLastEntry).toBe(true);
    expect(parseOrderSettings({ keepLastEntry: "no" }).keepLastEntry).toBe(true);
    expect(parseOrderSettings({ keepLastEntry: 0 }).keepLastEntry).toBe(true);
    expect(parseOrderSettings({ keepLastEntry: false }).keepLastEntry).toBe(false);
    expect(parseOrderSettings({ keepLastEntry: true }).keepLastEntry).toBe(true);
  });

  it("계좌번호 가리기는 기본이 켜짐이고 옛 저장값에 없거나 깨졌으면 켜짐이다", () => {
    expect(DEFAULT_ORDER_SETTINGS.maskAccount).toBe(true);
    expect(parseOrderSettings({ amountPresets: [1, 2, 3, 4] }).maskAccount).toBe(true);
    expect(parseOrderSettings({ maskAccount: "no" }).maskAccount).toBe(true);
    expect(parseOrderSettings({ maskAccount: false }).maskAccount).toBe(false);
    expect(parseOrderSettings({ maskAccount: true }).maskAccount).toBe(true);
  });

  it("주문 소리는 기본이 켜짐이고 옛 저장값에 없거나 깨졌으면 켜짐이며 있으면 그 값이다", () => {
    expect(DEFAULT_ORDER_SETTINGS.sound).toBe(true);
    expect(parseOrderSettings({ amountPresets: [1, 2, 3, 4] }).sound).toBe(true);
    expect(parseOrderSettings({ sound: "no" }).sound).toBe(true);
    expect(parseOrderSettings({ sound: 0 }).sound).toBe(true);
    expect(parseOrderSettings({ sound: false }).sound).toBe(false);
    expect(parseOrderSettings({ sound: true }).sound).toBe(true);
  });

  it("주문 경로는 옛 값에 없거나 모르는 값이면 SOR이고 KRX·NXT는 그대로 읽는다", () => {
    expect(DEFAULT_ORDER_SETTINGS.venue).toBe("combined");
    expect(parseOrderSettings({ amountPresets: [1, 2, 3, 4] }).venue).toBe("combined");
    expect(parseOrderSettings({ venue: "bogus" }).venue).toBe("combined");
    expect(parseOrderSettings({ venue: 3 }).venue).toBe("combined");
    expect(parseOrderSettings({ venue: "combined" }).venue).toBe("combined");
    expect(parseOrderSettings({ venue: "krx" }).venue).toBe("krx");
    expect(parseOrderSettings({ venue: "nxt" }).venue).toBe("nxt");
  });

  it("금액 프리셋이 없거나 깨지면 기본값이고 올바르면 그대로 읽는다", () => {
    expect(DEFAULT_ORDER_SETTINGS.amountPresets).toEqual([100, 500, 1_000]);
    expect(parseOrderSettings({}).amountPresets).toEqual([100, 500, 1_000]);
    expect(parseOrderSettings({ amountPresets: [1, 2] }).amountPresets).toEqual([100, 500, 1_000]);
    expect(parseOrderSettings({ amountPresets: [1, 0, 3] }).amountPresets).toEqual([100, 500, 1_000]);
    expect(parseOrderSettings({ amountPresets: [1, 2.5, 3] }).amountPresets).toEqual([100, 500, 1_000]);
    expect(parseOrderSettings({ amountPresets: [20, 30, 40] }).amountPresets).toEqual([20, 30, 40]);
  });

  it("네 개로 저장된 금액 프리셋은 앞의 세 개를 남긴다", () => {
    expect(parseOrderSettings({ amountPresets: [20, 30, 40, 50] }).amountPresets).toEqual([20, 30, 40]);
    expect(parseOrderSettings({ amountPresets: [20, 30, 40, 0] }).amountPresets).toEqual([20, 30, 40]);
  });

  it("금액 프리셋은 0, 빈 값, 소수, 상한 초과를 받지 않는다", () => {
    expect(withAmountPreset(DEFAULT_ORDER_SETTINGS, 1, "75").amountPresets).toEqual([100, 75, 1_000]);
    for (const text of ["0", "", " ", "1.5", String(MAX_PRESET_AMOUNT_MAN + 1), "-3", "abc"]) expect(withAmountPreset(DEFAULT_ORDER_SETTINGS, 0, text)).toBe(DEFAULT_ORDER_SETTINGS);
    expect(withAmountPreset(DEFAULT_ORDER_SETTINGS, 0, String(MAX_PRESET_AMOUNT_MAN)).amountPresets[0]).toBe(MAX_PRESET_AMOUNT_MAN);
  });

  it("고른 계좌는 기본이 없음이고 문자열이 아니거나 비었으면 없음이다", () => {
    expect(DEFAULT_ORDER_SETTINGS.account).toBeNull();
    expect(parseOrderSettings({ account: 3 }).account).toBeNull();
    expect(parseOrderSettings({ account: "" }).account).toBeNull();
    expect(parseOrderSettings({ account: "ref-b" }).account).toBe("ref-b");
  });
});

it("주문 확인은 기본이 꺼짐이고 저장한 값을 되살린다", () => {
  expect(DEFAULT_ORDER_SETTINGS.confirmOrders).toBe(false);
  expect(parseOrderSettings({}).confirmOrders).toBe(false);
  expect(parseOrderSettings({ confirmOrders: "yes" }).confirmOrders).toBe(false);
  expect(parseOrderSettings(JSON.parse(JSON.stringify({ ...DEFAULT_ORDER_SETTINGS, confirmOrders: true }))).confirmOrders).toBe(true);
});

it("옛 설정에 남은 비율 매수 미수 포함 키는 오류 없이 무시한다", () => {
  const legacy = JSON.parse(JSON.stringify({ ...DEFAULT_ORDER_SETTINGS, includeMarginInBuyRatio: true, keepLastEntry: false }));
  const parsed = parseOrderSettings(legacy);
  expect(parsed).toEqual({ ...DEFAULT_ORDER_SETTINGS, keepLastEntry: false });
  expect("includeMarginInBuyRatio" in parsed).toBe(false);
  expect(parseOrderSettings({ includeMarginInBuyRatio: "yes" })).toEqual(DEFAULT_ORDER_SETTINGS);
});
