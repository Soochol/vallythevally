export const VOICE_GROUPS = [
  { label: "맑게", voices: ["glass", "bell", "crystal", "box", "xylo"] },
  { label: "부드럽게", voices: ["wood", "marimba", "drop", "harp", "kalimba"] },
  { label: "또렷하게", voices: ["beep", "pop", "click", "call", "radar"] },
  { label: "귀에 띄게", voices: ["gong", "piano", "chord", "coin", "whistle"] },
] as const;

export type VoiceId = (typeof VOICE_GROUPS)[number]["voices"][number];

export const VOICE_IDS: readonly VoiceId[] = VOICE_GROUPS.flatMap((group): readonly VoiceId[] => group.voices);
