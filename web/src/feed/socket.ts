import type { HubDeps, HubSocketEvents } from "./hub";

export function browserHubDeps(): HubDeps {
  return {
    connect: (url: string, on: HubSocketEvents) => {
      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      ws.onopen = () => on.open();
      ws.onmessage = (event) => {
        if (typeof event.data === "string") on.text(event.data);
        else if (event.data instanceof ArrayBuffer) on.binary(event.data);
      };
      ws.onclose = (event) => on.close(event.code, event.reason);
      return { send: (text) => ws.send(text), close: () => ws.close() };
    },
    now: () => Date.now(),
    random: () => Math.random(),
    later: (run, ms) => {
      const handle = setTimeout(run, ms);
      return () => clearTimeout(handle);
    },
  };
}
