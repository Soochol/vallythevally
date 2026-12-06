import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


DEPLOY = Path(__file__).resolve().parent.parent / "deploy"
INDEX = "<!doctype html>\n<html>\n  <head>\n    <title>tikk</title>\n  </head>\n  <body></body>\n</html>\n"


def stub(folder, name, body):
    path = folder / name
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(0o755)


class MultiuserInstallTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.root = base / "checkout"
        self.stubs = base / "stubs"
        self.web_dir = base / "public"
        self.calls = base / "calls"
        self.stubs.mkdir()
        self.web_dir.mkdir()
        (self.root / "deploy").mkdir(parents=True)
        shutil.copy(DEPLOY / "multiuser-install", self.root / "deploy" / "multiuser-install")
        release = self.root / "target" / "release"
        release.mkdir(parents=True)
        for name in ("tikk-api", "feed-hub", "broker-gw"):
            stub(release, name, "exit 0\n")
        (self.root / "web" / "dist").mkdir(parents=True)
        (self.root / "web" / "dist" / "index.html").write_text(INDEX)
        stub(self.stubs, "systemctl", f'echo "systemctl $*" >> "{self.calls}"\n')
        stub(self.stubs, "docker", f'echo "docker $*" >> "{self.calls}"\n')
        stub(self.stubs, "curl", "exit 0\n")
        stub(self.stubs, "sleep", "exit 0\n")
        stub(self.stubs, "rsync", 'for last; do :; done\ncp -a "$(eval echo \\$$(($# - 1)))." "$last"\n')

    def install(self, **env):
        full = {key: value for key, value in os.environ.items() if not key.startswith("TIKK_")}
        full.update({"HOME": self.temp.name, "PATH": f"{self.stubs}:{full['PATH']}", "TIKK_WEB_DIR": str(self.web_dir), "TIKK_PUBLIC_HOST": "tikk.test", "TIKK_RESTART_WAIT": "2"})
        full.update(env)
        return subprocess.run([str(self.root / "deploy" / "multiuser-install")], cwd="/", env=full, capture_output=True, text=True, timeout=60)

    def published(self):
        return (self.web_dir / "index.html").read_text()

    def restarted(self):
        return [line for line in self.calls.read_text().splitlines() if " restart " in line]

    def reloads(self):
        return [line for line in self.calls.read_text().splitlines() if line.startswith("docker ")]

    def test_a_changed_vault_csp_import_reloads_caddy_and_an_unchanged_one_does_not(self):
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual((self.web_dir / "vault-csp.caddy").read_text(), "import vault-csp-direct\n")
        self.assertEqual(self.reloads(), ["docker exec tikk-caddy caddy reload --config /etc/caddy/Caddyfile"])
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual(len(self.reloads()), 1)
        self.assertEqual(self.install(TIKK_DIRECT="off").returncode, 0)
        self.assertEqual((self.web_dir / "vault-csp.caddy").read_text(), "import vault-csp-gateway\n")
        self.assertEqual(len(self.reloads()), 2)

    def test_the_reload_command_can_be_replaced_and_a_failed_reload_fails_the_install(self):
        result = self.install(TIKK_CADDY_RELOAD="echo custom-reload >> " + str(self.calls))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("custom-reload", self.calls.read_text())
        self.assertEqual(self.reloads(), [])
        (self.web_dir / "vault-csp.caddy").write_text("stale\n")
        failed = self.install(TIKK_CADDY_RELOAD="exit 1")
        self.assertEqual(failed.returncode, 1)
        self.assertIn("vault-csp.caddy", failed.stderr)

    def test_by_default_every_tikk_meta_is_injected_and_all_three_services_restart(self):
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        published = self.published()
        for name in ("tikk-vault", "tikk-gw", "tikk-rt-feed", "tikk-direct"):
            self.assertIn(f'name="{name}"', published)
        self.assertEqual(self.restarted(), ["systemctl --user restart tikk-api.service", "systemctl --user restart tikk-feed.service", "systemctl --user restart tikk-gw.service"])

    def test_web_gw_off_leaves_only_the_gw_meta_out(self):
        result = self.install(TIKK_WEB_GW="off")
        self.assertEqual(result.returncode, 0, result.stderr)
        published = self.published()
        self.assertNotIn('name="tikk-gw"', published)
        self.assertNotIn("/v1/gateway", published)
        for name in ("tikk-vault", "tikk-rt-feed", "tikk-direct"):
            self.assertIn(f'name="{name}"', published)
        self.assertIn("</head>", published)

    def test_web_gw_off_does_not_touch_the_default_service_list(self):
        self.assertEqual(self.install(TIKK_WEB_GW="off").returncode, 0)
        self.assertEqual(len(self.restarted()), 3)
        self.calls.unlink()
        self.assertEqual(self.install(TIKK_WEB_GW="off", TIKK_SERVICES="tikk-api.service tikk-feed.service").returncode, 0)
        self.assertEqual(self.restarted(), ["systemctl --user restart tikk-api.service", "systemctl --user restart tikk-feed.service"])

    def test_web_gw_and_direct_switch_independently(self):
        result = self.install(TIKK_WEB_GW="off", TIKK_DIRECT="off")
        self.assertEqual(result.returncode, 0, result.stderr)
        published = self.published()
        self.assertNotIn('name="tikk-gw"', published)
        self.assertNotIn('name="tikk-direct"', published)
        self.assertIn('name="tikk-rt-feed"', published)
        self.assertEqual(self.install(TIKK_DIRECT="off").returncode, 0)
        self.assertIn('name="tikk-gw"', self.published())
        self.assertNotIn('name="tikk-direct"', self.published())

    def test_a_value_other_than_on_or_off_is_refused_before_anything_is_published(self):
        result = self.install(TIKK_WEB_GW="maybe")
        self.assertEqual(result.returncode, 1)
        self.assertIn("TIKK_WEB_GW", result.stderr)
        self.assertEqual(list(self.web_dir.iterdir()), [])
        self.assertFalse(self.calls.exists())


if __name__ == "__main__":
    unittest.main()
