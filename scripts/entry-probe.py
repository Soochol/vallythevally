#!/usr/bin/env python3
import argparse
import base64
import hashlib
import http.client
import json
import math
import os
import re
import socket
import ssl
import struct
import sys
import time
from urllib.parse import quote, urlsplit


TICKET_ENV = "ENTRY_PROBE_RT_TICKET"
REQUEST_PATH = "/api/server-mode"
TRACE_PATH = "/cdn-cgi/trace"
USER_AGENT = "entry-probe/1"
LOOPBACK_HOSTS = ("127.0.0.1", "::1", "localhost")
MAX_REQUESTS = 1000
MAX_CONNECTS = 50
MIN_INTERVAL = 0.05
MIN_WS_INTERVAL = 0.5
FULL_DAY_SECONDS = 86400
MAX_CONSECUTIVE_FAILURES = 5
REQUEST_P50_LIMIT_MS = 20
REQUEST_P99_LIMIT_MS = 60
CONNECT_P50_LIMIT_MS = 100
QUOTE_ADDED_LIMIT_MS = 20
PASS, FAIL, UNMEASURED = "pass", "fail", "unmeasured"
EXIT_CODES = {PASS: 0, FAIL: 1, UNMEASURED: 3}
WS_ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
OP_CLOSE, OP_PING, OP_PONG = 0x8, 0x9, 0xA
NOT_JUDGED = ("주문 e2e(direct-measure)", "인증서 넷 발급", "방패 켜기·끄기 각 1분 안", "수집 빈틈 0")


class HandshakeRefused(Exception):
    def __init__(self, status):
        super().__init__(f"WebSocket 연결 거절: HTTP {status}")
        self.status = status


class Dropped(Exception):
    pass


def percentile(samples, percent):
    ordered = sorted(samples)
    return ordered[max(0, math.ceil(percent * len(ordered) / 100) - 1)]


def summarize(samples):
    if not samples:
        return None
    return {"count": len(samples), "p50Ms": round(percentile(samples, 50), 2), "p99Ms": round(percentile(samples, 99), 2), "maxMs": round(max(samples), 2)}


def open_connection(base, timeout):
    parts = urlsplit(base)
    kind = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    return kind(parts.hostname, parts.port, timeout=timeout)


def fetch(connection, path):
    connection.request("GET", path, headers={"user-agent": USER_AGENT})
    response = connection.getresponse()
    body = response.read()
    return response.status, response.headers, body


def read_route(base, timeout):
    connection = open_connection(base, timeout)
    try:
        connection.connect()
        family = "ipv6" if connection.sock.family == socket.AF_INET6 else "ipv4"
        status, headers, body = fetch(connection, TRACE_PATH)
    except (OSError, http.client.HTTPException) as error:
        return {"colo": None, "cloudflare": None, "family": None, "error": type(error).__name__}
    finally:
        connection.close()
    lines = body.decode("utf-8", "replace").splitlines() if status == 200 else []
    colo = next((line[len("colo="):] for line in lines if line.startswith("colo=")), None)
    return {"colo": colo, "cloudflare": colo is not None or headers.get("cf-ray") is not None, "family": family, "error": None}


def sample_loop(count, interval, attempt, sleep):
    samples, failures, consecutive = [], {}, 0
    for index in range(count):
        if index:
            sleep(interval)
        status, elapsed = None, 0.0
        try:
            status, elapsed = attempt()
            reason = None if status == 200 else f"HTTP {status}"
        except (OSError, http.client.HTTPException) as error:
            reason = type(error).__name__
        if reason is None:
            samples.append(elapsed)
            consecutive = 0
            continue
        failures[reason] = failures.get(reason, 0) + 1
        consecutive += 1
        if status == 429 or consecutive >= MAX_CONSECUTIVE_FAILURES:
            break
    return {"latency": summarize(samples), "failures": failures}


def measure_requests(base, count, interval, timeout, clock=time.monotonic, sleep=time.sleep):
    connection = open_connection(base, timeout)

    def timed():
        try:
            if connection.sock is None:
                connection.connect()
                fetch(connection, REQUEST_PATH)
            if connection.sock is None:
                connection.connect()
            started = clock()
            status = fetch(connection, REQUEST_PATH)[0]
            return status, (clock() - started) * 1000
        except (OSError, http.client.HTTPException):
            connection.close()
            raise

    try:
        return sample_loop(count, interval, timed, sleep)
    finally:
        connection.close()


def measure_connects(base, count, interval, timeout, clock=time.monotonic, sleep=time.sleep):
    def timed():
        connection = open_connection(base, timeout)
        try:
            started = clock()
            connection.connect()
            status = fetch(connection, REQUEST_PATH)[0]
            return status, (clock() - started) * 1000
        finally:
            connection.close()

    return sample_loop(count, interval, timed, sleep)


class FeedSocket:
    def __init__(self, url, ticket, timeout):
        parts = urlsplit(url)
        secure = parts.scheme == "wss"
        port = parts.port or (443 if secure else 80)
        self.buffer = b""
        self.sock = socket.create_connection((parts.hostname, port), timeout=timeout)
        try:
            if secure:
                self.sock = ssl.create_default_context().wrap_socket(self.sock, server_hostname=parts.hostname)
            self.handshake(parts, ticket)
        except BaseException:
            self.sock.close()
            raise

    def handshake(self, parts, ticket):
        key = base64.b64encode(os.urandom(16)).decode()
        lines = [
            f"GET {parts.path or '/'}?ticket={quote(ticket, safe='')} HTTP/1.1",
            f"Host: {parts.netloc}",
            f"User-Agent: {USER_AGENT}",
            "Upgrade: websocket",
            "Connection: Upgrade",
            f"Sec-WebSocket-Key: {key}",
            "Sec-WebSocket-Version: 13",
            "",
            "",
        ]
        self.sock.sendall("\r\n".join(lines).encode())
        while b"\r\n\r\n" not in self.buffer:
            self.fill()
        head, self.buffer = self.buffer.split(b"\r\n\r\n", 1)
        status_line, *header_lines = head.decode("latin-1").split("\r\n")
        answered = re.match(r"HTTP/[0-9.]+ ([0-9]{3})(?: |$)", status_line)
        if answered is None:
            raise Dropped("WebSocket 응답이 HTTP가 아님")
        status = int(answered[1])
        if status != 101:
            raise HandshakeRefused(status)
        headers = {name.strip().lower(): value.strip() for name, _, value in (line.partition(":") for line in header_lines)}
        expected = base64.b64encode(hashlib.sha1((key + WS_ACCEPT_GUID).encode()).digest()).decode()
        if headers.get("sec-websocket-accept") != expected:
            raise Dropped("Sec-WebSocket-Accept 불일치")

    def fill(self):
        chunk = self.sock.recv(65536)
        if not chunk:
            raise Dropped("서버가 연결을 닫음")
        self.buffer += chunk

    def take(self, length):
        while len(self.buffer) < length:
            self.fill()
        taken, self.buffer = self.buffer[:length], self.buffer[length:]
        return taken

    def receive(self):
        first, second = self.take(2)
        length = second & 0x7F
        if length == 126:
            length = struct.unpack("!H", self.take(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", self.take(8))[0]
        return first & 0x0F, self.take(length)

    def send(self, opcode, payload):
        mask = os.urandom(4)
        masked = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))
        self.sock.sendall(bytes([0x80 | opcode, 0x80 | len(payload)]) + mask + masked)

    def round_trip(self, payload):
        self.send(OP_PING, payload)
        while True:
            opcode, received = self.receive()
            if opcode == OP_PONG and received == payload:
                return
            if opcode == OP_PING:
                self.send(OP_PONG, received)
            if opcode == OP_CLOSE:
                code = struct.unpack("!H", received[:2])[0] if len(received) >= 2 else None
                raise Dropped(f"서버 종료 코드 {code}")

    def close(self):
        self.sock.close()


def drop_reason(error):
    return str(error) if isinstance(error, Dropped) else type(error).__name__


def measure_websocket(url, ticket, seconds, interval, timeout, clock=time.monotonic, sleep=time.sleep):
    result = {"latency": None, "seconds": 0, "drops": 0, "reason": None, "refused": None}
    try:
        feed = FeedSocket(url, ticket, timeout)
    except HandshakeRefused as error:
        return {**result, "refused": error.status, "reason": str(error)}
    except (OSError, Dropped) as error:
        return {**result, "drops": 1, "reason": drop_reason(error)}
    samples = []
    started = clock()
    try:
        sequence = 0
        while True:
            sent = clock()
            feed.round_trip(struct.pack("!Q", sequence))
            samples.append((clock() - sent) * 1000)
            sequence += 1
            remaining = seconds - (clock() - started)
            if remaining <= 0:
                break
            sleep(min(interval, remaining))
    except (OSError, Dropped) as error:
        result["drops"] = 1
        result["reason"] = drop_reason(error)
    finally:
        feed.close()
    return {**result, "latency": summarize(samples), "seconds": round(clock() - started, 1)}


def check(name, limit, value, verdict, note):
    return {"name": name, "limit": limit, "value": value, "verdict": verdict, "note": note}


def latency_check(name, measured, field, limit):
    latency, failures = measured["latency"], measured["failures"]
    value = latency[field] if latency else None
    failed = ", ".join(f"{reason} {count}건" for reason, count in failures.items())
    note = f"실패: {failed}" if failed else f"표본 {latency['count']}개"
    passed = latency is not None and not failures and value <= limit
    return check(name, f"≤ {limit}ms", value, PASS if passed else FAIL, note)


def websocket_checks(websocket):
    added_name, drop_name = "시세 추가 지연(왕복 p50의 절반)", "WebSocket 끊김(24시간)"
    added_limit, drop_limit = f"≤ {QUOTE_ADDED_LIMIT_MS}ms", "0건"
    if websocket is None or websocket["refused"] in (401, 403):
        note = f"{TICKET_ENV} 없음" if websocket is None else f"티켓 거절(HTTP {websocket['refused']})"
        return [check(added_name, added_limit, None, UNMEASURED, note), check(drop_name, drop_limit, None, UNMEASURED, note)]
    if websocket["refused"] is not None:
        return [check(added_name, added_limit, None, FAIL, websocket["reason"]), check(drop_name, drop_limit, None, FAIL, websocket["reason"])]
    latency = websocket["latency"]
    added = round(latency["p50Ms"] / 2, 2) if latency else None
    added_verdict = PASS if added is not None and added <= QUOTE_ADDED_LIMIT_MS else FAIL
    added_note = f"표본 {latency['count']}개" if latency else websocket["reason"]
    if websocket["drops"]:
        drop_verdict, drop_note = FAIL, websocket["reason"]
    else:
        drop_verdict = PASS if websocket["seconds"] >= FULL_DAY_SECONDS else UNMEASURED
        drop_note = f"{websocket['seconds']}초 동안 잼"
    return [check(added_name, added_limit, added, added_verdict, added_note), check(drop_name, drop_limit, websocket["drops"], drop_verdict, drop_note)]


def judge(requests, connects, websocket):
    return [
        latency_check("요청 p50", requests, "p50Ms", REQUEST_P50_LIMIT_MS),
        latency_check("요청 p99", requests, "p99Ms", REQUEST_P99_LIMIT_MS),
        latency_check("새 연결 p50", connects, "p50Ms", CONNECT_P50_LIMIT_MS),
        *websocket_checks(websocket),
    ]


def overall(checks):
    verdicts = {item["verdict"] for item in checks}
    return FAIL if FAIL in verdicts else UNMEASURED if UNMEASURED in verdicts else PASS


def render(report):
    route = report["route"]
    if route["error"]:
        path = f"확인 실패({route['error']})"
    elif route["cloudflare"]:
        path = f"Cloudflare {route['colo'] or '거점 미상'} ({route['family']})"
    else:
        path = f"직접 ({route['family']})"
    lines = [f"대상 {report['base']}  회선 {report['label'] or '-'}  시각 {report['at']}", f"경유지: {path}"]
    for title, key in (("요청(연결 유지)", "requests"), ("새 연결", "connects"), ("WebSocket 왕복", "websocket")):
        measured = report[key]
        latency = measured and measured["latency"]
        text = f"p50 {latency['p50Ms']}ms  p99 {latency['p99Ms']}ms  최대 {latency['maxMs']}ms  표본 {latency['count']}" if latency else "표본 없음"
        lines.append(f"{title}: {text}")
    lines.append("")
    for item in report["checks"]:
        value = "-" if item["value"] is None else item["value"]
        lines.append(f"[{item['verdict']}] {item['name']} {item['limit']}: {value}  ({item['note']})")
    lines.append(f"판정: {report['verdict']}")
    lines.append("이 스크립트가 판정하지 않는 통과선: " + ", ".join(NOT_JUDGED))
    return "\n".join(lines)


def bounded(kind, low, high):
    def parse(text):
        value = kind(text)
        if not low <= value <= high:
            raise argparse.ArgumentTypeError(f"{low} 이상 {high} 이하만 받습니다")
        return value

    return parse


def parse_arguments(argv):
    parser = argparse.ArgumentParser(
        description="공개 입구의 경유지·요청 지연·새 연결·WebSocket 왕복을 재고 1단계 통과선을 판정한다.",
        epilog=f"WebSocket 왕복은 환경 변수 {TICKET_ENV}에 rt 입장권(60초 유효, 연결할 때만 검사)을 넣으면 잰다. 종료 코드: 0 통과, 1 실패, 2 사용법 오류, 3 못 잰 항목 있음.",
    )
    parser.add_argument("--base", default="https://tikk.trading")
    parser.add_argument("--ws-url", help="기본: wss://rt.<base 호스트>/v1/feed")
    parser.add_argument("--label", help="회선 이름(예: KT 유선)")
    parser.add_argument("--requests", type=bounded(int, 1, MAX_REQUESTS), default=100)
    parser.add_argument("--connects", type=bounded(int, 1, MAX_CONNECTS), default=10)
    parser.add_argument("--interval", type=bounded(float, MIN_INTERVAL, 60.0), default=0.1)
    parser.add_argument("--ws-seconds", type=bounded(float, 0.0, float(FULL_DAY_SECONDS)), default=30.0)
    parser.add_argument("--ws-interval", type=bounded(float, MIN_WS_INTERVAL, 60.0), default=1.0)
    parser.add_argument("--timeout", type=bounded(float, 0.1, 60.0), default=10.0)
    parser.add_argument("--json", action="store_true")
    arguments = parser.parse_args(argv)
    base = urlsplit(arguments.base)
    if base.scheme not in ("http", "https") or not base.hostname:
        parser.error("--base는 http(s) 주소여야 합니다")
    if arguments.ws_url is None:
        arguments.ws_url = f"wss://rt.{base.netloc}/v1/feed"
    feed = urlsplit(arguments.ws_url)
    if feed.scheme != "wss" and not (feed.scheme == "ws" and feed.hostname in LOOPBACK_HOSTS):
        parser.error("--ws-url은 wss 주소여야 합니다(루프백만 ws 허용)")
    if feed.query:
        parser.error(f"--ws-url에 입장권을 넣지 말고 {TICKET_ENV}를 씁니다")
    return arguments


def main(argv=None, environ=os.environ, output=sys.stdout):
    arguments = parse_arguments(argv)
    ticket = environ.get(TICKET_ENV, "").strip()
    at = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    websocket = measure_websocket(arguments.ws_url, ticket, arguments.ws_seconds, arguments.ws_interval, arguments.timeout) if ticket else None
    route = read_route(arguments.base, arguments.timeout)
    requests = measure_requests(arguments.base, arguments.requests, arguments.interval, arguments.timeout)
    connects = measure_connects(arguments.base, arguments.connects, arguments.interval, arguments.timeout)
    checks = judge(requests, connects, websocket)
    report = {"base": arguments.base, "label": arguments.label, "at": at, "route": route, "requests": requests, "connects": connects, "websocket": websocket, "checks": checks, "verdict": overall(checks)}
    print(json.dumps(report, ensure_ascii=False, indent=2) if arguments.json else render(report), file=output)
    return EXIT_CODES[report["verdict"]]


if __name__ == "__main__":
    sys.exit(main())
