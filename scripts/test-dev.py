import argparse
import contextlib
import fcntl
import hashlib
import importlib.util
import io
import json
import multiprocessing
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("dev", ROOT / "scripts/dev.py")
dev = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dev)


def write_binaries(root, target_dir=None):
    destination = (root / "target" if target_dir is None else Path(target_dir)) / "debug"
    destination.mkdir(parents=True, exist_ok=True)
    for name in dev.BINARIES:
        path = destination / name
        path.write_text(f"#!/bin/sh\nprintf '{name}\\n'\n")
        path.chmod(0o755)


def concurrent_build(root, cache):
    def build():
        with (cache / "build-count").open("a") as stream:
            stream.write("build\n")
        write_binaries(root)
    dev.cached_build(root, cache, "same-inputs", lambda: "same-inputs", build)


def hold_compile_slot(root, common, worker_id, barrier, acquired_queue, slots_full, release_event):
    with patch.object(dev, "output", return_value=str(common)):
        with dev.compile_lock(root, environment={}, poll_interval=0.02) as lock:
            acquired_queue.put((worker_id, lock.name))
            barrier.wait(10)
            if worker_id == 0:
                slots_full.set()
            if not release_event.wait(10):
                raise TimeoutError(f"worker {worker_id} release timed out")


def acquire_compile_slot(root, common, environment, acquired_queue, acquired_event):
    with patch.object(dev, "output", return_value=str(common)):
        with dev.compile_lock(root, environment=environment, poll_interval=0.02) as lock:
            acquired_queue.put(lock.name)
            acquired_event.set()


class DevCacheTest(unittest.TestCase):
    def setUp(self):
        temporary = ROOT / "target/dev-build-tests"
        temporary.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=temporary)
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name) / "worktree"
        self.cache = Path(self.directory.name) / "shared"
        self.root.mkdir()
        self.cache.mkdir()

    @contextlib.contextmanager
    def execute_fixture(self, root):
        library = root / "library"
        library.mkdir()
        (library / "libduckdb.so").write_bytes(b"fixture duckdb")
        builds = []
        def compile_fixture(*args):
            builds.append("compiled")
            write_binaries(root)
        with contextlib.ExitStack() as stack:
            for name, value in (("require_default_target", None), ("toolchain", {"host": "fixture"}), ("load_pin", {}), ("cache_root", self.cache), ("fingerprint", str(root.name)), ("prepare_duckdb", library), ("build_environment", {})):
                stack.enter_context(patch.object(dev, name, return_value=value))
            stack.enter_context(patch.object(dev, "run_cargo", compile_fixture))
            stack.enter_context(patch.object(dev.evidence, "source", return_value={"head": "fixture", "dirty": False, "sha256": "fixed"}))
            yield builds

    def test_empty_bin_direct_retry_and_cache_restore_have_stable_artifact_files(self):
        for binary in dev.BINARIES:
            for bundled in (False, True):
                with self.subTest(binary=binary, bundled=bundled):
                    root = self.root / f"{binary}-bundled-{bundled}"
                    root.mkdir()
                    args = argparse.Namespace(action="build", bin=binary, bundled=bundled)
                    binaries = (binary,)
                    with self.execute_fixture(root) as builds:
                        for attempt in ("direct", "retry", "cache_restore"):
                            if attempt == "cache_restore":
                                shutil.rmtree(root / "target/dev/bin")
                            with dev.evidence.Run(root, "dev-build", ["dev.py", "build"]) as record:
                                dev.execute(root, args)
                            manifest = json.loads((record.directory / "manifest.json").read_text())
                            self.assertEqual(manifest["status"], "passed")
                            self.assertEqual(set(manifest["artifacts"]["server"]["sha256"]), set(binaries))
                            self.assertEqual(manifest["artifacts"]["server"]["execution"], "direct" if attempt == "direct" else "reused")
                            self.assertEqual("duckdb" in manifest["artifacts"], not bundled)
                        self.assertEqual(builds, ["compiled"])

    def test_server_and_duckdb_file_changes_still_fail_after_preparation(self):
        for filename in ("vally-server", "libduckdb.so"):
            with self.subTest(filename=filename):
                root = self.root / filename
                root.mkdir()
                with self.execute_fixture(root), self.assertRaises(ValueError):
                    with dev.evidence.Run(root, "dev-build", ["dev.py", "build"]) as record:
                        dev.execute(root, argparse.Namespace(action="build", bin="vally-server", bundled=False))
                        (root / "target/dev/bin" / filename).write_bytes(b"replaced after preparation")
                manifest = json.loads((record.directory / "manifest.json").read_text())
                self.assertEqual(manifest["status"], "failed")

    def test_identical_worktrees_share_key_but_build_inputs_invalidate(self):
        for name in ("Cargo.toml", "Cargo.lock", "scripts/dev.py", "scripts/duckdb-prebuilt.json", "crates/server/src/main.rs", ".cargo/config.toml"):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(name)
        second = self.root.parent / "second"
        shutil.copytree(self.root, second)
        key = dev.fingerprint(self.root, {"rustc": "same"}, False, {})
        self.assertEqual(key, dev.fingerprint(second, {"rustc": "same"}, False, {}))
        (second / "web").mkdir()
        (second / "web/App.tsx").write_text("new UI")
        self.assertEqual(key, dev.fingerprint(second, {"rustc": "same"}, False, {}))
        (second / "crates/server/target/sqlx").mkdir(parents=True)
        (second / "crates/server/target/sqlx/test.sqlite").write_bytes(b"test output")
        self.assertEqual(key, dev.fingerprint(second, {"rustc": "same"}, False, {}))
        for name in ("crates/server/src/main.rs", "Cargo.lock", ".cargo/config.toml"):
            before = (second / name).read_text()
            (second / name).write_text("changed")
            self.assertNotEqual(key, dev.fingerprint(second, {"rustc": "same"}, False, {}))
            (second / name).write_text(before)
        self.assertNotEqual(key, dev.fingerprint(second, {"rustc": "different"}, False, {}))
        self.assertNotEqual(key, dev.fingerprint(second, {"rustc": "same"}, False, {"RUSTFLAGS": "-C opt-level=1"}))
        self.assertNotEqual(key, dev.fingerprint(second, {"rustc": "same"}, False, {"LIBSQLITE3_FLAGS": "-DHAVE_FDATASYNC=0"}))
        self.assertNotEqual(key, dev.fingerprint(second, {"rustc": "same"}, False, {}, ("vally-server",)))
        self.assertEqual(key, dev.fingerprint(second, {"rustc": "same"}, False, {"CARGO_TARGET_DIR": str(second / "target"), "CARGO_BUILD_JOBS": "8"}))

    def test_custom_target_layout_is_rejected_before_reusing_binaries(self):
        with self.assertRaisesRegex(ValueError, "CARGO_BUILD_TARGET"):
            dev.require_default_target(self.root, {"CARGO_BUILD_TARGET": "x86_64-unknown-linux-gnu"})
        (self.root / ".cargo").mkdir()
        (self.root / ".cargo/config.toml").write_text('[build]\ntarget = "x86_64-unknown-linux-gnu"\n')
        with self.assertRaisesRegex(ValueError, "target 설정"):
            dev.require_default_target(self.root, {})

    def test_binaries_restore_to_new_worktree_and_corruption_rebuilds(self):
        calls = []
        def build():
            calls.append("build")
            write_binaries(self.root)
        dev.cached_build(self.root, self.cache, "key", lambda: "key", build)
        shutil.rmtree(self.root / "target")
        dev.cached_build(self.root, self.cache, "key", lambda: "key", build)
        self.assertEqual(calls, ["build"])
        self.assertTrue((self.root / "target/dev/bin/dart-smoke").is_file())
        (self.cache / "binaries/key/vally-server").write_text("damaged")
        dev.cached_build(self.root, self.cache, "key", lambda: "key", build)
        self.assertEqual(calls, ["build", "build"])

    def test_binding_version_and_user_cargo_config_are_checked(self):
        (self.root / "scripts").mkdir()
        (self.root / "scripts/duckdb-prebuilt.json").write_text(json.dumps({"crate_version": "expected"}))
        (self.root / "Cargo.lock").write_text('[[package]]\nname = "duckdb"\nversion = "different"\n')
        with self.assertRaisesRegex(ValueError, "함께 갱신"):
            dev.load_pin(self.root)
        for name in ("Cargo.toml", "scripts/dev.py"):
            (self.root / name).write_text(name)
        for name in ("crates", ".cargo"):
            (self.root / name).mkdir()
        cargo_home = self.root.parent / "cargo-home"
        cargo_home.mkdir()
        config = cargo_home / "config.toml"
        config.write_text('some = "before"')
        environment = {"CARGO_HOME": str(cargo_home)}
        before = dev.fingerprint(self.root, {}, False, environment)
        config.write_text('some = "after"')
        self.assertNotEqual(before, dev.fingerprint(self.root, {}, False, environment))

    def test_failed_first_build_and_partial_publish_never_become_reusable(self):
        entry = self.cache / "binaries/key"
        def fail():
            raise RuntimeError("compile failed")
        with self.assertRaises(RuntimeError):
            dev.cached_build(self.root, self.cache, "key", lambda: "key", fail)
        self.assertFalse(entry.exists())
        write_binaries(self.root)
        copy = shutil.copy2
        calls = []
        def partial(source, destination):
            calls.append(source)
            if len(calls) == 2:
                raise OSError("disk failure")
            return copy(source, destination)
        with patch.object(dev.shutil, "copy2", partial), self.assertRaises(OSError):
            dev.publish_binaries(self.root / "target/debug", entry, "key")
        self.assertFalse(dev.valid_binaries(entry, "key"))
        dev.cached_build(self.root, self.cache, "key", lambda: "key", lambda: write_binaries(self.root))
        self.assertTrue(dev.valid_binaries(entry, "key"))

    def test_input_changes_during_compilation_prevent_publication(self):
        with self.assertRaisesRegex(ValueError, "빌드 입력이 바뀌어"):
            dev.cached_build(self.root, self.cache, "before", lambda: "after", lambda: write_binaries(self.root))
        self.assertFalse((self.cache / "binaries/before").exists())

    def test_concurrent_worktrees_build_once(self):
        second = self.root.parent / "second"
        second.mkdir()
        context = multiprocessing.get_context("fork")
        processes = [context.Process(target=concurrent_build, args=(root, self.cache)) for root in (self.root, second)]
        for process in processes:
            process.start()
        for process in processes:
            process.join(10)
            self.assertFalse(process.is_alive())
            self.assertEqual(process.exitcode, 0)
        self.assertEqual((self.cache / "build-count").read_text(), "build\n")
        self.assertEqual(dev.digest(self.root / "target/dev/bin/vally-server"), dev.digest(second / "target/dev/bin/vally-server"))

    def archive(self, *, mtime=0):
        content = b"library bytes"
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
            member = tarfile.TarInfo("libduckdb.so")
            member.size = len(content)
            member.mtime = mtime
            archive.addfile(member, io.BytesIO(content))
        packed = buffer.getvalue()
        artifact = {"library": "libduckdb.so", "url": "https://example.invalid/duckdb", "archive_sha256": hashlib.sha256(packed).hexdigest(), "library_sha256": hashlib.sha256(content).hexdigest()}
        return packed, {"engine_version": "version", "artifacts": {"host": artifact}}

    def test_download_checksums_reuse_and_recovery(self):
        packed, pin = self.archive()
        with patch.object(dev.urllib.request, "urlopen", return_value=io.BytesIO(b"wrong archive")), self.assertRaisesRegex(ValueError, "아카이브 SHA"):
            dev.prepare_duckdb(self.cache, pin, "host")
        artifact = pin["artifacts"]["host"]
        entry = dev.library_entry(self.cache, artifact)
        self.assertFalse(entry.exists())
        with patch.object(dev.urllib.request, "urlopen", return_value=io.BytesIO(packed)), patch.object(dev, "verify_engine"):
            dev.prepare_duckdb(self.cache, pin, "host")
        with patch.object(dev.urllib.request, "urlopen", side_effect=AssertionError("unexpected download")), patch.object(dev, "verify_engine"):
            dev.prepare_duckdb(self.cache, pin, "host")
        (entry / "libduckdb.so").write_bytes(b"damaged")
        with patch.object(dev.urllib.request, "urlopen", return_value=io.BytesIO(packed)), patch.object(dev, "verify_engine"):
            dev.prepare_duckdb(self.cache, pin, "host")
        self.assertTrue(dev.valid_library(entry, artifact))

    def test_prepare_duckdb_sets_deterministic_member_mtime(self):
        expected_mtime = 1_700_000_123
        packed, pin = self.archive(mtime=expected_mtime)
        with patch.object(dev.urllib.request, "urlopen", return_value=io.BytesIO(packed)), patch.object(dev, "verify_engine"):
            entry = dev.prepare_duckdb(self.cache, pin, "host")
        self.assertEqual((entry / "libduckdb.so").stat().st_mtime, expected_mtime)

    def test_interrupted_download_never_publishes_partial_library(self):
        packed, pin = self.archive()
        class Interrupted(io.BytesIO):
            def read(self, size=-1):
                if self.tell():
                    raise OSError("connection lost")
                return super().read(5)
        with patch.object(dev.urllib.request, "urlopen", return_value=Interrupted(packed)), self.assertRaisesRegex(OSError, "connection lost"):
            dev.prepare_duckdb(self.cache, pin, "host")
        entry = dev.library_entry(self.cache, pin["artifacts"]["host"])
        self.assertFalse(entry.exists())

    @contextlib.contextmanager
    def held_compile_locks(self, *names):
        common = self.root / ".git"
        common.mkdir(exist_ok=True)
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(dev, "output", return_value=str(common)))
            for name in names:
                stream = stack.enter_context((common / name).open("a"))
                fcntl.flock(stream, fcntl.LOCK_EX)
            yield common

    def assert_lock_held(self, path):
        probe = dev.try_lock_file(path)
        if probe is not None:
            probe.close()
            self.fail(f"expected lock to be held: {path}")

    def assert_lock_free(self, path):
        probe = dev.try_lock_file(path)
        self.assertIsNotNone(probe, f"expected lock to be free: {path}")
        probe.close()

    def test_compile_slots_and_lock_paths_validation(self):
        self.assertEqual(dev.compile_slots({}), 2)
        self.assertEqual(dev.compile_slots({dev.COMPILE_SLOTS_ENV: ""}), 2)
        self.assertEqual(dev.compile_slots({dev.COMPILE_SLOTS_ENV: "1"}), 1)
        self.assertEqual(dev.compile_slots({dev.COMPILE_SLOTS_ENV: "3"}), 3)
        for bad_value in ("0", "-1", "abc", "1.5", "2.5", "1_0", " 2", "2 ", " ", "2\n", True, False):
            with self.subTest(bad_value=bad_value), self.assertRaisesRegex(ValueError, dev.COMPILE_SLOTS_ENV):
                dev.compile_slots({dev.COMPILE_SLOTS_ENV: bad_value})
        common = self.root / ".git"
        with patch.object(dev, "output", return_value=str(common)):
            self.assertEqual(
                dev.compile_lock_paths(self.root, {}),
                [common / "compile-slot-0.lock", common / "compile-slot-1.lock"],
            )
            self.assertEqual(
                dev.compile_lock_paths(self.root, {dev.COMPILE_SLOTS_ENV: "1"}),
                [common / "compile-slot-0.lock"],
            )
            self.assertEqual(
                dev.compile_lock_paths(self.root, {dev.COMPILE_SLOTS_ENV: "3"}),
                [common / "compile-slot-0.lock", common / "compile-slot-1.lock", common / "compile-slot-2.lock"],
            )
            self.assertEqual(dev.compile_lock_path(self.root), common / "compile.lock")

    def test_worker_falls_back_to_second_slot_when_first_slot_is_held(self):
        with self.held_compile_locks("compile-slot-0.lock") as common:
            with dev.compile_lock(self.root, environment={}, poll_interval=0.02) as lock:
                self.assertEqual(lock, common / "compile-slot-1.lock")
                self.assert_lock_held(common / "compile-slot-1.lock")
            self.assert_lock_free(common / "compile-slot-1.lock")

    def test_two_workers_run_concurrently_and_third_waits_for_released_slot(self):
        common = self.root / ".git"
        common.mkdir(exist_ok=True)
        context = multiprocessing.get_context("fork")
        barrier = context.Barrier(2)
        acquired_queue = context.Queue()
        third_queue = context.Queue()
        slots_full = context.Event()
        release_first = context.Event()
        release_second = context.Event()
        third_acquired = context.Event()
        workers = [
            context.Process(target=hold_compile_slot, args=(self.root, common, 0, barrier, acquired_queue, slots_full, release_first)),
            context.Process(target=hold_compile_slot, args=(self.root, common, 1, barrier, acquired_queue, slots_full, release_second)),
        ]
        third = context.Process(target=acquire_compile_slot, args=(self.root, common, {}, third_queue, third_acquired))
        try:
            for worker in workers:
                worker.start()
            self.assertTrue(slots_full.wait(10))
            held = dict(acquired_queue.get(timeout=10) for _ in range(2))
            self.assertEqual(set(held.values()), {"compile-slot-0.lock", "compile-slot-1.lock"})
            third.start()
            self.assertFalse(third_acquired.wait(0.25))
            release_first.set()
            workers[0].join(10)
            self.assertFalse(workers[0].is_alive())
            self.assertEqual(workers[0].exitcode, 0)
            self.assertTrue(third_acquired.wait(10))
            self.assertEqual(third_queue.get(timeout=10), held[0])
            third.join(10)
            self.assertFalse(third.is_alive())
            self.assertEqual(third.exitcode, 0)
            release_second.set()
            workers[1].join(10)
            self.assertFalse(workers[1].is_alive())
            self.assertEqual(workers[1].exitcode, 0)
        finally:
            barrier.abort()
            release_first.set()
            release_second.set()
            for process in (*workers, third):
                if process.is_alive():
                    process.terminate()
                    process.join(5)

    def test_compile_command_holds_slot_lock_and_releases_on_exception(self):
        common = self.root / ".git"
        common.mkdir(exist_ok=True)
        with patch.object(dev, "output", return_value=str(common)):
            observed = []
            def run_ok(cmd, root, env, **kwargs):
                observed.append(cmd)
                self.assert_lock_held(common / "compile-slot-0.lock")
            with patch.dict(os.environ, {dev.COMPILE_SLOTS_ENV: ""}), patch.object(dev.evidence, "command", side_effect=run_ok):
                dev.compile_command(self.root, ["cargo", "check"], {})
            self.assertEqual(observed, [["cargo", "check"]])
            self.assert_lock_free(common / "compile-slot-0.lock")
            def run_fail(cmd, root, env, **kwargs):
                self.assert_lock_held(common / "compile-slot-0.lock")
                raise subprocess.CalledProcessError(1, cmd)
            with patch.dict(os.environ, {dev.COMPILE_SLOTS_ENV: ""}), patch.object(dev.evidence, "command", side_effect=run_fail):
                with self.assertRaises(subprocess.CalledProcessError):
                    dev.compile_command(self.root, ["cargo", "check"], {})
            self.assert_lock_free(common / "compile-slot-0.lock")

    def test_build_jobs_for_scales_by_cpu_count(self):
        with patch.object(dev.os, "cpu_count", return_value=32):
            self.assertEqual(dev.build_jobs_for(), "8")
        with patch.object(dev.os, "cpu_count", return_value=10):
            self.assertEqual(dev.build_jobs_for(), "8")
        with patch.object(dev.os, "cpu_count", return_value=2):
            self.assertEqual(dev.build_jobs_for(), "4")

    def test_build_environment_respects_and_validates_target_dir_and_libduckdb(self):
        library = Path(self.directory.name) / "duckdb-lib"
        library.mkdir()
        (library / "libduckdb.so").write_bytes(b"duckdb bytes")
        for base in ({"CARGO_TARGET_DIR": "/tmp/ignored"}, {dev.CARGO_TARGET_DIR_ENV: "", "CARGO_TARGET_DIR": "/tmp/ignored"}):
            with self.subTest(base=base), patch.dict(os.environ, base, clear=True), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", return_value=None):
                env = dev.build_environment(self.root, self.cache, library)
                self.assertEqual(env["CARGO_TARGET_DIR"], str(self.root / "target"))
                self.assertEqual((self.root / "target/debug/libduckdb.so").read_bytes(), b"duckdb bytes")
        shutil.rmtree(self.root / "target")
        custom_target = Path(self.directory.name) / "overlay-target"
        with patch.dict(os.environ, {dev.CARGO_TARGET_DIR_ENV: str(custom_target / "nested" / "..")}, clear=True), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", return_value=None):
            env = dev.build_environment(self.root, self.cache, library)
            self.assertEqual(env["CARGO_TARGET_DIR"], str(custom_target.resolve()))
            self.assertEqual((custom_target.resolve() / "debug/libduckdb.so").read_bytes(), b"duckdb bytes")
            self.assertFalse((self.root / "target/debug/libduckdb.so").exists())
        for bad_path in ("relative/target", ".", "   "):
            with self.subTest(bad_path=bad_path), patch.dict(os.environ, {dev.CARGO_TARGET_DIR_ENV: bad_path}, clear=True), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", return_value=None):
                with self.assertRaisesRegex(ValueError, dev.CARGO_TARGET_DIR_ENV):
                    dev.build_environment(self.root, self.cache, None)

    def test_build_environment_respects_and_validates_build_jobs(self):
        with patch.dict(os.environ, {"CARGO_BUILD_JOBS": "99"}, clear=True), patch.object(dev, "build_jobs_for", return_value="6"), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", return_value=None):
            self.assertEqual(dev.build_environment(self.root, self.cache, None)["CARGO_BUILD_JOBS"], "6")
        with patch.dict(os.environ, {dev.CARGO_BUILD_JOBS_ENV: ""}, clear=True), patch.object(dev, "build_jobs_for", return_value="6"), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", return_value=None):
            self.assertEqual(dev.build_environment(self.root, self.cache, None)["CARGO_BUILD_JOBS"], "6")
        for valid_jobs in ("1", "3", "16"):
            with self.subTest(valid_jobs=valid_jobs), patch.dict(os.environ, {dev.CARGO_BUILD_JOBS_ENV: valid_jobs}, clear=True), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", return_value=None):
                self.assertEqual(dev.build_environment(self.root, self.cache, None)["CARGO_BUILD_JOBS"], valid_jobs)
        for bad_jobs in ("0", "-1", "abc", "1.5", " 2", "2 ", " ", "2\n", "٢"):
            with self.subTest(bad_jobs=bad_jobs), patch.dict(os.environ, {dev.CARGO_BUILD_JOBS_ENV: bad_jobs}, clear=True), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", return_value=None):
                with self.assertRaisesRegex(ValueError, dev.CARGO_BUILD_JOBS_ENV):
                    dev.build_environment(self.root, self.cache, None)

    def test_build_environment_sccache_configuration(self):
        def only_sccache(name):
            return "/usr/bin/sccache" if name == "sccache" else None
        for base in ({}, {dev.SCCACHE_ENV: "1"}, {dev.SCCACHE_ENV: ""}):
            with self.subTest(base=base), patch.dict(os.environ, base, clear=True), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", side_effect=only_sccache):
                env = dev.build_environment(self.root, self.cache, None)
                self.assertEqual(env["RUSTC_WRAPPER"], "sccache")
                self.assertEqual(env["SCCACHE_DIR"], str(self.cache / "sccache"))
                self.assertEqual(env["SCCACHE_CACHE_SIZE"], dev.DEFAULT_SCCACHE_CACHE_SIZE)
        with patch.dict(os.environ, {dev.SCCACHE_ENV: "0"}, clear=True), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", side_effect=only_sccache):
            env = dev.build_environment(self.root, self.cache, None)
            self.assertNotIn("RUSTC_WRAPPER", env)
            self.assertNotIn("SCCACHE_DIR", env)
            self.assertNotIn("SCCACHE_CACHE_SIZE", env)
        with patch.dict(os.environ, {"RUSTC_WRAPPER": "/custom/wrapper"}, clear=True), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", side_effect=only_sccache):
            env = dev.build_environment(self.root, self.cache, None)
            self.assertEqual(env["RUSTC_WRAPPER"], "/custom/wrapper")
            self.assertNotIn("SCCACHE_DIR", env)
            self.assertNotIn("SCCACHE_CACHE_SIZE", env)
        with patch.dict(os.environ, {}, clear=True), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", return_value=None):
            env = dev.build_environment(self.root, self.cache, None)
            self.assertNotIn("RUSTC_WRAPPER", env)
            self.assertNotIn("SCCACHE_DIR", env)
            self.assertNotIn("SCCACHE_CACHE_SIZE", env)

    def test_build_environment_shares_persistent_tmpdir_across_worktrees(self):
        worktree_a = Path(self.directory.name) / "worktree_a"
        worktree_b = Path(self.directory.name) / "worktree_b"
        worktree_a.mkdir()
        worktree_b.mkdir()
        def only_sccache(name):
            return "/usr/bin/sccache" if name == "sccache" else None
        with patch.dict(os.environ, {}, clear=True), patch.object(dev, "lld_link_flags", return_value=""), patch.object(dev.shutil, "which", side_effect=only_sccache):
            env_a = dev.build_environment(worktree_a, self.cache, None)
            self.assertEqual(env_a["RUSTC_WRAPPER"], "sccache")
            self.assertEqual(env_a["SCCACHE_DIR"], str(self.cache / "sccache"))
            tmpdir_a = Path(env_a["TMPDIR"])
            self.assertTrue(tmpdir_a.is_dir())
            self.assertEqual(tmpdir_a, (self.cache / "tmp").resolve())
            self.assertTrue(tmpdir_a.is_relative_to(self.cache.resolve()))
            self.assertFalse(tmpdir_a.is_relative_to(worktree_a.resolve()))
            shutil.rmtree(worktree_a)
            self.assertTrue(tmpdir_a.is_dir())
            env_b = dev.build_environment(worktree_b, self.cache, None)
            self.assertEqual(env_b["RUSTC_WRAPPER"], "sccache")
            self.assertEqual(env_b["SCCACHE_DIR"], env_a["SCCACHE_DIR"])
            self.assertEqual(Path(env_b["TMPDIR"]), tmpdir_a)

    def test_cargo_test_compiles_with_lock_then_executes_without_it(self):
        command = dev.cargo_command(["test", "-p", "server", "--", "test_name"], False)
        events = []
        with patch.object(dev, "compile_command", side_effect=lambda root, cmd, env, **kwargs: events.append(("compile", cmd, kwargs))), patch.object(dev.subprocess, "run", side_effect=lambda cmd, **kwargs: events.append(("execute", cmd, kwargs))):
            dev.run_cargo(self.root, command, {})
        self.assertEqual([kind for kind, _, _ in events], ["compile", "execute"])
        compile_head = events[0][1][:events[0][1].index("--")]
        self.assertIn("--no-run", compile_head)
        self.assertIn("--message-format=json-render-diagnostics", compile_head)
        self.assertTrue(events[0][2]["capture_stdout"])
        self.assertNotIn("--no-run", events[1][1])
        self.assertNotIn("--message-format=json-render-diagnostics", events[1][1])
        self.assertIn("--no-default-features", command)
        self.assertNotIn("--no-default-features", dev.cargo_command(["build"], True))
        with self.assertRaises(ValueError):
            dev.cargo_command(["build", "--release"], False)

    def test_cargo_test_execution_defaults_test_threads_without_touching_compile_or_caller_environment(self):
        command = dev.cargo_command(["test", "-p", "server"], False)
        for given, expected in (({}, "8"), ({"RUST_TEST_THREADS": "3"}, "3"), ({"RUST_TEST_THREADS": ""}, "")):
            compiled, executed, before = [], [], dict(given)
            with patch.object(dev, "compile_command", side_effect=lambda root, cmd, env, **kwargs: compiled.append(env)), patch.object(dev.evidence, "command", side_effect=lambda cmd, root, env, **kwargs: executed.append(env)):
                dev.run_cargo(self.root, command, given)
            self.assertEqual(executed[0]["RUST_TEST_THREADS"], expected)
            self.assertEqual(compiled[0], given)
            self.assertEqual(given, before)

    def test_cargo_test_preserves_explicit_message_format_without_duplication(self):
        for flag in (["--message-format=short"], ["--message-format", "json"]):
            with self.subTest(flag=flag):
                command = dev.cargo_command(["test", "-p", "server", *flag], False)
                observed = []
                with patch.object(dev, "compile_command", side_effect=lambda root, cmd, env, **kwargs: observed.append((cmd, kwargs))), patch.object(dev.evidence, "command"):
                    dev.run_cargo(self.root, command, {})
                compile_cmd, compile_kwargs = observed[0]
                self.assertNotIn("--message-format=json-render-diagnostics", compile_cmd)
                self.assertEqual(sum(1 for arg in compile_cmd if arg == "--message-format" or arg.startswith("--message-format=")), 1)
                self.assertFalse(compile_kwargs["capture_stdout"])

    def write_fake_cargo(self, name, *, compile_stdout="", compile_stderr="", run_output="", run_exit=0):
        script = self.root / name
        payload = json.dumps({
            "compile_stdout": compile_stdout,
            "compile_stderr": compile_stderr,
            "run_output": run_output,
            "run_exit": run_exit,
        })
        script.write_text(
            f"#!{sys.executable}\n"
            "import json, sys\n"
            f"data = json.loads({payload!r})\n"
            "if '--no-run' in sys.argv:\n"
            "    sys.stdout.write(data['compile_stdout'])\n"
            "    sys.stderr.write(data['compile_stderr'])\n"
            "    sys.exit(0)\n"
            "sys.stdout.write(data['run_output'])\n"
            "sys.exit(data['run_exit'])\n"
        )
        script.chmod(0o755)
        return script

    def artifact_line(self, package_id, *, manifest_path=None, executable=None, test_profile=True, target_name="lib", target_kind=None, doctest=False):
        return json.dumps({
            "reason": "compiler-artifact",
            "package_id": package_id,
            "manifest_path": str(manifest_path) if manifest_path is not None else "",
            "executable": str(executable) if executable is not None else None,
            "profile": {"test": test_profile},
            "target": {"name": target_name, "kind": target_kind or ["lib"], "doctest": doctest},
        })

    def test_package_name_from_id_handles_v2_and_legacy_formats(self):
        cases = (
            ("path+file:///workspace/crates/server#0.1.0", "server"),
            ("path+file:///workspace/crates/custom-dir#feed-hub@0.1.0", "feed-hub"),
            ("path+file:///workspace/crates/custom-dir#feed-hub", "feed-hub"),
            ("path+file:///workspace/crates/my%20crate#0.1.0", "my crate"),
            ("registry+https://github.com/rust-lang/crates.io-index#serde@1.0.197", "serde"),
            ("legacy-crate 0.1.0 (path+file:///workspace/crates/legacy-crate)", "legacy-crate"),
        )
        for package_id, expected in cases:
            with self.subTest(package_id=package_id):
                self.assertEqual(dev.package_name_from_id(package_id), expected)

    def test_cargo_test_records_multi_package_overlapping_binaries_and_doctests(self):
        common = self.root / ".git"
        common.mkdir(exist_ok=True)
        renamed_dir = self.root / "crates/hub-dir"
        renamed_dir.mkdir(parents=True)
        hub_manifest = renamed_dir / "Cargo.toml"
        hub_manifest.write_text('[package]\nname = "feed-hub"\nversion = "0.1.0"\n')
        server_lib_bin = self.root / "target/debug/deps/server-1111aaaa"
        server_int_bin = self.root / "target/debug/deps/integration-2222bbbb"
        hub_server_bin = self.root / "target/debug/deps/server-3333cccc"
        domain_lib_bin = self.root / "target/debug/deps/domain-4444dddd"
        compile_stdout = "\n".join([
            self.artifact_line(
                "path+file:///workspace/crates/server#0.1.0",
                executable=server_lib_bin,
                target_name="server",
                target_kind=["lib"],
                doctest=True,
            ),
            self.artifact_line(
                "path+file:///workspace/crates/server#0.1.0",
                executable=server_int_bin,
                target_name="integration",
                target_kind=["test"],
            ),
            self.artifact_line(
                "path+file:///workspace/crates/hub-dir#0.1.0",
                manifest_path=hub_manifest,
                executable=hub_server_bin,
                target_name="server",
                target_kind=["test"],
            ),
            self.artifact_line(
                "path+file:///workspace/crates/hub-dir#0.1.0",
                manifest_path=hub_manifest,
                test_profile=False,
                target_name="feed_hub",
                target_kind=["lib"],
                doctest=True,
            ),
            self.artifact_line(
                "path+file:///workspace/crates/domain-dir#domain-pkg@0.1.0",
                executable=domain_lib_bin,
                target_name="domain_pkg",
                target_kind=["lib"],
                doctest=True,
            ),
        ]) + "\n"
        run_output = "\n".join([
            "     \x1b[1;32mRunning\x1b[0m unittests src/lib.rs (target/debug/deps/server-1111aaaa)",
            "test result: \x1b[32mok\x1b[0m. 4 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s",
            "     Running tests/integration.rs (target/debug/deps/integration-2222bbbb)",
            "test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s",
            "     Running tests/server.rs (target/debug/deps/server-3333cccc)",
            "test result: ok. 5 passed; 0 failed; 2 ignored; 0 measured; 0 filtered out; finished in 0.01s",
            "   Doc-tests feed_hub",
            "test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s",
            "     Running unittests src/lib.rs (target/debug/deps/domain-4444dddd)",
            "test result: ok. 6 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s",
        ]) + "\n"
        fake_cargo = self.write_fake_cargo(
            "fake-cargo-pass",
            compile_stdout=compile_stdout,
            compile_stderr="   Compiling workspace\n",
            run_output=run_output,
        )
        with patch.object(dev, "output", return_value=str(common)), patch.object(dev.evidence, "source", return_value={"head": "fixture", "dirty": False, "sha256": "fixed"}):
            with dev.evidence.Run(self.root, "dev-cargo", ["dev.py", "cargo", "test"]) as record:
                dev.run_cargo(self.root, [str(fake_cargo), "test", "--workspace"], {})
                directory = record.directory
        manifest = json.loads((directory / "manifest.json").read_text())
        self.assertEqual(manifest["status"], "passed")
        self.assertEqual(
            manifest["results"]["tests"],
            {
                "status": "passed",
                "packages": {
                    "domain-pkg": {"passed": 6, "failed": 0, "ignored": 0},
                    "feed-hub": {"passed": 7, "failed": 0, "ignored": 2},
                    "server": {"passed": 7, "failed": 0, "ignored": 1},
                },
                "totals": {"passed": 20, "failed": 0, "ignored": 3},
            },
        )
        compile_log = (directory / "command-0.log").read_text()
        self.assertIn("Compiling workspace", compile_log)
        self.assertNotIn("compiler-artifact", compile_log)

    def test_cargo_test_records_partial_counts_when_failing_binary_stops_cargo(self):
        common = self.root / ".git"
        common.mkdir(exist_ok=True)
        first_bin = self.root / "target/debug/deps/alpha-1111"
        second_bin = self.root / "target/debug/deps/beta-2222"
        third_bin = self.root / "target/debug/deps/gamma-3333"
        compile_stdout = "\n".join([
            self.artifact_line("path+file:///workspace/crates/alpha#0.1.0", executable=first_bin, target_name="alpha"),
            self.artifact_line("path+file:///workspace/crates/beta#0.1.0", executable=second_bin, target_name="beta"),
            self.artifact_line("path+file:///workspace/crates/gamma#0.1.0", executable=third_bin, target_name="gamma"),
        ]) + "\n"
        run_output = "\n".join([
            "     Running unittests src/lib.rs (target/debug/deps/alpha-1111)",
            "test result: ok. 5 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s",
            "     Running unittests src/lib.rs (target/debug/deps/beta-2222)",
            "test result: FAILED. 2 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s",
            "error: test failed, to rerun pass '-p beta --lib'",
        ]) + "\n"
        fake_cargo = self.write_fake_cargo("fake-cargo-fail", compile_stdout=compile_stdout, run_output=run_output, run_exit=101)
        with patch.object(dev, "output", return_value=str(common)), patch.object(dev.evidence, "source", return_value={"head": "fixture", "dirty": False, "sha256": "fixed"}):
            with self.assertRaises(subprocess.CalledProcessError), dev.evidence.Run(self.root, "dev-cargo", ["dev.py", "cargo", "test"]) as record:
                directory = record.directory
                dev.run_cargo(self.root, [str(fake_cargo), "test", "--workspace"], {})
        manifest = json.loads((directory / "manifest.json").read_text())
        self.assertEqual(manifest["status"], "failed")
        self.assertEqual(
            manifest["results"]["tests"],
            {
                "status": "failed",
                "packages": {
                    "alpha": {"passed": 5, "failed": 0, "ignored": 1},
                    "beta": {"passed": 2, "failed": 1, "ignored": 0},
                },
                "totals": {"passed": 7, "failed": 1, "ignored": 1},
            },
        )
        self.assertNotIn("gamma", manifest["results"]["tests"]["packages"])

    def test_cargo_test_preserves_earlier_counts_when_binary_crashes_before_summary(self):
        common = self.root / ".git"
        common.mkdir(exist_ok=True)
        first_bin = self.root / "target/debug/deps/alpha-1111"
        second_bin = self.root / "target/debug/deps/beta-2222"
        compile_stdout = "\n".join([
            self.artifact_line("path+file:///workspace/crates/alpha#0.1.0", executable=first_bin, target_name="alpha"),
            self.artifact_line("path+file:///workspace/crates/beta#0.1.0", executable=second_bin, target_name="beta"),
        ]) + "\n"
        run_output = "\n".join([
            "     Running unittests src/lib.rs (target/debug/deps/alpha-1111)",
            "test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s",
            "     Running unittests src/lib.rs (target/debug/deps/beta-2222)",
            "fatal runtime error: abort",
        ]) + "\n"
        fake_cargo = self.write_fake_cargo("fake-cargo-crash", compile_stdout=compile_stdout, run_output=run_output, run_exit=101)
        with patch.object(dev, "output", return_value=str(common)), patch.object(dev.evidence, "source", return_value={"head": "fixture", "dirty": False, "sha256": "fixed"}):
            with self.assertRaises(subprocess.CalledProcessError), dev.evidence.Run(self.root, "dev-cargo", ["dev.py", "cargo", "test"]) as record:
                directory = record.directory
                dev.run_cargo(self.root, [str(fake_cargo), "test", "--workspace"], {})
        manifest = json.loads((directory / "manifest.json").read_text())
        self.assertEqual(manifest["status"], "failed")
        self.assertEqual(
            manifest["results"]["tests"],
            {
                "status": "failed",
                "packages": {"alpha": {"passed": 4, "failed": 0, "ignored": 0}},
                "totals": {"passed": 4, "failed": 0, "ignored": 0},
            },
        )

    def test_cargo_test_tracker_overwrites_fake_test_result_in_section_stdout(self):
        binary = (self.root / "target/debug/deps/server-9999").resolve()
        tracker = dev.CargoTestTracker(self.root, dev.TestArtifacts(executables={binary: "server"}, doctest_targets={}))
        for line in (
            "     Running unittests src/lib.rs (target/debug/deps/server-9999)",
            "Running helper output (not-a-path)",
            "Running request (http://127.0.0.1:8080/api/foo)",
            "     Running request (http://127.0.0.1:8080/api/foo)",
            "test result: ok. 99 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s",
            "test result: ok. 3 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.02s",
        ):
            tracker.feed(line)
        self.assertEqual(
            tracker.summary(passed=True),
            {
                "status": "passed",
                "packages": {"server": {"passed": 3, "failed": 0, "ignored": 1}},
                "totals": {"passed": 3, "failed": 0, "ignored": 1},
            },
        )

    def test_cargo_test_tracker_records_unmapped_and_ambiguous_doctest_targets(self):
        raw_json = "\n".join([
            "not json",
            self.artifact_line(
                "path+file:///workspace/crates/one#0.1.0",
                test_profile=False,
                target_name="shared_lib",
                target_kind=["lib"],
                doctest=True,
            ),
            self.artifact_line(
                "path+file:///workspace/crates/two#0.1.0",
                test_profile=False,
                target_name="shared_lib",
                target_kind=["lib"],
                doctest=True,
            ),
        ])
        artifacts = dev.parse_test_artifacts(raw_json, self.root)
        self.assertEqual(artifacts.doctest_targets, {})
        tracker = dev.CargoTestTracker(self.root, artifacts)
        for line in (
            "     Running tests/mystery.rs (target/debug/deps/mystery-1234)",
            "test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s",
            "   Doc-tests shared_lib",
            "test result: ok. 1 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s",
        ):
            tracker.feed(line)
        self.assertEqual(
            tracker.summary(passed=True),
            {
                "status": "passed",
                "packages": {},
                "totals": {"passed": 3, "failed": 0, "ignored": 1},
                "unmapped": {"passed": 3, "failed": 0, "ignored": 1},
            },
        )

    def test_evidence_command_capture_stdout_handles_large_streams_without_deadlock_or_log_leak(self):
        producer = (
            "import sys\n"
            "for i in range(4000):\n"
            "    sys.stdout.write('{\"reason\":\"compiler-artifact\",\"index\":' + str(i) + ',\"pad\":\"' + ('a' * 40) + '\"}\\n')\n"
            "    sys.stderr.write(f'diag-{i:04d}-' + ('b' * 40) + '\\n')\n"
        )
        seen_stderr = []
        with patch.object(dev.evidence, "source", return_value={"head": "fixture", "dirty": False, "sha256": "fixed"}):
            with dev.evidence.Run(self.root, "dev-cargo", ["dev.py", "cargo", "test"]) as record:
                captured = dev.evidence.command(
                    [sys.executable, "-c", producer],
                    self.root,
                    {},
                    capture_stdout=True,
                    on_line=seen_stderr.append,
                )
                directory = record.directory
        self.assertGreater(len(captured), 128 * 1024)
        self.assertEqual(len(captured.splitlines()), 4000)
        self.assertEqual(len(seen_stderr), 4000)
        log_text = (directory / "command-0.log").read_text()
        self.assertGreater(len(log_text), 128 * 1024)
        self.assertIn("diag-0000-", log_text)
        self.assertIn("diag-3999-", log_text)
        self.assertNotIn("compiler-artifact", log_text)

    def test_fake_only_tests_do_not_prepare_duckdb(self):
        self.assertFalse(dev.needs_duckdb(["cargo", "test", "-p", "domain"]))
        self.assertTrue(dev.needs_duckdb(["cargo", "test", "--workspace"]))
        self.assertTrue(dev.needs_duckdb(["cargo", "build", "-p", "server", "--bin", "dart-smoke"]))


    def test_manifest_records_direct_reuse_and_failure_without_claiming_old_binary(self):
        with dev.evidence.Run(self.root, "dev-build", ["dev.py", "build"]) as record:
            dev.cached_build(self.root, self.cache, "key", lambda: "key", lambda: write_binaries(self.root))
            self.assertEqual(record.data["artifacts"]["server"]["execution"], "direct")
            dev.cached_build(self.root, self.cache, "key", lambda: "key", lambda: self.fail("unexpected build"))
            self.assertEqual(record.data["artifacts"]["server"]["execution"], "reused")
            directory = record.directory
        self.assertEqual(json.loads((directory / "manifest.json").read_text())["status"], "passed")
        with self.assertRaises(ValueError), dev.evidence.Run(self.root, "dev-build", ["dev.py", "build"]) as record:
            directory = record.directory
            dev.cached_build(self.root, self.cache, "changed", lambda: "changed", lambda: (_ for _ in ()).throw(ValueError("failed compile")))
        failed = json.loads((directory / "manifest.json").read_text())
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["artifacts"], {})

    def test_cached_build_publishes_binaries_from_custom_target_dir(self):
        custom_target = Path(self.directory.name) / "custom-target"
        ignored_target = Path(self.directory.name) / "ignored-env-target"
        with patch.dict(os.environ, {dev.CARGO_TARGET_DIR_ENV: str(ignored_target)}, clear=False):
            dev.cached_build(
                self.root,
                self.cache,
                "custom-key",
                lambda: "custom-key",
                lambda: write_binaries(self.root, custom_target),
                target_dir=custom_target,
            )
        self.assertTrue(dev.valid_binaries(self.cache / "binaries/custom-key", "custom-key"))
        for name in dev.BINARIES:
            self.assertTrue((self.root / "target/dev/bin" / name).is_file())
        self.assertFalse((self.root / "target/debug").exists())
        self.assertFalse(ignored_target.exists())

    def test_cache_root_respects_and_validates_dev_cache_dir_env(self):
        custom_cache = Path(self.directory.name) / "env-cache"
        resolved = dev.cache_root(self.root, {dev.DEV_CACHE_DIR_ENV: str(custom_cache / "nested" / "..")})
        self.assertEqual(resolved, custom_cache.resolve())
        for bad_path in ("relative/cache", ".", "   "):
            with self.subTest(bad_path=bad_path), self.assertRaisesRegex(ValueError, dev.DEV_CACHE_DIR_ENV):
                dev.cache_root(self.root, {dev.DEV_CACHE_DIR_ENV: bad_path})

    def test_evidence_run_with_explicit_directory_skips_target_runs_dir(self):
        for kind in ("dev-cargo", "check"):
            with self.subTest(kind=kind):
                worktree = self.root / f"ev-{kind}"
                worktree.mkdir()
                explicit = Path(self.directory.name) / f"explicit-{kind}"
                with patch.object(dev.evidence, "source", return_value={"head": "fixture", "dirty": False, "sha256": "fixed"}):
                    with dev.evidence.Run(worktree, kind, ["cmd"], directory=explicit):
                        pass
                self.assertTrue((explicit / "manifest.json").is_file())
                self.assertFalse((worktree / "target").exists())


class DevServeAndSyncTest(unittest.TestCase):
    def setUp(self):
        temporary = ROOT / "target/dev-build-tests"
        temporary.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=temporary)
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name) / "worktree"
        self.home = Path(self.directory.name) / "home"
        self.root.mkdir()
        self.home.mkdir()

    def test_dev_server_environment_enforces_mock_and_strips_inherited_secrets(self):
        polluted = {
            "HOME": str(self.home),
            "PATH": "/usr/bin:/bin",
            "XDG_STATE_HOME": str(self.home / "state"),
            "XDG_RUNTIME_DIR": str(self.home / "run"),
            "VALLY_KIWOOM_ENV": "real",
            "VALLY_KIWOOM_APP_KEY": "real-app-key",
            "VALLY_KIWOOM_APP_SECRET": "real-app-secret",
            "VALLY_ENV_FILE": "/etc/vally/server.env",
            "VALLY_ACCOUNT_SERVER_URL": "https://account.invalid",
            "VALLY_COLLECTOR_SOCKET": "/run/collector.sock",
            "VALLY_COLLECTOR_TELEGRAM": "1",
            "OPENDART_API_KEY": "dart-secret",
        }
        env = dev.dev_server_environment(self.root, polluted)
        self.assertEqual(env["VALLY_KIWOOM_ENV"], "mock")
        self.assertEqual(env["VALLY_BIND"], "127.0.0.1:8082")
        self.assertEqual(env["VALLY_SCREENER_UPDATE_ON_START"], "off")
        self.assertEqual(env["PATH"], "/usr/bin:/bin")
        for forbidden in (
            "VALLY_KIWOOM_APP_KEY",
            "VALLY_KIWOOM_APP_SECRET",
            "VALLY_ENV_FILE",
            "VALLY_ACCOUNT_SERVER_URL",
            "VALLY_COLLECTOR_SOCKET",
            "VALLY_COLLECTOR_TELEGRAM",
            "OPENDART_API_KEY",
            "VALLY_HOGA_DATA_DIR",
            "VALLY_SHARED_DATA_DIR",
            "VALLY_FINANCIAL_DB_PATH",
            "VALLY_TAILNET_HOSTS",
        ):
            self.assertNotIn(forbidden, env)
        expected_data = (self.home / "vally-data" / "dev-local").resolve()
        self.assertEqual(env["VALLY_DB_PATH"], str(expected_data / "vally.db"))
        self.assertEqual(env["VALLY_SCREENER_DB_PATH"], str(expected_data / "screener.duckdb"))
        self.assertEqual(env["VALLY_LOCK_PATH"], str((self.home / "run" / "vallythevally" / "dev-local" / "server.lock").resolve()))
        self.assertEqual(env["VALLY_TOKEN_PATH"], str((self.home / "state" / "vallythevally" / "dev-local" / "token.json").resolve()))
        self.assertEqual(env["VALLY_KIWOOM_KEY_PATH"], str((self.home / "state" / "vallythevally" / "dev-local" / "kiwoom-key.json").resolve()))
        self.assertEqual(env["VALLY_STATIC_DIR"], str((self.root / "web" / "dist").resolve()))

    def test_dev_server_environment_autowires_optional_data_libduckdb_and_tailnet(self):
        data_dir = Path(self.directory.name) / "dev-data"
        (data_dir / "hoga" / "shared").mkdir(parents=True)
        (data_dir / "financials.db").write_bytes(b"sqlite")
        bin_dir = self.root / "target" / "dev" / "bin"
        bin_dir.mkdir(parents=True)
        (bin_dir / "libduckdb.so").write_bytes(b"duckdb")
        env = dev.dev_server_environment(
            self.root,
            {"HOME": str(self.home), "LD_LIBRARY_PATH": "/opt/lib"},
            port=8091,
            data_dir=data_dir,
            tailnet_hosts="dev.example.ts.net:8443",
        )
        self.assertEqual(env["VALLY_BIND"], "127.0.0.1:8091")
        self.assertEqual(env["VALLY_HOGA_DATA_DIR"], str((data_dir / "hoga").resolve()))
        self.assertEqual(env["VALLY_SHARED_DATA_DIR"], str((data_dir / "hoga" / "shared").resolve()))
        self.assertEqual(env["VALLY_FINANCIAL_DB_PATH"], str((data_dir / "financials.db").resolve()))
        self.assertEqual(env["VALLY_TAILNET_HOSTS"], "dev.example.ts.net:8443")
        self.assertEqual(env["LD_LIBRARY_PATH"], f"{bin_dir.resolve()}:/opt/lib")

    def test_dev_server_environment_rejects_invalid_ports(self):
        for bad_port in (0, -1, 65536, True, "8082"):
            with self.subTest(port=bad_port), self.assertRaises(ValueError):
                dev.dev_server_environment(self.root, {"HOME": str(self.home)}, port=bad_port)

    def test_sync_sample_plan_validates_host_and_days(self):
        data_dir = self.home / "vally-data" / "dev-local"
        for bad_host in ("", "-oProxyCommand=id", "user@host extra"):
            with self.subTest(host=bad_host), self.assertRaises(ValueError):
                dev.sync_sample_plan(bad_host, data_dir, days=1, dates=["20261126"])
        for bad_days in (0, -1, 6, True, "2"):
            with self.subTest(days=bad_days), self.assertRaises(ValueError):
                dev.sync_sample_plan("dev@preview-box", data_dir, days=bad_days, dates=["20261126"])

    def test_sync_sample_plan_selects_latest_dates_and_excludes_sensitive_files(self):
        data_dir = (self.home / "vally-data" / "dev-local").resolve()
        commands = dev.sync_sample_plan(
            "dev@preview-box",
            data_dir,
            days=2,
            dates=["20261120", "notes.txt", "20261125", "20261122", "20261124", "20261125", "20261126.tmp"],
        )
        self.assertEqual(
            commands[0],
            ["rsync", "-a", "dev@preview-box:vally-data/server/screener.duckdb", str(data_dir / "screener.duckdb")],
        )
        self.assertEqual(len(commands), 1 + 2 * len(dev.SAMPLE_HOGA_SUBPATHS))
        hoga_commands = commands[1:]
        for command in hoga_commands:
            self.assertEqual(command[:3], ["rsync", "-a", "--ignore-missing-args"])
            self.assertTrue(any(date in command[3] for date in ("20261124", "20261125")), command)
            self.assertNotIn("20261120", command[3])
            self.assertNotIn("20261122", command[3])
            self.assertNotIn("notes.txt", command[3])
            self.assertNotIn("20261126.tmp", command[3])
        joined = "\n".join(" ".join(command) for command in commands)
        for subpath in dev.SAMPLE_HOGA_SUBPATHS:
            self.assertIn(f"hoga/{subpath}/20261124/", joined)
            self.assertIn(f"hoga/{subpath}/20261125/", joined)
        for forbidden in ("vally.db", "server.env", "kiwoom-", "token", "financials.db"):
            self.assertNotIn(forbidden, joined)


if __name__ == "__main__":
    with contextlib.redirect_stdout(io.StringIO()):
        unittest.main()
