import { useQuery } from "@tanstack/react-query";
import type { CompanyFiguresPage } from "./generated/CompanyFiguresPage";
import type { SymbolCode } from "./generated/SymbolCode";
import { getJson } from "./http";

const STALE_MS = 5 * 60_000;

export function useCompanyFigures(code: SymbolCode) {
  return useQuery({
    queryKey: ["company-figures", code],
    queryFn: ({ signal }) => getJson<CompanyFiguresPage>(`/api/symbols/${encodeURIComponent(code)}/company-figures`, signal),
    staleTime: STALE_MS,
  });
}
