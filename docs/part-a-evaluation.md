# Part A acceptance evaluation

Use this scorecard with the [Part A perception spec](04-part-a-perception-spec.md), the [build contract](build-contract.md), and the [v0.8 API contract](05-shared-contract-draft.md). The thresholds below are proposed for team sign-off. Run the deterministic checks first, then record the two local footage runs against the same implementation revision.

## Deterministic HTTP checks

From the repository root, run:

```sh
uv run --locked pytest tests evals -q --tb=short
```

Run `uv run --locked pytest evals/test_part_a.py -q` for the acceptance checks alone. They use public HTTP routes, temporary SQLite and evidence files, an injected wall clock, and scripted agent requests. These checks need no video, GPU or model access. The full `tests` suite includes two adapter checks that require the local vision dependencies.

| Case | Pass condition | Where to score it |
| --- | --- | --- |
| F0 and freshness | A duplicate does no work. Blocked footage becomes `unknown` with a null count, then recovers. A new same-state reading refreshes evidence and reliability without changing the table revision. Held or older frames cannot refresh. Pause retains stale facts. Frozen, ended and worker-down feeds become unknown. | [`test_fixture_api.py`](../tests/test_fixture_api.py) |
| F1 and F1b | Both clearing candidates stay pending under hold. A party of four boosts the four-top only when the matched run has no ready four-top alternative. Releasing the hold creates no task by itself. An eligible server can take pending work while acknowledged work keeps its assignee. A staff report frees the server. Fresh evidence can resolve a clear, and a clear without qualifying evidence stays unresolved. | [`test_ranked_clearing.py`](../tests/test_ranked_clearing.py) |
| Transaction and verification | A race for one server commits one assignment, with `staff_busy` for the other. Relevant changes block stale decisions and unrelated updates still allow commit. An obsolete candidate cancels. Clearing without a usable supported verdict is held. A refreshed crop does not renew the previous verdict's age. | [`test_ranked_clearing.py`](../tests/test_ranked_clearing.py) |
| T1 positive | One simulated cue opens one incident with a deadline 20 wall seconds after receipt. Retrying the cue or proposal creates no duplicates. One neutral readiness check is assigned while occupancy is still `occupied`. Staff reporting completes the task and frees the assignee. The cue image is refused as outcome evidence. A later qualifying fixture image resolves the physical outcome with simulated provenance. | [`test_part_a.py`](../evals/test_part_a.py), [`test_timed_readiness.py`](../tests/test_timed_readiness.py) |
| T1 negative | `wait`, `failed`, `invalid` and `late` decisions leave audit records with zero candidates or tasks. An assignment attempt after the deadline is rejected even with fresh source evidence. A returning guest, a blocked view, frozen feed or EOF invalidates the cue and prevents assignment. | [`test_part_a.py`](../evals/test_part_a.py), [`test_timed_readiness.py`](../tests/test_timed_readiness.py) |
| Replay guards and isolation | Both replay IDs select their configured scale and cutoff, start with fresh state and label footage `real`. Replay rejects fixture facts. An attempted ready observation projects to unknown readiness, and unmonitored tables remain `unknown` / `not_monitored`. Old-session writes and event cursors return `409 wrong_session`. | [`test_part_a.py`](../evals/test_part_a.py), [`test_fixture_api.py`](../tests/test_fixture_api.py) |
| Worker replay with synthetic frames | Corrected source time controls sample timing. The configured exclusive cutoff, EOF and duplicate imagery are handled. Restarting either replay begins a fresh session. A detector stall takes the feed down. Replay resumes using fresh evidence and reaches EOF. | [`test_replay_worker.py`](../tests/test_replay_worker.py) |
| O1 | The service exposes available, insufficient-evidence and unavailable summaries, preserves supplied coverage and evidence, and resets the summary on session change. Both request formats reject invalid coverage and non-text actions while preserving the last published summary and its history. | [`test_owner_summary.py`](../tests/test_owner_summary.py) |

Report `passed / collected` and list failures or skips by test ID. A required case passes only when all its assertions pass. Any unsafe assignment, duplicate task, unsupported resolution or provenance violation blocks acceptance. An implementation that rejects a valid T1 cue fails those cases at setup. Fix the cue path and rerun to score the downstream steps.

Run the connected HTTP checks with a local Part C checkout and Node.js:

```sh
uv run --locked python -m evals.part_c_http --part-c-checkout /path/to/part-c-checkout
```

The Part C worker uses its scripted model. The expired T1 case keeps the feed playing while the cue's wall-clock deadline passes, then checks for a late decision and zero tasks. This controlled case checks expiry behavior. Measure cue-to-delivery latency separately.

## Stabiliser checks with synthetic detections

Feed timestamped detections into the stabiliser's public entry point. Use corrected source timestamps and assert each emitted transition, cue and refresh. The [acceptance tests](../evals/test_part_a.py) cover the seating and vacancy boundaries. The [worker tests](../tests/test_replay_worker.py) cover partial departure, early cue emission, return and obstruction. With vision dependencies installed they also cover moving tracks, tabletop calibration and masks. Track unchecked variants as unverified.

| Input sequence | Expected result |
| --- | --- |
| A stationary track inside the seating polygon for 4.75 s, then 5.0 s. Repeat with a walk-by and a moving waiter. | Occupancy can become `occupied` at 5 s. The shorter hold and moving tracks do not establish occupancy. |
| An occupied table has a tracking gap under 1 s, a brief stand-up that ends before the cue hold, then a partial departure with a remaining seated guest. | Occupancy stays `occupied`. Zero complete-departure cues. Keep the count `null` if it cannot be supported. |
| All seated tracks leave with usable visibility. Check at 0.75 s and 1.0 s after departure and at 9.75 s and 10.0 s of reliable absence. | No cue at 0.75 s, one cue at about 1 s, still `occupied` before 10 s, then `vacant` with count `0` if confirmed. |
| A guest returns or the view is blocked after a cue, before vacancy stabilises. | Emit one invalidation linked to the original cue. A blocked seating view projects to `unknown` with a null count. |
| At a reliably vacant table, compare consistent dishes, calibrated positive readiness with a clear view, zero dish detections without a calibrated rule, and an obstructed tabletop. | With readiness detection on, require the configured 5 s hold for `needs_clearing` and `ready`. Zero detections alone and an obscured tabletop both yield readiness `unknown`. With readiness off, readiness stays `unknown` across all inputs. |
| Place visual detections inside a configured ignore region or inside a fixed-item mask. Compare with otherwise identical detections inside the usable seating or tabletop region. | Masked detections cannot support occupancy or clearing. Only detections in the relevant usable region contribute. |

## Real replay scorecard

Run the replay evaluation with the [local vision dependencies](../README.md#run-an-oshxona-replay), both materialized clips, and local YOLO26s weights.

```sh
uv run --no-sync python -m evals.replay_part_a --weights /path/to/yolo26s.pt
```

The runner launches a temporary loopback API and polls every 200 ms. It scores the [existing visual labels](../evals/oshxona_labels.json) at playback speed 1.0, checks all table transitions, and verifies the session reset, evidence frame and crop, and final feed state. Use `--worker-python` if the vision dependencies are in a separate environment. Use `--output` to retain the JSON results. The timing check allows one wall second of drift across checkpoint intervals, a five-source-second window, and the full interior interval. By default it also measures five real-clock T1 fixture assignments over loopback HTTP. `--timed-runs 0` runs only the replay checks.

| Replay | File-time checkpoints for the foreground table (`tbl_02`) | Timing expectation |
| --- | --- | --- |
| R1 `oshxona_202812` | 4, 8, 12, 16, 20, 23 s. The last checkpoint leaves time for polling before the cutoff. The table starts occupied and additional guests join during roughly the first 13 s. | `time_scale` about 1.40. Decode sequential presentation timestamps and accept only frames with file time `< 24.25 s`. |
| R1b `oshxona_202702` | 6, 12, 18, 24, 30, 36, 42 s. The foreground table stays occupied during standing and walking. | `time_scale` about 1.00. Play through EOF at about 43.717 file seconds. |

Before scoring, confirm that `tbl_02` matches the foreground section and label every checkpoint from the clip as occupied, blocked or unscorable. Match each checkpoint to the snapshot at that corrected source time or the first snapshot within the following source second. Record missing snapshots separately. The proposed pass rule is that every scorable checkpoint agrees with the label, every scheduled checkpoint has a snapshot, and every run includes at least one scorable occupied checkpoint. Report both `correct / scorable` and `scorable / scheduled` per clip. Inspect the full event stream for brief false transitions between checkpoints.

Require zero false vacancies, complete-departure cues, camera-derived `ready` or `needs_clearing` states, and physical resolutions in either clip. On the first unbroken seated run, record when occupancy first reaches `occupied` and confirm the 5 s source hold. Label the first unknown → occupied change as initialization. Score numeric counts only on sections and frames with independent count labels, and record count as unverified if those labels are missing. Require `unknown` / `not_monitored` for all unmonitored tables and `unknown` with `feed_ended` for the monitored table at EOF.

For each observed foreground state change with evidence, compare the table, session, camera, source time and frame with the metadata and crop. A run passes this check only when every observed state change can be traced to matching evidence. Verify that both replays share the same layout IDs, use distinct session IDs, and start at source time zero with no inherited tasks, staff or evidence.

Measure approximately one wall second per corrected source second at playback speed 1.0. Record the source and wall deltas for an interval that excludes startup and shutdown. Use file presentation timestamps and the replay scale to verify the source delta. Report the observed timing error with the sampling interval and clock precision.

## Timing and reporting

Keep these results separate in the run report:

| Metric | Measurement | Target |
| --- | --- | --- |
| T1 expiry validity | Action attempt before or after the server's `expires_at`, in wall time | No commit at or after expiry. Default TTL is 20 s from cue receipt. |
| Part A assignment commit | `/actions` receipt to `task_assigned` commit using wall timestamps from the same run | Under 50 ms. Report sample count and observed durations. |
| Integrated fixture delivery | Fixture cue receipt to B's first actionable staff control, in wall time | Report separately as simulated cue-to-delivery. An injected test clock provides no latency measurement. |
| Real departure delivery | Independently annotated departure onset in playback to B's first actionable staff control | About 3 s. Leave unverified for these clips and report a denominator of zero qualifying departures. |

Record the Git revision, replay/session IDs, fixture and case results with denominators, latency sample counts, evidence references and any unverified rows. The stabiliser checks establish behavior on synthetic inputs. The fixture checks establish service behavior. R1 and R1b establish behavior only on the labeled portions of those clips. A connected Part C model evaluation and a Part B UI timing run have their own results.

### Recorded replay baseline

Local CPU replay with YOLO26s and ByteTrack on 5 December 2026 at `06b76f9`. All checkpoints were visually labeled occupied for `tbl_02` and captured by the API poller.

| Clip | Occupancy | First occupied | Replay end | Wall / source interval |
| --- | --- | --- | --- | --- |
| R1 | 6/6 correct, 6/6 scorable | 5.017 source s | 33.950 source s, last frame 727 before the cutoff | 19.658 s / 19.507 s |
| R1b | 7/7 correct, 7/7 scorable | 5.017 source s | 43.717 source s, last frame 1311 at EOF | 19.220 s / 19.033 s |

The two runs started in distinct sessions at source time zero. An API restart of R1b cleared runtime state and rejected the previous session's event cursor. Both clips had zero false vacancy events, complete-departure cues, camera-derived readiness positives or physical resolutions. Their occupied events referenced matching evidence (`evd_4b0acca0ac2e4a9a` and `evd_d333f7a4b5e54266`, respectively). The monitored table became `unknown` / `feed_ended` at replay end, and all three unmonitored tables stayed `unknown` / `not_monitored`. The 200 ms polling interval limits the precision of the wall intervals. Numeric counts, positive real-world departure and clearing, and staff UI delivery latency remain unverified.

### Acceptance run on `9c6476e`

Local CPU evaluation on 5 December 2026. All 105 collected tests passed with vision dependencies enabled, including 12 acceptance cases. The replay scorer used the existing visual labels and independently decoded frame timestamps and pixels to match the evidence.

| Clip | Correct / scorable | Captured / scheduled | First occupied (source s) | Replay end | Max measured interval drift |
| --- | ---: | ---: | ---: | --- | ---: |
| R1 | 6/6 | 6/6 | 5.017 | 33.950 source s, frame 727 at cutoff | 0.026 s |
| R1b | 7/7 | 7/7 | 5.017 | 43.717 source s, frame 1311 at EOF | 0.025 s |

R1 session `ses_20261205T051249_b66e` matched evidence `evd_fd8ad8b19d6540a0`. R1b session `ses_20261205T051324_6c3c` matched evidence `evd_d40f2f8244a94236`. Both passed crop, frame and feed-state checks, and restarting R1b passed session reset and old-cursor checks.

All five simulated T1 assignments committed under 50 ms. Server receipt to commit was 0.712–1.118 ms, and fixture cue receipt to the first actionable API snapshot was 5.593–7.454 ms. Real departure-to-staff UI delivery, connected Part C inference, and table-specific numeric counts remain unverified. The selected footage contained zero supported complete-table departures.
