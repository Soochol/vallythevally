import type { EngineAppCommand } from "../../vault/protocol";
import { FAILURE_TEXT } from "../../vault-client/failures";
import type { EngineReply, EngineSink } from "../enginePort";
import type { KeyOwnerCoordinator } from "./keyOwner";

export const PUBLIC_IP_WAIT_MS = 15_000;
export const CLEAR_KEYS_WAIT_MS = 10_000;

export const CLEAR_KEYS_UNCONNECTED_REASON = "금고에 연결되지 않아 이 기기의 키를 지우지 못했습니다.";
const CLEAR_KEYS_TIMEOUT_REASON = "금고 응답이 없어 이 기기의 키를 지우지 못했습니다.";
const CLEAR_KEYS_NOT_SIGNED_IN_REASON = "로그인 상태를 확인하지 못해 이 기기의 키를 지우지 못했습니다.";
const CLEAR_KEYS_ACCOUNT_MISMATCH_REASON = "로그인한 계정과 달라 이 기기의 키를 지우지 못했습니다.";
const CLEAR_KEYS_STORAGE_FAILED_REASON = "브라우저 금고에서 키를 지우지 못했습니다.";
const CLEAR_KEYS_FALLBACK_REASON = "이 기기의 키를 지우지 못했습니다.";

function clearKeyFailureReason(code: unknown): string {
  if (code === "not_signed_in") return CLEAR_KEYS_NOT_SIGNED_IN_REASON;
  if (code === "account_mismatch") return CLEAR_KEYS_ACCOUNT_MISMATCH_REASON;
  if (code === "storage_failed") return CLEAR_KEYS_STORAGE_FAILED_REASON;
  if (typeof code === "string" && Object.prototype.hasOwnProperty.call(FAILURE_TEXT, code)) {
    return FAILURE_TEXT[code as keyof typeof FAILURE_TEXT];
  }
  return CLEAR_KEYS_FALLBACK_REASON;
}

export interface DirectControls {
  takeover(id: string): void;
  keepOff(id: string): void;
  resume(id: string): void;
  retry(id: string): void;
  reconnect(): void;
  checkIp(): Promise<string | null>;
  clearKeys(): Promise<void>;
}

export interface ControlPort {
  command(command: EngineAppCommand): void;
  request(message: Record<string, unknown>): number | null;
  subscribe(sink: EngineSink): () => void;
}

export interface ControlTimers {
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

function requestFrameReply<T>(
  port: ControlPort,
  timers: ControlTimers,
  message: Record<string, unknown>,
  waitMs: number,
  parse: (reply: EngineReply) => { readonly done: true; readonly value: T } | { readonly done: false },
  onUnavailable: () => T,
  onTimeout: () => T,
): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    let stop: (() => void) | null = null;
    let timer: unknown = null;
    const finish = (value: T) => {
      if (settled) return;
      settled = true;
      stop?.();
      if (timer !== null) timers.clearTimer(timer);
      resolve(value);
    };
    const id = port.request(message);
    if (id === null) {
      resolve(onUnavailable());
      return;
    }
    stop = port.subscribe({
      reply: (reply: EngineReply) => {
        if (reply.id !== id) return;
        const parsed = parse(reply);
        if (parsed.done) finish(parsed.value);
      },
    });
    timer = timers.setTimer(() => finish(onTimeout()), waitMs);
  });
}

export function createDirectControls(owner: Pick<KeyOwnerCoordinator, "takeover" | "keepOff">, port: ControlPort, timers: ControlTimers): DirectControls {
  return {
    takeover: (id) => void owner.takeover(id),
    keepOff: (id) => owner.keepOff(id),
    resume: (id) => port.command({ type: "set_key_disabled", id, disabled: false }),
    retry: (id) => port.command({ type: "retry_key", id }),
    reconnect: () => port.command({ type: "reconnect" }),
    checkIp: () =>
      requestFrameReply<string | null>(
        port,
        timers,
        { type: "public_ip" },
        PUBLIC_IP_WAIT_MS,
        (reply) => {
          if (reply.type === "public_ip" && typeof reply.ip === "string") return { done: true, value: reply.ip };
          if (reply.type === "failed") return { done: true, value: null };
          return { done: false };
        },
        () => null,
        () => null,
      ),
    clearKeys: async () => {
      const errorReason = await requestFrameReply<string | null>(
        port,
        timers,
        { type: "clear_keys" },
        CLEAR_KEYS_WAIT_MS,
        (reply) => {
          if (reply.type === "result") return { done: true, value: null };
          if (reply.type === "failed") return { done: true, value: clearKeyFailureReason(reply.code) };
          return { done: false };
        },
        () => CLEAR_KEYS_UNCONNECTED_REASON,
        () => CLEAR_KEYS_TIMEOUT_REASON,
      );
      if (errorReason !== null) throw new Error(errorReason);
    },
  };
}

let installed: DirectControls | null = null;

export function installDirectControls(controls: DirectControls | null): void {
  installed = controls;
}

export const installedDirectControls = (): DirectControls | null => installed;
