import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { getJson } from "../../api/http";
import { symbolInfoQuery, useSymbolSearch } from "../../api/queries";
import { isIndexCode, isStockCode } from "../../lib/symbol";
import { useSelectionStore } from "../../stores/selection";
import { CloseIcon, CogIcon, PenIcon, PlusIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { Segmented } from "../ui/Segmented";
import type { TapeMatrixShow } from "../../layout/windows/tapeMatrixConfig";
import {
  checkTapeMatrixAdd,
  type GridCols,
  MAX_TAPE_MATRIX_SYMBOLS,
  tapeMatrixAddNotice,
  type TapeDepth,
  type TapeMatrixConfig,
} from "./legacyConfig";

export const DEPTH_PRESETS: readonly { readonly id: TapeDepth; readonly label: string }[] = [
  { id: "fit", label: "맞춤" },
  { id: "5", label: "5단" },
  { id: "10", label: "10단" },
];

export const COL_PRESETS: readonly { readonly id: GridCols; readonly label: string; readonly ariaLabel: string }[] = [
  { id: "auto", label: "자동", ariaLabel: "자동" },
  { id: "2", label: "2", ariaLabel: "2열" },
  { id: "3", label: "3", ariaLabel: "3열" },
  { id: "4", label: "4", ariaLabel: "4열" },
];

const SHOW_FLAGS: readonly { readonly key: keyof TapeMatrixShow; readonly label: string }[] = [
  { key: "rate", label: "호가별 등락률" },
  { key: "bars", label: "잔량 막대" },
  { key: "totals", label: "총잔량 비율 바" },
  { key: "vi", label: "VI·예상체결 표시" },
  { key: "skip", label: "빈 호가 건너뛰기" },
];

export interface TapeSearchPopoverProps {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly symbols: readonly SymbolCode[];
  readonly replaceTarget?: { readonly code: SymbolCode; readonly name: string } | null;
  readonly onPick: (code: SymbolCode, name?: string) => boolean;
  readonly onClose: () => void;
}

export function TapeSearchPopover({
  anchor,
  symbols,
  replaceTarget = null,
  onPick,
  onClose,
}: TapeSearchPopoverProps) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const trimmed = draft.trim();
  const searchQuery = useSymbolSearch(trimmed.length > 0 ? trimmed : "");
  const suggestions = (searchQuery.data?.rows ?? [])
    .filter((row) => !isIndexCode(row.code) && isStockCode(row.code))
    .slice(0, 8);

  const isFull = symbols.length >= MAX_TAPE_MATRIX_SYMBOLS && replaceTarget === null;
  const clampedActive = suggestions.length > 0 ? Math.min(activeIndex, suggestions.length - 1) : 0;

  useEffect(() => {
    if (!isFull) inputRef.current?.focus({ preventScroll: true });
  }, [isFull]);

  const selectRow = (code: SymbolCode, name?: string) => {
    const added = onPick(code, name);
    if (!added) return;
    setDraft("");
    setActiveIndex(0);
    if (replaceTarget !== null || symbols.length + 1 >= MAX_TAPE_MATRIX_SYMBOLS) {
      onClose();
      return;
    }
    inputRef.current?.focus({ preventScroll: true });
  };

  const submitDraft = async () => {
    if (adding || isFull) return;
    if (trimmed === "") {
      useSelectionStore.getState().showToast("종목코드나 종목명을 입력하세요");
      return;
    }
    if (suggestions.length > 0) {
      const picked = suggestions[clampedActive] ?? suggestions[0]!;
      selectRow(picked.code, picked.name);
      return;
    }
    const upper = trimmed.toUpperCase();
    setAdding(true);
    try {
      if (isStockCode(upper)) {
        if (checkTapeMatrixAdd(symbols, upper) === "duplicate") {
          useSelectionStore.getState().showToast(tapeMatrixAddNotice("duplicate", upper));
          setDraft("");
          return;
        }
        const info = await queryClient.fetchQuery(symbolInfoQuery(upper));
        if (isIndexCode(info.code)) {
          useSelectionStore.getState().showToast("지수는 호가 미니 그리드에 추가할 수 없습니다");
          return;
        }
        selectRow(info.code, info.name);
        return;
      }
      const rows = await queryClient.fetchQuery({
        queryKey: ["symbols-exact", trimmed],
        queryFn: ({ signal }) => getJson<SymbolInfo[]>(`/api/symbols?q=${encodeURIComponent(trimmed)}`, signal),
        staleTime: 60_000,
      });
      const match = rows.find((row) => !isIndexCode(row.code) && isStockCode(row.code));
      if (!match) {
        useSelectionStore.getState().showToast("맞는 종목을 찾지 못했습니다");
        return;
      }
      selectRow(match.code, match.name);
    } catch {
      useSelectionStore.getState().showToast("없는 종목코드입니다");
    } finally {
      setAdding(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitDraft();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      if (suggestions.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % suggestions.length);
    } else if (event.key === "ArrowUp") {
      if (suggestions.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
    }
  };

  const title = replaceTarget
    ? `${replaceTarget.name} 자리에 넣을 종목`
    : "종목 추가";

  return (
    <Popover
      solid
      anchor={anchor}
      releasesClick={(target) => anchor.current?.contains(target) === true}
      onClose={onClose}
      role="dialog"
      aria-label={title}
      className="tm-pop"
      data-testid="tape-add-popover"
    >
      <p className="tm-pop-head">
        {title} · {symbols.length}/{MAX_TAPE_MATRIX_SYMBOLS}
      </p>
      {isFull ? (
        <p className="tm-pop-hint" data-testid="tape-add-full">
          {MAX_TAPE_MATRIX_SYMBOLS}종목이 가득 찼습니다. 카드를 지우거나 교체하세요.
        </p>
      ) : (
        <form onSubmit={handleSubmit} className="tm-pop-form">
          <input
            ref={inputRef}
            type="text"
            className="tm-pop-input"
            placeholder="종목명·코드"
            aria-label="종목 검색"
            value={draft}
            disabled={adding}
            onChange={(event) => {
              setDraft(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
          />
          {trimmed.length > 0 && (
            <div className="tm-pop-list" role="listbox" aria-label="종목 검색 결과">
              {suggestions.length === 0 ? (
                <p className="tm-pop-hint">
                  {searchQuery.isFetching ? "검색 중…" : "맞는 종목이 없습니다"}
                </p>
              ) : (
                suggestions.map((row, index) => {
                  const alreadyIn = symbols.includes(row.code);
                  const active = index === clampedActive;
                  return (
                    <button
                      key={row.code}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-active={active ? "" : undefined}
                      className={alreadyIn ? "tm-pop-item tm-pop-item-dis" : "tm-pop-item"}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => selectRow(row.code, row.name)}
                    >
                      <span className="tm-pop-item-name">{row.name}</span>
                      <span className="tm-pop-item-code">
                        {alreadyIn ? "이미 있음" : row.code}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
          <p className="tm-pop-hint">↑↓ 이동 · Enter 넣기 · Esc 닫기</p>
        </form>
      )}
    </Popover>
  );
}

export interface TapeMatrixToolbarProps {
  readonly config: TapeMatrixConfig;
  readonly fitCols: number;
  readonly editMode: boolean;
  readonly addOpen: boolean;
  readonly addButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onToggleAdd: () => void;
  readonly onCloseAdd: () => void;
  readonly onPickSymbol: (code: SymbolCode, name?: string) => boolean;
  readonly onChangeDepth: (depth: TapeDepth) => void;
  readonly onChangeCols: (cols: GridCols) => void;
  readonly onToggleShow: (key: keyof TapeMatrixShow, checked: boolean) => void;
  readonly onToggleEdit: () => void;
  readonly onClearAll: () => void;
  readonly groupSlot?: ReactNode;
}

export function TapeMatrixToolbar({
  config,
  fitCols,
  editMode,
  addOpen,
  addButtonRef,
  onToggleAdd,
  onCloseAdd,
  onPickSymbol,
  onChangeDepth,
  onChangeCols,
  onToggleShow,
  onToggleEdit,
  onClearAll,
  groupSlot,
}: TapeMatrixToolbarProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const gearRef = useRef<HTMLButtonElement>(null);

  if (editMode) {
    return (
      <div className="tm-head tm-head-edit" data-testid="tape-matrix-toolbar">
        <b className="tm-edit-title">카드 편집</b>
        <span className="tm-edit-hint">끌어서 순서를 바꾸고, 교체하거나 지웁니다</span>
        <span className="tm-spacer" />
        <button
          type="button"
          className="tm-tb-btn"
          data-testid="tape-edit-clear"
          disabled={config.symbols.length === 0}
          onClick={onClearAll}
        >
          전체 비우기
        </button>
        <button
          type="button"
          className="tm-tb-btn tm-tb-btn-primary"
          data-testid="tape-edit-done"
          onClick={onToggleEdit}
        >
          완료
        </button>
      </div>
    );
  }

  const depthOptions = DEPTH_PRESETS.map((preset) => ({
    value: preset.id,
    label: preset.label,
  }));

  const colOptions = COL_PRESETS.map((preset) => {
    const disabled = preset.id !== "auto" && Number(preset.id) > fitCols;
    return {
      value: preset.id,
      label: preset.label,
      ariaLabel: preset.ariaLabel,
      disabled,
      title: disabled ? "창이 좁음" : undefined,
    };
  });

  return (
    <div className="tm-head" data-testid="tape-matrix-toolbar">
      <button
        ref={addButtonRef}
        type="button"
        className="tm-tb-btn tm-tb-btn-primary"
        data-testid="tape-add-btn"
        aria-expanded={addOpen}
        onClick={() => {
          setSettingsOpen(false);
          onToggleAdd();
        }}
      >
        <PlusIcon size={12} />
        <span>종목</span>
        <span className="tm-tb-cnt">
          {config.symbols.length}/{MAX_TAPE_MATRIX_SYMBOLS}
        </span>
      </button>
      {addOpen && (
        <TapeSearchPopover
          anchor={addButtonRef}
          symbols={config.symbols}
          onPick={onPickSymbol}
          onClose={onCloseAdd}
        />
      )}
      {groupSlot}
      <span className="tm-spacer" />
      <Segmented
        label="호가 단수"
        mode="pressed"
        size="xs"
        className="tm-tb-depth"
        value={config.depth}
        options={depthOptions}
        onChange={onChangeDepth}
      />
      <Segmented
        label="그리드 열 수"
        mode="pressed"
        size="xs"
        className="tm-tb-cols"
        value={config.cols}
        options={colOptions}
        onChange={onChangeCols}
      />
      <button
        type="button"
        className="tm-tb-icon"
        data-testid="tape-edit-btn"
        title="카드 편집"
        aria-label="카드 편집"
        onClick={() => {
          setSettingsOpen(false);
          onCloseAdd();
          onToggleEdit();
        }}
      >
        <PenIcon size={13} />
      </button>
      <button
        ref={gearRef}
        type="button"
        className="tm-tb-icon"
        data-testid="tape-settings-btn"
        title="표시 설정"
        aria-label="표시 설정"
        aria-expanded={settingsOpen}
        onClick={() => {
          onCloseAdd();
          setSettingsOpen((was) => !was);
        }}
      >
        <CogIcon size={14} />
      </button>
      {settingsOpen && (
        <Popover
          solid
          anchor={gearRef}
          releasesClick={(target) => gearRef.current?.contains(target) === true}
          onClose={() => setSettingsOpen(false)}
          role="dialog"
          aria-label="표시 설정"
          className="tm-pop"
          data-testid="tape-settings-popover"
        >
          <p className="tm-pop-head">표시 설정</p>
          <div className="tm-pop-row">
            <span>호가 단수</span>
            <Segmented
              label="호가 단수 설정"
              mode="pressed"
              size="xs"
              value={config.depth}
              options={depthOptions}
              onChange={onChangeDepth}
            />
          </div>
          <div className="tm-pop-row">
            <span>열 수</span>
            <Segmented
              label="열 수 설정"
              mode="pressed"
              size="xs"
              value={config.cols}
              options={colOptions}
              onChange={onChangeCols}
            />
          </div>
          <hr className="tm-pop-hr" />
          {SHOW_FLAGS.map((flag) => (
            <label key={flag.key} className="tm-pop-flag">
              <input
                type="checkbox"
                checked={config.show[flag.key]}
                onChange={(event) => onToggleShow(flag.key, event.target.checked)}
              />
              <span>{flag.label}</span>
            </label>
          ))}
          <hr className="tm-pop-hr" />
          <button
            type="button"
            className="tm-pop-item tm-pop-item-danger"
            data-testid="tape-clear-all-btn"
            disabled={config.symbols.length === 0}
            onClick={() => {
              setSettingsOpen(false);
              onClearAll();
            }}
          >
            <CloseIcon size={12} />
            <span className="tm-pop-item-name">전체 비우기</span>
          </button>
        </Popover>
      )}
    </div>
  );
}
