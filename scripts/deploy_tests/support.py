import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


DEPLOY = Path(__file__).resolve().parents[2] / "deploy"
SCRIPTS = ["server-build", "server-install", "web-build", "backup", "restart", "collector-build", "collector-install", "collector-restart", "release-copy"]
AUTO_INSTALL_UNITS = (
    "vally-collector.service",
    "vally-collector-alert.service",
    "vally-history.service",
    "vally-logo.service",
    "vally-us-futures.service",
    "vally-market-calendar.service",
)
PREREQ_UNITS = (
    "vally-financials.service",
    "vally-screener.service",
    "vally-etf.service",
    "vally-collector-alert-watch.service",
    "vally-recommended-themes.service",
    "vally-recommended-themes.timer",
)
COLLECTOR_UNITS = AUTO_INSTALL_UNITS + PREREQ_UNITS
ENABLEABLE_AUTO_INSTALL_UNITS = (
    "vally-collector.service",
    "vally-history.service",
    "vally-logo.service",
    "vally-us-futures.service",
    "vally-market-calendar.service",
)


def write_stub(folder, name, body):
    path = folder / name
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(0o755)


class DeployScriptCase(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "checkout"
        self.stubs = Path(self.temp.name) / "stubs"
        self.calls = Path(self.temp.name) / "calls"
        self.stubs.mkdir()
        shutil.copytree(DEPLOY, self.root / "deploy", ignore=shutil.ignore_patterns("systemd"))
        (self.root / "web").mkdir()
        self.git("init", "-q")
        self.git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base")
        self.head = self.git("rev-parse", "HEAD").stdout.strip()

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True, text=True)

    def stub_recording(self, name, extra=""):
        write_stub(self.stubs, name, f'echo "{name} $* jobs=${{CARGO_BUILD_JOBS:-}} cwd=$(pwd)" >> "{self.calls}"\n{extra}')

    def recorded(self):
        return self.calls.read_text().splitlines() if self.calls.exists() else []

    def run_script(self, name, *arguments, **env):
        full = {key: value for key, value in os.environ.items() if not key.startswith("VALLY_")}
        full["HOME"] = self.temp.name
        full["PATH"] = f"{self.stubs}:{full['PATH']}"
        full.update(env)
        return subprocess.run([str(self.root / "deploy" / name), *arguments], cwd="/", env=full, capture_output=True, text=True, timeout=60)


class FakeCollectorHost(DeployScriptCase):
    def setUp(self):
        super().setUp()
        self.state = Path(self.temp.name) / "systemd-state"
        self.state.mkdir()
        self.verdict = Path(self.temp.name) / "verdict"
        write_stub(self.stubs, "sleep", "exit 0\n")
        write_stub(self.stubs, "collector", self.collector_body("stub collector"))
        write_stub(self.stubs, "systemctl", f"""echo "systemctl $*" >> "{self.calls}"
case "$2" in
    stop) rm -f "{self.state}/$3"; exit 0 ;;
    restart) [ -z "${{VALLY_COLLECTOR_BIN:-}}" ] || cp "$VALLY_COLLECTOR_BIN" "{self.state}/binary-at-restart"; exit "${{FAKE_RESTART_EXIT:-0}}" ;;
    is-active) [ ! -e "{self.state}/inactive" ] ;;
    daemon-reload) [ ! -e "{self.state}/reload-fails" ] ;;
    enable) [ ! -e "{self.state}/enable-fails" ] && [ ! -e "{self.state}/enable-fails-$3" ] ;;
esac
""")
        write_stub(self.stubs, "systemd-run", f"""echo "systemd-run $*" >> "{self.calls}"
for argument in "$@"; do
    case "$argument" in --unit=*) unit="${{argument#--unit=}}" ;; esac
done
if [ -e "{self.state}/$unit.timer" ]; then echo "Unit $unit.service already exists" >&2; exit 1; fi
echo "$*" > "{self.state}/$unit.timer"
""")

    def collector_body(self, version, record=True):
        recording = f'echo "collector $*" >> "{self.calls}"\n' if record else ""
        return f'{recording}cat "{self.verdict}"\nexit "${{FAKE_VERDICT_EXIT:-0}}"\n# {version}\n'

    def say(self, verdict):
        self.verdict.write_text(verdict + "\n")

    def reservations(self):
        return sorted(path.name for path in self.state.glob("*.timer"))
