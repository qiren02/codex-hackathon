# FloorMind Part A — Perception and state service spec (v0.8)

**Current demo decision (v0.8):** use both Oshxona clips at different source times, each in its own independent replay session: `202812` (R1) and `202702` (R1b). Keep the same venue, camera and layout. Select one replay per session; do not join clips or carry runtime state across runs. Punjabi is outside the selected demo.

**v0.7 review corrections:** aligned with [shared contract v0.8](05-shared-contract-draft.md): candidate verification, cue invalidation, ranking continuation, safe dependency checks, frame/time semantics, fixture boundaries and separate physical outcomes. Still draft pending team sign-off; manual footage review on 5 December 2026 confirms the foreground table is already occupied and corrects replay speed/cutoff below. Detector metrics remain previously reported, not re-run measurements.

**Status:** v0.2 applied the consolidated review (`Qiren-spec-review1`). v0.3 added two restaurants, one camera each: Uzbek "Oshxona" (main) and Punjabi (second). v0.4 originally selected one Oshxona clip; v0.8 supersedes that choice with two separate Oshxona demo runs. Multi-segment playback and Punjabi remain outside P0. One codebase serves every restaurant (see *One codebase, many restaurants*).

**v0.5 aligns Part A with the Part B and C specs.** The [merged contract v0.5](05-shared-contract-draft.md) replaces both earlier contracts (Part A v0.4 and the team fork v0.2). New for Part A:
- the **early departure cue** for C's timed path, with incident deadlines;
- **decision records** (including `wait`), and **candidates** separate from tasks;
- storing C's **owner summary**;
- **HTTP polling first** (WebSocket optional);
- the **ready-alternative** fixture.

Guest requests move to P1. §14 of the contract lists the decisions awaiting approval.

**v0.6 applies the detector check** (YOLO `yolo26s` + ByteTrack on `mps`, about 4 samples/s, about 56 ms per sample, both Oshxona clips):
- **R1 clip is `202812`; R1b uses `202702`, both P0.** Manual inspection confirms guests already seated at the foreground joined table at file time 0; additional blue-shirt guests sit during roughly 1–13 s. The current example seating polygon covers that already occupied group. R1 demonstrates people joining an occupied table, not a vacant → occupied transition. The earlier detector area count 3 → 6+ is not a validated table-specific count. `202702` shows occupied-table stability and people standing/walking; no complete-table departure was established.
- **No complete foreground-table departure to vacancy is established in either Oshxona clip.** Individuals stand or walk, but this is not a complete-table departure. The early departure cue cannot be demonstrated as a supported complete departure; T1 runs on labeled fixture cues. Part C must know this.
- **Zero dish detections** in both clips, even at confidence 0.15. Readiness on Oshxona is switched off (`readiness_mode: off` → camera-derived readiness `unknown` or unassessed `null` while occupied), so a cluttered table can never be called `ready`.
- **Only the front table sections are reliable.** People at the back and along the left wall are mostly missed (small and far). Only the front sections are monitored; the rest show as `unknown` / `not_monitored`.

**Footage at a glance:**

| Venue | Clip | Length | Notes |
|---|---|---|---|
| Oshxona (**P0, R1b**) | `VID_20261204_202702.mp4` | 43.717 s | clock advances about 1 source second per file second; occupied foreground table, people standing/walking; no complete-table vacancy/clearing sequence |
| Oshxona (**P0, R1**) | `VID_20261204_202812.mp4` | 26.650 s | same camera about 6 min later; ≈1.40× source speed; foreground table already occupied as more people sit; repeat begins at 24.283 s |
| Punjabi (outside selected demo) | `VID_20261204_202418.mp4` | 14.850 s | separate white tables, occupied diners and service movement; no established vacancy → clearing → ready sequence; source speed uncalibrated |

The inspected sequences do not establish a complete table departure followed by clearing and verified readiness. In `202812`, the foreground table is **already occupied before additional guests sit**. Keep occupancy `occupied`; publish an occupant-count change only if reliably measured for the configured section, otherwise `null`. Departure, clearing and physical-readiness demonstrations stay on labeled fixtures.

**Two independent P0 replays:** R1 selects `oshxona_202812` with `time_scale ≈1.40` and exclusive cutoff 24.25 s; R1b selects `oshxona_202702` with `time_scale ≈1.0` and playback to EOF (43.717 s). Both use `venue_oshxona` / `cam_oshxona_1`. Each starts via `POST /sessions` with its own `replay_id`, gets a fresh `session_id`, starts source-relative time/hold timers from zero, and resets facts, evidence bindings, incidents, decisions, candidates, tasks, demand, staff check-ins and ranking. Replaying either clip also starts a new session. Never infer an arrival, departure or physical outcome across the six-minute source-time gap.

## Manual footage check — 5 December 2026

Local OpenCV decoding and visual frame inspection were used; this is not a detector accuracy or end-to-end application test. Files remain in Downloads; no footage was copied into the repository or sent to an external service. Approximate nominal rates are 30 fps; dimensions are 1272×720 for Oshxona and 1280×710 for Punjabi.

For `202812`, sequentially decoded file timestamps near 0, 4, 8, 12, 16, 20 and 24 s show source-clock seconds 16, 22, 27, 33, 38, 44 and 50 within minute 12:35. This supports `time_scale ≈1.40`, not 1.31; whole-second clock display limits precision. Source-clock date is 21 September 2026, distinct from the December filenames. Frame index 728 at 24.250 s remains near 12:35:50; index 729 at 24.283 s jumps to 12:35:16 and repeats the beginning. Use the conservative **exclusive** 24.25 s cutoff. Decode source PTS sequentially for timing checks; random seeking landed on a wrong earlier frame at 20 s in this inspection.

The foreground joined table has seated guests at 0 s and more seated guests by about 13 s. Its exact count and final section boundaries still need annotation; do not turn an area detector count into table ground truth. The example polygon already overlaps occupied seats. Both Oshxona clips contain visible tabletop items, so zero detector dish detections cannot establish readiness. `202702` is useful for occupied-table stability and people walking/standing; `202418` is outside the selected demo, with occupied tables, service movement and no established full clearing outcome. No new detector run, calibrated Punjabi speed, or completed physical outcome is claimed.

## One codebase, many restaurants [P0]

The same code runs any restaurant without changes. Each restaurant is **configuration, not code**:

| Per restaurant (data) | Shared by all (code) |
|---|---|
| layout file: tables, seats, positions, table areas on the video, overlays to ignore, fixed tabletop items | detector, stabiliser, server, database, gate rules, APIs, fixture player |
| clip(s), segments and time correction | B's 3D renderer and screens |
| 3D layout data for B | C's agent and verifier |
| tuning settings (confidence, hold times) | |

- **Swapping restaurant** = start a new session with another `venue_id`. A session never switches mid-run.
- **Adding a restaurant** takes about 1.5–2 h, done once: its layout file and drawn zones (~45 min, A), a 3D layout (~45–60 min, B), a tuning check (~10 min), and optionally its own fixture.
- **Code changes only for new abilities** (several cameras per restaurant, a live feed, new things to detect). All are out of scope.
- **Keep `venue_id` from day one.** Adding it later would change sessions, snapshots, events and every part's code at once. Parent: [implementation spec](01-agent-handoff.md).

Tags: **[P0]** needed for the demo · **[P1]** target capability · **[OPT]** only if time allows.

## Problem Statement

The 3D view, the agent and the staff screens are only as trustworthy as the state they receive. Footage is messy: guests stand up, waiters linger, dishes are small, plates aren't a standard detector class, and the feed can freeze or end. Beyond perception, the agreed demo needs the shared state to carry the **operational picture**: a party of four waiting, two tables needing clearing, an authoritative order of pending work, a dispatch hold the operator can release, a guest request, and staff who become free mid-service. All of that must be stored in one place that can't double-book staff, duplicate work, or let a stale decision commit. Part C's main path also needs an **early "guests are leaving" cue** before the 10 s vacancy rule completes, so a neutral readiness check can reach a server within about 3 seconds. And it has to be built in about five hours.

## Solution

Two processes, plus a fixture player, owned by Part A:

1. **Perception worker:** plays the one selected Oshxona clip at 1× corrected source speed (one clip and one venue per session; the other clip is a separate session) and samples about 2 times per second with YOLO, 4 times per second while watching for a departure. It reports two facts per table, **occupancy** and **readiness**, steadied by video-time hold times, plus an **early departure cue** about 1 s after seated guests start leaving. It sends changes plus periodic same-state refreshes, a heartbeat with frame index and playback status, and registered evidence images.
2. **State service:** one FastAPI + SQLite process, the only writer. It stores the ordered event log and revisioned snapshot. It opens **incidents** with deadlines, stores C's **decisions**, **candidates**, **tasks** and **owner summary**, and accepts host, staff, operator and agent commands. It runs **Part C's deterministic policy inside each write transaction**, tracks per-table and feed freshness, and serves complete snapshots (`GET /state`, polled) to B and ordered events to C.
3. **Fixture player:** sends world inputs (perception, host, staff, operator) through the same write routes, for integration before and alongside real footage.

## User Stories

**Perception**
1. As an operator, I want a table marked occupied only after someone has stayed seated (stationary inside the seating area) for 5 s, so that walk-bys don't count. [P0]
2. As an operator, I want short absences ignored and a table marked vacant only after 10 s with no one seated, so that vacancies are real. [P0]
3. As an operator, I want occupancy and readiness shown separately, so that "vacant, dishes unsure" is visible as such. [P0]
4. As an operator, I want "zero people" and "people count unknown" kept distinct, so that a missed count isn't read as empty. [P0]
5. As an operator, I want a vacant table marked `needs_clearing` only when dishes are consistently detected on the tabletop, so that clearing tasks are justified. [P0]
6. As an operator, I want a table marked `ready` only under a venue-calibrated positive readiness rule with a clearly visible tabletop, so that a missed plate doesn't produce false readiness. [P0]
7. As an operator, I want blocked, frozen, ended or stale views shown as `unknown` with a reason, so that I never mistake them for empty. [P0]
8. As an operator, I want a "clearing underway" status when a clearing task is acknowledged, so that I can see progress without the camera guessing at it. [P0]
9. As an operator, I want an optional second opinion from a vision model on ambiguous tabletop crops, so that readiness is less often unknown. [OPT]

**Freshness and evidence**
10. As an operator, I want a continuously watched table to stay fresh without generating events, so that the timeline isn't flooded and the agent isn't re-triggered. [P0]
11. As an operator, I want each table's state-since time, last reliable reading and staleness shown, so that I can judge how current it is. [P0]
12. As an operator, I want to know whether the worker is down, the video is frozen, paused or ended, so that I understand why tables went unknown. [P0]
13. As an operator, I want to open the full frame and table crop for any state, so that I can check the evidence. [P0]
14. As a judge, I want held or repeated frames never presented as new proof, so that "resolved" really means newly observed. [P0]
15. As a judge, I want each event labeled by actor and provenance (camera, host, staff, agent, verifier, fixture) and the footage kind labeled (real, AI-generated, annotated, scripted), so that I know what is real perception. [P0]

**Operations state**
16. As a host, I want to check in a waiting party with its size, so that the system knows the demand. [P0]
17. As a host, I want to mark a party seated or left, so that demand stays accurate. [P0]
18. As a server, I want to enter a guest request for a table, so that an occupied table can get help. [P1]
19. As a server, I want to check in, and mark myself available or on break, so that I only get work when I can take it. [P0]
20. As an operator, I want to hold dispatch while the agent ranks work, then release it, so that I can see reprioritisation before anyone is assigned. [P0]
21. As an agent engineer (C), I want to propose work and get a **candidate ID** before anything is assigned, so that I can rank work before assigning it. [P0]
22. As an agent engineer, I want to publish an ordered ranking of pending candidates with reasons and evidence, so that B can show the authoritative order. [P0]
23. As an agent engineer, I want the ranking marked stale when demand, staff or relevant tables change, so that I know when to re-rank. [P0]
24. As an agent engineer, I want meaningful queue changes from my own writes to schedule one continuation, while decision/summary records do not trigger inference loops. [P0]
25. As an agent engineer, I want assignment refused while dispatch is held, so that the hold is enforced by the server, not the UI. [P0]
26. As an agent engineer, I want assignment re-checked against the target table, staff eligibility and my decision's dependencies inside one transaction, so that stale or racing decisions can't commit. [P0]
27. As an agent engineer, I want evidence refreshes and unrelated tables not to invalidate my decisions, so that proposals can commit while video is playing. [P0]
28. As an agent engineer, I want verifier results bound to the exact evidence and table revision they checked, so that an old verdict can't approve new work. [P0]
29. As an agent engineer, I want clearing tasks held when no verifier verdict is available, while neutral checks and guest checks follow deterministic rules, so that the demo degrades safely. [P0]
30. As an agent engineer, I want task rules defined per type (clear, readiness check, guest check), so that a guest check on an occupied table is allowed. [P0]
31. As a server, I want never to be given a second task while I have one assigned or acknowledged, so that I'm not double-booked. [P0]
32. As a server, I want reporting a task done to free me immediately, so that an unclear camera view doesn't block me. [P0]
33. As an operator, I want a reported-done clearing task to still block a duplicate clearing task until it's resolved, so that two people aren't sent to the same table. [P0]
34. As an operator, I want a guest check or readiness check closed by a staff report, and a clearing task closed only by fresh footage, so that physical claims need physical evidence. [P0]
35. As an operator, I want a pending task cancelled automatically when its table no longer needs it, while underway tasks are never pulled from their assignees, so that the queue stays clean without disrupting staff. [P0]
36. As an operator, I want unresolved work to be re-proposable as a new task linked to the old one, so that nothing is silently lost. [P1]
37. As an agent engineer, I want to show "evaluating / failed" status, so that the UI shows when the agent is thinking or down. [P1]

**Integration**
38. As a UI engineer (B), I want one complete snapshot from `GET /state` that I can poll (and the same shape over a WebSocket if one is added later), so that I write one adapter. [P0]
39. As a UI engineer, I want old-session and out-of-order snapshots identifiable, so that I can ignore them safely. [P0]
40. As a UI engineer, I want one layout file per venue with explicit units, axes, rotation and furniture asset IDs separate from table IDs, so that I can render without guessing. [P0]
41. As an engineer, I want every write to carry a session ID and command ID, so that retries are safe and old-session commands are rejected. [P0]
42. As an engineer, I want a shared primary fixture that exercises the full demo story through the normal write routes, with expected outcomes in the test harness, so that all three parts integrate deterministically. [P0]
43. As a judge, I want latency measured from the first supported event to an actionable task, with component timings, so that claims are real. [P1]
44. As an engineer, I want the model, device, rates, hold times and thresholds as settings with a CPU fallback, so that tuning and environment problems cost minutes. [P0]
45. As an operator, I want each run tied to one restaurant, so that tables, staff and tasks from two venues never mix. [P0]
46. As an operator, I want to switch to the second restaurant by starting a new run, so that we can show the system works beyond one venue. [P1]
47. As an operator, I want to select either Oshxona clip for a fresh independent run, with its own time correction, so that state and evidence never carry between different source times. [P0]
48. As an engineer, I want on-screen overlays (clock, camera name, black borders) and permanent tabletop items ignored by detection, so that they aren't mistaken for people or dishes. [P0]

**Timed path and decisions (new in v0.5)**
49. As an agent engineer (C), I want an early departure cue about 1 s after seated guests start leaving, before the 10 s vacancy rule, so that a readiness check can reach a server within about 3 s. [P0]
50. As an agent engineer, I want each cue to open an incident with a wall-clock deadline, so that a late model answer can never dispatch. [P0]
51. As an operator, I want a cue invalidated when a guest returns or the view is lost, so that no check is sent for a table that's still in use. [P0]
52. As an evaluator, I want every model decision stored, including `wait`, failed, invalid and late answers, separately from what was committed, so that accuracy and gate results can be scored independently. [P0]
53. As an owner, I want C's capacity and service summary stored and shown with its window, coverage and evidence, so that I can see the observed constraint. [P0]
54. As an agent engineer, I want new evidence for a table with work awaiting an outcome announced as an event, without flooding the stream for other tables, so that I can resolve outcomes promptly. [P0]
55. As a judge, I want a ready 4-seat table to remove the party-of-4 boost in a matched fixture, so that I can see the ranking used the facts. [P0]

## Implementation Decisions

**Ownership.** A builds the worker, stabiliser, evidence storage, state service, transaction, APIs and fixture player. C owns the deterministic policy, delivered as plain functions (`can_propose`, `can_assign`, `can_resolve`) with their own tests, which A calls inside the write transaction. A never proposes, ranks or chooses assignees. B only displays rankings and eligibility. (Contract §1.)

**Modules**
- **Stabiliser (pure, deep module) [P0].** Input: per-table readings for one sample: stationary seated-person candidates, tabletop dish detections, tabletop and outline obstruction, plus video time. Output: stabilised `occupancy`, `occupant_count`, `readiness` changes, with reason and confidence; "still confident" markers for refreshes; and **`likely_departure` cues** with their invalidations. No video or web code. Inspired by `sanaulislamzihad/Restaurant-Table-Occupancy-Detection` (MIT); learned from, not copied.
- **Detector adapter [P0].** YOLO `yolo26s` on `mps`, with a `cpu` fallback setting, plus tracking for person IDs. It maps boxes onto each table's **seating polygon** (people) and **tabletop polygon** (dishes) in original-frame pixels; polygons are scaled once if the decoded frame size differs from the venue layout. Detections inside `ignore_polygons` (overlays) or matching a table's `fixed_items` (bread baskets, teapots, condiment holders on the Oshxona tables) are dropped.
- **Perception worker [P0].** Loads the session's venue and plays at `playback_speed` corrected-source seconds per wall second (default 1.0). Corrected `video_time_s = segment_start_video_s + file_time_s × time_scale`; file decoding advances at `playback_speed / time_scale` file seconds per wall second. Oshxona at time_scale 1.40 therefore plays at about 0.714 file× for real-source-time replay. `usable_until_s` is a file-time cutoff. Dwell/refreshes use corrected source time; UTC wall timestamps measure deadlines and UI latency (contract §4). P0 selects exactly one configured replay via `replay_id`; that session uses `segment_id: seg_1`. Switching clips requires a new session, never a heartbeat segment change. Multi-segment playback is deferred [P1]. It samples about 2/s (4/s for occupied tables, to catch departures quickly) and runs adapter → stabiliser. It sends changes immediately and same-state refreshes about every 5 s of video time while confident. It writes evidence JPEGs (full frame + table crop) to the shared evidence folder and registers them with `frame_index`. Heartbeat about every 1 s with `video_time_s`, `frame_index`, `playback` (`playing`/`paused`/`ended`) and speed.
- **State service [P0].** It contains:
  - the reducer: facts → derived `perception_state`, `table_rev`, events;
  - the freshness tick (1 s);
  - the command handlers;
  - the transaction wrapper that runs C's policy;
  - incidents with deadlines, expiry and invalidation;
  - decision records (immutable), candidates and tasks;
  - automatic cancellation of obsolete pending candidates;
  - ranking storage and stale-marking;
  - owner summary storage;
  - the snapshot builder (polled) and evidence serving; a WebSocket only if measured polling delay misses the target [OPT].
- **Fixture player + test harness [P0].** Plays F0, F1, F1b and T1 world inputs through the write routes. The harness holds the expected outcomes and a small agent stub for A's own integration tests.

**Perception heuristics (conservative by default)**
- **Seated [P0]:** a tracked person whose bottom-centre is inside the seating polygon **and** who stays roughly stationary (moves less than ~15% of the table width) during the 5 s enter hold. Vacant after 10 s with no such person; gaps under 1 s ignored.
  - Known limit: a waiter standing still beside a table for over 5 s can still count. Tune on the clip.
- **Early departure cue [P0]:** on an `occupied` table, all reliably tracked seated guests leave, with no seated guest remaining for `cue_confirm_s` (default 1.0 s source video, several samples) and usable visibility → send `likely_departure`. Partial departures update supported counts only, never imply vacancy or trigger a complete cue. A returning guest or blocked view → worker posts `kind: likely_departure_invalidated` to `/observations`, with a new `observation_id`, `invalidates_observation_id` naming the original cue, table/time, reason and evidence (contract §6). This invalidates the incident even if occupancy stays `occupied`; A handles stale/feed-loss invalidation itself. Tune `cue_confirm_s` on annotated footage; a too-short value causes false cues from guests standing briefly.
- **Occupant count [P0]:** reported only when the per-sample count agrees through the hold window; otherwise `null`.
- **Readiness [P0]:** dishes come only from the tabletop polygon, using COCO cup, bowl, bottle, wine glass, fork, knife, spoon. **COCO has no plate class**, so plates may show up as `bowl` or not at all.
  - `needs_clearing`: dishes detected consistently through the 5 s hold.
  - `ready`: requires a venue-calibrated positive readiness rule, usable tabletop visibility and a full hold. Unobstructed visibility plus zero dish detections alone is insufficient; without calibration, return `unknown`.
  - Anything else → readiness `unknown` (`dishes_unsure` or `tabletop_blocked`).
  - **Per-venue guard `readiness_mode`:** `detect` uses the rules above; `off` reports camera-derived readiness `unknown` with reason `readiness_not_assessed` (`null` is also allowed while occupied). **Oshxona is `off`**: the detector check found zero dishes on these tables, so "no dish seen" would wrongly mean `ready`. Punjabi may enable `detect` only after its own calibrated detector assessment [P1]. Keep camera-derived Oshxona readiness off for P0; any future inferred assessment requires a separately agreed calibrated policy. Explicit fixture sessions may supply simulated readiness despite this setting (contract §3), never silently mixed into replay.
- **Monitored tables [P0]:** each venue table has `monitored: true|false`. The worker only reports monitored tables. In replay, the server keeps the others at occupancy `unknown`, reason `not_monitored`. Explicit fixtures can supply simulated facts for any venue table, using the same camera coverage flags. On Oshxona only the front sections nearest the camera are monitored (back tables and the left wall are mostly missed by the detector).
- **Obstruction [P0]:** a non-seated person box covering > 40% of the seating polygon → occupancy `unknown` (`view_blocked`). Box overlap is a heuristic only.
- **Calibration [P0]:** all thresholds are settings, tuned on the chosen clip; no accuracy claims beyond the labeled cases.
- **Vision-model second opinion [OPT] ⚠ needs approval:** on a vacancy transition with readiness `unknown`, send the tabletop crop once to the OpenAI vision model. The result is recorded with provenance `inferred`, never per frame. Pose estimation, custom training and complex tracking stay out of the critical path.
- `reset_underway` is never perceived. `operational_status: clearing_underway` comes from an acknowledged `clear_table` task.

**Freshness and feed health [P0]** (contract §7)
- Each table keeps `state_since_video_s`, `last_reliable_video_s` and `table_rev` (bumped only on a fact change). The session keeps the last new frame (video and wall time), the heartbeat time, the speed and `feed.status`.
- A same-state observation updates `last_reliable_video_s` and evidence only: no `table_rev` bump. It emits `table_evidence_refreshed` **only** when the table has an open incident, candidate or task awaiting an outcome; otherwise nothing.
- **Worker down:** no heartbeat for 10 s → all `unknown`.
- **Frozen:** no new frame for 5 s ÷ speed → all `unknown`.
- **Paused:** states kept, flagged stale; clearing proposals refused.
- **Ended:** all `unknown`; no physical resolution afterwards.
- **Per table:** a table not reliably seen for 15 s of video → `unknown`/`stale`.
- **Session reset:** clean start; old-session commands are rejected.
- Dwell/fact freshness use corrected source time. Heartbeat timeout is 10 s wall time; frozen timeout is 5 / `playback_speed` wall seconds while playing.
- Frame identity is `(session_id, camera_id, segment_id, frame_index)`. Several tables can register separate crops from the same frame in any order. New-frame checks are per table: refreshes need a later frame; resolution needs later frame index and source time than the task baseline in the same segment. Held/repeated imagery is never later proof; compare source timestamps and, where practical, hashes/visual change, not only advancing decoder indices (contract §7).

**Evidence and provenance [P0]**
- Evidence records are session-scoped and carry table, camera, video time, frame index and `source_kind` (`camera_real` / `camera_ai_generated` / `manual_annotation` / `fixture_script`). The server validates and serves the files; the crop URL appears in the snapshot for B's inspector.
- Session `mode` (`replay`/`fixture`) and `footage_kind` are separate from each event's `actor` and `provenance`.

**Operations state [P0]** (contract §8–§10)
- **Parties:** check-in (size, time), then status `waiting` / `seated` / `left`. Creation, status changes and size corrections while a party remains waiting bump `demand_rev`. An unchanged submission leaves the stamp unchanged.
- **Staff:** checked in/out, `available` flag, committed task. `eligible_for_new_task` = checked in, available and not busy. Role eligibility is per task type at assignment. Changes bump `staff_rev`.
- **Guest requests [P1]:** entered by staff, which enables a `guest_check` task.
- **Dispatch hold:** `POST /dispatch/hold`, enforced by the server at assignment. Release never assigns anything by itself.
- **Incidents:** opened by a cue, a table needing attention, or a guest request. Statuses `open` / `invalidated` / `expired` / `closed`; a deadline applies to timed decisions.
- **Decisions:** `POST /decisions` stores C's choice immutably (timed check, ranking, hold, outcome), including `wait`, failed, invalid and late answers, separately from any commit result.
- **Candidates and tasks:** `POST /actions` creates a candidate (`pending`). With an assignee, it also runs the gate and creates the task in the same transaction (the timed path). `POST /candidates/{id}/assign` assigns later. Task statuses: `assigned`, `acknowledged`, `reported_done`, `resolved`, `completed`, `unresolved`. Per-type rules, the duplicate rule and automatic obsolete-cancellation are in contract §9.
- **Ranking:** only valid `status: ok` rankings with current dependencies and all pending candidates become authoritative. New candidates, eligibility changes, dispatch/cancellation and relevant table/demand/staff changes mark it stale. Failed/invalid/late decisions remain records and never replace the last valid list.
- **Owner summary:** `POST /owner/summary` stores C's latest summary; the snapshot shows it with `available` / `insufficient_evidence` / `unavailable`. The table history comes from the event log.
- **Decision freshness:** check `table_rev`, `candidate_rev`, `demand_rev`, `staff_rev` in the transaction. Contextual decisions include every relevant table, including tables that could seat the waiting party if they became available. Target-table-only fallback is restricted to bounded timed checks. Contextual fallback uses one `operational_rev` covering the same changes, including waiting-party size corrections and newly suitable alternatives (contract §10).
- **Verification:**
  - Post pre-assignment verdicts to `POST /candidates/{id}/verification` [P0]; tasks inherit the record. No task is required to verify a candidate.
  - Verdicts bind checked evidence and `table_rev`. A same-state refresh does not invalidate them: checked evidence must remain within 15 source seconds, facts unchanged, candidate/incident valid, and no contradictory/blocked evidence present (contract §9).
  - Independent runtime verdicts and fixture-only harness verdicts have explicit origins; scripted verdicts are displayed as simulated verification, never as an independent model check.
  - `clear_table` needs a `supported` verdict to be assigned; without one it stays held (a labeled fixture verdict exercises the path in tests).
  - The timed `readiness_check` uses the deterministic gate only (deadline, evidence, hold, duplicates, staff).
  - The gate result is never recorded as verification.
- **Continuation:** meaningful candidate/assignment/verifier changes, including C's own writes, schedule one coalesced pass to re-read state and rank remaining work. Deduplicate ranking work by dependency stamps. Dispatch release schedules one assignment reconsideration by event cursor even if the ranking stamps are unchanged. Decision/summary writes and routine refreshes do not schedule ranking (contract §8).
- **Assignment duplicates:** exclude the candidate being assigned from equivalent-work checks (including `can_propose` rechecks and obsolescence); other equivalent pending candidates and active/reported-done tasks still block.
- **Check outcomes:** a staff report completes a readiness check and frees staff. Later `/resolve` or `/unresolve` updates `physical_outcome` only, keeping task status `completed`; fixture outcomes remain labeled simulated.
- **Idempotency:** every write carries a `session_id` and `command_id`; proposals also have a `proposal_id`.
- Model calls never run inside a transaction.

**Transport [P0].** **HTTP polling first:** B polls `GET /state` (500 ms default) and C polls `GET /events` by session cursor (250 ms default). Clients drop old-session or older-revision snapshots; an old-session cursor returns `409`. A WebSocket with the same snapshot shape is [OPT], added only if measured delay misses the 3-second target. No other messaging infrastructure.

**Speed target [P0].** C measures departure → actionable staff task against a 3-second goal. A's budget is cue confirmation (~1 s) plus commit (< 50 ms). Record UTC wall times for departure start in playback, frame-read, detection, cue, commit and UI render. The 3 s response target and 20 s incident TTL are separate: valid assignment at 4 s still fails the speed target.

**Venues and layout [P0].**
- **Selected demo: one venue, one camera, two independent replays.** Both clips use `venue_oshxona`. `POST /sessions` takes `venue_id` and, for replay mode, a required `replay_id`; everything belongs to that session. Starting the other clip creates a fresh session even though the venue is unchanged. Punjabi is a possible future venue outside this demo. Snapshots and events carry `venue_id`; `GET /venue` returns the current session's layout (B's single-venue adapter). Cost for A: about 30 minutes now. Each further restaurant is configuration only (see *One codebase, many restaurants*).
- **Oshxona specifics:**
  - the long pushed-together tables are split into named **table sections** with non-overlapping seating polygons;
  - capacities are chosen for the demo (two 2-tops, two 4-tops for F1);
  - permanent tabletop items are listed as `fixed_items`;
  - R1b (`202702`) runs at approximately source-time 1× to EOF; R1 (`202812`) needs `time_scale` ≈1.40 (manual clock calibration; retain as an estimate) and exclusive `usable_until_s: 24.25` (repeat starts at 24.283 s);
  - `readiness_mode: off`, and only the front table sections `monitored`.
- One layout file per venue with:
  - stable table IDs, labels and capacities;
  - furniture `asset_id`s, kept separate from table IDs;
  - centre positions, sizes and rotations;
  - the entrance entity;
  - the camera's frame size, selectable `replays` (one clip per replay), `time_scale`, `ignore_polygons` and `readiness_mode`;
  - seating and tabletop polygons, `fixed_items`, and `monitored` per table.
- Conventions: metres, Y-up, XZ floor, origin at the back-left, rotation counter-clockwise from above.

## Timeboxed implementation sequence

**Environment:** **Python 3.12** in the project's `.venv`, managed with **uv** (`uv venv` + `uv pip install ultralytics`, which pulls in PyTorch and OpenCV). Smoke test: video decoding, `yolo26s` on `mps` and on `cpu`. Don't spend more than 30 minutes on the environment.

| Time | Part A delivers | Tag |
|---|---|---|
| Before 10:00 | Select both Oshxona clips as independent runs; draw the front-section zones on real frames; validate the ≈1.40 source-time mapping and 24.25 s cutoff | P0 |
| 10:00–10:20 | Review/freeze merged contract v0.8 and ownership | P0 |
| 10:20–11:00 | Sessions, `POST /observations` (incl. `likely_departure` → incident), reducer, `GET /venue`, `GET /state` (polled), `GET /events`, fixture player for F0, F1 and T1 world inputs. **No computer vision yet.** | P0 |
| 11:00 | **Milestone:** B and C consume F1 through the real API | P0 |
| 11:00–12:15 | Commands: host parties, staff/availability, dispatch hold, `POST /decisions`, `POST /actions` (candidate + optional atomic assign), candidate assign, ack/report/resolve, owner summary; incident deadlines; transaction wrapper calling C's policy; duplicate and obsolete rules; F1, F1b and T1 harness with agent stub | P0 |
| 12:15–13:30 | Stabiliser + its tests (incl. the departure cue); detector adapter (overlay and fixed-item masking); worker with heartbeat, refreshes, cues and evidence registration (single segment); both independent Oshxona replays (R1 and R1b) | P0 |
| 13:30–14:15 | Feed health (worker down, frozen, paused, ended) and per-table stale; evidence frame-index rule; resolution with labeled fixture evidence; real outcomes only with qualifying new footage | P0 |
| 14:15–15:00 | Validate occupancy thresholds on the clip and cue rules on fixtures; top negative tests (contract §13, items 1–9); per-stage latency timings with C | P0 |
| 15:00 | **Feature freeze** | — |
| By 16:30 | **Submission** | — |
| after | Guest requests; optional multi-segment playback; future Punjabi venue; load proof, `agent/status`, re-propose of unresolved work, WebSocket, vision second opinion | P1/OPT |

**Cut order if late:** future Punjabi venue → multi-segment playback → guest requests → vision second opinion → `agent/status` → dependency-stamp complexity (bounded checks: target-table fallback; contextual decisions: `operational_rev`) → per-table occupant count (send `null`). Never cut: the fixture path, the departure cue and incident deadline, decision records, dispatch hold, transactional assignment, unknown handling, or evidence-based resolution with explicit simulated/observed provenance.

## Testing Decisions

**A good test** drives a public interface (stabiliser inputs and outputs, or HTTP requests and responses) and asserts on behaviour visible there: snapshots, events, response codes. Tests use explicit source timestamps and an injected wall clock for deadlines/latency, and never sleep; they need no GPU or video file. Locally, run only tests for changed files; the full suite runs on CI.

**Seams**
1. **Primary: the state service HTTP API.**
   - T1 (timed readiness, on labeled fixture cues because no supported complete-table departure was established): cue → incident → assigned check before the deadline; `wait`; expired; invalidated; outcome.
   - F1 and F1b end to end with the same clearing candidates. `tbl_03` is vacant in both and changes only from unknown readiness to ready. The harness stores the expected rankings and outcomes, and an agent stub posts C's writes.
   - O1: an owner summary stored and shown, including `insufficient_evidence`.
   - Fixture F0 as the perception regression.
   - The negative cases in contract §13, most consequential first: concurrent assignment, hold (release creates nothing), expired or invalidated incident, stale vs unrelated revision, obsolete candidate, duplicate after `reported_done`, `wait`/failed decisions creating no work, missing verification, invalid resolution evidence, same-state refresh, frozen/ended feed, old session, idempotent retries.
2. **Stabiliser (pure module).**
   - Walk-by, brief stand-up, a lingering moving waiter.
   - Departure cue: fires about 1 s after all guests leave; not for partial departures or brief stand-ups; explicit invalidation when a guest returns or visibility is lost, even without a stabilized occupancy change.
   - Seated-but-occluded becomes `unknown`.
   - Dishes consistent → `needs_clearing`; calibrated positive readiness rule → `ready`; zero detections alone or partial visibility → `unknown`.
   - With `readiness_mode: off`, a vacant table with no dishes seen stays readiness `unknown` (`readiness_not_assessed`), never `ready`.
   - Count reported vs `null`.
   - The refresh marker fires only when confident.
3. **Policy functions:** owned and unit-tested by C. A's API tests cover that they're **called inside the transaction** and that their codes are surfaced.
4. **Real-footage run R1 (manual)** on clip 202812:
   - the foreground table is already occupied at 0 s and gains seated guests over roughly 1–13 s file time. After the initial 5 s source hold, keep it occupied; an initial unknown → occupied label is initialization, not proof of a new seating transition. Assert a count change only with stable table-specific counts; otherwise retain `null` and report that limitation;
   - no complete-table `likely_departure` cue fires for the occupied foreground table;
   - camera-derived readiness stays `unknown` (or `null` while occupied); unmonitored tables remain in layout/snapshot as `unknown` / `not_monitored`;
   - **R1b [P0], clip 202702:** start a separate session with `replay_id: oshxona_202702`, play to EOF at approximately source-time 1×, verify foreground occupied-table stability and that passers-by do not cause spurious vacancy/occupancy changes. Do not require an empty → occupied transition. Never inherit R1 evidence, tasks or staff check-ins.
   A physical resolution isn't expected from these clips.
5. **Run isolation and timing tests (API + worker):**
   - R1 and R1b keep the same venue/camera/table IDs but have different session IDs and the selected `replay_id` in their snapshots;
   - switching/restarting a clip resets runtime state and timers; old-session observations, decisions, verification and outcomes are rejected; late snapshots are dropped;
   - a session only sees its own venue's tables;
   - [P1] a segment change restarts the hold timers;
   - [P1] evidence from before a segment break can't resolve a later task;
   - measure `time_scale` against the clip clock; at speed 1.0 verify 5 source seconds takes 5 wall seconds, independent of file speed; measure UI latency only with wall timestamps.
6. **Focused integration regressions:** assign an existing candidate without self-duplication, preserve fresh verdicts across same-state refresh, invalidate on contradiction/expiry, accept multiple table crops per frame, continue after own writes, preserve the last valid ranking, and reconsider assignment once after dispatch release. Reject stale contextual decisions when an alternative becomes ready or a waiting party's size changes. Reject fixture facts in replay and keep staff free when a completed check receives a physical outcome. Parse and check §11 JSON examples against the layout and fixture. These are planned checks, not executed application tests.

Connected-model runs (real agent reasoning) are separate from these deterministic checks. **Prior art:** none in this workspace. The reference repo tests pure occupancy logic with fake detections and timestamps, and its API with FastAPI's test client.

## Out of Scope

Perceived `reset_underway` and staff-versus-guest recognition; face recognition or visual staff identity; automatic gesture detection [OPT at most]; live camera; more than one camera per venue, and runs that mix venues; reading the on-screen clock by OCR; kitchen feed; exact dish or order tracking; POS; layout editor; production phone delivery; message brokers; pose estimation and custom model training; accuracy claims beyond labeled cases; proposal, ranking and verification logic (Part C); 3D rendering and input screens (Part B).

## Further Notes

- **Still open:**
  - **footage rights**: the clips look like reposted third-party CCTV with identifiable people, so confirm we may use them, and don't send crops to an outside model without that;
  - hackathon reuse/preparation rules;
  - the integration lead;
  - who drives hold/release and the host and guest inputs during the live demo (B's UI or the fixture);
  - **a clip where guests leave a front table**, if the team wants the early cue on real footage (otherwise T1 stays on fixture cues).
- **Team approvals needed:** contract §14 (19 items). Item 1, using the merged contract as the only contract, comes first.
- **Camera-derived readiness on Oshxona stays `unknown` (or unassessed `null` while occupied), with `readiness_mode: off`; fixture sessions may supply labeled simulated readiness:** the detector found zero dishes, and the tables always carry baskets, teapots and condiments. That's honest and allowed. Any future venue, including Punjabi, needs readiness calibration before positive readiness claims (P1).
- **Detector speed:** about 56 ms per sample on the M5 GPU (`mps`), so 4 samples/s leaves plenty of headroom. Ultralytics auto-installs `lap` for tracking.
- **Evidence limits:** R1 shows an occupied table receiving more guests; a numeric count change still needs detector validation; T1 uses simulated departure cues; F1/F1b use simulated conditions and separately scored actual model decisions; physical clearing outcomes remain simulated unless qualifying footage is supplied. O1 labels the evidence source of its summary. Do not tune dish/departure detection on clips without a qualifying clearing or complete-table departure sequence.
- **Workload:** Part A is the heaviest stream. If the real-footage run fails by 13:30, keep the operational demo on clearly labeled fixtures with real agent reasoning, and present perception through F0 and the stabiliser tests.
- **Hardware:** Apple M5, 16 GB, demo on this laptop; Python 3.12 via uv; `cpu` fallback setting.
