import argparse
from dataclasses import dataclass
from pathlib import Path
import sys
import tomllib
from typing import Literal, TextIO


REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SRC = REPO_ROOT / "crates" / "server" / "src"
DEFAULT_TABLE = REPO_ROOT / "scripts" / "operator-parity.toml"

VALID_CLASSES = frozenset({"front-door", "user-pc", "admin-channel", "retired"})
VALID_RULE_KEYS = frozenset({"path", "prefix", "class", "where", "pending"})
BRACED_ITEM_KEYWORDS = frozenset({"fn", "mod", "impl", "trait", "struct", "enum", "union", "extern"})
SEMICOLON_ITEM_KEYWORDS = frozenset({"use", "type", "const", "static", "let"})
CONTROL_BLOCK_KEYWORDS = frozenset({"match", "for", "while", "loop"})
MATCHING_BRACKET = {"(": ")", "[": "]", "{": "}"}
SIMPLE_ESCAPES = {
    "n": "\n",
    "r": "\r",
    "t": "\t",
    "0": "\0",
    "\\": "\\",
    '"': '"',
    "'": "'",
}


class ParityConfigError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class Token:
    kind: Literal["IDENT", "STRING", "PUNCT", "OTHER"]
    value: str


@dataclass(frozen=True, slots=True)
class RouteRule:
    kind: Literal["path", "prefix"]
    pattern: str
    route_class: str
    where: str
    pending: str | None = None

    def matches(self, route: str) -> bool:
        if self.kind == "path":
            return route == self.pattern
        if self.pattern.endswith("/"):
            return route.startswith(self.pattern)
        return route == self.pattern or route.startswith(self.pattern + "/")


@dataclass(frozen=True, slots=True)
class RouteTable:
    rules: tuple[RouteRule, ...]
    exact: dict[str, RouteRule]
    prefixes: tuple[RouteRule, ...]

    def match(self, route: str) -> RouteRule | None:
        exact_rule = self.exact.get(route)
        if exact_rule is not None:
            return exact_rule
        for rule in self.prefixes:
            if rule.matches(route):
                return rule
        return None


@dataclass(frozen=True, slots=True)
class ParityReport:
    discovered: dict[str, tuple[str, ...]]
    unclassified: tuple[tuple[str, tuple[str, ...]], ...]
    stale: tuple[RouteRule, ...]
    pending: tuple[tuple[RouteRule, tuple[str, ...]], ...]
    matched_by_class: dict[str, int]


def _scan_quoted_string(source: str, start: int) -> tuple[str, int]:
    n = len(source)
    i = start + 1
    chars: list[str] = []
    while i < n:
        ch = source[i]
        if ch == '"':
            return "".join(chars), i + 1
        if ch == "\\":
            i += 1
            if i >= n:
                break
            esc = source[i]
            if esc in SIMPLE_ESCAPES:
                chars.append(SIMPLE_ESCAPES[esc])
                i += 1
            elif esc == "\n":
                i += 1
                while i < n and source[i] in (" ", "\t"):
                    i += 1
            elif esc == "\r" and i + 1 < n and source[i + 1] == "\n":
                i += 2
                while i < n and source[i] in (" ", "\t"):
                    i += 1
            elif esc == "x" and i + 2 < n:
                hex_part = source[i + 1 : i + 3]
                try:
                    chars.append(chr(int(hex_part, 16)))
                    i += 3
                except ValueError:
                    chars.append(esc)
                    i += 1
            elif esc == "u" and i + 1 < n and source[i + 1] == "{":
                close_brace = source.find("}", i + 2)
                if close_brace != -1:
                    hex_part = source[i + 2 : close_brace].replace("_", "")
                    try:
                        chars.append(chr(int(hex_part, 16)))
                        i = close_brace + 1
                        continue
                    except ValueError:
                        pass
                chars.append(esc)
                i += 1
            else:
                chars.append(esc)
                i += 1
        else:
            chars.append(ch)
            i += 1
    return "".join(chars), n


def _try_scan_raw_string(source: str, start: int) -> tuple[Token, int] | None:
    n = len(source)
    prefix_len = 0
    is_str = False
    if source.startswith("br", start) or source.startswith("cr", start):
        prefix_len = 2
    elif source[start] == "r":
        prefix_len = 1
        is_str = True
    else:
        return None
    j = start + prefix_len
    while j < n and source[j] == "#":
        j += 1
    if j >= n or source[j] != '"':
        return None
    hashes = j - (start + prefix_len)
    content_start = j + 1
    closing = '"' + "#" * hashes
    end_pos = source.find(closing, content_start)
    if end_pos == -1:
        value = source[content_start:]
        next_i = n
    else:
        value = source[content_start:end_pos]
        next_i = end_pos + len(closing)
    token = Token("STRING", value) if is_str else Token("OTHER", "")
    return token, next_i


def _try_scan_char_literal(source: str, start: int) -> int | None:
    n = len(source)
    if start >= n or source[start] != "'":
        return None
    if start + 1 < n and source[start + 1] == "\\":
        j = start + 2
        if j < n:
            j += 1
        while j < n and source[j] != "'" and source[j] != "\n":
            j += 1
        if j < n and source[j] == "'":
            return j + 1
        return None
    if start + 2 < n and source[start + 2] == "'" and source[start + 1] != "\n":
        return start + 3
    return None


def tokenize_rust(source: str) -> list[Token]:
    tokens: list[Token] = []
    n = len(source)
    i = 0
    while i < n:
        ch = source[i]
        if ch.isspace():
            i += 1
            continue
        if ch == "/" and i + 1 < n:
            nxt = source[i + 1]
            if nxt == "/":
                nl = source.find("\n", i + 2)
                i = n if nl == -1 else nl + 1
                continue
            if nxt == "*":
                depth = 1
                i += 2
                while i < n and depth > 0:
                    if source[i] == "/" and i + 1 < n and source[i + 1] == "*":
                        depth += 1
                        i += 2
                    elif source[i] == "*" and i + 1 < n and source[i + 1] == "/":
                        depth -= 1
                        i += 2
                    else:
                        i += 1
                continue
        if ch in ("r", "b", "c"):
            raw = _try_scan_raw_string(source, i)
            if raw is not None:
                token, i = raw
                tokens.append(token)
                continue
            if ch in ("b", "c") and i + 1 < n and source[i + 1] == '"':
                _, i = _scan_quoted_string(source, i + 1)
                tokens.append(Token("OTHER", ""))
                continue
            if ch == "b" and i + 1 < n and source[i + 1] == "'":
                char_end = _try_scan_char_literal(source, i + 1)
                if char_end is not None:
                    i = char_end
                    tokens.append(Token("OTHER", ""))
                    continue
        if ch == '"':
            value, i = _scan_quoted_string(source, i)
            tokens.append(Token("STRING", value))
            continue
        if ch == "'":
            char_end = _try_scan_char_literal(source, i)
            if char_end is not None:
                i = char_end
                tokens.append(Token("OTHER", ""))
                continue
            tokens.append(Token("PUNCT", "'"))
            i += 1
            continue
        if ch.isalpha() or ch == "_":
            j = i + 1
            while j < n and (source[j].isalnum() or source[j] == "_"):
                j += 1
            tokens.append(Token("IDENT", source[i:j]))
            i = j
            continue
        if ch.isdigit():
            j = i + 1
            while j < n and (source[j].isalnum() or source[j] == "_"):
                j += 1
            tokens.append(Token("OTHER", source[i:j]))
            i = j
            continue
        tokens.append(Token("PUNCT", ch))
        i += 1
    return tokens


def _find_matching_bracket(tokens: list[Token], open_idx: int) -> int:
    open_ch = tokens[open_idx].value
    close_ch = MATCHING_BRACKET[open_ch]
    depth = 1
    j = open_idx + 1
    n = len(tokens)
    while j < n and depth > 0:
        tok = tokens[j]
        if tok.kind == "PUNCT":
            if tok.value == open_ch:
                depth += 1
            elif tok.value == close_ch:
                depth -= 1
                if depth == 0:
                    return j
        j += 1
    return n - 1


def _split_top_level_commas(tokens: list[Token]) -> list[list[Token]]:
    parts: list[list[Token]] = []
    current: list[Token] = []
    depth = 0
    for tok in tokens:
        if tok.kind == "PUNCT":
            if tok.value in MATCHING_BRACKET:
                depth += 1
            elif tok.value in (")", "]", "}"):
                depth = max(0, depth - 1)
            elif tok.value == "," and depth == 0:
                if current:
                    parts.append(current)
                    current = []
                continue
        current.append(tok)
    if current:
        parts.append(current)
    return parts


def _eval_cfg_predicate(tokens: list[Token]) -> bool:
    if len(tokens) == 1 and tokens[0] == Token("IDENT", "test"):
        return True
    if (
        len(tokens) >= 3
        and tokens[0].kind == "IDENT"
        and tokens[1] == Token("PUNCT", "(")
        and tokens[-1] == Token("PUNCT", ")")
    ):
        op = tokens[0].value
        args = _split_top_level_commas(tokens[2:-1])
        if op == "all":
            return any(_eval_cfg_predicate(arg) for arg in args)
        if op == "any":
            return bool(args) and all(_eval_cfg_predicate(arg) for arg in args)
        if op == "not":
            return False
    return False


def _is_test_cfg_attribute(attr_tokens: list[Token]) -> bool:
    if (
        len(attr_tokens) >= 4
        and attr_tokens[0] == Token("IDENT", "cfg")
        and attr_tokens[1] == Token("PUNCT", "(")
        and attr_tokens[-1] == Token("PUNCT", ")")
    ):
        return _eval_cfg_predicate(attr_tokens[2:-1])
    return False


def _advance_past_qualifiers(tokens: list[Token], start: int) -> int:
    n = len(tokens)
    k = start
    if k < n and tokens[k] == Token("IDENT", "pub"):
        k += 1
        if k < n and tokens[k] == Token("PUNCT", "("):
            k = _find_matching_bracket(tokens, k) + 1
    while k < n and tokens[k].kind == "IDENT":
        word = tokens[k].value
        if word in ("default", "async", "unsafe", "move"):
            k += 1
            continue
        if word == "const" and k + 1 < n and tokens[k + 1].kind == "IDENT" and tokens[k + 1].value in ("fn", "unsafe", "extern"):
            k += 1
            continue
        if word == "extern":
            probe = k + 1
            if probe < n and tokens[probe].kind == "STRING":
                probe += 1
            if probe < n and tokens[probe] == Token("IDENT", "fn"):
                k = probe
                continue
        break
    return k


def _skip_if_chain(tokens: list[Token], start: int) -> int:
    n = len(tokens)
    j = start
    while j < n:
        while j < n:
            tok = tokens[j]
            if tok.kind == "PUNCT" and tok.value in ("(", "["):
                j = _find_matching_bracket(tokens, j) + 1
                continue
            if tok == Token("PUNCT", "{"):
                j = _find_matching_bracket(tokens, j) + 1
                break
            j += 1
        if j < n and tokens[j] == Token("IDENT", "else"):
            j += 1
            if j < n and tokens[j] == Token("IDENT", "if"):
                j += 1
                continue
            if j < n and tokens[j] == Token("PUNCT", "{"):
                return _find_matching_bracket(tokens, j) + 1
        return j
    return n


def _skip_annotated_item(tokens: list[Token], start: int) -> int:
    n = len(tokens)
    if start >= n:
        return start
    if tokens[start] == Token("PUNCT", "{"):
        return _find_matching_bracket(tokens, start) + 1

    k = _advance_past_qualifiers(tokens, start)
    if k >= n:
        return n
    if tokens[k] == Token("PUNCT", "{"):
        return _find_matching_bracket(tokens, k) + 1

    if tokens[k].kind == "IDENT":
        keyword = tokens[k].value
        if keyword in BRACED_ITEM_KEYWORDS:
            j = k + 1
            while j < n:
                tok = tokens[j]
                if tok.kind == "PUNCT":
                    if tok.value in ("(", "["):
                        j = _find_matching_bracket(tokens, j) + 1
                        continue
                    if tok.value == "{":
                        return _find_matching_bracket(tokens, j) + 1
                    if tok.value == ";":
                        return j + 1
                j += 1
            return n
        if keyword in SEMICOLON_ITEM_KEYWORDS:
            j = k + 1
            while j < n:
                tok = tokens[j]
                if tok.kind == "PUNCT":
                    if tok.value in MATCHING_BRACKET:
                        j = _find_matching_bracket(tokens, j) + 1
                        continue
                    if tok.value == ";":
                        return j + 1
                    if tok.value in (")", "]", "}"):
                        return j
                j += 1
            return n
        if keyword == "if":
            return _skip_if_chain(tokens, k + 1)
        if keyword in CONTROL_BLOCK_KEYWORDS:
            j = k + 1
            while j < n:
                tok = tokens[j]
                if tok.kind == "PUNCT":
                    if tok.value in ("(", "["):
                        j = _find_matching_bracket(tokens, j) + 1
                        continue
                    if tok.value == "{":
                        return _find_matching_bracket(tokens, j) + 1
                j += 1
            return n
        if keyword == "macro_rules" and k + 1 < n and tokens[k + 1] == Token("PUNCT", "!"):
            j = k + 2
            while j < n:
                tok = tokens[j]
                if tok.kind == "PUNCT" and tok.value in MATCHING_BRACKET:
                    end = _find_matching_bracket(tokens, j) + 1
                    if tok.value != "{" and end < n and tokens[end] == Token("PUNCT", ";"):
                        return end + 1
                    return end
                j += 1
            return n

    j = k
    while j < n:
        tok = tokens[j]
        if tok.kind == "PUNCT":
            if tok.value in ("(", "["):
                j = _find_matching_bracket(tokens, j) + 1
                continue
            if tok.value == "{":
                is_braced_macro = j > k and tokens[j - 1] == Token("PUNCT", "!")
                is_match_arm = j >= k + 2 and tokens[j - 2] == Token("PUNCT", "=") and tokens[j - 1] == Token("PUNCT", ">")
                j = _find_matching_bracket(tokens, j) + 1
                if is_braced_macro:
                    if j < n and tokens[j] == Token("PUNCT", ";"):
                        return j + 1
                    return j
                if is_match_arm:
                    if j < n and tokens[j] == Token("PUNCT", ","):
                        return j + 1
                    return j
                continue
            if tok.value in (";", ","):
                return j + 1
            if tok.value in (")", "]", "}"):
                return j
        j += 1
    return n


def strip_cfg_test(tokens: list[Token]) -> list[Token]:
    result: list[Token] = []
    n = len(tokens)
    i = 0
    while i < n:
        if (
            i + 2 < n
            and tokens[i] == Token("PUNCT", "#")
            and tokens[i + 1] == Token("PUNCT", "!")
            and tokens[i + 2] == Token("PUNCT", "[")
        ):
            attr_end = _find_matching_bracket(tokens, i + 2)
            if _is_test_cfg_attribute(tokens[i + 3 : attr_end]):
                j = attr_end + 1
                brace_depth = 0
                while j < n:
                    if tokens[j] == Token("PUNCT", "{"):
                        brace_depth += 1
                    elif tokens[j] == Token("PUNCT", "}"):
                        if brace_depth == 0:
                            break
                        brace_depth -= 1
                    j += 1
                i = j
                continue
        if i + 1 < n and tokens[i] == Token("PUNCT", "#") and tokens[i + 1] == Token("PUNCT", "["):
            attr_end = _find_matching_bracket(tokens, i + 1)
            if _is_test_cfg_attribute(tokens[i + 2 : attr_end]):
                j = attr_end + 1
                while j + 1 < n and tokens[j] == Token("PUNCT", "#") and tokens[j + 1] == Token("PUNCT", "["):
                    j = _find_matching_bracket(tokens, j + 1) + 1
                i = _skip_annotated_item(tokens, j)
                continue
        result.append(tokens[i])
        i += 1
    return result


def extract_routes_from_source(source: str) -> list[str]:
    tokens = strip_cfg_test(tokenize_rust(source))
    routes: list[str] = []
    limit = len(tokens) - 3
    for i in range(limit):
        if (
            tokens[i] == Token("PUNCT", ".")
            and tokens[i + 1] == Token("IDENT", "route")
            and tokens[i + 2] == Token("PUNCT", "(")
            and tokens[i + 3].kind == "STRING"
        ):
            routes.append(tokens[i + 3].value)
    return routes


def is_excluded_source_path(rel_path: Path) -> bool:
    name = rel_path.name
    if name == "http_log.rs":
        return True
    if name == "tests.rs" or name.endswith("_test.rs") or name.endswith("_tests.rs"):
        return True
    parent_parts = rel_path.parts[:-1]
    if "public" in parent_parts or "tests" in parent_parts:
        return True
    return False


def discover_routes(src_dir: Path) -> dict[str, tuple[str, ...]]:
    if not src_dir.is_dir():
        raise ParityConfigError(f"source directory does not exist: {src_dir}")
    route_files: dict[str, set[str]] = {}
    for rs_file in sorted(src_dir.rglob("*.rs")):
        rel = rs_file.relative_to(src_dir)
        if is_excluded_source_path(rel):
            continue
        source = rs_file.read_text(encoding="utf-8")
        if "route" not in source:
            continue
        rel_posix = rel.as_posix()
        for route in extract_routes_from_source(source):
            route_files.setdefault(route, set()).add(rel_posix)
    return {route: tuple(sorted(files)) for route, files in sorted(route_files.items())}


def _require_non_empty_str(entry: dict[str, object], key: str, index: int) -> str:
    value = entry.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ParityConfigError(f"route[{index}]: '{key}' must be a non-empty string")
    return value


def load_route_table(table_path: Path) -> RouteTable:
    if not table_path.is_file():
        raise ParityConfigError(f"parity table file does not exist: {table_path}")
    try:
        raw = tomllib.loads(table_path.read_text(encoding="utf-8"))
    except tomllib.TOMLDecodeError as exc:
        raise ParityConfigError(f"invalid TOML in {table_path}: {exc}") from exc

    unknown_top = set(raw.keys()) - {"route"}
    if unknown_top:
        raise ParityConfigError(f"unexpected top-level keys in {table_path}: {sorted(unknown_top)}")

    entries = raw.get("route")
    if not isinstance(entries, list) or not entries:
        raise ParityConfigError(f"{table_path} must define at least one [[route]] entry")

    rules: list[RouteRule] = []
    seen_keys: set[tuple[str, str]] = set()
    exact: dict[str, RouteRule] = {}
    prefixes: list[RouteRule] = []

    for idx, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise ParityConfigError(f"route[{idx}]: entry must be a table")
        unknown_keys = set(entry.keys()) - VALID_RULE_KEYS
        if unknown_keys:
            raise ParityConfigError(f"route[{idx}]: unknown keys {sorted(unknown_keys)}")

        has_path = "path" in entry
        has_prefix = "prefix" in entry
        if has_path == has_prefix:
            raise ParityConfigError(f"route[{idx}]: must set exactly one of 'path' or 'prefix'")

        kind: Literal["path", "prefix"] = "path" if has_path else "prefix"
        pattern = _require_non_empty_str(entry, kind, idx)
        if pattern != pattern.strip() or not pattern.startswith("/"):
            raise ParityConfigError(f"route[{idx}]: '{kind}' must start with '/' and have no surrounding spaces")

        key = (kind, pattern)
        if key in seen_keys:
            raise ParityConfigError(f"route[{idx}]: duplicate {kind} '{pattern}'")
        seen_keys.add(key)

        route_class = _require_non_empty_str(entry, "class", idx)
        if route_class not in VALID_CLASSES:
            raise ParityConfigError(
                f"route[{idx}]: invalid class '{route_class}', expected one of {sorted(VALID_CLASSES)}"
            )

        where = _require_non_empty_str(entry, "where", idx)

        pending: str | None = None
        if "pending" in entry:
            pending = _require_non_empty_str(entry, "pending", idx)

        rule = RouteRule(kind=kind, pattern=pattern, route_class=route_class, where=where, pending=pending)
        rules.append(rule)
        if kind == "path":
            exact[pattern] = rule
        else:
            prefixes.append(rule)

    prefixes.sort(key=lambda rule: (-len(rule.pattern), rule.pattern))
    return RouteTable(rules=tuple(rules), exact=exact, prefixes=tuple(prefixes))


def evaluate_parity(discovered: dict[str, tuple[str, ...]], table: RouteTable) -> ParityReport:
    if not discovered:
        raise ParityConfigError("no production routes discovered")

    unclassified: list[tuple[str, tuple[str, ...]]] = []
    matched_routes_by_rule: dict[RouteRule, list[str]] = {rule: [] for rule in table.rules}
    matched_by_class: dict[str, int] = {cls: 0 for cls in sorted(VALID_CLASSES)}

    for route, files in discovered.items():
        rule = table.match(route)
        if rule is None:
            unclassified.append((route, files))
            continue
        matched_routes_by_rule[rule].append(route)
        matched_by_class[rule.route_class] += 1

    stale = tuple(rule for rule in table.rules if not matched_routes_by_rule[rule])
    pending = tuple(
        (rule, tuple(sorted(matched_routes_by_rule[rule])))
        for rule in table.rules
        if rule.pending is not None
    )
    return ParityReport(
        discovered=discovered,
        unclassified=tuple(unclassified),
        stale=stale,
        pending=pending,
        matched_by_class=matched_by_class,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Verify operator router route classification parity.")
    parser.add_argument("--src", type=Path, default=DEFAULT_SRC, help="Rust source root to scan")
    parser.add_argument("--table", type=Path, default=DEFAULT_TABLE, help="TOML parity table path")
    parser.add_argument("--strict", action="store_true", help="Fail if any pending route entry remains")
    return parser


def main(argv: list[str] | None = None, out: TextIO | None = None, err: TextIO | None = None) -> int:
    stdout = sys.stdout if out is None else out
    stderr = sys.stderr if err is None else err
    args = build_parser().parse_args(argv)

    try:
        table = load_route_table(args.table)
        discovered = discover_routes(args.src)
        report = evaluate_parity(discovered, table)
    except ParityConfigError as exc:
        print(f"error: {exc}", file=stderr)
        return 1

    for rule in report.stale:
        print(f'warning: stale entry ({rule.kind} = "{rule.pattern}") matched 0 routes', file=stderr)

    failed = False
    if report.unclassified:
        failed = True
        for route, files in report.unclassified:
            print(f"unclassified: {route} ({', '.join(files)})", file=stderr)

    if args.strict and report.pending:
        failed = True
        for rule, matched_routes in report.pending:
            if matched_routes:
                for route in matched_routes:
                    print(f"pending [{rule.pending}]: {route}", file=stderr)
            else:
                print(f'pending [{rule.pending}]: {rule.kind} = "{rule.pattern}"', file=stderr)

    if failed:
        return 1

    counts = ", ".join(f"{cls}={report.matched_by_class[cls]}" for cls in sorted(VALID_CLASSES))
    pending_routes = sum(len(routes) for _, routes in report.pending)
    print(f"OK: {len(report.discovered)} routes classified ({counts}; pending_entries={len(report.pending)}, pending_routes={pending_routes})", file=stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
