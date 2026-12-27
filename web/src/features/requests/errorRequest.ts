import { REQUEST_BODY_MAX } from "./requestView";

const clean = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/(?![\n\t])\p{Cc}/gu, "").replace(/\p{Surrogate}/gu, "\ufffd").trim();

export function errorText(error: Error): string {
  const header = error.message === "" ? error.name : `${error.name}: ${error.message}`;
  const stack = typeof error.stack === "string" ? error.stack : "";
  return clean(stack.startsWith(header) ? stack : `${header}\n${stack}`);
}

export function errorRequestDetail(description: string, error: Error): string {
  const written = Array.from(clean(description)).length;
  const room = REQUEST_BODY_MAX - (written === 0 ? 0 : written + 2);
  return Array.from(errorText(error)).slice(0, Math.max(0, room)).join("").trimEnd();
}

export function errorRequestBody(description: string, error: Error): string {
  return [clean(description), errorRequestDetail(description, error)].filter((part) => part !== "").join("\n\n");
}
