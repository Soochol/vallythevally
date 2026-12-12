import importlib.util
from pathlib import Path
import tempfile
import unittest


spec = importlib.util.spec_from_file_location("check_crate_layers", Path(__file__).with_name("check-crate-layers.py"))
layers = importlib.util.module_from_spec(spec)
spec.loader.exec_module(layers)


def package(name, kinds=("lib",), dependencies=()):
    return {
        "id": f"path+file:///w/{name}#{name}@0.1.0",
        "name": name,
        "targets": [{"name": name, "kind": [kind]} for kind in kinds],
        "dependencies": [{"name": dep, "kind": kind} for dep, kind in dependencies],
    }


def metadata(*packages, outside=()):
    return {
        "packages": [*packages, *outside],
        "workspace_members": [p["id"] for p in packages],
    }


class Violations(unittest.TestCase):
    def test_normal_dependency_on_a_binary_crate_is_a_violation(self):
        found = layers.violations(metadata(
            package("server", kinds=("lib", "bin")),
            package("api", dependencies=[("server", None)]),
        ))
        self.assertEqual(found, ["api -> server"])

    def test_dev_and_build_dependencies_on_a_binary_crate_are_allowed(self):
        found = layers.violations(metadata(
            package("server", kinds=("lib", "bin")),
            package("api", dependencies=[("server", "dev"), ("server", "build")]),
        ))
        self.assertEqual(found, [])

    def test_library_only_crates_and_outside_packages_are_not_targets(self):
        found = layers.violations(metadata(
            package("domain"),
            package("api", dependencies=[("domain", None), ("tool", None)]),
            outside=[package("tool", kinds=("lib", "bin"))],
        ))
        self.assertEqual(found, [])

    def test_a_crate_depending_on_itself_is_not_a_violation(self):
        found = layers.violations(metadata(
            package("account", kinds=("lib", "bin"), dependencies=[("account", "dev")]),
        ))
        self.assertEqual(found, [])

    def test_violations_are_sorted_and_unique(self):
        found = layers.violations(metadata(
            package("server", kinds=("lib", "bin")),
            package("hub", kinds=("bin",)),
            package("feed", dependencies=[("server", None), ("hub", None), ("server", None)]),
            package("api", dependencies=[("server", None)]),
        ))
        self.assertEqual(found, ["api -> server", "feed -> hub", "feed -> server"])


class Allowlist(unittest.TestCase):
    def write(self, text):
        scratch = Path(__file__).resolve().parent.parent / "target/crate-layer-tests"
        scratch.mkdir(parents=True, exist_ok=True)
        handle = tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, dir=scratch, encoding="utf-8")
        handle.write(text)
        handle.close()
        self.addCleanup(Path(handle.name).unlink)
        return Path(handle.name)

    def test_reads_sorted_lines_and_skips_blank_lines(self):
        self.assertEqual(layers.read_allowlist(self.write("a -> s\nb -> s\n\n")), ["a -> s", "b -> s"])

    def test_rejects_unsorted_lines(self):
        with self.assertRaises(ValueError):
            layers.read_allowlist(self.write("b -> s\na -> s\n"))

    def test_rejects_duplicate_lines(self):
        with self.assertRaises(ValueError):
            layers.read_allowlist(self.write("a -> s\na -> s\n"))


class Compare(unittest.TestCase):
    def test_new_violation_and_stale_allowance_are_both_reported(self):
        unexpected, stale = layers.compare(["a -> s", "c -> s"], ["a -> s", "b -> s"])
        self.assertEqual(unexpected, ["c -> s"])
        self.assertEqual(stale, ["b -> s"])

    def test_matching_lists_report_nothing(self):
        self.assertEqual(layers.compare(["a -> s"], ["a -> s"]), ([], []))


if __name__ == "__main__":
    unittest.main()
