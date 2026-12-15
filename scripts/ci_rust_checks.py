import argparse
import contextlib
from dataclasses import dataclass
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import evidence


CLIPPY_CHECK = ("clippy", ["cargo", "clippy", "--workspace", "--all-targets", "--", "-D", "warnings"])
DEPLOY_CHECKS = (
    ("server-build", ["cargo", "check", "-p", "server", "--lib", "--bins"]),
    ("multiuser-build", ["cargo", "check", "-p", "server", "-p", "api", "-p", "feed-hub", "--lib", "--bins"]),
    ("collector-build", ["cargo", "check", "-p", "collector", "--lib", "--bins"]),
)
ALL_CHECKS = (CLIPPY_CHECK, *DEPLOY_CHECKS)
CACHE_HIT_ENV = "RUST_CACHE_HIT"
CLIPPY_BUILD_JOBS = "3"
DEPLOY_BUILD_JOBS = "2"
PARALLEL_COMPILE_SLOTS = "2"


@dataclass(frozen=True)
class CheckResult:
    name: str
    returncode: int
    elapsed_seconds: int
    log_path: Path | None = None


class ExecutionState:
    def __init__(self):
        self.lock = threading.Lock()
        self.stop_event = threading.Event()
        self.active_children = set()
        self.results = {}


def parse_cache_hit(raw):
    normalized = raw.strip().lower()
    if normalized == "true":
        return True
    if normalized == "false":
        return False
    raise ValueError(f"cache-hit must be true or false: {raw!r}")


def resolve_cache_hit(cli_value, environment=None):
    if cli_value is not None:
        return parse_cache_hit(cli_value)
    env = os.environ if environment is None else environment
    raw = env.get(CACHE_HIT_ENV)
    if raw is None or raw.strip() == "":
        return False
    return parse_cache_hit(raw)


def runner_temp_dir(environment=None):
    env = os.environ if environment is None else environment
    raw = env.get("RUNNER_TEMP")
    return Path(raw if raw else tempfile.gettempdir()).resolve()


def is_mountpoint(path):
    return subprocess.run(
        ["mountpoint", "-q", str(path)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    ).returncode == 0


def mount_overlay(lower_dir, upper_dir, work_dir, merged_dir):
    subprocess.run(
        [
            "sudo",
            "mount",
            "-t",
            "overlay",
            "overlay",
            "-o",
            f"lowerdir={lower_dir},upperdir={upper_dir},workdir={work_dir}",
            str(merged_dir),
        ],
        check=True,
    )


def unmount_overlay(merged_dir):
    if not is_mountpoint(merged_dir):
        return
    if subprocess.run(["sudo", "umount", str(merged_dir)], check=False).returncode != 0:
        subprocess.run(["sudo", "umount", "-l", str(merged_dir)], check=False)


def clean_directory(path):
    if not path.exists() and not path.is_symlink():
        return
    if path.is_symlink():
        path.unlink()
        return
    try:
        shutil.rmtree(path)
    except PermissionError:
        subprocess.run(["sudo", "rm", "-rf", str(path)], check=True)


def stop_active_children(state, threads):
    state.stop_event.set()
    with state.lock:
        children = list(state.active_children)
    for child in children:
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            evidence.stop_process(child)
    for thread in threads:
        thread.join()


def run_dev_check(root, name, command, env, state=None, *, log_path=None):
    if state is not None and state.stop_event.is_set():
        return None
    started = time.monotonic()
    dev_command = [sys.executable, str(root / "scripts" / "dev.py"), *command]
    rc = 1
    with (
        log_path.open("w", encoding="utf-8", errors="replace")
        if log_path is not None
        else contextlib.nullcontext()
    ) as log_stream:
        process = None
        try:
            popen_kwargs = {
                "cwd": root,
                "env": env,
                "start_new_session": True,
            }
            if log_stream is not None:
                popen_kwargs["stdout"] = log_stream
                popen_kwargs["stderr"] = subprocess.STDOUT
            if state is not None:
                with state.lock:
                    if state.stop_event.is_set():
                        return None
                    process = subprocess.Popen(dev_command, **popen_kwargs)
                    state.active_children.add(process)
            else:
                process = subprocess.Popen(dev_command, **popen_kwargs)
            rc = process.wait()
        except OSError as error:
            if log_stream is not None:
                log_stream.write(f"Failed to start {name}: {error}\n")
            else:
                print(f"Failed to start {name}: {error}", file=sys.stderr, flush=True)
            rc = 1
        except BaseException:
            if process is not None and process.poll() is None:
                with contextlib.suppress(OSError, subprocess.SubprocessError):
                    evidence.stop_process(process)
            raise
        finally:
            if process is not None and state is not None:
                with state.lock:
                    state.active_children.discard(process)
    result = CheckResult(name=name, returncode=rc, elapsed_seconds=int(time.monotonic() - started), log_path=log_path)
    if state is not None:
        with state.lock:
            state.results[name] = result
    return result


def run_worker(root, checks, target_dir, build_jobs, evidence_root, log_dir, base_env, state, dev_cache_dir):
    for name, command in checks:
        if state.stop_event.is_set():
            return
        env = {
            **base_env,
            "VALLY_DEV_CACHE_DIR": base_env.get("VALLY_DEV_CACHE_DIR") or str(dev_cache_dir),
            "VALLY_COMPILE_SLOTS": PARALLEL_COMPILE_SLOTS,
            "VALLY_CARGO_TARGET_DIR": str(target_dir),
            "VALLY_CARGO_BUILD_JOBS": build_jobs,
            "VALLY_EVIDENCE_DIR": str(evidence_root / name),
        }
        run_dev_check(root, name, command, env, state, log_path=log_dir / f"{name}.log")


def report_parallel_results(results, log_dir):
    overall_rc = 0
    summary_parts = []
    for name, _ in ALL_CHECKS:
        result = results.get(name, CheckResult(name=name, returncode=1, elapsed_seconds=0, log_path=log_dir / f"{name}.log"))
        if result.returncode != 0:
            overall_rc = 1
        print(f"::group::{name} ({result.elapsed_seconds}s, exit {result.returncode})", flush=True)
        if result.log_path is not None and result.log_path.is_file():
            content = result.log_path.read_text(encoding="utf-8", errors="replace")
            if content:
                print(content, end="" if content.endswith("\n") else "\n", flush=True)
        print("::endgroup::", flush=True)
        if result.returncode != 0:
            print(f"::error::{name} failed in {result.elapsed_seconds}s (exit {result.returncode})", flush=True)
        summary_parts.append(f"{name}={result.elapsed_seconds}s(exit={result.returncode})")
    print(f"Parallel rust-checks summary: {' '.join(summary_parts)}", flush=True)
    return overall_rc


def run_parallel(root, temp_root, environment):
    overlay_root = temp_root / "rust-checks-overlays"
    evidence_root = temp_root / "rust-checks-evidence"
    log_dir = temp_root / "rust-checks-logs"
    clippy_dir = overlay_root / "clippy"
    deploy_dir = overlay_root / "deploy"
    clippy_merged = clippy_dir / "merged"
    deploy_merged = deploy_dir / "merged"
    merged_dirs = (clippy_merged, deploy_merged)

    lower_dir = root / "target"
    lower_dir.mkdir(parents=True, exist_ok=True)

    for merged in merged_dirs:
        unmount_overlay(merged)
    for path in (overlay_root, evidence_root, log_dir):
        clean_directory(path)

    for base in (clippy_dir, deploy_dir):
        for sub in ("upper", "work", "merged"):
            (base / sub).mkdir(parents=True, exist_ok=True)
    evidence_root.mkdir(parents=True, exist_ok=True)
    log_dir.mkdir(parents=True, exist_ok=True)

    state = ExecutionState()
    threads = []
    with evidence.interrupts():
        try:
            mount_overlay(lower_dir, clippy_dir / "upper", clippy_dir / "work", clippy_merged)
            mount_overlay(lower_dir, deploy_dir / "upper", deploy_dir / "work", deploy_merged)

            dev_cache_dir = temp_root / "vally-dev-cache"
            clippy_thread = threading.Thread(
                target=run_worker,
                args=(root, (CLIPPY_CHECK,), clippy_merged, CLIPPY_BUILD_JOBS, evidence_root, log_dir, environment, state, dev_cache_dir),
            )
            deploy_thread = threading.Thread(
                target=run_worker,
                args=(root, DEPLOY_CHECKS, deploy_merged, DEPLOY_BUILD_JOBS, evidence_root, log_dir, environment, state, dev_cache_dir),
            )
            threads = [clippy_thread, deploy_thread]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
        finally:
            stop_active_children(state, threads)
            for merged in merged_dirs:
                with contextlib.suppress(OSError, subprocess.SubprocessError):
                    unmount_overlay(merged)
    return report_parallel_results(state.results, log_dir)


def run_sequential(root, environment):
    env = {key: value for key, value in environment.items() if key != "VALLY_CARGO_TARGET_DIR"}
    overall_rc = 0
    with evidence.interrupts():
        for name, command in ALL_CHECKS:
            print(f"::group::{name}", flush=True)
            try:
                result = run_dev_check(root, name, command, env)
            finally:
                print("::endgroup::", flush=True)
            if result is None or result.returncode != 0:
                overall_rc = 1
                if result is not None:
                    print(f"::error::{name} failed in {result.elapsed_seconds}s (exit {result.returncode})", flush=True)
    return overall_rc


def run(root, cache_hit, *, temp_root=None, environment=None):
    env = os.environ if environment is None else environment
    if cache_hit:
        resolved_temp = runner_temp_dir(env) if temp_root is None else Path(temp_root).resolve()
        return run_parallel(root, resolved_temp, env)
    return run_sequential(root, env)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Run CI Rust clippy and deploy bundle checks")
    parser.add_argument("--cache-hit", default=None, help="Whether rust-cache hit (true or false; defaults to RUST_CACHE_HIT)")
    args = parser.parse_args(argv)
    cache_hit = resolve_cache_hit(args.cache_hit)
    root = SCRIPTS_DIR.parent
    return run(root, cache_hit)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"ci-rust-checks: {error}", file=sys.stderr)
        sys.exit(1)
