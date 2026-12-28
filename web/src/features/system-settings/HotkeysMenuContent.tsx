import { Fragment, useEffect, useId, useState } from "react";
import { type HotkeyGroup, hotkeyAction, HOTKEY_GROUP_LABEL } from "../../lib/hotkeys";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useActionKeys } from "../../stores/ui";
import { ChevronIcon } from "../../ui/icons";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Segmented } from "../ui/Segmented";
import { HotkeyActionRow } from "./HotkeyActionRow";
import { HotkeyKeyboard } from "./HotkeyKeyboard";
import { HotkeyKeyPieces } from "./HotkeyKeyPieces";
import { hotkeyNoticeText, useHotkeyEditor } from "./useHotkeyEditor";
import { SettingsGroup } from "./SettingsGroup";
import { changedActions, groupViews, LOCKED_KEY_ROWS, lockedKeyPieces } from "./hotkeysView";
import "./hotkeys-tab.css";

const GROUP_OPTIONS = (Object.keys(HOTKEY_GROUP_LABEL) as HotkeyGroup[]).map((value) => ({ value, label: HOTKEY_GROUP_LABEL[value] }));

function FoldToggle({ open, label, onClick }: { open: boolean; label: string; onClick(): void }) {
  return (
    <button type="button" className="hk-more" aria-expanded={open} onClick={onClick}>
      <span className={open ? "rotate-180" : undefined}><ChevronIcon size={14} /></span>
      {open ? "접기" : label}
    </button>
  );
}

export function HotkeysMenuContent() {
  const editor = useHotkeyEditor();
  const { hotkeys, recordingId, notice, replacing } = editor;
  const keys = useActionKeys();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [query, setQuery] = useState("");
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [lockedOpen, setLockedOpen] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState<HotkeyGroup>(GROUP_OPTIONS[0]!.value);
  const searchId = useId();
  const groups = groupViews(keys, query);
  const changed = changedActions(hotkeys, keys);
  const searching = query.trim() !== "";
  const visibleGroups = searching ? groups : groups.filter(({ group }) => group === selectedGroup);

  useEffect(() => {
    if (replacing === null || recordingId !== replacing.actionId) return;
    document.querySelector(`[data-action="${CSS.escape(replacing.actionId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [replacing, recordingId]);

  const rebind = (actionId: string, key: string) => {
    const group = hotkeyAction(actionId)?.group;
    if (group === undefined) return;
    setQuery("");
    setSelectedGroup(group);
    editor.replace(actionId, key);
  };

  const selectGroup = (group: HotkeyGroup) => {
    editor.quit();
    setSelectedGroup(group);
  };

  const confirmReset = () => {
    editor.resetAll();
    setConfirmingAll(false);
  };

  return (
    <div className="sys-stack min-w-0">
      {desktop && <HotkeyKeyboard keys={keys} recording={recordingId !== null} onRebind={rebind} />}
      <div className="hk-tools">
        <input id={searchId} type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="단축키 찾기" placeholder={desktop ? "동작이나 키로 찾기  예: 달력, Alt G" : "동작이나 키로 찾기"} className="ui-field min-w-0 flex-1 basis-48" />
        <button type="button" className="btn-ghost" disabled={changed.length === 0} onClick={() => { editor.quit(); setConfirmingAll(true); }}>모두 처음 값으로</button>
      </div>
      {!searching && <Segmented label="단축키 묶음" options={GROUP_OPTIONS} value={selectedGroup} onChange={selectGroup} size="sm" variant="bare" className="hk-tabs" />}
      {groups.length === 0 && <p className="text-m text-text-2">‘{query.trim()}’에 맞는 단축키가 없습니다</p>}
      {visibleGroups.map(({ group, label, shown }) => (
        <section key={group} aria-label={label}>
          <SettingsGroup title={label}>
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
                    noticeText={rowNotice ? hotkeyNoticeText(rowNotice) : ""}
                    onRecord={() => editor.record(a.id)}
                    onRemove={(key) => editor.remove(a.id, key)}
                    onReset={() => editor.reset(a.id)}
                    onKeep={editor.clearNotice}
                    onMove={editor.takeOver}
                  />
                );
              })}
            </ul>
          </SettingsGroup>
        </section>
      ))}
      {!searching && (
        <section aria-label="바꿀 수 없는 키">
          <SettingsGroup title="바꿀 수 없는 키">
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
          </SettingsGroup>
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
