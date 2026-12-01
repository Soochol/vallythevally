import { HubFeed, browserPageLife, type WorkerLink } from "./client";
import { FeedHub } from "./hub";
import { TAB_HEARTBEAT_MS, type TabMessage, type WorkerMessage } from "./protocol";
import { browserHubDeps } from "./socket";
import { browserDeviceSigner, fetchRtTicket } from "./ticket";

function portLink(port: MessagePort): WorkerLink {
  return {
    post: (message) => port.postMessage(message),
    listen: (handler) => {
      port.onmessage = (event: MessageEvent<WorkerMessage>) => handler(event.data);
      port.start();
    },
  };
}

function sharedWorkerLink(): WorkerLink {
  const worker = new SharedWorker(new URL("./worker.ts", import.meta.url), { type: "module", name: "tikk-feed" });
  return portLink(worker.port);
}

function inPageLink(): WorkerLink {
  const hub = new FeedHub(browserHubDeps());
  setInterval(() => hub.sweep(), TAB_HEARTBEAT_MS);
  const channel = new MessageChannel();
  channel.port2.onmessage = (event: MessageEvent<TabMessage>) => hub.receive(tab, event.data);
  const tab = { post: (message: WorkerMessage) => channel.port2.postMessage(message) };
  channel.port2.start();
  return portLink(channel.port1);
}

export function startHubFeed(url: string): HubFeed {
  const signer = browserDeviceSigner();
  const link = typeof SharedWorker === "function" ? sharedWorkerLink() : inPageLink();
  return new HubFeed(link, async () => ({ url, ticket: await fetchRtTicket(signer) }), browserPageLife());
}
