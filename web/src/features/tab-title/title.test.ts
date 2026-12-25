import { describe, expect, it } from "vitest";
import { composeTitle, FAVICON_DOT_COLORS, faviconDotOf, faviconHref, MOCK_TITLE_PREFIX, UNSEEN_FILL_PREFIX } from "./title";

const quoted = { price: 70_100, changeRate: 1.59, isIndex: false, expected: false } as const;
const samsung = { name: "삼성전자", quote: quoted } as const;

describe("composeTitle", () => {
  it("종목 이름·부호 붙은 등락률·현재가만 보인다", () => {
    expect(composeTitle({ base: "retrading", mock: false, unseenFill: false, unseenAlert: null, symbol: samsung })).toBe("삼성전자 +1.59% 70,100");
    expect(composeTitle({ base: "retrading", mock: false, unseenFill: false, unseenAlert: null, symbol: { name: "삼성전자", quote: { ...quoted, price: 69_000, changeRate: -0.58 } } })).toBe("삼성전자 −0.58% 69,000");
  });

  it("예상체결가에는 *를 붙인다", () => {
    expect(composeTitle({ base: "retrading", mock: false, unseenFill: false, unseenAlert: null, symbol: { name: "삼성전자", quote: { ...quoted, expected: true } } })).toBe("삼성전자 +1.59% 70,100*");
  });

  it("보합은 부호 없이 0이다", () => {
    expect(composeTitle({ base: "retrading", mock: false, unseenFill: false, unseenAlert: null, symbol: { name: "삼성전자", quote: { ...quoted, changeRate: 0.004 } } })).toBe("삼성전자 0% 70,100");
  });

  it("지수는 소수 두 자리 가격이다", () => {
    expect(composeTitle({ base: "retrading", mock: false, unseenFill: false, unseenAlert: null, symbol: { name: "코스피", quote: { price: 2650.1, changeRate: 0.3, isIndex: true, expected: false } } })).toBe("코스피 +0.30% 2,650.10");
  });

  it("시세가 없으면 이름만 보이고 종목도 모르면 원래 제목만 남긴다", () => {
    expect(composeTitle({ base: "retrading", mock: false, unseenFill: false, unseenAlert: null, symbol: { name: "삼성전자", quote: null } })).toBe("삼성전자");
    expect(composeTitle({ base: "retrading", mock: false, unseenFill: false, unseenAlert: null, symbol: null })).toBe("retrading");
  });

  it("모의 투자 접두와 보지 못한 체결 접두를 함께 붙인다", () => {
    expect(composeTitle({ base: "retrading", mock: true, unseenFill: false, unseenAlert: null, symbol: null })).toBe(`${MOCK_TITLE_PREFIX}retrading`);
    expect(composeTitle({ base: "retrading", mock: true, unseenFill: true, unseenAlert: null, symbol: samsung })).toBe(`${UNSEEN_FILL_PREFIX}${MOCK_TITLE_PREFIX}삼성전자 +1.59% 70,100`);
  });
});

describe("파비콘 점", () => {
  it("위험·경고는 연결 상태가 정하고 정상일 때만 보지 못한 체결이 점을 정한다", () => {
    expect(faviconDotOf("red", true)).toBe("danger");
    expect(faviconDotOf("amber", false)).toBe("warning");
    expect(faviconDotOf("mint", true)).toBe("success");
    expect(faviconDotOf("mint", false)).toBeNull();
    expect(faviconDotOf("gray", false)).toBeNull();
  });

  it("점 색을 오른쪽 아래에 그린 SVG 데이터 주소를 만든다", () => {
    const svg = decodeURIComponent(faviconHref("danger").replace("data:image/svg+xml,", ""));
    expect(svg).toContain(`cx="19" cy="19"`);
    expect(svg).toContain(FAVICON_DOT_COLORS.danger);
  });

  it("다른 탭을 볼 때 울린 알림은 종목 자리에 보인다", () => {
    expect(composeTitle({ base: "retrading", mock: false, unseenFill: false, unseenAlert: "삼성전자 70,700 넘음", symbol: samsung })).toBe("삼성전자 70,700 넘음");
  });
});
