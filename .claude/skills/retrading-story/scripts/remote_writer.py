import json
import os
import pathlib
import sqlite3
import sys
import time

FOLDER = "stock-stories"
DATABASE = "stories.db"
SCHEMA_VERSION = 1
LOCK_WAIT_SECONDS = 30
COLUMNS = ("code", "date", "type", "model", "title")
SCHEMA = (
    """CREATE TABLE stories (
        code TEXT NOT NULL,
        date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        type TEXT NOT NULL,
        model TEXT NOT NULL,
        title TEXT NOT NULL,
        published_at INTEGER NOT NULL,
        body TEXT NOT NULL,
        PRIMARY KEY (code, date)
    )""",
    "CREATE INDEX stories_by_type ON stories (type, date)",
    f"PRAGMA user_version = {SCHEMA_VERSION}",
)


def row(story, published_at):
    body = {name: value for name, value in story.items() if name not in COLUMNS}
    return (*(story[name] for name in COLUMNS), published_at, json.dumps(body, ensure_ascii=False))


def put(path, stories, schema):
    database = sqlite3.connect(path, timeout=LOCK_WAIT_SECONDS, isolation_level=None)
    try:
        database.execute("BEGIN IMMEDIATE")
        for statement in schema:
            database.execute(statement)
        found = database.execute("PRAGMA user_version").fetchone()[0]
        if found != SCHEMA_VERSION:
            raise SystemExit(f"{DATABASE}의 스키마 버전이 {found}입니다. {SCHEMA_VERSION}이어야 합니다")
        database.executemany(
            f"INSERT OR REPLACE INTO stories ({', '.join(COLUMNS)}, published_at, body) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [row(story, int(time.time())) for story in stories],
        )
        database.execute("COMMIT")
    finally:
        database.close()


def store(shared_dir, stories):
    folder = pathlib.Path(shared_dir) / FOLDER
    folder.mkdir(exist_ok=True)
    path = folder / DATABASE
    if path.exists():
        put(path, stories, ())
    else:
        draft = folder / f"{DATABASE}.next"
        for leftover in (draft, folder / f"{draft.name}-journal"):
            leftover.unlink(missing_ok=True)
        put(draft, stories, SCHEMA)
        os.replace(draft, path)
    return {"written": len(stories)}


if __name__ == "__main__":
    print(json.dumps(store(pathlib.Path.home() / sys.argv[1], json.load(sys.stdin))))
