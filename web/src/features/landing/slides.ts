export type SlideFact =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "emphasized"; readonly before?: string; readonly strong: string; readonly after?: string };

export type SlideCaption =
  | { readonly kind: "static"; readonly figure: string; readonly label: string }
  | { readonly kind: "clock"; readonly figure: string; readonly label: string };

export interface Slide {
  readonly chapter: string;
  readonly railLabel: string;
  readonly lines: readonly [string, string];
  readonly mutedLast?: boolean;
  readonly body: string;
  readonly facts?: readonly SlideFact[];
  readonly hasCta?: boolean;
  readonly caption: SlideCaption;
}

export const SLIDES: readonly Slide[] = [
  {
    chapter: "시장의 소음",
    railLabel: "소음",
    lines: ["하루 수백만 틱.", "대부분은 소음입니다."],
    mutedLast: true,
    body: "체결과 호가는 읽기도 전에 지나갑니다. tikk은 그 틱을 하나도 버리지 않고, 읽을 수 있는 모양으로 세웁니다.",
    caption: { kind: "static", figure: "FIG.01", label: "체결 틱 · 예시 데이터" },
  },
  {
    chapter: "구조화",
    railLabel: "구조",
    lines: ["틱이 모이면", "구조가 보입니다."],
    body: "체결은 봉이 되고 잔량은 호가가 됩니다. 차트와 10호가, 체결창이 한 종목에 연동되어 같은 순간을 가리킵니다.",
    facts: [
      { kind: "emphasized", before: "차트 ", strong: "최대 8개" },
      { kind: "text", text: "10호가·체결창 연동" },
      { kind: "text", text: "지표와 드로잉" },
    ],
    caption: { kind: "static", figure: "FIG.02", label: "분봉 · 이동평균 · 거래량" },
  },
  {
    chapter: "찰나의 복기",
    railLabel: "복기",
    lines: ["지나간 1초를", "다시 흐르게."],
    body: "호가 복기는 모아 둔 호가와 체결을 틱 단위로 재생합니다. 차트에서 가리킨 그 봉부터, 그날의 호가창 그대로.",
    facts: [
      { kind: "text", text: "포인터 탐색" },
      { kind: "text", text: "틱 복기 재생" },
      { kind: "emphasized", strong: "Space", after: " 한 번" },
    ],
    caption: { kind: "clock", figure: "FIG.03", label: "10호가 잔량 · 복기" },
  },
  {
    chapter: "전 종목 시야",
    railLabel: "시야",
    lines: ["한 종목에서", "시장 전체로."],
    body: "히트맵은 테마를 등락률 타일로 펼치고, 스크리너는 조건식으로 종목을 걸러 연동된 차트로 바로 보냅니다.",
    facts: [
      { kind: "text", text: "테마 히트맵" },
      { kind: "text", text: "조건식 스크리너" },
      { kind: "text", text: "관심종목 그룹" },
    ],
    caption: { kind: "static", figure: "FIG.04", label: "테마 히트맵 · 등락률" },
  },
  {
    chapter: "지금 시작하기",
    railLabel: "시작",
    lines: ["이제, 당신의 틱을", "읽을 차례."],
    body: "시세와 증권사 키는 내 PC를 떠나지 않습니다. 레이아웃과 드로잉, 조건식만 계정에 저장됩니다.",
    hasCta: true,
    caption: { kind: "static", figure: "FIG.05", label: "현재가" },
  },
];

export const SERVER_NOTES = [
  { title: "내 PC에만", body: "증권사 키와 토큰, 시세, 스크리너 일봉, 재무자료" },
  { title: "계정에 저장", body: "관심종목, 레이아웃, 드로잉, 조건식, 화면 상태" },
  { title: "네이버 로그인", body: "고유 식별자, 닉네임, 이메일. 계정 표시·알림·계정 찾기에 씁니다" },
  { title: "받지 않는 것", body: "비밀번호, 실명, 성별, 연령대. Google 로그인은 고유 번호만 받습니다" },
] as const;
