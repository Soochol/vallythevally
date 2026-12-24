import { pathOfPage } from "../page-rail/pages";

let previousPathname = pathOfPage("workspace");
let previousSearch = "";

export function recordVisitedScreen(pathname: string, search: string = ""): void {
  if (pathname === "/requests" || pathname.startsWith("/requests/")) return;
  previousPathname = pathname;
  previousSearch = search;
}

export function getPreviousScreenLocation(): { readonly pathname: string; readonly search: string } {
  return { pathname: previousPathname, search: previousSearch };
}

export function resetVisitedScreen(): void {
  previousPathname = pathOfPage("workspace");
  previousSearch = "";
}
