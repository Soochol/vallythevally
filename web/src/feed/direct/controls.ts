import type { EngineAppCommand } from "../../vault/protocol";
import type { EngineReply, EngineSink } from "../enginePort";
import type { KeyOwnerCoordinator } from "./keyOwner";

export const PUBLIC_IP_WAIT_MS = 15_000;

export interface DirectControls {
  takeover(id: string): void;
  keepOff(id: string): void;
  resume(id: string): void;
  retry(id: string): void;
  reconnect(): void;
  checkIp(): Promise<string | null>;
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

export function createDirectControls(owner: Pick<KeyOwnerCoordinator, "takeover" | "keepOff">, port: ControlPort, timers: ControlTimers): DirectControls {
  return {
    takeover: (id) => void owner.takeover(id),
    keepOff: (id) => owner.keepOff(id),
    resume: (id) => port.command({ type: "set_key_disabled", id, disabled: false }),
    retry: (id) => port.command({ type: "retry_key", id }),
    reconnect: () => port.command({ type: "reconnect" }),
    checkIp: () =>
      new Promise<string | null>((resolve) => {
        let stop: (() => void) | null = null;
        let timer: unknown = null;
        const finish = (ip: string | null) => {
          stop?.();
          if (timer !== null) timers.clearTimer(timer);
          resolve(ip);
        };
        const id = port.request({ type: "public_ip" });
        if (id === null) return resolve(null);
        stop = port.subscribe({
          reply: (reply: EngineReply) => {
            if (reply.id !== id) return;
            if (reply.type === "public_ip" && typeof reply.ip === "string") finish(reply.ip);
            else if (reply.type === "failed") finish(null);
          },
        });
        timer = timers.setTimer(() => finish(null), PUBLIC_IP_WAIT_MS);
      }),
  };
}

let installed: DirectControls | null = null;

export function installDirectControls(controls: DirectControls | null): void {
  installed = controls;
}

export const installedDirectControls = (): DirectControls | null => installed;
