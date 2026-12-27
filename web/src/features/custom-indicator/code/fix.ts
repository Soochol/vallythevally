import { offsetAt } from "../../backtest-page/codeText";
import type { ScriptDiagnostic } from "../../../wasm/script/script";
import { NAME_PATTERN } from "../../../lib/codeName";
import { BITWISE_WORDS, withoutBitwise } from "./bitwise";
import { applyChanges } from "./change";
import { codeCalls, isCode, tokenize } from "./lexer";
import { pineRewrite } from "./pine/rewrite";

export interface CodeFix {
  readonly label: string;
  readonly source: string;
}

const QUOTED_NAME = "`(" + NAME_PATTERN + ")`";
const GUESS = new RegExp(`^${QUOTED_NAME}(?:이)?라는 이름이 없습니다\\. ${QUOTED_NAME}[을를] 뜻했나요\\?$`);
const OPEN_PAREN = /^괄호 `\(`가 닫히지 않았습니다\.$/;
const DOTTED = new RegExp(`^속성 접근 \`\\.${NAME_PATTERN}\`[은는] 쓸 수 없습니다\\.`);
const PINE_FUNCTION = /^`(?:nz|na)`(?:(?:이)?라는 이름이 없습니다\.|[은는] (?:계열이라|함수가 아니라|값이 없다는 뜻의 값이라) 부를 수 없습니다\.)/;
const CALLED_VALUE = new RegExp(`^(?:${QUOTED_NAME}[은는] (?:계열이라|함수가 아니라) 부를 수 없습니다\\.|\`open\\(\\)\`은 쓸 수 없습니다\\.)`);
const BITWISE = /^비트 연산 `([&|~])`[은는] /;

function pineFix(source: string, from: number, message: string): CodeFix | null {
  const dotted = DOTTED.test(message);
  if (!dotted && !PINE_FUNCTION.test(message)) return null;
  const made = pineRewrite(source, from, dotted);
  return made && { label: `고치기 → ${made.ours}`, source: made.source };
}

function lagFix(source: string, from: number, message: string): CodeFix | null {
  if (!CALLED_VALUE.test(message) || PINE_FUNCTION.test(message)) return null;
  const call = codeCalls(source).find((one) => one.from === from);
  const [arg, ...others] = call?.args ?? [];
  if (!call?.closed || !arg || arg.keyword !== null || others.length > 0) return null;
  const commas = tokenize(source.slice(arg.to, call.to - 1)).filter(isCode);
  const next = applyChanges(source, [
    { from: call.open, to: call.open + 1, insert: "[" },
    ...commas.map((comma) => ({ from: arg.to + comma.from, to: arg.to + comma.to, insert: "" })),
    { from: call.to - 1, to: call.to, insert: "]" },
  ]);
  return { label: `고치기 → ${call.name}[${source.slice(arg.from, arg.to).replace(/\s+/g, " ")}]`, source: next };
}

function bitwiseFix(source: string, from: number, message: string): CodeFix | null {
  const op = BITWISE.exec(message)?.[1];
  if (!op) return null;
  const next = withoutBitwise(source, from);
  return next === null ? null : { label: `고치기 → ${BITWISE_WORDS[op]}`, source: next };
}

function guessFix(source: string, from: number, diagnostic: ScriptDiagnostic): CodeFix | null {
  const guess = GUESS.exec(diagnostic.message);
  if (!guess || PINE_FUNCTION.test(diagnostic.message)) return null;
  const [, name, meant] = guess;
  const to = offsetAt(source, diagnostic.endLine, diagnostic.endCol);
  if (source.slice(from, to).normalize("NFC") !== name) return null;
  return { label: `고치기 → ${meant}`, source: applyChanges(source, [{ from, to, insert: meant! }]) };
}

function parenFix(source: string, from: number, message: string): CodeFix | null {
  if (!OPEN_PAREN.test(message)) return null;
  const newline = source.indexOf("\n", from);
  const line = source.slice(from, newline < 0 ? source.length : newline);
  const tokens = tokenize(line).filter(isCode);
  const missing = tokens.reduce((open, token) => open + (token.text === "(" ? 1 : token.text === ")" ? -1 : 0), 0);
  const end = from + (tokens.at(-1)?.to ?? 0);
  return missing > 0 ? { label: "괄호 닫기", source: applyChanges(source, [{ from: end, to: end, insert: ")".repeat(missing) }]) } : null;
}

export function fixFor(source: string, diagnostic: ScriptDiagnostic): CodeFix | null {
  const from = offsetAt(source, diagnostic.line, diagnostic.col);
  const { message } = diagnostic;
  return pineFix(source, from, message) ?? lagFix(source, from, message) ?? bitwiseFix(source, from, message) ?? guessFix(source, from, diagnostic) ?? parenFix(source, from, message);
}
