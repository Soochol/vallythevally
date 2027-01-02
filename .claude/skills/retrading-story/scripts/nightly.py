import argparse
import subprocess
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

import retrading_story as story

TELEGRAM = Path.home() / ".local/bin/vally-collector-alert-telegram"
GIVE_UP_AT = "23:40"
REST_SECONDS = 600
FAILURES_TO_TELL = 2


def tell(text):
    subprocess.run([str(TELEGRAM), f"[종목 이야기] {text}"], check=False)


def options():
    parser = argparse.ArgumentParser(prog="nightly.py")
    parser.add_argument("--date", default=datetime.now(story.KST).date().isoformat())
    parser.add_argument("--financials", default=story.SERVED_FINANCIALS)
    parser.add_argument("--shared", default=story.SERVED_SHARED_DIR)
    return parser.parse_args()


def run(given, *words):
    chosen = story.parser().parse_args([*words, "--shared", given.shared])
    return chosen.run(chosen)


def end_of(night):
    hour, minute = map(int, GIVE_UP_AT.split(":"))
    return night.replace(hour=hour, minute=minute, second=0, microsecond=0)


def is_late(now, end):
    return now + timedelta(seconds=REST_SECONDS) >= end


def update(given, clock, end):
    run(given, "read", "--financials", given.financials)
    run(given, "read-business", "--financials", given.financials)
    run(given, "read-news", "--date", given.date)
    unfinished, missing = run(given, "edit", "--date", given.date, "--financials", given.financials)
    writing = argparse.Namespace(date=given.date, model=story.MODEL, shared=given.shared)
    while unfinished and len(missing) < story.FAILURES_TO_STOP and not is_late(clock(), end):
        batch = {code: unfinished.pop(code) for code in list(unfinished)[:story.WRITERS]}
        left_out, unwritten = story.rewrite(batch, writing)
        missing += unwritten
        for code, reason in left_out.items():
            tell(f"{given.date} {code} 글을 고치지 못해 지난 글을 그대로 둡니다. {reason}")
    if unfinished:
        print(f"다음에 다시 쓸 글 {len(unfinished)}편: {', '.join(unfinished)}")
    if missing:
        raise SystemExit(f"글 {len(missing)}편을 받지 못했습니다: {', '.join(missing)}")


def keep_trying(given, clock=lambda: datetime.now(story.KST), rest=time.sleep):
    failures, end = 0, end_of(clock())
    while True:
        try:
            return update(given, clock, end)
        except (Exception, SystemExit) as failure:
            failures += 1
            reason = f"{type(failure).__name__}: {failure}"
        print(reason)
        if is_late(clock(), end):
            raise SystemExit(f"{GIVE_UP_AT}까지 마치지 못했습니다")
        if failures == FAILURES_TO_TELL:
            tell(f"{given.date} 글 고치기가 멈춰 {GIVE_UP_AT}까지 다시 해 봅니다. {reason[:600]}")
        rest(REST_SECONDS)


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)
    keep_trying(options())
