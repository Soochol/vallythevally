import json
import os
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from smoke_harness import PAGE_TIMEOUT, ROOT, WINDOW_CLOSE_DEADLINE, WINDOW_TITLE, app_version, check, HttpSite, Run, say, wait_until
from smoke_x11 import send_close_request, window_id


def scenario_vault_engine_and_reload(bus):
    dist_dir = Path(os.environ.get("VALLY_SMOKE_WEB_DIST", str(ROOT / "web" / "dist")))
    if not (dist_dir / "vault.html").is_file():
        say(f"건너뜀: {dist_dir / 'vault.html'}가 없어 실제 금고·엔진 연기 시험을 생략합니다 (cd web && pnpm build)")
        return

    expected_token = f"TikkDesktop/{app_version()}"
    mime_types = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".wasm": "application/wasm",
    }
    rounds = {}
    app_origin_box = {}
    target_rounds = 5
    engine_wasm_file = next(dist_dir.glob("assets/engine_bg*.wasm"))
    wasm_engine_verified = {}

    def vault_handler(path, ua, _headers):
        parsed = urlparse(path)
        req_path = parsed.path
        is_app_path = req_path.startswith("/app/")
        if is_app_path and expected_token not in ua:
            return 404, "text/plain; charset=utf-8", "ua required"
        subpath = req_path[len("/app"):] if is_app_path else req_path
        app_origin = app_origin_box["origin"]
        if subpath == "/vault-config.json":
            return 200, "application/json; charset=utf-8", json.dumps({"direct": True, "appOrigin": app_origin})
        if subpath == "/wasm-probe.html":
            csp = f"default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; connect-src 'self' {app_origin}; frame-ancestors {app_origin}"
            probe_html = f"""<!doctype html><html><body><script>
            (async () => {{
              try {{
                const res = await fetch('/assets/{engine_wasm_file.name}');
                const bytes = await res.arrayBuffer();
                const compiled = await WebAssembly.compile(bytes);
                const exports = WebAssembly.Module.exports(compiled).map((item) => item.name);
                window.parent.postMessage({{ type: 'wasm_probe', ok: true, bytes: bytes.byteLength, hasStep: exports.includes('enginehandle_step') }}, {json.dumps(app_origin)});
              }} catch (error) {{
                window.parent.postMessage({{ type: 'wasm_probe', ok: false, error: String(error) }}, {json.dumps(app_origin)});
              }}
            }})();
            </script></body></html>"""
            return 200, "text/html; charset=utf-8", probe_html, [("Content-Security-Policy", csp)]
        if not (subpath == "/vault.html" or subpath.startswith("/assets/")):
            return 404, "text/plain; charset=utf-8", "not found"
        target = (dist_dir / subpath.lstrip("/")).resolve()
        if not str(target).startswith(str(dist_dir.resolve()) + os.sep) or not target.is_file():
            return 404, "text/plain; charset=utf-8", "not found"
        if subpath == "/vault.html":
            csp = f"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; connect-src 'self' {app_origin} http://127.0.0.1:* ws://127.0.0.1:*; frame-ancestors {app_origin}; base-uri 'none'; form-action 'none'"
        else:
            csp = f"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src {app_origin} http://127.0.0.1:* ws://127.0.0.1:*"
        content_type = mime_types.get(target.suffix, "application/octet-stream")
        return 200, content_type, target.read_bytes(), [("Content-Security-Policy", csp)]

    vault_site = HttpSite(vault_handler)
    round_counter = {"n": 0}

    def app_handler(path, _ua, _headers):
        parsed = urlparse(path)
        if parsed.path == "/probe":
            query = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
            rounds[int(query["round"])] = query
            return 200, "text/plain; charset=utf-8", "ok"
        if parsed.path == "/wasm-probe":
            query = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
            wasm_engine_verified[int(query["round"])] = query
            return 200, "text/plain; charset=utf-8", "ok"
        if parsed.path == "/v1/orders/ledger":
            return 200, "application/json; charset=utf-8", json.dumps({"version": 1, "open": [], "claimed": [], "results": []}), [("Access-Control-Allow-Origin", vault_site.url("")), ("Access-Control-Allow-Credentials", "true")]
        if parsed.path == "/v1/accumulate/runs":
            return 200, "application/json; charset=utf-8", "[]", [("Access-Control-Allow-Origin", vault_site.url("")), ("Access-Control-Allow-Credentials", "true")]
        round_counter["n"] += 1
        current_round = round_counter["n"]
        vault_origin = vault_site.url("")
        html = f"""<!doctype html>
<html>
<head><meta charset="utf-8"><title>{WINDOW_TITLE}</title></head>
<body>
  <iframe id="vault" src="{vault_site.url('/app/vault.html')}"></iframe>
  <iframe id="wasm-probe" src="{vault_site.url('/app/wasm-probe.html')}"></iframe>
  <script>
    (() => {{
      const round = {current_round};
      const targetRounds = {target_rounds};
      const vaultOrigin = {json.dumps(vault_origin)};
      const frame = document.getElementById("vault");
      let vaultDone = false;
      let wasmDone = false;
      let vaultState = null;
      const maybeReload = async () => {{
        if (!vaultDone || !wasmDone) return;
        await fetch(`/probe?round=${{round}}&vaultReady=true&engine=${{encodeURIComponent(vaultState.engine)}}&reason=${{encodeURIComponent(vaultState.reason)}}`);
        if (round < targetRounds) {{
          window.location.reload();
        }}
      }};
      window.addEventListener("message", async (event) => {{
        if (event.origin !== vaultOrigin || !event.data) return;
        if (event.data.type === "wasm_probe") {{
          wasmDone = true;
          await fetch(`/wasm-probe?round=${{round}}&ok=${{event.data.ok}}&bytes=${{event.data.bytes || 0}}&hasStep=${{event.data.hasStep || false}}`);
          await maybeReload();
          return;
        }}
        if (event.data.type === "ready") {{
          const info = await window.__TAURI__.core.invoke("shell_info");
          frame.contentWindow.postMessage({{ type: "shell_bridge", id: 1, port: info.kisBridgePort, ticket: info.kisBridgeTicket }}, vaultOrigin);
          frame.contentWindow.postMessage({{ type: "engine_hello", id: 2, version: 3, place: "app" }}, vaultOrigin);
          return;
        }}
        if (event.data.type === "engine_unavailable") {{
          vaultDone = true;
          vaultState = {{ engine: "unavailable", reason: event.data.reason || "unknown" }};
          await maybeReload();
          return;
        }}
        if (event.data.type === "engine_port" && event.ports[0]) {{
          const port = event.ports[0];
          port.onmessage = (portEvent) => {{
            if (portEvent.data && portEvent.data.type === "ready") {{
              vaultDone = true;
              vaultState = {{ engine: "ready", reason: "" }};
              void maybeReload();
            }} else if (portEvent.data && portEvent.data.type === "unavailable") {{
              vaultDone = true;
              vaultState = {{ engine: "unavailable", reason: portEvent.data.reason || "worker" }};
              void maybeReload();
            }}
          }};
          port.start();
        }}
      }});
    }})();
  </script>
</body>
</html>"""
        return 200, "text/html; charset=utf-8", html

    app_site = HttpSite(app_handler)
    app_origin_box["origin"] = app_site.url("")
    run = Run("vault-engine", bus, app_site.url("/"), vault_url=vault_site.url("/"))
    say(f"금고·엔진·새로고침 시험: 앱 pid={run.app.pid}, 원격 포트={app_site.port}, 금고 포트={vault_site.port}")

    wait_until(PAGE_TIMEOUT, lambda: target_rounds in rounds and target_rounds in wasm_engine_verified)
    vault_ready_count = sum(1 for r in range(1, target_rounds + 1) if rounds.get(r, {}).get("vaultReady") == "true")
    wasm_ok_count = sum(1 for r in range(1, target_rounds + 1) if wasm_engine_verified.get(r, {}).get("ok") == "true" and wasm_engine_verified.get(r, {}).get("hasStep") == "true")
    worker_states = [f"{rounds.get(r, {}).get('engine')}:{rounds.get(r, {}).get('reason')}" for r in range(1, target_rounds + 1)]
    vault_paths = [p for p, _ in vault_site.snapshot()]
    check("/app/vault.html" in vault_paths, f"WebKitGTK가 실제 /app/vault.html을 연다 ({len(vault_paths)}건 요청)")
    check(any("engine_bg" in p and p.endswith(".wasm") for p in vault_paths), f"WebKitGTK 금고 문서가 실제 engine_bg.wasm({engine_wasm_file.stat().st_size}B)을 내려받는다")
    check(vault_ready_count == target_rounds, f"WebKitGTK 금고 문서가 새로고침 {target_rounds}회 모두 ready에 닿는다 ({vault_ready_count}/{target_rounds}, 워커 상태={worker_states})")
    check(wasm_ok_count == target_rounds, f"WebKitGTK가 실제 engine_bg.wasm(enginehandle_step 내보냄)을 새로고침 {target_rounds}회 모두 컴파일한다 ({wasm_ok_count}/{target_rounds})")

    window = wait_until(10, window_id)
    if window is not None:
        send_close_request(window)
        app_exit = wait_until(WINDOW_CLOSE_DEADLINE, lambda: run.app.poll() is not None)
        if not check(app_exit is not None, "금고·엔진 시험 뒤 창을 닫으면 앱이 종료한다"):
            run.app.kill()
            run.app.wait()
    else:
        run.app.kill()
