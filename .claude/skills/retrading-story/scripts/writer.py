import json
import os
import subprocess
import tempfile
from pathlib import Path

import checks
import facts as fact_builder

PROMPT_FILE = Path(__file__).resolve().parents[1] / "writer.md"
WRITER_TIMEOUT_SECS = 600
WEIGHT_NAMES = {"severe": "심각", "bad": "불리할 수 있음", "good": "유리할 수 있음", "neutral": "중립"}
TEXT = {"type": "string"}
SOURCES = {"type": "array", "items": TEXT}


def listed(properties, most):
    return {"type": "array", "maxItems": most, "items": {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}}


SCENE = {"from": TEXT, "name": TEXT, "title": TEXT, "happened": TEXT, "thought": TEXT, "sources": SOURCES}
QUESTION = {"title": TEXT, "when": TEXT, "due": TEXT, "quarter": TEXT, "known": TEXT, "unknown": TEXT, "sources": SOURCES}
STORY = {
    "title": TEXT, "lead": TEXT, "why": TEXT, "headlineSources": SOURCES,
    "yearScenes": listed(SCENE, 6), "fiveYearScenes": listed(SCENE, 6), "questions": listed(QUESTION, 3),
}
SCHEMA = {"type": "object", "properties": STORY, "required": list(STORY), "additionalProperties": False}


class WriterFailed(Exception):
    pass


def past_lines(source):
    return [f"P{index} {item['date']} {item['pressName']} | {item['title']}\n{item['body']}" for index, item in enumerate(source["past"], 1)]


def scene_lines(previous):
    sets = (("지난 1년", "yearScenes"), ("지난 5년", "fiveYearScenes"))
    return [f"{label}: " + " / ".join(f"{scene['from']} {scene['name']}: {scene['title']}" for scene in previous[key]) for label, key in sets if previous[key]]


def brief(source, facts, previous=None):
    lines = [f"종목: {source['name']}({source['code']}), 기준일 {source['date']}", f"유형: {fact_builder.story_type(source)}", "", "[우리 자료]"]
    lines += [f"{fact['id']} {fact['name']}: {fact['text']}" for fact in facts]
    lines += ["", "[기사]"]
    lines += [f"N{index} {item['date']} {item['pressName']} | {item['title']}\n{item['body']}" for index, item in enumerate(source["articles"], 1)]
    lines += ["", "[공시]"]
    lines += [f"D{index} {item['date']} {item['kind']}({WEIGHT_NAMES[item['weight']]}) | {item['title']}\n{item['body']}" for index, item in enumerate(source["filings"], 1)]
    lines += ["", "[지난 기사와 공시]", *past_lines(source)]
    if previous:
        lines += ["", "[지난번에 쓴 장면]", *scene_lines(previous)]
    return "\n".join(lines)


def ask(model, prompt, instructions=None, schema=SCHEMA):
    environment = {key: value for key, value in os.environ.items() if key != "CLAUDECODE"} | {"DISABLE_PROMPT_CACHING": "1"}
    command = [
        "claude", "-p", "--safe-mode", "--strict-mcp-config", "--tools", "", "--no-session-persistence", "--model", model,
        "--system-prompt", instructions or PROMPT_FILE.read_text(), "--output-format", "json", "--json-schema", json.dumps(schema, ensure_ascii=False),
    ]
    with tempfile.TemporaryDirectory() as empty:
        done = subprocess.run(command, input=prompt, capture_output=True, text=True, cwd=empty, env=environment, timeout=WRITER_TIMEOUT_SECS)
    try:
        reply = json.loads(done.stdout)
    except json.JSONDecodeError as failure:
        raise WriterFailed((done.stderr or done.stdout)[-300:]) from failure
    if reply.get("is_error") or "structured_output" not in reply:
        raise WriterFailed(str(reply.get("result"))[:300])
    usage = reply["usage"]
    spent = {
        "input": usage["input_tokens"] + usage["cache_creation_input_tokens"] + usage["cache_read_input_tokens"],
        "output": usage["output_tokens"], "usd": reply["total_cost_usd"], "seconds": reply["duration_ms"] / 1000,
    }
    return reply["structured_output"], spent


def write_story(source, model, asking=ask, previous=None):
    facts = fact_builder.build(source)
    prompt = brief(source, facts, previous)
    story, spent = asking(model, prompt)
    story = checks.without_flat_ending(checks.with_window_starts(story, source), source)
    first = checks.story_problems(story, source, facts)
    attempts, final = [spent], first
    if first:
        fixed = f"{prompt}\n\n[앞서 쓴 답]\n{json.dumps(story, ensure_ascii=False)}\n\n[고칠 것]\n{checks.problem_lines(first, story)}\n\n고칠 것만 고쳐 전체를 다시 냅니다. 근거가 없는 숫자는 빼거나 근거 번호를 바로잡습니다."
        story, spent = asking(model, fixed)
        story = checks.without_flat_ending(checks.with_window_starts(story, source), source)
        attempts.append(spent)
        final = checks.story_problems(story, source, facts)
    held = any(group == "headline" for group, _, _ in final)
    return {
        "code": source["code"], "name": source["name"], "date": source["date"], "model": model, "type": fact_builder.story_type(source),
        "held": held, "story": checks.without_failed(story, final), "facts": facts,
        "problems": {"first": [list(problem) for problem in first], "final": [list(problem) for problem in final]}, "attempts": attempts,
    }
