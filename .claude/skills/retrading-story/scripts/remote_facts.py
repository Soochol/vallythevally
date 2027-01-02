import json
import os
import pathlib
import sqlite3
import sys
import time

FOLDER = "stock-stories"
DATABASE = "facts.db"
SCHEMA_VERSION = 1
LOCK_WAIT_SECONDS = 30
SCHEMA = (
    """CREATE TABLE facts (
        receipt_no TEXT PRIMARY KEY,
        code TEXT NOT NULL,
        date TEXT NOT NULL,
        line TEXT,
        evidence TEXT,
        weight TEXT CHECK (weight IN ('rewrite', 'listed', 'routine')),
        problem TEXT,
        call_id INTEGER NOT NULL
    )""",
    "CREATE INDEX facts_by_code ON facts (code, date)",
    "CREATE TABLE seen (receipt_no TEXT PRIMARY KEY, code TEXT NOT NULL, call_id INTEGER NOT NULL)",
    """CREATE TABLE calls (
        id INTEGER PRIMARY KEY,
        at INTEGER NOT NULL,
        task TEXT NOT NULL,
        model TEXT NOT NULL,
        input INTEGER NOT NULL,
        output INTEGER NOT NULL,
        usd REAL NOT NULL
    )""",
    f"PRAGMA user_version = {SCHEMA_VERSION}",
)


BUSINESSES = """CREATE TABLE IF NOT EXISTS businesses (
    code TEXT PRIMARY KEY,
    receipt_no TEXT NOT NULL,
    year INTEGER NOT NULL,
    quarter INTEGER NOT NULL,
    line TEXT,
    basis TEXT CHECK (basis IN ('segment', 'product', 'region')),
    parts TEXT NOT NULL,
    overlaps INTEGER NOT NULL,
    problem TEXT,
    call_id INTEGER NOT NULL
)"""
BUSINESS_COLUMNS = ("code", "receiptNo", "year", "quarter", "line", "basis", "parts", "overlaps", "problem")


def database_path(shared_dir):
    return pathlib.Path(shared_dir) / FOLDER / DATABASE


def known_receipts(shared_dir):
    path = database_path(shared_dir)
    if not path.exists():
        return set()
    database = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=LOCK_WAIT_SECONDS)
    try:
        return {receipt for (receipt,) in database.execute("SELECT receipt_no FROM facts")}
    finally:
        database.close()


def pending(financials, shared_dir, most):
    known = known_receipts(shared_dir)
    database = sqlite3.connect(f"file:{pathlib.Path(financials)}?mode=ro", uri=True, timeout=LOCK_WAIT_SECONDS)
    try:
        rows = database.execute(
            """SELECT f.receipt_no, f.stock_code, f.filed_on, f.title, f.body, COALESCE(m.corp_name, '')
            FROM notable_filings f LEFT JOIN market_disclosures m ON m.rcept_no = f.receipt_no
            WHERE f.body <> '' AND f.title NOT LIKE '%(잠정)실적%' ORDER BY f.filed_on DESC, f.receipt_no DESC"""
        )
        names = ("receiptNo", "code", "date", "title", "body", "name")
        found = (dict(zip(names, row)) for row in rows if row[0] not in known)
        return [filing for filing, _ in zip(found, range(most))]
    finally:
        database.close()


def has_table(database, name):
    return database.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone() is not None


def opened(path):
    return sqlite3.connect(f"file:{pathlib.Path(path)}?mode=ro", uri=True, timeout=LOCK_WAIT_SECONDS)


def rows_of(path, table, query):
    if not path.exists():
        return []
    database = opened(path)
    try:
        return database.execute(query).fetchall() if has_table(database, table) else []
    finally:
        database.close()


def pending_businesses(financials, shared_dir, most):
    read = set(rows_of(database_path(shared_dir), "businesses", "SELECT code, receipt_no FROM businesses"))
    storied = {code for (code,) in rows_of(pathlib.Path(shared_dir) / FOLDER / "stories.db", "stories", "SELECT DISTINCT code FROM stories")}
    reports = rows_of(pathlib.Path(financials), "business_reports", "SELECT corp_code, receipt_no, business_year, quarter, revenue, revenue_before, body FROM business_reports WHERE body IS NOT NULL")
    securities = [(code, json.loads(body)["company"]) for code, body in rows_of(pathlib.Path(financials), "securities", "SELECT stock_code, body FROM securities ORDER BY stock_code DESC")]
    companies = {company["corp_code"]: (code, company["name"]) for code, company in securities if company}
    names = ("receiptNo", "year", "quarter", "revenue", "revenueBefore", "body")
    found = [{"code": companies[corp][0], "name": companies[corp][1], **dict(zip(names, row))} for corp, *row in reports if corp in companies]
    waiting = [report for report in found if (report["code"], report["receiptNo"]) not in read]
    return sorted(waiting, key=lambda report: (report["code"] not in storied, report["code"]))[:most]


def put(shared_dir, batches):
    path = database_path(shared_dir)
    path.parent.mkdir(exist_ok=True)
    fresh = not path.exists()
    target = path.with_name(f"{DATABASE}.next") if fresh else path
    if fresh:
        for leftover in (target, target.with_name(f"{target.name}-journal")):
            leftover.unlink(missing_ok=True)
    database = sqlite3.connect(target, timeout=LOCK_WAIT_SECONDS, isolation_level=None)
    try:
        database.execute("BEGIN IMMEDIATE")
        for statement in SCHEMA if fresh else ():
            database.execute(statement)
        version = database.execute("PRAGMA user_version").fetchone()[0]
        if version != SCHEMA_VERSION:
            raise SystemExit(f"{DATABASE}의 스키마 버전이 {version}입니다. {SCHEMA_VERSION}이어야 합니다")
        database.execute(BUSINESSES)
        for batch in batches:
            spent = batch["call"]
            call = database.execute(
                "INSERT INTO calls (at, task, model, input, output, usd) VALUES (?, ?, ?, ?, ?, ?)",
                (int(time.time()), spent["task"], spent["model"], spent["input"], spent["output"], spent["usd"]),
            ).lastrowid
            database.executemany(
                "INSERT OR REPLACE INTO facts (receipt_no, code, date, line, evidence, weight, problem, call_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [(*(fact[name] for name in ("receiptNo", "code", "date", "line", "evidence", "weight", "problem")), call) for fact in batch.get("facts", [])],
            )
            database.executemany("INSERT OR REPLACE INTO seen (receipt_no, code, call_id) VALUES (?, ?, ?)", [(receipt, batch["code"], call) for receipt in batch.get("seen", [])])
            if "business" in batch:
                told = {**batch["business"], "parts": json.dumps(batch["business"]["parts"], ensure_ascii=False)}
                database.execute("INSERT OR REPLACE INTO businesses VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (*(told[name] for name in BUSINESS_COLUMNS), call))
        database.execute("COMMIT")
    finally:
        database.close()
    if fresh:
        os.replace(target, path)
    return {"written": sum(len(batch.get("facts", [])) for batch in batches)}


if __name__ == "__main__":
    request = json.loads(sys.argv[1])
    home = pathlib.Path.home()
    waiting = {"pending": pending, "pending-businesses": pending_businesses}.get(request["do"])
    if waiting:
        print(json.dumps(waiting(home / request["financials"], home / request["shared"], request["most"]), ensure_ascii=False))
    else:
        print(json.dumps(put(home / request["shared"], json.load(sys.stdin))))
