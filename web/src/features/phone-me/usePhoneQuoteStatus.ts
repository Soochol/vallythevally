import { usePublicMode } from "../../api/serverMode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { usePublicQuoteLink } from "../account-menu/publicQuoteLink";
import { formatPhoneQuoteStatus, type PhoneQuoteStatus } from "./meModel";

export function usePhoneQuoteStatus(): PhoneQuoteStatus {
  const publicMode = usePublicMode();
  const connection = useRealtimeStore((s) => s.connection);
  const link = useKiwoomLinkStore((s) => s.status);
  const publicLink = usePublicQuoteLink();
  return formatPhoneQuoteStatus({ connection, link, publicLink, publicMode });
}
