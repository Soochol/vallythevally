export const LOGIN_PATH = "/login";

const TOKEN_PREFIX = "#token=";
const TOKEN_STATE_KEY = "loginToken";

type EntryHistory = Pick<History, "state" | "replaceState">;

const entryState = (history: EntryHistory): Record<string, unknown> => ({ ...(history.state as Record<string, unknown> | null) });

export function holdLoginToken(url: URL, history: EntryHistory): void {
  if (url.pathname !== LOGIN_PATH || !url.hash.startsWith(TOKEN_PREFIX)) return;
  history.replaceState({ ...entryState(history), [TOKEN_STATE_KEY]: url.hash.slice(TOKEN_PREFIX.length) }, "", url.pathname + url.search);
}

export function heldLoginToken(history: EntryHistory = window.history): string | null {
  const token = entryState(history)[TOKEN_STATE_KEY];
  return typeof token === "string" ? token : null;
}

export function releaseLoginToken(history: EntryHistory = window.history): void {
  const { [TOKEN_STATE_KEY]: token, ...rest } = entryState(history);
  if (token !== undefined) history.replaceState(rest, "");
}

export function safeReturnTo(value: string): string {
  const escapesOrigin = !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\") || /[\u0000-\u001f]/.test(value);
  return escapesOrigin || new URL(value, "http://local.invalid").pathname === LOGIN_PATH ? "/" : value;
}
