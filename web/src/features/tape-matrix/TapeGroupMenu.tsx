import { type RefObject } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { isIndexCode, isStockCode } from "../../lib/symbol";
import { useWatchlistStore } from "../../stores/watchlist";
import { StarIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { MAX_TAPE_MATRIX_SYMBOLS } from "../../layout/windows/tapeMatrixConfig";

export interface TapeGroupEntry {
  readonly id: string;
  readonly name: string;
  readonly listName: string | null;
  readonly symbols: readonly SymbolCode[];
}

export interface FillGroupResult {
  readonly symbols: readonly SymbolCode[];
  readonly total: number;
  readonly truncated: number;
}

export interface AppendGroupResult {
  readonly next: readonly SymbolCode[];
  readonly added: number;
  readonly skipped: number;
}

export function groupStockSymbols(codes: readonly SymbolCode[]): readonly SymbolCode[] {
  const seen = new Set<SymbolCode>();
  const valid: SymbolCode[] = [];
  for (const raw of codes) {
    const code = raw.trim().toUpperCase();
    if (isIndexCode(code) || !isStockCode(code) || seen.has(code)) continue;
    seen.add(code);
    valid.push(code);
  }
  return valid;
}

export function fillFromGroup(source: readonly SymbolCode[], limit = MAX_TAPE_MATRIX_SYMBOLS): FillGroupResult {
  const clean = groupStockSymbols(source);
  const symbols = clean.slice(0, limit);
  return {
    symbols,
    total: clean.length,
    truncated: Math.max(0, clean.length - symbols.length),
  };
}

export function appendFromGroup(
  current: readonly SymbolCode[],
  source: readonly SymbolCode[],
  limit = MAX_TAPE_MATRIX_SYMBOLS,
): AppendGroupResult {
  const existing = new Set(current);
  const candidates = groupStockSymbols(source).filter((code) => !existing.has(code));
  const room = Math.max(0, limit - current.length);
  const taken = candidates.slice(0, room);
  return {
    next: taken.length > 0 ? [...current, ...taken] : current,
    added: taken.length,
    skipped: candidates.length - taken.length,
  };
}

export function collectWatchlistEntries(lists: readonly Watchlist[]): readonly TapeGroupEntry[] {
  const entries: TapeGroupEntry[] = [];
  const multiList = lists.length > 1;
  for (const list of lists) {
    const listSymbols = groupStockSymbols(list.symbols);
    if (listSymbols.length > 0) {
      entries.push({
        id: `list:${list.id}`,
        name: list.name,
        listName: null,
        symbols: listSymbols,
      });
    }
    for (const group of list.groups) {
      const groupSymbols = groupStockSymbols(group.symbols);
      if (groupSymbols.length === 0) continue;
      entries.push({
        id: `group:${list.id}:${group.id}`,
        name: group.name,
        listName: multiList ? list.name : null,
        symbols: groupSymbols,
      });
    }
  }
  return entries;
}

export interface TapeGroupMenuProps {
  readonly open: boolean;
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly onToggle: () => void;
  readonly onClose: () => void;
  readonly onFill: (entry: TapeGroupEntry) => void;
  readonly onAppend: (entry: TapeGroupEntry) => void;
}

export function TapeGroupMenu({
  open,
  buttonRef,
  onToggle,
  onClose,
  onFill,
  onAppend,
}: TapeGroupMenuProps) {
  const lists = useWatchlistStore((s) => s.lists);
  const entries = collectWatchlistEntries(lists);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tm-tb-btn"
        data-testid="tape-group-btn"
        aria-expanded={open}
        onClick={onToggle}
      >
        <StarIcon size={12} />
        <span>관심그룹</span>
      </button>
      {open && (
        <Popover
          solid
          anchor={buttonRef}
          releasesClick={(target) => buttonRef.current?.contains(target) === true}
          onClose={onClose}
          role="dialog"
          aria-label="관심종목 그룹으로 채우기"
          className="tm-pop"
          data-testid="tape-group-popover"
        >
          <p className="tm-pop-head">관심종목 그룹으로 채우기</p>
          {entries.length === 0 ? (
            <p className="tm-pop-hint">담긴 종목이 있는 관심종목 그룹이 없습니다.</p>
          ) : (
            <div className="tm-pop-list">
              {entries.map((entry) => (
                <div
                  key={entry.id}
                  className="tm-pop-item tm-pop-group-row"
                  data-testid={`tape-group-row-${entry.id}`}
                >
                  <button
                    type="button"
                    className="tm-pop-group-fill"
                    data-testid={`tape-group-fill-${entry.id}`}
                    onClick={() => {
                      onFill(entry);
                      onClose();
                    }}
                  >
                    <span className="tm-pop-item-name">
                      {entry.listName ? `${entry.listName} · ${entry.name}` : entry.name}
                    </span>
                    <span className="tm-pop-item-code">
                      {entry.symbols.length}종목
                      {entry.symbols.length > MAX_TAPE_MATRIX_SYMBOLS ? ` · 앞 ${MAX_TAPE_MATRIX_SYMBOLS}` : ""}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="tm-pop-plus"
                    data-testid={`tape-group-append-${entry.id}`}
                    title="지금 그리드에 더하기"
                    onClick={() => {
                      onAppend(entry);
                      onClose();
                    }}
                  >
                    ＋ 더하기
                  </button>
                </div>
              ))}
            </div>
          )}
          <p className="tm-pop-hint">
            누르면 그리드를 그 그룹으로 바꿉니다(되돌리기 가능). 최대 {MAX_TAPE_MATRIX_SYMBOLS}종목.
          </p>
        </Popover>
      )}
    </>
  );
}
