import { ensureAccountRead } from "../session/accountFetch";
import { useAccountStore } from "../stores/account";
import type { WorkerLink } from "./client";
import type { TabMessage, WorkerMessage } from "./protocol";

export interface AccountLinkDeps {
  readAccount(): Promise<void>;
  workerName(): string | null;
  open(workerName: string): WorkerLink;
}

export function accountWorkerName(): string | null {
  const { status, screenAccount } = useAccountStore.getState();
  if (screenAccount !== null) return `tikk-feed-${screenAccount}`;
  return status === null || status.state === "signed_out" ? null : "tikk-feed";
}

export const browserAccountLinkDeps = (open: AccountLinkDeps["open"]): AccountLinkDeps => ({ readAccount: ensureAccountRead, workerName: accountWorkerName, open });

export function accountLink(deps: AccountLinkDeps): WorkerLink {
  let opened: WorkerLink | null = null;
  let opening = false;
  let latestState: Extract<TabMessage, { type: "state" }> | null = null;
  let handler: (message: WorkerMessage) => void = () => {};

  const open = async () => {
    if (opening) return;
    opening = true;
    try {
      await deps.readAccount().catch((error: unknown) => console.warn("실시간을 연결할 계정을 읽지 못했습니다", error));
      if (latestState === null) return;
      const name = deps.workerName();
      if (name === null) {
        handler({ type: "socket", state: "lost" });
        return;
      }
      opened = deps.open(name);
      opened.listen((message) => handler(message));
      opened.post(latestState);
    } finally {
      opening = false;
    }
  };

  return {
    post: (message) => {
      if (opened !== null) {
        opened.post(message);
        return;
      }
      latestState = message.type === "state" && message.wants.length > 0 ? message : null;
      if (latestState !== null) void open();
    },
    listen: (next) => {
      handler = next;
    },
  };
}
