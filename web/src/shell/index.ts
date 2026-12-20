import type { AccountProvider } from "../api/accountTypes";
import { BROKER_PROFILE } from "../api/generated/brokerProfiles";
import type { Broker } from "../api/generated/contract/Broker";

export type ShellCommand = "begin_login" | "shell_info";

export type ShellInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

export interface ShellInfo {
  readonly version: string;
  readonly kisBridgePort: number;
  readonly kisBridgeTicket: string;
  readonly tossBridgePort?: number;
  readonly tossBridgeTicket?: string;
}

export interface ShellHost {
  readonly __TAURI_INTERNALS__?: unknown;
  readonly __TAURI__?: unknown;
}

const APP_VAULT_PREFIX = "/app/";
const BRIDGE_TICKET = /^[A-Za-z0-9._-]{1,256}$/;
const hostsWithoutBridge = new WeakSet<ShellHost>();
const hostsWithoutTossBridge = new WeakSet<ShellHost>();

declare global {
  interface Window {
    readonly __TAURI_INTERNALS__?: unknown;
    readonly __TAURI__?: unknown;
  }
}

const defaultHost = (): ShellHost | null => (typeof window === "undefined" ? null : window);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asInvoke(value: unknown, owner: object): ShellInvoke | null {
  if (typeof value !== "function") return null;
  return (command, args) => Promise.resolve(value.call(owner, command, args));
}

export function isDesktopApp(host: ShellHost | null = defaultHost()): boolean {
  if (host === null) return false;
  return isRecord(host.__TAURI_INTERNALS__);
}

export function readShellInvoke(host: ShellHost | null = defaultHost()): ShellInvoke | null {
  if (host === null) return null;
  const internals = host.__TAURI_INTERNALS__;
  if (isRecord(internals)) {
    const bound = asInvoke(internals.invoke, internals);
    if (bound !== null) return bound;
  }
  const tauri = host.__TAURI__;
  if (isRecord(tauri) && isRecord(tauri.core)) {
    return asInvoke(tauri.core.invoke, tauri.core);
  }
  return null;
}

function toShellError(reason: unknown, fallback: string): Error {
  if (reason instanceof Error) return reason.message.trim() === "" ? new Error(fallback) : reason;
  if (typeof reason === "string" && reason.trim() !== "") return new Error(reason.trim());
  return new Error(fallback);
}

export async function invokeShellCommand(
  command: ShellCommand,
  args?: Record<string, unknown>,
  host: ShellHost | null = defaultHost(),
  fallback = "데스크톱 앱 요청을 처리하지 못했습니다",
): Promise<unknown> {
  const invoke = readShellInvoke(host);
  if (invoke === null) throw new Error("데스크톱 앱 연결을 사용할 수 없습니다");
  try {
    return await invoke(command, args);
  } catch (error) {
    throw toShellError(error, fallback);
  }
}

export async function beginDesktopLogin(
  provider: AccountProvider,
  host: ShellHost | null = defaultHost(),
): Promise<void> {
  await invokeShellCommand("begin_login", { provider }, host, "로그인을 시작하지 못했습니다");
}

export function parseShellInfo(value: unknown): ShellInfo | null {
  if (!isRecord(value)) return null;
  const version = typeof value.version === "string" ? value.version.trim() : "";
  const port = value.kisBridgePort;
  const ticket = typeof value.kisBridgeTicket === "string" ? value.kisBridgeTicket.trim() : "";
  if (version === "" || typeof port !== "number" || !Number.isSafeInteger(port) || port < 1 || port > 65535 || !BRIDGE_TICKET.test(ticket)) {
    return null;
  }
  const rawTossPort = value.tossBridgePort;
  const rawTossTicket = typeof value.tossBridgeTicket === "string" ? value.tossBridgeTicket.trim() : "";
  const validToss =
    typeof rawTossPort === "number" &&
    Number.isSafeInteger(rawTossPort) &&
    rawTossPort >= 1 &&
    rawTossPort <= 65535 &&
    BRIDGE_TICKET.test(rawTossTicket);
  return validToss
    ? { version, kisBridgePort: port, kisBridgeTicket: ticket, tossBridgePort: rawTossPort, tossBridgeTicket: rawTossTicket }
    : { version, kisBridgePort: port, kisBridgeTicket: ticket };
}

export async function readShellInfo(host: ShellHost | null = defaultHost()): Promise<ShellInfo | null> {
  if (!isDesktopApp(host) || host === null) return null;
  try {
    const parsed = parseShellInfo(await invokeShellCommand("shell_info", undefined, host));
    if (parsed === null) {
      hostsWithoutBridge.add(host);
      hostsWithoutTossBridge.add(host);
    } else {
      hostsWithoutBridge.delete(host);
      if (parsed.tossBridgePort !== undefined && parsed.tossBridgeTicket !== undefined) {
        hostsWithoutTossBridge.delete(host);
      } else {
        hostsWithoutTossBridge.add(host);
      }
    }
    return parsed;
  } catch {
    hostsWithoutBridge.add(host);
    hostsWithoutTossBridge.add(host);
    return null;
  }
}

export function resolveVaultUrl(rawUrl: string, host: ShellHost | null = defaultHost(), directEnabled: boolean): string {
  if (!isDesktopApp(host) || !directEnabled) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname.startsWith(APP_VAULT_PREFIX)) return parsed.toString();
    parsed.pathname = `/app${parsed.pathname.startsWith("/") ? parsed.pathname : `/${parsed.pathname}`}`;
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function isBrokerAppOnlyHere(broker: Broker, host: ShellHost | null = defaultHost()): boolean {
  const placement = BROKER_PROFILE[broker].placement;
  const hasHostBridge =
    host !== null &&
    !hostsWithoutBridge.has(host) &&
    (broker !== "toss" || !hostsWithoutTossBridge.has(host));
  const appAvailable = isDesktopApp(host) && hasHostBridge;
  return (appAvailable ? placement.app : placement.web) === "app_only";
}

export function isBrokerDirectHere(broker: Broker, host: ShellHost | null = defaultHost()): boolean {
  return !isBrokerAppOnlyHere(broker, host);
}
