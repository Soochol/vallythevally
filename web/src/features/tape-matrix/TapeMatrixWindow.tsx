import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { getJson } from "../../api/http";
import { symbolInfoQuery, useSymbolSearch } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode, isStockCode } from "../../lib/symbol";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { EmptyState } from "../overlay/State";
import { dropPendingOpen } from "../screener/resultActions";
import { Segmented } from "../ui/Segmented";
import { TapeCard, priceToneClass, tapeRejectedMessage } from "./TapeCard";
import { maxFitColumns, tapeGridLayout } from "./tapeGridLayout";
import {
  type GridCols,
  MAX_TAPE_MATRIX_SYMBOLS,
  type TapeDepth,
  type TapeMatrixConfig,
  type TapeMatrixShow,
  loadTapeMatrixConfig,
  saveTapeMatrixConfig,
} from "./tapeMatrixConfig";
import "./tapeMatrix.css";

export {
  MAX_TAPE_MATRIX_SYMBOLS,
  loadTapeMatrixConfig,
  maxFitColumns,
  priceToneClass,
  saveTapeMatrixConfig,
  tapeRejectedMessage,
};
export type { GridCols, TapeDepth, TapeMatrixConfig, TapeMatrixShow };

export type TapeMatrixAddResult = "added" | "duplicate" | "invalid" | "limit";

const tapeMatrixAdders = new Map<WindowId, (code: SymbolCode) => TapeMatrixAddResult>();

export function addSymbolToTapeMatrix(id: WindowId, code: SymbolCode): TapeMatrixAddResult {
  const normalized = code.trim().toUpperCase();
  if (!isStockCode(normalized)) return "invalid";
  const adder = tapeMatrixAdders.get(id);
  if (adder) return adder(normalized);
  const config = loadTapeMatrixConfig(id);
  if (config.symbols.includes(normalized)) return "duplicate";
  if (config.symbols.length >= MAX_TAPE_MATRIX_SYMBOLS) return "limit";
  saveTapeMatrixConfig(id, { ...config, symbols: [...config.symbols, normalized] });
  return "added";
}

const COL_PRESETS: readonly { readonly id: GridCols; readonly label: string }[] = [
  { id: "auto", label: "자동" },
  { id: "2", label: "2열" },
  { id: "3", label: "3열" },
  { id: "4", label: "4열" },
];

export function TapeMatrixWindow({ id }: { id: WindowId }) {
  const queryClient = useQueryClient();
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const windowLink = useLayoutStore((s) => s.layout.windows.find((w) => w.id === id)?.link ?? null);
  const selectedCode = useLayoutStore((s) => (windowLink !== null ? (s.groupSymbols[windowLink] ?? null) : null));
  const [config, setConfig] = useState<TapeMatrixConfig>(() => loadTapeMatrixConfig(id));
  const symbolsRef = useRef(config.symbols);
  symbolsRef.current = config.symbols;
  const bodyRef = useRef<HTMLDivElement>(null);
  const [bodySize, setBodySize] = useState({ width: 720, height: 434 });
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const trimmedDraft = draft.trim();
  const searchQuery = useSymbolSearch(suggestOpen && trimmedDraft.length > 0 ? trimmedDraft : "");
  const suggestions = (searchQuery.data?.rows ?? [])
    .filter((row) => !isIndexCode(row.code) && isStockCode(row.code))
    .slice(0, 6);

  useEffect(() => {
    saveTapeMatrixConfig(id, config);
  }, [id, config]);

  useEffect(() => {
    tapeMatrixAdders.set(id, (code) => {
      if (symbolsRef.current.includes(code)) return "duplicate";
      if (symbolsRef.current.length >= MAX_TAPE_MATRIX_SYMBOLS) return "limit";
      setConfig((prev) => {
        if (prev.symbols.includes(code) || prev.symbols.length >= MAX_TAPE_MATRIX_SYMBOLS) return prev;
        return { ...prev, symbols: [...prev.symbols, code] };
      });
      return "added";
    });
    return () => {
      tapeMatrixAdders.delete(id);
    };
  }, [id]);

  useEffect(() => dropPendingOpen, []);

  useEffect(() => {
    const element = bodyRef.current;
    if (!element) return;
    const sync = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width > 0 || height > 0) {
        setBodySize((prev) => ({
          width: width > 0 ? width : prev.width,
          height: height > 0 ? height : prev.height,
        }));
      }
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const gridLayout = useMemo(
    () =>
      tapeGridLayout({
        bodyWidth: bodySize.width,
        bodyHeight: bodySize.height,
        count: config.symbols.length,
        cols: config.cols,
        depth: config.depth,
        showTotals: config.show.totals,
      }),
    [bodySize.width, bodySize.height, config.symbols.length, config.cols, config.depth, config.show.totals],
  );

  const appendVerifiedSymbol = (code: SymbolCode, displayName?: string) => {
    if (config.symbols.includes(code)) {
      const label = displayName ? `${displayName}(${code})` : code;
      useSelectionStore.getState().showToast(`${label}는 이미 호가 미니 그리드에 있습니다`);
      setDraft("");
      setSuggestOpen(false);
      return;
    }
    if (config.symbols.length >= MAX_TAPE_MATRIX_SYMBOLS) {
      useSelectionStore.getState().showToast(`최대 ${MAX_TAPE_MATRIX_SYMBOLS}종목까지 감시할 수 있습니다`);
      setSuggestOpen(false);
      return;
    }
    setConfig((prev) =>
      prev.symbols.includes(code) || prev.symbols.length >= MAX_TAPE_MATRIX_SYMBOLS
        ? prev
        : { ...prev, symbols: [...prev.symbols, code] },
    );
    setDraft("");
    setSuggestOpen(false);
  };

  const addSymbol = async (event: FormEvent) => {
    event.preventDefault();
    if (adding) return;
    const raw = draft.trim();
    if (raw === "") {
      useSelectionStore.getState().showToast("종목코드나 종목명을 입력하세요");
      return;
    }
    const upper = raw.toUpperCase();
    setAdding(true);
    try {
      if (isStockCode(upper)) {
        if (config.symbols.includes(upper)) {
          useSelectionStore.getState().showToast(`${upper}는 이미 호가 미니 그리드에 있습니다`);
          setDraft("");
          setSuggestOpen(false);
          return;
        }
        const info = await queryClient.fetchQuery(symbolInfoQuery(upper));
        if (isIndexCode(info.code)) {
          useSelectionStore.getState().showToast("지수는 호가 미니 그리드에 추가할 수 없습니다");
          return;
        }
        appendVerifiedSymbol(info.code, info.name);
        return;
      }
      const rows = await queryClient.fetchQuery({
        queryKey: ["symbols-exact", raw],
        queryFn: ({ signal }) => getJson<SymbolInfo[]>(`/api/symbols?q=${encodeURIComponent(raw)}`, signal),
        staleTime: 60_000,
      });
      const match = rows.find((row) => !isIndexCode(row.code) && isStockCode(row.code));
      if (!match) {
        useSelectionStore.getState().showToast("맞는 종목을 찾지 못했습니다");
        return;
      }
      appendVerifiedSymbol(match.code, match.name);
    } catch {
      useSelectionStore.getState().showToast("없는 종목코드입니다");
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="tm-window" data-testid="tape-matrix-window" data-link={windowLink ?? undefined}>
      <div className="tm-head">
        <Segmented
          label="그리드 열 수"
          mode="pressed"
          size="xs"
          value={config.cols}
          options={COL_PRESETS.map((preset) => {
            const disabled = preset.id !== "auto" && Number(preset.id) > gridLayout.fitCols;
            return {
              value: preset.id,
              label: preset.label,
              disabled,
              title: disabled ? "창이 좁음" : undefined,
            };
          })}
          onChange={(cols) => setConfig((prev) => ({ ...prev, cols }))}
        />
        <form className="tm-add-form" onSubmit={(event) => void addSymbol(event)}>
          <div className="tm-search-wrap">
            <input
              type="text"
              className="tm-input"
              placeholder="종목명·코드"
              aria-label="종목코드 추가"
              value={draft}
              onFocus={() => setSuggestOpen(true)}
              onBlur={() => setTimeout(() => setSuggestOpen(false), 120)}
              onChange={(e) => {
                setDraft(e.target.value);
                setSuggestOpen(true);
              }}
            />
            {suggestOpen && trimmedDraft.length > 0 && suggestions.length > 0 && (
              <div className="tm-suggest" role="listbox" aria-label="종목 검색 결과">
                {suggestions.map((row) => (
                  <button
                    key={row.code}
                    type="button"
                    role="option"
                    aria-selected={false}
                    className="tm-suggest-item"
                    onMouseDown={(event) => {
                      event.preventDefault();
                      appendVerifiedSymbol(row.code, row.name);
                    }}
                  >
                    <span className="tm-suggest-name">{row.name}</span>
                    <span className="tm-suggest-code">{row.code}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <button type="submit" className="tm-add-btn" disabled={adding}>추가</button>
        </form>
        <span className="tm-spacer" />
        <span className="tm-meta">{config.symbols.length}종목 동시 감시</span>
      </div>
      <div ref={bodyRef} className="tm-body">
        {!connected ? (
          <FeedConnectGate message={link?.message} />
        ) : config.symbols.length === 0 ? (
          <EmptyState title="감시할 종목을 추가해 주세요" />
        ) : (
          <div
            className="tm-grid"
            data-cols={config.cols}
            data-effective-cols={String(gridLayout.cols)}
            data-depth={String(gridLayout.depth)}
            data-testid="tape-matrix-grid"
            style={{ gridTemplateColumns: `repeat(${gridLayout.cols}, minmax(0, 1fr))` }}
          >
            {config.symbols.map((code) => (
              <TapeCard
                key={code}
                code={code}
                windowId={id}
                scrollRoot={bodyRef}
                depth={gridLayout.depth}
                rowHeight={gridLayout.rowHeight}
                show={config.show}
                selected={selectedCode === code}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
