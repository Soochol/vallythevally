import type { SymbolCode } from "./generated/SymbolCode";
import type { SymbolLogo } from "./generated/SymbolLogo";
import { getJson } from "./http";

export const LOGOS_MAX_SYMBOLS = 100;

export async function fetchSymbolLogos(symbols: readonly SymbolCode[]): Promise<SymbolLogo[]> {
  const logos = await getJson<unknown>(`/api/symbol-logos?symbols=${symbols.map(encodeURIComponent).join(",")}`);
  if (!Array.isArray(logos)) throw new Error("종목 로고 응답이 목록이 아닙니다");
  return logos as SymbolLogo[];
}
