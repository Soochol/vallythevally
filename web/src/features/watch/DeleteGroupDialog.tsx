import { useId, useState } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { DialogFrame } from "../dialog/DialogParts";
import { setCollapsed } from "./groupActions";
import { removalUndo } from "./removalUndo";

interface DeleteGroupDialogProps {
  list: Watchlist;
  group: WatchGroup;
  onClose(): void;
}

export function DeleteGroupDialog({ list, group, onClose }: DeleteGroupDialogProps) {
  const titleId = useId();
  const radioName = useId();
  const index = list.groups.findIndex((g) => g.id === group.id);
  const others = list.groups.filter((g) => g.id !== group.id);
  const defaultTargetId = (list.groups[index - 1] ?? list.groups[index + 1])?.id ?? others[0]?.id ?? "";
  const [mode, setMode] = useState<"move" | "drop">("move");
  const [targetId, setTargetId] = useState(defaultTargetId);

  const targetGroup = others.find((g) => g.id === targetId) ?? others[0];

  const shared = new Set(others.flatMap((g) => g.symbols));
  const goneCount = group.symbols.filter((c) => !shared.has(c)).length;
  const stayCount = group.symbols.length - goneCount;

  const confirm = () => {
    const store = useWatchlistStore.getState();
    const undo = removalUndo(
      store.deleteGroupWithUndo(list.id, group.id, mode === "move" && targetGroup ? { moveTo: targetGroup.id } : undefined),
    );
    setCollapsed(group.id, false);
    if (undo) {
      const text = mode === "move" && targetGroup
        ? (group.symbols.length > 0
          ? `‘${group.name}’을 지우고 ${group.symbols.length}종목을 ‘${targetGroup.name}’로 옮겼습니다`
          : `‘${group.name}’ 그룹을 지웠습니다`)
        : (goneCount > 0
          ? `‘${group.name}’ 그룹과 ${goneCount}종목을 지웠습니다`
          : `‘${group.name}’ 그룹을 지웠습니다`);
      useSelectionStore.getState().showToast(text, undo);
    }
    onClose();
  };

  return (
    <DialogFrame labelledBy={titleId} width="w-[min(440px,calc(100vw-32px))]" size="compact" onClose={onClose}>
      <div className="ui-dialog-head">
        <h2 id={titleId}>{group.name} 그룹 지우기</h2>
      </div>
      <div className="flex flex-col gap-2 px-4 py-3 text-s text-text-2">
        <p>
          {group.symbols.length > 0
            ? `${group.symbols.length}종목 중 ${stayCount}종목은 다른 그룹에도 있습니다.`
            : "비어 있는 그룹입니다."}
        </p>
        <label className={`flex cursor-pointer items-start gap-2 rounded-m border p-2.5 ${mode === "move" ? "border-accent bg-accent-soft text-text" : "border-line hover:bg-[var(--hover)]"}`}>
          <input
            autoFocus
            type="radio"
            name={radioName}
            value="move"
            checked={mode === "move"}
            onChange={() => setMode("move")}
            className="mt-0.5 flex-none"
          />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex flex-wrap items-center gap-1.5 font-[600] text-text">
              <span>다른 그룹으로 옮기고 지우기</span>
              <select
                aria-label="옮길 그룹"
                value={targetGroup?.id ?? ""}
                onFocus={() => setMode("move")}
                onChange={(e) => {
                  setMode("move");
                  setTargetId(e.target.value);
                }}
                className="h-6 max-w-full rounded-s border border-[var(--line-strong)] bg-surface px-1.5 text-xs font-normal text-text outline-none focus:border-accent"
              >
                {others.map((other) => (
                  <option key={other.id} value={other.id}>
                    {other.name}
                  </option>
                ))}
              </select>
            </span>
            <span className="text-xs text-text-3">이미 그 그룹에 있는 종목은 합칩니다. 목록에서 빠지는 종목 0</span>
          </span>
        </label>
        <label className={`flex cursor-pointer items-start gap-2 rounded-m border p-2.5 ${mode === "drop" ? "border-accent bg-accent-soft text-text" : "border-line hover:bg-[var(--hover)]"}`}>
          <input
            type="radio"
            name={radioName}
            value="drop"
            checked={mode === "drop"}
            onChange={() => setMode("drop")}
            className="mt-0.5 flex-none"
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-[600] text-text">종목도 지우기</span>
            <span className="text-xs text-text-3">{goneCount}종목이 목록에서 빠지고 {stayCount}종목은 다른 그룹에 남습니다</span>
          </span>
        </label>
      </div>
      <div className="ui-dialog-foot justify-end">
        <button type="button" className="btn" onClick={onClose}>취소</button>
        <button type="button" className="btn-danger" onClick={confirm}>그룹 지우기</button>
      </div>
    </DialogFrame>
  );
}
