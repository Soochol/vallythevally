#!/usr/bin/env python3
import base64
import ctypes
import ctypes.util
import hashlib
import json
import os
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "desktop" / "src-tauri" / "target" / "debug" / "tikk-desktop"
CONF = ROOT / "desktop" / "src-tauri" / "tauri.conf.json"
RUNS = ROOT / "target" / "desktop-smoke"
WINDOW_TITLE = "tikk"
PAGE_TIMEOUT = 30.0
WINDOW_CLOSE_DEADLINE = 25.0
SECOND_LAUNCH_DEADLINE = 15.0
UPDATE_SILENCE_SECONDS = 8.0
CONNECT_LINE = re.compile(r'connect\(\d+, \{sa_family=(AF_INET6?), sin6?_port=htons\((\d+)\), (?:sin_addr=inet_addr\(|sin6_addr=inet_pton\(AF_INET6, )"([^"]+)"')

failures = []
cleanup_processes = []
cleanup_servers = []


def say(message):
    print(f"smoke: {message}", flush=True)


def check(condition, message):
    if condition:
        say(f"통과: {message}")
    else:
        failures.append(message)
        say(f"실패: {message}")
    return condition


def fatal(message):
    say(f"중단: {message}")
    finish()
    sys.exit(1)


def app_version():
    return json.loads(CONF.read_text(encoding="utf-8"))["version"]


def children_of(pid):
    found = []
    for task in Path(f"/proc/{pid}/task").glob("*"):
        try:
            found += [int(child) for child in (task / "children").read_text().split()]
        except OSError:
            pass
    return found


def exe_name(pid):
    try:
        return os.path.basename(os.readlink(f"/proc/{pid}/exe"))
    except OSError:
        return None


def is_gone(pid):
    try:
        for line in Path(f"/proc/{pid}/status").read_text().splitlines():
            if line.startswith("State:"):
                return "Z" in line.split()[1]
    except OSError:
        return True
    return False


def wait_until(deadline_seconds, condition, pause=0.05):
    deadline = time.monotonic() + deadline_seconds
    while time.monotonic() < deadline:
        value = condition()
        if value:
            return value
        time.sleep(pause)
    return None


def unused_loopback_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class HttpSite:
    def __init__(self, handler_fn, post_handler_fn=None):
        self.requests = []
        self.lock = threading.Lock()
        site = self

        class Handler(BaseHTTPRequestHandler):
            def send_reply(self, reply):
                if len(reply) == 3:
                    status, content_type, body = reply
                    extra_headers = []
                else:
                    status, content_type, body, extra_headers = reply
                data = body.encode("utf-8") if isinstance(body, str) else body
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                for name, value in extra_headers:
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                user_agent = self.headers.get("User-Agent", "")
                with site.lock:
                    site.requests.append(("GET", self.path, user_agent, self.headers.get("Cookie", "")))
                self.send_reply(handler_fn(self.path, user_agent, self.headers))

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length) if length > 0 else b""
                user_agent = self.headers.get("User-Agent", "")
                with site.lock:
                    site.requests.append(("POST", self.path, user_agent, self.headers.get("Cookie", "")))
                if post_handler_fn is None:
                    self.send_reply((405, "text/plain; charset=utf-8", "method not allowed"))
                else:
                    self.send_reply(post_handler_fn(self.path, self.headers, body))

            def log_message(self, *arguments):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        cleanup_servers.append(self.server)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def url(self, path="/"):
        return f"http://127.0.0.1:{self.port}{path}"

    def snapshot(self):
        with self.lock:
            return [(path, ua) for method, path, ua, _cookie in self.requests if method == "GET"]


class ProcessId:
    def __init__(self, pid):
        self.pid = pid

    def poll(self):
        return None if not is_gone(self.pid) else 0

    def kill(self):
        try:
            os.kill(self.pid, signal.SIGKILL)
        except OSError:
            pass


def install_fake_opener(directory):
    bin_dir = directory / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    log_file = directory / "opened-urls.log"
    script = bin_dir / "xdg-open"
    script.write_text(f"#!/bin/sh\nprintf '%s\\n' \"$1\" >> '{log_file}'\n", encoding="utf-8")
    script.chmod(script.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return bin_dir, log_file


class Run:
    def __init__(self, name, bus_address, app_url, vault_url=None, app_trace=None, extra_env=None):
        self.name = name
        self.directory = RUNS / name
        self.data_home = self.directory / "xdg-data"
        self.data_home.mkdir(parents=True)
        self.opener_bin, self.opened_log = install_fake_opener(self.directory)
        self.log_path = self.directory / "app.log"
        self.bus_address = bus_address
        self.app_url = app_url
        self.vault_url = vault_url
        self.app_trace = app_trace
        self.extra_env = extra_env or {}
        self.launcher = self.launch()
        self.app = self.launcher
        if app_trace is not None:
            app_pid = wait_until(30, lambda: next((child for child in children_of(self.launcher.pid) if exe_name(child) == APP.name), None))
            if app_pid is None:
                fatal(f"{self.name}: strace 아래에서 앱이 뜨지 않았습니다\n{self.log_text()[-3000:]}")
            self.app = ProcessId(app_pid)
            cleanup_processes.append(self.app)

    def environment(self):
        environment = {key: value for key, value in os.environ.items() if not key.startswith(("VALLY_", "TIKK_", "KIWOOM_", "KIS_", "OPENDART", "WAYLAND_"))}
        environment["PATH"] = f"{self.opener_bin}:{environment.get('PATH', '')}"
        environment["TIKK_DESKTOP_APP_URL"] = self.app_url
        if self.vault_url:
            environment["TIKK_DESKTOP_VAULT_URL"] = self.vault_url
        environment.update(self.extra_env)
        environment["XDG_DATA_HOME"] = str(self.data_home)
        environment["DBUS_SESSION_BUS_ADDRESS"] = self.bus_address
        environment["GDK_BACKEND"] = "x11"
        return environment

    def launch(self):
        log = open(self.log_path, "ab")
        command = [str(APP)]
        if self.app_trace is not None:
            command = ["strace", "-f", "-qq", "-e", "trace=connect", "-o", str(self.app_trace), "--", *command]
        process = subprocess.Popen(command, env=self.environment(), stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        cleanup_processes.append(process)
        return process

    def opened_urls(self):
        if not self.opened_log.exists():
            return []
        return [line.strip() for line in self.opened_log.read_text(encoding="utf-8", errors="replace").splitlines() if line.strip()]

    def log_text(self):
        return self.log_path.read_text(errors="replace")


def start_session_bus():
    address = f"unix:abstract=tikk-smoke-{os.getpid()}"
    configuration = RUNS / "bus.conf"
    configuration.write_text(
        '<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">\n'
        f"<busconfig><type>session</type><listen>{address}</listen><auth>EXTERNAL</auth>"
        '<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n'
    )
    bus = subprocess.Popen(["dbus-daemon", f"--config-file={configuration}", "--nofork"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    cleanup_processes.append(bus)
    time.sleep(0.5)
    if bus.poll() is not None:
        fatal("dbus-daemon을 띄우지 못했습니다")
    return address


def send_close_request(window_id):
    x11 = ctypes.CDLL(ctypes.util.find_library("X11"))

    class ClientMessage(ctypes.Structure):
        _fields_ = [
            ("type", ctypes.c_int),
            ("serial", ctypes.c_ulong),
            ("send_event", ctypes.c_int),
            ("display", ctypes.c_void_p),
            ("window", ctypes.c_ulong),
            ("message_type", ctypes.c_ulong),
            ("format", ctypes.c_int),
            ("data", ctypes.c_long * 5),
        ]

    class Event(ctypes.Union):
        _fields_ = [("client", ClientMessage), ("padding", ctypes.c_long * 24)]

    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x11.XInternAtom.restype = ctypes.c_ulong
    x11.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
    x11.XSendEvent.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.c_void_p]
    x11.XFlush.argtypes = [ctypes.c_void_p]
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    display = x11.XOpenDisplay(None)
    if not display:
        return False
    event = Event()
    event.client.type = 33
    event.client.window = window_id
    event.client.message_type = x11.XInternAtom(display, b"WM_PROTOCOLS", 0)
    event.client.format = 32
    event.client.data[0] = x11.XInternAtom(display, b"WM_DELETE_WINDOW", 0)
    event.client.data[1] = 0
    sent = x11.XSendEvent(display, window_id, 0, 0, ctypes.byref(event))
    x11.XFlush(display)
    x11.XCloseDisplay(display)
    return bool(sent)


def send_click(window_id):
    x11 = ctypes.CDLL(ctypes.util.find_library("X11"))
    xtst = ctypes.CDLL(ctypes.util.find_library("Xtst"))

    class WindowAttributes(ctypes.Structure):
        _fields_ = [
            ("x", ctypes.c_int),
            ("y", ctypes.c_int),
            ("width", ctypes.c_int),
            ("height", ctypes.c_int),
            ("padding", ctypes.c_byte * 128),
        ]

    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x11.XGetWindowAttributes.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_void_p]
    x11.XTranslateCoordinates.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_int, ctypes.c_int,
        ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_ulong),
    ]
    x11.XDefaultRootWindow.restype = ctypes.c_ulong
    x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
    x11.XRaiseWindow.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    x11.XFlush.argtypes = [ctypes.c_void_p]
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
    xtst.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
    display = x11.XOpenDisplay(None)
    if not display:
        return False
    attrs = WindowAttributes()
    if not x11.XGetWindowAttributes(display, window_id, ctypes.byref(attrs)):
        x11.XCloseDisplay(display)
        return False
    root = x11.XDefaultRootWindow(display)
    dest_x, dest_y, child = ctypes.c_int(), ctypes.c_int(), ctypes.c_ulong()
    x11.XRaiseWindow(display, window_id)
    x11.XTranslateCoordinates(display, window_id, root, max(10, attrs.width // 2), max(10, attrs.height // 2), ctypes.byref(dest_x), ctypes.byref(dest_y), ctypes.byref(child))
    xtst.XTestFakeMotionEvent(display, -1, dest_x.value, dest_y.value, 0)
    xtst.XTestFakeButtonEvent(display, 1, 1, 0)
    xtst.XTestFakeButtonEvent(display, 1, 0, 0)
    x11.XFlush(display)
    x11.XCloseDisplay(display)
    return True


def window_id():
    tree = subprocess.run(["xwininfo", "-root", "-tree"], capture_output=True, text=True).stdout
    for line in tree.splitlines():
        match = re.match(rf'\s*(0x[0-9a-f]+) "{re.escape(WINDOW_TITLE)}":', line)
        if match:
            return int(match.group(1), 16)
    return None


def inet_connects(trace_text):
    return [(found.group(3), int(found.group(2))) for line in trace_text.splitlines() if (found := CONNECT_LINE.search(line))]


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
          frame.contentWindow.postMessage({{ type: "engine_hello", id: 2, version: 2, place: "app" }}, vaultOrigin);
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


def finish():
    for server in cleanup_servers:
        try:
            server.shutdown()
            server.server_close()
        except OSError:
            pass
    for process in reversed(cleanup_processes):
        try:
            if process.poll() is None:
                process.kill()
        except OSError:
            pass


def main():
    if not APP.is_file():
        sys.exit(f"smoke: 준비가 안 됐습니다: {APP}\n  python3 desktop/scripts/cargo.py build")
    if not os.environ.get("DISPLAY"):
        sys.exit("smoke: DISPLAY가 없습니다. xvfb-run -a 아래에서 실행합니다")
    if shutil.which("strace") is None or shutil.which("xwininfo") is None or shutil.which("dbus-daemon") is None:
        sys.exit("smoke: strace, xwininfo, dbus-daemon이 필요합니다")
    subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
    shutil.rmtree(RUNS, ignore_errors=True)
    RUNS.mkdir(parents=True)
    bus = start_session_bus()
    try:
        scenario_remote_window_guards_and_user_agent(bus)
        scenario_login_handoff(bus)
        scenario_kis_bridge_and_shell_info(bus)
        scenario_vault_engine_and_reload(bus)
        scenario_unreachable_server_keeps_guide_open(bus)
        scenario_default_build_sends_no_update_request(bus)
    finally:
        finish()
    if failures:
        say(f"실패 {len(failures)}건: {failures}")
        sys.exit(1)
    say("모두 통과")


if __name__ == "__main__":
    main()
