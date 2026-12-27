import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import { isBarKind } from "../../lib/screener";
import { addCondition, changeKind, checkCondition, draftOf, editCondition, editNumber, KIND_GROUPS, type ScreenDraft } from "../screen-dialog/screenForm";
import { NumberToken } from "./NumberToken";
import { searchConditionChoices } from "../screen-dialog/conditionPick";
import { SentenceCondition, SentenceFields } from "./SentenceFields";

const markupOf = (draft: ScreenDraft, locked = false) => renderToStaticMarkup(createElement(SentenceFields, { draft, locked, onChange: () => {} }));

test("모든 조건 종류를 문장의 값 토큰과 메뉴로 편집하고 숫자 입력 상자는 누른 뒤에만 둔다", () => {
  for (const kind of KIND_GROUPS.flatMap((group) => group.kinds)) {
    const draft = changeKind(addCondition(draftOf(null)), 0, kind);
    const line = draft.conditions[0]!;
    expect(checkCondition(line).ok, kind).toBe(true);
    const markup = markupOf(draft);
    expect(markup, kind).toContain('aria-label="조건 1 메뉴"');
    expect(markup, kind).toContain(`aria-label="조건 1 종류" aria-haspopup="dialog"`);
    expect(markup, kind).toMatch(/class="sentence-token"[^>]*>|title="[^"]+"[^>]*class="sentence-token"/);
    expect(markup, kind).toContain('aria-haspopup="dialog"');
    expect(markup, kind).not.toContain("<input");
    expect(markup, kind).toContain('aria-label="조건 1 순서 끌어서 바꾸기"');
    expect(markup.includes('aria-label="조건 1 봉 주기"'), kind).toBe(isBarKind(line.kind));
    expect([...markup.matchAll(/aria-label="조건 1 최근 기간"/g)], kind).toHaveLength(isBarKind(line.kind) ? 1 : 0);
    expect(markup, kind).not.toMatch(/봉 범위 시작|봉 범위 끝/);
  }
});

test("주·월봉, 최근 기간, 억 원과 비교 메뉴를 문장에 유지한다", () => {
  const screen: Screen = { id: "s", name: "s", markets: ["kospi"], exclude: ["etf", "trading_halted"], conditions: [
    { kind: "new_high", period: "W", recentBars: 9, field: "volume", n: 52 },
    { kind: "market_cap", min: 300_000_000_000, max: null },
  ] };
  const markup = markupOf(draftOf(screen));
  expect(markup).toContain('data-value="W"');
  expect(markup).toContain("<span>이내에</span>");
  expect(markup).toMatch(/<span>거래량이<\/span>[^]*?>52<\/button>주<\/span><span>최고인<\/span>/);
  expect(markup).toContain("신고거래량");
  expect(markup).toMatch(/>3,000<\/button>억 원<\/span>/);
  expect(markup).toContain('aria-label="조건 2 비교"');
  expect(markup).toMatch(/aria-label="조건 2 비교"[^]*?<span>이상<\/span>[^]*?<\/button><\/span>이다<\/span>/);
  expect(markup).toContain('aria-label="ETF 제외 해제"');
  expect(markup).toContain('aria-label="거래정지 제외 해제"');
  expect(markup).toContain('aria-pressed="true"');
});

test("잘못된 숫자는 값 버튼과 연결된 오류를 보이고 행의 다른 값도 계속 편집한다", () => {
  const draft = addCondition(draftOf(null));
  const line = { ...draft.conditions[0]!, n: "0", recentBars: "0" };
  const markup = renderToStaticMarkup(createElement(SentenceCondition, { ids: "t", line, index: 0, onChange: () => {}, onPick: () => {} }));
  expect(markup).toContain('aria-invalid="true"');
  expect(markup).toContain('aria-describedby="t-condition-0-n-error"');
  expect(markup).toContain('id="t-condition-0-n-error"');
  expect(markup).toContain("신고가 기간: 1 이상의 정수를 넣으세요");
  expect(markup).toContain("최근 기간: 1 이상의 정수를 넣으세요");
  expect(markup).toContain('aria-label="조건 1 값"');
});

test("종류 검색은 그룹·이름·약어로 찾고 검색 결과가 없을 수 있다", () => {
  expect(searchConditionChoices("")).toHaveLength(34);
  expect(searchConditionChoices(" rSi ").map((choice) => choice.kind)).toEqual(["rsi"]);
  expect(searchConditionChoices("이동평균").map((choice) => choice.kind)).toEqual(["ma_position", "ma_alignment", "ma_cross"]);
  expect(searchConditionChoices("거래").map((choice) => choice.kind)).toEqual(["traded_value_rank", "volume_rank", "volume_range", "traded_value_range", "volume_high", "volume_pivot_breakout", "traded_value_high", "surge", "volume_percent"]);
  expect(searchConditionChoices("기준봉").map((choice) => choice.kind)).toEqual(["volume_pivot_breakout"]);
  expect(searchConditionChoices("거래량 %").map((choice) => choice.kind)).toEqual(["volume_percent"]);
  expect(searchConditionChoices("%").map((choice) => choice.kind)).toEqual(["volume_percent"]);
  expect(searchConditionChoices("수급").map((choice) => choice.kind)).toEqual(["program_net_buy", "whale_net_buy", "vi_triggered"]);
  expect(searchConditionChoices("프로그램").map((choice) => choice.kind)).toEqual(["program_net_buy"]);
  expect(searchConditionChoices("고래").map((choice) => choice.kind)).toEqual(["whale_net_buy"]);
  expect(searchConditionChoices("VI").map((choice) => choice.kind)).toEqual(["vi_triggered"]);
  expect(searchConditionChoices("호가").map((choice) => choice.kind)).toEqual(["quote_wall", "quote_totals", "quote_ratio"]);
  expect(searchConditionChoices("호가벽").map((choice) => choice.kind)).toEqual(["quote_wall"]);
  expect(searchConditionChoices("총잔량").map((choice) => choice.kind)).toEqual(["quote_totals"]);
  expect(searchConditionChoices("호가비").map((choice) => choice.kind)).toEqual(["quote_ratio"]);
  expect(searchConditionChoices("거래대금").map((choice) => choice.kind)).toEqual(["traded_value_rank", "traded_value_range", "traded_value_high"]);
  expect(searchConditionChoices("순위").map((choice) => [choice.group, choice.label])).toEqual([["순위", "거래대금 순위"], ["순위", "거래량 순위"], ["순위", "상승률 순위"], ["순위", "하락률 순위"]]);
  expect(searchConditionChoices("").slice(0, 4).map((choice) => choice.kind)).toEqual(["traded_value_rank", "volume_rank", "gain_rank", "loss_rank"]);
  expect(searchConditionChoices("없는 조건")).toEqual([]);
});

test("숫자와 봉 단위를 함께 적용해도 최근 기간과 다른 세부 값은 유지한다", () => {
  const line = addCondition(draftOf(null)).conditions[0]!;
  const changed = editNumber(line, "n", "52", "W");
  expect(changed).toEqual({ ...line, n: "52", period: "W" });
  expect(checkCondition(changed)).toEqual({ ok: true, condition: { kind: "new_high", n: 52, field: "high", period: "W", recentBars: 1 } });
  const alignment = changeKind(addCondition(draftOf(null)), 0, "ma_alignment").conditions[0]!;
  expect(editNumber(alignment, "lengths.1", "30", "M")).toEqual({ ...alignment, period: "M", lengths: ["5", "30", "60", "120"] });
});

test("조건이 없어도 실행 가능한 대상 전체 안내와 추가가 보이고 저장 중에는 모두 잠근다", () => {
  expect(markupOf(draftOf(null))).toContain("조건 없음 · 대상 종목 전체");
  expect(markupOf(draftOf(null), true)).toContain('disabled=""');
  let draft = draftOf(null);
  for (let n = 0; n < 10; n++) draft = addCondition(draft);
  const markup = markupOf(draft);
  const addButton = markup.match(/<button[^>]*>[^]*?조건 추가<\/button>/g)?.at(-1);
  expect(addButton).toContain('disabled=""');
});

test("RSI·스토캐스틱·볼린저·일목의 세부 판정과 이동평균 선 개수도 문장에 남긴다", () => {
  const defaults = addCondition(draftOf(null));
  for (const kind of ["rsi", "stochastic", "bollinger", "ichimoku", "ma_alignment"] as const) {
    const draft = changeKind(defaults, 0, kind);
    const line = draft.conditions[0]!;
    const alternate = line.kind === "rsi" ? { ...line, test: "breakout" as const }
      : line.kind === "stochastic" ? { ...line, test: "range" as const }
      : line.kind === "bollinger" ? { ...line, test: "cross" as const }
      : line.kind === "ichimoku" ? { ...line, test: "cross" as const } : line;
    const markup = markupOf(editCondition(draft, alternate));
    expect(markup).toContain(kind === "ma_alignment" ? "이평 더하기" : 'aria-label="조건 1 판정"');
    if (kind === "rsi") expect(markup).toContain('aria-label="조건 1 돌파 값"');
    if (kind === "bollinger") expect(markup).toContain('aria-label="조건 1 밴드"');
  }
});

test("거래량 기준봉 고가 돌파 문장은 기준봉 기간 4와 최근 기간 1로 시작하고 기준봉 기간에 봉 주기 단위를 붙인다", () => {
  const base = changeKind(addCondition(draftOf(null)), 0, "volume_pivot_breakout");
  expect(base.conditions[0]).toMatchObject({ kind: "volume_pivot_breakout", n: "4", recentBars: "1" });
  for (const [period, unit] of [["D", "일"], ["W", "주"], ["M", "개월"]] as const) {
    const markup = markupOf(editCondition(base, { ...base.conditions[0]!, period }));
    expect(markup).toMatch(new RegExp(`aria-label="조건 1 기준봉 기간"[^>]*>4</button>${unit}</span><span>중 거래량이 가장 많은 봉의 고가를 돌파한</span>`));
  }
});

test("거래량 % 문장은 봉 주기에 맞춰 전일·전주·전월대비 거래량과 % 단위를 그린다", () => {
  const base = changeKind(addCondition(draftOf(null)), 0, "volume_percent");
  for (const [period, compare] of [["D", "전일대비"], ["W", "전주대비"], ["M", "전월대비"]] as const) {
    const markup = markupOf(editCondition(base, { ...base.conditions[0]!, period }));
    expect(markup).toContain(`<span>${compare} 거래량</span>`);
    expect(markup).toMatch(/aria-label="조건 1 거래량 %"[^>]*>200<\/button>%<\/span><span>이상인<\/span>/);
  }
});

test("순위 줄은 '<종류> 50위 안이다' 문장이고 봉 주기·최근 기간 칸 없이 종류 이름에 풍선말을 둔다", () => {
  for (const [kind, label] of [["traded_value_rank", "거래대금 순위"], ["volume_rank", "거래량 순위"], ["gain_rank", "상승률 순위"], ["loss_rank", "하락률 순위"]] as const) {
    const markup = markupOf(changeKind(addCondition(draftOf(null)), 0, kind));
    expect(markup, kind).toMatch(new RegExp(`class="sentence-kind"[^>]*>${label}<`));
    expect(markup, kind).toMatch(/aria-label="조건 1 순위"[^>]*>50<\/button>위<\/span><span>안이다<\/span>/);
    expect(markup, kind).toContain('title="오늘 순위 · 대상 시장과 제외를 적용한 종목끼리 매깁니다"');
    expect(markup, kind).not.toContain('aria-label="조건 1 봉 주기"');
    expect(markup, kind).not.toContain('aria-label="조건 1 최근 기간"');
    expect(markup, kind).not.toContain("봉이 있다");
  }
  expect(markupOf(addCondition(draftOf(null)))).not.toContain("오늘 순위");
});

test("순위 줄의 잘못된 숫자는 순위 이름을 붙인 오류를 줄 아래에 보인다", () => {
  const line = { ...changeKind(addCondition(draftOf(null)), 0, "volume_rank").conditions[0]!, within: "0" };
  const markup = renderToStaticMarkup(createElement(SentenceCondition, { ids: "t", line, index: 0, onChange: () => {}, onPick: () => {} }));
  expect(markup).toContain('aria-describedby="t-condition-0-within-error"');
  expect(markup).toContain("순위: 1 이상의 정수를 넣으세요");
});

test("호가비 줄은 범위·기준값 판정, 연속 유지·최소 총잔량 토글과 KRX·당일 돌파·연속 유지·15:30 안내를 보인다", () => {
  const base = changeKind(addCondition(draftOf(null)), 0, "quote_ratio");
  const rangeMarkup = markupOf(base);
  expect(rangeMarkup).toContain("<span>호가비가</span>");
  expect(rangeMarkup).toContain('aria-label="조건 1 판정"');
  expect(rangeMarkup).toContain('aria-label="조건 1 연속 유지 사용" aria-pressed="false"');
  expect(rangeMarkup).toContain('aria-label="조건 1 최소 총잔량 사용" aria-pressed="false"');
  expect(rangeMarkup).toContain("KRX 호가 총잔량(주식 수) 기준 · 돌파·연속 유지는 당일 안에서만 판정 · 15:30 마감 동시호가 봉은 총잔량이 없어 거짓입니다");

  const totalsMarkup = markupOf(changeKind(addCondition(draftOf(null)), 0, "quote_totals"));
  expect(totalsMarkup).toContain("KRX 호가 총잔량(주식 수) 기준 · 전환은 당일 안에서만 판정 · 15:30 마감 동시호가 봉은 총잔량이 없어 거짓입니다");

  const line = base.conditions[0]!;
  if (line.kind !== "quote_ratio") throw new Error("quote_ratio여야 한다");

  const breakoutOffMarkup = markupOf(editCondition(base, { ...line, test: "breakout" }));
  expect(breakoutOffMarkup).toContain('aria-label="조건 1 연속 유지 사용" aria-pressed="false"');

  const rangeStreakMarkup = markupOf(editCondition(base, { ...line, streakEnabled: true }));
  expect(rangeStreakMarkup).toContain('aria-label="조건 1 연속 유지 사용" aria-pressed="true"');
  expect(rangeStreakMarkup).toMatch(/aria-label="조건 1 연속 유지"[^>]*>3<\/button>봉 이상/);

  const breakoutMarkup = markupOf(editCondition(base, { ...line, test: "breakout", streakEnabled: true, minTotalEnabled: true }));
  expect(breakoutMarkup).toContain('aria-label="조건 1 돌파 값"');
  expect(breakoutMarkup).toContain('aria-label="조건 1 방향"');
  expect(breakoutMarkup).toContain("<span>돌파한</span>");
  expect(breakoutMarkup).toContain('aria-label="조건 1 연속 유지 사용" aria-pressed="true"');
  expect(breakoutMarkup).toMatch(/aria-label="조건 1 연속 유지"[^>]*>3<\/button>봉 이상/);
  expect(breakoutMarkup).toContain('aria-label="조건 1 최소 총잔량 사용" aria-pressed="true"');
  expect(breakoutMarkup).toContain('aria-label="조건 1 최소 총잔량"');

  const overMaxMarkup = renderToStaticMarkup(
    createElement(SentenceCondition, {
      ids: "t",
      line: { ...line, period: "5m", streakEnabled: true, streak: "78" },
      index: 0,
      onChange: () => {},
      onPick: () => {},
    }),
  );
  expect(overMaxMarkup).toContain('role="alert"');
  expect(overMaxMarkup).toContain("연속 유지: 77 이하로 넣으세요");

  const zeroMarkup = renderToStaticMarkup(
    createElement(SentenceCondition, {
      ids: "t",
      line: { ...line, period: "5m", streakEnabled: true, streak: "0" },
      index: 0,
      onChange: () => {},
      onPick: () => {},
    }),
  );
  expect(zeroMarkup).toContain('role="alert"');
  expect(zeroMarkup).toContain("연속 유지: 1 이상의 정수를 넣으세요");
});

test("숫자 토큰은 유효한 십진수에 천 단위 쉼표를 넣고 부호·소수와 잘못된 문자열은 보존한다", () => {
  const renderToken = (value: string) =>
    renderToStaticMarkup(createElement(NumberToken, { label: "값", meaning: "값", unit: "", value, presets: [], onChange: () => {} }))
      .match(/>([^<]*)<\/button>/)?.[1];
  expect(renderToken("200000")).toBe("200,000");
  expect(renderToken("200,000")).toBe("200,000");
  expect(renderToken(" 200000 ")).toBe("200,000");
  expect(renderToken("1234567.89012345")).toBe("1,234,567.89012345");
  expect(renderToken("-1000")).toBe("-1,000");
  expect(renderToken("−1000")).toBe("−1,000");
  expect(renderToken("0")).toBe("0");
  expect(renderToken("1e3")).toBe("1e3");
  expect(renderToken("abc")).toBe("abc");
});
