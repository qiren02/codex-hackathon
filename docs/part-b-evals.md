# Part B evaluation

Run from the repository root with Node.js 24 and both replay assets present.

```sh
npm ci
npx playwright install chromium
npm run eval:part-b
```

This command builds the app, runs state tests, runs browser checks on the local sample, and runs the contract browser tests with intercepted HTTP responses. The contract test group skips in the local browser run and executes in its own run. A passing result validates Part B with supplied state. It does not count as a live replay, model, or backend result.

## Ticket scorecard

| Ticket | Local check | Connected check still required |
|---|---|---|
| **01 · Ranked Twin** | Source order, reason, Follow target, manual selection, Home after pan and zoom, reset, retention of selected task outcomes, rejection of old revisions and sessions, narrow WebGL fallback. | Repeat with the team fixture, venue and physical IDs. |
| **02 · State and evidence** | Venue and snapshot load over HTTP, unknown count versus zero, unmonitored replay state, retired-session rejection, cited decision evidence distinct from observation. | In R1 and R1b, check two mapped sections. Only the matching object changes. Match venue, table, camera and source time to the evidence. Mark unsupported sections and record each replay in a fresh session. |
| **03 · Staff readiness** | A supplied committed T1 task reaches the selected server’s view, records its first actionable wall time, and sends scoped acknowledgement and report commands. An unconfirmed report stays locked until a successful refresh. The same task stays completed when later simulated evidence resolves physical readiness. The supplied wait case creates no UI task. | Run a real structured decision and guarded assignment for a labeled fixture cue. Check matched wait, expired and invalidated cues produce zero new actionable tasks. Use comparable cue and UI timestamps. Score the roughly three-second delivery target separately from expiry. |
| **04 · Context and dispatch** | In supplied F1/F1b snapshots, priority changes only as provided. A suitable ready four-top removes the boost. The UI waits for state after host and dispatch commands. | Run the matched cases against shared state and actual agent decisions. After release, show the committed assignment or the policy hold. |
| **05 · Staff allocation and outcomes** | The UI waits for the availability update and shows the supplied new assignment. Aisha keeps existing work. Staff report and physical outcome remain separate. | Use actual availability and task commands. Confirm the backend preserves in-progress assignments and rejects invalid or duplicate work. |
| **06 · Owner summary** | Unavailable, available and insufficient-evidence inputs render with the supplied window, coverage, evidence and action. | Verify Part C's actual summary and its source references. |
| **07 · Ask the agent** | Check that the sample answer is labeled, reflects the current queue, and states its limits on unsupported questions. | Check live answers only if the team approves a query interface. Keep the labeled fallback otherwise. |
| **08 · Release and demo** | Build and browser checks plus the [demo run sheet](part-b-demo-run-sheet.md). | Rehearse, verify the submission commit and judge access, record which paths were connected, and capture a backup. |

## Manual rehearsal checks

1. Open the Twin with no API URL. Ask “Why is this table first?” Check that the answer is labeled **Fixture answer** and reflects the displayed queue. Ask an unsupported question and check that the app says what it can answer.
2. Open Live Feed. Check the sample replay label and verify both clips open. Check that playback alone leaves the fixture state unchanged. Open Owner Report and confirm its floor snapshot reflects the Twin's fixture state.
3. Rehearse at the stage and narrow viewports. Check that labels and controls are usable, then run the WebGL fallback test from the automated suite.

## Record live results separately

For each run, record the commit, session, venue, source mode, expected result, observed result, and evidence or screenshot. For T1, record incident and task IDs, cue onset and first actionable staff render in comparable UTC timestamps. Label fixture cue-to-delivery separately from physical event-to-delivery. A response timestamp, assignment commit, or floor highlight is not staff delivery. Neither selected Oshxona replay establishes a complete departure event, so real physical timing remains unverified without qualifying footage.
