export const LOGIN_PATH = "/login";

const TOKEN_PREFIX = "#token=";

let held: string | null = null;

export function holdLoginToken(url: URL, replaceAddress: (cleaned: string) => void): void {
  if (url.pathname !== LOGIN_PATH || !url.hash.startsWith(TOKEN_PREFIX)) return;
  held = url.hash.slice(TOKEN_PREFIX.length);
  replaceAddress(url.pathname + url.search);
}

export const heldLoginToken = (): string | null => held;

export const releaseLoginToken = (): void => {
  held = null;
};

export function safeReturnTo(value: string): string {
  const escapesOrigin = !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\") || /[\u0000-\u001f]/.test(value);
  return escapesOrigin || new URL(value, "http://local.invalid").pathname === LOGIN_PATH ? "/" : value;
}
