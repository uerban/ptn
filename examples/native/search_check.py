"""Check a new timetable with the search oracle before it is published.

The oracle (tools/search-oracle) is a second planner that reads the GTFS files
themselves. A search whose answer differs from the engine's stops the refresh,
so the serving generation stays in place.

The check is off unless the host's `searchCheck` setting asks for it. With
"auto" it runs wherever it can, and says why when it cannot. With any other
setting, a check that cannot run stops the refresh.
"""

from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
AUTO = "auto"
# The automatic check shares the host with the server, so it stays small: one
# search at a time, about 1 GB, and only where that leaves room. A slow host
# makes fewer searches in the time.
AUTO_HEAP_MB = 512
AUTO_NEEDS_BYTES = 4_000_000_000
AUTO_MINUTES = 30
# For every five timetable searches, one with invented delays and cancellations.
LIVE_SHARE = 5


def options(config, _feeds=None):
    """What to check with, or None when the check is off or cannot run here.

    Hosts written for v0.3.22 also pass their feeds, which are no longer needed.
    """
    setting = config.get("searchCheck")
    if setting is None or setting is False:
        return None
    if setting == AUTO:
        try:
            if os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") < AUTO_NEEDS_BYTES:
                raise ValueError("the host has less than 4 GB of memory")
            return {**_validated({}), "required": False}
        except ValueError as reason:
            print(f"PTN search check skipped: {reason}", flush=True)
            return None
    return {**_validated({} if setting is True else setting), "required": True}


def _validated(setting):
    if not isinstance(setting, dict) or set(setting) - {"searches", "engine"}:
        raise ValueError("searchCheck must be true, false, 'auto' or an object with searches and engine")
    searches = setting.get("searches", 1000)
    if type(searches) is not int or searches < 1:
        raise ValueError("searchCheck.searches must be a positive integer")
    engine = Path(setting.get("engine", ROOT / "crates/pt-wasm/pkg-web")).resolve()
    if not (engine / "pt_wasm_bg.wasm").is_file():
        raise ValueError(f"searchCheck needs the browser engine at {engine}")
    for tool in ("node", "unzip"):
        if shutil.which(tool) is None:
            raise ValueError(f"searchCheck needs {tool} on PATH")
    return {"searches": searches, "engine": engine}


def run(checked, feeds, timezone, state, republish, run_command=subprocess.run):
    """Build `feeds` in a scratch data root and compare searches on them.

    `feeds` is the path of a city's feed, or a list of paths.

    `republish(root)` publishes the candidate into `root`. A timetable that
    already passed with the same engine and number of searches is not searched
    again, because the refresh loop rebuilds an unchanged feed every hour.
    """
    def unable(reason):
        if checked["required"]:
            raise ValueError(f"{reason}; the timetable was not published")
        print(f"PTN search check skipped: {reason}", flush=True)

    oracle = str(ROOT / "tools/search-oracle/run.mjs")
    # Ask before the scratch build, which takes minutes for a large city.
    paths = feeds if isinstance(feeds, (list, tuple)) else [feeds]
    gtfs = [value for path in paths for value in ("--gtfs", str(path))]
    if run_command(["node", oracle, *gtfs, "--can-read"]).returncode:
        unable("the second planner cannot read this timetable, see its error above")
        return
    # A release brings the app's live-time code; a source checkout may not.
    live = checked["searches"] // LIVE_SHARE if (ROOT / "tools/search-oracle/live-app.mjs").is_file() else 0
    root = state / "search-check"
    report = state / "search-check-report.json"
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
            "liveSearches": live,
        }
        if passed.is_file() and json.loads(passed.read_text()) == key:
            print("PTN search check: this timetable already passed", flush=True)
            return
        transfers = directory / "transfers.bin"
        if not transfers.is_file():
            unable("searchCheck needs a generation with a walking table")
            return
        report.unlink(missing_ok=True)
        today = datetime.now(ZoneInfo(timezone)).strftime("%Y%m%d")
        jobs = max(1, min(4, (os.cpu_count() or 1) - 1)) if checked["required"] else 1
        limit = [] if checked["required"] else [f"--max-old-space-size={AUTO_HEAP_MB}"]
        result = run_command([
            "node", *limit, oracle,
            *gtfs, "--bundle", str(directory / "bundle.ptb"),
            "--transfers", str(transfers), "--timezone", timezone, "--first-day", today,
            "--engine", str(checked["engine"]),
            "--forward", str(checked["searches"]), "--realtime", str(live), "--arrive-by", "0",
            "--jobs", str(jobs),
            *([] if checked["required"] else ["--minutes", str(AUTO_MINUTES)]),
            "--out", str(report),
        ])
        if result.returncode:
            # The report exists only when every search ran. Without it the feed
            # or the host could not be checked, which says nothing about answers.
            if report.is_file():
                raise ValueError(f"search check failed; the timetable was not published, see {report}")
            unable("the search check could not run, see its error above")
            return
        passed.write_text(json.dumps(key))
        made = json.loads(report.read_text())
        forward, realtime = (made.get(kind, {}).get("queries", 0) for kind in ("forward", "realtime"))
        print(f"PTN search check: {forward} searches and {realtime} with live times agree", flush=True)
    finally:
        shutil.rmtree(root, ignore_errors=True)
