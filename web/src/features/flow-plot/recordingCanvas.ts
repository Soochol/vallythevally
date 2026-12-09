import type { FlowCanvas } from "./draw";

export interface RecordedCall {
  readonly name: string;
  readonly args: readonly unknown[];
  readonly fillStyle: string;
  readonly strokeStyle: string;
}

export function recordingCanvas(): { context: FlowCanvas; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const state = { fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "left", textBaseline: "alphabetic" };
  const record = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args, fillStyle: state.fillStyle, strokeStyle: state.strokeStyle });
  };
  const methods = ["save", "restore", "beginPath", "closePath", "moveTo", "lineTo", "rect", "clip", "fill", "stroke", "fillRect", "clearRect", "arc", "setLineDash", "fillText"];
  const context = { ...state, measureText: (text: string) => ({ width: text.length * 6 }) } as unknown as Record<string, unknown>;
  for (const name of methods) context[name] = record(name);
  const proxy = new Proxy(context, {
    get: (target, key: string) => (key in state ? state[key as keyof typeof state] : target[key]),
    set: (_target, key: string, value) => {
      (state as Record<string, unknown>)[key] = value;
      return true;
    },
  });
  return { context: proxy as unknown as FlowCanvas, calls };
}
