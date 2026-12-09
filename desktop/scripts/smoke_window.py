import json
import os
import signal
import subprocess
import time
from urllib.parse import parse_qs, urlparse

from smoke_harness import PAGE_TIMEOUT, RUNS, WINDOW_CLOSE_DEADLINE, WINDOW_TITLE, app_version, check, children_of, exe_name, HttpSite, inet_connects, Run, say, unused_loopback_port, wait_until
from smoke_x11 import send_click, send_close_request, window_id

SECOND_LAUNCH_DEADLINE = 15.0
UPDATE_SILENCE_SECONDS = 8.0


def scenario_remote_window_guards_and_user_agent(bus):
    expected_token = f"TikkDesktop/{app_version()}"
    probes = {}
    outside_site = HttpSite(lambda path, _ua, _headers: (200, "text/plain; charset=utf-8", f"outside {path}"))
    vault_site = HttpSite(lambda _path, _ua, _headers: (200, "text/html; charset=utf-8", "<!doctype html><html><body>vault</body></html>"))
    external_popup_url = outside_site.url("/popup-out")
    external_nav_url = outside_site.url("/nav-out")

    def app_handler(path, _ua, _headers):
        parsed = urlparse(path)
        if parsed.path == "/probe":
            query = parse_qs(parsed.query)
            for key, values in query.items():
                probes[key] = values[-1]
            return 200, "text/plain; charset=utf-8", "ok"
        if parsed.path == "/child":
            return (
                200,
                "text/html; charset=utf-8",
                "<!doctype html><html><head><title>child</title></head><body>"
                "<script>fetch('/probe?child=ok').finally(() => window.close());</script>"
                "</body></html>",
            )
        html = f"""<!doctype html>
<html>
<head><meta charset="utf-8"><title>{WINDOW_TITLE}</title></head>
<body style="margin:0;width:100vw;height:100vh">
  <button id="action" style="position:fixed;inset:0;width:100%;height:100%;border:0"></button>
  <iframe src="{vault_site.url('/app/vault.html')}" style="width:1px;height:1px;border:0"></iframe>
  <script>
    let clicks = 0;
    document.getElementById("action").addEventListener("click", () => {{
      clicks += 1;
      if (clicks === 1) {{
        window.open("/child", "_blank");
      }} else if (clicks === 2) {{
        window.open({json.dumps(external_popup_url)}, "_blank");
      }} else if (clicks === 3) {{
        window.location.href = {json.dumps(external_nav_url)};
      }}
    }});
    (async () => {{
      const hasInternals = typeof window.__TAURI_INTERNALS__ === "object";
      let acl = "unexpected_allow";
      try {{
        await window.__TAURI__.core.invoke("connection_status");
      }} catch (_error) {{
        acl = "denied";
      }}
      await fetch(`/probe?internals=${{hasInternals}}&acl=${{acl}}`);
    }})();
  </script>
</body>
</html>"""
        return 200, "text/html; charset=utf-8", html

    app_site = HttpSite(app_handler)
    run = Run("remote", bus, app_site.url("/"), vault_url=vault_site.url("/"))
    say(f"앱 pid={run.app.pid}, 원격 포트={app_site.port}, 금고 포트={vault_site.port}, 외부 포트={outside_site.port}")

    wait_until(
        PAGE_TIMEOUT,
        lambda: (
            probes.get("internals") == "true"
            and probes.get("acl") == "denied"
            and any(path == "/app/vault.html" for path, _ in vault_site.snapshot())
            and window_id() is not None
        ),
    )

    main_win = window_id()
    if main_win is not None:
        send_click(main_win)
        wait_until(10, lambda: probes.get("child") == "ok")
        send_click(main_win)
        wait_until(10, lambda: external_popup_url in run.opened_urls())
        send_click(main_win)
        wait_until(10, lambda: external_nav_url in run.opened_urls())

    child_exes = [exe_name(child) for child in children_of(run.app.pid)]
    check("vally-server" not in child_exes, f"앱이 vally-server 자식을 띄우지 않는다 (자식 {child_exes})")

    root_uas = [ua for path, ua in app_site.snapshot() if path == "/"]
    child_uas = [ua for path, ua in app_site.snapshot() if path == "/child"]
    vault_uas = [ua for path, ua in vault_site.snapshot() if path == "/app/vault.html"]

    check(bool(root_uas) and root_uas[0].endswith(expected_token) and "Mozilla/" in root_uas[0], f"원격 창 User-Agent 끝에 {expected_token} 표식이 붙는다 ({root_uas[:1]})")
    check(bool(vault_uas) and vault_uas[0].endswith(expected_token), f"금고 iframe이 열리고 User-Agent 표식을 싣는다 ({vault_uas[:1]})")
    check(probes.get("internals") == "true", "원격 화면에서 window.__TAURI_INTERNALS__가 보인다")
    check(probes.get("acl") == "denied", "원격 화면은 껍데기 로컬 명령(connection_status)을 부르지 못한다")
    check(probes.get("child") == "ok" and bool(child_uas) and child_uas[0].endswith(expected_token), f"같은 출처 window.open은 앱 새 창으로 열리고 표식을 유지한다 ({child_uas[:1]})")
    check(external_popup_url in run.opened_urls(), f"외부 출처 window.open은 기본 브라우저로 넘긴다 ({run.opened_urls()})")
    check(external_nav_url in run.opened_urls(), f"외부 출처 최상위 이동은 기본 브라우저로 넘긴다 ({run.opened_urls()})")
    check(outside_site.snapshot() == [], f"외부 주소는 웹뷰가 직접 부르지 않는다 (요청 {outside_site.snapshot()})")

    say("두 번째 실행을 띄운다")
    second = run.launch()
    try:
        second_exit = second.wait(timeout=SECOND_LAUNCH_DEADLINE)
    except subprocess.TimeoutExpired:
        second_exit = None
    check(second_exit == 0, f"두 번째 실행은 곧바로 정상 종료한다 (종료 코드 {second_exit})")
    check(window_id() is not None and run.app.poll() is None, "기존 창은 그대로 떠 있다")

    window = wait_until(10, window_id)
    if not check(window is not None, "창을 찾았다"):
        run.app.kill()
        return
    check(send_close_request(window), "창 닫기 요청을 보냈다")
    started = time.monotonic()
    app_exit = wait_until(WINDOW_CLOSE_DEADLINE, lambda: run.app.poll() is not None)
    if not check(app_exit is not None, f"창을 닫으면 앱이 끝난다 ({time.monotonic() - started:.1f}초)"):
        run.app.kill()
        run.app.wait()


def scenario_unreachable_server_keeps_guide_open(bus):
    closed_port = unused_loopback_port()
    trace_path = RUNS / "offline" / "app-trace.txt"
    trace_path.parent.mkdir(parents=True)
    run = Run("offline-run", bus, f"http://127.0.0.1:{closed_port}/", app_trace=trace_path)
    say(f"연결 실패 시험: 앱 pid={run.app.pid}, 닫힌 포트={closed_port}")
    tried = wait_until(
        PAGE_TIMEOUT,
        lambda: trace_path.exists() and ("127.0.0.1", closed_port) in inet_connects(trace_path.read_text(errors="replace")),
    )
    check(bool(tried), f"원격 주소(127.0.0.1:{closed_port}) 연결을 시도했다")
    time.sleep(1.0)
    window = wait_until(10, window_id)
    check(window is not None and run.app.poll() is None, "연결이 실패해도 창이 연결 안내 화면으로 살아 있다")
    if window is not None:
        send_close_request(window)
        app_exit = wait_until(WINDOW_CLOSE_DEADLINE, lambda: run.launcher.poll() is not None)
        check(app_exit is not None, "연결 안내 창을 닫으면 앱이 정상 종료한다")
    else:
        run.app.kill()


def scenario_default_build_sends_no_update_request(bus):
    quiet_site = HttpSite(lambda _path, _ua, _headers: (200, "text/html; charset=utf-8", f"<!doctype html><html><head><title>{WINDOW_TITLE}</title></head><body>quiet</body></html>"))
    trace_path = RUNS / "silent" / "app-trace.txt"
    trace_path.parent.mkdir(parents=True)
    run = Run("silent-run", bus, quiet_site.url("/"), app_trace=trace_path)
    say(f"무음 시험: 앱 pid={run.app.pid}, 원격 포트={quiet_site.port}")
    wait_until(PAGE_TIMEOUT, lambda: any(path == "/" for path, _ in quiet_site.snapshot()))
    time.sleep(UPDATE_SILENCE_SECONDS)
    os.kill(run.app.pid, signal.SIGTERM)
    wait_until(WINDOW_CLOSE_DEADLINE, lambda: run.launcher.poll() is not None)
    connects = inet_connects(trace_path.read_text(errors="replace"))
    strangers = [target for target in connects if target not in {("127.0.0.1", quiet_site.port), ("::1", quiet_site.port)}]
    check(any(target == ("127.0.0.1", quiet_site.port) for target in connects), f"앱 프로세스 트리의 연결을 strace가 봤다 (원격 포트 연결 {sum(1 for target in connects if target[1] == quiet_site.port)}건)")
    check(not strangers, f"기본 설정 앱은 원격 앱 주소 밖으로 연결하지 않는다. 갱신 확인도 없다 (시도 {strangers})")
