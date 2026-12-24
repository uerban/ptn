"""Check a new timetable with the search oracle before it is published.

The oracle (tools/search-oracle) is a second planner that reads the GTFS files
themselves. A search whose answer differs from the engine's stops the refresh,
so the serving generation stays in place.
"""

from datetime import datetime
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]


def options(config, feeds):
    """The validated `searchCheck` setting, or None when it is off."""
    setting = config.get("searchCheck")
    if setting is None or setting is False:
        return None
    if setting is True:
        setting = {}
    if not isinstance(setting, dict) or set(setting) - {"searches", "engine"}:
        raise ValueError("searchCheck must be true or an object with searches and engine")
    searches = setting.get("searches", 1000)
    if type(searches) is not int or searches < 1:
        raise ValueError("searchCheck.searches must be a positive integer")
    if len(feeds) != 1 or feeds[0]["idPrefix"]:
        raise ValueError("searchCheck supports one feed without an ID prefix")
    engine = Path(setting.get("engine", ROOT / "crates/pt-wasm/pkg-web")).resolve()
    if not (engine / "pt_wasm_bg.wasm").is_file():
        raise ValueError(f"searchCheck needs the browser engine at {engine}")
    return {"searches": searches, "engine": engine}


def run(checked, feed, timezone, state, republish, run_command=subprocess.run):
    """Build `feed` in a scratch data root and compare searches on it.

    `republish(root)` publishes the candidate into `root`. A timetable that
    already passed with the same engine and number of searches is not searched
    again, because the refresh loop rebuilds an unchanged feed every hour.
    """
    root = state / "search-check"
    passed = state / "search-check.json"
    shutil.rmtree(root, ignore_errors=True)
    root.mkdir()
    try:
        republish(root)
        if not (root / "current.json").is_file():
            raise ValueError("search check: the producer built no timetable, see its log above")
        generation = json.loads((root / "current.json").read_text())["generationId"]
        directory = root / "generations" / generation
        key = {
            "generation": generation,
            "engine": hashlib.sha256((checked["engine"] / "pt_wasm_bg.wasm").read_bytes()).hexdigest(),
            "searches": checked["searches"],
        }
        if passed.is_file() and json.loads(passed.read_text()) == key:
            print("PTN search check: this timetable already passed", flush=True)
            return
        transfers = directory / "transfers.bin"
        if not transfers.is_file():
            raise ValueError("searchCheck needs a generation with a walking table")
        today = datetime.now(ZoneInfo(timezone)).strftime("%Y%m%d")
        result = run_command([
            "node", str(ROOT / "tools/search-oracle/run.mjs"),
            "--gtfs", str(feed), "--bundle", str(directory / "bundle.ptb"),
            "--transfers", str(transfers), "--timezone", timezone, "--first-day", today,
            "--engine", str(checked["engine"]),
            "--forward", str(checked["searches"]), "--arrive-by", "0",
            "--out", str(state / "search-check-report.json"),
        ])
        if result.returncode:
            raise ValueError(
                "search check failed; the timetable was not published, "
                f"see {state / 'search-check-report.json'}"
            )
        passed.write_text(json.dumps(key))
        print(f"PTN search check: {checked['searches']} searches agree", flush=True)
    finally:
        shutil.rmtree(root, ignore_errors=True)
