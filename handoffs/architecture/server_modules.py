#!/usr/bin/env python3
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
SERVER = ROOT / "crates/server/src"
MOD_DECL = re.compile(r"^\s*(?:pub(?:\([a-z]+\))?\s+)?mod\s+([a-z_][a-z0-9_]*)\s*;", re.M)
CRATE_REF = re.compile(r"\bcrate::([a-z_][a-z0-9_]*)")
CRATE_GROUP = re.compile(r"\bcrate::\{")
SUPER_REF = re.compile(r"\b((?:super::)+)([a-z_][a-z0-9_]*)")
SERVER_REF = re.compile(r"\bserver::([a-z_][a-z0-9_]*)")
SERVER_GROUP = re.compile(r"\bserver::\{")
CFG_TEST = re.compile(r"#\[cfg\(test\)\]")
ROUTER_LAYER = {"app", "http", "ws", "account_routes", "user_routes", "system_routes", "drawing_api"}


def strip_comments_and_strings(text):
    out, i, n = [], 0, len(text)
    while i < n:
        if text.startswith("//", i):
            j = text.find("\n", i)
            i = n if j < 0 else j
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 2
        elif text.startswith('r#"', i):
            j = text.find('"#', i + 3)
            i = n if j < 0 else j + 2
            out.append('""')
        elif text[i] == '"':
            j = i + 1
            while j < n and text[j] != '"':
                j += 2 if text[j] == "\\" else 1
            out.append('""')
            i = j + 1
        elif text[i] == "'" and i + 2 < n and (text[i + 2] == "'" or (text[i + 1] == "\\" and "'" in text[i + 2:i + 5])):
            j = text.find("'", i + 2 if text[i + 1] != "\\" else i + 3)
            out.append("' '")
            i = j + 1
        else:
            out.append(text[i])
            i += 1
    return "".join(out)


def test_spans(text):
    spans = []
    for match in CFG_TEST.finditer(text):
        brace = text.find("{", match.end())
        semicolon = text.find(";", match.end())
        if brace < 0 or (0 <= semicolon < brace):
            continue
        depth, j = 0, brace
        while j < len(text):
            if text[j] == "{":
                depth += 1
            elif text[j] == "}":
                depth -= 1
                if depth == 0:
                    break
            j += 1
        spans.append((match.start(), j))
    return spans


def in_spans(position, spans):
    return any(start <= position <= end for start, end in spans)


def group_heads(text, opener):
    heads = []
    for match in opener.finditer(text):
        depth, j, item = 1, match.end(), ""
        while j < len(text) and depth > 0:
            ch = text[j]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
            if depth == 1 and ch == ",":
                heads.append((match.start(), item.strip()))
                item = ""
            elif depth >= 1 and not (depth == 1 and ch in "{}"):
                if depth == 1:
                    item += ch
            j += 1
        if item.strip():
            heads.append((match.start(), item.strip()))
    return [(pos, re.match(r"([a-z_][a-z0-9_]*)", head).group(1)) for pos, head in heads if re.match(r"[a-z_]", head)]


def collect_files():
    top = MOD_DECL.findall((SERVER / "lib.rs").read_text(encoding="utf-8"))
    owner, module_path, test_file = {}, {}, set()

    def visit(path, top_module, mod_path, is_test):
        if path in owner or not path.exists():
            return
        owner[path], module_path[path] = top_module, mod_path
        if is_test:
            test_file.add(path)
        text = path.read_text(encoding="utf-8")
        directory = path.parent if path.name in ("mod.rs", "lib.rs") else path.with_suffix("")
        spans = test_spans(text)
        for match in re.finditer(r'(#\[path\s*=\s*"([^"]+)"\]\s*)?(?:#\[cfg\(test\)\]\s*)?(?:pub(?:\([a-z]+\))?\s+)?mod\s+([a-z_][a-z0-9_]*)\s*;', text):
            name = match.group(3)
            child_is_test = is_test or "cfg(test)" in text[max(0, match.start() - 40):match.start() + len(match.group(0))] or in_spans(match.start(), spans)
            if match.group(2):
                child = path.parent / match.group(2)
            else:
                child = directory / f"{name}.rs"
                if not child.exists():
                    child = directory / name / "mod.rs"
            visit(child, top_module, mod_path + [name], child_is_test)

    for name in top:
        file = SERVER / f"{name}.rs"
        if not file.exists():
            file = SERVER / name / "mod.rs"
        visit(file, name, [name], False)
    return top, owner, module_path, test_file


def resolve_super(mod_path, ups, name, top):
    base = mod_path[: len(mod_path) - ups]
    target = base + [name]
    return target[0] if target and target[0] in top else None


def server_graph():
    top, owner, module_path, test_file = collect_files()
    lines, prod_lines = Counter(), Counter()
    prod, test = Counter(), Counter()
    for path, module in owner.items():
        raw = path.read_text(encoding="utf-8")
        text = strip_comments_and_strings(raw)
        spans = test_spans(text)
        total = raw.count("\n") + 1
        lines[module] += total
        if path not in test_file:
            prod_lines[module] += total - sum(text.count("\n", s, e) + 1 for s, e in spans)
        refs = [(m.start(), m.group(1)) for m in CRATE_REF.finditer(text)]
        refs += group_heads(text, CRATE_GROUP)
        refs += [(m.start(), resolve_super(module_path[path], m.group(1).count("super::"), m.group(2), top)) for m in SUPER_REF.finditer(text)]
        for position, target in refs:
            if target is None or target == module or target not in top:
                continue
            bucket = test if path in test_file or in_spans(position, spans) else prod
            bucket[(module, target)] += 1
    unmapped = sorted(str(p.relative_to(SERVER)) for p in SERVER.rglob("*.rs") if p not in owner and p.name != "main.rs" and "bin" not in p.relative_to(SERVER).parts)
    return top, lines, prod_lines, prod, test, unmapped


def tarjan(nodes, edges):
    index, low, stack, on, out, counter = {}, {}, [], set(), [], [0]
    adjacency = defaultdict(list)
    for a, b in edges:
        adjacency[a].append(b)

    def strong(v):
        index[v] = low[v] = counter[0]
        counter[0] += 1
        stack.append(v)
        on.add(v)
        for w in adjacency[v]:
            if w not in index:
                strong(w)
                low[v] = min(low[v], low[w])
            elif w in on:
                low[v] = min(low[v], index[w])
        if low[v] == index[v]:
            component = []
            while True:
                w = stack.pop()
                on.discard(w)
                component.append(w)
                if w == v:
                    break
            out.append(sorted(component))

    for v in nodes:
        if v not in index:
            strong(v)
    return out


def reach(starts, edges):
    adjacency = defaultdict(set)
    for a, b in edges:
        adjacency[a].add(b)
    seen, todo = set(starts), list(starts)
    while todo:
        for w in adjacency[todo.pop()]:
            if w not in seen:
                seen.add(w)
                todo.append(w)
    return seen


def outside_crates(top):
    metadata = json.loads(sys.stdin.read())
    members = set(metadata["workspace_members"])
    users = {}
    for package in metadata["packages"]:
        if package["id"] in members and package["name"] != "server" and any(d["name"] == "server" for d in package["dependencies"]):
            root = Path(package["manifest_path"]).parent
            prod, test = Counter(), Counter()
            for file in root.rglob("*.rs"):
                if "target" in file.relative_to(root).parts:
                    continue
                text = strip_comments_and_strings(file.read_text(encoding="utf-8"))
                spans = test_spans(text)
                is_test_file = bool({"tests", "benches"} & set(file.relative_to(root).parts))
                found = [(m.start(), m.group(1)) for m in SERVER_REF.finditer(text)] + group_heads(text, SERVER_GROUP)
                for position, module in found:
                    if module in top:
                        (test if is_test_file or in_spans(position, spans) else prod)[module] += 1
            users[package["name"]] = {"prod": dict(prod.most_common()), "test": dict(test.most_common())}
    return users


def main():
    sys.setrecursionlimit(10000)
    top, lines, prod_lines, prod, test, unmapped = server_graph()
    prod_edges = set(prod)
    components = sorted(tarjan(top, prod_edges), key=len, reverse=True)
    without_router = [m for m in top if m not in ROUTER_LAYER]
    router_free = sorted(tarjan(without_router, {e for e in prod_edges if e[0] in without_router and e[1] in without_router}), key=len, reverse=True)
    users = outside_crates(top)
    result = {
        "modules": len(top),
        "unmapped_files": unmapped,
        "lines": dict(lines),
        "prod_lines": dict(prod_lines),
        "prod_edges": len(prod_edges),
        "test_only_edges": len(set(test) - prod_edges),
        "components": [{"modules": c, "lines": sum(lines[m] for m in c), "prod_lines": sum(prod_lines[m] for m in c)} for c in components if len(c) > 1],
        "leaves": sorted(m for m in top if not any(a == m for a, _ in prod_edges)),
        "router_free_largest": {"modules": len(router_free[0]), "lines": sum(lines[m] for m in router_free[0])},
        "out_edges": {m: {b: n for (a, b), n in sorted(prod.items()) if a == m} for m in top},
        "outside": {},
    }
    for name, use in users.items():
        reached = reach(list(use["prod"]), prod_edges)
        result["outside"][name] = {**use, "reach": len(reached), "reach_lines": sum(lines[m] for m in reached)}
    json.dump(result, sys.stdout, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
