import type { PresenceKey } from "../../stores/keyPresence";
import { KEY_STATE_TEXT } from "./copy";

export type DirectKeyState = keyof typeof KEY_STATE_TEXT;

export function stateOfKey(key: PresenceKey): DirectKeyState {
  if (key.disabled) return "off";
  if (key.owner === "elsewhere" || key.owner === "taken_over") return "elsewhere";
  if (key.view?.type === "blocked" && key.view.reason === "in_use_elsewhere") return "elsewhere";
  if (key.view?.type === "blocked") return "reconnect";
  if (key.owner === "owned" && key.view?.type === "ready") return "active";
  return "issuing";
}

export const countsAsSeatKey = (key: PresenceKey): boolean => key.owner === "owned" && !key.disabled;
