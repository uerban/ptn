#!/usr/bin/env node
// Bundle the app's live-time code into live-app.mjs, so that a release can
// check it without the frontend sources. Needs installed frontend dependencies.

import { writeFileSync } from "node:fs";
import { bundleLiveApp, LIVE_APP } from "./engines.mjs";

writeFileSync(LIVE_APP, await bundleLiveApp());
console.log(LIVE_APP);
