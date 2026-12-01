import { FeedHub, type TabPort } from "./hub";
import { TAB_HEARTBEAT_MS, type TabMessage } from "./protocol";
import { browserHubDeps } from "./socket";

const hub = new FeedHub(browserHubDeps());
setInterval(() => hub.sweep(), TAB_HEARTBEAT_MS);

const scope = globalThis as unknown as { onconnect: ((event: MessageEvent) => void) | null };
scope.onconnect = (event) => {
  const port = event.ports[0];
  if (!port) return;
  const tab: TabPort = { post: (message) => port.postMessage(message) };
  port.onmessage = (message: MessageEvent<TabMessage>) => hub.receive(tab, message.data);
  port.start();
};
