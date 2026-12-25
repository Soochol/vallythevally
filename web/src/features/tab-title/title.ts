import { formatPercent, formatPrice } from "../../lib/format";

export const UNSEEN_FILL_PREFIX = "● 체결 · ";
export const MOCK_TITLE_PREFIX = "[모의] ";
export const TITLE_REFRESH_MS = 1000;

export interface TitleQuote {
  readonly price: number;
  readonly changeRate: number;
  readonly isIndex: boolean;
  readonly expected: boolean;
}

export interface TitleSymbol {
  readonly name: string;
  readonly quote: TitleQuote | null;
}

export interface TitleParts {
  readonly base: string;
  readonly mock: boolean;
  readonly unseenFill: boolean;
  readonly unseenAlert: string | null;
  readonly symbol: TitleSymbol | null;
}

function rateText(changeRate: number): string {
  return Math.round(changeRate * 100) === 0 ? "0%" : formatPercent(changeRate);
}

function symbolText({ name, quote }: TitleSymbol): string {
  if (quote === null) return name;
  return `${name} ${rateText(quote.changeRate)} ${formatPrice(quote.price, quote.isIndex)}${quote.expected ? "*" : ""}`;
}

export function composeTitle({ base, mock, unseenFill, unseenAlert, symbol }: TitleParts): string {
  return `${unseenFill ? UNSEEN_FILL_PREFIX : ""}${mock ? MOCK_TITLE_PREFIX : ""}${unseenAlert ?? (symbol === null ? base : symbolText(symbol))}`;
}

export type FaviconDot = "danger" | "warning" | "success";

const FAVICON_BASE =
  '<g transform="scale(0.2)" fill="none" stroke-width="20" stroke-linecap="round"><path d="M20 102V62A42 42 0 0 1 62 20H102" stroke="#61BDD4"/><path d="M50 102V70A18 18 0 0 1 68 52H84" stroke="#EC9C79"/></g>';

export const FAVICON_DOT_COLORS: Readonly<Record<FaviconDot, string>> = { danger: "#FFA347", warning: "#EBC470", success: "#76DB9E" };

export function faviconHref(dot: FaviconDot): string {
  const ring = `<circle cx="19" cy="19" r="4.6" fill="${FAVICON_DOT_COLORS[dot]}" stroke="#0B0B0B" stroke-width="1.6"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${FAVICON_BASE}${ring}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function faviconDotOf(tone: "gray" | "mint" | "amber" | "red", unseenFill: boolean): FaviconDot | null {
  if (tone === "red") return "danger";
  if (tone === "amber") return "warning";
  return unseenFill ? "success" : null;
}
