import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, * as script from "../../../../wasm/script/script.js";
import { convertPine, looksLikePine } from "./convert";
import { PINE_PAIRS } from "./pairs";
import type { PineContext } from "./types";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const differs = (name: string) => PINE_PAIRS.get(name)!.differs!;

function convert(lines: readonly string[], context: Partial<PineContext> = {}) {
  const out = convertPine(lines.join("\n"), { analyze: script.analyzeIndicator, ...context });
  if (out.movedLines > 0) {
    const analysis = script.analyzeIndicator(out.source);
    expect(analysis.ok ? [] : analysis.diagnostics.map((one) => `${one.line}: ${one.message}`), out.source).toEqual([]);
  }
  return out;
}

const v5 = (...lines: string[]) => convert(["//@version=5", ...lines]);
const v6 = (...lines: string[]) => convert(["//@version=6", ...lines]);
const body = (source: string) => source.split("\n").filter((line) => line !== "" && !line.startsWith("#@version"));
const code = (source: string) => body(source).filter((line) => !line.startsWith("#")).map((line) => line.split("  # ")[0]);
const reasonOf = (source: string, written: string) => source.split("\n").find((line) => line.startsWith(`# ${written}  ← `))?.split("  ← ")[1];

describe("문장 옮기기", () => {
  it("indicator는 이름 주석이 되고 제목과 겹침 여부를 알려 준다", () => {
    const out = v5('indicator("내 지표", "짧게", true)', "plot(close)");
    expect(body(out.source)).toEqual(["# 지표 이름: 내 지표", "plot(close)"]);
    expect([out.title, out.overlay, out.movedLines, out.refusedLines]).toEqual(["내 지표", true, 1, 0]);
    expect(v5('indicator("x")', "plot(close)").overlay).toBe(false);
    expect([convert(["plot(close)"]).title, convert(["plot(close)"]).overlay]).toEqual([null, null]);
  });

  it("다른 시간대 지표는 아무 줄도 옮기지 않는다", () => {
    const out = v5('indicator("x", timeframe="D")', "plot(close)");
    expect(out.movedLines).toBe(0);
    expect(reasonOf(out.source, "plot(close)")).toContain("timeframe");
    expect(v5('indicator("x", timeframe="")', "plot(close)").movedLines).toBe(1);
  });

  it("선언과 다시 대입, 빈 줄과 주석을 남긴다", () => {
    const out = v5("// 머리말", "", "float total = close // 처음", "total := total + open", "total -= low", "total *= 2", "total /= 2.0", "const int n = 3", "plot(total + n)");
    expect(out.source.split("\n")).toEqual(["#@version=5", "# 머리말", "", "total = close  # 처음", "total = total + open", "total -= low", "total *= 2", "total /= 2.0", "n = 3", 'plot(total + n, "선 1")']);
  });

  it("plot의 제목, 이름, offset", () => {
    const out = v5("x = close", "plot(x)", "plot(x)", 'plot(open, "선")', 'plot(high, title="선")', "plot(low, offset=-3)", 'h = hline(70, "선")');
    expect(code(out.source).slice(1)).toEqual(["plot(x)", 'plot(x, "선 1")', 'plot(open, "선")', 'plot(high, "선 2")', "plot(low, shift=-3)", 'plot(70, "선 3")']);
  });

  it("입력에서 온 offset은 고정하고 다름을 적는다", () => {
    const out = v5('d = input.int(26, "이동")', "plot(close, offset=d - 1)");
    expect(out.source).toContain('plot(close, shift=25)  # 파인과 다름: `offset`은 25로 고정해');
    expect(out.differingLines).toBe(1);
  });

  it("이미 있는 이름과 선 이름을 피한다", () => {
    const out = convert(["x = close", 'plot(x, "종가")'], { takenNames: new Set(["x"]), takenLabels: new Set(["종가"]) });
    expect(code(out.source)).toEqual(["x_2 = close", 'plot(x_2, "종가 2")']);
  });

  it("plotshape는 mark가 되고 옮길 수 없는 자리는 남긴다", () => {
    const out = v5("up = close > open", 'plotshape(up, title="오름", location=location.belowbar)', 'plotshape(up, text="▲\\n", color=color.red)', "plotshape(up, location=location.top)", "plotshape(up, offset=1)", "plotshape(close)");
    expect(code(out.source)).toEqual(["up = close > open", 'mark(up, "오름", at="below")', 'mark(up, "▲", at="above")']);
    expect(out.refusedLines).toBe(3);
  });

  it("bgcolor와 barcolor는 조건만 background와 bar_color로 옮긴다", () => {
    const out = v5("up = close > open", "bgcolor(up ? color.new(color.green, 80) : na)", 'barcolor(up and volume > 0 ? #00ff00 : na, title="매수세")', "bgcolor(close > open ? na : color.red)", 'barcolor(color=up ? color.rgb(1, 2, 3) : color(na), title="매수세")', "bgcolor(up ? color.red : na, show_last=10)");
    expect(code(out.source)).toEqual(["up = close > open", 'background(up, "배경색 1")', 'bar_color(up and volume > 0, "매수세")', 'background(not (close > open), "배경색 2")', 'bar_color(up, "매수세 2")', 'background(up, "배경색 3")']);
    expect(out.source).toContain("show_last");
    expect([out.refusedLines, out.differingLines]).toEqual([0, 0]);
  });

  it("위에서 이름에 담은 한 가지 색도 색으로 알아본다", () => {
    const out = v5("bull = color.green", "color bear = color.new(color.red, 70)", 'pick = input.color(color.blue, "색")', "soft = color.new(bull, 80)", "none = color.new(bull, 100)", "up = close > open", "bgcolor(up ? soft : none)", "barcolor(up ? na : bear)", "bgcolor(up ? pick : na)");
    expect(code(out.source)).toEqual(["up = close > open", 'background(up, "배경색 1")', 'bar_color(not up, "봉 색 1")', 'background(up, "배경색 2")']);
  });

  it("background와 bar_color라는 파인 이름은 바꿔서 칠하는 함수와 겹치지 않는다", () => {
    const out = v5("background = close > open", "bar_color = close < open", "bgcolor(background ? color.red : na)", "barcolor(bar_color ? color.red : na)");
    expect(code(out.source)).toEqual(["background_2 = close > open", "bar_color_2 = close < open", 'background(background_2, "배경색 1")', 'bar_color(bar_color_2, "봉 색 1")']);
  });

  it.each([
    ["bgcolor(color.new(color.red, 80))", "조건 없이"],
    ["barcolor(#ff0000)", "조건 없이"],
    ["bgcolor(na)", "그리지 않는"],
    ["bgcolor(up ? na : color.new(color.red, 100))", "그리지 않는"],
    ["bgcolor(up ? color.red : na, display=display.none)", "그리지 않는"],
    ["bgcolor(up ? color.green : color.red)", "여러 색"],
    ["barcolor(up ? color.green : down ? color.red : na)", "여러 색"],
    ["bgcolor(up ? (down ? color.red : na) : na)", "여러 색"],
    ["bgcolor(up ? color.from_gradient(close, 0, 1, color.red, color.blue) : na)", "봉마다"],
    ["bgcolor(up ? color.new(color.red, close) : na)", "봉마다"],
    ["bgcolor(up ? chosen : na)", "`chosen`"],
    ["bgcolor(chosen)", "`chosen`"],
    ["bgcolor(up ? twice : na)", "`twice`"],
    ["bgcolor(up ? nowhere : na)", "알 수 없습니다"],
    ["bgcolor(up ? close : na)", "색을 알 수 없는"],
    ["bgcolor(close ? color.red : na)", "조건이 아닌"],
    ["bgcolor(up ? color.red : na, offset=1)", "offset"],
    ["bgcolor(ta.rma(close, 3) > 0 ? color.red : na)", "`ta.rma`"],
    ["x = bgcolor(up ? color.red : na)", "그린 것을 담는"],
  ])("%s 은 이유를 적고 남긴다", (written, reason) => {
    const out = v5("up = close > open", "down = close < open", "chosen = up ? color.red : na", "twice = color.red", "twice := color.blue", written);
    expect(reasonOf(out.source, written)).toContain(reason);
    expect(code(out.source)).toEqual(["up = close > open", "down = close < open"]);
  });

  it("alertcondition은 alert가 되고 메시지를 버렸으면 알린다", () => {
    const out = v5("up = close > open", 'alertcondition(up, "오름", "{{ticker}} 올랐습니다") // 신호', "alertcondition(message='x', title='내림\\n \\\"세게\\\"', condition=close < open)", 'alertcondition(ta.crossover(close, open), "돌파")', 'alertcondition(up, "빈 메시지", "")');
    expect(body(out.source)).toEqual([
      "up = close > open",
      'alert(up, "오름")  # 신호 · 알림 메시지는 옮기지 않았습니다',
      'alert(close < open, "내림 \\"세게\\"")  # 알림 메시지는 옮기지 않았습니다',
      'alert(cross_up(close, open), "돌파")',
      'alert(up, "빈 메시지")',
    ]);
    expect([out.movedLines, out.refusedLines, out.differingLines]).toEqual([5, 0, 0]);
  });

  it("alertcondition의 제목이 겹치면 처음 옮긴 것만 두고 나머지는 남긴다", () => {
    const again = 'alertcondition(close < open, "신호")';
    const out = v5("plot(close, ' 신호')", 'alertcondition(ta.rma(close, 3) > 0, "신호")', 'alertcondition(close > open, "신호")', again);
    expect(code(out.source)).toEqual(['plot(close, "신호")', 'alert(close > open, "신호")']);
    expect(reasonOf(out.source, again)).toBe("제목이 같은 알림이 이미 있어 옮길 수 없습니다");
    const taken = convert([again], { takenAlerts: new Set(["신호"]), takenLabels: new Set(["신호"]) });
    expect(reasonOf(taken.source, again)).toContain("제목이 같은");
  });

  it("alert라는 파인 이름은 바꿔서 알리는 함수와 겹치지 않는다", () => {
    const out = v5("alert = close > open", 'alertcondition(alert, "오름")');
    expect(code(out.source)).toEqual(["alert_2 = close > open", 'alert(alert_2, "오름")']);
  });

  it("알림은 선과 따로 16개까지만 옮긴다", () => {
    const out = v5(...Array.from({ length: 16 }, (_, i) => `plot(close + ${i})`), ...Array.from({ length: 18 }, (_, i) => `alertcondition(close > ${i}, "알림 ${i}")`));
    expect([out.movedLines, out.refusedLines]).toEqual([32, 2]);
    expect(reasonOf(out.source, 'alertcondition(close > 17, "알림 17")')).toBe("알림은 16개까지 만듭니다");
  });

  it("fill은 선 이름의 값을 쓰고 민 선은 지난 값을 쓴다", () => {
    const out = v5("m = ta.sma(close, 5)", "a = plot(m, offset=2)", "b = plot(open, display=display.none)", 'fill(a, b, color.red, "면")', "c = plot(close, offset=-1)", 'fill(a, c, title="x")', 'fill(a, b, 70, 30, color.red, color.blue)');
    expect(code(out.source)).toEqual(["m = sma(close, 5)", "plot(m, shift=2)", "plot(close, shift=-1)", 'fill(m[2], open, "면")'].sort((x, y) => out.source.indexOf(x!) - out.source.indexOf(y!)));
    expect(out.source).toContain("마지막 봉 뒤는 칠하지 않습니다");
    expect(reasonOf(out.source, "b = plot(open, display=display.none)")).toBe("화면에 그리지 않는 선입니다");
    expect(reasonOf(out.source, 'fill(a, c, title="x")')).toContain("왼쪽으로 민");
    expect(reasonOf(out.source, "fill(a, b, 70, 30, color.red, color.blue)")).toContain("번지는");
  });

  it("선을 그린 뒤 값이 바뀌면 그 면은 남긴다", () => {
    const out = v5("x = close", "a = plot(x)", "b = plot(open)", "x := high", "fill(a, b)");
    expect(reasonOf(out.source, "fill(a, b)")).toContain("`x` 값이 바뀌어");
  });

  it("입력은 param이 되고 없던 범위는 알려 준다", () => {
    const out = v5('n = input.int(14, "길이")', 'k = input.float(2.0, "배수", minval=0.5, maxval=4, step=0.1)', "z = input.float(-1.5)", "m = input(3, 'm')", "s = input.source(hlc3)", "on = input.bool(true)", "plot(ta.sma(s, n) * k + z + m)", "plot(on ? 1 : 0)");
    expect(code(out.source).slice(0, 6)).toEqual(['n = param(14, 1, 100, label="길이")', 'k = param(2.0, 0.5, 4.0, step=0.1, label="배수")', "z = param(-1.5, -100.0, 100.0)", 'm = param(3, 1, 100, label="m")', "s = hlc3", "on = True"]);
    expect(out.source).toContain("s = hlc3  # 차트 설정에서 고르는 값은 hlc3로 고정했습니다");
    expect(out.source).not.toContain('label="배수")  #');
    expect(out.differingLines).toBe(0);
  });

  it("고르는 목록이 있는 입력과 다른 종류의 입력은 남긴다", () => {
    const out = v5("a = input.int(1, options=[1, 2])", 'b = input.int(1, "b", [1, 2])', 'c = input.string("x")', "d = input(close)", "e = input.source(myown)");
    expect(out.movedLines).toBe(0);
    expect(out.refusedLines).toBe(5);
  });

  it.each([
    ["varip b = 0", "varip"],
    ["var a = array.new_float(0)", "배열"],
    ["var line a = na", "직접 그리는"],
    ["f(x) => x * 2", "직접 만든 함수"],
    ["import a/b/1 as c", "라이브러리"],
    ['strategy.entry("L", strategy.long)', "매매"],
    ['d = request.security(syminfo.tickerid, "D", close)', "다른 종목"],
    ["e = array.new_float(0)", "배열"],
    ["line.new(bar_index, low, bar_index, high)", "직접 그리는"],
    ["float[] g = na", "이 자료형"],
    ['alert("올랐습니다", alert.freq_once_per_bar)', "조건이 아니라 메시지"],
    ["alertcondition(close > open)", "제목이 없는"],
    ['alertcondition(close > open, message="올랐습니다")', "제목이 없는"],
    ['alertcondition(close > open, " ")', "제목이 없는"],
    ["alertcondition(close > open, title=syminfo.ticker)", "따옴표"],
    ['alertcondition(title="a")', "조건이 없는"],
    ['alertcondition(close, "a")', "조건이 아닌"],
    ['alertcondition(ta.rma(close, 3) > 0, "a")', "`ta.rma`"],
    ['warned = alertcondition(close > open, "a")', "따로 쓴"],
    ["bgcolor(color.red)", "배경색"],
    ["plotchar(close)", "모양"],
    ["h = color.red", "색 값"],
    ['i = "text"', "문자열"],
    ["j = syminfo.mintick", "종목·시간대"],
    ["k = bar_index", "봉 번호"],
    ["l = time", "시각"],
    ["m = 1, n = 2", "여러 문장"],
    ["o = ta.rma(close, 3)", "`ta.rma`와 같은 계산이 없습니다"],
    ["p = close == na", "`na`와 견주는"],
    ["q = ta.stdev(close, 5, false)", "표본"],
    ["r = ta.cci(close, 5)", "hlc3"],
    ["close * 2", "결과를 쓰지 않는"],
    ["s = unknown_thing", "알 수 없습니다"],
    ["t = ta.dmi(14, 7)", "`[a, b] = ta.dmi"],
    ["[u, v, w] = ta.dmi(14, 7)", "두 길이"],
    ["y = close[-1]", "미래참조"],
    ["z = ta.sma(close, close)", "`n`"],
  ])("%s 줄은 이유를 적고 남긴다", (written, reason) => {
    const out = v5(written, "plot(close)");
    expect(reasonOf(out.source, written)).toContain(reason);
    expect(code(out.source)).toEqual(["plot(close)"]);
    expect([out.movedLines, out.refusedLines]).toEqual([1, 1]);
  });

  it("블록은 줄마다 이유를 적고 안에서 바꾸는 이름까지 남긴다", () => {
    const out = v5("a = 1.0", "b = 2.0", "if close > open", "    a := 2", "", "// 안쪽", "    c = 3", "else", "    b := 4", "for i = 0 to 3", "    d = i", "plot(a)", "plot(b)", "plot(c)", "plot(d)", "plot(open)");
    const lines = out.source.split("\n");
    expect(lines.slice(3, 10).filter((line) => line !== "").map((line) => line.split("  ← "))).toEqual([
      ["# if close > open", "블록 안에 옮길 수 없는 줄이 있어 함께 남깁니다"],
      ["#     a := 2", "블록 안에 옮길 수 없는 줄이 있어 함께 남깁니다"],
      ["# // 안쪽", "블록 안에 옮길 수 없는 줄이 있어 함께 남깁니다"],
      ["#     c = 3", "블록 안에서 새로 만든 변수는 옮길 수 없습니다"],
      ["# else", "블록 안에 옮길 수 없는 줄이 있어 함께 남깁니다"],
      ["#     b := 4", "블록 안에 옮길 수 없는 줄이 있어 함께 남깁니다"],
    ]);
    expect(["a", "b", "c", "d"].map((name) => reasonOf(out.source, `plot(${name})`))).toEqual(["a", "b", "c", "d"].map((name) => `위에서 옮기지 못한 \`${name}\`를 씁니다`));
    expect(code(out.source)).toEqual(["a = 1.0", "b = 2.0", "plot(open)"]);
  });

  it("괄호가 안 맞는 블록 안의 대입도 놓치지 않는다", () => {
    const out = v5("x = close", "if close > open", "    y = foo(", "    x := 5", "plot(x)");
    expect(reasonOf(out.source, "plot(x)")).toContain("`x`");
  });

  it("들여쓰기가 사라진 블록 뒤로는 옮기지 않는다", () => {
    const out = v5("x = close", "if close > open", "x := open", "plot(x)");
    expect(code(out.source)).toEqual(["x = close"]);
    expect(reasonOf(out.source, "plot(x)")).toContain("들여쓰기");
  });

  it("switch를 받는 줄과 함수 정의가 만든 이름도 이어서 남긴다", () => {
    const out = v5("m = switch kind", '    "a" => close', "    => open", "g(x) =>", "    x * 2", "plot(m)", "plot(g(close))");
    expect(reasonOf(out.source, "plot(m)")).toContain("`m`");
    expect(reasonOf(out.source, "plot(g(close))")).toContain("`g`");
  });
});

describe("조용히 틀리지 않기", () => {
  it("우리 말과 겹치는 이름은 모든 곳에서 바꾼다", () => {
    const out = v5("rsi = ta.rsi(close, 14)", "sma = ta.sma(rsi, 3)", "__a = sma", "cum = __a", "range = cum", "plot(range)");
    expect(code(out.source)).toEqual(["rsi_2 = rsi(close, 14)", "sma_2 = sma(rsi_2, 3)", "v_a = sma_2", "cum_2 = v_a", "range_2 = cum_2", "plot(range_2)"]);
  });

  it("만들지 않은 이름이 우리 함수·값 이름이어도 쓰지 않는다", () => {
    const out = v5("plot(value)", "plot(sma(close, 3))", "plot(hlcc4)");
    expect(out.movedLines).toBe(0);
  });

  it("가격 이름에 다시 담으면 그 뒤로만 새 이름을 쓴다", () => {
    const out = v5("volume = volume / 1000", "plot(volume)", "plot(ta.vwap)");
    expect(code(out.source)).toEqual(["volume_2 = volume / 1000", "plot(volume_2)", 'plot(cum_day(hlc3 * volume) / cum_day(volume), "선 1")']);
  });

  it("바꾸는 이름의 지난 값은 마지막 대입 뒤에서만 쓴다", () => {
    const out = v5("x = close", "y = x[1]", "z = (x + 1)[1]", "x := x - open", "w = x[1]", "plot(w)");
    expect(reasonOf(out.source, "y = x[1]")).toBe("`x[1]`이 가리키는 값이 파인과 달라집니다");
    expect(reasonOf(out.source, "z = (x + 1)[1]")).toContain("`x[1]`");
    expect(code(out.source)).toContain("w = x[1]");
  });

  it.each([
    [5, "8 / 2", "8 / 2"],
    [6, "7 / 2", "7 / 2"],
    [5, "7 / 2", "7 // 2"],
    [5, "-7 / 2", null],
    [0, "7 / 2", null],
    [0, "8 / 2", "8 / 2"],
    [5, "7 / 2.0", "7 / 2.0"],
    [5, "math.floor(close) / 2", "close // 1 / 2"],
    [5, "math.abs(-7) / 2", "abs(-7) // 2"],
    [5, "math.round(7.5) / 2", null],
    [5, "(close > open ? 5 : 2) / 2", "(5 if close > open else 2) / 2"],
  ])("버전 %s의 %s", (version, written, expected) => {
    const lines = [`x = ${written}`, "plot(x)"];
    const out = version === 0 ? convert(lines) : convert([`//@version=${version}`, ...lines]);
    expect(code(out.source)[0] ?? null).toBe(expected === null ? null : `x = ${expected}`);
  });

  it("상수에서 온 이름과 입력은 나눗셈이 다르게 센다", () => {
    const out = v5("a = 7", "b = a / 2", 'n = input.int(7, "n")', "c = n / 2", "float d = 7", "e = d / 2", "f = 7", "f += 1", "g = f / 2", "h = 9", "h /= 2", "plot(b + c + e)");
    expect(code(out.source)).toContain("b = a // 2");
    expect(code(out.source)).toContain("c = n / 2");
    expect(code(out.source)).toContain("e = d / 2");
    expect(reasonOf(out.source, "g = f / 2")).toContain("정수끼리");
    expect(reasonOf(out.source, "h /= 2")).toContain("정수끼리");
  });

  it("파인의 not은 비교보다 먼저 묶인다", () => {
    const out = v6("a = close > open", "b = volume > 0", "c = not a == b", "d = not (a == b)", "e = not a and b", "f = -close > 0 == not b", "plot(c ? 1 : 0)");
    expect(code(out.source).slice(2, 6)).toEqual(["c = (not a) == b", "d = not (a == b)", "e = not a and b", "f = (-close > 0) == (not b)"]);
  });

  it("조건의 지난 값은 1과 0으로 바꾼다", () => {
    const out = v5("c = close > open", "d = c[2]", "plot(d ? 1 : 0)");
    expect(code(out.source)[1]).toBe("d = (1 if c else 0)[2] > 0");
  });

  it("na는 맨 위에 한 번 만든다", () => {
    const out = v5("a = close > open ? close : na", "b = na", "c = na(a) ? nz(b, 1) : 2", "plot(c)");
    expect(out.source.split("\n")[0]).toBe("na = log(0)  # 값이 없는 봉");
    expect(out.source.match(/log\(0\)/g)).toHaveLength(1);
    expect(code(out.source).slice(1, 3)).toEqual(["a = close if close > open else na", "b = na"]);
    expect(v5("plot(close)").source).not.toContain("log(0)");
  });

  it("여러 값은 우리 순서로 바꿔 받는다", () => {
    const out = v5("[mid, up, down] = ta.bb(close, 20, 2)", "[_, signal, _] = ta.macd(close, 12, 26, 9)", "[line, side] = ta.supertrend(3, 10)", "[p, m, a] = ta.dmi(14, 14)", "plot(up)");
    expect(code(out.source)).toEqual([
      "up, mid, down = bb(close, 20, 2)",
      "signal = macd_signal(close, 12, 26, 9)",
      "line = supertrend(10, 3)",
      "side = -1 if supertrend_up(10, 3) else 1",
      "p = di_plus(14)",
      "m = di_minus(14)",
      "a = adx(14)",
      "plot(up)",
    ]);
    expect(out.source).toContain(`signal = macd_signal(close, 12, 26, 9)  # 파인과 다름: ${differs("ta.macd")}`);
  });

  it("여러 줄로 나눠 적는 값이 받는 이름을 다시 읽으면 남긴다", () => {
    const out = v5("m = 2.0", "[m, u, l] = ta.kc(close, 20, m)");
    expect(reasonOf(out.source, "[m, u, l] = ta.kc(close, 20, m)")).toContain("다시 쓰여");
  });

  it("입력을 두 번 적게 되는 계산은 남긴다", () => {
    expect(v5('x = ta.vwma(close * input.float(2.0, "k"), 5)').movedLines).toBe(0);
    expect(v5('k = input.float(2.0, "k")', "x = ta.vwma(close * k, 5)").movedLines).toBe(2);
  });

  it.each([
    ["x = close / volume\ny = ta.sma(x, 3)", "값이 없는 봉이 섞이면"],
    ["x = close[1]\ny = ta.highest(x, 3)", "앞쪽 봉이 비어"],
    ["y = close > open ? ta.sma(close, 3) : close", "고른 쪽만"],
    ["y = close > open and ta.crossover(close, open)", "앞 조건에 따라"],
    ["y = close != close[1]", "값이 없는 봉에서는"],
    ["a = close > close[1]\ny = not a", "값이 없는 봉에서는"],
    ["a = close > close[1]\ny = a == (close > open)", "값이 없는 봉에서는"],
  ])("%s 은 다를 수 있다고 적는다", (written, note) => {
    const out = v6(...written.split("\n"));
    const last = body(out.source).at(-1)!;
    const five = body(v5(...written.split("\n")).source).at(-1)!;
    const inSix = !written.includes("y = not a") && !written.includes("y = a ==");
    expect(five.includes(note) || last.includes(note), `${five}\n${last}`).toBe(true);
    expect(last.includes(note)).toBe(inSix);
    expect(out.differingLines).toBe(inSix ? 1 : 0);
  });

  it("버전 5의 and는 양쪽을 다 계산해 적지 않는다", () => {
    expect(v5("y = close > open and ta.crossover(close, open)").source).not.toContain("파인과 다름");
  });

  it("고정된 조건의 삼항과 값만 읽는 삼항은 적지 않는다", () => {
    expect(v5("on = input.bool(true)", "y = on ? ta.sma(close, 3) : close", "z = close > open ? high : low").differingLines).toBe(0);
  });

  it("색과 show_last는 계산 차이로 세지 않는다", () => {
    const out = v5("up = close > open", "c = up ? color.green : color.red", "plot(close, color=c)", "plot(open, color=up ? color.red : color.blue)", "plot(high, color=color.red)", "plot(low, show_last=10)");
    const lines = body(out.source);
    expect(lines.filter((line) => line.includes("조건에 따라 바뀌는 색"))).toHaveLength(2);
    expect(lines.at(-1)).toContain("show_last");
    expect(out.differingLines).toBe(0);
  });

  it("원래 주석 뒤에 다름과 알림을 잇는다", () => {
    const out = v5("x = ta.ema(close, input.int(5)) // 빠른 선");
    expect(body(out.source)[0]).toBe(`x = ema(close, param(5, 1, 100))  # 빠른 선 · 파인과 다름: ${differs("ta.ema")} · 최소·최대는 파인 코드에 없어 정한 값입니다`);
  });

  it("우리 검사에 걸린 줄은 그 말로 남기고 뒤따르는 줄도 남긴다", () => {
    const out = v5("n = input.int(3, minval=0)", "a = ta.sma(close, n)", "b = a + 1", "plot(b)", "plot(open)");
    expect(reasonOf(out.source, "a = ta.sma(close, n)")).toContain("`n`");
    expect(reasonOf(out.source, "b = a + 1")).toContain("위에서 옮기지 못한 `a`");
    expect(code(out.source)).toEqual(["n = param(3, 0, 100)", "plot(open)"]);
  });

  it("선은 16개까지만 옮긴다", () => {
    const out = v5(...Array.from({ length: 20 }, (_, i) => `plot(close + ${i})`));
    expect([out.movedLines, out.refusedLines]).toEqual([16, 4]);
    const painted = v5(...Array.from({ length: 10 }, (_, i) => `plot(close + ${i})`), ...Array.from({ length: 10 }, (_, i) => `bgcolor(close > ${i} ? color.red : na)`));
    expect([painted.movedLines, painted.refusedLines]).toEqual([16, 4]);
  });
});

describe("이어 쓴 줄", () => {
  it.each([
    ["괄호 안", ["plot(ta.sma(close,", "20), // 평균", '"a")'], ['plot(sma(close, 20), "a")']],
    ["연산자로 끝남", ["x = close +", "open", "plot(x)"], ["x = close + open", "plot(x)"]],
    ["들여쓴 다음 줄", ["x = close > open", "     ? high", "     : low", "plot(x)"], ["x = high if close > open else low", "plot(x)"]],
    ["연산자로 시작함", ["x = close", "+ open", "plot(x)"], ["x = close + open", "plot(x)"]],
    ["통째로 들여 쓴 조각", ["    x = close", "    plot(x)"], ["x = close", "plot(x)"]],
  ])("%s", (_, lines, expected) => {
    expect(code(v5(...lines).source)).toEqual(expected);
  });

  it("닫지 않은 괄호는 뒤 줄을 삼키지 않는다", () => {
    const out = v5("x = (close", "plot(open)");
    expect(code(out.source)).toEqual(["plot(open)"]);
  });

  it("32KB를 곧바로 옮긴다", () => {
    for (const line of ["x = close +", "plot(close)", "if close > open", "((((((((", "a]= a]= a]= ", "y = ta.rma(close, 3)"]) {
      const text = `${line}\n`.repeat(Math.floor((32 * 1024) / (line.length + 1)));
      const started = performance.now();
      convertPine(text, { analyze: script.analyzeIndicator });
      looksLikePine(text);
      expect(performance.now() - started, line).toBeLessThan(4000);
    }
  });
});

describe("너무 커지는 코드", () => {
  it.each(["nz(", "ta.rising("])("겹친 %s는 이유를 붙여 거절하고 글이 불어나지 않는다", (opening) => {
    const tail = opening === "nz(" ? ")" : ", 2) ? 1 : 0";
    const line = `x = ${opening.repeat(18)}close${tail.repeat(18)}`;
    const out = v5(line, "plot(close)");
    expect(out.source.length).toBeLessThan(2000);
    expect(reasonOf(out.source, line)).toBe("옮기면 식이 너무 길어집니다");
  });

  it("바꾼 코드가 검사 한도를 넘으면 맞지 않는다고 알린다", () => {
    const rows = Array.from({ length: 250 }, (_, i) => `    table.cell(board, 0, ${i}, "항목 ${i}", text_color=color.white)`);
    const long = ["//@version=5", "if barstate.islast", ...rows, "plot(close)"].join("\n");
    expect(looksLikePine(long)).toBe(true);
    expect(convertPine(long, { analyze: script.analyzeIndicator }).fits).toBe(false);
    expect(v5("plot(close)").fits).toBe(true);
    expect(v5("var x = 0").fits).toBe(true);
  });
});

describe("보이지 않는 색과 쓰지 않는 값", () => {
  it.each(["plot(close, color=na)", "plot(close, color=color(na))", "plot(close, color=color.new(color.red, 100))", "plot(close, color=color.rgb(1, 2, 3, 100))", "plot(close, color=#ff000000)"])("%s는 그리지 않는 선이다", (line) => {
    expect(reasonOf(v5(line, "plot(open)").source, line)).toBe("화면에 그리지 않는 선입니다");
  });

  it("투명한 선 사이의 면은 옮긴다", () => {
    const out = v5("a = plot(high, color=na)", "b = plot(low, color=na)", "fill(a, b)");
    expect(code(out.source)).toEqual(['fill(high, low, "면 1")']);
  });

  it("보이는 색은 그대로 선이 된다", () => {
    expect(code(v5("plot(close, color=color.new(color.red, 50))", "plot(open, color=#ff000080)").source)).toEqual(["plot(close)", "plot(open)"]);
  });

  it("짝이 있는 이름도 결과를 쓰지 않으면 그렇게 알린다", () => {
    expect(reasonOf(v5("ta.sma(close, 5)", "plot(close)").source, "ta.sma(close, 5)")).toBe("결과를 쓰지 않는 식입니다");
  });
});

describe("파인 코드인지", () => {
  it.each([
    "//@version=5\nplot(close)",
    "//@version=6",
    'indicator("x")\nplot(close)',
    "x = ta.sma(close, 20)",
    "n = input.int(5)",
    "[a, b, c] = ta.macd(close, 12, 26, 9)",
    "plot(math.abs(close - open))",
    "hline(70)",
    "bgcolor(close > open ? color.red : na)",
    "barcolor(close > open ? color.red : na)",
    'alertcondition(close > open, "오름", "올랐습니다")',
    'plotshape(close > open, color=#ff0000)',
    'fast = ta.ema(close, 9) // 빠른 선\nplot(fast, color=#00ff00aa)',
    'len = input.int(5)\nk = input.string("a", options=["a", "b"])\nplot(ta.sma(close, len))',
    "x = close > open ? ta.sma(close, 3) :\n     low\nplot(x)",
    "type Box\n    float top\nb = Box.new(1.0)\nplot(ta.sma(b.top, 3))",
    "import someone/lib/1 as lib\nplot(ta.sma(lib.half(close), 3))",
  ])("맞다: %s", (text) => {
    expect(looksLikePine(text)).toBe(true);
  });

  it.each([
    "",
    "ta.sma(close, 20)",
    "ta.sma(close, 20) 를 쓰면 20일 평균이 나옵니다.",
    "Use x = ta.sma(close, 20) for the average.",
    "//@version=4\nx = ta.sma(close, 20)",
    "import pandas_ta as ta\nx = ta.sma(close, 20)",
    "sma = ta.sma(df[\"close\"], length=20)",
    "def f(x):\n    return ta.sma(x, 3)\ny = ta.sma(close, 3)",
    "x = ta.sma(close, 20)  # 평균",
    "if True:\n    x = ta.sma(close, 20)",
    "f = lambda x: x\ny = ta.sma(close, 3)",
    'plot(sma(close, 20), "20일선")',
    "n = param(20, 5, 60)\nplot(rsi(close, n))",
    'strategy("돌파", period="1y")\nbuy(when=close > sma(close, 20))',
    `x = ta.sma(close, 3)\n${"a".repeat(33 * 1024)}`,
    "import math\nx = math.floor(price / 10) * 10",
    "import ta\nrsi = ta.momentum.rsi(close, 14)",
    "x = math.sqrt(2)\nprint(x)",
    "rsi = ta.rsi(df.close, length=14)\nsignal = rsi > 70",
    "def indicator(df):\n    return df\n\nindicator(data)",
    "indicator (지표)는 보조 도구입니다.",
    'indicator("x") 는 파인 함수입니다',
  ])("아니다: %s", (text) => {
    expect(looksLikePine(text)).toBe(false);
  });
});
