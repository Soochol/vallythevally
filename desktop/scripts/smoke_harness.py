import json
import os
import re
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "desktop" / "src-tauri" / "target" / "debug" / "tikk-desktop"
CONF = ROOT / "desktop" / "src-tauri" / "tauri.conf.json"
RUNS = ROOT / "target" / "desktop-smoke"
WINDOW_TITLE = "retrading"
PAGE_TIMEOUT = 30.0
WINDOW_CLOSE_DEADLINE = 25.0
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


def inet_connects(trace_text):
    return [(found.group(3), int(found.group(2))) for line in trace_text.splitlines() if (found := CONNECT_LINE.search(line))]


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
