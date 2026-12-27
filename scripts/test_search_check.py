"""A timetable the search oracle disagrees with must not be published."""

import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "examples/native"))
import search_check  # noqa: E402



class SearchCheckCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.state = Path(temp.name)
        self.engine = self.state / "engine"
        self.engine.mkdir()
        (self.engine / "pt_wasm_bg.wasm").write_bytes(b"engine")
        self.commands = []
        self.exit_code = 0
        self.reports = True
        self.readable = True
        self.transfers = True
        for mock in (patch("builtins.print"), patch.object(search_check.shutil, "which", side_effect=self.which)):
            mock.start()
            self.addCleanup(mock.stop)
        self.missing = None

    def which(self, tool):
        return None if tool == self.missing else f"/bin/{tool}"

    def options(self, setting):
        return search_check.options({"searchCheck": setting})

    def republish(self, root):
        generation = root / "generations/g1"
        generation.mkdir(parents=True)
        (generation / "bundle.ptb").write_bytes(b"bundle")
        if self.transfers:
            (generation / "transfers.bin").write_bytes(b"walks")
        (root / "current.json").write_text(json.dumps({"generationId": "g1"}))

    def command(self, command):
        if "--can-read" in command:
            return SimpleNamespace(returncode=0 if self.readable else 1)
        self.commands.append(command)
        if self.reports:
            Path(command[command.index("--out") + 1]).write_text("{}")
        return SimpleNamespace(returncode=self.exit_code)

    def check(self, searches=50, required=True):
        checked = {**self.options({"searches": searches, "engine": str(self.engine)}), "required": required}
        search_check.run(checked, "feed.zip", "Europe/Vilnius", self.state, self.republish, self.command)

    def test_off_unless_asked_for_and_automatic_where_it_can_run(self):
        root = self.state / "archive"
        engine = root / "crates/pt-wasm/pkg-web"
        engine.mkdir(parents=True)
        (engine / "pt_wasm_bg.wasm").write_bytes(b"engine")
        memory = {"SC_PAGE_SIZE": 4096, "SC_PHYS_PAGES": 2_000_000}
        with patch.object(search_check, "ROOT", root), patch.object(search_check.os, "sysconf", side_effect=memory.get):
            self.assertIsNone(search_check.options({}))
            self.assertIsNone(self.options(False))
            self.assertEqual(self.options("auto")["required"], False)
            memory["SC_PHYS_PAGES"] = 500_000
            self.assertIsNone(self.options("auto"))
            memory["SC_PHYS_PAGES"] = 2_000_000
            for self.missing in ("node", "unzip"):
                self.assertIsNone(self.options("auto"))
                with self.assertRaisesRegex(ValueError, self.missing):
                    self.options(True)

    def test_a_check_that_cannot_run_stops_only_a_required_one(self):
        self.exit_code = 1
        self.reports = False
        self.check(required=False)
        self.assertIn("--max-old-space-size=512", self.commands[0])
        self.assertEqual(self.commands[0][self.commands[0].index("--minutes") + 1], "30")
        with self.assertRaisesRegex(ValueError, "could not run"):
            self.check()
        self.assertNotIn("--minutes", self.commands[1])
        self.assertFalse((self.state / "search-check.json").exists())

    def test_a_feed_the_oracle_cannot_read_is_not_built_twice(self):
        self.readable = False
        self.republish = lambda root: self.fail("built a scratch timetable")
        self.check(required=False)
        with self.assertRaisesRegex(ValueError, "cannot read"):
            self.check()

    def test_a_difference_stops_the_automatic_check_too(self):
        self.exit_code = 1
        with self.assertRaisesRegex(ValueError, "not published"):
            self.check(required=False)

    def test_wrong_settings_are_refused(self):
        for setting in ("yes", {"searches": 0}, {"searches": True}, {"typo": 1}, {"engine": str(self.state)}):
            with self.subTest(setting=setting), self.assertRaisesRegex(ValueError, "searchCheck"):
                self.options(setting)

    def test_every_feed_of_a_city_reaches_the_oracle(self):
        checked = self.options({"searches": 50, "engine": str(self.engine)})
        search_check.run(checked, ["a.zip", "b.zip"], "Europe/Warsaw", self.state, self.republish, self.command)
        command = self.commands[0]
        self.assertEqual([command[i + 1] for i, value in enumerate(command) if value == "--gtfs"], ["a.zip", "b.zip"])

    def test_a_difference_stops_the_refresh_and_is_checked_again(self):
        self.exit_code = 1
        for _ in range(2):
            with self.assertRaisesRegex(ValueError, "not published"):
                self.check()
        self.assertEqual(len(self.commands), 2)
        self.assertFalse((self.state / "search-check").exists())

    def test_a_timetable_that_passed_is_searched_once_per_engine_and_size(self):
        self.check()
        self.check()
        self.assertEqual(len(self.commands), 1)
        self.check(searches=60)
        (self.engine / "pt_wasm_bg.wasm").write_bytes(b"new engine")
        self.check(searches=60)
        self.assertEqual(len(self.commands), 3)
        command = self.commands[0]
        self.assertEqual(command[command.index("--forward") + 1], "50")
        self.assertEqual(command[command.index("--gtfs") + 1], "feed.zip")

    def test_live_times_are_checked_where_the_app_code_is_present(self):
        root = self.state / "archive"
        (root / "tools/search-oracle").mkdir(parents=True)
        with patch.object(search_check, "ROOT", root):
            self.check()
            (root / "tools/search-oracle/live-app.mjs").write_text("app")
            self.check()
        self.assertEqual([command[command.index("--realtime") + 1] for command in self.commands], ["0", "10"])

    def test_a_skipped_build_is_refused(self):
        self.republish = lambda root: None
        with self.assertRaisesRegex(ValueError, "built no timetable"):
            self.check()

    def test_a_missing_walking_table_is_refused(self):
        self.transfers = False
        with self.assertRaisesRegex(ValueError, "walking table"):
            self.check()
        self.assertEqual(self.commands, [])


if __name__ == "__main__":
    unittest.main()
