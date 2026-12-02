export function vaultContentSecurityPolicy(appOrigin: string, gatewayOrigin: string): string {
  return `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' ${appOrigin} ${gatewayOrigin}; frame-ancestors ${appOrigin}; base-uri 'none'; form-action 'none'`;
}

export function appContentSecurityPolicy(feedOrigin: string, gatewayOrigin: string, vaultOrigin: string): string {
  const gatewaySocket = gatewayOrigin.replace(/^https:/, "wss:");
  return `script-src 'self'; connect-src 'self' ${feedOrigin} ${gatewayOrigin} ${gatewaySocket}; frame-src ${vaultOrigin}; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; require-trusted-types-for 'script'`;
}
