import { VOICE_GROUPS, VOICE_IDS, type VoiceId } from "../../lib/sound/voiceIds";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { hasKoreanVoice, subscribeVoices } from "../../lib/sound/speech";
import { BIG_TRADE_CLIP_SEC, MAX_CLIP_SEC } from "../../lib/sound/clip";
import { canSpeak, EVENT_VOLUME_STEP, isBigTradeEvent, MAX_EVENT_VOLUME, mySoundChoice, mySoundIdOf, SPEECH_RATES, type SoundChoice } from "../../persist/soundPrefs";
import type { MySound } from "../../stores/mySounds";
import { isAlertEvent } from "../../stores/soundClips";
import { useUiStore } from "../../stores/ui";
import { ChevronIcon, PlayIcon } from "../../ui/icons";
import { SettingsChoice } from "../system-settings/SettingsChoice";
import { CutEditor } from "./CutEditor";
import { LevelSlider } from "./LevelSlider";
import { previewChoice, previewEvent, sampleSentence, stopPreview } from "./preview";
import { choiceName, type EventRow, SPEECH_RATE_OPTIONS, VOICE_NAME } from "./soundCatalog";
import { EventWave } from "./Wave";

const ROW_BARS = 56;
const TILE_BARS = 24;
const TOUR_GAP_MS = 260;
const TOUR_MAX_MS = 1_500;
const NO_VOICES = () => false;

interface Props {
  readonly row: EventRow;
  readonly mine: readonly MySound[];
  readonly open: boolean;
  readonly muted: boolean;
  readonly failed: boolean;
  readonly onToggle: () => void;
  readonly onPickFile: () => void;
}

export const FILE_ERROR_TEXT = "소리로 읽지 못한 파일입니다. mp3, wav, m4a, ogg 파일을 넣어 주세요.";

function useVoiceTour(row: EventRow) {
  const [touring, setTouring] = useState<VoiceId | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stop = () => {
    clearTimeout(timer.current);
    setTouring(null);
  };
  const step = async (index: number) => {
    const voice = VOICE_IDS[index];
    if (voice === undefined) return stop();
    setTouring(voice);
    const started = await previewChoice(row.event, voice);
    const longest = isBigTradeEvent(row.event) ? BIG_TRADE_CLIP_SEC : MAX_CLIP_SEC;
    timer.current = setTimeout(() => void step(index + 1), Math.min(TOUR_MAX_MS, Math.min(started, longest) * 1_000 + TOUR_GAP_MS));
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return { touring, stop, toggle: () => {
    if (touring === null) void step(0);
    else {
      stop();
      stopPreview();
    }
  } };
}

export function EventSoundRow({ row, mine, open, muted, failed, onToggle, onPickFile }: Props) {
  const { event, label, tone } = row;
  const sounds = useUiStore((s) => s.prefs.sounds);
  const setSounds = useUiStore((s) => s.setSounds);
  const { choice, volume } = sounds.events[event];
  const speaking = choice === "speech";
  const missing = mySoundIdOf(choice) !== null && !mine.some((sound) => mySoundChoice(sound.id) === choice);
  const setEvent = (change: Partial<{ choice: SoundChoice; volume: number }>) =>
    setSounds((current) => ({ ...current, events: { ...current.events, [event]: { ...current.events[event], ...change } } }));
  return (
    <div className="snd-row" data-testid={`sound-row-${event}`} data-open={open ? "" : undefined} data-drop={event} data-muted={muted ? "" : undefined}>
      <div className="snd-row-line">
        <button type="button" className="snd-play" aria-label={`${row.placeName} 미리듣기`} onClick={() => previewEvent(event)}><PlayIcon size={12} /></button>
        <span className="snd-row-name">{label}</span>
        <button type="button" className="snd-row-wave" tabIndex={-1} aria-hidden="true" onClick={() => previewEvent(event)}>
          {speaking ? <span className="snd-sentence">{sampleSentence(event)}</span> : <EventWave event={event} choice={missing ? "base" : choice} bars={ROW_BARS} tone={tone} />}
        </button>
        <button type="button" className="snd-pick" data-base={choice === "base" ? "" : undefined} aria-expanded={open} aria-label={`${row.placeName} 소리 바꾸기`} onClick={onToggle}>
          <span>{choiceName(event, sounds, mine)}</span>
          {volume !== 100 && <small className="num">{volume}%</small>}
          <ChevronIcon />
        </button>
      </div>
      {open && <OpenedRow row={row} mine={mine} choice={choice} volume={volume} setEvent={setEvent} onPickFile={onPickFile} />}
      {failed && <p role="alert" className="snd-error">{FILE_ERROR_TEXT}</p>}
    </div>
  );
}

interface OpenedProps {
  readonly row: EventRow;
  readonly mine: readonly MySound[];
  readonly choice: SoundChoice;
  readonly volume: number;
  readonly setEvent: (change: Partial<{ choice: SoundChoice; volume: number }>) => void;
  readonly onPickFile: () => void;
}

function OpenedRow({ row, mine, choice, volume, setEvent, onPickFile }: OpenedProps) {
  const { event, tone } = row;
  const speechRate = useUiStore((s) => s.prefs.sounds.speechRate);
  const setSounds = useUiStore((s) => s.setSounds);
  const voiceReady = useSyncExternalStore(subscribeVoices, hasKoreanVoice, NO_VOICES);
  const tour = useVoiceTour(row);
  const chosenMine = mine.find((sound) => mySoundChoice(sound.id) === choice);
  const pick = (next: SoundChoice) => {
    tour.stop();
    setEvent({ choice: next });
    previewEvent(event);
  };
  const tile = (value: SoundChoice, name: string, body: ReactNode, disabled = false) => (
    <button key={value} type="button" className="snd-tile" aria-pressed={choice === value} data-touring={tour.touring === value ? "" : undefined} disabled={disabled} onClick={() => pick(value)}>
      <span className="snd-tile-name">{name}</span>
      {body}
    </button>
  );
  const soundTile = (value: SoundChoice, name: string) => tile(value, name, <EventWave event={event} choice={value} bars={TILE_BARS} tone={tone} />);
  return (
    <div className="snd-open">
      <div className="snd-open-line">
        <span>크기</span>
        <LevelSlider label={`${row.placeName} 소리 크기`} value={volume} max={MAX_EVENT_VOLUME} step={EVENT_VOLUME_STEP} unit="%" onChange={(next) => setEvent({ volume: next })} onSettled={() => previewEvent(event)} />
        <button type="button" className="btn-ghost btn-sm" onClick={tour.toggle}>{tour.touring === null ? `${VOICE_IDS.length}가지 이어 듣기` : "멈추기"}</button>
      </div>
      {choice === "speech" && (
        <div className="snd-open-line">
          <span>빠르기</span>
          <SettingsChoice
            label="말 빠르기"
            options={SPEECH_RATE_OPTIONS}
            value={`${speechRate}`}
            onChange={(value) => {
              setSounds((current) => ({ ...current, speechRate: SPEECH_RATES.find((rate) => `${rate}` === value) ?? current.speechRate }));
              previewEvent(event);
            }}
          />
        </div>
      )}
      <div className="snd-library" role="group" aria-label={`${row.placeName} 소리 고르기`}>
        <span />
        {soundTile("base", isAlertEvent(event) ? `기본 (${VOICE_NAME.glass})` : "기본")}
        {canSpeak(event) && tile("speech", "말", <span className="snd-tile-note">{voiceReady ? "종목명까지" : "음성 없음"}</span>, !voiceReady)}
        {mine.map((sound) => soundTile(mySoundChoice(sound.id), sound.name))}
        <button type="button" className="snd-tile snd-tile-add" onClick={onPickFile}>파일 넣기</button>
        {VOICE_GROUPS.map((group) => (
          <div key={group.label} className="snd-library-group">
            <span>{group.label}</span>
            {group.voices.map((voice) => soundTile(voice, VOICE_NAME[voice]))}
          </div>
        ))}
      </div>
      {chosenMine !== undefined && <CutEditor sound={chosenMine} bigTrade={isBigTradeEvent(event)} onCut={() => previewEvent(event)} />}
    </div>
  );
}
