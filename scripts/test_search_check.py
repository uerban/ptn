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

FEED = {"path": "feed.zip", "idPrefix": ""}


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
        self.transfers = True
        output = patch("builtins.print")
        output.start()
        self.addCleanup(output.stop)

    def options(self, setting, feeds=(FEED,)):
        return search_check.options({"searchCheck": setting}, list(feeds))

    def republish(self, root):
        generation = root / "generations/g1"
        generation.mkdir(parents=True)
        (generation / "bundle.ptb").write_bytes(b"bundle")
        if self.transfers:
            (generation / "transfers.bin").write_bytes(b"walks")
        (root / "current.json").write_text(json.dumps({"generationId": "g1"}))

    def command(self, command):
        self.commands.append(command)
        return SimpleNamespace(returncode=self.exit_code)

    def check(self, searches=50):
        checked = self.options({"searches": searches, "engine": str(self.engine)})
        search_check.run(checked, "feed.zip", "Europe/Vilnius", self.state, self.republish, self.command)

    def test_off_unless_configured(self):
        self.assertIsNone(search_check.options({}, [FEED]))
        self.assertIsNone(self.options(False))

    def test_wrong_settings_are_refused(self):
        for setting in ("yes", {"searches": 0}, {"searches": True}, {"typo": 1}, {"engine": str(self.state)}):
            with self.subTest(setting=setting), self.assertRaisesRegex(ValueError, "searchCheck"):
                self.options(setting)

    def test_several_or_prefixed_feeds_are_refused(self):
        for feeds in ((FEED, FEED), ({**FEED, "idPrefix": "a:"},)):
            with self.assertRaisesRegex(ValueError, "one feed"):
                self.options({"engine": str(self.engine)}, feeds)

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
