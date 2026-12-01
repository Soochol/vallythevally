import type { GatewayHubDeps, GatewaySocketEvents } from "./hub";

export function browserGatewayDeps(): GatewayHubDeps {
  return {
    connect: (url: string, on: GatewaySocketEvents) => {
      const ws = new WebSocket(url);
      ws.onmessage = (event) => {
        if (typeof event.data === "string") on.text(event.data);
      };
      ws.onclose = (event) => on.close(event.code);
      return { send: (text) => ws.send(text), close: () => ws.close() };
    },
    now: () => Date.now(),
    later: (run, ms) => {
      const handle = setTimeout(run, ms);
      return () => clearTimeout(handle);
    },
  };
}
