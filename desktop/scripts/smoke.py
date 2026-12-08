#!/usr/bin/env python3
import os
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from smoke_harness import APP, RUNS, failures, finish, say, start_session_bus
from smoke_window import scenario_default_build_sends_no_update_request, scenario_remote_window_guards_and_user_agent, scenario_unreachable_server_keeps_guide_open
from smoke_bridge import scenario_kis_bridge_and_shell_info, scenario_login_handoff
from smoke_vault import scenario_vault_engine_and_reload


def main():
    if not APP.is_file():
        sys.exit(f"smoke: 준비가 안 됐습니다: {APP}\n  python3 desktop/scripts/cargo.py build")
    if not os.environ.get("DISPLAY"):
        sys.exit("smoke: DISPLAY가 없습니다. xvfb-run -a 아래에서 실행합니다")
    if shutil.which("strace") is None or shutil.which("xwininfo") is None or shutil.which("dbus-daemon") is None:
        sys.exit("smoke: strace, xwininfo, dbus-daemon이 필요합니다")
    subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
    shutil.rmtree(RUNS, ignore_errors=True)
    RUNS.mkdir(parents=True)
    bus = start_session_bus()
    try:
        scenario_remote_window_guards_and_user_agent(bus)
        scenario_login_handoff(bus)
        scenario_kis_bridge_and_shell_info(bus)
        scenario_vault_engine_and_reload(bus)
        scenario_unreachable_server_keeps_guide_open(bus)
        scenario_default_build_sends_no_update_request(bus)
    finally:
        finish()
    if failures:
        say(f"실패 {len(failures)}건: {failures}")
        sys.exit(1)
    say("모두 통과")


if __name__ == "__main__":
    main()
