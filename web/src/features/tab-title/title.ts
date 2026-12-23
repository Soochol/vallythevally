import { formatPrice } from "../../lib/format";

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
  readonly symbol: TitleSymbol | null;
}

function rateText(changeRate: number): string {
  const hundredths = Math.round(Math.abs(changeRate) * 100);
  if (hundredths === 0) return "0%";
  const glyph = changeRate > 0 ? "▲" : "▼";
  return `${glyph}${(hundredths / 100).toFixed(2)}%`;
}

function symbolText({ name, quote }: TitleSymbol): string {
  if (quote === null) return `${name} · `;
  return `${name} ${formatPrice(quote.price, quote.isIndex)}${quote.expected ? "*" : ""} ${rateText(quote.changeRate)} · `;
}

export function composeTitle({ base, mock, unseenFill, symbol }: TitleParts): string {
  return `${unseenFill ? UNSEEN_FILL_PREFIX : ""}${mock ? MOCK_TITLE_PREFIX : ""}${symbol === null ? "" : symbolText(symbol)}${base}`;
}

export type FaviconDot = "danger" | "warning" | "success";

const FAVICON_BASE =
  '<rect width="24" height="24" rx="5.5" fill="#0B0B0B"/><g transform="translate(12 12) scale(0.78) translate(-12 -12)"><g fill="none" stroke="#F3F1EC" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.7"><path d="M8 3.5V16a3.5 3.5 0 0 0 3.5 3.5h1"/><path d="M3.5 9.5h14.5v10"/></g><circle cx="18" cy="4.6" r="2.3" fill="#FF7272"/></g>';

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
