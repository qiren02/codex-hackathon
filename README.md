# FloorMind

FloorMind shows a restaurant's floor, what needs attention, and why it comes first. Use **Twin** for the floor and tasks, **Live Feed** for recorded clips, and **Owner Report** for peak occupancy, the current floor snapshot, and metrics to track across shifts.

## Quick local demo

Install Git, Git LFS, and Node.js 24. Run these commands in a terminal.

```sh
git clone https://github.com/qiren02/codex-hackathon.git
cd codex-hackathon
git lfs pull
npm ci
npm run dev -- --port 5173 --strictPort
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). In **Twin**, click **Follow priority**, then **Check in party of four**. Table 04 should move ahead of Table 02. This demo uses built-in simulated data and runs with just the frontend.

## Run the backend and frontend together

Install [uv](https://docs.astral.sh/uv/getting-started/installation/) in addition to the tools above. The backend uses Python 3.12, which uv can install. Run all commands from the repo folder. If the quick demo is still running, stop it with Ctrl+C to free port 5173.

1. **Terminal 1** — Start Part A. The first run installs the Python dependencies.

   ```sh
   uv run --locked uvicorn floormind.api:app --host 127.0.0.1 --port 8000
   ```

2. **Terminal 2** — Start the connected Twin. If you skipped the quick demo, run `git lfs pull` and `npm ci` first.

   ```sh
   VITE_FLOORMIND_API=http://127.0.0.1:8000 npm run dev -- --port 5173 --strictPort
   ```

   Open [http://127.0.0.1:5173](http://127.0.0.1:5173). The Twin shows **Waiting for shared state** until you start a session.

3. **Terminal 3** — Load a simulated session.

   ```sh
   uv run --locked python -m floormind.fixtures f0
   ```

   The Twin should show **Simulated fixture**. Open **Owner Report** to see the simulated floor snapshot and the four table statuses. The fixture sends a short sequence of updates and then stops. Its observations can become stale once updates stop.

The backend stores local state and evidence under `.floormind/`. If port 5173 is busy, free it before starting the connected frontend. The backend already allows that browser address.

## Run an XYNESE replay

Keep the connected backend and frontend running. Install the extra vision packages once, then start a clip from Terminal 3.

```sh
uv pip install -r requirements-vision.txt
uv run --no-sync python -m floormind.replay xynese_202702
```

The first replay may download model weights. If you already have the weights, add `--weights /absolute/path/to/yolo26s.pt`. The worker uses the CPU by default.

| Clip in **Live Feed** | Backend replay ID |
| --- | --- |
| Sample 1 | `xynese_202702` |
| Sample 2 | `xynese_202812` |

To switch clips, stop the current worker with Ctrl+C if it is still running, then rerun the replay command with the other ID. Each replay starts a new backend session. Twin and Live Feed use the clip and clock from the active replay session. Click **Play feed** in either view.

Open **Twin** during replay and select T2, the monitored foreground table, to see its occupancy and evidence crop. The other tables stay unknown. Readiness is off for these clips. See the [Part A evaluation guide](docs/part-a-evaluation.md) for replay timing and evidence checks.

To enable **Reset replay**, run the demo-only API with a dedicated SQLite database. Keep it on localhost. Use the normal replay command above to choose the first clip. After it ends, **Play feed** starts it from the beginning and keeps history. **Reset replay** clears the database before a new run. The worker uses the current playback speed. Set `FLOORMIND_DEMO_WEIGHTS` for local weights, `FLOORMIND_DEMO_CLIP_ROOT` if the playable clips are outside the checkout, and `FLOORMIND_DEMO_API` if you change the API port.

```sh
FLOORMIND_DEMO_DB=.floormind/replay-demo.sqlite3 \
  uv run --no-sync uvicorn --factory floormind.api:create_demo_app --host 127.0.0.1 --port 8000
```

Cyan dots are approximate movement tracks exported from the clips. Regenerate them with `uv run --no-sync python -m evals.export_replay_tracks --weights yolo26s.pt`. The dots do not establish a table count or change decisions. The player covers the camera’s original label with XYNESE. The original files remain the sources for evidence. Start a fresh session with the XYNESE replay IDs when updating a rehearsal database.

Use **Staff tasks** in the dedicated replay demo to open the labeled staff drill when there are no camera-based assignments. The drill shows other tables occupied and sends Aisha an actionable readiness check for T2. Staff can acknowledge it and report the check. This is a simulated departure and decision. Select **Return to CCTV** to replay the camera footage again.

## Run the checks

### Test the backend

From the repo folder, run the Python tests with uv.

```sh
uv run --locked pytest -q tests evals
```

### Test Part C over HTTP

From the repo folder, run the integration check with Node.js and uv installed. It starts temporary services and uses scripted decisions without an API key.

```sh
uv run --locked python -m evals.part_c_http --part-c-checkout .
```

### Test the frontend

For the frontend checks, run `npm ci` first, then install Playwright's browser and run the suite.

```sh
npx playwright install chromium
npm run eval:part-b
```

For an API-backed rehearsal, see the [Part B demo run sheet](docs/part-b-demo-run-sheet.md). For the separate live model setup, see the [Part C README](part-c/README.md).

## License

FloorMind's original source code is licensed under the [GNU Affero General Public License, version 3](LICENSE) (`AGPL-3.0-only`).

This grant covers the team's source code. The CCTV recordings, footage-derived data (including replay tracks and evidence images), branding, and materials in [Final presentation](Final%20presentation/) are excluded. Their use is subject to the rights and permissions for each asset.

Third-party software and model weights retain their own licenses. See the [Ultralytics licensing terms](https://www.ultralytics.com/license) for the YOLO detector and model weights.

## Project links

- [Public prototype](https://floormind-shift-demo.nishynair.chatgpt.site)
- [Shared build contract](docs/build-contract.md)
- [Part A perception spec](docs/04-part-a-perception-spec.md)
- [Part B Twin spec](docs/semantic-twin-spec.md)
- [Part C operations spec](docs/06-part-c-operations-intelligence-spec.md)
