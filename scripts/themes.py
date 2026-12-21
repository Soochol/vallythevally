import argparse
import copy
from dataclasses import dataclass
import json
import os
import re
import sys
import time
from urllib import error, parse, request
import uuid


DEFAULT_URL = "http://127.0.0.1:8790"
WORKSPACE_PATH = "/internal/v1/heatmap/workspace"
SYMBOLS_PATH = "/internal/v1/symbols"
LEGACY_THEMES_PATH = "/api/heatmap/themes"
LEGACY_SYMBOLS_PATH = "/api/symbols"
CONFLICT_NOTICE = "더 새 편집이 이미 저장돼 있습니다"
CATALOG_PATH = "/internal/v1/heatmap/catalog"
CATALOG_TOKEN_ENV = "TIKK_API_CATALOG_TOKEN"
MAX_ATTEMPTS = 3
STOCK_CODE = re.compile(r"^[0-9A-Z]{6}$")
INDEX_PREFIX = "IDX:"
CANDIDATES_SHOWN = 8
REASON_KEYS = frozenset(("theme", "symbol", "reason", "source"))
REASON_SOURCE_KEYS = frozenset(("name", "url"))


class Refused(Exception):
    pass


class Unreachable(Exception):
    pass


class Stale(Exception):
    pass


@dataclass(frozen=True)
class Stock:
    code: str
    name: str

    def label(self):
        return f"{self.name}({self.code})" if self.name != self.code else self.code


@dataclass(frozen=True)
class ThemeChange:
    name: str
    plus: tuple[str, ...]
    minus: tuple[str, ...]
    moved: bool

    def to_dict(self):
        return {
            "name": self.name,
            "plus": list(self.plus),
            "minus": list(self.minus),
            "moved": self.moved,
        }


@dataclass(frozen=True)
class CatalogDiff:
    added: tuple[dict, ...]
    removed: tuple[dict, ...]
    changed: tuple[ThemeChange, ...]
    reordered: bool
    total_themes: int
    total_symbols: int

    @property
    def has_changes(self):
        return bool(self.added or self.removed or self.changed or self.reordered)

    def to_dict(self):
        return {
            "added": [theme["name"] for theme in self.added],
            "removed": [theme["name"] for theme in self.removed],
            "changed": [change.to_dict() for change in self.changed],
            "reordered": self.reordered,
        }

    def lines(self, source_themes):
        if not self.has_changes:
            return []
        result = [
            f"+ 추가 {len(self.added)} · - 삭제 {len(self.removed)} · ~ 변경 {len(self.changed)} (총 {self.total_themes}테마, 종목 {self.total_symbols}개)"
        ]
        for theme in self.added:
            result.append(f"+ {theme['name']} (종목 {len(theme['symbols'])}개)")
        for theme in self.removed:
            result.append(f"- {theme['name']} (종목 {len(theme['symbols'])}개)")
        for change in self.changed:
            result.append(f"~ {change.name}")
            for code in change.plus:
                result.append(f"  + {code}")
            for code in change.minus:
                result.append(f"  - {code}")
            if change.moved:
                result.append("  ~ 순서 변경")
        if self.reordered:
            result.append("~ 테마 순서: " + " · ".join(theme["name"] for theme in source_themes))
        return result


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


HTTP_OPENER = request.build_opener(NoRedirect)


class Server:
    symbols_path: str
    missing = False

    def __init__(self, base_url, bearer_token=None):
        self.base_url = base_url.rstrip("/")
        self.bearer_token = bearer_token

    def call(self, method, path, body=None):
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
        headers = {"Content-Type": "application/json"} if body is not None else {}
        if self.bearer_token is not None:
            headers["Authorization"] = f"Bearer {self.bearer_token}"
        req = request.Request(self.base_url + path, data=data, method=method, headers=headers)
        try:
            with HTTP_OPENER.open(req, timeout=30) as response:
                return response.status, json.loads(response.read() or b"null")
        except error.HTTPError as failure:
            with failure:
                raw = failure.read()
            try:
                return failure.code, json.loads(raw)
            except ValueError:
                return failure.code, {"error": {"code": "unknown", "message": raw.decode(errors="replace")}}
        except (error.URLError, OSError) as failure:
            raise Unreachable(f"서버 {self.base_url}에 닿지 못했습니다: {failure}") from failure

    def catalog(self):
        status, body = self.call("GET", CATALOG_PATH)
        if status != 200:
            raise Refused(f"카탈로그를 읽지 못했습니다({status}): {message_of(body)}")
        return body

    def publish_catalog(self, payload):
        status, body = self.call("PUT", CATALOG_PATH, payload)
        if status == 409:
            raise Stale(message_of(body))
        if status != 200:
            raise Refused(f"카탈로그를 게시하지 못했습니다({status}): {message_of(body)}")
        return body

    def symbol(self, code):
        status, body = self.call("GET", f"{self.symbols_path}/{parse.quote(code)}")
        if status == 200:
            return body
        if code_of(body) == "unknown_symbol":
            return None
        raise Refused(f"종목을 찾지 못했습니다({status}): {message_of(body)}")

    def search(self, query):
        status, body = self.call("GET", f"{self.symbols_path}?{parse.urlencode({'q': query})}")
        if status != 200:
            raise Refused(f"종목을 찾지 못했습니다({status}): {message_of(body)}")
        return body


class Workspace(Server):
    symbols_path = SYMBOLS_PATH

    def __init__(self, base_url, bearer_token):
        super().__init__(base_url, bearer_token)
        self.read_version = 0

    def themes(self):
        status, body = self.call("GET", WORKSPACE_PATH)
        self.missing = status == 404 and code_of(body) == "document_not_found"
        if self.missing:
            self.read_version = 0
            return {"themes": [], "revision": 0}
        if status != 200:
            raise Refused(f"테마를 읽지 못했습니다({status}): {message_of(body)}")
        self.read_version = body["version"]
        if body.get("deleted") or body.get("body") is None:
            self.missing = True
            return {"themes": [], "revision": 0}
        return body["body"]

    def save(self, document):
        status, body = self.call("PUT", WORKSPACE_PATH, {"readVersion": self.read_version, "body": document})
        if status == 409:
            raise Stale(CONFLICT_NOTICE)
        if status != 200:
            raise Refused(f"서버가 거절했습니다({status}): {message_of(body)}")
        return body["body"]


class LegacyServer(Server):
    symbols_path = LEGACY_SYMBOLS_PATH

    def themes(self):
        status, body = self.call("GET", LEGACY_THEMES_PATH)
        if status != 200:
            raise Refused(f"테마를 읽지 못했습니다({status}): {message_of(body)}")
        return body

    def save(self, document):
        status, body = self.call("PUT", LEGACY_THEMES_PATH, document)
        if status == 409:
            raise Stale(message_of(body))
        if status != 200:
            raise Refused(f"서버가 거절했습니다({status}): {message_of(body)}")
        return body


def require_catalog_token():
    token = os.environ.get(CATALOG_TOKEN_ENV, "").strip()
    if not token:
        raise Refused(f"환경 변수 {CATALOG_TOKEN_ENV}이 비어 있습니다")
    if not (token.isascii() and token.isprintable()) or " " in token:
        raise Refused(f"환경 변수 {CATALOG_TOKEN_ENV}의 값에 공백이나 쓸 수 없는 글자가 있습니다")
    return token


def code_of(body):
    if not isinstance(body, dict):
        return None
    nested = body.get("error")
    return nested.get("code") if isinstance(nested, dict) else body.get("code")


def message_of(body):
    if isinstance(body, dict):
        if isinstance(body.get("error"), dict):
            return body["error"].get("message", "")
        if isinstance(body.get("message"), str):
            return body["message"]
        if isinstance(body.get("code"), str):
            return body["code"]
    return json.dumps(body, ensure_ascii=False)


def stock_label(stock_names, code):
    name = stock_names.get(code)
    return f"{name}({code})" if name else code


def theme_named(document, name):
    for theme in document["themes"]:
        if theme["name"] == name:
            return theme
    names = ", ".join(theme["name"] for theme in document["themes"]) or "없음"
    raise Refused(f"없는 테마입니다: {name}. 있는 테마: {names}")


def index_of(document, name):
    return document["themes"].index(theme_named(document, name))


def placed_index(document, before, after, first):
    if before is not None:
        return index_of(document, before)
    if after is not None:
        return index_of(document, after) + 1
    if first:
        return 0
    return len(document["themes"])


class Resolver:
    def __init__(self, server):
        self.server = server
        self.names = {}

    def known(self, code, name):
        self.names[code] = name
        return Stock(code, name)

    def by_code(self, code):
        info = self.server.symbol(code)
        if info is None:
            return None
        if info.get("kind") == "index":
            raise Refused(f"지수는 테마에 넣을 수 없습니다: {code}")
        return self.known(info["code"], info["name"])

    def by_name(self, query):
        found = self.server.search(query)
        if any(hit["name"] == query and hit.get("kind") == "index" for hit in found):
            raise Refused(f"지수는 테마에 넣을 수 없습니다: {query}")
        hits = [hit for hit in found if hit.get("kind") != "index"]
        exact = [hit for hit in hits if hit["name"] == query]
        if len(exact) == 1:
            return self.known(exact[0]["code"], exact[0]["name"])
        if not hits:
            raise Refused(f"맞는 종목이 없습니다: {query}")
        shown = ", ".join(f"{hit['name']}({hit['code']})" for hit in hits[:CANDIDATES_SHOWN])
        raise Refused(f"종목 하나로 정해지지 않습니다: {query}. 이름을 정확히 적거나 코드를 쓰세요. 후보: {shown}")

    def to_add(self, given):
        if given.startswith(INDEX_PREFIX):
            raise Refused(f"지수는 테마에 넣을 수 없습니다: {given}")
        if STOCK_CODE.match(given):
            stock = self.by_code(given)
            if stock is None:
                raise Refused(f"종목 목록에 없는 코드입니다: {given}")
            return stock
        return self.by_name(given)

    def to_remove(self, given, theme):
        if STOCK_CODE.match(given) and given in theme["symbols"]:
            return self.by_code(given) or self.known(given, given)
        return self.to_add(given)


def new_theme_id():
    return "t-" + uuid.uuid4().hex[:16]


def next_revision(stored):
    return max(stored + 1, int(time.time() * 1000))


def apply_create(document, args, _resolver):
    if any(theme["name"] == args.name for theme in document["themes"]):
        return [f"이미 있는 테마라 바꾸지 않았습니다: {args.name}"]
    at = placed_index(document, args.before, args.after, args.first)
    document["themes"].insert(at, {"id": new_theme_id(), "name": args.name, "symbols": []})
    return []


def apply_rename(document, args, _resolver):
    theme = theme_named(document, args.name)
    if args.new_name != args.name and any(other["name"] == args.new_name for other in document["themes"]):
        raise Refused(f"이미 있는 테마 이름입니다: {args.new_name}")
    theme["name"] = args.new_name
    return []


def apply_delete(document, args, _resolver):
    theme = theme_named(document, args.name)
    document["themes"].remove(theme)
    return []


def apply_move(document, args, _resolver):
    theme = theme_named(document, args.name)
    if args.name in (args.before, args.after):
        raise Refused("테마를 자기 자신 앞뒤로 옮길 수 없습니다")
    document["themes"].remove(theme)
    at = placed_index(document, args.before, args.after, args.first)
    document["themes"].insert(at, theme)
    return []


def apply_add(document, args, resolver):
    theme = theme_named(document, args.theme)
    notes = []
    for given in args.stocks:
        stock = resolver.to_add(given)
        if stock.code in theme["symbols"]:
            notes.append(f"이미 {theme['name']}에 있습니다: {stock.label()}")
        else:
            theme["symbols"].append(stock.code)
    return notes


def apply_remove(document, args, resolver):
    theme = theme_named(document, args.theme)
    notes = []
    for given in args.stocks:
        stock = resolver.to_remove(given, theme)
        if stock.code in theme["symbols"]:
            theme["symbols"].remove(stock.code)
        else:
            notes.append(f"{theme['name']}에 없습니다: {stock.label()}")
    return notes


def changes(before, after, names):
    lines = []
    old = {theme["id"]: theme for theme in before["themes"]}
    new = {theme["id"]: theme for theme in after["themes"]}
    for theme in after["themes"]:
        if theme["id"] not in old:
            lines.append(f"+ 테마 {theme['name']}")
    for theme in before["themes"]:
        if theme["id"] not in new:
            lines.append(f"- 테마 {theme['name']} (종목 {len(theme['symbols'])}개)")
    for theme in after["themes"]:
        previous = old.get(theme["id"])
        if previous is None:
            added, removed = theme["symbols"], []
        else:
            if previous["name"] != theme["name"]:
                lines.append(f"~ 테마 이름 {previous['name']} → {theme['name']}")
            added = [code for code in theme["symbols"] if code not in previous["symbols"]]
            removed = [code for code in previous["symbols"] if code not in theme["symbols"]]
        for code in added:
            lines.append(f"  {theme['name']}: + {stock_label(names, code)}")
        for code in removed:
            lines.append(f"  {theme['name']}: - {stock_label(names, code)}")
    kept_before = [theme["id"] for theme in before["themes"] if theme["id"] in new]
    kept_after = [theme["id"] for theme in after["themes"] if theme["id"] in old]
    if kept_before != kept_after:
        lines.append("~ 테마 순서: " + " · ".join(theme["name"] for theme in after["themes"]))
    return lines


def diff_catalog(current_themes, source_themes):
    current_by_name = {theme["name"]: theme for theme in current_themes}
    source_by_name = {theme["name"]: theme for theme in source_themes}
    added = tuple(theme for theme in source_themes if theme["name"] not in current_by_name)
    removed = tuple(theme for theme in current_themes if theme["name"] not in source_by_name)
    changed = []
    for theme in source_themes:
        previous = current_by_name.get(theme["name"])
        if previous is None:
            continue
        old_symbols = previous["symbols"]
        new_symbols = theme["symbols"]
        old_set = set(old_symbols)
        new_set = set(new_symbols)
        plus = tuple(code for code in new_symbols if code not in old_set)
        minus = tuple(code for code in old_symbols if code not in new_set)
        kept_old = [code for code in old_symbols if code in new_set]
        kept_new = [code for code in new_symbols if code in old_set]
        moved = kept_old != kept_new
        if plus or minus or moved:
            changed.append(ThemeChange(theme["name"], plus, minus, moved))
    kept_current = [theme["name"] for theme in current_themes if theme["name"] in source_by_name]
    kept_source = [theme["name"] for theme in source_themes if theme["name"] in current_by_name]
    reordered = kept_current != kept_source
    total_symbols = sum(len(theme["symbols"]) for theme in source_themes)
    return CatalogDiff(
        added=added,
        removed=removed,
        changed=tuple(changed),
        reordered=reordered,
        total_themes=len(source_themes),
        total_symbols=total_symbols,
    )


def non_empty_text(mapping, key, label):
    value = mapping.get(key)
    if not isinstance(value, str) or not value.strip():
        raise Refused(f"{label}의 '{key}'는 비어 있지 않은 문자열이어야 합니다")
    return value.strip()


def load_reasons(path):
    try:
        with open(path, encoding="utf-8") as handle:
            raw = json.load(handle)
    except OSError as failure:
        raise Refused(f"사유 파일을 읽지 못했습니다: {path} ({failure})") from failure
    except ValueError as failure:
        raise Refused(f"사유 파일의 JSON 형식이 맞지 않습니다: {path} ({failure})") from failure
    if not isinstance(raw, list):
        raise Refused("사유 파일은 JSON 배열이어야 합니다")
    reasons = []
    for index, item in enumerate(raw, 1):
        label = f"사유 {index}번 항목"
        if not isinstance(item, dict):
            raise Refused(f"{label}은 JSON 객체여야 합니다")
        extra = sorted(set(item) - REASON_KEYS)
        if extra:
            raise Refused(f"{label}에 알 수 없는 필드가 있습니다: {', '.join(extra)}")
        entry = {
            "theme": non_empty_text(item, "theme", label),
            "symbol": non_empty_text(item, "symbol", label),
            "reason": non_empty_text(item, "reason", label),
        }
        source = item.get("source")
        if source is not None:
            source_label = f"{label}의 source"
            if not isinstance(source, dict):
                raise Refused(f"{source_label}는 JSON 객체여야 합니다")
            extra_source = sorted(set(source) - REASON_SOURCE_KEYS)
            if extra_source:
                raise Refused(f"{source_label}에 알 수 없는 필드가 있습니다: {', '.join(extra_source)}")
            entry["source"] = {
                "name": non_empty_text(source, "name", source_label),
                "url": non_empty_text(source, "url", source_label),
            }
        reasons.append(entry)
    return reasons


def catalog_payload(base_version, source_themes, note, reasons=None):
    payload = {
        "baseVersion": base_version,
        "themes": [
            {"id": theme["id"], "name": theme["name"], "symbols": list(theme["symbols"])}
            for theme in source_themes
        ],
        "note": note,
    }
    if reasons:
        payload["reasons"] = reasons
    return payload


def summary(document):
    return [f"{position}. {theme['name']} ({len(theme['symbols'])}종목)" for position, theme in enumerate(document["themes"], 1)]


def edit(server, apply, args, out):
    resolver = Resolver(server)
    for attempt in range(1, MAX_ATTEMPTS + 1):
        before = server.themes()
        after = copy.deepcopy(before)
        notes = apply(after, args, resolver)
        lines = changes(before, after, resolver.names)
        if not lines:
            report(out, args, {"result": "unchanged", "notes": notes, "changes": [], "revision": before["revision"]}, notes + ["바뀐 것이 없어 보내지 않았습니다"])
            return 0
        if args.dry_run:
            report(out, args, {"result": "dry_run", "notes": notes, "changes": lines, "revision": before["revision"]}, notes + lines + ["--dry-run이라 보내지 않았습니다"])
            return 0
        after["revision"] = next_revision(before["revision"])
        try:
            saved = server.save(after)
        except Stale as stale:
            if attempt == MAX_ATTEMPTS:
                raise Refused(f"다른 편집과 {MAX_ATTEMPTS}번 겹쳐 저장하지 못했습니다: {stale}")
            continue
        report(out, args, {"result": "saved", "notes": notes, "changes": lines, "revision": saved["revision"]}, notes + lines + [f"저장했습니다(revision {saved['revision']})"])
        return 0
    raise AssertionError("시도 횟수 안에서 돌아온다")


def report(out, args, data, text):
    if args.json:
        print(json.dumps(data, ensure_ascii=False), file=out)
    else:
        for line in text:
            print(line, file=out)


def run_list(server, args, out):
    document = server.themes()
    if args.json:
        print(json.dumps(document, ensure_ascii=False), file=out)
    else:
        for line in summary(document) or ["테마가 없습니다"]:
            print(line, file=out)
    return 0


def run_show(server, args, out):
    theme = theme_named(server.themes(), args.name)
    resolver = Resolver(server)
    stocks = [resolver.by_code(code) or Stock(code, code) for code in theme["symbols"]]
    if args.json:
        print(json.dumps({"id": theme["id"], "name": theme["name"], "symbols": [{"code": s.code, "name": s.name} for s in stocks]}, ensure_ascii=False), file=out)
    else:
        print(f"{theme['name']} ({len(stocks)}종목)", file=out)
        for position, stock in enumerate(stocks, 1):
            print(f"{position}. {stock.label()}", file=out)
    return 0


def run_catalog_show(_source, target, args, out):
    document = target.catalog()
    if args.json:
        print(json.dumps(document, ensure_ascii=False), file=out)
        return 0
    if document["version"] == 0 and not document["themes"]:
        print("게시된 추천 테마가 없습니다 (v0)", file=out)
        return 0
    total_symbols = sum(len(theme["symbols"]) for theme in document["themes"])
    print(f"카탈로그 v{document['version']} ({len(document['themes'])}테마, 종목 {total_symbols}개)", file=out)
    for line in summary(document) or ["테마가 없습니다"]:
        print(line, file=out)
    return 0


def catalog_report(version, diff, lines, **extra):
    return {
        **extra,
        "version": version,
        "themes": diff.total_themes,
        "symbols": diff.total_symbols,
        "diff": diff.to_dict(),
        "changes": lines,
    }


def run_catalog_diff(source, target, args, out):
    source_themes = source.themes()["themes"]
    current = target.catalog()
    diff = diff_catalog(current["themes"], source_themes)
    lines = diff.lines(source_themes)
    text = lines if diff.has_changes else [f"바뀐 것이 없습니다 (v{current['version']}, {diff.total_themes}테마, 종목 {diff.total_symbols}개)"]
    report(out, args, catalog_report(current["version"], diff, lines, hasChanges=diff.has_changes), text)
    return 0


def run_catalog_publish(source, target, args, out):
    reasons = load_reasons(args.reasons) if args.reasons is not None else None
    source_themes = source.themes()["themes"]
    if source.missing:
        raise Refused("작업 공간에 테마 문서가 아직 없어 게시하지 않습니다")
    current = target.catalog()
    diff = diff_catalog(current["themes"], source_themes)
    lines = diff.lines(source_themes)
    if not diff.has_changes:
        report(out, args, catalog_report(current["version"], diff, [], result="unchanged"), [f"바뀐 것이 없어 게시하지 않았습니다 (v{current['version']})"])
        return 0
    reason_lines = [f"사유 {len(reasons)}건 포함"] if reasons else []
    reason_extra = {"reasons": len(reasons)} if reasons is not None else {}
    if args.dry_run:
        report(out, args, catalog_report(current["version"], diff, lines, result="dry_run", **reason_extra), lines + reason_lines + ["--dry-run이라 게시하지 않았습니다"])
        return 0
    payload = catalog_payload(current["version"], source_themes, args.note, reasons)
    try:
        saved = target.publish_catalog(payload)
    except Stale as stale:
        latest = target.catalog()
        latest_diff = diff_catalog(latest["themes"], source_themes)
        latest_lines = latest_diff.lines(source_themes)
        conflict_notice = f"다른 곳에서 먼저 게시했습니다 (v{current['version']} → v{latest['version']})"
        conflict_body = latest_lines if latest_diff.has_changes else [f"바뀐 것이 없습니다 (v{latest['version']}, {latest_diff.total_themes}테마, 종목 {latest_diff.total_symbols}개)"]
        report(out, args, catalog_report(latest["version"], latest_diff, latest_lines, result="conflict", baseVersion=current["version"]), [conflict_notice] + conflict_body)
        raise Refused(f"{conflict_notice}: {stale}")
    report(out, args, catalog_report(saved["version"], diff, lines, result="published", **reason_extra), lines + reason_lines + [f"게시했습니다(v{saved['version']})"])
    return 0


def placement(parser):
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--before", metavar="테마")
    group.add_argument("--after", metavar="테마")
    group.add_argument("--first", action="store_true")
    return group


def parser():
    root = argparse.ArgumentParser(prog="themes.py", description="히트맵 테마를 바꾼다. 매 명령마다 최신 테마 문서를 읽어 그 명령만 적용한다.")
    root.add_argument("--url", default=DEFAULT_URL, help=f"tikk-api 주소(기본 {DEFAULT_URL})")
    root.add_argument("--legacy-url", metavar="URL", help="원본 테마와 종목 찾기를 옛 운영자 서버에서 한다(자료를 옮기기 전까지만)")
    root.add_argument("--json", action="store_true", help="결과를 JSON 한 줄로 낸다")
    commands = root.add_subparsers(dest="command", required=True)

    commands.add_parser("list", help="테마 목록")
    show = commands.add_parser("show", help="테마 하나의 종목")
    show.add_argument("name")

    create = commands.add_parser("create", help="빈 테마 만들기")
    create.add_argument("name")
    placement(create)
    rename = commands.add_parser("rename", help="테마 이름 바꾸기")
    rename.add_argument("name")
    rename.add_argument("new_name")
    move = commands.add_parser("move", help="테마 순서 바꾸기")
    move.add_argument("name")
    placement(move).add_argument("--last", action="store_true")
    delete = commands.add_parser("delete", help="테마 지우기")
    delete.add_argument("name")
    add = commands.add_parser("add", help="테마에 종목 넣기(이름이나 코드)")
    add.add_argument("theme")
    add.add_argument("stocks", nargs="+")
    remove = commands.add_parser("remove", help="테마에서 종목 빼기(이름이나 코드)")
    remove.add_argument("theme")
    remove.add_argument("stocks", nargs="+")

    for editing in (create, rename, move, delete, add, remove):
        editing.add_argument("--dry-run", action="store_true", help="바뀔 내용만 보이고 보내지 않는다")

    catalog = commands.add_parser("catalog", help="서버 추천 테마 카탈로그 조회·비교·게시")
    catalog_commands = catalog.add_subparsers(dest="catalog_command", required=True)
    catalog_show = catalog_commands.add_parser("show", help="게시된 추천 테마 보기")
    catalog_diff = catalog_commands.add_parser("diff", help="작업 공간 테마와 카탈로그 비교")
    catalog_publish = catalog_commands.add_parser("publish", help="작업 공간 테마를 카탈로그로 게시")
    catalog_publish.add_argument("--note", help="게시 메모(최대 40자)")
    catalog_publish.add_argument("--reasons", metavar="FILE", help="종목별 사유 JSON 파일")
    catalog_publish.add_argument("--dry-run", action="store_true", help="바뀔 내용만 보이고 게시하지 않는다")
    for sub in (catalog_show, catalog_diff, catalog_publish):
        sub.add_argument("--to", metavar="URL", help="대상 카탈로그 서버 주소(기본 --url)")
    return root


EDITS = {"create": apply_create, "rename": apply_rename, "move": apply_move, "delete": apply_delete, "add": apply_add, "remove": apply_remove}
CATALOG_COMMANDS = {"show": run_catalog_show, "diff": run_catalog_diff, "publish": run_catalog_publish}


def source_of(args):
    if args.legacy_url:
        return LegacyServer(args.legacy_url)
    return Workspace(args.url, require_catalog_token())


def main(argv=None, out=sys.stdout, err=sys.stderr):
    args = parser().parse_args(argv)
    try:
        server = source_of(args)
        if args.command == "list":
            return run_list(server, args, out)
        if args.command == "show":
            return run_show(server, args, out)
        if args.command == "catalog":
            target = Server(args.to or args.url, bearer_token=require_catalog_token())
            return CATALOG_COMMANDS[args.catalog_command](server, target, args, out)
        return edit(server, EDITS[args.command], args, out)
    except Refused as refused:
        print(f"themes: {refused}", file=err)
        return 1
    except Unreachable as unreachable:
        print(f"themes: {unreachable}", file=err)
        return 2


if __name__ == "__main__":
    sys.exit(main())
