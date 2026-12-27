import contextlib
import importlib.util
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
SPEC = importlib.util.spec_from_file_location("e2e_nightly", ROOT / "scripts/e2e_nightly.py")
e2e_nightly = importlib.util.module_from_spec(SPEC)
sys.modules["e2e_nightly"] = e2e_nightly
SPEC.loader.exec_module(e2e_nightly)

COMMIT = "a" * 40
LEGEND = "[chromium] › e2e/legend.spec.ts:66:1 › 범례를 고치지 않는다"
SOURCE = "[chromium] › e2e/source.spec.ts:169:37 › 묶음 › source 4 uses 5 failed nodes"


def output(*tests, passed=84):
    lines = ["Running 90 tests using 12 workers", *(f"  ✘  {number} {test} (1.1s)" for number, test in enumerate(tests, 1)), ""]
    for number, test in enumerate(tests, 1):
        lines += [f"  {number}) {test} ─────", "", f"    Error: {number}번 오류", "", "       at probe.ts:88", ""]
    if tests:
        lines += [f"  {len(tests)} failed", *(f"    {test} ─────" for test in tests)]
    return "\n".join([*lines, f"  {passed} passed (41.0s)", '{"status": "x"}']) + "\n"


class NightlyTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for patcher in (patch.dict(os.environ, {"VALLY_E2E_NIGHTLY_STATE_DIR": folder.name}), patch.object(e2e_nightly.dev, "output", return_value=COMMIT)):
            patcher.start()
            self.addCleanup(patcher.stop)

    def nightly(self, *runs):
        out = io.StringIO()
        with patch.object(e2e_nightly, "run_e2e", side_effect=runs) as run, contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()) as err:
            code = e2e_nightly.main()
        return code, out.getvalue(), err.getvalue(), [call.args[0] for call in run.call_args_list]

    def test_a_passed_commit_is_quiet_and_not_run_again(self):
        self.assertEqual(self.nightly((0, output())), (0, "", "", [("--workers=12",)]))
        self.assertEqual(self.nightly(), (0, "", "", []))

    def test_failures_are_rerun_and_split(self):
        code, out, _, runs = self.nightly((1, output(LEGEND, SOURCE)), (1, output(SOURCE)))
        self.assertEqual((code, runs[1]), (0, ["e2e/legend.spec.ts:66", "e2e/source.spec.ts:169", "--workers=4"]))
        lasting, passing = out.split("## 다시 돌리면 통과")
        self.assertIn("## 다시 돌려도 실패 (1개)\n- `e2e/source.spec.ts:169` 묶음 › source 4 uses 5 failed nodes\n", lasting)
        self.assertIn("Error: 2번 오류", lasting)
        self.assertNotIn("legend", lasting)
        self.assertIn("- `e2e/legend.spec.ts:66` 범례를 고치지 않는다\n", passing)
        self.assertNotIn("84 passed", out)

    def test_a_failed_commit_is_run_again_the_next_night(self):
        self.nightly((1, output(LEGEND)), (0, output()))
        self.assertEqual(len(self.nightly((0, output()))[3]), 1)

    def test_too_many_failures_are_not_rerun(self):
        many = [f"[chromium] › e2e/a.spec.ts:{line}:1 › 시험 {line}" for line in range(1, 42)]
        code, out, _, runs = self.nightly((1, output(*many)))
        self.assertEqual((code, len(runs)), (0, 1))
        self.assertIn("## 실패 (41개)", out)
        self.assertEqual(out.count("###"), e2e_nightly.MAX_DETAILS)

    def test_a_run_without_results_fails(self):
        for runs in ([(1, "vite build 실패\n")], [(1, output(LEGEND)), (1, "빌드 실패\n")]):
            with self.subTest(len(runs)):
                code, out, err, _ = self.nightly(*runs)
                self.assertEqual((code, out), (1, ""))
                self.assertIn("실패\n", err)


if __name__ == "__main__":
    unittest.main()
