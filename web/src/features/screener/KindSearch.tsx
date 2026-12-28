import { type KeyboardEvent, type RefObject, useLayoutEffect, useRef } from "react";
import { type CustomContext, pickerChoices, type ShelfEntry } from "../../lib/customCondition";
import { Popover } from "../../ui/Popover";
import { PlusIcon } from "../../ui/icons";
import { PopGroup, PopoverFrame, PopSearchField } from "../overlay/PopoverFrame";
import { CategoryNav } from "../overlay/CategoryNav";
import { useCategoryScroll } from "../overlay/categoryScroll";
import { type ChoiceRow, type ConditionChoice, groupChoices, NAMED_GROUP, NAMED_GROUP_CATEGORY, searchConditionChoices } from "../screen-dialog/conditionPick";
import { KIND_GROUPS, type KindChoice } from "../screen-dialog/screenForm";
import "./kind-search.css";

export type KindPick = ConditionChoice | { readonly entry: ShelfEntry };

export interface CreateFromSearch {
  readonly label: string;
  run(): void;
}

interface SearchProps {
  label: string;
  anchor: RefObject<HTMLButtonElement | null>;
  query: string;
  current?: KindChoice;
  currentIndicator?: string;
  custom?: CustomContext;
  create: CreateFromSearch;
  onQuery(query: string): void;
  onPick(pick: KindPick): void;
  onClose(): void;
}

const INDICATOR_GROUP = "내 지표";
const [RANK_GROUP, ...OTHER_GROUPS] = KIND_GROUPS.map((group) => group.label);

const categoryName = (group: string) => group.replace(/ \(.+\)$/, "");
const categoryOfGroup = (group: string) => (group === NAMED_GROUP ? NAMED_GROUP_CATEGORY : group);
const searched = (text: string, query: string) => text.toLowerCase().includes(query.trim().toLowerCase());
const namesIndicator = (name: string, query: string) => searched(`${INDICATOR_GROUP} ${name}`, query);

function refusalOf({ definition }: ShelfEntry): string | null {
  if (!definition) return "지표 코드에 오류가 있습니다";
  if (definition.unscreenable !== null) return definition.unscreenable.replaceAll("`", "");
  return definition.choices.length === 0 ? "고를 값이 없습니다. 코드에 변수를 만드세요." : null;
}

function startingCategory(current: KindChoice | undefined, currentIndicator: string | undefined): string {
  if (currentIndicator !== undefined || current === "custom_indicator") return INDICATOR_GROUP;
  return KIND_GROUPS.find((group) => current !== undefined && group.kinds.includes(current))?.label ?? RANK_GROUP!;
}

function KindGroup({ label, rows, current, aimed, onPick }: { label: string; rows: readonly ChoiceRow[]; current?: KindChoice; aimed: ChoiceRow | null; onPick(pick: KindPick): void }) {
  return (
    <PopGroup label={label} data-category={categoryOfGroup(label)}>
      {rows.map((choice) => (
        <button key={choice.kind} type="button" title={choice.hint} aria-current={choice.kind === current || undefined} data-aimed={choice === aimed ? "" : undefined} className="kind-row" onClick={() => onPick(choice.pick)}>
          <span className="kind-row-name">{choice.label}</span>
          <span aria-hidden="true" className="kind-row-hint">{choice.hint}</span>
        </button>
      ))}
    </PopGroup>
  );
}

function IndicatorGroup({ entries, status, current, aimed, create, onPick }: { entries: readonly ShelfEntry[]; status: CustomContext["shelf"]["status"]; current?: string; aimed: ShelfEntry | null; create: CreateFromSearch | null; onPick(pick: KindPick): void }) {
  return (
    <PopGroup label={INDICATOR_GROUP} data-category={INDICATOR_GROUP}>
      {entries.map((entry) => {
        const refusal = refusalOf(entry);
        const hint = refusal ?? pickerChoices(entry.definition!.choices).map((choice) => choice.name).join(", ");
        return (
          <button key={entry.id} type="button" disabled={refusal !== null} aria-current={entry.id === current || undefined} data-aimed={entry === aimed ? "" : undefined} className="kind-row" onClick={() => onPick({ entry })}>
            <span className="kind-row-name">{entry.name}</span>
            <span className="kind-row-hint" data-refusal={refusal === null ? undefined : ""}>{hint}</span>
          </button>
        );
      })}
      {status === "loading" && <p className="kind-note">내 지표 불러오는 중</p>}
      {status === "error" && <p className="kind-note text-danger">내 지표를 불러오지 못했습니다</p>}
      {create && <button type="button" className="kind-row text-text-2" onClick={create.run}><PlusIcon size={12} />{create.label}</button>}
    </PopGroup>
  );
}

export function KindSearch({ label, anchor, query, current, currentIndicator, custom, create, onQuery, onPick, onClose }: SearchProps) {
  const search = useRef<HTMLInputElement>(null);
  const scroll = useCategoryScroll(() => startingCategory(current, currentIndicator));
  const { list, category, setCategory, scrollToCategory, releaseJump } = scroll;

  const choices = searchConditionChoices(query);
  const groups = groupChoices(choices);
  const entries = custom?.shelf.entries.filter((entry) => namesIndicator(entry.name, query)) ?? [];
  const creatable = custom !== undefined && namesIndicator(create.label, query);
  const indicatorsShown = entries.length > 0 || creatable;
  const aimedChoice = query.trim() === "" ? null : choices[0] ?? null;
  const aimedEntry = query.trim() === "" || aimedChoice ? null : entries.find((entry) => refusalOf(entry) === null) ?? null;
  const found = new Set([...groups.map((group) => categoryOfGroup(group.label)), ...(indicatorsShown ? [INDICATOR_GROUP] : [])]);
  const names = [RANK_GROUP!, ...(custom ? [INDICATOR_GROUP] : []), ...OTHER_GROUPS];

  useLayoutEffect(() => {
    if (current !== undefined) scrollToCategory(category, "instant");
  }, []);

  const type = (next: string) => {
    const nextGroups = groupChoices(searchConditionChoices(next));
    releaseJump();
    onQuery(next);
    if (list.current) list.current.scrollTop = 0;
    const named = custom !== undefined && [create.label, ...custom.shelf.entries.map((entry) => entry.name)].some((name) => namesIndicator(name, next));
    const first = nextGroups[0]?.label;
    if (first === RANK_GROUP || !named) setCategory(first === undefined ? RANK_GROUP! : categoryOfGroup(first));
    else setCategory(INDICATOR_GROUP);
  };

  const moveFocus = (event: KeyboardEvent) => {
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const index = buttons.findIndex((button) => button === document.activeElement);
    const next = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    releaseJump();
    buttons[(next + buttons.length) % buttons.length]?.focus();
  };

  const kindGroup = (group: (typeof groups)[number]) => <KindGroup key={group.label} label={group.label} rows={group.rows} current={current} aimed={aimedChoice} onPick={onPick} />;
  return (
    <Popover anchor={anchor} role="dialog" aria-label={label} onClose={onClose} className="kind-search">
      <PopoverFrame
        head={{
          search: (
            <PopSearchField
              ref={search}
              autoFocus
              aria-label="조건 종류 검색"
              placeholder="신고가, 이동평균, RSI…"
              value={query}
              onChange={(event) => type(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  const pick = choices[0]?.pick ?? entries.find((entry) => refusalOf(entry) === null);
                  if (!pick) return;
                  event.preventDefault();
                  onPick("definition" in pick ? { entry: pick } : pick);
                }
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
                }
              }}
            />
          ),
        }}
      >
        <CategoryNav label="조건 묶음" names={names} found={found} scroll={scroll} nameOf={categoryName} onJump={() => search.current?.focus({ preventScroll: true })} />
        <div ref={list} aria-label="조건 종류" className="kind-list" onKeyDown={moveFocus} {...scroll.follow}>
          {groups.filter((group) => group.label === RANK_GROUP).map(kindGroup)}
          {custom && indicatorsShown && <IndicatorGroup entries={entries} status={custom.shelf.status} current={currentIndicator} aimed={aimedEntry} create={creatable ? { label: create.label, run: () => { onClose(); create.run(); } } : null} onPick={onPick} />}
          {groups.filter((group) => group.label !== RANK_GROUP).map(kindGroup)}
          {groups.length === 0 && !indicatorsShown && <p className="kind-note">맞는 조건이 없습니다</p>}
        </div>
      </PopoverFrame>
    </Popover>
  );
}
