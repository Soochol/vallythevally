import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { EtfDesktop } from "./desktop/EtfDesktop";
import { PhoneEtfPage } from "./PhoneEtfPage";

export function EtfPage() {
  return useMediaQuery(DESKTOP_QUERY) ? <EtfDesktop /> : <PhoneEtfPage />;
}
