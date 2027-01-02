import json
import os
import subprocess
import sys
from dataclasses import asdict, dataclass

LABEL = "queue"
SLOT_OUTPUTS = ("first", "second", "third")
DEPTH = len(SLOT_OUTPUTS)
CHECK = "ci-ok"
TREE_ARTIFACT = "tested-tree-"
CI_DEFINITION = ".github"
BOT_NAME = "github-actions[bot]"
BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com"
QUERY = """
query($owner: String!, $name: String!, $label: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, baseRefName: "main", labels: [$label], first: 50) {
      nodes {
        number
        isDraft
        isCrossRepository
        headRefOid
        mergeable
        timelineItems(itemTypes: [LABELED_EVENT], last: 20) {
          nodes { ... on LabeledEvent { createdAt label { name } } }
        }
        commits(last: 1) {
          nodes { commit { statusCheckRollup { contexts(first: 100) {
            nodes { ... on CheckRun { name status conclusion } }
          } } } }
        }
      }
    }
  }
}
"""


@dataclass(frozen=True)
class Entry:
    number: int
    head_sha: str
    queued_at: str
    ci: str
    mergeable: str
    cross_repo: bool
    draft: bool


@dataclass(frozen=True)
class Candidate:
    number: int
    head_sha: str
    tested_sha: str
    already_tested: bool = False


def ci_state(contexts):
    runs = [context for context in contexts if context.get("name") == CHECK]
    if any(run.get("conclusion") == "SUCCESS" for run in runs):
        return "success"
    if not runs or any(run.get("status") != "COMPLETED" for run in runs):
        return "pending"
    return "failure"


def queued_at(timeline):
    return max((event["createdAt"] for event in timeline if (event.get("label") or {}).get("name") == LABEL), default="")


def entry_from(node):
    commits = node["commits"]["nodes"]
    rollup = commits[0]["commit"]["statusCheckRollup"] if commits else None
    contexts = rollup["contexts"]["nodes"] if rollup else []
    return Entry(
        number=node["number"],
        head_sha=node["headRefOid"],
        queued_at=queued_at(node["timelineItems"]["nodes"]),
        ci=ci_state(contexts),
        mergeable=node["mergeable"],
        cross_repo=node["isCrossRepository"],
        draft=node["isDraft"],
    )


def rejection(entry):
    if entry.cross_repo:
        return "포크에서 온 PR은 머지 큐에 넣을 수 없습니다."
    if entry.draft:
        return "초안 PR은 머지 큐에 넣을 수 없습니다."
    if entry.ci == "failure":
        return f"PR CI(`{CHECK}`)가 실패했습니다."
    if entry.mergeable == "CONFLICTING":
        return "main과 충돌합니다."
    return None


def triage(entries):
    ordered = sorted(entries, key=lambda entry: (entry.queued_at, entry.number))
    rejected = [(entry, reason) for entry in ordered if (reason := rejection(entry))]
    ready = [entry for entry in ordered if rejection(entry) is None and entry.ci == "success" and entry.mergeable == "MERGEABLE"]
    return ready, rejected


def slot_outputs(candidates):
    tested = ["" if candidate.already_tested else candidate.tested_sha for candidate in candidates] + [""] * DEPTH
    return dict(zip(SLOT_OUTPUTS, tested))


def land_actions(candidates, results):
    actions = []
    for candidate, result in zip(candidates, results):
        if candidate.already_tested or result == "success":
            actions.append(("merge", candidate))
            continue
        if result == "failure":
            actions.append(("eject", candidate))
        break
    return actions


def run(*argv, check=True):
    return subprocess.run(argv, check=check, capture_output=True, text=True)


def repo():
    return os.environ["GITHUB_REPOSITORY"]


def gh(*args, check=True):
    return run("gh", *args, check=check)


def fetch_entries():
    owner, name = repo().split("/")
    answer = gh("api", "graphql", "-f", f"query={QUERY}", "-F", f"owner={owner}", "-F", f"name={name}", "-F", f"label={LABEL}")
    nodes = json.loads(answer.stdout)["data"]["repository"]["pullRequests"]["nodes"]
    return [entry_from(node) for node in nodes]


def eject(number, reason):
    gh("pr", "edit", str(number), "--repo", repo(), "--remove-label", LABEL)
    gh("pr", "comment", str(number), "--repo", repo(), "--body", f"머지 큐에서 뺐습니다: {reason}")
    print(f"#{number} 뺌: {reason}")


def proves_tested(artifacts, head_sha):
    return any(
        not artifact["expired"]
        and artifact["workflow_run"]["head_sha"] == head_sha
        and artifact["workflow_run"]["head_repository_id"] == artifact["workflow_run"]["repository_id"]
        for artifact in artifacts
    )


def passed_in_pr(entry, base):
    if run("git", "diff", "--name-only", base, "HEAD", "--", CI_DEFINITION).stdout.strip():
        return False
    tree = run("git", "rev-parse", "HEAD^{tree}").stdout.strip()
    answer = gh("api", f"repos/{repo()}/actions/artifacts?name={TREE_ARTIFACT}{tree}&per_page=100", check=False)
    return answer.returncode == 0 and proves_tested(json.loads(answer.stdout)["artifacts"], entry.head_sha)


def build(ready):
    run("git", "config", "user.name", BOT_NAME)
    run("git", "config", "user.email", BOT_EMAIL)
    run("git", "fetch", "--quiet", "origin", "main")
    base = run("git", "rev-parse", "origin/main").stdout.strip()
    run("git", "checkout", "--quiet", "--detach", base)
    candidates = []
    for entry in ready:
        if len(candidates) == DEPTH:
            break
        run("git", "fetch", "--quiet", "origin", entry.head_sha)
        merged = run("git", "merge", "--no-ff", "--no-edit", "-m", f"merge queue: #{entry.number}", entry.head_sha, check=False)
        if merged.returncode != 0:
            run("git", "merge", "--abort", check=False)
            if candidates:
                break
            eject(entry.number, "main과 합칠 때 충돌합니다.")
            continue
        tested = run("git", "rev-parse", "HEAD").stdout.strip()
        if not candidates and passed_in_pr(entry, base):
            print(f"#{entry.number} PR CI가 같은 파일로 통과해 다시 돌리지 않습니다")
            return base, [Candidate(number=entry.number, head_sha=entry.head_sha, tested_sha=tested, already_tested=True)]
        run("git", "push", "--quiet", "--force", "origin", f"HEAD:refs/heads/mq/{len(candidates) + 1}")
        candidates.append(Candidate(number=entry.number, head_sha=entry.head_sha, tested_sha=tested))
        print(f"#{entry.number} 검증 사본 mq/{len(candidates)} = {tested}")
    return base, candidates


def write_outputs(values):
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        for key, value in values.items():
            output.write(f"{key}={value}\n")


def plan():
    ready, rejected = triage(fetch_entries())
    for entry, reason in rejected:
        eject(entry.number, reason)
    base, candidates = build(ready) if ready else ("", [])
    write_outputs({
        "base": base,
        "candidates": json.dumps([asdict(candidate) for candidate in candidates]),
        **slot_outputs(candidates),
    })
    return 0


def land():
    base = os.environ["BASE"]
    candidates = [Candidate(**item) for item in json.loads(os.environ["CANDIDATES"])]
    results = os.environ["RESULTS"].split()
    main_now = gh("api", f"repos/{repo()}/git/ref/heads/main", "--jq", ".object.sha").stdout.strip()
    merged_any = False
    if main_now != base:
        print(f"main이 {base[:9]}에서 {main_now[:9]}로 바뀌어 이번 결과로 머지하지 않습니다")
    else:
        for action, candidate in land_actions(candidates, results):
            if action == "eject":
                eject(candidate.number, f"최신 main과 합쳐 돌린 CI가 실패했습니다. {os.environ['RUN_URL']}")
                continue
            done = gh("api", "-X", "PUT", f"repos/{repo()}/pulls/{candidate.number}/merge", "-f", "merge_method=merge", "-f", f"sha={candidate.head_sha}", check=False)
            if done.returncode != 0:
                print(f"#{candidate.number} 머지 실패: {done.stdout.strip()} {done.stderr.strip()}")
                break
            merged_any = True
            print(f"#{candidate.number} 머지")
    for slot in range(1, DEPTH + 1):
        gh("api", "-X", "DELETE", f"repos/{repo()}/git/refs/heads/mq/{slot}", check=False)
    if merged_any:
        gh("workflow", "run", "ci.yml", "--repo", repo(), "--ref", "main")
    if fetch_entries():
        gh("workflow", "run", "merge-queue.yml", "--repo", repo(), "--ref", "main")
    return 0


def main(argv):
    commands = {"plan": plan, "land": land}
    if len(argv) != 2 or argv[1] not in commands:
        print("사용법: merge-queue.py plan|land", file=sys.stderr)
        return 2
    return commands[argv[1]]()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
