import type { TipTone } from "../overlay/TipContent";

export const journalTone = (tone: "up" | "dn" | "" | undefined): TipTone | undefined => (tone === "up" ? "up" : tone === "dn" ? "down" : undefined);
