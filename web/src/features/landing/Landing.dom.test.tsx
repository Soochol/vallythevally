// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { useAccountStore } from "../../stores/account";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { Landing } from "./Landing";
import { ScrollStory } from "./ScrollStory";
import { REPLAY_SCENE_INDEX, STEP_COUNT } from "./scrollProgress";
import { SLIDES, slideBodyText } from "./slides";

resetDomAfterEach();

const EXPECTED_SCENES = [
  {
    chapter: "시장의 소음",
    rail: "소음",
    lines: ["하루 수백만 틱.", "대부분은 소음입니다."],
    body: "체결과 호가는 읽기도 전에 지나갑니다. 빨간 점 하나를 따라가 보세요. tikk이 틱 하나를 어디까지 데려가는지 보입니다.",
    facts: [],
    figure: "FIG.01",
    label: "체결 틱 · 예시 데이터",
  },
  {
    chapter: "구조",
    rail: "구조",
    lines: ["틱이 모이면", "구조가 보입니다."],
    body: "체결은 봉이 되고 잔량은 호가가 됩니다. 차트와 10호가, 체결창이 연동 색 하나로 묶여 같은 종목의 같은 순간을 가리킵니다.",
    facts: ["차트 최대 8개", "창 18종", "KRX · NXT · 통합"],
    figure: "FIG.02",
    label: "분봉 · 이동평균 · 거래량",
  },
  {
    chapter: "찰나의 복기",
    rail: "복기",
    lines: ["지나간 1초를", "다시 흐르게."],
    body: "호가 복기는 모아 둔 호가와 체결을 틱 단위로 재생합니다. 그날 내가 사고판 자리와 당시 평단가까지, 그 시각의 호가창 그대로 돌아옵니다.",
    facts: ["포인터 탐색", "틱 복기 재생", "Space 한 번"],
    figure: "FIG.03",
    label: "10호가 잔량 · 호가 복기 · 스크롤이 시간 막대",
  },
  {
    chapter: "전 종목 시야",
    rail: "시야",
    lines: ["한 종목에서", "시장 전체로."],
    body: "시장 화면은 지수와 수급, 업종을 한 페이지에 놓고, 히트맵은 테마를 등락률 타일로 펼칩니다. ETF가 담은 종목과 고래 체결까지 한 걸음입니다.",
    facts: ["시장 화면", "테마 히트맵", "ETF 구성", "고래 체결"],
    figure: "FIG.04",
    label: "테마 히트맵 · 등락률",
  },
  {
    chapter: "발견",
    rail: "발견",
    lines: ["닮은 순간을", "찾아냅니다."],
    body: "스크리너는 조건식으로 전 종목을 거르고, 분봉과 호가 잔량까지 조건으로 씁니다. 유사 패턴은 차트에서 끈 구간과 닮은 과거를 전 종목에서 찾아 옵니다.",
    facts: ["조건식 스크리너", "분봉 · 호가벽 조건", "유사 패턴"],
    figure: "FIG.05",
    label: "유사 패턴 · 기준 구간과 닮은 과거",
  },
  {
    chapter: "검증",
    rail: "검증",
    lines: ["믿기 전에,", "돌려 봅니다."],
    body: "전략을 파이썬 문법이나 평소 쓰는 말로 적으면 과거 봉에 돌려 봅니다. 비용과 상·하한가를 뺀 환상 곡선을 겹쳐, 수익이 착시인지부터 가립니다.",
    facts: ["전략 코드", "감도 지도", "전략 판정 6신호"],
    figure: "FIG.06",
    label: "백테스트 · 수익곡선과 감도 지도",
  },
  {
    chapter: "회고",
    rail: "회고",
    lines: ["매매가 끝나면", "숫자가 남습니다."],
    body: "매매 복기는 체결 내역을 불러와 거래마다 MFE와 MAE를 재고, 어디서 벌고 어디서 잃었는지 시간대와 보유 기간으로 나눠 보입니다.",
    facts: ["MFE · MAE", "포렌식 진단", "기간 손익"],
    figure: "FIG.07",
    label: "매매 복기 · 한 거래의 MFE와 MAE",
  },
  {
    chapter: "지금 시작하기",
    rail: "시작",
    lines: ["이제, 당신의 틱을", "읽을 차례."],
    body: "웹 브라우저와 데스크톱 앱, 휴대폰에서 같은 계정으로 이어 봅니다.",
    facts: [],
    figure: "FIG.08",
    label: "tikk",
  },
] as const;

const EXPECTED_ANNOTATIONS = [
  "5봉 이동평균",
  "거래량",
  "매도 잔량",
  "매수 잔량",
  "내 체결 · 매수 5",
  "시간 막대 · 점은 내 체결",
  "닮은 과거",
  "환상 곡선",
  "실제 곡선",
  "봉인 구간",
  "감도 지도",
  "진입",
  "MFE가장 유리했던 폭",
  "MAE가장 불리했던 폭",
] as const;

describe("Landing", () => {
  test("8장 레일·문구·주석·바닥 문구가 제안과 일치하고 서버 안내 구획이 없다", () => {
    installDomShims();
    useAccountStore.setState({ status: { state: "signed_out" }, loginFailure: null });
    const { container } = render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>,
    );

    const railButtons = Array.from(container.querySelectorAll(".landing-rail button"));
    expect(railButtons).toHaveLength(8);
    expect(railButtons.map((button) => button.getAttribute("aria-label"))).toEqual(
      EXPECTED_SCENES.map((scene, index) => `${String(index + 1).padStart(2, "0")} ${scene.rail}`),
    );

    const slides = Array.from(container.querySelectorAll(".landing-slide"));
    expect(slides).toHaveLength(8);
    EXPECTED_SCENES.forEach((expected, index) => {
      const slideEl = slides[index]!;
      expect(slideEl.querySelector(".landing-eyebrow span")?.textContent).toBe(expected.chapter);
      expect(slideEl.querySelector(".landing-heading")?.textContent).toBe(expected.lines.join(""));
      expect(slideEl.querySelector(".landing-lead")?.textContent).toBe(expected.body);
      expect(slideBodyText(SLIDES[index]!)).toBe(expected.body);
      const factTexts = Array.from(slideEl.querySelectorAll(".landing-facts li")).map((li) => li.textContent);
      expect(factTexts).toEqual(expected.facts);
    });
    expect(container.querySelector(".landing-lead-up")?.textContent).toBe("빨간 점");

    const annotations = Array.from(container.querySelectorAll(".landing-annotation")).map((el) => el.textContent);
    expect(annotations).toEqual(EXPECTED_ANNOTATIONS);

    expect(screen.getByText("증권사 키와 주문은 사용자 PC에서 증권사로 바로 갑니다.")).toBeTruthy();
    expect(container.querySelectorAll("main section")).toHaveLength(1);
    expect(container.querySelector(".landing-cta-row a")).toBeNull();
    expect(screen.queryByRole("heading", { name: /셋업뿐입니다/ })).toBeNull();
  });

  test("주인공 이름표가 1~8장마다 알맞은 문구를 표시한다", () => {
    installDomShims();
    const containerRef = { current: null };
    const storyRef = { current: null };
    const ctaLoginRef = { current: null };
    const progressRef = { current: 0 };

    const { rerender } = render(
      <MemoryRouter>
        <ScrollStory
          reduced={false}
          step={1}
          containerRef={containerRef}
          storyRef={storyRef}
          progressRef={progressRef}
          signedOut
          ctaLoginRef={ctaLoginRef}
          ctaLoginOpen={false}
          onToggleCtaLogin={() => {}}
          onSelectStep={() => {}}
        />
      </MemoryRouter>,
    );

    const readTag = () => screen.getByTestId("landing-hero-tag").textContent ?? "";
    expect(readTag()).toBe("체결 1건");

    const expectations: readonly [number, number, RegExp | string][] = [
      [2, 1 / STEP_COUNT, "현재가"],
      [3, (REPLAY_SCENE_INDEX + 0.25) / STEP_COUNT, /^\d{2}:\d{2}:\d{2}\.\d{3}$/],
      [4, 3 / STEP_COUNT, /^\+\d+\.\d%$/],
      [5, 4 / STEP_COUNT, "끈 구간"],
      [6, 5 / STEP_COUNT, "진입"],
      [7, 6 / STEP_COUNT, "청산"],
      [8, 7 / STEP_COUNT, ""],
    ];

    for (const [step, progress, expected] of expectations) {
      progressRef.current = progress;
      rerender(
        <MemoryRouter>
          <ScrollStory
            reduced={false}
            step={step}
            containerRef={containerRef}
            storyRef={storyRef}
            progressRef={progressRef}
            signedOut
            ctaLoginRef={ctaLoginRef}
            ctaLoginOpen={false}
            onToggleCtaLogin={() => {}}
            onSelectStep={() => {}}
          />
        </MemoryRouter>,
      );
      if (typeof expected === "string") {
        expect(readTag()).toBe(expected);
      } else {
        expect(readTag()).toMatch(expected);
      }
    }
  });
});
