import { labelOfPage, pageOfPath } from "../page-rail/pages";

const DEFAULT_SCREEN_LABEL = "차트";

let previousScreenLabel: string = DEFAULT_SCREEN_LABEL;

export function recordVisitedScreen(pathname: string): void {
  const page = pageOfPath(pathname);
  if (page === null || page === "requests") return;
  previousScreenLabel = page === "workspace" ? DEFAULT_SCREEN_LABEL : labelOfPage(page);
}

export function getPreviousScreenLabel(): string {
  return previousScreenLabel;
}

export function resetVisitedScreen(): void {
  previousScreenLabel = DEFAULT_SCREEN_LABEL;
}
