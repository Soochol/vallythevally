import { useLocation } from "react-router";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { isPeriod } from "../../lib/symbol";
import { type PageId, pageOfPath, pathOfPage } from "./pages";

export function resolvePage(pathname: string, desktop: boolean): PageId {
  const page = pageOfPath(pathname) ?? "workspace";
  return page === "home" && !desktop ? "workspace" : page;
}

export function useCurrentPage(): PageId {
  const { pathname } = useLocation();
  return resolvePage(pathname, useMediaQuery(DESKTOP_QUERY));
}

export function formerChartAddressTarget(page: PageId, search: string): string | null {
  if (page !== "home") return null;
  const params = new URLSearchParams(search);
  const opensChart = params.has("symbol") || isPeriod(params.get("period") ?? "");
  return opensChart ? `${pathOfPage("workspace")}${search}` : null;
}
