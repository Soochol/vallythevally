export type ProfilePrefs = Readonly<{ displayName: string | null }>;

export const MAX_DISPLAY_NAME = 12;

export const NO_PROFILE: ProfilePrefs = { displayName: null };

const CONTROL_CHARS = /[\p{Cc}\p{Cf}]/gu;

export function normalizeProviderNickname(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(CONTROL_CHARS, "").trim();
  return cleaned === "" ? null : cleaned;
}

export function normalizeDisplayName(raw: string): string | null {
  const cleaned = raw.replace(CONTROL_CHARS, "").trim();
  const clipped = Array.from(cleaned).slice(0, MAX_DISPLAY_NAME).join("").trim();
  return clipped === "" ? null : clipped;
}

export function resolveNickname(
  customName: string | null | undefined,
  providerNickname: string | null | undefined,
): string | null {
  const custom = typeof customName === "string" ? normalizeDisplayName(customName) : null;
  return custom ?? normalizeProviderNickname(providerNickname);
}

export function parseProfilePrefs(raw: unknown): ProfilePrefs {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return NO_PROFILE;
  const { displayName } = raw as Record<string, unknown>;
  const name = typeof displayName === "string" ? normalizeDisplayName(displayName) : null;
  return name === null ? NO_PROFILE : { displayName: name };
}
