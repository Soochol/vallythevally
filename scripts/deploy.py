#!/usr/bin/env python3
import argparse
import datetime
import html
import json
import shlex
import shutil
import subprocess
import re
import sys
import tarfile
import tempfile
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

import e2e_select
import release_notes

ROOT = Path(__file__).resolve().parent.parent
REPO = "Soochol/vallythevally"
CONFIG_PATH = Path.home() / ".config/vally/deploy.json"
E2E_RUNS = ROOT / "target/web-runs"
LOGS = ROOT / "target/deploy-logs"
NOTES = ROOT / "target/release-notes"
SUBSET_FLAGS = ("--quick", "--changed", "--grep", "-g", "--shard", "--last-failed", "--only-changed")
VALUE_OPTIONS = ("--workers", "-j")
CATALOG_TOKEN_FILE = Path.home() / ".config/vally/catalog-token"
API_PORT = 8790
KST = datetime.timezone(datetime.timedelta(hours=9))
VERSION_TAG = re.compile(r"^([0-9a-f]{40})\trefs/tags/v(2\d{3}\.\d{1,2}\.\d{1,2}(?:\.\d+)?)(\^\{\})?$", re.MULTILINE)
SHOWN_CHANGE = re.compile(r"^(feat|fix|perf)(?:\([^)]*\))?!?:\s*(.+)$")
CHANGE_KINDS = {"feat": "new", "fix": "fixed", "perf": "changed"}
MERGED_PULL = "Merge pull request "
PULL_NUMBER = re.compile(r"^Merge pull request #(\d+) ", re.MULTILINE)
MAX_NOTE_ITEMS = 40
MAX_NOTE_TITLE = 60
PICTURED_ITEMS = 3
SENT_FIELDS = ("kind", "title", "body", "place")
E2E_FOLDER = "web/e2e/"
SPEC_ARGUMENT = re.compile(r"^e2e/[^:/]+\.spec\.ts$")
FULL_SHA = re.compile(r"^[0-9a-f]{40}$")
CHECK_WAIT_SECONDS = 30
EXIT_STOPPED = 1


@dataclass(frozen=True)
class DeployConfig:
    host: str
    cwd: str
    env: dict = field(default_factory=dict)
    check_url: str = ""
    build_cwd: str = ""


@dataclass(frozen=True)
class Ran:
    code: int
    out: str
    err: str


@dataclass(frozen=True)
class Step:
    name: str
    argv: tuple
    timeout: int


@dataclass(frozen=True)
class SpecRerun:
    base: str
    run: str
    specs: tuple


class DeployStopped(Exception):
    pass


def build_steps():
    return [
        Step("multiuser-build", ("deploy/multiuser-build",), 5400),
        Step("web-build", ("deploy/web-build",), 1800),
        Step("collector-build", ("deploy/collector-build",), 5400),
    ]


def release_steps():
    return [
        Step("backup", ("deploy/backup",), 600),
        Step("release-copy", ("deploy/release-copy",), 300),
        Step("collector-install", ("deploy/collector-install",), 120),
        Step("multiuser-install", ("deploy/multiuser-install",), 600),
        Step("collector-restart", ("deploy/collector-restart",), 400),
    ]


def plan_steps():
    return build_steps() + release_steps()


def load_config(path):
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise DeployStopped(f"배포 설정 {path}이 없습니다. docs/server-operations.md의 \"배포\" 절대로 host·cwd·env·check_url을 적어 만드세요") from None
    except json.JSONDecodeError as error:
        raise DeployStopped(f"배포 설정 {path}을 JSON으로 읽지 못했습니다: {error}") from None
    missing = [key for key in ("host", "cwd", "check_url") if not raw.get(key)]
    if missing:
        raise DeployStopped(f"배포 설정 {path}에 {', '.join(missing)}이 없습니다")
    env = raw.get("env") or {}
    if not isinstance(env, dict) or not all(isinstance(value, str) for value in env.values()):
        raise DeployStopped(f"배포 설정 {path}의 env는 문자열 값의 객체여야 합니다")
    cwd = raw["cwd"].rstrip("/")
    build_cwd = (raw.get("build_cwd") or f"{cwd}-build").rstrip("/")
    if build_cwd == cwd:
        raise DeployStopped(f"배포 설정 {path}의 build_cwd는 cwd와 다른 폴더여야 합니다")
    return DeployConfig(host=raw["host"], cwd=cwd, env=env, check_url=raw["check_url"], build_cwd=build_cwd)


def release_version(today, tags, sha):
    for commit, version, _ in tags:
        if commit == sha:
            return version
    base = f"{today.year}.{today.month}.{today.day}"
    builds = [int(version[len(base) + 1:] or 1) for _, version, _ in tags if version == base or version.startswith(f"{base}.")]
    return f"{base}.{max(builds) + 1}" if builds else base


def version_tags(runner):
    listed = runner(["git", "-C", str(ROOT), "ls-remote", "--tags", "origin", "v*"], 60)
    if listed.code != 0:
        raise DeployStopped(f"버전 태그를 읽지 못했습니다: {listed.err.strip()}")
    return VERSION_TAG.findall(listed.out)


def last_released(tags, sha, current):
    earlier = [(tuple(map(int, version.split("."))), commit) for commit, version, _ in tags if commit != sha]
    return max(earlier)[1] if earlier else current


def release_items(log):
    items = []
    for entry in log.split("\x1e"):
        subject, _, body = entry.strip().partition("\x1f")
        title = (body.strip().splitlines() or [""])[0] if subject.startswith(MERGED_PULL) else subject
        found = SHOWN_CHANGE.match(title.strip())
        if found:
            items.append({"kind": CHANGE_KINDS[found[1]], "title": found[2][:MAX_NOTE_TITLE], "body": "", "place": None, "imageId": None})
    return sorted(items, key=lambda item: item["kind"] == "fixed")[:MAX_NOTE_ITEMS]


def tag_release(version, sha, runner, say):
    pushed = runner(["git", "-C", str(ROOT), "push", "--quiet", "origin", f"{sha}:refs/tags/v{version}"], 60)
    if pushed.code == 0:
        say(f"버전 태그: v{version}")
    else:
        say(f"주의: 버전 태그 v{version}을 올리지 못했습니다: {pushed.err.strip()}")


def note_request(version, action, note, token):
    fields = {
        "url": f"http://127.0.0.1:{API_PORT}/internal/v1/release-notes/{version}/{action}",
        "request": "PUT",
        "header": "Content-Type: application/json",
        "data": json.dumps(note, ensure_ascii=False),
    }
    lines = [f"{name} = {json.dumps(value, ensure_ascii=False)}" for name, value in fields.items()]
    return "\n".join([*lines, f"header = {json.dumps(f'Authorization: Bearer {token}')}"])


def send_note(config, version, action, note):
    token = CATALOG_TOKEN_FILE.read_text(encoding="utf-8").strip()
    command = "curl --silent --show-error --max-time 20 --output /dev/null --write-out '%{http_code}' --config -"
    try:
        sent = subprocess.run(ssh_argv(config, command), input=note_request(version, action, note, token), capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired:
        return "응답 없음"
    return sent.stdout.strip() or sent.stderr.strip()


def picture_command():
    options = "--silent --show-error --fail --max-time 30 --request POST --header 'Content-Type: image/jpeg'"
    url = f"http://127.0.0.1:{API_PORT}/internal/v1/release-notes/images"
    return "sh -c " + shlex.quote(f'IFS= read -r auth; curl {options} --config /dev/fd/3 --data-binary @- {url} 3<<EOF\n$auth\nEOF')


def picture_request(picture, token):
    return f"header = {json.dumps(f'Authorization: Bearer {token}')}\n".encode() + picture


def send_picture(config, path):
    token = CATALOG_TOKEN_FILE.read_text(encoding="utf-8").strip()
    sent = subprocess.run(ssh_argv(config, picture_command()), input=picture_request(path.read_bytes(), token), capture_output=True, timeout=60)
    if sent.returncode != 0:
        raise OSError(sent.stderr.decode(errors="replace").strip() or f"종료 코드 {sent.returncode}")
    return json.loads(sent.stdout)["id"]


def merged_pulls(base, sha, runner):
    log = runner(["git", "-C", str(ROOT), "log", "--first-parent", "--format=%s", f"{base}..{sha}"], 30)
    pulls = []
    for number in PULL_NUMBER.findall(log.out):
        seen = runner(["gh", "pr", "view", number, "--repo", REPO, "--json", "number,title,body"], 30)
        if seen.code != 0:
            raise release_notes.WriterFailed(f"PR {number}을 읽지 못했습니다")
        pulls.append(json.loads(seen.out))
    return pulls


def taken_picture(runs, scene):
    name = f"release-scene-{scene.replace(':', '-')}.jpg"
    return next((path for run in runs for path in sorted((run / "results").rglob(name))), None)


def keep_pictures(note, runs, folder):
    for item in note["items"][:PICTURED_ITEMS]:
        if not item.get("scene"):
            continue
        kept = folder / f"{item['scene'].replace(':', '-')}.jpg"
        taken = None if kept.exists() else taken_picture(runs, item["scene"])
        if taken is not None:
            shutil.copyfile(taken, kept)
        if kept.exists():
            yield item["title"], kept


def preview_page(note, pictures):
    cards = []
    for index, item in enumerate(note["items"]):
        picture = pictures.get(item["title"]) if index < PICTURED_ITEMS else None
        image = f'<img src="{html.escape(picture.name)}" alt="">' if picture else ""
        where = "차트 창" if index < PICTURED_ITEMS else "지난 업데이트에만"
        cards.append(f"<article>{image}<small>{where}</small><h2>{html.escape(item['title'])}</h2><p>{html.escape(item['body'])}</p></article>")
    style = "body{margin:32px auto;max-width:520px;background:#0d1113;color:#eee;font:15px/1.6 sans-serif}article{margin:0 0 24px;padding:12px;border-radius:20px;background:#20262b}img{width:100%;border-radius:14px}h2{margin:4px 0;font-size:18px}p{margin:0;color:#aab}small{color:#889}"
    return f'<!doctype html><html lang="ko"><meta charset="utf-8"><title>업데이트 글</title><style>{style}</style>{"".join(cards)}</html>'


def prepare_note(base, sha, runs, runner, say, write=release_notes.write, folder=None):
    home = (folder or NOTES) / f"{base[:12]}-{sha[:12]}"
    kept = home / "note.json"
    try:
        if kept.exists():
            note = json.loads(kept.read_text(encoding="utf-8"))
        else:
            note = write(merged_pulls(base, sha, runner))
            home.mkdir(parents=True, exist_ok=True)
            kept.write_text(json.dumps(note, ensure_ascii=False, indent=1), encoding="utf-8")
        pictures = dict(keep_pictures(note, runs, home))
        (home / "preview.html").write_text(preview_page(note, pictures), encoding="utf-8")
    except (release_notes.WriterFailed, OSError, ValueError) as failure:
        say(f"주의: 업데이트 글을 쓰지 못했습니다({failure}). 배포 뒤 PR 제목으로 초안만 남깁니다")
        return None
    say(f"업데이트 글 {len(note['items'])}개(고치려면 {kept}):")
    for line in release_notes.shown(note):
        say(line)
    say(f"그림 {len(pictures)}장과 함께 보기: {(home / 'preview.html').as_uri()}")
    return {**note, "items": [{**item, "picture": pictures.get(item["title"])} for item in note["items"]]}


def with_pictures(config, items, say, upload):
    for item in items:
        image = None
        if item.get("picture"):
            try:
                image = upload(config, item["picture"])
            except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as failure:
                say(f"주의: \"{item['title']}\"의 그림을 올리지 못해 글만 보냅니다({failure})")
        yield {**{name: item[name] for name in SENT_FIELDS}, "imageId": image}


def announce(config, version, base, sha, note, runner, say, send=send_note, upload=send_picture):
    action = "publish"
    if note is None:
        log = runner(["git", "-C", str(ROOT), "log", "--first-parent", "--format=%s%x1f%b%x1e", f"{base}..{sha}"], 30)
        action, note = "draft", {"big": False, "items": release_items(log.out)}
    if not note["items"]:
        say("업데이트 글: 사용자에게 보일 변경이 없어 올리지 않았습니다")
        return
    note = {**note, "items": list(with_pictures(config, note["items"], say, upload))}
    try:
        status = send(config, version, action, note)
    except OSError as error:
        status = str(error)
    desk = "운영 화면의 공지·메시지 > 업데이트"
    if status == "200":
        say(f"업데이트 글: {version} 글이 이미 있어 그대로 두었습니다({desk})")
    elif status != "201":
        say(f"주의: 업데이트 글을 보내지 못했습니다({status}). {desk}에서 {version}으로 직접 씁니다")
    elif action == "draft":
        say(f"업데이트 글 초안 {len(note['items'])}개: {desk}에서 고쳐 올립니다")
    else:
        say(f"업데이트 글 {len(note['items'])}개를 올렸습니다. {desk}에서 고치거나 거둡니다")


def step_environment(config, sha, version):
    env = {**config.env, "VALLY_APP_VERSION": version, "VALLY_DEPLOY_SHA": sha, "VALLY_DEPLOY_OPERATOR_SERVER": "off", "VALLY_DEPLOY_BUILD_DIR": config.build_cwd}
    return " ".join(f"{key}={shlex.quote(value)}" for key, value in env.items())


def remote_command(config, sha, version, argv):
    return f"cd {shlex.quote(config.cwd)} && env {step_environment(config, sha, version)} {shlex.join(argv)}"


def build_lock(config):
    return shlex.quote(f"{config.cwd}/.git/deploy-build.lock")


def remote_build_command(config, sha, version, argv):
    return f"cd {shlex.quote(config.build_cwd)} && flock {build_lock(config)} env {step_environment(config, sha, version)} {shlex.join(argv)}"


def remote_build_checkout_command(config, sha):
    build = shlex.quote(config.build_cwd)
    align = " && ".join([
        f"{{ test -e {build}/.git || git worktree add --quiet --detach {build} {sha}; }}",
        f"cd {build}",
        'test -z "$(git status --porcelain --untracked-files=no)"',
        f"git checkout --quiet --detach {sha}",
        f'test "$(git rev-parse HEAD)" = {sha}',
    ])
    return in_checkout(config, f"flock {build_lock(config)} sh -c {shlex.quote(align)}")


def ssh_argv(config, command):
    return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=4", config.host, command]


def in_checkout(config, command):
    return f"cd {shlex.quote(config.cwd)} && {command}"


def run_captured(argv, timeout):
    try:
        done = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return Ran(124, "", f"{timeout}초 안에 끝나지 않았습니다")
    return Ran(done.returncode, done.stdout, done.stderr)


def clean_e2e_runs(runs_dir):
    for path in sorted(Path(runs_dir).glob("e2e-*/manifest.json"), reverse=True):
        try:
            manifest = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        command = manifest.get("command") or []
        clean_at = [manifest.get(key) or {} for key in ("source", "source_after")]
        head = clean_at[0].get("head")
        same_clean_tree = head and all(source.get("head") == head and source.get("dirty") is False for source in clean_at)
        if same_clean_tree and command[:2] == ["web.py", "e2e"]:
            yield path, manifest, head, command[2:]


def full_e2e_pass(runs_dir, sha):
    for path, manifest, head, options in clean_e2e_runs(runs_dir):
        if head == sha and manifest.get("status") == "passed" and only_tuning_options(options):
            return path
    return None


def failed_specs(path, manifest):
    if manifest.get("status") == "passed":
        return set()
    try:
        record = json.loads((path.parent / "results/durations.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    ran_to_the_end = record.get("result") == "failed" and record.get("notRun") == 0 and record.get("globalErrors") == 0
    failed = {test["file"] for test in record.get("tests", []) if test["status"] not in ("passed", "skipped")}
    return failed if ran_to_the_end and failed else None


def changed_e2e_files(repo, base, sha):
    ran = run_captured(["git", "-C", str(repo), "diff", "--name-status", "--no-renames", "-z", base, sha], 60)
    if ran.code != 0:
        return None
    entries = ran.out.split("\0")[:-1]
    changes = list(zip(entries[::2], entries[1::2]))
    only_tests_kept = all(path.startswith(E2E_FOLDER) and status in ("A", "M") for status, path in changes)
    return [path for _, path in changes] if changes and only_tests_kept else None


def specs_using(tree, changed):
    specs = e2e_select.available_specs(tree)
    importers = e2e_select.direct_import_importers(tree, specs)
    config_files = e2e_select.direct_import_importers(tree, ["playwright.config.ts"])
    chosen = set()
    for path in changed:
        spec = path.removeprefix("web/")
        users = importers.get(path, set()) | ({spec} & set(specs))
        if path in config_files or not users:
            return None
        chosen |= users
    return chosen


def specs_using_at(repo, sha, changed):
    with tempfile.TemporaryDirectory() as folder:
        archive = Path(folder) / "web.tar"
        ran = run_captured(["git", "-C", str(repo), "archive", "--output", str(archive), sha, "web"], 120)
        if ran.code != 0:
            return None
        tree = Path(folder) / "tree"
        with tarfile.open(archive) as packed:
            packed.extractall(tree, filter="data")
        return specs_using(tree, changed)


def spec_reruns(runs_dir, sha, repo):
    reruns = []
    for path, manifest, head, options in clean_e2e_runs(runs_dir):
        if head == sha or manifest.get("status") not in ("passed", "failed") or not only_tuning_options(options):
            continue
        failed = failed_specs(path, manifest)
        changed = changed_e2e_files(repo, head, sha) if failed is not None else None
        using = specs_using_at(repo, sha, changed) if changed else None
        if using is not None:
            reruns.append(SpecRerun(base=head, run=path.parent.name, specs=tuple(sorted(using | failed))))
    return sorted(reruns, key=lambda rerun: len(rerun.specs))


def spec_run_pass(runs_dir, sha, specs):
    for path, manifest, head, options in clean_e2e_runs(runs_dir):
        given = {option for option in options if SPEC_ARGUMENT.match(option)}
        rest = [option for option in options if option not in given]
        if head == sha and manifest.get("status") == "passed" and set(specs) <= given and only_worker_options(rest):
            return path
    return None


def only_worker_options(options):
    return only_tuning_options(options) and all(not option.startswith("-") or option.startswith(VALUE_OPTIONS) for option in options)


def confirm_e2e(runs_dir, sha, repo, say):
    full = full_e2e_pass(runs_dir, sha)
    if full is not None:
        say(f"확인: 전체 e2e 통과 ({full.parent.name})")
        return [full.parent]
    reruns = spec_reruns(runs_dir, sha, repo)
    for rerun in reruns:
        passed = spec_run_pass(runs_dir, sha, rerun.specs)
        if passed is not None:
            say(f"확인: {rerun.base[:9]}의 전체 e2e({rerun.run}) 뒤로 시험 코드만 바뀌었고, 다시 볼 spec {len(rerun.specs)}개가 통과했습니다 ({passed.parent.name})")
            return [passed.parent, runs_dir / rerun.run]
    if reruns:
        rerun = reruns[0]
        raise DeployStopped(f"{rerun.base[:9]}의 전체 e2e({rerun.run}) 뒤로 시험 코드만 바뀌어 전체를 다시 돌리지 않아도 됩니다. 깨끗한 checkout을 {sha[:9]}에 두고 실패했거나 바뀐 spec만 돌리세요: python3 scripts/web.py e2e {' '.join(rerun.specs)}")
    raise DeployStopped(f"{sha[:9]}에서 통과한 전체 e2e 기록이 없습니다. 깨끗한 checkout을 {sha[:9]}에 두고 python3 scripts/web.py e2e를 돌리세요(--quick·--changed·spec 지정 실행은 세지 않습니다)")


def only_tuning_options(options):
    pending_value = False
    for option in options:
        if pending_value:
            pending_value = False
            continue
        if not option.startswith("-") or option.startswith(SUBSET_FLAGS):
            return False
        pending_value = option in VALUE_OPTIONS
    return not pending_value


def ci_ok_passed(check_runs):
    return any(run.get("name") == "ci-ok" and run.get("conclusion") == "success" for run in check_runs)


def ci_check_runs(sha):
    ran = run_captured(["gh", "api", f"repos/{REPO}/commits/{sha}/check-runs", "--paginate", "--jq", ".check_runs[] | {name, conclusion}"], 60)
    if ran.code != 0:
        raise DeployStopped(f"CI 결과를 읽지 못했습니다: {ran.err.strip()}")
    return [json.loads(line) for line in ran.out.splitlines() if line.strip()]


def confirmed(given, sha):
    return bool(given) and len(given) >= 7 and sha.startswith(given)


def target_sha():
    fetched = run_captured(["git", "-C", str(ROOT), "fetch", "--quiet", "origin", "main"], 120)
    if fetched.code != 0:
        raise DeployStopped(f"origin/main을 받지 못했습니다: {fetched.err.strip()}")
    resolved = run_captured(["git", "-C", str(ROOT), "rev-parse", "origin/main"], 30)
    sha = resolved.out.strip()
    if resolved.code != 0 or not FULL_SHA.match(sha):
        raise DeployStopped(f"origin/main 커밋을 읽지 못했습니다: {resolved.err.strip() or sha}")
    return sha


def check_server(config, sha, runner, say):
    reach = runner(ssh_argv(config, "true"), 30)
    if reach.code != 0:
        raise DeployStopped(f"서버 {config.host}에 ssh로 닿지 못했습니다: {reach.err.strip()}. Tailscale SSH 재인증이 필요한지 확인하세요")
    dirty = runner(ssh_argv(config, in_checkout(config, "git status --porcelain --untracked-files=no")), 30)
    if dirty.code != 0 or dirty.out.strip():
        raise DeployStopped(f"서버 checkout {config.cwd}에 커밋하지 않은 변경이 있습니다. 서버에서 확인한 뒤 정리하세요:\n{dirty.out.strip() or dirty.err.strip()}")
    head = runner(ssh_argv(config, in_checkout(config, "git rev-parse HEAD")), 30)
    if head.code != 0:
        raise DeployStopped(f"서버 checkout의 HEAD를 읽지 못했습니다: {head.err.strip()}")
    current = head.out.strip()
    forward = runner(ssh_argv(config, in_checkout(config, f"git fetch --quiet origin main && git merge-base --is-ancestor HEAD {sha}")), 120)
    if forward.code != 0:
        raise DeployStopped(f"서버 checkout {current[:9]}에서 대상 {sha[:9]}로 앞으로만 갈 수 없습니다(되돌리기는 revert PR을 머지해 배포합니다)")
    say(f"서버 지금: {current[:9]} → 대상: {sha[:9]}")
    return current


def align_server(config, sha, runner):
    command = in_checkout(config, f"git checkout --quiet main && git merge --quiet --ff-only {sha} && test \"$(git rev-parse HEAD)\" = {sha}")
    ran = runner(ssh_argv(config, command), 300)
    if ran.code != 0:
        raise DeployStopped(f"서버 checkout을 {sha[:9]}로 맞추지 못했습니다: {ran.err.strip()}")


def run_step(step, command, config, sha, stream, say):
    say(f"▶ {step.name}")
    code = stream(ssh_argv(config, command), step.timeout, say)
    if code != 0:
        raise DeployStopped(failure_guidance(step, code, sha))
    say(f"✔ {step.name}")


def build_release(config, sha, version, runner, stream, say):
    ran = runner(ssh_argv(config, remote_build_checkout_command(config, sha)), 1800)
    if ran.code != 0:
        raise DeployStopped(f"서버 빌드 폴더 {config.build_cwd}를 {sha[:9]}로 맞추지 못했습니다. 커밋하지 않은 변경이 있는지 확인하세요: {ran.err.strip()}")
    say(f"서버 빌드 폴더: {sha[:9]}")
    for step in build_steps():
        run_step(step, remote_build_command(config, sha, version, step.argv), config, sha, stream, say)


def stream_step(argv, timeout, say):
    process = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def relay():
        for line in process.stdout:
            say("  │ " + line.rstrip("\n"))

    reader = threading.Thread(target=relay, daemon=True)
    reader.start()
    try:
        code = process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
        code = 124
    reader.join(timeout=5)
    return code


def wait_for_url(url, wait):
    deadline = time.monotonic() + wait
    last = "응답 없음"
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=5) as response:
                if response.status == 200:
                    return True, "200"
                last = str(response.status)
        except urllib.error.HTTPError as error:
            last = str(error.code)
        except (urllib.error.URLError, OSError) as error:
            last = str(error)
        time.sleep(2)
    return False, last


def changed_commits(current, sha):
    ran = run_captured(["git", "-C", str(ROOT), "log", "--oneline", "--first-parent", f"{current}..{sha}"], 30)
    return [line for line in ran.out.splitlines() if line.strip()]


def deploy(arguments, say, runner=run_captured, stream=stream_step, resolve=target_sha, check_runs=ci_check_runs, repo=ROOT, send=send_note, prepare=prepare_note):
    config = load_config(arguments.config)
    sha = resolve()
    tags = version_tags(runner)
    version = release_version(datetime.datetime.now(KST).date(), tags, sha)
    say(f"배포 대상: origin/main {sha[:9]}, 버전 {version}")
    if arguments.prebuild:
        check_server(config, sha, runner, say)
        build_release(config, sha, version, runner, stream, say)
        say(f"미리 빌드 끝: {sha[:9]}. 실서버는 바꾸지 않았습니다. 전체 e2e가 통과하면: python3 scripts/deploy.py --confirm {sha[:9]}")
        return 0
    if not ci_ok_passed(check_runs(sha)):
        raise DeployStopped(f"{sha[:9]}의 CI(ci-ok)가 초록이 아닙니다. CI가 통과한 커밋만 배포합니다")
    say("확인: CI(ci-ok) 초록")
    runs = confirm_e2e(arguments.e2e_runs, sha, repo, say)
    current = check_server(config, sha, runner, say)
    commits = changed_commits(current, sha)
    say(f"바뀌는 커밋(main 기준 {len(commits)}건):")
    for line in commits[:30]:
        say(f"  {line}")
    if len(commits) > 30:
        say(f"  … {len(commits) - 30}건 더")
    say("할 일:")
    describe = lambda step: f"{step.name}  ({' '.join(step.argv)}, 제한 {step.timeout}초)"
    todo = [
        f"서버 빌드 폴더 {config.build_cwd}를 {sha[:9]}로 맞춤",
        *map(describe, build_steps()),
        f"서버 checkout을 {sha[:9]}로 맞춤 (main 앞으로만)",
        *map(describe, release_steps()),
        f"상태 확인: {config.check_url} 가 200",
        f"태그 v{version}을 올리고 업데이트 글을 공개함",
    ]
    for number, line in enumerate(todo, start=1):
        say(f"  {number}. {line}")
    say("건너뜀: vally-server(퇴역, VALLY_DEPLOY_OPERATOR_SERVER=off)")
    if not arguments.dry_run and not confirmed(arguments.confirm, sha):
        raise DeployStopped(f"실제 배포는 --confirm에 대상 커밋 앞 7자 이상({sha[:9]})을 줘야 합니다. 먼저 --dry-run으로 확인하세요")
    base = last_released(tags, sha, current)
    note = prepare(base, sha, runs, runner, say)
    if arguments.dry_run:
        say("미리보기라 아무것도 바꾸지 않았습니다. 실제 배포: python3 scripts/deploy.py --confirm " + sha[:9])
        return 0
    build_release(config, sha, version, runner, stream, say)
    align_server(config, sha, runner)
    say(f"서버 checkout: {sha[:9]}")
    for step in release_steps():
        run_step(step, remote_command(config, sha, version, step.argv), config, sha, stream, say)
    reachable, status = wait_for_url(config.check_url, CHECK_WAIT_SECONDS)
    if not reachable:
        raise DeployStopped(f"{config.check_url}이 {CHECK_WAIT_SECONDS}초 안에 200을 내지 않았습니다(마지막: {status})")
    say(f"상태 확인: {config.check_url} 200")
    tag_release(version, sha, runner, say)
    announce(config, version, base, sha, note, runner, say, send)
    say(f"배포 끝: {sha[:9]}, 버전 {version}")
    return 0


def failure_guidance(step, code, sha):
    names = [item.name for item in plan_steps()]
    later = names[names.index(step.name) + 1:]
    building = step.name in [item.name for item in build_steps()]
    place = "빌드 폴더에서 멈췄고 실서버는 바꾸지 않았습니다." if building else f"서버 checkout은 {sha[:9]}에 있습니다."
    lines = [f"{step.name}이 실패했습니다(종료 {code}{', 제한 시간 넘음. 서버에서 그 단계가 아직 돌 수 있다' if code == 124 else ''}). {place}"]
    if later:
        lines.append(f"돌지 않은 단계: {', '.join(later)}.")
    if "collector-install" in names[: names.index(step.name)] and "collector-restart" in later:
        lines.append("시세 수신 프로그램 실행 파일은 이미 바뀌었을 수 있습니다. 고친 뒤 다시 배포하거나 서버에서 deploy/collector-restart를 돌리세요.")
    lines.append("원인을 고친 뒤 같은 커밋으로 다시 배포하면 됩니다(빌드는 이어서 재사용됩니다).")
    return " ".join(lines)


def parser():
    top = argparse.ArgumentParser(prog="deploy.py", description="origin/main을 서버 PC에 배포한다. CI 초록과 같은 커밋의 전체 e2e 통과가 조건이다. 전체 실행 뒤 시험 코드만 바뀌었으면 실패했거나 바뀐 spec만 통과하면 된다")
    mode = top.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="확인과 계획만 보이고 아무것도 바꾸지 않는다")
    mode.add_argument("--prebuild", action="store_true", help="서버 빌드 폴더에서 빌드만 한다. 전체 e2e와 동시에 돌리며 실서버는 바꾸지 않는다")
    mode.add_argument("--confirm", help="실제 배포할 대상 커밋 앞 7자 이상")
    top.add_argument("--config", default=str(CONFIG_PATH))
    top.add_argument("--e2e-runs", type=Path, default=E2E_RUNS)
    return top


def main(argv=None):
    arguments = parser().parse_args(argv)
    LOGS.mkdir(parents=True, exist_ok=True)
    mode = "dry-run" if arguments.dry_run else "prebuild" if arguments.prebuild else "deploy"
    log_path = LOGS / f"{datetime.datetime.now().strftime('%Y%m%d-%H%M%S')}-{mode}.log"
    with log_path.open("w", encoding="utf-8") as log:
        def say(line):
            print(line, flush=True)
            log.write(line + "\n")
            log.flush()

        try:
            code = deploy(arguments, say)
        except DeployStopped as stopped:
            say(f"멈춤: {stopped}")
            code = EXIT_STOPPED
        say(f"기록: {log_path.relative_to(ROOT)}")
    return code


if __name__ == "__main__":
    sys.exit(main())
