export function vaultContentSecurityPolicy(appOrigin: string, gatewayOrigin: string): string {
  return `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' ${appOrigin} ${gatewayOrigin}; frame-ancestors ${appOrigin}; base-uri 'none'; form-action 'none'`;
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
