export type ProfilePrefs = Readonly<{ displayName: string | null }>;

export const MAX_DISPLAY_NAME = 12;

export const NO_PROFILE: ProfilePrefs = { displayName: null };

const CONTROL_CHARS = /[\p{Cc}\p{Cf}]/gu;

export function normalizeDisplayName(raw: string): string | null {
  const cleaned = raw.replace(CONTROL_CHARS, "").trim();
  const clipped = Array.from(cleaned).slice(0, MAX_DISPLAY_NAME).join("").trim();
  return clipped === "" ? null : clipped;
}

export function parseProfilePrefs(raw: unknown): ProfilePrefs {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return NO_PROFILE;
  const { displayName } = raw as Record<string, unknown>;
  const name = typeof displayName === "string" ? normalizeDisplayName(displayName) : null;
  return name === null ? NO_PROFILE : { displayName: name };
}
