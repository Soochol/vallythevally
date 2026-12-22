import unittest

from deploy_tests.server import ServerBuildTest, ServerInstallTest, WebBuildTest, BackupTest, ApiBackupTest, RestartTest, CommittedModeTest, ServerUnitTemplateTest, DevUnitTemplateTest, DevPreviewScriptTest
from deploy_tests.collector import CollectorBuildTest, CollectorInstallTest, DeferredDeployTest
from deploy_tests.collector_restart import CollectorRestartTest
from deploy_tests.operator_retire import OperatorServerDeploySwitchTest, OperatorRetireTest, MultiuserCaddyAppVaultTest
from deploy_tests.release_copy import ReleaseCopyTest
from deploy_tests.watch import TikkWatchTest


if __name__ == "__main__":
    unittest.main()
