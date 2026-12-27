import { useEffect } from "react";
import { SOUND_EVENTS } from "../../persist/soundPrefs";
import { silenceAlerts } from "../../stores/alertSound";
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

export function watchUnseenTitle(): () => void {
  const onVisible = () => {
    if (!tabHidden()) unseenAlertTitle.set(null);
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    unseenAlertTitle.set(null);
    silenceAlerts();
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
  unseenAlertTitle.set(title);
  notice();
}
