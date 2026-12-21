import { labelOfPage, pageOfPath } from "../page-rail/pages";

export const DEFAULT_SCREEN_LABEL = "차트";

const PHONE_SCREEN_LABELS: Readonly<Record<string, string>> = {
  home: "홈",
  watch: "관심종목",
  rank: "순위",
  screener: "스크리너",
  flow: "수급",
  me: "내 정보",
  stock: "종목",
  chart: "차트",
};

let previousScreenLabel: string = DEFAULT_SCREEN_LABEL;

export function recordVisitedScreen(pathname: string, search: string = ""): void {
  const page = pageOfPath(pathname);
  if (page === null || page === "requests") return;
  if (page === "workspace" && search !== "") {
    const screen = new URLSearchParams(search).get("screen");
    if (screen !== null && screen in PHONE_SCREEN_LABELS) {
      previousScreenLabel = PHONE_SCREEN_LABELS[screen]!;
      return;
    }
  }
  previousScreenLabel = page === "workspace" ? DEFAULT_SCREEN_LABEL : labelOfPage(page);
}

export function getPreviousScreenLabel(): string {
  return previousScreenLabel;
}

export function resetVisitedScreen(): void {
  previousScreenLabel = DEFAULT_SCREEN_LABEL;
}
