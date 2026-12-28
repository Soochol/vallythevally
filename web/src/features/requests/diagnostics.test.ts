import { beforeEach, describe, expect, it } from "vitest";
import {
  collectScreenDiagnostics,
  describeBrowser,
  formatScreenDiagnostics,
  getPreviousScreenLabel,
  recordVisitedScreen,
  resetVisitedScreen,
} from "./diagnostics";

describe("요청사항 화면 진단 정보", () => {
  beforeEach(() => {
    resetVisitedScreen();
  });

  it("사용자 에이전트에서 브라우저와 운영체제를 짧게 뽑는다", () => {
    expect(
      describeBrowser(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
      ),
    ).toBe("Chrome 143 · Windows");
    expect(
      describeBrowser(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
      ),
    ).toBe("Safari 26 · macOS");
    expect(
      describeBrowser(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
      ),
    ).toBe("Edge 143 · Windows");
    expect(
      describeBrowser(
        "Mozilla/5.0 (X11; Linux x86_64; rv:134.0) Gecko/20100101 Firefox/134.0",
      ),
    ).toBe("Firefox 134 · Linux");
    expect(
      describeBrowser(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("Safari 18 · iOS");
    expect(describeBrowser("")).toBe("알 수 없음");
  });

  it("휴대폰 내 것 메뉴는 보던 화면으로 세지 않고 그 안의 설정은 센다", () => {
    recordVisitedScreen("/", "?screen=watch");
    recordVisitedScreen("/", "?screen=me");
    expect(getPreviousScreenLabel()).toBe("관심종목");

    recordVisitedScreen("/", "?screen=me&section=settings");
    expect(getPreviousScreenLabel()).toBe("내 정보");
  });

  it.each([
    ["?screen=find", "종목 찾기"],
    ["?screen=find&section=screener", "조건검색"],
  ])("휴대폰 찾기 화면 %s은 %s로 적는다", (search, label) => {
    recordVisitedScreen("/", search);
    expect(getPreviousScreenLabel()).toBe(label);
  });

  it("요청사항으로 이동하기 직전에 보던 화면을 기억하고 요청사항 경로는 덮어쓰지 않는다", () => {
    expect(getPreviousScreenLabel()).toBe("차트");

    recordVisitedScreen("/heatmap");
    expect(getPreviousScreenLabel()).toBe("히트맵");

    recordVisitedScreen("/requests");
    recordVisitedScreen("/requests/req-1");
    expect(getPreviousScreenLabel()).toBe("히트맵");

    recordVisitedScreen("/");
    expect(getPreviousScreenLabel()).toBe("시장");

    recordVisitedScreen("/", "?screen=watch");
    expect(getPreviousScreenLabel()).toBe("관심종목");

    recordVisitedScreen("/chart");
    expect(getPreviousScreenLabel()).toBe("차트");

    recordVisitedScreen("/unknown");
    expect(getPreviousScreenLabel()).toBe("차트");
  });

  it("화면 진단 정보를 한 줄 문자열로 만든다", () => {
    const formatted = formatScreenDiagnostics({
      screen: "히트맵",
      browser: "Chrome 143 · Windows",
      viewport: "1440×900",
      appVersion: "앱 26.12.3",
    });
    expect(formatted).toBe("히트맵 · Chrome 143 · Windows · 1440×900 · 앱 26.12.3");

    const collected = collectScreenDiagnostics("", "웹 0.1.0");
    expect(collected.screen).toBe("차트");
    expect(collected.appVersion).toBe("웹 0.1.0");
  });
});
