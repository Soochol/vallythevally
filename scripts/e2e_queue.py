import contextlib
import fcntl
from pathlib import Path
import time

import dev


RUNNING_SLOTS = 1
POLL_SECONDS = 1


def queue_directory(root):
    common = dev.output(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], root)
    return Path(common) / "e2e-queue"


def ticket_numbers(directory):
    return sorted(int(path.stem) for path in directory.glob("*.ticket") if path.stem.isdecimal())


def ticket_path(directory, number):
    return directory / f"{number}.ticket"


def is_held(path):
    try:
        stream = path.open("a")
    except FileNotFoundError:
        return False
    with stream:
        try:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
    return False


def held_before(directory, number):
    with dev.locked(directory / "queue.lock"):
        held = 0
        for other in ticket_numbers(directory):
            if other >= number:
                break
            path = ticket_path(directory, other)
            if is_held(path):
                held += 1
            else:
                path.unlink(missing_ok=True)
        return held


def take_ticket(directory):
    with dev.locked(directory / "queue.lock"):
        number = max(ticket_numbers(directory), default=0) + 1
        stream = ticket_path(directory, number).open("a")
        fcntl.flock(stream, fcntl.LOCK_EX)
        return number, stream


@contextlib.contextmanager
def turn(root, say):
    directory = queue_directory(root)
    number, stream = take_ticket(directory)
    try:
        announced = None
        while (held := held_before(directory, number)) >= RUNNING_SLOTS:
            waiting = held - RUNNING_SLOTS
            if waiting != announced:
                say(f"다른 E2E {RUNNING_SLOTS}개가 도는 중이라 차례를 기다립니다. 먼저 기다리는 실행 {waiting}개")
                announced = waiting
            time.sleep(POLL_SECONDS)
        if announced is not None:
            say("차례가 되어 E2E를 시작합니다")
        yield
    finally:
        with dev.locked(directory / "queue.lock"):
            ticket_path(directory, number).unlink(missing_ok=True)
            stream.close()
