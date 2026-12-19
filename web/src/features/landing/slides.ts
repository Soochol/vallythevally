export type SlideBodySegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "up"; readonly text: string };

export type SlideFact =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "emphasized"; readonly before?: string; readonly strong: string; readonly after?: string };

export type HeroTagSpec =
  | { readonly kind: "fixed"; readonly text: string }
  | { readonly kind: "replay-clock" }
  | { readonly kind: "hero-metric" }
  | { readonly kind: "none" };

export interface SlideCaption {
  readonly figure: string;
  readonly label: string;
}

export interface Slide {
  readonly chapter: string;
  readonly railLabel: string;
  readonly lines: readonly [string, string];
  readonly mutedLast?: boolean;
  readonly body: readonly SlideBodySegment[];
  readonly facts?: readonly SlideFact[];
  readonly hasCta?: boolean;
  readonly caption: SlideCaption;
  readonly heroTag: HeroTagSpec;
}

export function slideBodyText(slide: Slide): string {
  return slide.body.map((segment) => segment.text).join("");
}

export const SLIDES: readonly Slide[] = [
  {
    chapter: "시장의 소음",
    railLabel: "소음",
    lines: ["하루 수백만 틱.", "대부분은 소음입니다."],
    mutedLast: true,
    body: [
      { kind: "text", text: "체결과 호가는 읽기도 전에 지나갑니다. " },
      { kind: "up", text: "빨간 점" },
      { kind: "text", text: " 하나를 따라가 보세요. tikk이 틱 하나를 어디까지 데려가는지 보입니다." },
    ],
    caption: { figure: "FIG.01", label: "체결 틱 · 예시 데이터" },
    heroTag: { kind: "fixed", text: "체결 1건" },
  },
  {
    chapter: "구조",
    railLabel: "구조",
    lines: ["틱이 모이면", "구조가 보입니다."],
    body: [
      {
        kind: "text",
        text: "체결은 봉이 되고 잔량은 호가가 됩니다. 차트와 10호가, 체결창이 연동 색 하나로 묶여 같은 종목의 같은 순간을 가리킵니다.",
      },
    ],
    facts: [
      { kind: "emphasized", before: "차트 ", strong: "최대 8개" },
      { kind: "emphasized", before: "창 ", strong: "18종" },
      { kind: "text", text: "KRX · NXT · 통합" },
    ],
    caption: { figure: "FIG.02", label: "분봉 · 이동평균 · 거래량" },
    heroTag: { kind: "fixed", text: "현재가" },
  },
  {
    chapter: "찰나의 복기",
    railLabel: "복기",
    lines: ["지나간 1초를", "다시 흐르게."],
    body: [
      {
        kind: "text",
        text: "호가 복기는 모아 둔 호가와 체결을 틱 단위로 재생합니다. 그날 내가 사고판 자리와 당시 평단가까지, 그 시각의 호가창 그대로 돌아옵니다.",
      },
    ],
    facts: [
      { kind: "text", text: "포인터 탐색" },
      { kind: "text", text: "틱 복기 재생" },
      { kind: "emphasized", strong: "Space", after: " 한 번" },
    ],
    caption: { figure: "FIG.03", label: "10호가 잔량 · 호가 복기 · 스크롤이 시간 막대" },
    heroTag: { kind: "replay-clock" },
  },
  {
    chapter: "전 종목 시야",
    railLabel: "시야",
    lines: ["한 종목에서", "시장 전체로."],
    body: [
      {
        kind: "text",
        text: "시장 종합은 지수와 수급, 업종을 한 페이지에 놓고, 히트맵은 테마를 등락률 타일로 펼칩니다. ETF가 담은 종목과 고래 체결까지 한 걸음입니다.",
      },
    ],
    facts: [
      { kind: "text", text: "시장 종합" },
      { kind: "text", text: "테마 히트맵" },
      { kind: "text", text: "ETF 구성" },
      { kind: "text", text: "고래 체결" },
    ],
    caption: { figure: "FIG.04", label: "테마 히트맵 · 등락률" },
    heroTag: { kind: "hero-metric" },
  },
  {
    chapter: "발견",
    railLabel: "발견",
    lines: ["닮은 순간을", "찾아냅니다."],
    body: [
      {
        kind: "text",
        text: "스크리너는 조건식으로 전 종목을 거르고, 분봉과 호가 잔량까지 조건으로 씁니다. 유사 패턴은 차트에서 끈 구간과 닮은 과거를 전 종목에서 찾아 옵니다.",
      },
    ],
    facts: [
      { kind: "text", text: "조건식 스크리너" },
      { kind: "text", text: "분봉 · 호가벽 조건" },
      { kind: "text", text: "유사 패턴" },
    ],
    caption: { figure: "FIG.05", label: "유사 패턴 · 기준 구간과 닮은 과거" },
    heroTag: { kind: "fixed", text: "끈 구간" },
  },
  {
    chapter: "검증",
    railLabel: "검증",
    lines: ["믿기 전에,", "돌려 봅니다."],
    body: [
      {
        kind: "text",
        text: "전략을 파이썬 문법이나 평소 쓰는 말로 적으면 과거 봉에 돌려 봅니다. 비용과 상·하한가를 뺀 환상 곡선을 겹쳐, 수익이 착시인지부터 가립니다.",
      },
    ],
    facts: [
      { kind: "text", text: "전략 코드" },
      { kind: "text", text: "감도 지도" },
      { kind: "emphasized", before: "전략 판정 ", strong: "6신호" },
    ],
    caption: { figure: "FIG.06", label: "백테스트 · 수익곡선과 감도 지도" },
    heroTag: { kind: "fixed", text: "진입" },
  },
  {
    chapter: "회고",
    railLabel: "회고",
    lines: ["매매가 끝나면", "숫자가 남습니다."],
    body: [
      {
        kind: "text",
        text: "매매 복기는 체결 내역을 불러와 거래마다 MFE와 MAE를 재고, 어디서 벌고 어디서 잃었는지 시간대와 보유 기간으로 나눠 보입니다.",
      },
    ],
    facts: [
      { kind: "text", text: "MFE · MAE" },
      { kind: "text", text: "포렌식 진단" },
      { kind: "text", text: "기간 손익" },
    ],
    caption: { figure: "FIG.07", label: "매매 복기 · 한 거래의 MFE와 MAE" },
    heroTag: { kind: "fixed", text: "청산" },
  },
  {
    chapter: "지금 시작하기",
    railLabel: "시작",
    lines: ["이제, 당신의 틱을", "읽을 차례."],
    body: [
      {
        kind: "text",
        text: "웹 브라우저와 데스크톱 앱, 휴대폰에서 같은 계정으로 이어 봅니다.",
      },
    ],
    hasCta: true,
    caption: { figure: "FIG.08", label: "tikk" },
    heroTag: { kind: "none" },
  },
];
