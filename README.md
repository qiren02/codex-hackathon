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

## Run an Oshxona replay

Keep the connected backend and frontend running. Install the extra vision packages once, then start a clip from Terminal 3.

```sh
uv pip install -r requirements-vision.txt
uv run --no-sync python -m floormind.replay oshxona_202702
```

The first replay may download model weights. If you already have the weights, add `--weights /absolute/path/to/yolo26s.pt`. The worker uses the CPU by default.

| Clip in **Live Feed** | Backend replay ID |
| --- | --- |
| Sample 1 | `oshxona_202702` |
| Sample 2 | `oshxona_202812` |

To switch clips, stop the current worker with Ctrl+C if it is still running, then rerun the replay command with the other ID. Each replay starts a new backend session. Select the corresponding sample in the browser. The browser player and backend replay have independent playback positions.

Open **Twin** during replay and select T2, the monitored foreground table, to see its occupancy and evidence crop. The other tables stay unknown. Readiness is off for these clips. See the [Part A evaluation guide](docs/part-a-evaluation.md) for replay timing and evidence checks.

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

## Project links

- [Public prototype](https://floormind-shift-demo.nishynair.chatgpt.site)
- [Shared build contract](docs/build-contract.md)
- [Part A perception spec](docs/04-part-a-perception-spec.md)
- [Part B Twin spec](docs/semantic-twin-spec.md)
- [Part C operations spec](docs/06-part-c-operations-intelligence-spec.md)
