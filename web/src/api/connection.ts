import type { ConnectionStatus } from "./generated/ConnectionStatus";

export type Connection = { socket: "connecting" | "closed" } | { socket: "open"; status: ConnectionStatus };
