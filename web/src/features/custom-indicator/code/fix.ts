import { offsetAt } from "../../backtest-page/codeText";
import type { ScriptDiagnostic } from "../../../wasm/script/script";
import { NAME_PATTERN } from "../../../lib/codeName";
import { applyChanges } from "./change";
import { isCode, tokenize } from "./lexer";

export interface CodeFix {
  readonly label: string;
  readonly source: string;
}

const QUOTED_NAME = "`(" + NAME_PATTERN + ")`";
const GUESS = new RegExp(`^${QUOTED_NAME}(?:이)?라는 이름이 없습니다\\. ${QUOTED_NAME}[을를] 뜻했나요\\?$`);
const OPEN_PAREN = /^괄호 `\(`가 닫히지 않았습니다\.$/;

export function fixFor(source: string, diagnostic: ScriptDiagnostic): CodeFix | null {
  const from = offsetAt(source, diagnostic.line, diagnostic.col);
  const guess = GUESS.exec(diagnostic.message);
  if (guess) {
    const [, name, meant] = guess;
    const to = offsetAt(source, diagnostic.endLine, diagnostic.endCol);
    if (source.slice(from, to).normalize("NFC") !== name) return null;
    return { label: `고치기 → ${meant}`, source: applyChanges(source, [{ from, to, insert: meant! }]) };
  }
  if (!OPEN_PAREN.test(diagnostic.message)) return null;
  const newline = source.indexOf("\n", from);
  const line = source.slice(from, newline < 0 ? source.length : newline);
  const tokens = tokenize(line).filter(isCode);
  const missing = tokens.reduce((open, token) => open + (token.text === "(" ? 1 : token.text === ")" ? -1 : 0), 0);
  const end = from + (tokens.at(-1)?.to ?? 0);
  return missing > 0 ? { label: "괄호 닫기", source: applyChanges(source, [{ from: end, to: end, insert: ")".repeat(missing) }]) } : null;
}
