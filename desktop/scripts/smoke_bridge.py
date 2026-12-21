import base64
import hashlib
import json
import urllib.error
import urllib.request
from urllib.parse import parse_qs, urlparse

from smoke_harness import PAGE_TIMEOUT, WINDOW_CLOSE_DEADLINE, WINDOW_TITLE, app_version, check, HttpSite, Run, say, wait_until
from smoke_x11 import send_close_request, window_id


def fetch_loopback(url):
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            return response.status, response.headers.get("Cache-Control", ""), response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as error:
        return error.code, error.headers.get("Cache-Control", ""), error.read().decode("utf-8", errors="replace")


def s256_challenge(verifier):
    digest = hashlib.sha256(verifier.encode("utf-8")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def scenario_login_handoff(bus):
    issued_code = "smoke-one-time-handoff-code-0123456789"
    recorded = {}

    def get_handler(path, _ua, headers):
        parsed = urlparse(path)
        if parsed.path == "/probe":
            query = parse_qs(parsed.query)
            for key, values in query.items():
                recorded[key] = values[-1]
            return 200, "text/plain; charset=utf-8", "ok"
        cookie = headers.get("Cookie", "")
        if "test_session=handoff-ok" in cookie:
            return (
                200,
                "text/html; charset=utf-8",
                f"<!doctype html><html><head><title>{WINDOW_TITLE}</title></head>"
                "<body>logged-in<script>fetch('/probe?logged_in=true');</script></body></html>",
            )
        return (
            200,
            "text/html; charset=utf-8",
            f"<!doctype html><html><head><title>{WINDOW_TITLE}</title></head>"
            "<body><script>"
            "window.__TAURI__.core.invoke('begin_login', { provider: 'google' })"
            ".catch((error) => fetch('/probe?login_error=' + encodeURIComponent(String(error))));"
            "</script></body></html>",
            [("Referrer-Policy", "no-referrer")],
        )

    def post_handler(path, headers, body):
        if path != "/v1/app-login/finish":
            return 404, "text/plain; charset=utf-8", "not found"
        recorded["finish_origin"] = headers.get("Origin", "")
        recorded["finish_content_type"] = headers.get("Content-Type", "")
        form = parse_qs(body.decode("utf-8", errors="replace"))
        code = form.get("code", [""])[0]
        verifier = form.get("verifier", [""])[0]
        recorded["finish_code"] = code
        recorded["finish_verifier"] = verifier
        expected_challenge = recorded.get("challenge", "")
        if code != issued_code or not verifier or s256_challenge(verifier) != expected_challenge:
            return 400, "text/plain; charset=utf-8", "invalid_grant"
        recorded["pkce_verified"] = True
        return (
            303,
            "text/plain; charset=utf-8",
            "",
            [
                ("Location", "/"),
                ("Set-Cookie", "test_session=handoff-ok; Path=/; HttpOnly; SameSite=Lax"),
            ],
        )

    login_site = HttpSite(get_handler, post_handler_fn=post_handler)
    run = Run("login", bus, login_site.url("/"))
    say(f"로그인 넘겨주기 시험: 앱 pid={run.app.pid}, 원격 포트={login_site.port}")

    start_url = wait_until(
        PAGE_TIMEOUT,
        lambda: next((url for url in run.opened_urls() if "/v1/app-login/start?" in url), None),
    )
    if not check(start_url is not None, f"begin_login이 기본 브라우저로 /v1/app-login/start를 연다 ({run.opened_urls()})"):
        run.app.kill()
        return

    parsed = urlparse(start_url)
    params = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
    port = int(params.get("port", "0"))
    state = params.get("state", "")
    challenge = params.get("challenge", "")
    recorded["challenge"] = challenge
    check(
        params.get("provider") == "google" and port >= 1024 and len(challenge) == 43 and len(state) >= 16,
        f"start 매개변수가 계약과 맞다 (provider={params.get('provider')}, port={port}, challenge_len={len(challenge)}, state_len={len(state)})",
    )

    favicon_status, _, _ = fetch_loopback(f"http://127.0.0.1:{port}/favicon.ico")
    check(favicon_status == 404, f"루프백 리스너가 /favicon.ico에 404로 답하고 대기를 유지한다 ({favicon_status})")
    wrong_status, _, _ = fetch_loopback(f"http://127.0.0.1:{port}/done?code=evil&state=wrong-state")
    check(wrong_status == 400, f"루프백 리스너가 state 불일치를 400으로 거절한다 ({wrong_status})")
    done_status, done_cache, done_body = fetch_loopback(f"http://127.0.0.1:{port}/done?code={issued_code}&state={state}")
    check(
        done_status == 200 and "no-store" in done_cache and "앱으로 돌아가 주세요." in done_body,
        f"올바른 state 콜백에 no-store와 안내 문서를 돌려준다 ({done_status})",
    )

    wait_until(PAGE_TIMEOUT, lambda: recorded.get("logged_in") == "true" or "login_error" in recorded)
    expected_origin = f"http://127.0.0.1:{login_site.port}"
    check(recorded.get("finish_origin") == expected_origin, f"앱 창이 같은 출처 Origin으로 /v1/app-login/finish를 POST한다 ({recorded.get('finish_origin')})")
    check(recorded.get("pkce_verified") is True, "PKCE verifier가 challenge의 S256과 일치한다")
    check(recorded.get("logged_in") == "true", f"finish의 303 + Set-Cookie 뒤 앱 창이 로그인 세션으로 /를 다시 열었다 (오류 {recorded.get('login_error')})")
    log_text = run.log_text()
    verifier = recorded.get("finish_verifier", "")
    check(
        issued_code not in log_text and state not in log_text and (not verifier or verifier not in log_text),
        "앱 로그에 일회용 코드·PKCE verifier·state가 남지 않는다",
    )

    window = wait_until(10, window_id)
    if window is not None:
        send_close_request(window)
        app_exit = wait_until(WINDOW_CLOSE_DEADLINE, lambda: run.app.poll() is not None)
        if not check(app_exit is not None, "로그인 시험 뒤 창을 닫으면 앱이 종료한다"):
            run.app.kill()
            run.app.wait()
    else:
        run.app.kill()


def scenario_kis_bridge_and_shell_info(bus):
    canary_key = "SMOKE-CANARY-KIS-APPKEY"
    canary_secret = "SMOKE-CANARY-KIS-SECRET"
    upstream_hits = []
    probes = {}

    def kis_handler(path, _ua, headers):
        upstream_hits.append((path, {key.lower(): value for key, value in headers.items()}))
        return (
            200,
            "application/json; charset=utf-8",
            json.dumps({"rt_cd": "0", "bridge": "ok"}),
            [("tr_cont", "M"), ("tr_id", "TTTC8434R")],
        )

    kis_site = HttpSite(kis_handler)

    def vault_handler(path, _ua, _headers):
        if path != "/app/vault.html":
            return 404, "text/plain; charset=utf-8", "not found"
        html = f"""<!doctype html>
<html><body>
<script>
  let handled = false;
  window.addEventListener("message", async (event) => {{
    if (handled || !event.data || event.data.type !== "shell_bridge") return;
    handled = true;
    const {{ port, ticket }} = event.data;
    try {{
      const res = await fetch(`http://127.0.0.1:${{port}}/kis/real/rest/uapi/domestic-stock/v1/trading/inquire-balance`, {{
        headers: {{
          "x-tikk-bridge-ticket": ticket,
          "appkey": {json.dumps(canary_key)},
          "appsecret": {json.dumps(canary_secret)},
          "tr_id": "TTTC8434R"
        }}
      }});
      const body = await res.json();
      event.source.postMessage({{ type: "vault_done", status: res.status, trCont: res.headers.get("tr_cont"), bridge: body.bridge }}, "*");
    }} catch (error) {{
      event.source.postMessage({{ type: "vault_done", error: String(error) }}, "*");
    }}
  }});
  window.parent.postMessage({{ type: "vault_ready" }}, "*");
</script>
</body></html>"""
        return 200, "text/html; charset=utf-8", html

    vault_site = HttpSite(vault_handler)

    def app_handler(path, _ua, _headers):
        parsed = urlparse(path)
        if parsed.path == "/probe":
            for key, values in parse_qs(parsed.query).items():
                probes[key] = values[-1]
            return 200, "text/plain; charset=utf-8", "ok"
        html = f"""<!doctype html>
<html>
<head><meta charset="utf-8"><title>{WINDOW_TITLE}</title></head>
<body>
  <iframe id="vault" src="{vault_site.url('/app/vault.html')}"></iframe>
  <script>
    (async () => {{
      let bridgePayload = null;
      const frame = document.getElementById("vault");
      const sendBridge = () => {{
        if (bridgePayload && frame.contentWindow) {{
          frame.contentWindow.postMessage(bridgePayload, "*");
        }}
      }};
      let info = null;
      let appOriginBlocked = false;
      window.addEventListener("message", async (event) => {{
        if (!event.data) return;
        if (event.data.type === "vault_ready") {{
          sendBridge();
          return;
        }}
        if (event.data.type !== "vault_done") return;
        const d = event.data;
        await fetch(`/probe?version=${{encodeURIComponent(info.version)}}&port=${{info.kisBridgePort}}&ticketLen=${{info.kisBridgeTicket.length}}&ticket=${{encodeURIComponent(info.kisBridgeTicket)}}&appBlocked=${{appOriginBlocked}}&vaultStatus=${{d.status || 0}}&trCont=${{encodeURIComponent(d.trCont || '')}}&bridge=${{encodeURIComponent(d.bridge || '')}}&vaultErr=${{encodeURIComponent(d.error || '')}}`);
      }});
      info = await window.__TAURI__.core.invoke("shell_info");
      try {{
        const direct = await fetch(`http://127.0.0.1:${{info.kisBridgePort}}/kis/real/rest/uapi/domestic-stock/v1/trading/inquire-balance`, {{
          headers: {{ "x-tikk-bridge-ticket": info.kisBridgeTicket }}
        }});
        appOriginBlocked = direct.status === 403;
      }} catch (_error) {{
        appOriginBlocked = true;
      }}
      bridgePayload = {{ type: "shell_bridge", port: info.kisBridgePort, ticket: info.kisBridgeTicket }};
      sendBridge();
    }})();
  </script>
</body>
</html>"""
        return 200, "text/html; charset=utf-8", html

    app_site = HttpSite(app_handler)
    run = Run(
        "kis-bridge",
        bus,
        app_site.url("/"),
        vault_url=vault_site.url("/"),
        extra_env={"TIKK_DESKTOP_KIS_REAL_REST_URL": kis_site.url("")},
    )
    say(f"한투 다리 시험: 앱 pid={run.app.pid}, 원격 포트={app_site.port}, 금고 포트={vault_site.port}, 합성 한투 포트={kis_site.port}")

    wait_until(PAGE_TIMEOUT, lambda: "vaultStatus" in probes)
    check(
        probes.get("version") == app_version() and int(probes.get("port", "0")) >= 1024 and probes.get("ticketLen") == "43",
        f"shell_info가 판·포트·입장권을 돌려준다 (version={probes.get('version')}, port={probes.get('port')}, ticketLen={probes.get('ticketLen')})",
    )
    check(probes.get("appBlocked") == "true", "앱 출처에서 입장권을 붙여도 한투 다리는 Origin 검사로 거절한다")
    check(
        probes.get("vaultStatus") == "200" and probes.get("trCont") == "M" and probes.get("bridge") == "ok",
        f"금고 iframe이 CORS 사전 요청과 함께 한투 다리를 통해 합성 한투에 닿고 tr_cont를 읽는다 (probes={ {k: v for k, v in probes.items() if k != 'ticket'} })",
    )
    check(
        len(upstream_hits) == 1
        and upstream_hits[0][0] == "/uapi/domestic-stock/v1/trading/inquire-balance"
        and upstream_hits[0][1].get("appkey") == canary_key
        and upstream_hits[0][1].get("appsecret") == canary_secret
        and "x-tikk-bridge-ticket" not in upstream_hits[0][1]
        and "origin" not in upstream_hits[0][1],
        f"상류 합성 한투에는 허용 헤더만 전달되고 입장권·Origin은 제거된다 (요청 수 {len(upstream_hits)})",
    )
    log_text = run.log_text()
    ticket = probes.get("ticket", "")
    check("[kis-bridge] rest real /uapi/ status=200 " in log_text, "다리 로그에 경로 종류·상태 코드·시간만 남는다")
    check(
        canary_key not in log_text and canary_secret not in log_text and (not ticket or ticket not in log_text),
        "다리 로그에 앱키·시크릿·입장권이 남지 않는다",
    )

    window = wait_until(10, window_id)
    if window is not None:
        send_close_request(window)
        app_exit = wait_until(WINDOW_CLOSE_DEADLINE, lambda: run.app.poll() is not None)
        if not check(app_exit is not None, "한투 다리 시험 뒤 창을 닫으면 앱이 종료한다"):
            run.app.kill()
            run.app.wait()
    else:
        run.app.kill()
