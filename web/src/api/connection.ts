import type { ConnectionStatus } from "./generated/ConnectionStatus";

/** 브라우저↔서버 연결. `open`은 `hello`를 받은 뒤다. */
export type Connection = { socket: "connecting" | "closed" } | { socket: "open"; status: ConnectionStatus };
