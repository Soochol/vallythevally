import contextlib
import dataclasses
import importlib.util
import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("merge_queue", Path(__file__).with_name("merge-queue.py"))
queue = importlib.util.module_from_spec(spec)
spec.loader.exec_module(queue)


def entry(number, queued_at="2026-12-13T10:00:00Z", ci="success", mergeable="MERGEABLE", cross_repo=False, draft=False):
    return queue.Entry(number=number, head_sha=f"{number:040d}", queued_at=queued_at, ci=ci, mergeable=mergeable, cross_repo=cross_repo, draft=draft)


def candidate(number):
    return queue.Candidate(number=number, head_sha=f"{number:040d}", tested_sha=f"{number + 100:040d}")


class CiState(unittest.TestCase):
    def test_a_successful_ci_ok_run_wins_over_older_failures(self):
        contexts = [{"name": "ci-ok", "status": "COMPLETED", "conclusion": "FAILURE"}, {"name": "ci-ok", "status": "COMPLETED", "conclusion": "SUCCESS"}]
        self.assertEqual(queue.ci_state(contexts), "success")

    def test_missing_or_running_ci_ok_is_pending(self):
        self.assertEqual(queue.ci_state([{"name": "web", "status": "COMPLETED", "conclusion": "SUCCESS"}]), "pending")
        self.assertEqual(queue.ci_state([{"name": "ci-ok", "status": "IN_PROGRESS", "conclusion": None}]), "pending")

    def test_a_finished_ci_ok_that_did_not_pass_is_failure(self):
        self.assertEqual(queue.ci_state([{"name": "ci-ok", "status": "COMPLETED", "conclusion": "FAILURE"}]), "failure")


class EntryFrom(unittest.TestCase):
    def test_reads_the_latest_queue_label_time_and_the_head_ci(self):
        node = {
            "number": 7,
            "isDraft": False,
            "isCrossRepository": False,
            "headRefOid": "f" * 40,
            "mergeable": "MERGEABLE",
            "timelineItems": {"nodes": [
                {"createdAt": "2026-12-13T09:00:00Z", "label": {"name": "queue"}},
                {"createdAt": "2026-12-13T09:30:00Z", "label": {"name": "bug"}},
                {"createdAt": "2026-12-13T10:00:00Z", "label": {"name": "queue"}},
            ]},
            "commits": {"nodes": [{"commit": {"statusCheckRollup": {"contexts": {"nodes": [{"name": "ci-ok", "status": "COMPLETED", "conclusion": "SUCCESS"}]}}}}]},
        }
        self.assertEqual(queue.entry_from(node), queue.Entry(number=7, head_sha="f" * 40, queued_at="2026-12-13T10:00:00Z", ci="success", mergeable="MERGEABLE", cross_repo=False, draft=False))

    def test_a_head_without_checks_is_pending(self):
        node = {"number": 8, "isDraft": False, "isCrossRepository": False, "headRefOid": "e" * 40, "mergeable": "UNKNOWN", "timelineItems": {"nodes": []}, "commits": {"nodes": [{"commit": {"statusCheckRollup": None}}]}}
        self.assertEqual(queue.entry_from(node).ci, "pending")


class Triage(unittest.TestCase):
    def test_ready_entries_follow_the_time_the_label_was_added(self):
        ready, rejected = queue.triage([entry(3, "2026-12-13T10:02:00Z"), entry(1, "2026-12-13T10:01:00Z"), entry(2, "2026-12-13T10:03:00Z")])
        self.assertEqual([item.number for item in ready], [1, 3, 2])
        self.assertEqual(rejected, [])

    def test_pending_ci_and_unknown_mergeability_wait_without_rejection(self):
        ready, rejected = queue.triage([entry(1, ci="pending"), entry(2, mergeable="UNKNOWN"), entry(3)])
        self.assertEqual([item.number for item in ready], [3])
        self.assertEqual(rejected, [])

    def test_failed_ci_conflicts_forks_and_drafts_are_rejected(self):
        ready, rejected = queue.triage([entry(1, ci="failure"), entry(2, mergeable="CONFLICTING"), entry(3, cross_repo=True), entry(4, draft=True)])
        self.assertEqual(ready, [])
        self.assertEqual([item.number for item, _ in rejected], [1, 2, 3, 4])


class LandActions(unittest.TestCase):
    def test_every_passing_candidate_is_merged_in_order(self):
        self.assertEqual(queue.land_actions([candidate(1), candidate(2)], ["success", "success"]), [("merge", candidate(1)), ("merge", candidate(2))])

    def test_a_failing_first_candidate_is_ejected_and_the_second_waits(self):
        self.assertEqual(queue.land_actions([candidate(1), candidate(2)], ["failure", "success"]), [("eject", candidate(1))])

    def test_when_only_the_second_fails_the_first_merges_and_the_second_is_ejected(self):
        self.assertEqual(queue.land_actions([candidate(1), candidate(2)], ["success", "failure"]), [("merge", candidate(1)), ("eject", candidate(2))])

    def test_a_cancelled_candidate_stops_the_round_without_ejecting(self):
        self.assertEqual(queue.land_actions([candidate(1), candidate(2)], ["cancelled", "success"]), [])

    def test_a_single_candidate_ignores_the_skipped_later_slots(self):
        self.assertEqual(queue.land_actions([candidate(1)], ["success", "skipped", "skipped"]), [("merge", candidate(1))])

    def test_when_the_third_fails_the_first_two_merge_and_the_third_is_ejected(self):
        self.assertEqual(
            queue.land_actions([candidate(1), candidate(2), candidate(3)], ["success", "success", "failure"]),
            [("merge", candidate(1)), ("merge", candidate(2)), ("eject", candidate(3))],
        )

    def test_a_failing_second_candidate_leaves_the_third_for_the_next_round(self):
        self.assertEqual(
            queue.land_actions([candidate(1), candidate(2), candidate(3)], ["success", "failure", "success"]),
            [("merge", candidate(1)), ("eject", candidate(2))],
        )


    def test_a_candidate_already_tested_in_its_pr_merges_without_a_ci_result(self):
        tested = dataclasses.replace(candidate(1), already_tested=True)
        self.assertEqual(queue.land_actions([tested], ["skipped", "skipped", "skipped"]), [("merge", tested)])

    def test_a_skipped_candidate_that_was_not_tested_is_not_merged(self):
        self.assertEqual(queue.land_actions([candidate(1)], ["skipped"]), [])


def artifact(head_sha="a" * 40, expired=False, head_repository_id=1):
    return {"expired": expired, "workflow_run": {"head_sha": head_sha, "head_repository_id": head_repository_id, "repository_id": 1}}


class ProvesTested(unittest.TestCase):
    def test_an_artifact_of_the_same_head_proves_it(self):
        self.assertTrue(queue.proves_tested([artifact("b" * 40), artifact()], "a" * 40))

    def test_other_heads_expired_artifacts_and_forks_do_not(self):
        self.assertFalse(queue.proves_tested([artifact("b" * 40), artifact(expired=True), artifact(head_repository_id=2)], "a" * 40))


class BuildRound(unittest.TestCase):
    def setUp(self):
        scratch = Path(__file__).resolve().parent.parent / "target/merge-queue-tests"
        scratch.mkdir(parents=True, exist_ok=True)
        tempdir = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(tempdir.cleanup)
        self.origin = Path(tempdir.name) / "origin"
        self.clone = Path(tempdir.name) / "clone"
        self.origin.mkdir()
        self.git(self.origin, "init", "-q", "-b", "main")
        self.git(self.origin, "config", "uploadpack.allowAnySHA1InWant", "true")
        self.commit("base.txt")
        self.git(self.origin, "clone", "-q", str(self.origin), str(self.clone))
        previous = os.getcwd()
        self.addCleanup(os.chdir, previous)
        os.chdir(self.clone)

    def git(self, root, *arguments):
        identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"]
        return subprocess.run(["git", *identity, *arguments], cwd=root, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, path):
        target = self.origin / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(path, encoding="utf-8")
        self.git(self.origin, "add", "-A")
        self.git(self.origin, "commit", "-q", "-m", path)
        return self.git(self.origin, "rev-parse", "HEAD")

    def pull_request(self, number, path):
        self.git(self.origin, "checkout", "-q", "-b", f"pr-{number}", "main")
        head = self.commit(path)
        self.git(self.origin, "checkout", "-q", "main")
        return dataclasses.replace(entry(number), head_sha=head)

    def build(self, ready, tested_heads=()):
        def answer(*arguments, check=True):
            artifacts = [artifact(head) for head in tested_heads]
            return subprocess.CompletedProcess(arguments, 0, json.dumps({"artifacts": artifacts}), "")

        with patch.dict(os.environ, {"GITHUB_REPOSITORY": "owner/name"}), patch.object(queue, "gh", answer), contextlib.redirect_stdout(io.StringIO()):
            return queue.build(ready)[1]

    def test_a_tested_first_entry_lands_alone_without_ci(self):
        first, second = self.pull_request(1, "one.txt"), self.pull_request(2, "two.txt")
        candidates = self.build([first, second], [first.head_sha])
        self.assertEqual([(item.number, item.already_tested) for item in candidates], [(1, True)])
        self.assertEqual(queue.slot_outputs(candidates), {"first": "", "second": "", "third": ""})

    def test_untested_entries_run_ci_together(self):
        first, second = self.pull_request(1, "one.txt"), self.pull_request(2, "two.txt")
        candidates = self.build([first, second])
        self.assertEqual([(item.number, item.already_tested) for item in candidates], [(1, False), (2, False)])

    def test_a_tested_entry_that_changes_the_workflows_runs_ci_again(self):
        changed = self.pull_request(1, ".github/workflows/ci.yml")
        self.assertEqual([item.already_tested for item in self.build([changed], [changed.head_sha])], [False])


class SlotOutputs(unittest.TestCase):
    def test_each_slot_gets_its_candidate_and_empty_slots_stay_blank(self):
        self.assertEqual(queue.slot_outputs([candidate(1), candidate(2)]), {"first": f"{101:040d}", "second": f"{102:040d}", "third": ""})

    def test_every_slot_output_has_a_ci_job_and_a_result_in_the_workflow(self):
        workflow = Path(__file__).resolve().parent.parent.joinpath(".github/workflows/merge-queue.yml").read_text(encoding="utf-8")
        for slot, key in enumerate(queue.SLOT_OUTPUTS, start=1):
            self.assertIn(f"{key}: ${{{{ steps.plan.outputs.{key} }}}}", workflow)
            self.assertIn(f"  ci-{slot}:\n", workflow)
            self.assertIn(f"ref: ${{{{ needs.plan.outputs.{key} }}}}", workflow)
            self.assertIn(f"${{{{ needs.ci-{slot}.result }}}}", workflow)
        self.assertNotIn(f"  ci-{queue.DEPTH + 1}:\n", workflow)


if __name__ == "__main__":
    unittest.main()
