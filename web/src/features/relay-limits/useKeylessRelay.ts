import { readFeedHubUrl } from "../../feed/config";
import { usePublicMode } from "../../api/serverMode";
import { useDirectUsable } from "../../stores/keyPresence";

let hubEnabled: boolean | undefined;

const relayHubEnabled = (): boolean => (hubEnabled ??= readFeedHubUrl() !== null);

export function useKeylessRelay(): boolean {
  const publicMode = usePublicMode();
  const direct = useDirectUsable();
  return publicMode && !direct && relayHubEnabled();
}
