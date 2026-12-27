import { useCallback, useState } from "react";
import { getJson } from "../../api/http";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useSymbolInfo } from "../../api/queries";
import { useSendSymbol } from "../pages/sendSymbol";

export type ChatSegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "symbol"; readonly raw: string; readonly token: string; readonly isCode: boolean };

const SYMBOL_MENTION_RE = /\$([0-9A-Za-z]{6}|[가-힣A-Za-z0-9]{2,20})/g;
const SYMBOL_CODE_RE = /^[0-9A-Za-z]{6}$/;

export function isSymbolCodeToken(token: string): boolean {
  return SYMBOL_CODE_RE.test(token) && /\d/.test(token);
}

export function parseSymbolMentions(text: string): readonly ChatSegment[] {
  const segments: ChatSegment[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(SYMBOL_MENTION_RE)) {
    const start = match.index ?? 0;
    const raw = match[0];
    const token = match[1]!;
    if (start > lastIndex) {
      segments.push({ kind: "text", text: text.slice(lastIndex, start) });
    }
    segments.push({ kind: "symbol", raw, token, isCode: isSymbolCodeToken(token) });
    lastIndex = start + raw.length;
  }
  if (lastIndex < text.length) {
    segments.push({ kind: "text", text: text.slice(lastIndex) });
  }
  return segments;
}

export function stripDollarPrefix(text: string): string {
  return parseSymbolMentions(text)
    .map((segment) => (segment.kind === "text" ? segment.text : segment.token))
    .join("");
}

interface SymbolChipProps {
  readonly code?: string;
  readonly query?: string;
  readonly label?: string;
  readonly onSelect?: (code: string) => void;
  readonly className?: string;
}

export function SymbolChip({ code, query, label, onSelect, className = "" }: SymbolChipProps) {
  const sendSymbol = useSendSymbol();
  const info = useSymbolInfo(code ?? null).data;
  const [resolving, setResolving] = useState(false);

  const handleClick = useCallback(async () => {
    if (code) {
      if (onSelect) {
        onSelect(code);
        return;
      }
      sendSymbol(info ?? { code });
      return;
    }
    if (!query || resolving) return;
    setResolving(true);
    try {
      const rows = await getJson<SymbolInfo[]>(`/api/symbols?q=${encodeURIComponent(query)}`);
      const exact = rows.find((row) => row.name === query) ?? rows[0];
      if (!exact) return;
      if (onSelect) {
        onSelect(exact.code);
        return;
      }
      sendSymbol(exact);
    } catch {
      return;
    } finally {
      setResolving(false);
    }
  }, [code, info, onSelect, query, resolving, sendSymbol]);

  const text = label ?? (code ? (info?.name ? `${info.name}` : code) : `$${query ?? ""}`);

  return (
    <button
      type="button"
      className={className ? `comm-symbol-chip ${className}` : "comm-symbol-chip"}
      data-opens-chart=""
      disabled={resolving}
      onClick={() => void handleClick()}
    >
      <span>{text}</span>
      {code && info?.name && <span className="comm-symbol-chip-code num">{code}</span>}
    </button>
  );
}

export function RichSymbolText({ text }: { readonly text: string }) {
  const segments = parseSymbolMentions(text);
  return (
    <>
      {segments.map((segment, index) => {
        if (segment.kind === "text") return <span key={index}>{segment.text}</span>;
        return segment.isCode ? (
          <SymbolChip key={index} code={segment.token} />
        ) : (
          <SymbolChip key={index} query={segment.token} label={segment.raw} />
        );
      })}
    </>
  );
}
