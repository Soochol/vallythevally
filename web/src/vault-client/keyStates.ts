import type { PresenceKey } from "../stores/keyPresence";
import { KEY_STATE_TEXT } from "./directFeedCopy";

export type DirectKeyState = keyof typeof KEY_STATE_TEXT;

export type KeyCondition = "off" | "elsewhere" | "ip_blocked" | "rejected" | "lost" | "active" | "issuing";

export function conditionOfKey(key: PresenceKey): KeyCondition {
  if (key.disabled) return "off";
  if (key.owner === "elsewhere" || key.owner === "taken_over") return "elsewhere";
  if (key.view?.type === "blocked") {
    switch (key.view.reason) {
      case "in_use_elsewhere":
        return "elsewhere";
      case "ip_blocked":
        return "ip_blocked";
      case "token_rejected":
        return "rejected";
      case "token_lost":
        return "lost";
    }
  }
  return key.owner === "owned" && key.view?.type === "ready" ? "active" : "issuing";
}

const STATE_OF_CONDITION: Readonly<Record<KeyCondition, DirectKeyState>> = {
  off: "off",
  elsewhere: "elsewhere",
  ip_blocked: "reconnect",
  rejected: "reconnect",
  lost: "reconnect",
  active: "active",
  issuing: "issuing",
};

export const stateOfKey = (key: PresenceKey): DirectKeyState => STATE_OF_CONDITION[conditionOfKey(key)];
