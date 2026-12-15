import argparse
import contextlib
import os
from pathlib import Path
import subprocess
import sys


ROOT = Path(__file__).resolve().parent.parent
CACHE_HIT_ENV = "RUST_CACHE_HIT"
CUSTOM_BUILD_FAILURE = "failed to run custom build command for"
TAURI_SYS_GLOBS = ("libwebkit2gtk_sys-*", "libgtk_sys-*", "libsoup3_sys-*")
TAURI_APT_PACKAGES = (
    "libwebkit2gtk-4.1-dev",
    "libsoup-3.0-dev",
    "libjavascriptcoregtk-4.1-dev",
    "libgtk-3-dev",
    "librsvg2-dev",
    "libayatana-appindicator3-dev",
    "libssl-dev",
    "pkg-config",
)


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


def install_tauri_deps():
    prefix = ["sudo", "env", "DEBIAN_FRONTEND=noninteractive", "NEEDRESTART_MODE=l"]
    subprocess.run([*prefix, "apt-get", "update"], check=True)
    subprocess.run(
        [*prefix, "apt-get", "install", "-y", "--no-install-recommends", *TAURI_APT_PACKAGES],
        check=True,
    )


def missing_tauri_packages():
    missing = []
    for package in TAURI_APT_PACKAGES:
        result = subprocess.run(
            ["dpkg-query", "-W", "-f=${Status}", package],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            check=False,
        )
        if result.returncode != 0 or result.stdout.strip() != "install ok installed":
            missing.append(package)
    return missing


def has_cached_tauri_sys_crates(root):
    deps_dir = root / "desktop" / "src-tauri" / "target" / "debug" / "deps"
    return deps_dir.is_dir() and all(any(deps_dir.glob(pattern)) for pattern in TAURI_SYS_GLOBS)


def prepare(root, cache_hit):
    if cache_hit and has_cached_tauri_sys_crates(root):
        print("Cached Tauri sys crates present; skipping apt-get", flush=True)
        return 0
    install_tauri_deps()
    return 0


def run_cargo_check(desktop_dir, *, capture=False):
    command = ["cargo", "check", "--locked"]
    if not capture:
        return subprocess.run(command, cwd=desktop_dir, check=False).returncode, ""
    captured = []
    process = subprocess.Popen(
        command,
        cwd=desktop_dir,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
    )
    try:
        for line in process.stdout:
            sys.stdout.write(line)
            sys.stdout.flush()
            captured.append(line)
        rc = process.wait()
    except BaseException:
        if process.poll() is None:
            with contextlib.suppress(OSError):
                process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                with contextlib.suppress(OSError):
                    process.kill()
                with contextlib.suppress(OSError):
                    process.wait(timeout=5)
        raise
    finally:
        if process.stdout is not None:
            process.stdout.close()
    return rc, "".join(captured)


def stop_sccache_server():
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        subprocess.run(
            ["sccache", "--stop-server"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )


def check(root):
    desktop_dir = root / "desktop" / "src-tauri"
    try:
        rc, output = run_cargo_check(desktop_dir, capture=True)
        if rc != 0 and CUSTOM_BUILD_FAILURE in output and missing_tauri_packages():
            install_tauri_deps()
            rc, _ = run_cargo_check(desktop_dir, capture=False)
        return rc
    finally:
        stop_sccache_server()


def main(argv=None):
    parser = argparse.ArgumentParser(description="Prepare Tauri dependencies and run desktop Cargo check")
    subparsers = parser.add_subparsers(dest="action", required=True)
    prepare_parser = subparsers.add_parser("prepare", help="Install Tauri system packages unless cached sys crates exist")
    prepare_parser.add_argument(
        "--cache-hit",
        default=None,
        help="Whether rust-cache hit (true or false; defaults to RUST_CACHE_HIT)",
    )
    subparsers.add_parser("check", help="Run cargo check --locked in desktop/src-tauri with apt fallback")
    args = parser.parse_args(argv)
    if args.action == "prepare":
        return prepare(ROOT, resolve_cache_hit(args.cache_hit))
    return check(ROOT)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"ci-desktop-check: {error}", file=sys.stderr)
        sys.exit(1)
