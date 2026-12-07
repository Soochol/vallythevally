import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

let cached: { readonly key: Buffer; readonly cert: Buffer } | null = null;

export function localTlsCredentials(): { readonly key: Buffer; readonly cert: Buffer } {
  if (cached) return cached;
  const dir = mkdtempSync(path.join(tmpdir(), "vally-local-tls-"));
  try {
    const keyFile = path.join(dir, "key.pem");
    const certFile = path.join(dir, "cert.pem");
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"],
      { stdio: "ignore" },
    );
    cached = { key: readFileSync(keyFile), cert: readFileSync(certFile) };
    return cached;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
