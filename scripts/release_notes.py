import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROMPT_FILE = Path(__file__).with_name("release-notes-writer.md")
PLACES_FILE = ROOT / "web/src/features/whats-new/releasePlaces.json"
SCENES_FILE = ROOT / "web/e2e/release-scenes.json"
FORBIDDEN_FILE = ROOT / "web/src/lib/forbiddenPublicCopy.json"
MODEL = "claude-sonnet-5-6"
WRITER_TIMEOUT_SECONDS = 300
MAX_ITEMS = 8
MAX_TITLE = 40
MAX_BODY = 120
MAX_PULL_BODY = 3000
KINDS = ("new", "changed", "fixed")
KIND_LABELS = {"new": "새로 생김", "changed": "달라짐", "fixed": "고침"}
HOUSE_WORDS = ("스크리너", "배포", "서버", "e2e", "API", "PR ")
CODE_MARKS = re.compile(r"[`<>\n]|https?://|#\d")


class WriterFailed(Exception):
    pass


def places():
    return json.loads(PLACES_FILE.read_text(encoding="utf-8"))


def special_scenes():
    return {scene: label for scene, label in json.loads(SCENES_FILE.read_text(encoding="utf-8")).items() if "+" in scene}


def schema():
    text = {"type": "string"}
    fields = {"kind": {"type": "string", "enum": list(KINDS)}, "title": text, "body": text, "place": {"type": "string", "enum": ["", *places()]}, "scene": {"type": "string", "enum": ["", *special_scenes()]}, "pulls": {"type": "array", "items": {"type": "integer"}}}
    item = {"type": "object", "properties": fields, "required": list(fields), "additionalProperties": False}
    return {"type": "object", "properties": {"items": {"type": "array", "maxItems": MAX_ITEMS, "items": item}}, "required": ["items"], "additionalProperties": False}


def ask(prompt):
    environment = {key: value for key, value in os.environ.items() if key != "CLAUDECODE"}
    command = [
        "claude", "-p", "--safe-mode", "--strict-mcp-config", "--tools", "", "--no-session-persistence", "--model", MODEL,
        "--system-prompt", PROMPT_FILE.read_text(encoding="utf-8"), "--output-format", "json", "--json-schema", json.dumps(schema(), ensure_ascii=False),
    ]
    try:
        with tempfile.TemporaryDirectory() as empty:
            done = subprocess.run(command, input=prompt, capture_output=True, text=True, cwd=empty, env=environment, timeout=WRITER_TIMEOUT_SECONDS)
        reply = json.loads(done.stdout)
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as failure:
        raise WriterFailed(f"글쓰기 모델이 답하지 않았습니다({type(failure).__name__})") from failure
    if reply.get("is_error") or "structured_output" not in reply:
        raise WriterFailed(str(reply.get("result"))[:200])
    return reply["structured_output"]["items"]


def problems(items, numbers):
    forbidden = [entry["term"] for entry in json.loads(FORBIDDEN_FILE.read_text(encoding="utf-8"))] + list(HOUSE_WORDS)
    known = places()
    found = [] if len(items) <= MAX_ITEMS else [f"{MAX_ITEMS}개까지만 씁니다"]
    for index, item in enumerate(items, 1):
        words = f"{item['title']} {item['body']}"
        found += [f"{index}번: \"{term.strip()}\"을 쓰지 않습니다" for term in forbidden if term in words]
        if item["kind"] not in KINDS:
            found.append(f"{index}번: 종류가 맞지 않습니다")
        if not 1 <= len(item["title"].strip()) <= MAX_TITLE:
            found.append(f"{index}번: 제목은 1~{MAX_TITLE}자입니다(지금 {len(item['title'])}자)")
        if len(item["body"]) > MAX_BODY:
            found.append(f"{index}번: 설명은 {MAX_BODY}자까지입니다(지금 {len(item['body'])}자)")
        if CODE_MARKS.search(words):
            found.append(f"{index}번: 코드 표시·주소·PR 번호·줄바꿈을 쓰지 않습니다")
        if item["place"] and item["place"] not in known:
            found.append(f"{index}번: 여는 화면이 목록에 없습니다")
        if item["scene"] and item["scene"].split("+")[0] != item["place"]:
            found.append(f"{index}번: 장면이 여는 화면과 맞지 않습니다")
        if not item["pulls"] or not set(item["pulls"]) <= numbers:
            found.append(f"{index}번: 근거 PR 번호가 맞지 않습니다")
    return found


def prompt_for(pulls):
    lines = ["[여는 화면]", *(f"{place} {label}" for place, label in places().items()), "", "[따로 찍은 장면]", *(f"{scene} {label}" for scene, label in special_scenes().items()), "", "[머지된 PR]"]
    for pull in pulls:
        lines += [f"PR {pull['number']}: {pull['title']}", pull["body"][:MAX_PULL_BODY], "---"]
    return "\n".join(lines)


def write(pulls, asking=ask):
    if not pulls:
        return {"big": False, "items": []}
    numbers = {pull["number"] for pull in pulls}
    prompt = prompt_for(pulls)
    items = asking(prompt)
    wrong = problems(items, numbers)
    if wrong:
        items = asking(f"{prompt}\n\n[앞서 쓴 답]\n{json.dumps(items, ensure_ascii=False)}\n\n[고칠 것]\n" + "\n".join(wrong) + "\n\n고칠 것만 고쳐 전체를 다시 냅니다.")
        wrong = problems(items, numbers)
    if wrong:
        raise WriterFailed("; ".join(wrong)[:300])
    return {
        "big": any(item["kind"] != "fixed" for item in items),
        "items": [{"kind": item["kind"], "title": item["title"].strip(), "body": item["body"].strip(), "place": item["place"] or None, "scene": item["scene"] or item["place"] or None} for item in items],
    }


def shown(note):
    return [f"  [{KIND_LABELS[item['kind']]}] {item['title']}" + (f" — {item['body']}" if item["body"] else "") for item in note["items"]]
