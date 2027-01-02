import json
import subprocess
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

import retrading_brief as brief
import remote_brief_withdrawer

SHARED = Path.home() / brief.SERVED_SHARED_DIR
TELEGRAM = Path.home() / ".local/bin/vally-collector-alert-telegram"
GIVE_UP_AT = {"06": "08:30", "16": "18:00", "20": "22:30"}
REST_SECONDS = 180
FAILURES_TO_TELL = 2
MOST_WRITINGS = 2


def slot_at(now):
    ready = [slot for slot, since in brief.READY_FROM.items() if since <= now.strftime("%H:%M")]
    return ready[-1] if ready else None


def already_posted(date, slot):
    name = f"{date.replace('-', '')}-{slot}.json"
    return any((SHARED / folder / name).exists() for folder in (remote_brief_withdrawer.SHOWN, remote_brief_withdrawer.HIDDEN))


def tell(text):
    subprocess.run([str(TELEGRAM), f"[시황] {text}"], check=False)


def run(command, slot, date, *options):
    chosen = brief.parser().parse_args([command, slot, "--date", date, *options])
    chosen.run(chosen)
    return json.loads(brief.kept(chosen, "brief.json").read_text())


def attempt(slot, date):
    title = f"{date} {brief.SLOT_NAMES[slot]}"
    written = run("propose", slot, date)
    for _ in range(MOST_WRITINGS - 1):
        if written["held"]:
            written = run("propose", slot, date, "--rewrite")
    if written["held"]:
        tell(f"{title} 시황을 올리지 않았습니다. 사실 확인에 걸린 곳: " + " / ".join(problem for _, problem in written["problems"]["final"])[:600])
        return
    run("publish", slot, date)
    if written["problems"]["missed"]:
        tell(f"{title} 시황을 올렸지만 빠진 소식이 있습니다. " + " / ".join(written["problems"]["missed"])[:600])


def post(slot, date, clock=lambda: datetime.now(brief.KST), rest=time.sleep):
    failures = 0
    while True:
        try:
            return attempt(slot, date)
        except brief.NothingToWrite as reason:
            print(reason)
            return None
        except (Exception, SystemExit) as failure:
            failures += 1
            reason = f"{type(failure).__name__}: {failure}"
        print(reason)
        if (clock() + timedelta(seconds=REST_SECONDS)).strftime("%H:%M") >= GIVE_UP_AT[slot]:
            raise SystemExit(f"{GIVE_UP_AT[slot]}까지 올리지 못했습니다")
        if failures == FAILURES_TO_TELL:
            tell(f"{date} {brief.SLOT_NAMES[slot]} 시황이 늦어져 {GIVE_UP_AT[slot]}까지 다시 해 봅니다. {reason[:600]}")
        rest(REST_SECONDS)


def main():
    now = datetime.now(brief.KST)
    slot, date = slot_at(now), now.date().isoformat()
    if slot is None:
        raise SystemExit("아직 쓸 수 있는 시황이 없습니다")
    if already_posted(date, slot):
        print(f"{date} {brief.SLOT_NAMES[slot]} 시황은 이미 올렸습니다")
        return
    post(slot, date)


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)
    main()
