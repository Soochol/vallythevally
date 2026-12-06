import { marketSession } from "../../lib/marketSession";
import { useServerTime } from "../status/useServerTime";
import { RELAY_DOWN_TEXT, RELAY_OFF_HOURS_TEXT } from "./copy";

export function useRelayDownText(): string {
  const now = useServerTime("minute");
  return marketSession(now) === "closed" ? RELAY_OFF_HOURS_TEXT : RELAY_DOWN_TEXT;
}
