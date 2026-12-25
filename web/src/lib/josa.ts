const HANGUL_FIRST = 0xac00;
const HANGUL_LAST = 0xd7a3;
const HANGUL_RIEUL = 8;

type FinalConsonant = "none" | "rieul" | "other";

const DIGIT_FINAL: readonly FinalConsonant[] = ["other", "rieul", "none", "other", "none", "none", "other", "rieul", "rieul", "none"];

const LATIN_FINAL: readonly (readonly [ending: RegExp, final: FinalConsonant])[] = [
  [/[A-Z]{3}ER$/, "none"],
  [/([Ll]|R|le)$/, "rieul"],
  [/([MNmn]|me|ne|ng|[Tt]ab|[Uu]p)$/, "other"],
];

function spoken(word: string): string {
  const closed = word.replace(/[\s"'“”‘’「」『』.,!?…]+$/, "");
  if (!closed.endsWith(")")) return closed;
  const opened = closed.lastIndexOf("(");
  const before = spoken(closed.slice(0, Math.max(opened, 0)));
  return before === "" ? spoken(closed.slice(opened + 1, -1)) : before;
}

function finalConsonant(word: string): FinalConsonant {
  const read = spoken(word);
  const last = read.at(-1) ?? "";
  const code = last.charCodeAt(0);
  if (code >= HANGUL_FIRST && code <= HANGUL_LAST) {
    const final = (code - HANGUL_FIRST) % 28;
    return final === 0 ? "none" : final === HANGUL_RIEUL ? "rieul" : "other";
  }
  if (last >= "0" && last <= "9") return DIGIT_FINAL[Number(last)]!;
  return LATIN_FINAL.find(([ending]) => ending.test(read))?.[1] ?? "none";
}

export const particle = (word: string, withFinal: string, withoutFinal: string): string => (finalConsonant(word) === "none" ? withoutFinal : withFinal);

export const towardParticle = (word: string): string => (finalConsonant(word) === "other" ? "으로" : "로");

export const subject = (word: string): string => `${word}${particle(word, "이", "가")}`;

export const object = (word: string): string => `${word}${particle(word, "을", "를")}`;

export const topic = (word: string): string => `${word}${particle(word, "은", "는")}`;

export const partner = (word: string): string => `${word}${particle(word, "과", "와")}`;

export const toward = (word: string): string => `${word}${towardParticle(word)}`;
