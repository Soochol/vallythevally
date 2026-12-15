import { type RefObject, useEffect, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { MAX_WATCH_GROUPS, type Transfer, type WatchRowRef } from "../../lib/watchlist";
import { quoteBook } from "../../stores/realtime";
import { type PhoneShellTab, useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { watchlistCapToast } from "../../vault-client/directFeedCopy";
import { ArrowIcon, BellIcon, CloseIcon, CopyIcon, ListIcon, PlusIcon } from "../../ui/icons";
import { symbolRowMenuItems } from "../list/symbolRowMenu";
import { Menu, type MenuItem } from "../menu/Menu";
import { type PhoneStockContext, usePhoneShellStore } from "../phone-shell";
import { type GroupNaming, setCollapsed, startGroupByMove } from "../watch/groupActions";
import { removeSymbolFromWatchlist } from "../watch/membershipActions";
import { removalUndo } from "../watch/removalUndo";
import { WatchGroupPickerMenu } from "../watch/WatchGroupPickerMenu";

export interface PhoneWatchRowMenuState {
  readonly row: WatchRowRef;
  readonly name: string;
  readonly kind: "actions" | "transfer" | "group" | "addGroup";
  readonly x: number;
  readonly y: number;
}

export interface PhoneWatchRowMenuProps {
  readonly list: Watchlist;
  readonly listSymbols: readonly SymbolCode[];
  readonly menu: PhoneWatchRowMenuState;
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget: RefObject<HTMLElement | null>;
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
  readonly onOpenTab: (tab: PhoneShellTab) => void;
  readonly onMoved: (row: WatchRowRef) => void;
  readonly onNaming: GroupNaming["onNaming"];
  readonly onChangeKind: (kind: PhoneWatchRowMenuState["kind"]) => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

export function removePhoneWatchRow(list: Watchlist, row: WatchRowRef, name: string, wholeList = false): void {
  if (wholeList) {
    removeSymbolFromWatchlist(list.id, row.code, name);
    return;
  }
  const undo = removalUndo(useWatchlistStore.getState().removeRowWithUndo(list.id, row));
  if (!undo) return;
  const updated = useWatchlistStore.getState().lists.find((item) => item.id === list.id);
  const stillInGroup = updated?.groups.some((group) => group.symbols.includes(row.code)) ?? false;
  const groupName = list.groups.find((group) => group.id === row.groupId)?.name ?? list.name;
  useSelectionStore.getState().showToast(
    stillInGroup ? `${groupName}에서 뺐습니다: ${name}` : `관심종목에서 뺐습니다: ${name}`,
    undo,
  );
}

const MENU_LABEL = {
  actions: "행 동작",
  group: "그룹으로 옮기기",
  transfer: "다른 목록으로",
} as const;

export function PhoneWatchRowMenu({
  list,
  listSymbols,
  menu,
  root,
  focusTarget,
  onOpenStock,
  onOpenTab,
  onMoved,
  onNaming,
  onChangeKind,
  onClose,
}: PhoneWatchRowMenuProps) {
  const { row, name } = menu;
  const { code } = row;
  const lists = useWatchlistStore((s) => s.lists);
  const others = lists.filter((item) => item.id !== list.id);
  const [transferTarget, setTransferTarget] = useState<{ listId: string; how: Transfer } | null>(null);

  useEffect(() => {
    if (menu.kind !== "transfer") setTransferTarget(null);
  }, [menu.kind]);

  if (menu.kind === "addGroup") {
    const canGoBack = list.symbols.includes(code);
    return (
      <WatchGroupPickerMenu
        key="addGroup"
        code={code}
        name={name}
        label={`${name} 그룹에 추가`}
        initialListId={list.id}
        root={root}
        focusTarget={focusTarget}
        style={{ left: menu.x, top: menu.y }}
        onBack={canGoBack ? () => onChangeKind("actions") : undefined}
        onClose={onClose}
      />
    );
  }

  const section = list.groups.find((group) => group.id === row.groupId)?.symbols ?? [];
  const index = section.indexOf(code);
  const last = index < 0 || index === section.length - 1;
  const grouped = list.groups.length > 1;
  const multiMembership = list.groups.filter((group) => group.symbols.includes(code)).length > 1;

  const openStock = () => {
    const quote = quoteBook.get(code).quote;
    onOpenStock(code, {
      context: {
        listSymbols,
        previewName: name,
        previewPrice: quote?.price,
        previewChangeRate: quote?.changeRate,
      },
    });
  };

  const openAlert = () => {
    usePhoneShellStore.getState().setSymbol(code);
    onOpenTab("alerts");
  };

  const move = (step: -1 | 1) => {
    useWatchlistStore.getState().moveBy(list.id, row, step);
    onMoved(row);
  };

  const top = () => {
    useWatchlistStore.getState().move(list.id, row, 0);
    onMoved(row);
  };

  const remove = (wholeList = false) => removePhoneWatchRow(list, row, name, wholeList);

  const actionItems = (): MenuItem[] => {
    const common = symbolRowMenuItems({ name, code, onOpen: openStock, onCompare: openStock });
    return [
      common.heading,
      common.open,
      { kind: "action", label: "알림 걸기", icon: <BellIcon size={16} />, onSelect: openAlert },
      { kind: "separator" },
      { kind: "action", label: "맨 위로", icon: <ArrowIcon dir="up" />, disabled: index <= 0, onSelect: top },
      { kind: "action", label: "위로 옮기기", icon: <ArrowIcon dir="up" />, disabled: index <= 0, onSelect: () => move(-1) },
      { kind: "action", label: "아래로 옮기기", icon: <ArrowIcon dir="down" />, disabled: last, onSelect: () => move(1) },
      { kind: "action", label: "그룹에 추가", icon: <PlusIcon />, keepOpen: true, onSelect: () => onChangeKind("addGroup") },
      { kind: "action", label: "그룹으로 옮기기", icon: <ListIcon />, keepOpen: true, onSelect: () => onChangeKind("group") },
      { kind: "action", label: "다른 목록에 복사", icon: <CopyIcon />, disabled: others.length === 0, keepOpen: true, onSelect: () => onChangeKind("transfer") },
      common.copyCode,
      { kind: "separator" },
      ...(grouped
        ? [
            {
              kind: "action",
              label: "이 그룹에서 빼기",
              icon: <CloseIcon />,
              hint: multiMembership ? "Del" : "Del · 마지막 소속",
              onSelect: () => remove(),
            } satisfies MenuItem,
          ]
        : []),
      {
        kind: "action",
        label: "관심종목에서 빼기",
        icon: <CloseIcon />,
        hint: grouped ? (multiMembership ? "모든 그룹" : undefined) : "Del",
        danger: true,
        onSelect: () => remove(true),
      },
    ];
  };

  const transferList =
    menu.kind === "transfer" && transferTarget !== null
      ? others.find((item) => item.id === transferTarget.listId)
      : undefined;
  const transferPick =
    transferList !== undefined && transferTarget !== null ? { list: transferList, how: transferTarget.how } : null;

  return (
    <Menu
      key={transferPick ? `transfer-${transferPick.list.id}-${transferPick.how}` : menu.kind}
      label={transferPick ? `${name} ${transferPick.list.name} 그룹 선택` : `${name} ${MENU_LABEL[menu.kind]}`}
      root={root}
      focusTarget={focusTarget}
      style={{ left: menu.x, top: menu.y }}
      className="fixed overflow-auto"
      items={
        menu.kind === "actions"
          ? actionItems()
          : menu.kind === "group"
            ? groupMenuItems(list, row, onNaming, onMoved)
            : transferPick
              ? transferGroupItems(list, transferPick.list, row, name, transferPick.how, () => setTransferTarget(null))
              : transferItems(list, row, name, others, (listId, how) => setTransferTarget({ listId, how }))
      }
      onClose={onClose}
    />
  );
}

function groupMenuItems(
  list: Watchlist,
  row: WatchRowRef,
  onNaming: GroupNaming["onNaming"],
  onMoved: (row: WatchRowRef) => void,
): MenuItem[] {
  const assign = (groupId: string) => {
    useWatchlistStore.getState().dropRow(list.id, row, { groupId, before: null }, "move-merging");
    setCollapsed(groupId, false);
    onMoved({ code: row.code, groupId });
  };
  return [
    { kind: "heading", label: "그룹으로 옮기기" },
    ...list.groups.map(
      (group): MenuItem => ({
        kind: "radio",
        label: group.name,
        value: group.id,
        checked: group.id === row.groupId,
        onSelect: () => assign(group.id),
      }),
    ),
    { kind: "separator" },
    {
      kind: "action",
      label: "새 그룹…",
      icon: <PlusIcon />,
      disabled: list.groups.length >= MAX_WATCH_GROUPS,
      onSelect: () => startGroupByMove(list, onNaming, row),
    },
  ];
}

function transferItems(
  list: Watchlist,
  row: WatchRowRef,
  name: string,
  others: readonly Watchlist[],
  pickGroup: (listId: string, how: Transfer) => void,
): MenuItem[] {
  const { code } = row;
  const send = (to: Watchlist, how: Transfer) => {
    const { showToast } = useSelectionStore.getState();
    if (to.symbols.includes(code) && how === "copy") {
      showToast(`${name}은 이미 ${to.name}에 있습니다`);
      return;
    }
    const { blocked, cap } = useWatchlistStore.getState().transfer(list.id, to.id, row, how);
    if (blocked && cap !== null) {
      showToast(watchlistCapToast(cap));
      return;
    }
    showToast(`${how === "move" ? "옮겼습니다" : "복사했습니다"}: ${name} → ${to.name}`);
  };
  const itemFor = (to: Watchlist, how: Transfer): MenuItem =>
    to.groups.length > 1
      ? { kind: "action", label: to.name, hint: `${to.groups.length}개 그룹`, keepOpen: true, onSelect: () => pickGroup(to.id, how) }
      : { kind: "action", label: to.name, onSelect: () => send(to, how) };
  return [
    { kind: "heading", label: "다른 목록으로 옮기기" },
    ...others.map((item) => itemFor(item, "move")),
    { kind: "separator" },
    { kind: "heading", label: "다른 목록에 복사" },
    ...others.map((item) => itemFor(item, "copy")),
  ];
}

function transferGroupItems(
  list: Watchlist,
  to: Watchlist,
  row: WatchRowRef,
  name: string,
  how: Transfer,
  onBack: () => void,
): MenuItem[] {
  const { code } = row;
  const verb = how === "move" ? "옮겼습니다" : "복사했습니다";
  const sendToGroup = (groupId: string, groupName: string) => {
    const { showToast } = useSelectionStore.getState();
    const target = to.groups.find((group) => group.id === groupId);
    if (target?.symbols.includes(code) && how === "copy") {
      showToast(`${name}은 이미 ${to.name} · ${groupName}에 있습니다`);
      return;
    }
    const { blocked, cap } = useWatchlistStore.getState().transfer(list.id, to.id, row, how, groupId);
    if (blocked && cap !== null) {
      showToast(watchlistCapToast(cap));
      return;
    }
    showToast(`${verb}: ${name} → ${to.name} · ${groupName}`);
  };
  return [
    { kind: "action", label: "뒤로", keepOpen: true, onSelect: onBack },
    { kind: "separator" },
    { kind: "heading", label: `${to.name} · ${how === "move" ? "옮길 그룹" : "복사할 그룹"}` },
    ...to.groups.map((group): MenuItem => {
      const present = group.symbols.includes(code);
      return {
        kind: "action",
        label: group.name,
        hint: present ? "이미 있음" : `${group.symbols.length}`,
        onSelect: () => sendToGroup(group.id, group.name),
      };
    }),
  ];
}
