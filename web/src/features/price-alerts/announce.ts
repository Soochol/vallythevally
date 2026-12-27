import { useEffect } from "react";
import { SOUND_EVENTS } from "../../persist/soundPrefs";
import { type AlertKind, silenceAlerts } from "../../stores/alertSound";
import { unseenAlertTitle } from "../../stores/alertTitle";
import { isAlertEvent, preloadChosenClips } from "../../stores/soundClips";
import { useUiStore } from "../../stores/ui";
import { pushRinging, type Ringing } from "./ringing";

const ALERT_EVENTS = SOUND_EVENTS.filter(isAlertEvent);

export const tabHidden = (): boolean => document.visibilityState === "hidden";

export function useAlertClips(): void {
  const sounds = useUiStore((s) => s.prefs.sounds);
  useEffect(() => preloadChosenClips(sounds, ALERT_EVENTS), [sounds]);
}

const unseenTitles = new Map<AlertKind, string>();

function forgetTitle(kind: AlertKind): void {
  const own = unseenTitles.get(kind);
  unseenTitles.delete(kind);
  if (own === unseenAlertTitle.get()) unseenAlertTitle.set([...unseenTitles.values()].at(-1) ?? null);
}

export function watchUnseenTitle(kind: AlertKind): () => void {
  const onVisible = () => {
    if (tabHidden()) return;
    unseenTitles.clear();
    unseenAlertTitle.set(null);
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    forgetTitle(kind);
    silenceAlerts(kind);
  };
}

interface Announcement {
  readonly ringings: readonly Ringing[];
  readonly sound: (() => void) | null;
  readonly title: string;
  readonly notice: () => void;
}

export function announce({ ringings, sound, title, notice }: Announcement): void {
  pushRinging(...ringings);
  sound?.();
  if (!tabHidden()) return;
  unseenTitles.set(ringings[0]!.kind, title);
  unseenAlertTitle.set(title);
  notice();
}
