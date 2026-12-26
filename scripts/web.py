#!/usr/bin/env python3
import argparse
import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import tempfile
import tomllib

import dev
import e2e_queue
import e2e_rules
import e2e_select
import evidence


MAX_E2E_WORKERS = 12
DEFAULT_E2E_WORKERS = 8
WORKER_PERCENT = re.compile(r"(\d+(?:\.\d+)?)%")
KEPT_PASSED_RUNS = 5
KEPT_FAILED_RUNS = 10
STALE_RUN_SECONDS = 6 * 60 * 60
RUN_DIRECTORY_NAME = re.compile(r"([a-z0-9]+)-.+")


def run_directory_state(directory, now):
    modified = directory.stat().st_mtime
    manifest_path = directory / "manifest.json"
    try:
        manifest = json.loads(manifest_path.read_text())
        status = manifest["status"]
        manifest_modified = manifest_path.stat().st_mtime
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        status, manifest_modified = None, modified
    started = manifest.get("started_at") if status is not None and isinstance(manifest, dict) else None
    order = modified
    if isinstance(started, (int, float)):
        with contextlib.suppress(OverflowError):
            if math.isfinite(started):
                order = started
    if status == "passed":
        return "passed", order
    if status in (None, "running"):
        return ("failed" if now - manifest_modified > STALE_RUN_SECONDS else "protected"), order
    return "failed", order


def web_runs_to_prune(root, now):
    parent = root / "target/web-runs"
    runs = {}
    with os.scandir(parent) as entries:
        for entry in entries:
            kind = RUN_DIRECTORY_NAME.fullmatch(entry.name)
            if not kind or entry.is_symlink() or not entry.is_dir(follow_symlinks=False):
                continue
            try:
                state, order = run_directory_state(Path(entry.path), now)
            except OSError:
                continue
            runs.setdefault((kind.group(1), state), []).append((order, Path(entry.path)))
    pruned = []
    for (_, state), directories in runs.items():
        kept = {"passed": KEPT_PASSED_RUNS, "failed": KEPT_FAILED_RUNS}.get(state)
        if kept is not None:
            pruned.extend(path for _, path in sorted(directories, key=lambda run: run[0], reverse=True)[kept:])
    return pruned


def directory_bytes(directory):
    total = 0
    for base, _, names in os.walk(directory):
        for name in names:
            with contextlib.suppress(OSError):
                total += os.lstat(os.path.join(base, name)).st_size
    return total


def prune_web_runs(root):
    removed = 0
    freed = 0
    try:
        for directory in web_runs_to_prune(root, time.time()):
            size = directory_bytes(directory)
            try:
                shutil.rmtree(directory)
            except FileNotFoundError:
                continue
            except OSError as error:
                print(f"dev-web: 경고: web-runs 정리 실패 {directory.name}: {evidence.clean(str(error))}", file=sys.stderr, flush=True)
                continue
            removed += 1
            freed += size
    except FileNotFoundError:
        return
    except OSError as error:
        print(f"dev-web: 경고: web-runs 정리 실패: {evidence.clean(str(error))}", file=sys.stderr, flush=True)
    if removed:
        print(f"dev-web: target/web-runs 정리: {removed}개 삭제 (약 {freed / 2**20:.0f}MiB). 종류마다 통과 {KEPT_PASSED_RUNS}개·실패 {KEPT_FAILED_RUNS}개만 남긴다", file=sys.stderr, flush=True)


def requested_workers(value):
    if value.isdecimal():
        return int(value)
    percent = WORKER_PERCENT.fullmatch(value)
    if percent:
        return max(1, int((os.cpu_count() or 1) * float(percent.group(1)) / 100))
    return None


def capped_worker_options(options):
    kept = []
    last = None
    index = 0
    while index < len(options):
        option = options[index]
        value = None
        if option.startswith("--workers="):
            value = option[len("--workers="):]
        elif option in ("--workers", "-j"):
            if index + 1 >= len(options):
                return options
            index += 1
            value = options[index]
        elif option.startswith("-j") and len(option) > 2:
            value = option[2:]
        else:
            kept.append(option)
        if value is not None:
            last = value
        index += 1
    if last is None:
        return [*kept, f"--workers={DEFAULT_E2E_WORKERS}"]
    count = requested_workers(last)
    if count is None:
        return options
    if count > MAX_E2E_WORKERS:
        print(f"dev-web: e2e worker {last}개 요청을 상한 {MAX_E2E_WORKERS}개로 줄입니다", flush=True)
        count = MAX_E2E_WORKERS
    return [*kept, f"--workers={count}"]


WASM_PACKAGES = (("indicators-wasm", "indicators"), ("script-wasm", "script"), ("engine-wasm", "engine"), ("journal-wasm", "journal"))


def wasm_files(name):
    return {f"{name}.js", f"{name}.d.ts", f"{name}_bg.wasm", f"{name}_bg.wasm.d.ts"}


WASM_FILES = wasm_files("indicators")


def run(command, cwd, environment):
    print(f"dev-web: {evidence.clean(subprocess.list2cmdline(command))}", flush=True)
    evidence.command(command, cwd, environment)


def environment_for(root, temporary):
    temporary.mkdir(parents=True, exist_ok=True)
    environment = os.environ.copy()
    browser_temporary = root / "target/t"
    browser_temporary.mkdir(parents=True, exist_ok=True)
    environment["TMPDIR"] = str(browser_temporary.resolve())
    environment["CARGO_TARGET_DIR"] = str(root / "target")
    environment["CARGO_BUILD_JOBS"] = "4"
    return environment


def wasm_packages(root):
    workspace = tomllib.loads((root / "Cargo.toml").read_text()).get("workspace", {}).get("dependencies", {})
    pending = [root / "crates" / crate for crate, _ in WASM_PACKAGES]
    packages = set()
    while pending:
        package = pending.pop().resolve()
        if package in packages:
            continue
        packages.add(package)
        manifest = tomllib.loads((package / "Cargo.toml").read_text())
        owners = [manifest, *manifest.get("target", {}).values()]
        for owner in owners:
            for kind in ("dependencies", "build-dependencies"):
                for name, dependency in owner.get(kind, {}).items():
                    base = package
                    if isinstance(dependency, dict) and dependency.get("workspace"):
                        dependency = workspace[name]
                        base = root
                    if isinstance(dependency, dict) and "path" in dependency:
                        pending.append(base / dependency["path"])
    return packages


def wasm_environment(environment):
    return {**environment, "CARGO_BUILD_TARGET": "wasm32-unknown-unknown", "CARGO_PROFILE_RELEASE_LTO": "true", "CARGO_PROFILE_RELEASE_CODEGEN_UNITS": "1", "CARGO_PROFILE_RELEASE_OPT_LEVEL": "s"}


def wasm_tools(root):
    return {"rustc": dev.output(["rustc", "-vV"], root), "wasm-pack": dev.output(["wasm-pack", "--version"], root)}


def wasm_key(root, environment, tools):
    files = {root / "Cargo.toml", root / "Cargo.lock", root / "scripts/web.py", root / "scripts/dev.py", root / "web/scripts/build-wasm.sh"}
    files.update(dev.cargo_configs(root, environment))
    files.update(path for name in ("rust-toolchain", "rust-toolchain.toml") if (path := root / name).is_file())
    for package in wasm_packages(root):
        for base, directories, names in os.walk(package):
            if Path(base) == package:
                directories[:] = [name for name in directories if name != "target"]
            files.update(Path(base) / name for name in names if (Path(base) / name).is_file())
    key = hashlib.sha256()
    for path in sorted(files):
        name = path.relative_to(root).as_posix() if path.is_relative_to(root) else str(path)
        key.update(name.encode() + b"\0" + bytes.fromhex(dev.digest(path)))
    build_env = {name: value for name, value in environment.items() if name.startswith(dev.BUILD_ENV_PREFIXES) and name not in dev.LOCAL_BUILD_ENV}
    key.update(json.dumps({"format": 1, "tools": tools, "environment": build_env}, sort_keys=True).encode())
    return key.hexdigest()


def package_hashes(package, name):
    files = {path.relative_to(package).as_posix(): dev.digest(path) for path in package.rglob("*") if path.is_file()}
    if not wasm_files(name).issubset(files):
        raise ValueError("WASM 패키지의 필수 파일이 빠졌습니다")
    with (package / f"{name}_bg.wasm").open("rb") as stream:
        if stream.read(4) != b"\0asm":
            raise ValueError("WASM 산출물이 올바르지 않습니다")
    return files


def wasm_output(root, name):
    return root / "web/src/wasm" / name


def wasm_artifact(name):
    return "wasm" if name == "indicators" else f"wasm-{name}"


def valid_wasm(root, key):
    try:
        state = json.loads((root / "target/web/wasm.json").read_text())
        return state["key"] == key and all(state["outputs"][name] == package_hashes(wasm_output(root, name), name) for _, name in WASM_PACKAGES)
    except (OSError, ValueError, KeyError, TypeError):
        return False


def run_wasm_pack(root, destination, environment, crate, name):
    run(["wasm-pack", "build", str(root / "crates" / crate), "--release", "--target", "web", "--out-name", name, "--out-dir", str(destination), "--no-pack", "--no-gitignore", "--", "--locked"], root, environment)


def record_wasm(root, execution, key):
    for _, name in WASM_PACKAGES:
        evidence.artifact(wasm_artifact(name), wasm_output(root, name), execution, key)


def ensure_wasm(root, environment):
    environment = wasm_environment(environment)
    tools = wasm_tools(root)
    key = wasm_key(root, environment, tools)
    if valid_wasm(root, key):
        print("dev-web: WASM 재사용 (컴파일 잠금 생략)", flush=True)
        record_wasm(root, "reused", key)
        return
    lock = dev.compile_lock_path(root)
    print(f"dev-web: WASM 준비 / 컴파일 잠금({lock.name}) 대기", flush=True)
    with dev.locked(lock):
        key = wasm_key(root, environment, tools)
        if valid_wasm(root, key):
            print("dev-web: 다른 요청이 준비한 WASM 재사용", flush=True)
            record_wasm(root, "reused", key)
            return
        parent = root / "web/src/wasm"
        parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".indicators-", dir=parent) as temporary:
            staged = Path(temporary)
            outputs = {}
            for crate, name in WASM_PACKAGES:
                package = staged / "package" / name
                run_wasm_pack(root, package, environment, crate, name)
                outputs[name] = package_hashes(package, name)
            if wasm_key(root, environment, tools) != key:
                raise ValueError("WASM 빌드 중 입력이 바뀌어 산출물을 게시하지 않았습니다. 다시 실행하세요")
            moved = []
            try:
                for _, name in WASM_PACKAGES:
                    output = wasm_output(root, name)
                    backup = staged / "previous" / name
                    backup.parent.mkdir(parents=True, exist_ok=True)
                    if output.exists():
                        output.rename(backup)
                    moved.append((output, backup))
                    (staged / "package" / name).rename(output)
            except OSError:
                for output, backup in moved:
                    if backup.exists():
                        if output.exists():
                            shutil.rmtree(output)
                        backup.rename(output)
                raise
            state = staged / "wasm.json"
            state.write_text(json.dumps({"key": key, "outputs": outputs}, sort_keys=True))
            dev.install(state, root / "target/web/wasm.json")
        print("dev-web: WASM 준비 완료", flush=True)
        record_wasm(root, "direct", key)


def prepare_web(root, environment):
    record = evidence.ACTIVE
    with record.step("dependencies") if record else contextlib.nullcontext():
        run(["pnpm", "install", "--frozen-lockfile"], root / "web", environment)
    with record.step("wasm") if record else contextlib.nullcontext():
        ensure_wasm(root, environment)
    with record.step("types") if record else contextlib.nullcontext():
        run([str(root / "web/node_modules/.bin/tsc"), "-b"], root / "web", environment)


def check_web(root, arguments):
    prune_web_runs(root)
    with evidence.Run(root, "check", ["web.py", "check", *arguments]) as record:
        record.plan("e2e-rules", "dependencies", "wasm", "types", "vitest")
        with record.step("e2e-rules"):
            problems = e2e_rules.check(root)
            if problems:
                print("\n".join(problems), flush=True)
                raise ValueError(f"e2e 시험 규칙 위반 {len(problems)}건")
        environment = environment_for(root, record.directory / "tmp")
        prepare_web(root, environment)
        with record.step("vitest"):
            run([str(root / "web/node_modules/.bin/vitest"), "run", *arguments], root / "web", environment)


def prepare_dart(root, environment, record):
    with record.step("server"):
        run([sys.executable, str(root / "scripts/dev.py"), "build", "--bin", "dart-smoke"], root, {**environment, "VALLY_EVIDENCE_DIR": str(record.directory / "server-build")})
        state = json.loads((record.directory / "server-build/manifest.json").read_text())
        if state["status"] != "passed" or state["source"] != record.data["source"] or state["source_after"] != record.data["source"]:
            raise ValueError("서버 준비 입력이 이번 실행의 시작 source와 다릅니다")
        for name, artifact in state["artifacts"].items():
            origin = Path(artifact["path"])
            destination = record.directory / "bin"
            for filename, expected in artifact["sha256"].items():
                target = destination / filename
                dev.install(origin / filename if origin.is_dir() else origin, target)
                if dev.digest(target) != expected:
                    raise ValueError("서버 실행별 사본이 검증한 산출물과 다릅니다")
            record.artifact(name, destination if origin.is_dir() else destination / origin.name, artifact["execution"], artifact["key"], files=artifact.get("files"))
            record.data["artifacts"][name]["origin"] = str(origin)
        for filename in ("dart-smoke",):
            if not (record.directory / "bin" / filename).is_file():
                raise ValueError("검증한 서버 실행 파일이 빠졌습니다")



def prepare_e2e(root, environment, record):
    prepare_web(root, environment)
    with record.step("ui"):
        run([str(root / "web/node_modules/.bin/vite"), "build", "--outDir", str(record.directory / "dist"), "--emptyOutDir"], root / "web", environment)
        if not (record.directory / "dist/index.html").is_file():
            raise ValueError("현재 UI 빌드가 index.html을 만들지 않았습니다")
        record.artifact("ui", record.directory / "dist", "direct", record.data["source"]["sha256"])


def resolve_e2e_options(root, arguments):
    quick = False
    changed = False
    saw_base = False
    base = "origin/main"
    rest = []
    index = 0
    while index < len(arguments):
        arg = arguments[index]
        if arg == "--quick":
            quick = True
        elif arg == "--changed":
            changed = True
        elif arg.startswith("--base="):
            saw_base = True
            base = arg[len("--base="):]
            if not base or base.startswith("-"):
                raise ValueError("--base 뒤에 비교할 git 기준을 적으세요")
        elif arg == "--base":
            if index + 1 >= len(arguments):
                raise ValueError("--base 뒤에 비교할 git 기준을 적으세요")
            index += 1
            saw_base = True
            base = arguments[index]
            if not base or base.startswith("-"):
                raise ValueError("--base 뒤에 비교할 git 기준을 적으세요")
        else:
            rest.append(arg)
        index += 1
    if quick and changed:
        raise ValueError("--quick과 --changed는 함께 쓸 수 없습니다")
    if changed:
        return resolve_changed_options(e2e_select.select_changed_e2e_specs(root, base=base), rest)
    if not quick:
        if saw_base:
            raise ValueError("--base는 --quick이나 --changed와 함께 사용하세요")
        return rest
    selection = e2e_select.select_quick_e2e_specs(root, base=base)
    report_selection("빠른", selection)
    return with_selected_specs(selection["specs"], rest)


def with_selected_specs(specs, rest):
    return [*specs, *(item for item in rest if item.startswith("-") or item not in specs)]


def report_selection(kind, selection):
    counts = [f"핵심 {len(selection['core'])}"] if selection["core"] else []
    counts += [f"직접 {len(selection['direct'])}", f"영향 {len(selection['affected'])}"]
    print(f"dev-web: {kind} E2E 선택 {len(selection['specs'])}개 ({', '.join(counts)}): {' '.join(selection['specs'])}", flush=True)
    if selection["omitted"]:
        print(f"dev-web: 관련 spec {len(selection['omitted'])}개는 상한(파일 {e2e_select.MAX_SELECTED_SPECS}개·시험 약 {e2e_select.MAX_SELECTED_TESTS}개)을 넘어 돌리지 않습니다. 배포 전 전체 E2E에서 확인합니다", flush=True)


def resolve_changed_options(selection, rest):
    if not selection["specs"] and not any(item.endswith(".spec.ts") for item in rest):
        print("dev-web: 바뀐 것과 관련된 E2E spec이 없어 돌리지 않습니다", flush=True)
        return None
    report_selection("변경", selection)
    return with_selected_specs(selection["specs"], rest)


def run_e2e(root, arguments):
    options = resolve_e2e_options(root, arguments)
    if options is None:
        return
    prune_web_runs(root)
    with evidence.Run(root, "e2e", ["web.py", "e2e", *arguments]) as record:
        directory = record.directory
        record.plan("dependencies", "wasm", "types", "ui", "queue", "static", "playwright")
        environment = environment_for(root, directory / "tmp")
        environment.update({"VALLY_E2E_STATIC_DIR": str(directory / "dist"), "PLAYWRIGHT_HTML_OUTPUT_DIR": str(directory / "report"), "PLAYWRIGHT_HTML_OPEN": "never"})
        if any("@measure" in arg for arg in arguments):
            environment["VALLY_E2E_SOURCEMAP"] = "1"
        prepare_e2e(root, environment, record)
        if not any(arg == "--output" or arg.startswith("--output=") for arg in options):
            options.append(f"--output={directory / 'results'}")
        options = capped_worker_options(options)
        record.data["results"].update(playwright_output=options, report=str(directory / "report"))
        with contextlib.ExitStack() as held:
            with record.step("queue"):
                held.enter_context(e2e_queue.turn(root, lambda message: print(f"dev-web: {message}", flush=True)))
            run_playwright(root, environment, record, options)
        print(f"dev-web: E2E 산출물·결과: {directory}", flush=True)


def run_playwright(root, environment, record, options):
    server = None
    try:
        with record.step("static"):
            verify_ui(root, record)
            environment["VALLY_E2E_PORT"] = "0"
            server = evidence.Process(["node", str(root / "web/e2e/serve.mjs")], environment, record.directory / "static.log", record)
            environment["VALLY_E2E_BASE_URL"] = server.address(time.monotonic() + 30)
        with record.step("playwright"):
            run([str(root / "web/node_modules/.bin/playwright"), "test", *options], root / "web", environment)
            verify_ui(root, record)
    finally:
        if server:
            server.stop()


def verify_ui(root, record):
    record.verify()
    ui = record.data["artifacts"]["ui"]
    if ui["key"] != evidence.source(root)["sha256"] or ui["sha256"] != evidence.hashes(Path(ui["path"])):
        raise ValueError("현재 source와 UI 산출물이 다릅니다. 다시 준비하세요")


def main():
    parser = argparse.ArgumentParser(description="로컬 웹 검사와 브라우저 E2E 준비 자동화")
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("wasm", help="WASM 준비 또는 일치하는 로컬 산출물 재사용")
    check = actions.add_parser("check", help="의존성·WASM·타입 검사·Vitest 실행")
    check.add_argument("arguments", nargs=argparse.REMAINDER)
    e2e = actions.add_parser("e2e", help=f"현재 웹 빌드·독립 정적 호스트 후 Playwright 실행 (--changed 또는 --quick [--base REF], --shard=i/N 등 인수 전달, 기본 worker {DEFAULT_E2E_WORKERS}, 상한 {MAX_E2E_WORKERS})")
    e2e.add_argument("arguments", nargs=argparse.REMAINDER)
    doctor = actions.add_parser("doctor", help="설치·빌드·인증 없이 로컬 Chromium 진단")
    doctor.add_argument("--headed", action="store_true")
    doctor.add_argument("--json", action="store_true", dest="machine")
    live = actions.add_parser("live", help="명시 실행: 독립 재무 서비스 + 실제 DART (005930만)")
    live.add_argument("--mode", choices=("connect", "full"), default="connect")
    live.add_argument("--timeout", type=int, choices=range(10, 601), default=300, metavar="10..600", help="준비 이후 원천 최대 시간 (초), UI 최대 120초 별도")
    live.add_argument("--headed", action="store_true")
    live.add_argument("--key-file", type=Path, help="OPENDART_API_KEY만 메모리로 읽을 파일 (복사하지 않음)")
    args, leading_options = parser.parse_known_args()
    if args.action in ("wasm", "doctor", "live") and leading_options:
        parser.error(f"알 수 없는 인수: {' '.join(leading_options)}")
    arguments = [*leading_options, *getattr(args, "arguments", [])]
    root = Path(__file__).resolve().parent.parent
    if args.action in ("wasm", "doctor", "live"):
        prune_web_runs(root)
    if args.action == "wasm":
        with evidence.Run(root, "wasm", sys.argv):
            ensure_wasm(root, environment_for(root, root / "target/web-tmp"))
    elif args.action == "check":
        check_web(root, arguments)
    elif args.action == "doctor":
        import doctor
        doctor.run_doctor(root, args.headed, args.machine)
    elif args.action == "live":
        import live
        live.run_live(root, args, sys.modules[__name__])
    else:
        run_e2e(root, arguments)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print(f"dev-web: 실패: {evidence.clean(str(error))}", file=sys.stderr)
        sys.exit(1)
