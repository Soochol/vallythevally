import { sendNoContent } from "../api/http";
import { CLEAR_KEYS_UNCONNECTED_REASON, type ClearKeysResult, installedDirectControls } from "../feed/direct/controls";
import { ACCOUNT_PATH, LOGOUT_PATH } from "./session";
import { markSignedOut } from "./signedOut";

export interface LogoutOptions {
  readonly clearDeviceKeys?: boolean;
  readonly clearKeys?: () => Promise<ClearKeysResult>;
}

export async function logoutPublic(options: LogoutOptions = {}): Promise<void> {
  if (options.clearDeviceKeys === true) {
    const result = options.clearKeys
      ? await options.clearKeys()
      : await (installedDirectControls()?.clearKeys() ?? Promise.resolve<ClearKeysResult>({ ok: false, reason: CLEAR_KEYS_UNCONNECTED_REASON }));
    if (!result.ok) throw new Error(result.reason);
  }
  await sendNoContent("POST", LOGOUT_PATH, "{}");
  markSignedOut();
}

export async function deletePublicAccount(): Promise<void> {
  await sendNoContent("DELETE", ACCOUNT_PATH, "{}");
  markSignedOut();
}
