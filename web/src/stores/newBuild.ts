import { create } from "zustand";
import { APP_VERSION } from "../lib/appVersion";

const DEPLOYED_VERSION_URL = "/version.json";

interface NewBuildState {
  readonly version: string | null;
}

export const useNewBuildStore = create<NewBuildState>()(() => ({ version: null }));

export function deployedVersionOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const { version } = body as Record<string, unknown>;
  return typeof version === "string" && version !== "" ? version : null;
}

export async function checkNewBuild(): Promise<void> {
  try {
    const response = await fetch(DEPLOYED_VERSION_URL, { cache: "no-store" });
    const deployed = response.ok ? deployedVersionOf(await response.json()) : null;
    if (deployed !== null) useNewBuildStore.setState({ version: deployed === APP_VERSION ? null : deployed });
  } catch {
    return;
  }
}
