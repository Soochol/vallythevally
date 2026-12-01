import { GatewayHub, type GatewayTabPort } from "./hub";
import { TAB_HEARTBEAT_MS, type GatewayTabMessage } from "./protocol";
import { browserGatewayDeps } from "./socket";

const hub = new GatewayHub(browserGatewayDeps());
setInterval(() => hub.sweep(), TAB_HEARTBEAT_MS);

const scope = globalThis as unknown as { onconnect: ((event: MessageEvent) => void) | null };
scope.onconnect = (event) => {
  const port = event.ports[0];
  if (!port) return;
  const tab: GatewayTabPort = { post: (message) => port.postMessage(message) };
  port.onmessage = (message: MessageEvent<GatewayTabMessage>) => hub.receive(tab, message.data);
  port.start();
};
