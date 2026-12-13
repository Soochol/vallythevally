export const BROKER_CONNECT_SOURCES = "https://api.kiwoom.com wss://api.kiwoom.com:10000 https://api.ipify.org";
export const APP_LOOPBACK_CONNECT_SOURCES = "http://127.0.0.1:* ws://127.0.0.1:*";
export const PUBLIC_APP_BASE_POLICY =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export type VaultHeaderVariant = "web" | "app";

function connectSourcesFor(brokerSources: string, variant: VaultHeaderVariant): string {
  return [brokerSources, variant === "app" ? APP_LOOPBACK_CONNECT_SOURCES : ""].filter(Boolean).join(" ");
}

export function vaultContentSecurityPolicy(
  appOrigin: string,
  gatewayOrigin: string | null,
  brokerSources: string = BROKER_CONNECT_SOURCES,
  variant: VaultHeaderVariant = "web",
): string {
  const connect = ["'self'", appOrigin, ...(gatewayOrigin ? [gatewayOrigin] : []), connectSourcesFor(brokerSources, variant)].filter(Boolean).join(" ");
  return `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; connect-src ${connect}; frame-ancestors ${appOrigin}; base-uri 'none'; form-action 'none'`;
}

export function vaultWorkerContentSecurityPolicy(
  appOrigin: string,
  brokerSources: string = BROKER_CONNECT_SOURCES,
  variant: VaultHeaderVariant = "web",
): string {
  return `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src ${appOrigin} ${connectSourcesFor(brokerSources, variant)}`;
}

export function appContentSecurityPolicy(basePolicy: string, feedOrigin: string, vaultOrigin: string): string {
  const directives = basePolicy
    .trim()
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !part.startsWith("frame-src"))
    .map((part) => (part.startsWith("connect-src") ? `${part} ${feedOrigin}` : part));
  return [...directives, `frame-src ${vaultOrigin}`].join("; ");
}
