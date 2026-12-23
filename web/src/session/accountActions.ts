import { sendNoContent } from "../api/http";
import { CLEAR_KEYS_UNCONNECTED_REASON, installedDirectControls } from "../feed/direct/controls";
import { ACCOUNT_PATH, LOGOUT_OTHERS_PATH, LOGOUT_PATH } from "./session";
import { markSignedOut } from "./signedOut";

export interface LogoutOptions {
  readonly clearDeviceKeys?: boolean;
}

export async function logoutPublic(options: LogoutOptions = {}): Promise<void> {
  if (options.clearDeviceKeys === true) {
    const controls = installedDirectControls();
    if (controls === null) throw new Error(CLEAR_KEYS_UNCONNECTED_REASON);
    await controls.clearKeys();
  }
  await sendNoContent("POST", LOGOUT_PATH, "{}");
  markSignedOut();
}

export const logoutOtherDevices = (): Promise<void> => sendNoContent("POST", LOGOUT_OTHERS_PATH, "{}");

export async function deletePublicAccount(): Promise<void> {
  await sendNoContent("DELETE", ACCOUNT_PATH, "{}");
  markSignedOut();
}
