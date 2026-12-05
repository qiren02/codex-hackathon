# FloorMind

FloorMind helps a restaurant shift manager see what needs attention, where it is and why it comes first.

The **Twin** shows the restaurant floor beside the ranked decisions. Select a decision to find its table. **Live Feed** plays sample clips, and **Raw Data** shows the state behind the display.

## What we’re building

- **Part A** watches the permitted replay, records supported observations and keeps the shared state.
- **Part B** shows the floor, ranked decisions and staff tasks. It tells the operator when evidence or a result is unavailable.
- **Part C** uses that state to recommend what to do next and explain why.

In the public prototype, two tables need clearing. When a party of eight arrives, FloorMind moves the only eight-seat table to the top of the queue and shows the reason. The Twin shows four approximate table groups based on the replay. The demo labels sample playback and simulated state separately.

## Start here

Try the [public FloorMind prototype](https://floormind-shift-demo.nishynair.chatgpt.site). Use **Follow priority**, then **Check in party of eight** to see the eight-seat table move to the head of the queue.

- Read the [shared build contract](docs/build-contract.md) for ownership, integration checks and open decisions.
- Open the [Part A spec](docs/04-part-a-perception-spec.md), [Part B spec](docs/semantic-twin-spec.md), and [Part C spec](docs/06-part-c-operations-intelligence-spec.md) for the workstream details.
- Find the two sample clips in [assets/replay](assets/replay).

The integration contract is a proposal pending team sign-off.

## Run the shared fixture API

From the repository root, start the Python 3.12 service with uv.

```sh
uv sync
uv run uvicorn floormind.api:app --host 127.0.0.1 --port 8000
```

In another terminal, run F0. It starts a fresh Xynese fixture session and sends scripted inputs through the public HTTP routes. The frame and crop images are generated diagrams labeled simulation.

```sh
uv run python -m floormind.fixtures f0
curl http://127.0.0.1:8000/state
```

The player prints the session ID for `GET /events?session_id=…&after=0`. Part B reads `GET /venue` and polls `GET /state`. Run `uv run pytest` to check the HTTP API. The default database and incoming evidence directory are under `.floormind/`. Set `FLOORMIND_DB` or `FLOORMIND_EVIDENCE_ROOT` to use another local path. The API and the fixture player must share the same evidence directory.

Use the [Part A acceptance evaluation](docs/part-a-evaluation.md) to run the contract checks and score both Xynese replays.

## Run an Xynese replay

Keep the API running and install the worker’s vision dependencies in the same Python environment. If the clip files are Git LFS pointers, run `git lfs pull` or point `--clip-root` at a local checkout with the video files. Use the same `FLOORMIND_EVIDENCE_ROOT` in both terminals if you set it.

```sh
uv pip install -r requirements-vision.txt
uv run --no-sync python -m floormind.replay xynese_202812
uv run --no-sync python -m floormind.replay xynese_202702
```

Run either command independently. Each start replaces the active session. The worker uses CPU by default. Pass `--device mps` to use Apple Metal, or `--weights /path/to/yolo26s.pt` to use local weights. Run `python -m floormind.replay --help` for playback and detector settings. Replay starts with dispatch held.

To enable **Reset replay**, run the demo-only API with a dedicated SQLite database. Keep it on localhost. Use the normal replay command above to choose the first clip. After it ends, **Play feed** starts it from the beginning and keeps history. **Reset replay** clears the database before a new run. The worker uses the current playback speed. Set `FLOORMIND_DEMO_WEIGHTS` for local weights, `FLOORMIND_DEMO_CLIP_ROOT` if the playable clips are outside the checkout, and `FLOORMIND_DEMO_API` if you change the API port.

```sh
FLOORMIND_DEMO_DB=.floormind/replay-demo.sqlite3 \
  uv run --no-sync uvicorn --factory floormind.api:create_demo_app --host 127.0.0.1 --port 8000
```

Cyan dots are approximate movement tracks exported from the clips. Regenerate them with `uv run --no-sync python -m evals.export_replay_tracks --weights yolo26s.pt`. The dots do not establish a table count or change decisions. The player covers the camera’s original label with XYNESE. The original files remain the sources for evidence. Start a fresh session with the XYNESE replay IDs when updating a rehearsal database.

Use **Staff tasks** in the dedicated replay demo to open the labeled staff drill when there are no camera-based assignments. The drill shows other tables occupied and sends Aisha an actionable readiness check for T2. Staff can acknowledge it and report the check. This is a simulated departure and decision. Select **Return to CCTV** to replay the camera footage again.

Poll `GET /state` during the run and open the foreground table’s `evidence_crop_url`. `GET /events` shows the occupied confirmation after the seating hold and the feed ending. R1 applies the approximate 1.40× source-time correction and stops before file time 24.25 s. R1b runs to EOF at approximately 1× source time. Both retain the same venue, camera and table IDs. The foreground section supports occupied evidence with an unknown count. Camera readiness is off and the other sections retain `not_monitored`. The Xynese layout uses a 50% seating-area obstruction threshold because bounding boxes near the foreground cover more than 40% while seated guests remain visible. The camera has no calibrated full roster for a complete-departure reading. Controlled readings exercise the early cue and invalidation paths as simulation.

### Test Part C over HTTP

For local replay integration, start the opt-in Part A service with the Python readiness policy. The standard fixture API launch leaves replay assignments disabled.

```sh
uv run --no-sync uvicorn --factory floormind.api:create_replay_app --host 127.0.0.1 --port 8000
```

Replay still starts under dispatch hold. Once the operator releases it, eligible neutral readiness checks can commit through Part A’s transaction. Physical clearing remains held with `verification_required` in this launch. The selected clips supply occupancy evidence. Use a controlled cue to exercise readiness dispatch.

From the Part A checkout, run the cross-workstream check with Node and a local checkout containing Part C.

```sh
uv run python -m evals.part_c_http --part-c-checkout /path/to/part-c-checkout
```

This check starts its own loopback services and uses the real Part C worker with its scripted rehearsal model. It covers the default replay hold, controlled T1 assignments, F1 and F1b ranking and clearing holds, and O1 publication with bounded event-history coverage.

## Run Part B locally

Use the [demo run sheet](docs/part-b-demo-run-sheet.md) for the walkthrough and rehearsal checks.

Use Node.js 24 and Git LFS. If the clips appear as small pointer files, run `git lfs pull` first.

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. By default, the app shows a labeled sample. In **Twin**, choose **Follow priority**, then **Check in party of four**. Table 04 should move ahead of Table 02. The public prototype uses a different display sample.

To connect the shared service, set its base URL before starting Vite. Part A must allow the frontend origin if the ports differ.

```sh
VITE_FLOORMIND_API=http://127.0.0.1:8000 npm run dev
```

The frontend reads `/state` and `/venue`. Open **Staff tasks** before triggering a timed check if you are measuring delivery. The UI records when the assigned server first has a visible, enabled action. Pair that wall-clock time with the cue using the session, incident and task IDs.

```sh
npm test
npx playwright install chromium
npm run test:browser
npm run test:contract
npm run build
```

Run the full [Part B eval suite](docs/part-b-evals.md) with `npm run eval:part-b`. The contract browser test supplies documented snapshots through intercepted HTTP routes. It tests the frontend integration path. Live Part A/C behavior and real replay timing require a separate run.
