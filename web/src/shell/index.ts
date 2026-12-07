import type { AccountProvider } from "../api/generated/AccountProvider";
import type { AppLoginHandoff } from "../public-mode/session";

export type ShellCommand = "begin_login" | "shell_info";

export type ShellInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

export interface ShellHost {
  readonly __TAURI_INTERNALS__?: unknown;
  readonly __TAURI__?: unknown;
}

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

export function parseAppLoginHandoff(value: unknown): AppLoginHandoff | null {
  if (!isRecord(value)) return null;
  const code = typeof value.code === "string" ? value.code.trim() : "";
  const verifier = typeof value.verifier === "string" ? value.verifier.trim() : "";
  if (code === "" || verifier === "") return null;
  return { code, verifier };
}

export async function beginDesktopLogin(
  provider: AccountProvider,
  host: ShellHost | null = defaultHost(),
): Promise<AppLoginHandoff | null> {
  const result = await invokeShellCommand("begin_login", { provider }, host, "로그인을 시작하지 못했습니다");
  return parseAppLoginHandoff(result);
}
