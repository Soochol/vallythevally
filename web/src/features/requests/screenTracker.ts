import { pathOfPage } from "../page-rail/pages";

let previousPathname = pathOfPage("workspace");
let previousSearch = "";

function isPhoneMenu(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.get("screen") === "me" && !params.has("section");
}

export function recordVisitedScreen(pathname: string, search: string = ""): void {
  if (pathname === "/requests" || pathname.startsWith("/requests/") || isPhoneMenu(search)) return;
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
