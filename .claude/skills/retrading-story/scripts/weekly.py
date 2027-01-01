import json
import os
import signal
import subprocess
import sys
import time
from datetime import datetime, time as clock, timedelta
from pathlib import Path

import retrading_story as story

PROBE = "005930"
EVERY_WEEK, FIRST_WEEK = 300, 1000
WHOLE_PASSES = 2
ENOUGH_SOURCES = 0.95
REST_SECONDS = 1800
LEAST_HOURS = 12
CLOSING = clock(23, 0)


def saturday_of(today):
    return today - timedelta(days=(today.weekday() - 5) % 7)


def stock_count(saturday):
    return FIRST_WEEK if saturday.day <= 7 else EVERY_WEEK


def deadline_of(saturday, now):
    sunday_night = datetime.combine(saturday + timedelta(days=1), CLOSING, story.KST)
    return max(sunday_night, now + timedelta(hours=LEAST_HOURS))


def last_bar(path):
    return json.loads(path.read_text())["bars"][-1][0]


def written_bar(day):
    folders = [folder for folder in story.KEPT.glob("????-??-??") if folder.name != day]
    found = [next(folder.glob("*/sources.json"), None) for folder in folders]
    return max((last_bar(path) for path in found if path), default=0)


def run(deadline, *words):
    left = max(1, (deadline - datetime.now(story.KST)).total_seconds())
    running = subprocess.Popen([sys.executable, "-B", str(story.HERE / "retrading_story.py"), *words], start_new_session=True)
    try:
        return running.wait(timeout=left) == 0
    except subprocess.TimeoutExpired:
        os.killpg(running.pid, signal.SIGTERM)
        running.wait()
        return False


def notify(text):
    subprocess.run(["notify-send", "종목 이야기", text], check=False)


def until(deadline, step):
    told = False
    while not step():
        if not told:
            notify("멈춰서 30분마다 다시 해 봅니다. 사용량 한도, Claude 로그인, 서버 접속을 확인하세요")
            told = True
        if datetime.now(story.KST) + timedelta(seconds=REST_SECONDS) >= deadline:
            return False
        print(f"{REST_SECONDS // 60}분 뒤 이어서 합니다", flush=True)
        time.sleep(REST_SECONDS)
    return True


def results(day):
    folder = story.folder(day)
    stories = [json.loads(path.read_text()) for path in folder.glob(f"*/story-{story.MODEL}.json")]
    return {
        "sources": len(list(folder.glob("*/sources.json"))), "written": len(stories), "held": sum(result["held"] for result in stories),
        "usd": round(sum(attempt["usd"] for result in stories for attempt in result["attempts"]), 2),
    }


def refresh(day, count, deadline):
    dated = ("--date", day, "--model", story.MODEL)
    ranking = ("시가총액", str(count))

    def whole_pass():
        passed = all(run(deadline, "propose", *ranking, *dated) for _ in range(WHOLE_PASSES))
        return passed and results(day)["sources"] >= count * ENOUGH_SOURCES

    finished = until(deadline, whole_pass)
    found = results(day)
    if found["written"] == found["held"]:
        raise SystemExit("올릴 이야기를 하나도 쓰지 못했습니다")
    if not until(deadline + timedelta(hours=1), lambda: run(deadline + timedelta(hours=1), "publish", *ranking, *dated)):
        raise SystemExit("쓴 이야기를 서버에 올리지 못했습니다")
    return {"count": count, "finished": finished, **found}


def summary(done):
    state = "끝" if done["finished"] else "시간 안에 다 쓰지 못함"
    unwritten = done["count"] - done["written"]
    return f"{state}. {done['count']}종목 가운데 {done['written'] - done['held']}종목을 올렸습니다. 보류 {done['held']}, 쓰지 않음 {unwritten}, {done['usd']:.2f}달러"


def main():
    now = datetime.now(story.KST)
    saturday = saturday_of(now.date())
    day, deadline = saturday.isoformat(), deadline_of(saturday, now)
    mark = story.folder(day) / "weekly.json"
    if mark.exists():
        print(f"{day} 이야기는 이미 올렸습니다")
        return
    probe = story.source_path(day, PROBE)
    if not until(deadline, lambda: run(deadline, "prepare", PROBE, "--date", day) and probe.exists()):
        raise SystemExit("서버에서 자료를 받지 못했습니다")
    if last_bar(probe) <= written_bar(day):
        print(f"{day}까지 새로 열린 장이 없어 건너뜁니다")
        return
    done = refresh(day, stock_count(saturday), deadline)
    story.save(mark, done)
    print(summary(done))
    notify(summary(done))


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)
    main()
