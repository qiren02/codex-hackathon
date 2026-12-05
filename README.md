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
