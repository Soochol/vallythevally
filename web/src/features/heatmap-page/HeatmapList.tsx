import { memo, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { COPY_KEY_NAME, copyKeyHeld } from "../../lib/copyKey";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useSymbolSearch } from "../../api/queries";
import { sortByValue } from "../../lib/sortByValue";
import { MAX_THEME_SYMBOLS } from "../../lib/heatmapThemes";
import { isIndexCode } from "../../lib/symbol";
import { CloseIcon } from "../../ui/icons";
import type { MenuItem } from "../menu/Menu";
import { EmptyState } from "../overlay/State";
import { nextTableSort } from "../phone-ui/PhoneTable";
import type { PhoneTableSort } from "../phone-ui/types";
import { SortHead, TableHead } from "../ui/ColHead";
import type { SnapshotRow } from "./arrange";
import type { HeatmapSection } from "./HeatmapPage";
import { PhoneHeatmapThemeActions, PhoneHeatmapThemeRow } from "./PhoneHeatmapListParts";
import { normalizeSearchQuery } from "./search";
import type { HeatmapSettings } from "./settings";
import type { ThemeChoice } from "./themeQuickEdit";
import { type ListDrag, ThemeRows, useVisibleThemes, type VisibleTheme } from "./ThemeRows";
import type { InlineEditActions } from "./useHeatmapInlineEdit";

const SEARCH_RESULT_LIMIT = 8;

export interface ListProps {
  sections: readonly HeatmapSection[];
  settings: HeatmapSettings;
  names: ReadonlyMap<SymbolCode, string>;
  themes: readonly ThemeChoice[];
  query: string;
  edit: InlineEditActions;
  onZoom(themeId: string): void;
}

export function RenameField({ title, onCommit, onCancel }: { title: string; onCommit(name: string): void; onCancel(): void }) {
  const [text, setText] = useState(title);
  const done = useRef(false);
  const commitNow = () => {
    if (done.current) return;
    done.current = true;
    onCommit(text);
  };
  const cancelNow = () => {
    if (done.current) return;
    done.current = true;
    onCancel();
  };
  return (
    <input
      className="hm-list-rename"
      aria-label={`${title} 새 이름`}
      value={text}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setText(event.target.value)}
      onBlur={commitNow}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commitNow();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          cancelNow();
        }
      }}
    />
  );
}

export function InlineSymbolAdd({
  themeName,
  symbols,
  onAdd,
  onClose,
}: {
  themeName: string;
  symbols: readonly SymbolCode[];
  onAdd(code: SymbolCode, name: string): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const text = query.trim();
  const search = useSymbolSearch(text);
  const rows = (text === "" ? [] : search.data?.rows ?? [])
    .filter((info) => info.kind !== "index" && !isIndexCode(info.code))
    .slice(0, SEARCH_RESULT_LIMIT);
  const full = symbols.length >= MAX_THEME_SYMBOLS;
  const held = (info: SymbolInfo) => symbols.includes(info.code);
  const settled = text !== "" && search.data?.q === text && !search.isFetching;
  const showDrop = text !== "" && (rows.length > 0 || settled);

  useEffect(() => {
    field.current?.focus();
  }, []);

  const pick = (info: SymbolInfo) => {
    onAdd(info.code, info.name);
    field.current?.focus();
  };

  return (
    <div className="hm-list-add">
      <div className="hm-list-add-bar">
        <input
          ref={field}
          type="search"
          className="hm-list-add-input"
          aria-label={`${themeName} 종목 검색`}
          placeholder="종목명 · 코드 입력 후 Enter (Esc 닫기)"
          value={query}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              const first = rows.find((info) => !held(info));
              if (first && !full) pick(first);
            }
          }}
        />
        <button type="button" className="hm-list-add-close" aria-label="종목 추가 닫기" onClick={onClose}>
          <CloseIcon size={11} />
        </button>
      </div>
      {showDrop && (
        <div className="hm-list-add-drop">
          {rows.length > 0 ? (
            <ul className="hm-list-add-results" aria-label={`${themeName} 종목 검색 결과`}>
              {rows.map((info) => (
                <li key={info.code}>
                  <button
                    type="button"
                    data-code={info.code}
                    disabled={held(info) || full}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pick(info)}
                  >
                    <b>{info.name}</b>
                    <small>{info.code}</small>
                    <em>{held(info) ? "이미 있음" : full ? "가득 참" : "넣기"}</em>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hm-list-add-empty" role="status">찾은 종목이 없습니다</p>
          )}
        </div>
      )}
    </div>
  );
}

interface GroupProps {
  section: HeatmapSection;
  rows: readonly SnapshotRow[];
  names: ReadonlyMap<SymbolCode, string>;
  themes: readonly ThemeChoice[];
  dndEnabled: boolean;
  customSort: boolean;
  expanded: boolean;
  adding: boolean;
  renaming: boolean;
  deleting: boolean;
  dragRef: RefObject<ListDrag | null>;
  onToggle(key: string): void;
  onToggleAdd(key: string): void;
  onStartRename(key: string): void;
  onCommitRename(key: string, name: string): void;
  onCancelRename(): void;
  onAskDelete(key: string): void;
  onCancelDelete(): void;
  onConfirmDelete(key: string): void;
  onZoom(key: string): void;
  onStockDragChange(dragging: boolean): void;
  edit: InlineEditActions;
}

const ListGroup = memo(function ListGroup({
  section,
  rows,
  names,
  themes,
  dndEnabled,
  customSort,
  expanded,
  adding,
  renaming,
  deleting,
  dragRef,
  onToggle,
  onToggleAdd,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
  onZoom,
  onStockDragChange,
  edit,
}: GroupProps) {
  const groupMenuBtn = useRef<HTMLButtonElement>(null);
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [stockDrop, setStockDrop] = useState<"move" | "copy" | null>(null);
  const clearStockDrop = useCallback(() => setStockDrop(null), []);
  const summary = section.theme.summary;

  const groupMenuItems: MenuItem[] = [
    { kind: "action", label: "확대", onSelect: () => onZoom(section.key) },
    { kind: "action", label: "종목 추가", onSelect: () => onToggleAdd(section.key) },
    { kind: "action", label: "이름 바꾸기", onSelect: () => onStartRename(section.key) },
    { kind: "separator" },
    {
      kind: "action",
      label: "지우기",
      danger: true,
      onSelect: () => {
        if (section.symbols.length === 0) onConfirmDelete(section.key);
        else onAskDelete(section.key);
      },
    },
  ];

  return (
    <section
      className="hm-list-group"
      aria-label={`${section.title} 목록`}
      data-group={section.key}
      data-drop-stock={stockDrop ?? undefined}
      onDragOver={(event) => {
        const drag = dragRef.current;
        if (drag?.kind !== "stock" || drag.fromThemeId === section.key) return;
        event.preventDefault();
        setStockDrop(copyKeyHeld(event) ? "copy" : "move");
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) clearStockDrop();
      }}
      onDrop={(event) => {
        const drag = dragRef.current;
        if (drag?.kind !== "stock") return;
        event.preventDefault();
        if (drag.fromThemeId !== section.key) edit.transferStock(drag.fromThemeId, section.key, drag.code, { copy: copyKeyHeld(event) });
        clearStockDrop();
        onStockDragChange(false);
        dragRef.current = null;
      }}
    >
      <PhoneHeatmapThemeRow
        sectionKey={section.key}
        title={section.title}
        summary={summary}
        rowCount={rows.length}
        expanded={expanded}
        renaming={renaming}
        renameSlot={
          <RenameField
            title={section.title}
            onCommit={(nextName) => onCommitRename(section.key, nextName)}
            onCancel={onCancelRename}
          />
        }
        onToggle={onToggle}
      />

      {expanded && (
        <>
          {rows.length === 0 ? (
            <div className="hm-list-empty">
              <span>종목을 끌어 놓거나</span>
              <button type="button" onClick={() => onToggleAdd(section.key)}>+ 종목 추가</button>
            </div>
          ) : (
            <ThemeRows
              section={section}
              rows={rows}
              names={names}
              themes={themes}
              desktop={false}
              showRowMore
              dndEnabled={dndEnabled}
              customSort={customSort}
              dragRef={dragRef}
              edit={edit}
              onStockGroupDrop={setStockDrop}
              onClearGroupMarks={clearStockDrop}
              onStockDragChange={onStockDragChange}
            />
          )}
          {adding && (
            <InlineSymbolAdd
              themeName={section.title}
              symbols={section.symbols}
              onAdd={(code, name) => edit.addSymbol(section.key, code, name)}
              onClose={() => onToggleAdd(section.key)}
            />
          )}
          <PhoneHeatmapThemeActions
            sectionKey={section.key}
            title={section.title}
            deleting={deleting}
            groupMenuBtn={groupMenuBtn}
            groupMenuOpen={groupMenuOpen}
            groupMenuItems={groupMenuItems}
            onAdd={() => onToggleAdd(section.key)}
            onConfirmDelete={onConfirmDelete}
            onCancelDelete={onCancelDelete}
            onToggleGroupMenu={() => setGroupMenuOpen((open) => !open)}
            onCloseGroupMenu={() => setGroupMenuOpen(false)}
          />
        </>
      )}
    </section>
  );
});

type ColumnKey = "name" | "rate" | "rising" | "traded";

const COLUMNS: readonly { readonly key: ColumnKey; readonly label: string; readonly width?: number }[] = [
  { key: "name", label: "테마" },
  { key: "rate", label: "등락률", width: 76 },
  { key: "rising", label: "오른 종목", width: 68 },
  { key: "traded", label: "거래대금 억", width: 92 },
];

const THEME_SORT_VALUE: Readonly<Record<ColumnKey, (theme: VisibleTheme) => number | string | null>> = {
  name: ({ section }) => section.title,
  rate: ({ section }) => section.theme.summary?.weightedRate ?? null,
  rising: ({ section }) => section.theme.summary?.rising ?? null,
  traded: ({ section }) => section.theme.summary?.tradedMillionWon ?? null,
};

const STOCK_SORT_VALUE: Readonly<Record<ColumnKey, ((row: SnapshotRow) => number | string | null) | null>> = {
  name: (row) => row.name,
  rate: (row) => row.changeRate,
  rising: null,
  traded: (row) => row.tradedMillionWon,
};

function sortThemes(themes: readonly VisibleTheme[], sort: PhoneTableSort<ColumnKey> | null): readonly VisibleTheme[] {
  if (sort === null) return themes;
  const stockValue = STOCK_SORT_VALUE[sort.key];
  return sortByValue(themes, sort.direction, THEME_SORT_VALUE[sort.key]).map(({ section, rows }) => ({
    section,
    rows: stockValue === null ? rows : sortByValue(rows, sort.direction, stockValue),
  }));
}

function ThemeColumnHead({ sort, onSort }: { sort: PhoneTableSort<ColumnKey> | null; onSort(next: PhoneTableSort<ColumnKey>): void }) {
  return (
    <table className="phone-table phone-hm-head" data-density="compact" data-sized="true">
      <colgroup>
        {COLUMNS.map((column) => (
          <col key={column.key} style={column.width === undefined ? undefined : { width: column.width }} />
        ))}
      </colgroup>
      <TableHead data-surface="phone">
        <tr>
          {COLUMNS.map((column) => (
            <SortHead
              key={column.key}
              data-col={column.key}
              align={column.key === "name" ? "start" : "end"}
              direction={sort?.key !== column.key ? null : sort.direction === "asc" ? "ascending" : "descending"}
              onSort={() => onSort(nextTableSort(sort, column.key, column.key === "name" ? "asc" : "desc"))}
              buttonProps={{ className: "phone-table-sort" }}
            >
              <span>{column.label}</span>
            </SortHead>
          ))}
        </tr>
      </TableHead>
    </table>
  );
}

export function HeatmapList({ sections, settings, names, themes, query, edit, onZoom }: ListProps) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [columnSort, setColumnSort] = useState<PhoneTableSort<ColumnKey> | null>(null);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [draggingStock, setDraggingStock] = useState(false);
  const dragRef = useRef<ListDrag | null>(null);

  useEffect(() => {
    setColumnSort(null);
  }, [settings.sort, settings.order]);

  const open = useCallback((key: string) => {
    setOpened((current) => (current.has(key) ? current : new Set(current).add(key)));
  }, []);

  useEffect(() => {
    if (edit.justCreatedId === null) return;
    setAddingId(edit.justCreatedId);
    open(edit.justCreatedId);
    edit.clearJustCreated();
  }, [edit, open]);

  const toggle = useCallback((key: string) => {
    setOpened((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);

  const toggleAdd = useCallback((key: string) => {
    setAddingId((current) => (current === key ? null : key));
    open(key);
  }, [open]);

  const startRename = useCallback((key: string) => {
    setRenamingId(key);
    setDeletingId(null);
  }, []);

  const commitRename = useCallback((key: string, name: string) => {
    setRenamingId(null);
    edit.rename(key, name);
  }, [edit]);

  const cancelRename = useCallback(() => setRenamingId(null), []);
  const askDelete = useCallback((key: string) => {
    setDeletingId(key);
    setRenamingId(null);
  }, []);
  const cancelDelete = useCallback(() => setDeletingId(null), []);
  const confirmDelete = useCallback((key: string) => {
    setDeletingId(null);
    setAddingId((current) => (current === key ? null : current));
    edit.removeTheme(key);
  }, [edit]);

  const needle = normalizeSearchQuery(query);
  const found = useVisibleThemes(sections, names, settings.sort, query);
  const visible = useMemo(() => sortThemes(found, columnSort), [found, columnSort]);
  const noMatch = needle !== "" && visible.length === 0;

  return (
    <>
      {noMatch && <EmptyState title="조건에 맞는 종목이 없습니다" />}
      <div className="hm-list-groups" hidden={noMatch}>
        <ThemeColumnHead sort={columnSort} onSort={setColumnSort} />
        <div className="hm-list-col">
          {visible.map(({ section, rows }) => (
            <ListGroup
              key={section.key}
              section={section}
              rows={rows}
              names={names}
              themes={themes}
              dndEnabled={!needle && columnSort === null}
              customSort={settings.sort === "custom" && columnSort === null}
              expanded={needle !== "" || opened.has(section.key)}
              adding={addingId === section.key}
              renaming={renamingId === section.key}
              deleting={deletingId === section.key}
              dragRef={dragRef}
              onToggle={toggle}
              onToggleAdd={toggleAdd}
              onStartRename={startRename}
              onCommitRename={commitRename}
              onCancelRename={cancelRename}
              onAskDelete={askDelete}
              onCancelDelete={cancelDelete}
              onConfirmDelete={confirmDelete}
              onZoom={onZoom}
              onStockDragChange={setDraggingStock}
              edit={edit}
            />
          ))}
        </div>
      </div>
      {draggingStock && <p className="hm-drag-hint" role="status">{COPY_KEY_NAME}를 누르면 복제</p>}
    </>
  );
}
