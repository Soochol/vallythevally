import { type ChangeEvent, type DragEvent, useEffect, useRef, useState } from "react";
import { usePublicMode } from "../../api/serverMode";
import { clipSeconds } from "../../lib/sound/clip";
import { type AlertRepeat, DEFAULT_EVENT_SOUND, DEFAULT_EVENT_SOUNDS, isDefaultEventSound, mySoundChoice, SOUND_EVENTS, type SoundEvent } from "../../persist/soundPrefs";
import { formatThresholdWon } from "../../layout/windows/tradeHighlight";
import { addMySound, loadMySounds, type MySound, removeMySound, useMySoundsStore } from "../../stores/mySounds";
import { useOrderSettings, useTradeHighlight, useUiStore } from "../../stores/ui";
import { CloseIcon, PlayIcon } from "../../ui/icons";
import { SettingsGroup } from "../system-settings/SettingsGroup";
import { SettingsChoice } from "../system-settings/SettingsChoice";
import { Switch } from "../ui/Switch";
import { BrowserNoticeSwitch } from "./BrowserNoticeSwitch";
import { EventSoundRow, FILE_ERROR_TEXT } from "./EventSoundRow";
import { LevelSlider } from "./LevelSlider";
import { previewChoice, previewClip, previewEvent, stopPreview } from "./preview";
import { CHAT_SOUND_OPTIONS, EVENT_ROWS, placesUsing, secondsText, type SoundGroupId } from "./soundCatalog";
import { Wave } from "./Wave";
import "./sound-settings.css";

const FILE_TYPES = ".mp3,.wav,.m4a,.ogg,audio/*";
const MINE_BARS = 56;
const REPEAT_OPTIONS = [
  { value: "once", label: "한 번" },
  { value: "until-seen", label: "볼 때까지 3번" },
] as const satisfies readonly { readonly value: AlertRepeat; readonly label: string }[];

type FilePlace = SoundEvent | "mine";

interface Removed {
  readonly sound: MySound;
  readonly events: readonly SoundEvent[];
  readonly restore: () => Promise<void>;
}

const placeOf = (target: EventTarget | null): FilePlace => {
  const drop = (target instanceof Element ? target.closest("[data-drop]") : null)?.getAttribute("data-drop");
  return SOUND_EVENTS.find((event) => event === drop) ?? "mine";
};

export function SoundResetButton() {
  const changed = useUiStore((s) => SOUND_EVENTS.some((event) => !isDefaultEventSound(s.prefs.sounds.events[event])));
  const setSounds = useUiStore((s) => s.setSounds);
  if (!changed) return null;
  return (
    <button
      type="button"
      className="btn-ghost btn-sm"
      onClick={() => {
        stopPreview();
        setSounds((sounds) => ({ ...sounds, events: DEFAULT_EVENT_SOUNDS }));
      }}
    >
      모두 기본으로
    </button>
  );
}

export function SoundMenuContent() {
  const publicMode = usePublicMode();
  const sounds = useUiStore((s) => s.prefs.sounds);
  const setSounds = useUiStore((s) => s.setSounds);
  const orderSettings = useOrderSettings();
  const setOrderSettings = useUiStore((s) => s.setOrderSettings);
  const highlight = useTradeHighlight();
  const setTradeHighlight = useUiStore((s) => s.setTradeHighlight);
  const mine = useMySoundsStore((s) => s.sounds);
  const [openEvent, setOpenEvent] = useState<SoundEvent | null>(null);
  const [failedAt, setFailedAt] = useState<FilePlace | null>(null);
  const [dropAt, setDropAt] = useState<FilePlace | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pickingFor = useRef<FilePlace>("mine");

  useEffect(() => {
    loadMySounds().catch(() => {});
    const keepPage = (event: Event) => event.preventDefault();
    window.addEventListener("dragover", keepPage);
    window.addEventListener("drop", keepPage);
    return () => {
      window.removeEventListener("dragover", keepPage);
      window.removeEventListener("drop", keepPage);
      stopPreview();
    };
  }, []);

  const useChoice = (events: readonly SoundEvent[], choice: ReturnType<typeof mySoundChoice> | "base") =>
    setSounds((current) => ({ ...current, events: { ...current.events, ...Object.fromEntries(events.map((event) => [event, { ...current.events[event], choice }])) } }));

  const addFile = async (file: File | undefined, place: FilePlace) => {
    if (file === undefined) return;
    setFailedAt(null);
    const sound = await addMySound(file).catch(() => null);
    if (sound === null) {
      setFailedAt(place);
      return;
    }
    if (place === "mine") {
      previewClip(`my:${sound.id}`, sound.clip);
      return;
    }
    useChoice([place], mySoundChoice(sound.id));
    setOpenEvent(place);
    void previewChoice(place, mySoundChoice(sound.id));
  };
  const openPicker = (place: FilePlace) => {
    pickingFor.current = place;
    picker.current?.click();
  };
  const onPicked = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    void addFile(file, pickingFor.current);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropAt(null);
    void addFile(event.dataTransfer.files[0], placeOf(event.target));
  };
  const remove = async (sound: MySound) => {
    stopPreview();
    const events = SOUND_EVENTS.filter((event) => sounds.events[event].choice === mySoundChoice(sound.id));
    const restore = await removeMySound(sound.id);
    useChoice(events, DEFAULT_EVENT_SOUND.choice as "base");
    setRemoved({ sound, events, restore });
  };
  const undoRemove = async ({ sound, events, restore }: Removed) => {
    await restore();
    useChoice(events, mySoundChoice(sound.id));
    setRemoved(null);
  };

  const rows = (group: SoundGroupId, on: boolean) =>
    EVENT_ROWS[group].map((row) => (
      <div key={row.event} data-dropping={dropAt === row.event ? "" : undefined} className="snd-row-slot">
        <EventSoundRow
          row={row}
          mine={mine}
          open={openEvent === row.event}
          muted={!on}
          failed={failedAt === row.event}
          onToggle={() => {
            stopPreview();
            setFailedAt(null);
            setOpenEvent((current) => (current === row.event ? null : row.event));
          }}
          onPickFile={() => openPicker(row.event)}
        />
      </div>
    ));

  return (
    <div
      className="sys-groups snd-groups"
      onDragOver={(event) => {
        event.preventDefault();
        setDropAt(placeOf(event.target));
      }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(null); }}
      onDrop={onDrop}
    >
      <input ref={picker} type="file" hidden accept={FILE_TYPES} aria-label="소리 파일" onChange={onPicked} />
      <SettingsGroup title="전체 크기">
        <LevelSlider label="전체 소리 크기" value={sounds.master} max={100} step={1} onChange={(master) => setSounds((current) => ({ ...current, master }))} onSettled={() => previewEvent("filled")} />
      </SettingsGroup>
      <SettingsGroup title="주문 소리" meta={<><small>접수되고 체결될 때</small><Switch size="sm" className="snd-switch" ariaLabel="주문 소리" checked={orderSettings.sound} onChange={(sound) => setOrderSettings({ ...orderSettings, sound })} /></>}>
        {rows("order", orderSettings.sound)}
      </SettingsGroup>
      <SettingsGroup
        title="큰 체결 소리"
        meta={<><small>{highlight.enabled ? `${formatThresholdWon(highlight.thresholdWon)} 원 이상 체결마다` : "큰 체결 강조를 켜야 납니다"}</small><Switch size="sm" className="snd-switch" ariaLabel="큰 체결 소리" disabled={!highlight.enabled} checked={highlight.sound} onChange={(sound) => setTradeHighlight({ ...highlight, sound })} /></>}
      >
        {rows("big-trade", highlight.enabled && highlight.sound)}
      </SettingsGroup>
      <SettingsGroup title="가격 알림 소리" meta={<><small>정한 가격에 닿을 때</small><Switch size="sm" className="snd-switch" ariaLabel="가격 알림 소리" checked={sounds.priceAlert} onChange={(priceAlert) => setSounds((current) => ({ ...current, priceAlert }))} /></>}>
        {rows("alert", sounds.priceAlert)}
        <div className="snd-repeat">
          <span>반복</span>
          <SettingsChoice label="가격 알림 반복" options={REPEAT_OPTIONS} value={sounds.alertRepeat} onChange={(alertRepeat) => setSounds((current) => ({ ...current, alertRepeat }))} />
        </div>
        <div className="snd-repeat">
          <BrowserNoticeSwitch />
        </div>
      </SettingsGroup>
      {publicMode && (
        <SettingsGroup title="채팅 소리" meta={<small>@로 나를 부르거나 새 채팅이 올 때</small>}>
          {rows("chat", sounds.chat !== "off")}
          <div className="snd-repeat">
            <span>소리 낼 때</span>
            <SettingsChoice label="채팅 소리 낼 때" options={CHAT_SOUND_OPTIONS} value={sounds.chat} onChange={(chat) => setSounds((current) => ({ ...current, chat }))} />
          </div>
        </SettingsGroup>
      )}
      <SettingsGroup title="내 소리" meta={<small>이 기기에만 저장</small>}>
        {mine.map((sound) => {
          const places = placesUsing(mySoundChoice(sound.id), sounds);
          const key = `my:${sound.id}`;
          return (
            <div key={sound.id} className="snd-row-line snd-mine">
              <button type="button" className="snd-play" aria-label={`${sound.name} 미리듣기`} onClick={() => previewClip(key, sound.clip)}><PlayIcon size={12} /></button>
              <span className="snd-row-name" title={sound.name}>{sound.name}</span>
              <Wave clip={sound.clip} waveKey={key} bars={MINE_BARS} />
              <span className="snd-mine-use">{places.length === 0 ? secondsText(clipSeconds(sound.clip)) : places.length === 1 ? places[0] : `${places[0]} 외 ${places.length - 1}곳`}</span>
              <button type="button" className="icon-btn" aria-label={`${sound.name} 지우기`} onClick={() => void remove(sound)}><CloseIcon size={12} /></button>
            </div>
          );
        })}
        {removed !== null && <div className="snd-removed"><span>{removed.sound.name} 지움</span><button type="button" className="btn-ghost btn-sm" onClick={() => void undoRemove(removed)}>되돌리기</button></div>}
        {failedAt === "mine" && <p role="alert" className="snd-error">{FILE_ERROR_TEXT}</p>}
        <button type="button" className="snd-dropzone" data-dropping={dropAt === "mine" ? "" : undefined} onClick={() => openPicker("mine")}>파일을 끌어다 놓거나 눌러서 넣기</button>
      </SettingsGroup>
    </div>
  );
}
