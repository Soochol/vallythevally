import { useAccountStore } from "../stores/account";
import { loadAccount } from "./accountApi";

const SCREEN_ACCOUNT_HEADER = "x-vally-account";

let reading: Promise<void> | null = null;

function readAccount(): Promise<void> {
  reading ??= loadAccount().finally(() => {
    reading = null;
  });
  return reading;
}

export async function ensureAccountRead(): Promise<void> {
  if (useAccountStore.getState().status === null) await readAccount();
}

async function saysAccountChanged(response: Response): Promise<boolean> {
  if (response.status !== 409) return false;
  const body: unknown = await response.clone().json().catch(() => null);
  return typeof body === "object" && body !== null && "code" in body && body.code === "account_changed";
}

export const documentFetch: typeof fetch = async (input, init) => {
  await ensureAccountRead();
  const { screenAccount } = useAccountStore.getState();
  if (screenAccount === null) return fetch(input, init);
  const headers = new Headers(init?.headers);
  headers.set(SCREEN_ACCOUNT_HEADER, screenAccount);
  const response = await fetch(input, { ...init, headers });
  if (await saysAccountChanged(response)) readAccount().catch((e: unknown) => console.warn("바뀐 계정을 읽지 못했습니다", e));
  return response;
};
