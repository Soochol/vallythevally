import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import type { Screen } from "../api/generated/Screen";
import init, * as script from "../wasm/script/script.js";
import { customOutputs } from "../chart/indicators/custom";
import { codeStamp, conditionHold, customClaim, type CustomCondition, defaultChoice, pickerChoices, screenHold, type Shelf, type ShelfEntry } from "./customCondition";
import { brokenUses, followRenames, refsOf, renamedScreen, type RenameMemory, replacedCondition, usedOutputs } from "./customFollow";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../wasm/script/script_bg.wasm", import.meta.url)) });
});

const entryOf = (source: string, extra: Partial<ShelfEntry> = {}): ShelfEntry => {
  const read = script.analyzeIndicator(source);
  return { id: "mine", name: "내 것", source, definition: read.ok ? read.indicator : null, ...extra };
};

const shelfOf = (source: string, extra: Partial<ShelfEntry> = {}): Shelf => ({ status: "ready", entries: [entryOf(source, extra)] });

const SOURCE = 'n = param(3, 2, 20, label="기간")\navg = sma(close, n)\nsignal = close > avg\nplot(avg, "평균")';

const holds = (name: string, params?: Record<string, number>): CustomCondition => ({ kind: "custom_indicator", period: "D", recentBars: 1, indicatorId: "mine", output: { from: "variable", name }, test: { kind: "holds" }, ...(params ? { params } : {}) });

const above = (name: string, against: string): CustomCondition => ({ ...holds(name), test: { kind: "compare", op: "above", against: { kind: "output", output: { from: "variable", name: against } } } });

const screenOf = (...conditions: CustomCondition[]): Screen => ({ id: "s", name: "조건식", conditions, markets: ["kospi"], exclude: [] });

describe("고를 값", () => {
  const choices = (source: string) => entryOf(source).definition!.choices;

  it("맞다·아니다를 먼저 보이고 마지막 참거짓 변수를 고른다", () => {
    const found = choices(SOURCE);
    expect(pickerChoices(found).map((choice) => choice.name)).toEqual(["signal", "n", "avg", "평균"].filter((name) => found.some((choice) => choice.name === name)));
    expect(defaultChoice(found)?.name).toBe("signal");
  });

  it("참거짓 변수가 없으면 마지막 숫자 변수, 그것도 없으면 마지막 표시와 선을 고른다", () => {
    expect(defaultChoice(choices('a = close\nb = open\nplot(a, "선")'))?.name).toBe("b");
    expect(defaultChoice(choices('mark(close > open, "양봉")\nplot(close, "종가")'))).toMatchObject({ from: "mark", name: "양봉" });
    expect(defaultChoice(choices('plot(open, "시가")\nplot(close, "종가")'))).toMatchObject({ from: "plot", name: "종가" });
  });
});

describe("끊긴 조건", () => {
  const messageOf = (condition: CustomCondition, shelf: Shelf) => conditionHold(condition, shelf);

  it.each([
    ["x = close\nsignal = x > foreign_net", "`foreign_net`를 쓰는 지표로는 종목을 찾을 수 없습니다. 가격·거래량·거래대금·프로그램·고래·VI만 쓰는 지표를 고르세요."],
    ['x = close\nsignal = x > tf("1W", close)', "`tf`를 쓰는 지표로는 종목을 찾을 수 없습니다. 봉 주기는 조건에서 고르세요."],
    ['x = close\nsignal = x > tf("5m", close)', "`tf`를 쓰는 지표로는 종목을 찾을 수 없습니다. 봉 주기는 조건에서 고르세요."],
    ['x = close\nsignal = x > symbol("000660", close)', "`symbol`을 쓰는 지표로는 종목을 찾을 수 없습니다. 찾는 종목의 가격·거래량·거래대금·프로그램·고래·VI만 쓰는 지표를 고르세요."],
  ])("찾을 수 없는 지표는 서버가 거절하는 까닭 그대로를 알린다", (source, refusal) => {
    const read = script.indicatorVerdict(source, { output: { from: "variable", name: "signal" }, test: { kind: "holds" } }, [], new Float64Array(), 1, null);
    expect(read).toEqual({ kind: "refused", key: null, message: refusal });
    expect(messageOf(holds("signal"), shelfOf(source))).toMatchObject({ kind: "broken", message: refusal.replaceAll("`", "") });
  });

  it("지표를 지우면 끊기고 되살리면 다시 찾는다", () => {
    expect(messageOf(holds("signal"), { status: "ready", entries: [] })?.kind).toBe("broken");
    expect(messageOf(holds("signal"), shelfOf(SOURCE))).toBeNull();
  });

  it("목록을 불러오는 중과 코드를 저장하는 중은 지운 것으로 보지 않고 기다린다", () => {
    expect(messageOf(holds("signal"), { status: "loading", entries: [] })?.kind).toBe("waiting");
    expect(messageOf(holds("signal"), { status: "error", entries: [] })?.kind).toBe("waiting");
    expect(messageOf(holds("signal"), shelfOf(SOURCE, { unsaved: "saving" }))?.kind).toBe("waiting");
    expect(messageOf(holds("signal"), shelfOf(SOURCE, { unsaved: "failed" }))?.kind).toBe("broken");
  });

  it.each([
    ["오류가 있는 코드", "signal = close >", holds("signal")],
    ["없어진 변수", "other = close > open\nplot(close, \"종가\")", holds("signal")],
    ["숫자로 바뀐 값", 'signal = close\nplot(signal, "선")', holds("signal")],
    ["참거짓으로 바뀐 견줄 값", 'fast = close\nslow = close > open\nplot(fast, "선")', above("fast", "slow")],
    ["없어진 견줄 값", 'fast = close\nplot(fast, "선")', above("fast", "slow")],
    ["없는 숫자 설정", SOURCE, holds("signal", { m: 4 })],
    ["범위를 벗어난 숫자 설정", SOURCE, holds("signal", { n: 99 })],
  ])("%s은 끊긴 것으로 본다", (_, source, condition) => {
    expect(messageOf(condition, shelfOf(source))?.kind).toBe("broken");
  });

  it("일봉에서만 되는 지표를 다른 주기에 두면 그 이유를 보인다", () => {
    const shelf = shelfOf("signal = program_net > 0");
    expect(messageOf(holds("signal"), shelf)).toBeNull();
    expect(messageOf({ ...holds("signal"), period: "1m" }, shelf)).toMatchObject({ kind: "broken", message: "program_net를 쓰는 지표로는 일봉에서만 종목을 찾을 수 있습니다. 봉 주기를 일봉으로 고르세요." });
  });

  it("조건검색이 못 쓰는 지표는 그 이유를 보인다", () => {
    const entry = entryOf(SOURCE);
    const shelf: Shelf = { status: "ready", entries: [{ ...entry, definition: { ...entry.definition!, unscreenable: "`vwap`은 조건식에서 쓸 수 없습니다." } }] };
    expect(messageOf(holds("signal"), shelf)).toMatchObject({ kind: "broken", message: "vwap은 조건식에서 쓸 수 없습니다." });
  });

  it("고칠 수 있는 지표는 그 코드를, 불러오지 못한 목록은 다시 불러오기를 알려 주고 지운 지표에는 없다", () => {
    expect(messageOf(holds("gone"), shelfOf(SOURCE))?.remedy).toEqual({ kind: "code", indicatorId: holds("gone").indicatorId });
    expect(messageOf(holds("signal"), { status: "error", entries: [] })?.remedy).toEqual({ kind: "reload" });
    expect(messageOf(holds("signal"), { status: "ready", entries: [] })?.remedy).toBeUndefined();
  });

  it("조건식 안의 끊긴 조건은 몇 번째인지 알리고 하나라도 끊기면 전체를 멈춘다", () => {
    expect(screenHold(screenOf(holds("signal"), holds("gone")), shelfOf(SOURCE))?.message).toContain("조건 2");
    expect(screenHold(screenOf(holds("signal")), shelfOf(SOURCE))).toBeNull();
  });

  it("코드가 바뀌면 다시 찾을 표시가 바뀐다", () => {
    const screen = screenOf(holds("signal"));
    expect(codeStamp(screen, shelfOf(SOURCE))).not.toBe(codeStamp(screen, shelfOf(SOURCE.replace("close > avg", "close < avg"))));
    expect(codeStamp({ conditions: [] }, shelfOf(SOURCE))).toBe("");
  });
});

describe("이름 따라 바꾸기", () => {
  const follow = (screen: Screen, sources: readonly string[], memory: RenameMemory = new Map()) => sources.reduce((held, source) => {
    const renames = followRenames(held.conditions.map((condition) => refsOf(condition as CustomCondition)), shelfOf(source), memory);
    return renamedScreen(held, renames);
  }, screen);
  const outputs = (screen: Screen) => screen.conditions.map((condition) => (condition as CustomCondition).output.name);

  it("변수 이름을 바꾸면 조건식이 따라가고 되돌려도 따라간다", () => {
    const renamed = SOURCE.replaceAll("signal", "picked");
    const memory: RenameMemory = new Map();
    const followed = follow(screenOf(holds("signal")), [SOURCE, renamed], memory);
    expect(outputs(followed)).toEqual(["picked"]);
    expect(outputs(follow(followed, [SOURCE], memory))).toEqual(["signal"]);
  });

  it("여러 번 저장하며 바꾼 이름도 따라가고 중간의 틀린 코드는 건드리지 않는다", () => {
    const steps = ["signal", "sig", "pi", "picked"].map((name) => SOURCE.replace("signal", name));
    const followed = follow(screenOf(holds("signal")), [steps[0]!, "signal = close >", ...steps.slice(1)]);
    expect(outputs(followed)).toEqual(["picked"]);
  });

  it("계산만 고치면 그대로 둔다", () => {
    const screen = screenOf(holds("signal"));
    expect(follow(screen, [SOURCE, SOURCE.replace("close > avg", "close < avg")])).toBe(screen);
  });

  it.each([
    ["이름과 계산을 함께 바꾸면", "n = param(3, 2, 20)\navg = sma(close, n)\npicked = close < avg\nplot(avg, \"평균\")"],
    ["같은 계산의 새 이름이 둘이면", "n = param(3, 2, 20)\navg = sma(close, n)\npicked = close > avg\nsell = close > avg\nplot(avg, \"평균\")"],
    ["값을 지우면", "n = param(3, 2, 20)\navg = sma(close, n)\nplot(avg, \"평균\")"],
  ])("%s 저절로 고르지 않는다", (_, after) => {
    const screen = screenOf(holds("signal"));
    expect(follow(screen, [SOURCE, after])).toBe(screen);
  });

  it("견줄 값과 숫자 설정 이름도 따라간다", () => {
    const before = "len = param(3, 2, 20)\nfast = sma(close, len)\nslow = sma(close, 9)\nplot(fast, \"빠름\")";
    const after = "span = param(3, 2, 20)\nquick = sma(close, span)\nslow = sma(close, 9)\nplot(quick, \"빠름\")";
    const followed = follow(screenOf({ ...above("slow", "fast"), params: { len: 4 } }), [before, after]);
    expect(followed.conditions[0]).toMatchObject({ test: { against: { output: { name: "quick" } } }, params: { span: 4 } });
  });

  const unnamed = (...specs: readonly string[]) => specs.map((spec, at) => `v${at} = sma(close, param(${spec}))`).join("\n") + "\nsignal = close > v0";
  const moved = (before: string, after: string, params: Record<string, number>) => (follow(screenOf(holds("signal", params)), [before, after]).conditions[0] as CustomCondition).params;

  it.each([
    ["위에 하나를 더하면", ["5, 2, 50"], ["9, 2, 90", "5, 2, 50"], { "#0": 7 }, { "#1": 7 }],
    ["위에 하나를 더하면 값 둘이 함께", ["5, 2, 50", "6, 2, 60"], ["9, 2, 90", "5, 2, 50", "6, 2, 60"], { "#0": 7, "#1": 8 }, { "#1": 7, "#2": 8 }],
    ["위의 것을 지우면", ["9, 2, 90", "5, 2, 50"], ["5, 2, 50"], { "#1": 7 }, { "#0": 7 }],
    ["위의 것을 지우면 남은 값만", ["9, 2, 90", "5, 2, 50"], ["5, 2, 50"], { "#0": 11, "#1": 7 }, { "#0": 7 }],
    ["순서를 바꾸면", ["9, 2, 90", "5, 2, 50"], ["5, 2, 50", "9, 2, 90"], { "#1": 7 }, { "#0": 7 }],
  ])("이름 없는 숫자 설정은 %s 값이 그 설정을 따라간다", (_, before, after, params, expected) => {
    expect(moved(unnamed(...before), unnamed(...after), params)).toEqual(expected);
  });

  it.each([
    ["기본값을 고치면", ["5, 2, 50"], ["6, 2, 50"]],
    ["범위를 고치면", ["5, 2, 50"], ["5, 2, 60"]],
    ["같은 설정이 둘일 때 하나를 고치면", ["5, 2, 50", "5, 2, 50"], ["6, 2, 50", "5, 2, 50"]],
    ["다른 설정과 같게 고치면", ["5, 2, 50", "6, 2, 50"], ["6, 2, 50", "6, 2, 50"]],
    ["옮겨 갈 자리가 둘이면", ["5, 2, 50", "5, 2, 50"], ["9, 2, 90", "5, 2, 50", "5, 2, 50"]],
  ])("이름 없는 숫자 설정은 %s 값을 제자리에 둔다", (_, before, after) => {
    expect(moved(unnamed(...before), unnamed(...after), { "#0": 7 })).toEqual({ "#0": 7 });
  });

  it("쓰지 않게 된 설정의 기억은 버려 나중에 같은 자리에 둔 값을 옮기지 않는다", () => {
    const memory: RenameMemory = new Map();
    const [before, after] = [unnamed("5, 2, 50"), unnamed("9, 2, 90", "5, 2, 50")];
    follow(screenOf(holds("signal", { "#0": 7 })), [before], memory);
    follow(screenOf(holds("signal")), [after], memory);
    const chosen = screenOf(holds("signal", { "#0": 12 }));
    expect(follow(chosen, [after], memory)).toBe(chosen);
  });

  it("저절로 못 고른 조건은 바꿀 것을 골라 고친다", () => {
    const screen = screenOf(holds("signal", { m: 4 }));
    const uses = brokenUses([screen], entryOf("n = param(3, 2, 20)\npicked = close > n\nplot(close, \"종가\")"));
    expect(uses.map((use) => use.slot.kind)).toEqual(["output", "param"]);
    expect(uses[0]!.options.map((option) => option.value)).toEqual(["variable:picked"]);
    const fixed = replacedCondition(replacedCondition(uses[0]!.condition, uses[0]!.slot, "variable:picked"), uses[1]!.slot, "n");
    expect(fixed).toMatchObject({ output: { name: "picked" }, params: { n: 4 } });
    expect(replacedCondition(uses[1]!.condition, uses[1]!.slot, "")).not.toHaveProperty("params");
  });

  it("조건식이 쓰는 값을 모은다", () => {
    expect([...usedOutputs([screenOf(above("avg", "n"))], "mine")]).toEqual(["variable:avg", "variable:n"]);
  });
});

it.each([
  [{ kind: "holds" }, "signal 맞은"],
  [{ kind: "compare", op: "cross_up", against: { kind: "value", value: 30 } }, "signal 값이 30을 위로 돌파한"],
  [{ kind: "compare", op: "cross_down", against: { kind: "value", value: 70 } }, "signal 값이 70을 아래로 돌파한"],
  [{ kind: "compare", op: "above", against: { kind: "output", output: { from: "variable", name: "avg" } } }, "signal 값이 avg보다 큰"],
  [{ kind: "compare", op: "below", against: { kind: "value", value: 1500 } }, "signal 값이 1,500보다 작은"],
] as const)("조건 문장 %#", (test, sentence) => {
  expect(customClaim({ output: { from: "variable", name: "signal" }, test })).toBe(sentence);
});

it("엔진의 조건 판정은 차트가 그리는 값과 같다", () => {
  const source = 'avg = sma(close, 3)\nmark(close > avg, "위")\nplot(avg, "평균")';
  const closes = [10, 12, 11, 15, 9, 8, 14, 16, 13, 17];
  const t = Float64Array.from(closes, (_, at) => Date.UTC(2026, 0, 5 + at) / 1000);
  const c = Float64Array.from(closes);
  const nothing = new Float64Array(c.length).fill(Number.NaN);
  const read = script.analyzeIndicator(source);
  if (!read.ok) throw new Error(read.diagnostics[0]!.message);
  const columns = new Map(customOutputs(read.indicator).map((output) => [output.id, output.column]));
  const run = new script.IndicatorRun(source, [], new Float64Array(), t, c, c, c, c, c, nothing, [], new Float64Array(), "D", [], new Uint32Array(), new Float64Array(), new Uint8Array());
  const marked = run.line(columns.get("mark:위")!);
  const average = run.line(columns.get("plot:평균")!);
  run.free();
  const matches = (rule: script.ScriptRule) => [...script.indicatorMatches(source, rule, [], new Float64Array(), t, c, c, c, c, c, nothing)].map(Boolean);
  expect(matches({ output: { from: "mark", name: "위" }, test: { kind: "holds" } })).toEqual([...marked].map((value) => !Number.isNaN(value) && value !== 0));
  expect(matches({ output: { from: "variable", name: "avg" }, test: { kind: "compare", op: "above", against: { kind: "value", value: 12 } } })).toEqual([...average].map((value) => value > 12));
});
