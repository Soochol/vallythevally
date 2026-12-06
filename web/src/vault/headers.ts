export const BROKER_CONNECT_SOURCES = "https://api.kiwoom.com wss://api.kiwoom.com:10000 https://api.ipify.org";

export function vaultContentSecurityPolicy(appOrigin: string, gatewayOrigin: string | null, brokerSources: string = BROKER_CONNECT_SOURCES): string {
  const connect = ["'self'", appOrigin, ...(gatewayOrigin ? [gatewayOrigin] : []), brokerSources].filter(Boolean).join(" ");
  return `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; connect-src ${connect}; frame-ancestors ${appOrigin}; base-uri 'none'; form-action 'none'`;
}

export function vaultWorkerContentSecurityPolicy(appOrigin: string, brokerSources: string = BROKER_CONNECT_SOURCES): string {
  return `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src ${appOrigin} ${brokerSources}`;
}

export function appContentSecurityPolicy(basePolicy: string, feedOrigin: string, gatewayOrigin: string, vaultOrigin: string): string {
  const gatewaySocket = gatewayOrigin.replace(/^https:/, "wss:");
  const directives = basePolicy
    .trim()
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !part.startsWith("frame-src"))
    .map((part) => (part.startsWith("connect-src") ? `${part} ${feedOrigin} ${gatewayOrigin} ${gatewaySocket}` : part));
  return [...directives, `frame-src ${vaultOrigin}`].join("; ");
}
