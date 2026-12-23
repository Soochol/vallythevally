import { Fragment, useEffect, useId, useState } from "react";
import { addKey, type HotkeyGroup, hotkeyAction, HOTKEY_GROUP_LABEL, keyLabel, keyOf, moveKey, removeKey, resetAction, resetAllActions } from "../../lib/hotkeys";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useActionKeys, useUiStore } from "../../stores/ui";
import { ChevronIcon } from "../../ui/icons";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Segmented } from "../ui/Segmented";
import { HotkeyActionRow, type HotkeyNotice } from "./HotkeyActionRow";
import { HotkeyKeyboard } from "./HotkeyKeyboard";
import { HotkeyKeyPieces } from "./HotkeyKeyPieces";
import { useHotkeyRecording } from "./hotkeyRecording";
import { changedActions, type FoldState, groupViews, keylessCount, LOCKED_KEY_ROWS, lockedKeyPieces, lockedReason } from "./hotkeysView";
import "./hotkeys-tab.css";

const GROUP_OPTIONS = (Object.keys(HOTKEY_GROUP_LABEL) as HotkeyGroup[]).map((value) => ({ value, label: HOTKEY_GROUP_LABEL[value] }));

const MODIFIER_ONLY = /^(Control|Alt|Shift|Meta)(Left|Right)$/;

const noticeText = (n: HotkeyNotice): string => {
  if (n.kind === "taken") return `${keyLabel(n.key)}는 "${n.by.name}"에 쓰고 있습니다. 이 동작으로 옮길까요?`;
  if (n.kind === "locked") return `${keyLabel(n.key)}는 바꿀 수 없는 키입니다. ${lockedReason(n.key)}`.trim();
  return "이미 이 동작의 키입니다";
};

const withToggled = <T,>(set: ReadonlySet<T>, value: T): Set<T> => {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
};

function FoldToggle({ open, label, onClick }: { open: boolean; label: string; onClick(): void }) {
  return (
    <button type="button" className="hk-more" aria-expanded={open} onClick={onClick}>
      <span className={open ? "rotate-180" : undefined}><ChevronIcon size={14} /></span>
      {open ? "접기" : label}
    </button>
  );
}

export function HotkeysMenuContent() {
  const hotkeys = useUiStore((s) => s.prefs.hotkeys);
  const setHotkeys = useUiStore((s) => s.setHotkeys);
  const keys = useActionKeys();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const recordingId = useHotkeyRecording((s) => s.actionId);
  const startRecording = useHotkeyRecording((s) => s.start);
  const stopRecording = useHotkeyRecording((s) => s.stop);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<HotkeyNotice | null>(null);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [fold, setFold] = useState<FoldState>({ opened: new Set(), pinned: new Set() });
  const [lockedOpen, setLockedOpen] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState<HotkeyGroup>(GROUP_OPTIONS[0]!.value);
  const [replacing, setReplacing] = useState<{ actionId: string; key: string } | null>(null);
  const searchId = useId();
  const groups = groupViews(keys, query, fold);
  const changed = changedActions(hotkeys, keys);
  const searching = query.trim() !== "";
  const visibleGroups = searching ? groups : groups.filter(({ group }) => group === selectedGroup);
  const withoutReplaced = (next: typeof hotkeys, actionId: string) => (replacing?.actionId === actionId ? removeKey(next, actionId, replacing.key) : next);

  useEffect(() => {
    if (recordingId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (MODIFIER_ONLY.test(e.code)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      stopRecording();
      if (e.code === "Escape") return;
      const key = keyOf(e);
      const result = addKey(hotkeys, recordingId, key);
      if (result.kind === "added") {
        setHotkeys(withoutReplaced(result.hotkeys, recordingId));
        setNotice(null);
      } else if (result.kind === "taken") setNotice({ actionId: recordingId, kind: "taken", key, by: result.by });
      else setNotice({ actionId: recordingId, kind: result.kind, key });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recordingId, replacing, hotkeys, setHotkeys, stopRecording]);

  useEffect(() => {
    if (replacing === null || recordingId !== replacing.actionId) return;
    document.querySelector(`[data-action="${CSS.escape(replacing.actionId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [replacing, recordingId]);

  useEffect(() => stopRecording, [stopRecording]);

  const pin = (...ids: string[]) => setFold((prev) => ({ ...prev, pinned: new Set([...prev.pinned, ...ids]) }));

  const toggleFold = (group: HotkeyGroup) =>
    setFold((prev) => ({
      opened: withToggled(prev.opened, group),
      pinned: prev.opened.has(group) ? new Set([...prev.pinned].filter((id) => id === recordingId || id === notice?.actionId || hotkeyAction(id)?.group !== group)) : prev.pinned,
    }));

  const rebind = (actionId: string, key: string) => {
    const group = hotkeyAction(actionId)?.group;
    if (group === undefined) return;
    setQuery("");
    setSelectedGroup(group);
    setNotice(null);
    pin(actionId);
    setReplacing({ actionId, key });
    startRecording(actionId);
  };

  const selectGroup = (group: HotkeyGroup) => {
    stopRecording();
    setNotice(null);
    setSelectedGroup(group);
  };

  const record = (actionId: string) => {
    setReplacing(null);
    setNotice(null);
    pin(actionId);
    if (recordingId === actionId) stopRecording();
    else startRecording(actionId);
  };

  const remove = (actionId: string, key: string) => {
    setNotice(null);
    pin(actionId);
    setHotkeys(removeKey(hotkeys, actionId, key));
  };

  const confirmReset = () => {
    setHotkeys(resetAllActions());
    setNotice(null);
    setConfirmingAll(false);
  };

  return (
    <div className="sys-stack min-w-0">
      {desktop && <HotkeyKeyboard keys={keys} recording={recordingId !== null} onRebind={rebind} />}
      <div className="hk-tools">
        <input id={searchId} type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="단축키 찾기" placeholder={desktop ? "동작이나 키로 찾기  예: 달력, Alt G" : "동작이나 키로 찾기"} className="ui-field min-w-0 flex-1 basis-48" />
        <button type="button" className="btn-ghost" disabled={changed.length === 0} onClick={() => { stopRecording(); setNotice(null); setConfirmingAll(true); }}>모두 처음 값으로</button>
      </div>
      {!searching && <Segmented label="단축키 묶음" options={GROUP_OPTIONS} value={selectedGroup} onChange={selectGroup} size="sm" variant="bare" className="hk-tabs" />}
      {groups.length === 0 && <p className="text-m text-text-2">‘{query.trim()}’에 맞는 단축키가 없습니다</p>}
      {visibleGroups.map(({ group, label, shown, hiddenKeyless, foldable }) => {
        const opened = fold.opened.has(group);
        return (
          <section key={group} aria-label={label} className="hk-group">
            <h3 className="hk-group-title">{label}</h3>
            <ul className="hk-rows">
              {shown.map((a) => {
                const rowNotice = notice?.actionId === a.id ? notice : null;
                return (
                  <HotkeyActionRow
                    key={a.id}
                    action={a}
                    keys={keys[a.id] ?? []}
                    changed={hotkeys[a.id] !== undefined}
                    recording={recordingId === a.id}
                    notice={rowNotice}
                    noticeText={rowNotice ? noticeText(rowNotice) : ""}
                    onRecord={() => record(a.id)}
                    onRemove={(key) => remove(a.id, key)}
                    onReset={() => { setNotice(null); setHotkeys(resetAction(hotkeys, a.id)); }}
                    onKeep={() => setNotice(null)}
                    onMove={() => {
                      if (rowNotice?.kind !== "taken") return;
                      pin(rowNotice.by.id);
                      setHotkeys(withoutReplaced(moveKey(hotkeys, a.id, rowNotice.key), a.id));
                      setNotice(null);
                    }}
                  />
                );
              })}
            </ul>
            {foldable && !searching && <FoldToggle open={opened} label={`키가 없는 동작 ${hiddenKeyless || keylessCount(keys, group)}개`} onClick={() => toggleFold(group)} />}
          </section>
        );
      })}
      {!searching && (
        <section aria-label="바꿀 수 없는 키" className="hk-group">
          <h3 className="hk-group-title">바꿀 수 없는 키</h3>
          <FoldToggle open={lockedOpen} label={`${LOCKED_KEY_ROWS.length}개 보기`} onClick={() => setLockedOpen(!lockedOpen)} />
          {lockedOpen && (
            <dl className="hk-locked">
              {LOCKED_KEY_ROWS.map(([keysText, what]) => (
                <div key={keysText} className="contents">
                  <dt className="flex min-w-0 flex-wrap items-center gap-1">
                    {lockedKeyPieces(keysText).map((pieces, index) => (
                      <Fragment key={index}>
                        {index > 0 && <span aria-hidden="true" className="text-text-3">·</span>}
                        <HotkeyKeyPieces pieces={pieces} />
                      </Fragment>
                    ))}
                  </dt>
                  <dd className="min-w-0 text-text-2">{what}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      )}
      {confirmingAll && (
        <ConfirmDialog title="단축키를 모두 처음 값으로 되돌릴까요?" confirmLabel="되돌리기" tone="primary" onConfirm={confirmReset} onCancel={() => setConfirmingAll(false)}>
          <p>바꾼 키 {changed.length}개가 처음 값으로 돌아갑니다.</p>
          <ul className="hk-changes">
            {changed.map(({ action, now, initial }) => (
              <li key={action.id}>
                <span>{action.name}</span>
                <span className="text-text-2">{now} → {initial}</span>
              </li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
    </div>
  );
}
