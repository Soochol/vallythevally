import { useState } from "react";
import type { ScreenDraft } from "../screen-dialog/screenForm";

export function useFullRefusal(draft: ScreenDraft | null) {
  const [refusedAt, setRefusedAt] = useState<string | null>(null);
  const current = draft === null ? null : JSON.stringify(draft);
  if (refusedAt !== null && refusedAt !== current) setRefusedAt(null);
  return { refused: refusedAt !== null && refusedAt === current, refuse: () => setRefusedAt(current), dismiss: () => setRefusedAt(null) };
}
