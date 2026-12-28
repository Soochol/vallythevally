import type { ScreenContext } from "../../api/requests";
import { isDesktopApp, readShellInfo } from "../../shell";
import { labelOfPage, pageOfPath } from "../page-rail/pages";
import { getPreviousScreenLocation } from "./screenTracker";
export {
  recordVisitedScreen,
  resetVisitedScreen,
} from "./screenTracker";

export const DEFAULT_SCREEN_LABEL = "차트";
const FALLBACK_APP_VERSION = "0.1.0";

const PHONE_SCREEN_LABELS: Readonly<Record<string, string>> = {
  home: "시장",
  watch: "관심종목",
  find: "종목 찾기",
  rank: "순위",
  screener: "조건검색",
  flow: "수급",
  me: "내 정보",
  stock: "종목",
  chat: "채팅",
  chart: "차트",
};

export function screenLabelOf(pathname: string, search: string): string {
  const page = pageOfPath(pathname);
  if (page === null) return DEFAULT_SCREEN_LABEL;
  if ((page === "workspace" || page === "home") && search !== "") {
    const params = new URLSearchParams(search);
    const screen = params.get("screen");
    if (screen === "find" && params.get("section") === "screener") return PHONE_SCREEN_LABELS.screener!;
    if (screen !== null && screen in PHONE_SCREEN_LABELS) {
      return PHONE_SCREEN_LABELS[screen]!;
    }
  }
  return page === "workspace" ? DEFAULT_SCREEN_LABEL : labelOfPage(page);
}

export function getPreviousScreenLabel(): string {
  const { pathname, search } = getPreviousScreenLocation();
  return screenLabelOf(pathname, search);
}

function detectOs(userAgent: string): string {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "iOS";
  if (/Android/i.test(userAgent)) return "Android";
  if (/Windows/i.test(userAgent)) return "Windows";
  if (/Mac OS X|Macintosh/i.test(userAgent)) return "macOS";
  if (/CrOS/i.test(userAgent)) return "ChromeOS";
  if (/Linux/i.test(userAgent)) return "Linux";
  return "";
}

function detectBrowser(userAgent: string): string {
  const rules: readonly (readonly [RegExp, string])[] = [
    [/Edg(?:A|iOS)?\/(\d+)/, "Edge"],
    [/Whale\/(\d+)/, "Whale"],
    [/OPR\/(\d+)/, "Opera"],
    [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
    [/Firefox\/(\d+)/, "Firefox"],
    [/FxiOS\/(\d+)/, "Firefox"],
    [/(?:Chrome|CriOS)\/(\d+)/, "Chrome"],
  ];
  for (const [pattern, name] of rules) {
    const match = pattern.exec(userAgent);
    if (match?.[1]) return `${name} ${match[1]}`;
  }
  if (/Safari\//.test(userAgent)) {
    const version = /Version\/(\d+)/.exec(userAgent)?.[1];
    return version ? `Safari ${version}` : "Safari";
  }
  return "";
}

export function describeBrowser(userAgent: string): string {
  const parts = [detectBrowser(userAgent), detectOs(userAgent)].filter((part) => part !== "");
  return parts.length > 0 ? parts.join(" · ") : "알 수 없음";
}

export function readWebAppVersion(): string {
  const version = typeof __APP_VERSION__ === "string" && __APP_VERSION__.trim() !== ""
    ? __APP_VERSION__.trim()
    : FALLBACK_APP_VERSION;
  return `웹 ${version}`;
}

export async function resolveClientAppVersion(): Promise<string> {
  if (isDesktopApp()) {
    const info = await readShellInfo();
    if (info?.version) return `앱 ${info.version}`;
  }
  return readWebAppVersion();
}

export function collectScreenDiagnostics(
  screenLabel: string,
  appVersion: string = readWebAppVersion(),
): ScreenContext {
  const browser = describeBrowser(typeof navigator !== "undefined" ? navigator.userAgent : "");
  const viewport = typeof window !== "undefined" ? `${window.innerWidth}×${window.innerHeight}` : "0×0";
  return {
    screen: screenLabel.trim() || DEFAULT_SCREEN_LABEL,
    browser,
    viewport,
    appVersion,
  };
}

export function formatScreenDiagnostics(ctx: ScreenContext): string {
  return `${ctx.screen} · ${ctx.browser} · ${ctx.viewport} · ${ctx.appVersion}`;
}
