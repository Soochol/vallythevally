#!/usr/bin/env python3
import argparse
import datetime
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote

DESCRIPTION = "키움 공식 REST 명세를 갱신하고 우리가 쓰는 TR의 변경을 요약한다"
REPO = "Kiwoom-Securities/Kiwoom-REST-API"
REPO_URL = f"https://github.com/{REPO}"
SPEC_PATH_IN_REPO = "kiwoom/_data/kiwoom_api_spec.json"
VENDORED_FILES = {
    "kiwoom_api_spec.json": SPEC_PATH_IN_REPO,
    "LICENSE": "LICENSE.md",
    "NOTICE": "NOTICE",
}
ROOT = Path(__file__).resolve().parent.parent
VENDOR_DIR = ROOT / "third_party" / "kiwoom-rest-api"
SPEC_FILE = VENDOR_DIR / "kiwoom_api_spec.json"
SOURCE_FILE = VENDOR_DIR / "SOURCE.md"
OUR_TR_SOURCES = [ROOT / "crates" / "kiwoom-core" / "src" / "api_id.rs"]
TR_ID_ARM = re.compile(r'=>\s*"((?:ka|kt|au)\d{5})"')
API_KEY = re.compile(r"\(([a-z]{2}\d{5})\)\s*$")


def gh_api(endpoint, *args):
    command = ["gh", "api", endpoint, *args]
    result = subprocess.run(command, capture_output=True, check=False)
    if result.returncode != 0:
        sys.exit(f"gh api 실패: {endpoint}\n{result.stderr.decode(errors='replace')}")
    return result.stdout


def latest_sha(ref):
    return gh_api(f"repos/{REPO}/commits/{quote(ref)}", "--jq", ".sha").decode().strip()


def fetch_raw(path, sha):
    return gh_api(f"repos/{REPO}/contents/{path}?ref={sha}", "-H", "Accept: application/vnd.github.raw")


def our_tr_ids():
    ids = set()
    for source in OUR_TR_SOURCES:
        ids.update(TR_ID_ARM.findall(source.read_text(encoding="utf-8")))
    if not ids:
        sys.exit(f"우리 TR을 하나도 찾지 못했습니다: {', '.join(str(source) for source in OUR_TR_SOURCES)}")
    return ids


def is_portal_spec(spec):
    return "errorCodeList" in spec and "apis" not in spec


def apis_by_tr_id(spec):
    if is_portal_spec(spec):
        return {tr_id: api for tr_id, api in spec.items() if tr_id != "errorCodeList"}
    by_id = {}
    for key, api in spec["apis"].items():
        match = API_KEY.search(key)
        tr_id = match.group(1) if match else api["meta"].get("API ID")
        by_id[tr_id] = api
    return by_id


def field_tree(elements):
    fields = {}
    parents = []
    for element in elements:
        if element.get("is_section"):
            continue
        if "itemId" in element:
            field_type = element.get("type", "")
            if not field_type:
                continue
            name = element["itemId"]
            depth = 0
            while name.startswith("- "):
                name = name[2:]
                depth += 1
        else:
            field_type = element.get("type", "")
            name = element["element"]
            depth = element.get("depth", 0)
        del parents[depth:]
        path = ".".join([*parents, name])
        fields[path] = {"type": field_type, "required": element.get("required", "")}
        parents.append(name)
    return fields


def tr_shape(api):
    if "requestIo" in api:
        return {
            "url": api.get("url"),
            "method": api.get("method"),
            "request": field_tree(api.get("requestIo", [])),
            "response": field_tree(api.get("responseIo", [])),
        }
    meta = api["meta"]
    return {
        "url": meta.get("URL"),
        "method": meta.get("Method"),
        "request": field_tree(api["request"].get("body", [])),
        "response": field_tree(api["response"].get("body", [])),
    }


def error_codes_map(spec):
    if is_portal_spec(spec):
        return {row["errCode"]: row["errMsg"] for row in spec["errorCodeList"]}
    return {row["오류코드"]: row["오류메시지"] for row in spec["error_codes"]}


def diff_fields(label, before, after, report):
    for path in sorted(after.keys() - before.keys()):
        report.append(f"  {label} 추가: {path} ({after[path]['type']}, required={after[path]['required']})")
    for path in sorted(before.keys() - after.keys()):
        report.append(f"  {label} 삭제: {path}")
    for path in sorted(before.keys() & after.keys()):
        if before[path]["type"] != after[path]["type"]:
            report.append(f"  {label} 타입 변경: {path} {before[path]['type']} -> {after[path]['type']}")
        if before[path]["required"] != after[path]["required"]:
            report.append(f"  {label} required 변경: {path} {before[path]['required']} -> {after[path]['required']}")


def diff_specs(saved, latest, tr_ids):
    saved_apis, latest_apis = apis_by_tr_id(saved), apis_by_tr_id(latest)
    report = []
    for tr_id in sorted(tr_ids):
        before, after = saved_apis.get(tr_id), latest_apis.get(tr_id)
        if before is None and after is None:
            report.append(f"{tr_id}: 받아 둔 명세와 최신 명세 모두에 없음")
            continue
        if before is None:
            report.append(f"{tr_id}: 최신 명세에 새로 생김")
            continue
        if after is None:
            report.append(f"{tr_id}: 최신 명세에서 사라짐")
            continue
        old, new = tr_shape(before), tr_shape(after)
        lines = []
        for name in ("url", "method"):
            if old[name] != new[name]:
                lines.append(f"  {name} 변경: {old[name]} -> {new[name]}")
        diff_fields("요청", old["request"], new["request"], lines)
        diff_fields("응답", old["response"], new["response"], lines)
        if lines:
            report.append(f"{tr_id}:")
            report.extend(lines)
    saved_codes = error_codes_map(saved)
    latest_codes = error_codes_map(latest)
    for code in sorted(latest_codes.keys() - saved_codes.keys()):
        report.append(f"오류코드 추가: {code} {latest_codes[code]}")
    for code in sorted(saved_codes.keys() - latest_codes.keys()):
        report.append(f"오류코드 삭제: {code} {saved_codes[code]}")
    for code in sorted(saved_codes.keys() & latest_codes.keys()):
        if saved_codes[code] != latest_codes[code]:
            report.append(f"오류코드 메시지 변경: {code} {saved_codes[code]} -> {latest_codes[code]}")
    return report


def recorded_sha256():
    match = re.search(r"SHA-256: `([0-9a-f]{64})`", SOURCE_FILE.read_text(encoding="utf-8"))
    return match.group(1) if match else None


def source_text(sha, spec_bytes):
    today = datetime.date.today().isoformat()
    return (
        "# 키움 공식 REST API 명세 출처\n\n"
        f"- 원본: {REPO_URL}\n"
        f"- 라이선스: Apache-2.0 (`LICENSE`, `NOTICE`)\n"
        f"- 받은 커밋: `{sha}`\n"
        f"- 받은 날짜: {today}\n"
        f"- 명세 파일: `{SPEC_PATH_IN_REPO}` -> `kiwoom_api_spec.json` (수정 없이 그대로)\n"
        f"- 명세 파일 SHA-256: `{hashlib.sha256(spec_bytes).hexdigest()}`\n\n"
        "갱신은 `python3 scripts/kiwoom-spec.py update` 또는 `python3 scripts/kiwoom-spec.py import <명세.json>`으로 한다. 설명은 `docs/kiwoom-official-spec.md`에 있다.\n"
    )


def portal_source_text(spec_bytes, spec_data):
    today = datetime.date.today().isoformat()
    tr_count = len(apis_by_tr_id(spec_data))
    error_count = len(error_codes_map(spec_data))
    return (
        "# 키움 공식 REST API 명세 출처\n\n"
        f"- 출처: 키움 공식 REST API 명세 JSON (최신 포털 명세 스냅샷, TR {tr_count}개 · 오류코드 {error_count}개)\n"
        "- 라이선스: Apache-2.0 (`LICENSE`, `NOTICE`)\n"
        f"- 받은 날짜: {today}\n"
        "- 명세 파일: `kiwoom_api_spec.json` (수정 없이 그대로)\n"
        f"- 명세 파일 SHA-256: `{hashlib.sha256(spec_bytes).hexdigest()}`\n\n"
        "갱신은 `python3 scripts/kiwoom-spec.py import <명세.json>` 또는 `python3 scripts/kiwoom-spec.py diff --offline`으로 한다. 설명은 `docs/kiwoom-official-spec.md`에 있다.\n"
    )


def replace_vendor_dir(files):
    VENDOR_DIR.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=VENDOR_DIR.parent, prefix=f".{VENDOR_DIR.name}.") as work:
        staged, previous = Path(work) / "staged", Path(work) / "previous"
        if VENDOR_DIR.exists():
            shutil.copytree(VENDOR_DIR, staged)
        else:
            staged.mkdir()
        for name, data in files.items():
            (staged / name).write_bytes(data)
        if VENDOR_DIR.exists():
            VENDOR_DIR.rename(previous)
        try:
            staged.rename(VENDOR_DIR)
        except BaseException:
            if previous.exists():
                previous.rename(VENDOR_DIR)
            raise


def command_update(arguments):
    sha = latest_sha(arguments.ref)
    saved = json.loads(SPEC_FILE.read_text(encoding="utf-8")) if SPEC_FILE.exists() else None
    contents = {name: fetch_raw(path, sha) for name, path in VENDORED_FILES.items()}
    latest = json.loads(contents["kiwoom_api_spec.json"])
    if saved is not None:
        report = diff_specs(saved, latest, our_tr_ids())
        print("\n".join(report) if report else "우리가 쓰는 TR과 오류코드는 그대로입니다.")
    replace_vendor_dir({**contents, SOURCE_FILE.name: source_text(sha, contents["kiwoom_api_spec.json"]).encode("utf-8")})
    print(f"갱신: {sha}")


def command_import(arguments):
    incoming_path = Path(arguments.path)
    incoming_bytes = incoming_path.read_bytes()
    incoming = json.loads(incoming_bytes)
    saved = json.loads(SPEC_FILE.read_text(encoding="utf-8")) if SPEC_FILE.exists() else None
    if saved is not None:
        report = diff_specs(saved, incoming, our_tr_ids())
        print("\n".join(report) if report else "우리가 쓰는 TR과 오류코드는 그대로입니다.")
    note = portal_source_text(incoming_bytes, incoming) if is_portal_spec(incoming) else source_text("local", incoming_bytes)
    replace_vendor_dir({"kiwoom_api_spec.json": incoming_bytes, SOURCE_FILE.name: note.encode("utf-8")})
    print(f"반영: {incoming_path} ({hashlib.sha256(incoming_bytes).hexdigest()})")


def command_diff(arguments):
    saved_bytes = SPEC_FILE.read_bytes()
    saved = json.loads(saved_bytes)
    tr_ids = our_tr_ids()
    if arguments.offline:
        recorded = recorded_sha256()
        actual = hashlib.sha256(saved_bytes).hexdigest()
        if recorded != actual:
            sys.exit(f"받아 둔 명세가 SOURCE.md의 SHA-256과 다릅니다: {actual} != {recorded}")
        latest = saved
    else:
        latest = json.loads(fetch_raw(SPEC_PATH_IN_REPO, latest_sha(arguments.ref)))
    report = diff_specs(saved, latest, tr_ids)
    missing = sorted(tr_id for tr_id in tr_ids if tr_id not in apis_by_tr_id(saved))
    if missing:
        report.append(f"받아 둔 명세에 없는 우리 TR: {', '.join(missing)}")
    if report:
        print("\n".join(report))
        sys.exit(1)
    print(f"차이 없음 (우리 TR {len(tr_ids)}개)")


def main():
    parser = argparse.ArgumentParser(description=DESCRIPTION)
    commands = parser.add_subparsers(dest="command", required=True)
    update = commands.add_parser("update", help="최신 명세를 받아 파일과 SOURCE.md를 바꾼다")
    update.add_argument("--ref", default="main")
    update.set_defaults(run=command_update)
    import_cmd = commands.add_parser("import", help="로컬 명세 JSON으로 파일과 SOURCE.md를 바꾼다")
    import_cmd.add_argument("path")
    import_cmd.set_defaults(run=command_import)
    diff = commands.add_parser("diff", help="받아 둔 명세와 최신 명세의 차이를 우리 TR만 요약한다")
    diff.add_argument("--ref", default="main")
    diff.add_argument("--offline", action="store_true", help="네트워크 없이 받아 둔 파일의 무결성과 우리 TR 존재만 확인한다")
    diff.set_defaults(run=command_diff)
    arguments = parser.parse_args()
    arguments.run(arguments)


if __name__ == "__main__":
    main()
