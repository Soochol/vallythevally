from collections import Counter
from pathlib import Path
import re
import subprocess


CORE_E2E_SPECS = (
    "e2e/boot-states.spec.ts",
    "e2e/page-frame.spec.ts",
    "e2e/win-canvas.spec.ts",
    "e2e/search.spec.ts",
    "e2e/indicators.spec.ts",
    "e2e/screener.spec.ts",
    "e2e/direct-ux.spec.ts",
    "e2e/phone-shell.spec.ts",
)

MEASURE_ONLY_SPECS = ("e2e/direct-measure.spec.ts", "e2e/perf-sweep.spec.ts")

MAX_SELECTED_SPECS = 10
MAX_SELECTED_TESTS = 150
BROAD_IMPORT_THRESHOLD = 20

FEATURE_SPEC_PREFIXES = {
    "whats-new": ("whats-new", "account-menu", "alert-center"),
    "account": ("account-",),
    "account-menu": ("account-menu", "account-band", "direct-logout", "level-badge"),
    "alert-center": ("alert-center", "price-alerts", "community", "requests", "page-rail"),
    "array-picker": ("tape-matrix", "watchlist-board"),
    "backtest-page": ("backtest-",),
    "board": ("community", "level-badge", "page-rail", "page-frame"),
    "book": ("win-book", "crossed-book", "crossed-chips", "ladder-", "motion-ladder"),
    "book-replay": ("book-replay", "phone-replay", "chart-replay-bar", "group-replay", "replay-window"),
    "brokers": ("win-brokers",),
    "chart-settings": ("chart-settings", "chart-period-settings", "chart-display", "chart-day-cutoff", "chart-day-levels", "chart-right-margin", "sync-settings"),
    "code-editor": ("backtest-", "custom-indicator"),
    "code-panel": ("backtest-", "custom-indicator", "screener-custom-indicator", "indicator-card"),
    "collector-board": ("collector-board",),
    "color": ("color-popover", "theme", "chart-settings"),
    "commands": ("completion-controls", "hotkey-bindings"),
    "community": ("community", "chat-bubbles", "level-badge", "page-rail"),
    "custom-indicator": ("custom-indicator", "indicator"),
    "data-age": ("pending-frame", "realtime"),
    "dialog": ("float-menus", "shared-overlays"),
    "direct-feed": ("direct-feed",),
    "drawings": ("drawing-",),
    "email-login": ("email-login",),
    "etf-page": ("etf-",),
    "expected-history": ("expected-history", "call-auction"),
    "grid": ("win-canvas", "chart-", "compare", "day-separators", "before-connect", "workspace-tick-replay", "candles-"),
    "brief-page": ("brief-page",),
    "calendar-page": ("calendar-page", "market-calendar"),
    "heatmap-page": ("heatmap-", "quote-heatmap"),
    "history-edge": ("win-bar-jump", "ten-minute"),
    "home": ("home", "community", "landing", "page-rail"),
    "hotkey-sheet": ("hotkey-bindings",),
    "index-intraday": ("index-intraday",),
    "indicator-command": ("indicator-add", "indicators"),
    "indicator-dialog": ("indicator-", "indicators"),
    "indicator-inspector": ("indicator-", "indicators"),
    "investors": ("win-investors",),
    "journal-page": ("journal-",),
    "jump": ("chart-tools", "win-bar-jump"),
    "key-wizard": ("direct-", "system-settings"),
    "landing": ("landing", "public-", "email-login"),
    "layouts": ("win-layouts", "win-manage", "restore", "workspace-overview"),
    "overview": ("workspace-overview", "win-layouts", "win-manage", "win-multi", "open-windows", "win-journey", "page-rail"),
    "list": ("watchlist", "screener"),
    "moment-help": ("moment-help",),
    "market-page": ("market-page", "market-rrg", "quote-"),
    "market-window": ("market-window", "market-windows", "mw-render"),
    "menu": ("context-menu-dismissal", "float-menus", "browser-contextmenu"),
    "move-reason": ("chart-move-reason", "stock-page"),
    "news": ("direct-news",),
    "ops": ("ops-page", "requests", "error-report", "operator-parity", "collector-board", "cardless-page"),
    "order": ("win-order", "win-normal-order", "order-", "multi-broker-order", "chart-price-order"),
    "overlay": ("overlay-input", "shared-overlays", "tooltip"),
    "page-rail": ("page-frame", "page-rail"),
    "pages": ("page-frame",),
    "phone": ("phone-",),
    "phone-chat": ("chat-bubbles", "phone-"),
    "phone-home": ("phone-",),
    "phone-rank": ("phone-",),
    "phone-ui": ("phone-",),
    "phone-watch": ("phone-",),
    "premarket": ("premarket",),
    "price-alerts": ("price-alerts", "chart-price-link"),
    "price-order": ("chart-price-", "price-alerts"),
    "program": ("win-program",),
    "ranking": ("win-ranking",),
    "relay-limits": ("relay-limits",),
    "requests": ("requests", "page-rail", "page-frame", "phone-shell"),
    "replay-core": ("book-replay", "tick-replay", "workspace-tick-replay", "phone-replay", "chart-replay-bar", "group-replay", "replay-window"),
    "replay-fills": ("direct-replay-my-fills",),
    "screen-dialog": ("screener", "sentence-conditions"),
    "screener": ("screener", "feedback-screener", "sentence-conditions"),
    "search": ("search", "stock-page", "inline-symbol-input"),
    "session-moments": ("session-",),
    "shell": ("shell-recovery", "win-shell", "float-shell"),
    "similar": ("similar-",),
    "snapshot": ("snapshot", "publication-regression"),
    "sound-settings": ("sound-settings",),
    "status": ("before-connect", "collector-board", "kiwoom-outage", "market-source", "session-"),
    "stock-page": ("stock-page",),
    "sunset": ("sunset",),
    "surface": ("density", "control-density", "window-density", "theme"),
    "system-settings": ("system-settings",),
    "tab-title": ("tab-focus",),
    "tape-matrix": ("tape-matrix",),
    "themes": ("theme", "heatmap-themes"),
    "tick-replay": ("tick-replay", "workspace-tick-replay", "phone-replay", "chart-replay-bar", "group-replay", "replay-window"),
    "toast": ("feedback-toast",),
    "topbar": ("topbar-", "venue-global"),
    "trades": ("win-trades", "motion-tick"),
    "ui": ("control-density", "density", "float-menus", "shared-overlays", "select-option", "tooltip"),
    "venue": ("venue-",),
    "visitor": ("visitor-",),
    "watch": ("watch", "watchlist", "venue-watch"),
    "whale": ("win-whale", "public-whale"),
    "workspace": ("win-canvas", "win-layouts", "win-manage", "win-multi", "win-link", "win-shell", "win-head-controls", "win-add-palette", "win-arrangement-undo", "win-dock-tabs", "window-density", "window-steps", "open-windows", "pane-merge-dnd", "workspace-overview"),
}

CHART_SUBDIR_PREFIXES = {
    "drawings": ("drawing-",),
    "indicators": ("indicator", "volume-overlay", "fresh-wall", "chart-investor-flow", "chart-micro", "chart-pro-indicators"),
    "quotes": ("quote-", "win-book"),
}

DIRECT_ENGINE_SPEC_PREFIXES = ("direct-", "vault-engine", "order-lock")

CRATE_SPEC_PREFIXES = {
    "direct-engine": DIRECT_ENGINE_SPEC_PREFIXES,
    "engine-wasm": DIRECT_ENGINE_SPEC_PREFIXES,
    "indicators": ("indicator", "volume-overlay"),
    "indicators-wasm": ("indicator", "volume-overlay"),
    "script": ("backtest-",),
    "script-wasm": ("backtest-",),
    "backtest": ("backtest-",),
}

TEST_PATTERN = re.compile(r"^\s*test(?:\.only)?\(", re.MULTILINE)
IMPORT_PATTERN = re.compile(r"""(?:from|import)\s+["'](\.[^"']+)["']""")


def available_specs(root):
    e2e_dir = root / "web/e2e"
    if not e2e_dir.is_dir():
        return []
    found = (f"e2e/{path.name}" for path in e2e_dir.glob("*.spec.ts"))
    return sorted(spec for spec in found if spec not in MEASURE_ONLY_SPECS)


def changed_files_in_repo(root, base="origin/main"):
    if not base or base.startswith("-"):
        raise ValueError(f"비교할 git 기준이 올바르지 않습니다: {base!r}")
    ref_check = subprocess.run(
        ["git", "rev-parse", "--verify", "--quiet", "--end-of-options", base],
        cwd=root,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    if ref_check.returncode != 0:
        raise ValueError(f"비교할 git 기준을 찾을 수 없습니다: {base}")
    paths = set()
    diff = subprocess.run(
        ["git", "diff", "--name-only", "--no-renames", "-z", f"{base}...HEAD"],
        cwd=root,
        text=True,
        encoding="utf-8",
        capture_output=True,
    )
    if diff.returncode != 0:
        raise ValueError(f"git diff 실행 실패({base}): {diff.stderr.strip()}")
    paths.update(entry for entry in diff.stdout.split("\x00") if entry)
    status = subprocess.run(
        ["git", "-c", "core.quotepath=false", "status", "--porcelain", "--no-renames", "-uall", "-z"],
        cwd=root,
        text=True,
        encoding="utf-8",
        capture_output=True,
    )
    if status.returncode != 0:
        raise ValueError(f"git status 실행 실패: {status.stderr.strip()}")
    paths.update(entry[3:] for entry in status.stdout.split("\x00") if len(entry) >= 4)
    return sorted(paths)


def resolve_ts_import(source_file, specifier):
    target = (source_file.parent / specifier).resolve()
    candidates = [target]
    if target.suffix not in (".ts", ".tsx"):
        candidates.extend([
            target.with_suffix(".ts"),
            target.with_suffix(".tsx"),
            target / "index.ts",
            target / "index.tsx",
        ])
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def direct_import_importers(root, spec_files):
    importers = {}
    resolved_root = root.resolve()
    deps_cache = {}

    def relative_deps(file_path):
        cached = deps_cache.get(file_path)
        if cached is not None:
            return cached
        try:
            text = file_path.read_text(encoding="utf-8")
        except OSError:
            deps_cache[file_path] = ()
            return ()
        deps = []
        for match in IMPORT_PATTERN.finditer(text):
            resolved = resolve_ts_import(file_path, match.group(1))
            if resolved is not None:
                deps.append(resolved)
        deps_cache[file_path] = tuple(deps)
        return deps_cache[file_path]

    for spec in spec_files:
        spec_path = (root / "web" / spec).resolve()
        queue = list(relative_deps(spec_path))
        visited = set(queue)
        while queue:
            target = queue.pop()
            try:
                rel = target.relative_to(resolved_root).as_posix()
            except ValueError:
                continue
            importers.setdefault(rel, set()).add(spec)
            if rel.startswith(("web/e2e/", "web/dev/")):
                for child in relative_deps(target):
                    if child not in visited:
                        visited.add(child)
                        queue.append(child)
    return importers


def domain_prefixes_for(path):
    parts = Path(path).parts
    if len(parts) >= 4 and parts[:3] == ("web", "src", "features"):
        feature = parts[3]
        if feature in FEATURE_SPEC_PREFIXES:
            return FEATURE_SPEC_PREFIXES[feature]
        return (feature,)
    if len(parts) >= 3 and parts[:2] == ("web", "src"):
        area = parts[2]
        if area == "chart" and len(parts) >= 4:
            sub = Path(parts[3]).stem
            if sub in CHART_SUBDIR_PREFIXES:
                return CHART_SUBDIR_PREFIXES[sub]
            if sub in ("settings", "snapshot"):
                return ("chart-settings", "chart-period-settings", "chart-display", "chart-day-cutoff")
            if sub in ("financials",):
                return ("financial", "quarter-year")
            return ("chart-", "legend-", "axis-", "compare", "day-separators", "regular-hours")
        if area == "orders":
            return ("direct-", "order-lock", "sunset", "vault")
        if area in ("vault", "vault-client"):
            return ("vault", "direct-")
        if area == "public-mode":
            return ("public-", "phone-", "landing", "similar-public")
        if area == "feed":
            return ("feed-", "direct-feed", "realtime")
        if area == "replay":
            return ("book-replay", "tick-replay", "workspace-tick-replay", "phone-replay", "chart-replay-bar", "group-replay", "replay-window")
        if area == "layout":
            return ("win-canvas", "win-layouts", "pane-merge-dnd")
        if area == "persist":
            return ("restore", "boot-states")
    if len(parts) >= 2 and parts[0] == "crates":
        return CRATE_SPEC_PREFIXES.get(parts[1], ())
    if parts == ("web", "e2e", "fixtures", "broker-args.ts"):
        return ("desktop-kis", "desktop-toss", "direct-", "order-lock", "sunset", "vault-engine", "vault-restore-broker")
    return ()


def matching_specs_by_prefix(specs, prefixes):
    if not prefixes:
        return []
    matched = []
    for spec in specs:
        stem = Path(spec).name.removesuffix(".spec.ts")
        if any(stem.startswith(prefix) or f"-{prefix}" in stem for prefix in prefixes):
            matched.append(spec)
    return matched


def by_hits(specs):
    return [spec for spec, _ in Counter(specs).most_common()]


def affected_specs(root, specs, changed_paths):
    spec_set = set(specs)
    direct_specs = []
    domain_specs = []
    broad_specs = []
    importers = direct_import_importers(root, specs)

    for path in changed_paths:
        if path.startswith("web/e2e/") and path.endswith(".spec.ts"):
            rel = path[len("web/"):]
            if rel in spec_set:
                direct_specs.append(rel)
            continue
        direct_users = sorted(importers.get(path, ()))
        matched = matching_specs_by_prefix(specs, domain_prefixes_for(path))
        if len(direct_users) > BROAD_IMPORT_THRESHOLD:
            broad_specs.extend(sorted(direct_users, key=lambda spec: spec not in CORE_E2E_SPECS))
            domain_specs.extend(matched)
        else:
            domain_specs.extend(dict.fromkeys([*direct_users, *matched]))
    return list(dict.fromkeys(direct_specs)), list(dict.fromkeys([*by_hits(domain_specs), *by_hits(broad_specs)]))


def count_tests(root, spec):
    return len(TEST_PATTERN.findall((root / "web" / spec).read_text(encoding="utf-8")))


def within_limits(root, direct, candidates):
    slots = MAX_SELECTED_SPECS - len(direct)
    tests = MAX_SELECTED_TESTS - sum(count_tests(root, spec) for spec in direct)
    kept = []
    for spec in candidates:
        count = count_tests(root, spec)
        if len(kept) < slots and count <= tests:
            kept.append(spec)
            tests -= count
    return kept


def select_e2e_specs(root, base, changed, core):
    specs = available_specs(root)
    core = [spec for spec in core if spec in specs]
    changed_paths = changed_files_in_repo(root, base) if changed is None else sorted(set(changed))
    direct_specs, related = affected_specs(root, specs, changed_paths)
    chosen = list(dict.fromkeys([*direct_specs, *core]))
    candidates = [spec for spec in related if spec not in chosen]
    affected = within_limits(root, direct_specs, candidates)
    return {
        "specs": [*chosen, *affected],
        "core": core,
        "direct": direct_specs,
        "affected": affected,
        "omitted": [spec for spec in candidates if spec not in affected],
        "changed": changed_paths,
    }


def select_quick_e2e_specs(root, base="origin/main", changed=None):
    return select_e2e_specs(root, base, changed, CORE_E2E_SPECS)


def select_changed_e2e_specs(root, base="origin/main", changed=None):
    return select_e2e_specs(root, base, changed, ())
