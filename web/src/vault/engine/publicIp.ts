export const PUBLIC_IP_URL = "https://api.ipify.org";

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export interface PublicIpDeps {
  readonly fetch: (url: string, init: { credentials: "omit"; referrerPolicy: "no-referrer"; cache: "no-store"; signal?: AbortSignal }) => Promise<{ ok: boolean; text(): Promise<string> }>;
  readonly signal?: () => AbortSignal;
}

export async function checkPublicIp(deps: PublicIpDeps, url: string = PUBLIC_IP_URL): Promise<string | null> {
  try {
    const response = await deps.fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: deps.signal?.() });
    if (!response.ok) return null;
    const text = (await response.text()).trim();
    return IPV4.test(text) ? text : null;
  } catch {
    return null;
  }
}
