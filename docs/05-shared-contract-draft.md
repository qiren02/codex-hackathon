# FloorMind shared contract — DRAFT v0.8 (merged)

**Status:** Draft for team review. **v0.5 merges the two contracts that existed:** Part A's v0.4 and the team fork "v0.2" used by the Part B and C specs. **This file replaces both.** Contract freeze target is 10:20. All three parts consume fixture F1 by 11:00. Feature freeze is at 15:00 and submission is due at 16:30.

**Review status:** v0.7 addresses the applicable integration findings from `Qiren-spec-review2`. This is still a draft: the review attachment does not establish all-team approval. A local manual footage check on 5 December 2026 confirms an already occupied foreground table gains guests and corrects the replay calibration (§4, §12); detector metrics were not re-run. Open decisions remain in §14.

**Current demo decision (v0.8):** two Oshxona clips, **two independent replay sessions** using the same venue/camera/layout. R1 = `202812`; R1b = `202702`. Punjabi is outside the selected demo; no concatenation or state carry-over. This demo choice is user-confirmed; other pending contract decisions remain in §14.

**Version history:**
- v0.2: applied the consolidated review (`Qiren-spec-review1`).
- v0.3: two venues, one camera each.
- v0.4: one clip for the P0 demo; one codebase for every restaurant.
- v0.5: adds the team fork's **early departure cue, incident deadlines, decision records (including `wait`), candidates separate from tasks, owner summary, HTTP polling first, the ready-alternative case and its route names**. Part A's extras are kept: staff availability, two venues, feed health, clip handling.
- v0.6: detector check results. P0 clip is `202812`; per-venue `readiness_mode` (Oshxona `off`); per-table `monitored`; reasons `readiness_not_assessed` and `not_monitored`; **no supported complete table departure in these clips**, so T1 runs on fixture cues.

- v0.7: candidate-scoped verification, explicit cue invalidation, safe dependency/ranking rules, frame/time semantics, separate physical outcomes, and executable JSON examples.

- v0.8: both Oshxona clips are P0 as separate runs; explicit replay selection and clean session isolation replace the second-clip-as-segment plan.

**Implementation owner:** Part A (state service). **Policy owner:** Part C (the rules A executes). **Changes after freeze:** go through the integration lead.
**Related:** [Part A spec](04-part-a-perception-spec.md) · [Part B spec](semantic-twin-spec.md) · [Part B build plan](semantic-twin-build-plan.md) · [Part C spec](06-part-c-operations-intelligence-spec.md) · [implementation handoff](01-agent-handoff.md)

Tags: **[P0]** needed for the demo · **[P1]** target capability · **[OPT]** only if time allows. **⚠ APPROVE** marks a decision that needs team sign-off (summary in §14).

---

## 1. Overview and ownership

```
Video clip ─> Perception worker (A) ─┐  POST /observations (cues, table facts, heartbeat), /evidence
Fixture player (test harness) ───────┤  same write routes as real inputs
Host / staff / operator UI (B) ──────┤  POST /host/parties, /staff/*, /dispatch/hold, /guest-requests
Agent (C) ───────────────────────────┘  POST /decisions, /actions, /candidates/{id}/assign, /owner/summary …
                                     v
                 State service (A): FastAPI + SQLite, the ONLY writer
                 runs C's policy inside each write transaction
                                     │
        GET /state (poll) ───────────┼──> B (one adapter, complete snapshots)
        GET /events?after=N ─────────┴──> C (ordered, session-scoped cursor)
```

| Part | Owns | Never does |
|---|---|---|
| **A** | perception worker (incl. early cue), stabiliser, evidence storage, state service, the transaction that runs C's policy, snapshot and event APIs, fixture player | invent work, rank, choose assignees, write the owner summary |
| **B** | 3D scene, the snapshot adapter, queue and task display, inspector, host, staff and operator input screens, owner summary display | compute priorities or eligibility, create table IDs, auto-dispatch on release |
| **C** | model decisions (timed check and ranking), candidates, outcome decisions, owner summary, **deterministic policy functions + their tests**, evaluation | write to SQLite directly, call models inside a transaction |
| **All** | this contract, the venue layout files, fixtures, the acceptance harness | change shapes silently |

**Policy handoff [P0] ⚠ APPROVE:** C delivers the policy as plain Python functions (e.g. `can_propose`, `can_assign`, `can_resolve`) returning `ok` or a list of rejection codes. A imports them and calls them inside the transaction. The §9 rules are the agreed starting content.

---

## 2. IDs [P0]

| ID | Format | Created by |
|---|---|---|
| venue | `venue_oshxona` (main), `venue_punjabi` (second) | one layout file per venue |
| camera / table / entrance | `cam_oshxona_1`, `tbl_01`, `ent_main` | that venue's layout file; table IDs are unique **within a venue** |
| furniture asset | `asset_table_2top`, `asset_table_4top` | layout file (reusable model, **separate** from table IDs) |
| session | `ses_<UTC yyyymmddThhmmss>_<4 hex>` | server, `POST /sessions` |
| event | `evt_<16 hex>` | server |
| cursor | integer, +1 per stored event | server |
| revision | integer per session, +1 per committed change | server |
| evidence | `evd_<16 hex>` | perception worker / fixture player, registered with the server |
| observation | `obs_<16 hex>` (content-based) | worker; used for cue idempotency |
| **incident** | `inc_<NN>` per session | server, when a cue arrives (`likely_departure`), a table starts needing attention (`table_attention`), or a guest request is entered (`guest_request`) |
| **decision** | `dec_<anything unique>` | C; immutable |
| **candidate** | `cnd_<NN>` per session | server, when C proposes work (before ranking or assignment) |
| **task** | `tsk_<NN>` per session | server, when a candidate is **assigned** |
| party | `pty_<NN>` per session | server, on host check-in |
| guest request | `grq_<NN>` per session | server |
| command | `cmd_<anything unique>` | caller; the idempotency key on every write |
| staff | `stf_<slug>` | check-in |

**How they relate:** incident (something on the floor) → decisions (C's choices about it, including `wait`) → candidate (proposed work, can be ranked or held) → task (committed work with an assignee). A decision or hold stays inspectable even when no candidate or task is created. B uses candidate, task and table IDs separately.

---

## 3. Labels: mode, source, provenance [P0]

- **Session `mode`:** `replay` (recorded clip) | `fixture` (scripted inputs).
- **Session `footage_kind`:** `real` | `ai_generated` | `none`. The chosen clips are **real CCTV footage**, not generated. ⚠ B's spec says "generated clip", so please correct it.
- **Every event's `actor`:** `perception` | `host` | `staff` | `operator` | `agent` | `verifier` | `system` | `fixture`.
- **Every fact's `provenance`:** `observed` | `inferred` | `external` | `simulation`.

| Input | actor | provenance |
|---|---|---|
| detector on real footage | perception | observed |
| detector on AI-generated footage | perception | simulation (evidence `source_kind: camera_ai_generated`) |
| hand-annotated observation | fixture | simulation (`source_kind: manual_annotation`) |
| scripted fixture observation | fixture | simulation (`source_kind: fixture_script`) |
| host / staff / operator entry | host / staff / operator | external |
| agent decision, candidate, ranking, owner summary | agent | inferred |
| verifier verdict | verifier | inferred |
| server-derived (timeouts, expiries, cancellations) | system | inferred |

Simulated or manual observations are **never** shown as real perception. `readiness_mode: off` and `monitored` govern camera-derived facts. In `mode: fixture`, T1/F1/F1b may submit simulated occupancy and readiness for any table in the venue through the normal observation route with actor `fixture`, provenance `simulation`, and evidence `source_kind: fixture_script`. The table's `monitored` flag still describes its coverage by the real camera. These facts and their outcomes remain labeled simulated. For P0, replay sessions reject simulated observations and test-harness verdicts (`simulation_not_allowed`); use a separate fixture session. No mixed observed/simulated replay policy is approved.

---

## 4. Venue layout files [P0]

**Selected demo: one Oshxona venue/camera, two separate runs; one codebase.** Each venue is configuration in its own file, `venues/<venue_id>.json`. A session watches exactly **one** venue: `POST /sessions` names it, and everything in that session belongs to it. Switching restaurant **or switching/restarting a clip at the same restaurant** means starting a new session. Punjabi support is deferred outside the selected demo. `GET /venue` returns the **current session's** layout, which keeps B's single-venue adapter working.

| Venue | Camera | Clips | Priority |
|---|---|---|---|
| `venue_oshxona` (Uzbek) | `cam_oshxona_1`, "OSHXONA ZAL 1" | P0 R1: `VID_20261204_202812.mp4` (26.650 s, sped up ≈1.40×, exclusive cutoff 24.25 s before a repeat at 24.283 s): additional guests sit at an already occupied foreground table; not a vacant → occupied transition. P0 R1b: `202702` (43.717 s, approximately real time, occupied-table stability) runs in its own new session. | **P0** |
| `venue_punjabi` | `cam_punjabi_1` | `VID_20261204_202418.mp4` (14.850 s; source speed uncalibrated) | outside selected demo |

**Replay selection and clocks [P0]:**
- Each `camera.replays[]` entry configures one clip. `POST /sessions` in replay mode requires its `replay_id`; reject unknown or wrong-venue IDs with `422 unknown_replay`. P0 never concatenates entries. Fixture sessions omit `replay_id`; snapshots expose it as `null`.
- Each replay starts at source-relative `video_time_s: 0` with `segment_start_video_s: 0` and session-local `segment_id: seg_1`. The source CCTV clock can differ between runs, but its six-minute gap never advances another run’s timers. Starting either replay generates a fresh session and clears runtime state, staff check-ins, parties, tasks, rankings and evidence bindings. Static venue/layout IDs remain stable.
- `file_time_s` is the decoded file presentation timestamp; `usable_until_s` is in this clock.
- Corrected source time: `video_time_s = segment_start_video_s + file_time_s × time_scale`. `time_scale` corrects footage already sped up before ingestion; it is not the replay speed.
- `playback_speed` is corrected-source seconds per wall-clock second. Default 1.0 means real-source-time replay; schedule file playback at `playback_speed / time_scale` file seconds per wall second (about 0.714 for Oshxona at 1.40). A 5 s source-time dwell then takes 5 s wall time at default speed.
- UTC wall timestamps (`received_at`, `committed_at`, UI `rendered_at`) measure latency and deadlines. Never subtract source/file timestamps from wall timestamps. Capture `cue_started_at` when the departure starts in playback; measure the 3 s end-to-end target from that wall timestamp to UI render.
- `usable_until_s` is an exclusive file-time cutoff. For Oshxona use 24.25 s; sequential decoding identifies the repeat at frame 729 (24.283 s), when 12:35:50 jumps back to 12:35:16. Do not use the earlier 25.7 s estimate.
- P0 rejects an unexpected segment change: select the other clip through a new session. Optional multi-segment playback remains deferred [P1]. Evidence/verdicts/tasks from another session can never establish an outcome in the new run.

**Overlays** (the on-screen clock, "OSHXONA ZAL 1", black borders) are masked with `ignore_polygons`. **Permanent tabletop items** (bread baskets, teapots, condiment holders) are `fixed_items` and excluded from dish detection.

**Detector limits, as configuration [P0]:**
- `camera.readiness_mode`: `detect` (dish rules apply) or `off` (camera-derived readiness `unknown`, reason `readiness_not_assessed`; `null` is also allowed while occupied). **Oshxona is `off`**: the detector found zero dishes in both clips, so "no dish seen" can't mean `ready`. Punjabi may enable `detect` only after venue-specific calibration [P1]. An unobstructed tabletop with zero detections is not sufficient proof of `ready`; without a calibrated positive readiness rule, keep it `unknown`.
- `tables[].monitored`: `true` or `false`. Unmonitored tables stay in the layout and, in replay mode, in the snapshot with occupancy `unknown` and reason `not_monitored`. The worker never reports them. On Oshxona only the front sections nearest the camera are monitored, because back and left-wall guests are mostly missed.

**Conventions ⚠ APPROVE (B to confirm):**
- Metres, right-handed, **Y up**, floor plane XZ.
- Origin at the room's back-left corner as seen from the camera; +X right, +Z toward the camera.
- `position` is the table centre.
- `rotation_deg` turns around +Y, counter-clockwise viewed from above; at 0° the `w` side runs along X.
- Camera polygons are in original-frame pixels with the origin at the top-left. If the decoded size differs, the worker scales them once at start-up.

```json
{
  "venue_id": "venue_oshxona", "name": "Oshxona (Uzbek)", "version": 5,
  "units": "m", "up_axis": "y",
  "room": { "width": 6.0, "depth": 12.0 },
  "entrance": { "entity_id": "ent_main", "position": { "x": 1.5, "z": 0.5 } },
  "camera": { "camera_id": "cam_oshxona_1", "frame_width": 1272, "frame_height": 720, "footage_kind": "real",
              "ignore_polygons": [[[0,40],[370,40],[370,75],[0,75]], [[915,640],[1130,640],[1130,670],[915,670]]],
              "readiness_mode": "off",
              "replays": [ { "replay_id": "oshxona_202812", "segment_id": "seg_1", "clip": "clips/VID_20261204_202812.mp4",
                             "time_scale": 1.40, "usable_until_s": 24.25, "source_clock_start": "2026-09-21T12:35:16" },
                           { "replay_id": "oshxona_202702", "segment_id": "seg_1", "clip": "clips/VID_20261204_202702.mp4",
                             "time_scale": 1.0, "usable_until_s": null, "source_clock_start": "2026-09-21T12:29:16" } ] },
  "tables": [
    { "table_id": "tbl_01", "label": "T1", "capacity": 2, "asset_id": "asset_table_2top", "monitored": false,
      "position": { "x": 1.4, "z": 6.0 }, "size": { "w": 0.8, "d": 0.8 }, "rotation_deg": 0,
      "region": { "seating_polygon": [[40,340],[250,340],[250,580],[40,580]],
                  "tabletop_polygon": [[100,390],[200,390],[200,520],[100,520]], "fixed_items": [] } },
    { "table_id": "tbl_02", "label": "T2", "capacity": 4, "asset_id": "asset_table_4top", "monitored": true,
      "position": { "x": 3.0, "z": 2.5 }, "size": { "w": 1.2, "d": 0.8 }, "rotation_deg": 0,
      "region": { "seating_polygon":  [[300,330],[860,330],[900,700],[280,700]],
                  "tabletop_polygon": [[440,340],[700,340],[720,620],[460,620]],
                  "fixed_items": [[[520,420],[580,420],[580,470],[520,470]]] } },
    { "table_id": "tbl_03", "label": "T3", "capacity": 4, "asset_id": "asset_table_4top", "monitored": false,
      "position": { "x": 3.2, "z": 9.0 }, "size": { "w": 1.2, "d": 0.8 }, "rotation_deg": 0,
      "region": { "seating_polygon": [[400,170],[720,170],[720,315],[400,315]],
                  "tabletop_polygon": [[460,205],[650,205],[650,290],[460,290]], "fixed_items": [] } },
    { "table_id": "tbl_04", "label": "T4", "capacity": 2, "asset_id": "asset_table_2top", "monitored": false,
      "position": { "x": 4.8, "z": 6.0 }, "size": { "w": 0.8, "d": 0.8 }, "rotation_deg": 0,
      "region": { "seating_polygon": [[940,360],[1210,360],[1210,600],[940,600]],
                  "tabletop_polygon": [[1000,425],[1150,425],[1150,550],[1000,550]], "fixed_items": [] } }
  ],
  "staff_roles": ["server"]
}
```

`usable_until_s: null` means play to EOF; the `202702` file duration is approximately 43.717 s. Keep `readiness_mode: off` and the same reviewed layout/monitoring policy for both replays.

All coordinates are **placeholders** until zones are drawn on real frames; `time_scale ≈1.40` is a manual whole-second clock calibration (file times 0/4/8/12/16/20/24 s show seconds 16/22/27/33/38/44/50 of minute 12:35). The 24.25 s cutoff conservatively excludes the confirmed 24.283 s repeat. Source-clock date is 21 September 2026, not the December filename date. See Part A’s manual footage check for method/limits. Oshxona's long pushed-together tables are split into named **table sections** with non-overlapping seating polygons, and capacities are set for the demo. B renders from `table_id` + `asset_id` and never creates table IDs.

---

## 5. Table facts and projection [P0]

The worker reports **two facts**. The server derives the 4-state label.

| Field | Values |
|---|---|
| `occupancy` | `occupied` \| `vacant` \| `unknown` |
| `occupant_count` | integer when reliably supported, else `null` (`0` = confirmed nobody, which is different from `null`) |
| `readiness` | `ready` \| `needs_clearing` \| `unknown` \| `null` (not assessed while occupied) |

| occupancy | readiness | → `perception_state` |
|---|---|---|
| occupied | null or unknown (assessment off) | `occupied` |
| vacant | needs_clearing | `needs_clearing` |
| vacant | ready | `ready` |
| vacant | unknown | `unknown` (vacant, dishes uncertain) |
| unknown | any | `unknown` |

`reset_underway` is **not** perceived. `operational_status: clearing_underway` comes from an acknowledged `clear_table` task. C's model may also judge "reset underway" from the evidence crop for its own decision (inferred, not a table fact).

**Reasons:** `seated_person_5s`, `no_seated_person_10s`, `dishes_detected`, `tabletop_clear`, `dishes_unsure`, `tabletop_blocked`, `view_blocked`, `feed_frozen`, `feed_ended`, `worker_down`, `stale`, `view_cleared`, `readiness_not_assessed` (venue `readiness_mode: off`), `not_monitored` (table outside the reliable camera area).

---

## 6. Early departure cue [P0] (new in v0.5)

C's **timed path** starts from a cue that fires **before** the 10 s "vacant" rule completes.

- **When the worker sends it:** a table is `occupied`, all reliably tracked seated guests have left its seating area, and no seated guest remains for `cue_confirm_s` of source video time (default **1.0 s**, several samples). Visibility must be usable. A partial departure may update the count but never opens a complete `likely_departure` cue or implies vacancy; an uncertain remaining count produces no cue.
- **Payload:** `POST /observations` with `kind: likely_departure` and `{ observation_id, table_id, video_time_s, cue_started_at, evidence_id, visibility, confidence, detections }`. Use `visibility: usable`, a UTC wall `cue_started_at`, and the registered evidence ID for the same table and source time. Observed replay requires `detections: {complete_departure: true, seated_remaining: 0}` with a boolean `true` and integer `0`. Scripted fixture cues may omit those flags. Explicitly incomplete or uncertain detections are rejected in either mode.
- **What the server does:**
  - opens an **incident** (`inc_NN`, status `open`);
  - attaches a wall-clock **deadline** `expires_at = received_at + cue_ttl_s` (default 20 s ⚠ APPROVE);
  - emits `likely_departure`.
  - **The stabilised table facts don't change.** The `likely_departure` event provides `observation_id`, `incident_id`, `cue_started_at`, `received_at` and `expires_at` for consumers. The `task_assigned` event provides the event commit timestamp and an `assigned_at` UTC timestamp for the task. B records when the staff UI first presents the actionable task.
  - A retry with the same `observation_id` returns the same incident.
- **Invalidation command:** the worker posts `POST /observations` with `kind: likely_departure_invalidated`, a new `observation_id`, `invalidates_observation_id` (the original cue), `table_id`, `video_time_s`, `reason: guest_returned|view_blocked`, and `evidence_id` for the returning guest or blocked view. A resolves the original cue to its incident and invalidates it even if stabilized occupancy remains `occupied`. A repeated invalidation is idempotent; a wrong-table/session cue reference is rejected. A also invalidates open cues on stale/feed-loss conditions without waiting for a worker command. All emit `likely_departure_invalidated` with the original cue and incident IDs. If vacancy is confirmed, the incident stays open and links the state event, but later contradictory occupancy or lost evidence still invalidates it.
- **Expiry:** at or after `expires_at`, the incident's timed decision can no longer commit (`expired`). The server checks the deadline again after assignment policy runs and as it prepares to persist the assignment. The server emits `incident_expired`.
- **Speed target:** C measures against a **3-second** goal from the moment people leave to an actionable task in the staff UI. A's share is the cue confirmation (≈1 s) plus the commit (< 50 ms). To make it, the worker samples **4×/s** during cue watch, C polls events every **250 ms**, and B polls state every **500 ms**. All are settings, measured on the day. The 3 s performance target is separate from the 20 s validity TTL: a task delivered at 4 s may be valid but fails the speed target. Record both results. Observation events retain worker-supplied `timings` with `frame_read_at` and `detection_completed_at`, plus `cue_created_at` for a departure cue when supplied.

---

## 7. Freshness and feed health [P0]

Per table: `state_since_video_s`, `last_reliable_video_s`, `table_rev` (bumped **only** when occupancy or readiness changes), `evidence_id`.
Per session: `feed.status`, `feed.last_new_frame_video_s`, `feed.last_new_frame_at`, `feed.worker_heartbeat_at`, `feed.playback_speed`.

`state_since_video_s` is the source time of the latest change to occupancy or readiness. A same-state refresh leaves it unchanged.

**Same-state refresh:** the worker re-sends a confident reading about every 5 s of video time.
- If the facts are unchanged, the server updates `last_reliable_video_s` and `evidence_id`; there's no `table_rev` bump.
- It emits **`table_evidence_refreshed` only when that table has an open incident, candidate or task awaiting an outcome**, so C can use the new evidence (e.g. to resolve). Otherwise it emits nothing, so the agent isn't re-triggered.
- A refresh event carries the evidence reference and a `table` projection with the current facts and reliability time. For historical coverage, use the reliability timestamps supported by the event stream and count intervals beyond the freshness window as unknown. Routine refreshes may update the current snapshot without adding a historical event.
- Late observations never overwrite newer facts. After a feed failure, a recovering table reading must come from a frame later than the last frame at invalidation. For a table that ages out while the feed is playing, the frame that triggered staleness can itself carry a new reliable reading.

| Situation | Detected by | `feed.status` | Effect |
|---|---|---|---|
| normal | heartbeats + new frames | `playing` | — |
| worker crashed | no heartbeat for 10 s (wall) | `worker_down` | all tables → `unknown` (`worker_down`); open cues invalidated |
| frozen video | heartbeats, but no new frame for 5 s ÷ speed | `frozen` | all → `unknown` (`feed_frozen`) |
| paused | `playback: paused` | `paused` | states kept, flagged `stale`; no new cues or clearing proposals |
| clip ended | `playback: ended` | `ended` | all → `unknown` (`feed_ended`); no physical resolution afterwards |
| one table not reliably seen | `video_time − last_reliable_video_s > 15 s` | `playing` | that table → `unknown` (`stale`) |
| session reset | `POST /sessions` | new session | everything `unknown`; old-session writes → `409 wrong_session` |
| unexpected segment change in P0 | heartbeat `segment_id` changes | unchanged | reject; start another clip through `POST /sessions` |

- The heartbeat proves the **process** is alive; only **new frames** prove the view is fresh. A heartbeat with stalled video time refreshes nothing.
- Dwell and the 15 s freshness limit use corrected source time. Worker heartbeat timeout uses 10 s wall time without speed scaling. Frozen-feed timeout is `5 / playback_speed` wall seconds while playing (§4).
- Frame identity is `(session_id, camera_id, segment_id, frame_index)`. Several tables may register distinct crops from the same physical frame, in any registration order. Do not require globally increasing indices across evidence records.
- For a particular table, a refresh requires a frame later than its last accepted frame in the same camera/segment; resolution requires distinct later evidence than the task's baseline, with strictly later frame index and source time. Duplicate/held images cannot refresh or resolve. Cross-segment evidence cannot resolve the old segment's work.
- An advancing decoder index alone is not proof of changing footage. Compare source timestamps and, where practical, frame hashes/visual change; repeated decoded images or suspected frozen footage must not count as new physical evidence.

---

## 8. Write commands

**Common rules [P0]:**
- Every write carries `session_id` and `command_id`, except session creation omits `session_id`. Observation and evidence commands additionally carry `actor` and `provenance`, validated against the session mode (§3).
- An old or unknown `session_id` → `409 { "error": "wrong_session", "current_session_id": "…" }`.
- A repeated `command_id` returns the **original response** and changes nothing.
- Every response, including a rejection, includes `revision`. `POST /sessions` derives `footage_kind` from the venue for replay and uses `none` for fixture sessions.
- Rejections → `422 { "error": "rejected", "reasons": [...] }`, stored as events.

### 8.1 Session and perception (A)

| Command | Body | Notes |
|---|---|---|
| `POST /sessions` | `{ command_id, venue_id, mode, replay_id?, label, initial_dispatch_hold: bool }` | No session_id needed. Replay requires a configured `replay_id`; fixture omits it. Loads that venue and selected clip; everything starts `unknown`; the previous session closes. |
| `POST /evidence` | `{ evidence_id, table_id, camera_id, segment_id, video_time_s, frame_index, source_kind, files: { frame, crop } }` | Checks local files, frame identity and table binding (§7). Multiple table crops may share one frame; registration alone never refreshes a fact. |
| `POST /observations` `kind: likely_departure` | see §6 | opens an incident with a deadline |
| `POST /observations` `kind: likely_departure_invalidated` | see §6 | invalidates the referenced cue even without a fact change |
| `POST /observations` `kind: table_observation` | `{ table_id, occupancy, occupant_count, readiness, reason, confidence, video_time_s, frame_index?, evidence_id?, detections, timings }` | A change → `table_state_changed` (content-based event ID). The same facts → refresh (§7). The server ignores known repeated frames even when a reading has no evidence attachment. |
| `POST /observations` `kind: heartbeat` | `{ video_time_s, segment_id, frame_index, playback, playback_speed, frame_hash?, frame_sha256? }` | Feed health only; no event unless the status changes. Optional hashes let the server identify repeated imagery. |

### 8.2 Host, staff, operator (B's screens or the fixture)

| Command | Body | Event |
|---|---|---|
| `POST /host/parties` [P0] | `{ party_id?, size, status: waiting\|seated\|left, table_id?, source }` | Creates (no `party_id`) or updates a party; emits `waiting_party_changed` on a change. Bumps `demand_rev` as defined in §10 |
| `POST /staff/checkins` [P0] | `{ staff_id, name, role, status: in\|out }` | `staff_checked_in` / `staff_checked_out` (out refused while committed) |
| `POST /staff/{id}/availability` [P0] | `{ available: bool, note? }` | `staff_availability_changed` (needed for B's "server becomes free" demo step) |
| `POST /dispatch/hold` [P0] | `{ hold: bool, reason }` | `dispatch_hold_changed`. **Release never assigns anything by itself**: C re-evaluates and commits through the gate. |
| `POST /guest-requests` [P1] ⚠ APPROVE | `{ table_id, entered_by_staff_id, note }` | `guest_request_created`; opens an incident |

### 8.3 Agent (C)

| Command | Body | Result |
|---|---|---|
| `POST /decisions` [P0] | `{ decision_id, kind: timed_check\|ranking\|hold\|outcome, incident_id?, candidate_ids?, items?, choice, model_output, reason, evidence_ids, inputs_digest, depends_on, decided_at, status: ok\|failed\|invalid\|late }` | Stores C's choice **immutably**, separately from any commit result (`decision_recorded`). `kind: ranking` becomes current only with `status: ok`, valid current dependencies, and a complete, unique ordering of all pending candidates. Failed, invalid or late responses remain records and never replace the last valid ranking (which may be stale). For a ranking, `items` contains one `{ candidate_id, rank, reason, evidence_ids }` per ordered candidate; it must match `candidate_ids`. A `wait`, a failed call or an invalid output is recorded **without** creating work. |
| `POST /actions` [P0] | `{ proposal_id, decision_id, incident_id?, task_type, table_id, guest_request_id?, reason, evidence_ids, expected_outcome, assignee_staff_id?, depends_on }` | Runs `can_propose` and creates a **candidate** (`candidate_proposed`). If `assignee_staff_id` is given, it also runs `can_assign` **in the same transaction** and creates the **task** (the timed path). Result: `assigned` (task_id), `pending` (candidate only; hold or no assignee) or `rejected` (reasons). The same `proposal_id` returns the same result. |
| `POST /candidates/{id}/assign` [P0] | `{ staff_id, decision_id, depends_on }` | Runs `can_assign` → task `assigned`, candidate `dispatched`; otherwise `assign_rejected` |
| `POST /candidates/{id}/cancel` [P1] | `{ reason }` | candidate → `cancelled` |
| `POST /candidates/{id}/verification` [P0] | `{ verification_id, verdict: supported\|contradicted\|insufficient\|unavailable, origin: independent_runtime\|test_harness, verifier_id, checked_evidence_ids, checked_table_rev, checked_at, notes }` | Stores a candidate-bound verdict before assignment, emitting `candidate_verification_recorded`. Validates evidence/table/session binding (§9). Runtime verdicts require an independent verifier; harness verdicts are accepted only in fixture sessions and labeled simulation. A task inherits the record on assignment. |
| `POST /tasks/{id}/resolve` [P0] | `{ evidence_id }` | `clear_table`: runs `can_resolve`, updates physical outcome and task → `resolved`. A completed `readiness_check` updates only `physical_outcome` (§9), keeping task `completed` |
| `POST /tasks/{id}/unresolve` [P0] | `{ reason }` | `clear_table` → `unresolved`; completed `readiness_check` updates only `physical_outcome.status: unresolved` |
| `POST /owner/summary` [P0] | O1 test envelope below | Stores the latest summary and emits `owner_summary_recorded`. Returns `{ summary_id, revision }`. |

`depends_on` = `{ "table_rev": {"tbl_01": 3, "tbl_02": 4, "tbl_03": 1, "tbl_04": 1}, "demand_rev": 2, "staff_rev": 7, "candidate_rev": 3 }` (§10).

For interoperability with the original Part C worker, the server also accepts `prp_` proposal IDs, `hold` decisions with `choice: propose`, and ranking choices of the form `order:<ordered candidate IDs>` when the order exactly matches `candidate_ids`. Decision records expose the canonical choice and the audit event retains `submitted_choice`. Ranking, evidence, and dispatch checks apply to both forms.

### Owner summary test envelope (O1)

This is the implemented O1 envelope under the [shared build contract](build-contract.md). Final team sign-off remains open.

The request includes `session_id`, `command_id`, a nonempty `summary_id`, and `status` (`available`, `insufficient_evidence`, or `unavailable`). For `available` and `insufficient_evidence`, it also includes:

- `window` with finite, nonnegative `from_video_s` and `to_video_s` in source seconds, ordered from start to end.
- A nonempty `source` identifying the publisher or input history, a nonnegative integer `sample_size`, and a `coverage` object. The test publisher supplies `observed_s`, `unknown_s`, `overlap_s`, and any `limits` in coverage. Supplied durations are finite, nonnegative and bounded by the summary window. Keep unknown and overlapping intervals visible in the supplied coverage and interpretation.
- A summary-level `evidence_ids` array and a `constraints` array. Each constraint contains `kind` and its own `evidence_ids`; it may include a nonnegative `observed_delay_s`. The four constraint kinds are `reset_delay`, `ready_not_seated`, `table_mix_mismatch`, and `capacity_occupied`. A constraint with `kind: insufficient_evidence` can describe a coverage gap. Evidence arrays can be empty and every supplied ID must refer to this session.
- `next_action`, which the test publisher sets to a text recommendation or `null`, and an optional `value_scenario` with `inputs`, `assumptions`, and `estimate`.

An `unavailable` write can omit the remaining summary fields. Any supplied window, source, sample size, coverage, constraints, and evidence are validated as above. Report a window that was evaluated but had inadequate coverage as `insufficient_evidence`, with the measured sample size and coverage limits.

For the original Part C history publisher, the service also accepts the summary with `coverage.unit: source_seconds`, bounded `known_s` and `unknown_s`, `coverage.sample_size`, `coverage.sources`, and evidence IDs in the constraints. In either envelope, source-seconds coverage supplies `known_s`, `unknown_s` and `denominator_s`. Known and unknown time add up to the denominator, which matches the window duration when a window is supplied. For the history envelope, the service lifts the supplied count, sources and evidence references into the canonical snapshot while preserving the supplied coverage. An available result requires covered time, supporting evidence and sources. An insufficient-evidence result with no supplied source is labeled `unknown`.

Example `POST /owner/summary` body after the F0 run. The session ID stands for the current F0 session.

```json
{
  "session_id": "ses_20261205T040000_abcd",
  "command_id": "cmd_o1_insufficient",
  "summary_id": "sum_f0_blocked",
  "status": "insufficient_evidence",
  "window": {"from_video_s": 8, "to_video_s": 16},
  "source": "fixture_agent_stub",
  "sample_size": 0,
  "coverage": {
    "observed_s": 0,
    "unknown_s": 8,
    "overlap_s": 0,
    "limits": ["The camera view was blocked throughout this interval."]
  },
  "evidence_ids": ["evd_0000000000000002"],
  "constraints": [
    {"kind": "insufficient_evidence", "evidence_ids": ["evd_0000000000000002"]}
  ],
  "next_action": "Collect a usable tabletop view."
}
```

### Concrete command/response examples

Each pair below is an independent call at the stated precondition, not one chronological script. Responses include the new `revision`; command retries return that original response. `depends_on` is an object, not a serialized string. Server times are UTC. Session creation returns `201`; other accepted commands return `200`. Gate rejection returns `422` and includes `revision` with `reasons`. A decision record may be accepted for audit without its ranking being published.

`POST /sessions` — separate fixture session; no current session ID required.

```json
{
  "command_id": "cmd_start_f1",
  "venue_id": "venue_oshxona",
  "mode": "fixture",
  "label": "F1 simulated world",
  "initial_dispatch_hold": true
}
```

Response (`201`):

```json
{
  "session_id": "ses_20261204T040000_f001",
  "revision": 1,
  "venue_id": "venue_oshxona",
  "mode": "fixture",
  "footage_kind": "none"
}
```

`POST /actions` — after a stored `dec_01` and matching vacancy evidence; no assignee, so create pending work.

```json
{
  "session_id": "ses_20261204T040000_f001",
  "command_id": "cmd_propose_01",
  "proposal_id": "prop_01",
  "decision_id": "dec_01",
  "incident_id": "inc_01",
  "task_type": "clear_table",
  "table_id": "tbl_01",
  "reason": "Vacant table needs clearing",
  "evidence_ids": ["evd_0000000000000005"],
  "expected_outcome": {"readiness": "ready"},
  "depends_on": {"table_rev": {"tbl_01": 2}, "demand_rev": 0, "staff_rev": 3, "candidate_rev": 0}
}
```

Response (`200`):

```json
{
  "revision": 12,
  "result": "pending",
  "candidate_id": "cnd_01",
  "task_id": null,
  "hold_reason": "verification_required"
}
```

`POST /candidates/cnd_02/verification` — existing pending candidate; fixture-only simulated verifier.

```json
{
  "session_id": "ses_20261204T040000_f001",
  "command_id": "cmd_verify_02",
  "verification_id": "vrf_02",
  "verdict": "supported",
  "origin": "test_harness",
  "verifier_id": "harness_f1",
  "checked_evidence_ids": ["evd_0000000000000002"],
  "checked_table_rev": 2,
  "checked_at": "2026-12-04T04:00:00Z",
  "notes": "Scripted verdict; no independent verifier ran"
}
```

Response (`200`):

```json
{
  "revision": 17,
  "candidate_id": "cnd_02",
  "verification_id": "vrf_02",
  "verdict": "supported",
  "origin": "test_harness",
  "provenance": "simulation"
}
```

`POST /candidates/cnd_02/assign` — dispatch released, supported verdict still fresh, and Aisha free.

```json
{
  "session_id": "ses_20261204T040000_f001",
  "command_id": "cmd_assign_02",
  "staff_id": "stf_aisha",
  "decision_id": "dec_03",
  "depends_on": {"table_rev": {"tbl_01": 2, "tbl_02": 2, "tbl_03": 1, "tbl_04": 1}, "demand_rev": 1, "staff_rev": 3, "candidate_rev": 2}
}
```

Response (`200`):

```json
{
  "revision": 18,
  "result": "assigned",
  "candidate_id": "cnd_02",
  "task_id": "tsk_01"
}
```

`POST /observations` — invalidate an existing T1 cue even while stabilized occupancy remains occupied; `obs_0000000000000001` opened `inc_01`.

```json
{
  "session_id": "ses_20261204T040000_f001",
  "command_id": "cmd_invalidate_01",
  "actor": "fixture",
  "provenance": "simulation",
  "kind": "likely_departure_invalidated",
  "observation_id": "obs_0000000000000002",
  "invalidates_observation_id": "obs_0000000000000001",
  "table_id": "tbl_01",
  "video_time_s": 12,
  "evidence_id": "evd_0000000000000001",
  "reason": "guest_returned"
}
```

Response (`200`):

```json
{
  "revision": 8,
  "incident_id": "inc_01",
  "status": "invalidated"
}
```

`POST /tasks/tsk_01/resolve` — completed readiness-check variant; later qualifying fixture evidence has already been registered and accepted as ready.

```json
{
  "session_id": "ses_20261204T040000_f001",
  "command_id": "cmd_resolve_check",
  "evidence_id": "evd_0000000000000009"
}
```

Response (`200`):

```json
{
  "revision": 30,
  "task_id": "tsk_01",
  "status": "completed",
  "physical_outcome": {"status": "resolved", "evidence_id": "evd_0000000000000009", "evaluated_at": "2026-12-04T04:00:00Z", "provenance": "simulation"}
}
```

Example assignment rejection (held candidate remains pending):

```json
{
  "revision": 17,
  "error": "rejected",
  "reasons": ["verification_required"]
}
```

`POST /decisions` — publish the remaining queue after assignment. This illustrative digest must be replaced with the SHA-256 of the canonical input JSON captured by C; the sample is not a model execution record.

```json
{
  "session_id": "ses_20261204T040000_f001",
  "command_id": "cmd_rank_04",
  "decision_id": "dec_04",
  "kind": "ranking",
  "candidate_ids": [
    "cnd_01"
  ],
  "items": [
    {
      "candidate_id": "cnd_01",
      "rank": 1,
      "reason": "Only pending work",
      "evidence_ids": [
        "evd_0000000000000001"
      ]
    }
  ],
  "choice": "rank_pending",
  "model_output": {
    "candidate_ids": [
      "cnd_01"
    ]
  },
  "reason": "Only pending work",
  "evidence_ids": [
    "evd_0000000000000001"
  ],
  "inputs_digest": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
  "depends_on": {
    "table_rev": {
      "tbl_01": 2,
      "tbl_02": 2,
      "tbl_03": 1,
      "tbl_04": 1
    },
    "demand_rev": 1,
    "staff_rev": 4,
    "candidate_rev": 3
  },
  "decided_at": "2026-12-04T04:00:00Z",
  "status": "ok"
}
```

Response (`200`):

```json
{"revision": 20, "decision_id": "dec_04", "recorded": true, "ranking_published": true}
```

A failed/invalid/late record returns `recorded: true, ranking_published: false`. A structurally invalid `status: ok` ranking is stored with effective status `invalid` (retain the submitted status in audit metadata); a dependency-mismatched ranking is stored as `late`. Neither replaces the last valid ranking.

### 8.4 Staff task actions (B's staff view)

| Command | Body | Result |
|---|---|---|
| `POST /tasks/{id}/ack` [P0] | `{ staff_id }` | assignee only: `assigned` → `acknowledged` |
| `POST /tasks/{id}/report-done` [P0] | `{ staff_id, outcome: done\|assisted\|table_ready\|table_not_ready, note? }` | → `reported_done`, which frees the staff member. Check types then close as `completed` (§9). |

**Continuation rule [P0]:** C consumes every event by cursor, but only meaningful input/eligibility changes schedule reasoning. Candidate creation/cancellation/dispatch, a usable verifier result, and `ranking_stale` schedule one coalesced continuation to re-read state, rank the remaining queue and consider assignment, even when caused by C's own writes. C also schedules this continuation from its write response; deduplicate by the resulting dependency stamps. A `dispatch_hold_changed` release schedules one assignment reconsideration keyed by its event cursor, even if ranking stamps are unchanged. C can use a still-current ranking and submit any assignment through the live gate. Decision records, owner-summary writes and routine refreshes do not schedule ranking. Only tables awaiting outcomes use refresh events for outcome evaluation. Serialize/coalesce pending work per session; an assignment invalidates ranking and prompts one new pass, not recursive inference per emitted event. A failed call is held for an explicit retry or new input, never retried in a tight loop.

---

## 9. Task policy (C owns; A executes) [P0]

Six separate things, each stored and shown separately, and none substitutes for another:
1. observation (`table_state_changed`, `likely_departure`);
2. agent inference (`decision_recorded`, `candidate_proposed`);
3. independent verification (`candidate_verification_recorded`, with independent runtime vs simulated harness origin);
4. deterministic assignment validation (`task_assigned` / `assign_rejected`);
5. staff-reported completion (`task_reported_done`);
6. physical outcome verification (`task_resolved` for clearing, `task_outcome_updated` for completed checks).

### Task types

| Type | `can_propose` allows it when | Verifier needed? | How it closes |
|---|---|---|---|
| `readiness_check` (**timed path**) | a **fresh, open, unexpired** `likely_departure` incident for the table, **or** occupancy `vacant` with readiness `unknown`. Blocked by: a `ready` or newly `occupied` table, or blocked, stale, conflicting or missing evidence. | no (neutral check, deterministic gate) | Staff report → `completed`. The physical side resolves only with later qualifying evidence; a report never proves the table ready. |
| `clear_table` | occupancy `vacant`, readiness `needs_clearing` (confirmed), feed `playing`, evidence current. **Outside the timed path.** | **yes**, a candidate-bound `supported` verdict is required under the P0 policy; a labeled fixture verdict exercises tests only. | `resolve` with later, fresh evidence of `ready` → `resolved`. A report alone stays `reported_done` until resolved or `unresolved`. |
| `guest_check` [P1] | an open guest request; occupancy `occupied` or `unknown` | no | Staff report `assisted` → `completed` |

### Statuses

**Candidate:** `pending` → `dispatched` (a task was created) | `cancelled` (obsolete or contradicted) | `rejected` (failed the gate when proposed).

**Task:**
```
assigned ──ack──> acknowledged ──report-done──> reported_done ──resolve──> resolved     (physical)
   │                   │                             ├──report rule──> completed (check types)
   └──unresolve────────┴─────────────────────────────┴──unresolve──> unresolved
```

**Incident:** `open` → `invalidated` | `expired` | `closed` (all its work finished).

- **Busy** = has a task `assigned` or `acknowledged`. `reported_done` frees the staff member.
- **Duplicate rule:** at most one open candidate or task per `(table_id, task_type)`, where open = `pending`, `assigned`, `acknowledged` or `reported_done`. For `guest_check` the key is `guest_request_id`. Different types may coexist.
- On assignment (including immediate assignment in `POST /actions`), duplicate checks and any `can_propose` recheck exclude **that same candidate ID**. All other equivalent pending candidates and tasks in `assigned`, `acknowledged` or `reported_done` still block. Automatic obsolescence checks also exclude the candidate itself.
- **Obsolete pending candidates** are `cancelled` automatically (actor `system`) when `can_propose` no longer passes. **Underway tasks are never cancelled automatically** and keep their assignee.
- **Reopening:** propose a new candidate with `reopens_task_id`.

### `can_assign` checks (inside the transaction)

| Check | Code |
|---|---|
| session current | `wrong_session` |
| dispatch not held | `dispatch_held` |
| candidate `pending` | `not_pending` |
| `can_propose` still passes now, excluding this candidate from duplicates | `obsolete` |
| timed path: incident still `open` and before `expires_at` | `expired` / `invalidated` |
| evidence current (fresh, same table and session, not from a held frame) | `evidence_not_current` |
| `clear_table`: a bound `supported` verdict, per the approved policy | `verification_required` |
| staff checked in, available, role allowed, not busy | `staff_not_checked_in` / `staff_unavailable` / `role_not_eligible` / `staff_busy` |
| `depends_on` still valid (§10) | `stale_decision` |
| no other equivalent open candidate or task (exclude the candidate being assigned) | `duplicate_task` |

### Pre-assignment verification and validity [P0]

- Create a pending clearing candidate, register verification on that candidate, then assign. The resulting task inherits `verification_id` and its immutable record. The gate never manufactures a verifier verdict.
- `origin: independent_runtime` means a separate verifier actually ran (`actor: verifier`, `provenance: inferred`). `origin: test_harness` means scripted verification (`actor: fixture`, `provenance: simulation`), allowed only in fixture sessions. B shows “simulated verification”, never independent model verification. No record means `not_run`; an unavailable verifier cannot produce `supported`.
- A supported verdict stays usable only while its checked evidence is for this table/session/camera/segment, no older than 15 corrected-source seconds at commit (`0 <= video_time_s - checked_evidence.video_time_s <= 15`), the feed is playing, the checked `table_rev` still matches, the candidate/incident is valid, and no contradictory or blocked evidence has arrived. Apply the age limit to every checked evidence ID. Do not reset the checked evidence's age on refresh.
- A newer same-state crop does **not** require exact equality with the table's latest `evidence_id` and does not invalidate the verdict. An expired verdict requires re-verification; changed facts or contradictory evidence invalidate it immediately. Gate evidence checks use this rule, not pointer equality.
- Without a usable supported verdict, `clear_table` stays pending with `verification_required`; `readiness_check` uses the deterministic gate.

### Physical outcome separate from task completion [P0]

The service derives verifier actor/provenance from the validated `origin`; clients cannot relabel harness records as independent.

Every task exposes `physical_outcome: { status: pending|resolved|unresolved|not_applicable, evidence_id: string|null, evaluated_at: UTC|null, provenance: observed|simulation|null }`. Physical checks start `pending`; guest checks use `not_applicable`. Later qualifying evidence updates this field through `/resolve`; `/unresolve` records a failed/unsupported outcome. Emit `task_outcome_updated` for completed checks. A readiness check remains `completed` after its staff report, its assignee stays free, and later outcome evidence never reopens the task. Resolved and unresolved fixture outcomes carry `provenance: simulation`. Clear-table lifecycle statuses remain as above.

---

## 10. Decision freshness [P0]

The snapshot `revision` changes on every write, so decisions use **dependency stamps** instead. **Unrelated revisions never invalidate a decision.**

| Stamp | Increments when |
|---|---|
| `table_rev[table]` | that table's occupancy or readiness changes (not on refreshes) |
| `demand_rev` | a party is created, changes status, or changes size while remaining `waiting`. A repeat submission of the same values leaves the stamp unchanged |
| `staff_rev` | check-in or check-out, availability, or a task assigned, reported done or closed (only when staff commitment/eligibility actually changes) |
| `candidate_rev` | a candidate enters or leaves pending, or its eligibility changes |

- At commit: target `table_rev` is checked **exactly**. Contextual rankings/assignments must also bind `candidate_rev`, `demand_rev`, `staff_rev` and `table_rev` for every table used in the decision. When the decision considers alternative seating for a waiting party, include every table with sufficient capacity that could seat that party if its state changed, including tables that are currently occupied or have unconfirmed readiness. The bounded timed-check path may omit demand/alternatives if unused. Staff eligibility, evidence validity and incident deadline are always re-checked live. Validate incoming dependencies against the transaction's pre-write state; its own candidate creation/dispatch must not invalidate the same atomic action. Apply stamp increments with the committed mutations. Posting a decision does not increment these stamps; a proposal/assignment can, so C re-reads before its next contextual decision.
- **Ranking:** the last valid accepted ranking becomes `stale` on any new pending candidate, pending eligibility change, dispatch/cancellation, or relevant table, demand or staff stamp change. B keeps the last list with a "stale" label and never treats it as current.
- **Load proof [P1]:** with continuous replay (refreshes every 5 s, one change every ~30 s), a decision taking 8 s still commits.
- **Fallback ⚠ APPROVE:** target `table_rev` plus live checks is allowed **only for the bounded timed readiness check**. Contextual decisions retain all stamps above; if implementation must simplify, use a single `operational_rev` covering the same meaningful changes, including waiting-party size corrections and newly suitable alternatives. Routine refreshes and heartbeats leave it unchanged. Check it exactly; never silently drop contextual dependencies.

---

## 11. Read API [P0]

| Route | Returns |
|---|---|
| `GET /venue` | the **current session's** venue layout (B's single adapter) |
| `GET /venues`, `GET /venues/{id}` | all venues / one layout |
| `GET /state` | the complete snapshot. **B polls this (every 500 ms by default).** |
| `GET /events?session_id=…&after=<cursor>&limit=100` | events with `cursor > after`, oldest first. Old session → `409` + current ID. **C polls every 250 ms by default.** |
| `GET /evidence/{id}` · `/frame.jpg` · `/crop.jpg` | metadata and images (local only) |
| `GET /health` | worker, feed, DB, current session |
| `WS /ws/state` [OPT] | the same snapshot, added only if measured polling delay misses the target |

**Client rules (B's adapter):**
- Accept only a strictly newer `revision` within a session. A newer complete snapshot may skip revisions.
- A new `session_id` → drop the local state, selection and cached evidence, and return to overview. Ignore late responses from old sessions.
- On a fetch failure, keep the last view with a visible "stale / refresh failed" label.
- Show **Queue unavailable** when there's no current ranking, and **No pending tasks** only when the current ranking exists and is empty.
- Display `reason: not_monitored` as an unmonitored state in replay. In fixture mode, show simulated table facts with their provenance even when the real camera's `monitored` flag is false.

### Snapshot examples

These are complete minimal wire snapshots using the illustrative four-table layout in §4. Zones and real counts still require annotation. Only acknowledged `clear_table` work produces `clearing_underway`; otherwise `operational_status` is `null`. Snapshot collections include every linked entity; evidence metadata/images remain available from `/evidence/{id}` as listed below. The `decisions` collection is a read view of stored decisions. Raw `model_output`, `inputs_digest` and submitted ranking `items` remain in the immutable decision record. The active ranking's display items are in `ranking.items`.

**R1 — real Oshxona replay (`replay_id: oshxona_202812`):** readiness assessment is off, no departure or physical clearing is claimed. Count is unknown pending table-specific annotation; unmonitored tables remain present.

```json
{
  "type": "snapshot",
  "replay_id": "oshxona_202812",
  "session_id": "ses_20261204T040000_a001",
  "revision": 20,
  "venue_id": "venue_oshxona",
  "segment_id": "seg_1",
  "mode": "replay",
  "footage_kind": "real",
  "video_time_s": 13.1,
  "feed": {"status": "playing", "last_new_frame_video_s": 13.1, "last_new_frame_at": "2026-12-04T04:00:00Z", "worker_heartbeat_at": "2026-12-04T04:00:00Z", "worker_heartbeat_age_s": 0.0, "playback_speed": 1.0},
  "dispatch_hold": {"hold": false, "reason": null, "changed_at": "2026-12-04T04:00:00Z"},
  "stamps": {"demand_rev": 0, "staff_rev": 0, "candidate_rev": 0},
  "agent": {"status": "idle", "detail": null, "updated_at": "2026-12-04T04:00:00Z"},
  "tables": [
    {"table_id": "tbl_01", "label": "T1", "capacity": 2, "monitored": false, "occupancy": "unknown", "occupant_count": null, "readiness": "unknown", "perception_state": "unknown", "operational_status": null, "reason": "not_monitored", "confidence": null, "provenance": "inferred", "state_since_video_s": 0, "last_reliable_video_s": null, "stale": false, "table_rev": 0, "evidence_id": null, "evidence_crop_url": null, "open_incident_ids": [], "open_candidate_ids": [], "open_task_ids": []},
    {"table_id": "tbl_02", "label": "T2", "capacity": 4, "monitored": true, "occupancy": "occupied", "occupant_count": null, "readiness": "unknown", "perception_state": "occupied", "operational_status": null, "reason": "readiness_not_assessed", "confidence": 0.9, "provenance": "observed", "state_since_video_s": 5, "last_reliable_video_s": 13.1, "stale": false, "table_rev": 1, "evidence_id": "evd_0000000000000002", "evidence_crop_url": "/evidence/evd_0000000000000002/crop.jpg", "open_incident_ids": [], "open_candidate_ids": [], "open_task_ids": []},
    {"table_id": "tbl_03", "label": "T3", "capacity": 4, "monitored": false, "occupancy": "unknown", "occupant_count": null, "readiness": "unknown", "perception_state": "unknown", "operational_status": null, "reason": "not_monitored", "confidence": null, "provenance": "inferred", "state_since_video_s": 0, "last_reliable_video_s": null, "stale": false, "table_rev": 0, "evidence_id": null, "evidence_crop_url": null, "open_incident_ids": [], "open_candidate_ids": [], "open_task_ids": []},
    {"table_id": "tbl_04", "label": "T4", "capacity": 2, "monitored": false, "occupancy": "unknown", "occupant_count": null, "readiness": "unknown", "perception_state": "unknown", "operational_status": null, "reason": "not_monitored", "confidence": null, "provenance": "inferred", "state_since_video_s": 0, "last_reliable_video_s": null, "stale": false, "table_rev": 0, "evidence_id": null, "evidence_crop_url": null, "open_incident_ids": [], "open_candidate_ids": [], "open_task_ids": []}
  ],
  "incidents": [],
  "decisions": [],
  "waiting_parties": [],
  "guest_requests": [],
  "staff": [],
  "candidates": [],
  "tasks": [],
  "ranking": null,
  "owner_summary": {"status": "unavailable"}
}
```

Evidence resource metadata for R1 (same session/venue as the snapshot):

```json
{
  "evidence_id": "evd_0000000000000002",
  "table_id": "tbl_02",
  "camera_id": "cam_oshxona_1",
  "segment_id": "seg_1",
  "video_time_s": 13.1,
  "frame_index": 281,
  "source_kind": "camera_real"
}
```

**F1 — fixture contextual operations:** simulated world inputs and test-harness verification; this example illustrates the wire format, not an executed model result. C has assigned the four-top and published a new ranking for the remaining pending work.

```json
{
  "type": "snapshot",
  "replay_id": null,
  "session_id": "ses_20261204T040000_f001",
  "revision": 20,
  "venue_id": "venue_oshxona",
  "segment_id": "seg_1",
  "mode": "fixture",
  "footage_kind": "none",
  "video_time_s": 75,
  "feed": {"status": "playing", "last_new_frame_video_s": 75, "last_new_frame_at": "2026-12-04T04:00:00Z", "worker_heartbeat_at": "2026-12-04T04:00:00Z", "worker_heartbeat_age_s": 0.0, "playback_speed": 1.0},
  "dispatch_hold": {"hold": false, "reason": null, "changed_at": "2026-12-04T04:00:00Z"},
  "stamps": {"demand_rev": 1, "staff_rev": 4, "candidate_rev": 3},
  "agent": {"status": "idle", "detail": null, "updated_at": "2026-12-04T04:00:00Z"},
  "tables": [
    {"table_id": "tbl_01", "label": "T1", "capacity": 2, "monitored": false, "occupancy": "vacant", "occupant_count": 0, "readiness": "needs_clearing", "perception_state": "needs_clearing", "operational_status": null, "reason": "dishes_detected", "confidence": 0.9, "provenance": "simulation", "state_since_video_s": 30, "last_reliable_video_s": 75, "stale": false, "table_rev": 2, "evidence_id": "evd_0000000000000001", "evidence_crop_url": "/evidence/evd_0000000000000001/crop.jpg", "open_incident_ids": ["inc_01"], "open_candidate_ids": ["cnd_01"], "open_task_ids": []},
    {"table_id": "tbl_02", "label": "T2", "capacity": 4, "monitored": true, "occupancy": "vacant", "occupant_count": 0, "readiness": "needs_clearing", "perception_state": "needs_clearing", "operational_status": "clearing_underway", "reason": "dishes_detected", "confidence": 0.9, "provenance": "simulation", "state_since_video_s": 45, "last_reliable_video_s": 75, "stale": false, "table_rev": 2, "evidence_id": "evd_0000000000000002", "evidence_crop_url": "/evidence/evd_0000000000000002/crop.jpg", "open_incident_ids": ["inc_02"], "open_candidate_ids": [], "open_task_ids": ["tsk_01"]},
    {"table_id": "tbl_03", "label": "T3", "capacity": 4, "monitored": false, "occupancy": "vacant", "occupant_count": 0, "readiness": "unknown", "perception_state": "unknown", "operational_status": null, "reason": "dishes_unsure", "confidence": 0.9, "provenance": "simulation", "state_since_video_s": 0, "last_reliable_video_s": 75, "stale": false, "table_rev": 1, "evidence_id": "evd_0000000000000003", "evidence_crop_url": "/evidence/evd_0000000000000003/crop.jpg", "open_incident_ids": [], "open_candidate_ids": [], "open_task_ids": []},
    {"table_id": "tbl_04", "label": "T4", "capacity": 2, "monitored": false, "occupancy": "vacant", "occupant_count": 0, "readiness": "ready", "perception_state": "ready", "operational_status": null, "reason": "tabletop_clear", "confidence": 0.9, "provenance": "simulation", "state_since_video_s": 0, "last_reliable_video_s": 75, "stale": false, "table_rev": 1, "evidence_id": "evd_0000000000000004", "evidence_crop_url": "/evidence/evd_0000000000000004/crop.jpg", "open_incident_ids": [], "open_candidate_ids": [], "open_task_ids": []}
  ],
  "incidents": [
    {"incident_id": "inc_01", "table_id": "tbl_01", "kind": "table_attention", "status": "open", "opened_video_s": 30, "expires_at": null, "evidence_id": "evd_0000000000000005", "provenance": "simulation"},
    {"incident_id": "inc_02", "table_id": "tbl_02", "kind": "table_attention", "status": "open", "opened_video_s": 45, "expires_at": null, "evidence_id": "evd_0000000000000006", "provenance": "simulation"}
  ],
  "decisions": [
    {"decision_id": "dec_01", "kind": "hold", "incident_id": "inc_01", "choice": "propose_clear_table", "status": "ok", "reason": "Vacant table needs clearing", "evidence_ids": ["evd_0000000000000005"], "decided_at": "2026-12-04T04:00:00Z", "commit_result": "pending", "depends_on": {"table_rev": {"tbl_01": 2}, "demand_rev": 0, "staff_rev": 3, "candidate_rev": 0}},
    {"decision_id": "dec_02", "kind": "hold", "incident_id": "inc_02", "choice": "propose_clear_table", "status": "ok", "reason": "Vacant table needs clearing", "evidence_ids": ["evd_0000000000000006"], "decided_at": "2026-12-04T04:00:00Z", "commit_result": "pending", "depends_on": {"table_rev": {"tbl_02": 2}, "demand_rev": 0, "staff_rev": 3, "candidate_rev": 1}},
    {"decision_id": "dec_03", "kind": "ranking", "candidate_ids": ["cnd_02", "cnd_01"], "choice": "assign_top", "status": "ok", "reason": "Waiting party needs a four-top", "evidence_ids": ["evd_0000000000000001", "evd_0000000000000002", "evd_0000000000000003", "evd_0000000000000004"], "decided_at": "2026-12-04T04:00:00Z", "depends_on": {"table_rev": {"tbl_01": 2, "tbl_02": 2, "tbl_03": 1, "tbl_04": 1}, "demand_rev": 1, "staff_rev": 3, "candidate_rev": 2}, "commit_result": "assigned"},
    {"decision_id": "dec_04", "kind": "ranking", "candidate_ids": ["cnd_01"], "choice": "rank_pending", "status": "ok", "reason": "One pending candidate remains", "evidence_ids": ["evd_0000000000000001"], "decided_at": "2026-12-04T04:00:00Z", "depends_on": {"table_rev": {"tbl_01": 2, "tbl_02": 2, "tbl_03": 1, "tbl_04": 1}, "demand_rev": 1, "staff_rev": 4, "candidate_rev": 3}, "commit_result": null}
  ],
  "waiting_parties": [{"party_id": "pty_01", "size": 4, "status": "waiting", "checked_in_video_s": 60, "checked_in_at": "2026-12-04T04:00:00Z"}],
  "guest_requests": [],
  "staff": [{"staff_id": "stf_aisha", "name": "Aisha", "role": "server", "checked_in": true, "available": true, "committed_task_id": "tsk_01", "eligible_for_new_task": false}, {"staff_id": "stf_ben", "name": "Ben", "role": "server", "checked_in": true, "available": false, "committed_task_id": null, "eligible_for_new_task": false}],
  "candidates": [
    {"candidate_id": "cnd_01", "decision_id": "dec_01", "incident_id": "inc_01", "task_type": "clear_table", "table_id": "tbl_01", "status": "pending", "hold_reason": null, "reason": "Vacant table needs clearing", "evidence_ids": ["evd_0000000000000005"], "task_id": null, "verification": {"verification_id": "vrf_01", "verdict": "supported", "origin": "test_harness", "verifier_id": "harness_f1", "checked_evidence_ids": ["evd_0000000000000001"], "checked_table_rev": 2, "checked_at": "2026-12-04T04:00:00Z", "notes": "Scripted verdict; no independent verifier ran", "provenance": "simulation"}},
    {"candidate_id": "cnd_02", "decision_id": "dec_02", "incident_id": "inc_02", "task_type": "clear_table", "table_id": "tbl_02", "status": "dispatched", "hold_reason": null, "reason": "Vacant table needs clearing", "evidence_ids": ["evd_0000000000000006"], "task_id": "tsk_01", "verification": {"verification_id": "vrf_02", "verdict": "supported", "origin": "test_harness", "verifier_id": "harness_f1", "checked_evidence_ids": ["evd_0000000000000002"], "checked_table_rev": 2, "checked_at": "2026-12-04T04:00:00Z", "notes": "Scripted verdict; no independent verifier ran", "provenance": "simulation"}}
  ],
  "tasks": [
    {"task_id": "tsk_01", "candidate_id": "cnd_02", "incident_id": "inc_02", "decision_id": "dec_03", "task_type": "clear_table", "table_id": "tbl_02", "status": "acknowledged", "assignee_staff_id": "stf_aisha", "reason": "Waiting party needs a four-top", "evidence_ids": ["evd_0000000000000002"], "expected_outcome": {"readiness": "ready"}, "verification": {"verification_id": "vrf_02", "verdict": "supported", "origin": "test_harness", "verifier_id": "harness_f1", "checked_evidence_ids": ["evd_0000000000000002"], "checked_table_rev": 2, "checked_at": "2026-12-04T04:00:00Z", "notes": "Scripted verdict; no independent verifier ran", "provenance": "simulation"}, "reported": {"outcome": null, "at": null}, "resolution_evidence_id": null, "physical_outcome": {"status": "pending", "evidence_id": null, "evaluated_at": null, "provenance": null}, "created_video_s": 75, "provenance": "inferred"}
  ],
  "ranking": {"decision_id": "dec_04", "status": "current", "candidate_ids": ["cnd_01"], "items": [{"candidate_id": "cnd_01", "rank": 1, "reason": "Only pending work", "evidence_ids": ["evd_0000000000000001"]}], "decided_at": "2026-12-04T04:00:00Z", "depends_on": {"table_rev": {"tbl_01": 2, "tbl_02": 2, "tbl_03": 1, "tbl_04": 1}, "demand_rev": 1, "staff_rev": 4, "candidate_rev": 3}},
  "owner_summary": {"status": "unavailable"}
}
```

Evidence resources for F1 (same session/venue as the snapshot):

```json
[
  {
    "evidence_id": "evd_0000000000000001",
    "table_id": "tbl_01",
    "camera_id": "cam_oshxona_1",
    "segment_id": "seg_1",
    "video_time_s": 75,
    "frame_index": 1875,
    "source_kind": "fixture_script"
  },
  {
    "evidence_id": "evd_0000000000000002",
    "table_id": "tbl_02",
    "camera_id": "cam_oshxona_1",
    "segment_id": "seg_1",
    "video_time_s": 75,
    "frame_index": 1875,
    "source_kind": "fixture_script"
  },
  {
    "evidence_id": "evd_0000000000000003",
    "table_id": "tbl_03",
    "camera_id": "cam_oshxona_1",
    "segment_id": "seg_1",
    "video_time_s": 75,
    "frame_index": 1875,
    "source_kind": "fixture_script"
  },
  {
    "evidence_id": "evd_0000000000000004",
    "table_id": "tbl_04",
    "camera_id": "cam_oshxona_1",
    "segment_id": "seg_1",
    "video_time_s": 75,
    "frame_index": 1875,
    "source_kind": "fixture_script"
  },
  {
    "evidence_id": "evd_0000000000000005",
    "table_id": "tbl_01",
    "camera_id": "cam_oshxona_1",
    "segment_id": "seg_1",
    "video_time_s": 30,
    "frame_index": 750,
    "source_kind": "fixture_script"
  },
  {
    "evidence_id": "evd_0000000000000006",
    "table_id": "tbl_02",
    "camera_id": "cam_oshxona_1",
    "segment_id": "seg_1",
    "video_time_s": 45,
    "frame_index": 1125,
    "source_kind": "fixture_script"
  }
]
```

- `ranking` is `null` when unavailable; `ranking.candidate_ids: []` means "current and empty".
- A fresh session starts with `owner_summary: {"status": "unavailable"}`. After a successful write, `GET /state` returns the latest summary in the canonical envelope, excluding `session_id` and `command_id`. The `owner_summary_recorded` event has the same payload with actor `agent` and provenance `inferred`. B renders the supplied window, sample size, source, coverage, evidence, constraints, and next action when present. The table history comes from `GET /events`.
- `eligible_for_new_task` = checked in, available and not busy. B displays these values and never computes them.

### Events
`{ cursor, event_id, session_id, venue_id, type, actor, provenance, video_time_s, segment_id, received_at, committed_at, payload }`

Types:
- **Session and perception:** `session_started`, `likely_departure`, `likely_departure_invalidated`, `incident_expired`, `table_state_changed`, `table_evidence_refreshed`, `feed_status_changed`.
- **Host, staff and operator:** `waiting_party_changed`, `staff_checked_in`, `staff_checked_out`, `staff_availability_changed`, `guest_request_created`, `dispatch_hold_changed`.
- **Agent and tasks:** `decision_recorded`, `ranking_stale`, `candidate_proposed`, `candidate_cancelled`, `proposal_rejected`, `task_assigned`, `assign_rejected`, `candidate_verification_recorded`, `task_outcome_updated`, `task_acknowledged`, `task_reported_done`, `task_resolved`, `task_completed`, `task_unresolved`, `owner_summary_recorded`.

---

## 12. Runs and fixtures

**Rule:** fixtures contain **world inputs only** (perception, host, staff, operator) sent through the normal write routes. **Expected decisions and outcomes live in the test harness.** For A's own tests, a small *agent stub* posts the C writes the script expects. Connected-model runs are separate and labeled.

| Run | Venue | Proves | Label |
|---|---|---|---|
| **R1: real footage** [P0] | `venue_oshxona`, clip `202812` | already occupied foreground table receives more seated guests; stable table-specific count changes flow through state/UI if supported; otherwise count stays null; no complete-departure cue | `replay`, `observed` |
| **T1: timed readiness** [P0] | `venue_oshxona` | cue → model `check_readiness` → one assigned check, scored separately against the 3 s target and 20 s expiry; a `wait` case; an expired/invalid case; later evidence resolves or stays unresolved | fixture cues (`simulation`): **no supported complete table departure in these clips** |
| **F1: contextual operations** [P0] | `venue_oshxona` table sections | ranking under hold, party of 4, release, staff change, outcomes | `fixture`, `simulation` |
| **F1b: ready alternative** [P0] | same | the same as F1, but a **ready 4-seat table exists** → the four-top boost disappears | `fixture` |
| **F0: perception regression** [P0] | `venue_oshxona` | duplicates, ready → no task, blocked → unknown → recovery | `fixture` |
| **O1: owner summary** [P0] | from the F1/T1 histories | reset-delay, table-mix and insufficient-coverage summaries | `fixture` |
| **R1b: earlier Oshxona footage** [P0] | `venue_oshxona`, clip `202702` | occupied-table stability and passers-by; a fresh session with the same static layout | `replay`, `observed` |
| **F2 / R2: future second restaurant** [P1] | `venue_punjabi` | outside the selected demo | `fixture` + `replay` |

**R1 expectations (manual footage check, 5 December 2026):**
- the foreground joined table has seated guests at 0 s; additional guests sit over roughly 1–13 s file time. Occupancy remains `occupied` after initialization, not vacant → occupied. A startup unknown → occupied label after the 5 s source hold is initialization, not an arrival transition;
- report a numeric occupant-count change only with stable counts for the configured section, never from the earlier area count 3 → 6+ alone. Without reliable counts, use `null` and label the count result unverified. Zones/final section mapping and detector evaluation are still required;
- no complete-table `likely_departure` cue or departure incident is expected for this foreground table; individual standing/walking is not sufficient;
- camera-derived readiness stays `unknown` (`readiness_not_assessed`, or `null` while occupied); unmonitored tables stay `not_monitored`;
- use `time_scale ≈1.40` and exclusive cutoff 24.25 s. The actual repeat begins at 24.283 s, not the final second. Neither repeat frames nor a timestamp reset can refresh evidence or create another arrival;
- manual inspection is not proof that detector/state/UI integration passed. Physical outcomes remain simulated unless qualifying new footage is supplied.

**R1b expectations:** `POST /sessions` selects `replay_id: oshxona_202702` in replay mode. Run from zero to EOF at approximately source-time 1×; foreground occupancy remains occupied after initialization, with no complete-table departure or readiness claim. Use a new session ID and reset all runtime state even after R1. Reject old-session writes and drop late snapshots; never infer changes across the source-time gap.

### T1 — timed readiness [P0]

Run `uv run python -m floormind.timed_demo` and `uv run python -m floormind.timed_demo --choice wait` against the HTTP service. The stub identifies its simulated decisions with `model_output.source: fixture_agent_stub`. The runner measures cue receipt to the first actionable API snapshot. Staff UI render and real onset remain separate measurements.

| # | Input | Expected (harness) |
|---|---|---|
| 1 | `tbl_01` occupied; Aisha available; dispatch released | — |
| 2 | `likely_departure` on `tbl_01` | incident `inc_01` open with a deadline |
| 3 | (C: `timed_check` → `check_readiness`; `POST /actions` with assignee Aisha) | one task `readiness_check` assigned to Aisha before the deadline |
| 4 | variant: C decides `wait` | decision recorded; no candidate or task |
| 5 | variant: C answers after `expires_at` | `expired`; no task |
| 6 | variant: a seated person returns before the decision | incident `invalidated`; a commit is rejected |
| 7 | Aisha reports `table_ready`; later `tbl_01` → vacant/ready with fresh evidence | task `completed`, staff free; only later evidence sets `physical_outcome.status: resolved` (simulation), without changing the completed task status |

### F1 — contextual operations [P0], on `venue_oshxona`
**Tables:** `tbl_01` 2-top, `tbl_02` 4-top, `tbl_03` 4-top, `tbl_04` 2-top. **Staff:** Aisha, Ben (servers). Dispatch starts **on hold**.

| # | Video time | Input (actor) | Expected (harness) |
|---|---|---|---|
| 1 | 0 | session (hold); Aisha in + available; Ben in + **unavailable**; tables 01 and 02 occupied; 03 vacant with readiness `unknown`; 04 vacant/ready | no clearing work |
| 2 | 30 | `tbl_01` → vacant/needs_clearing | C proposes `cnd_01` clear_table → `pending` |
| 3 | 45 | `tbl_02` → vacant/needs_clearing | C proposes `cnd_02` → `pending` |
| 4 | — | (harness posts candidate-scoped fixture verdicts `supported` for both, labeled; refresh/reverify before later assignment if older than 15 source seconds) | assign → `dispatch_held` |
| 5 | — | — | C ranking: `cnd_01` first |
| 6 | 60 | host: party of **4** waiting | `demand_rev` +1 → ranking `stale` |
| 7 | — | — | C re-ranks: **`cnd_02` first**; reason: party of 4 waiting, the only ready table (`tbl_04`) seats 2 |
| 8 | 75 | operator releases hold | no assignment by itself; C re-evaluates and assigns `cnd_02` → Aisha (`tsk_01`) |
| 9 | 90 | (separate P1 variant) `tbl_03` becomes occupied, then staff enters a guest request there | C proposes `cnd_03` guest_check → `pending` |
| 10 | — | — | no eligible staff (Aisha busy, Ben unavailable); work stays pending and ranked |
| 11 | 100 | Ben → available | C reconsiders and assigns Ben the top pending candidate; **`tsk_01` stays with Aisha** |
| 12 | 115 | Aisha acks, then reports done | `reported_done`; Aisha free; a duplicate clear_table on `tbl_02` is refused |
| 13a | 140 | `tbl_02` → vacant/ready, new frame + evidence | C resolves `tsk_01` → `resolved` |
| 13b | (variant) | no fresh ready evidence; clip `ended` | resolve refused; `unresolved` |

**F1b:** same geometry, capacities, occupancy, staff, timing and clearing candidates as F1. `tbl_03` stays vacant in both runs. Its readiness is `unknown` in F1 and `ready` in F1b. At step 7, the ready four-top removes the demand boost for `cnd_02`. The matched ranking evaluation starts with only `cnd_01` and `cnd_02` pending. The timed readiness and optional guest-request cases run separately.

### F0 — perception regression [P0]
Duplicate observation, ready → no task, `view_blocked` → unknown → recovery, outcome evidence later.

---

## 13. Negative cases (one test each; most consequential first) [P0 unless noted]

1. Two concurrent assigns for one free server → one `assigned`, one `staff_busy`.
2. Assign while held → `dispatch_held`; release creates no task and schedules one C assignment pass even when the ranking stamps are unchanged.
3. Timed commit after the deadline → `expired`; after a returning occupant → `invalidated`.
4. Relevant table or demand change after the decision → `stale_decision` / `obsolete`; **an unrelated revision still commits**.
5. Obsolete pending candidate (its table became ready) → auto `cancelled`; assign → `not_pending`.
6. Duplicate clear_table after `reported_done` → `duplicate_task`.
7. `wait`, a failed, invalid or late model output → decision recorded, no work created.
8. `clear_table` with no verifier verdict → held with `verification_required`; it's never shown as verified.
9. Resolve with older, wrong-table, wrong-session or held-frame evidence → refused.
10. Same-state refresh → no `table_rev` change; an event only when an outcome is awaited.
11. Frozen or ended feed → tables `unknown`, open cues invalidated, no physical resolution.
12. Old-session command → `409 wrong_session`.
13. Repeated `command_id` / `proposal_id` / cue `observation_id` → original response, no new rows.
14. Guest request at an occupied table → `guest_check` allowed; clear_table refused. [P1]
15. Decisions commit under continuous replay load. [P1]
16. Assign an existing eligible pending candidate with a supported verdict → one task, candidate dispatched; it never duplicates itself. Another equivalent candidate/task still blocks.
17. Refresh with a newer same-state crop while a verifier/model runs → checked evidence still fresh and facts unchanged: commit succeeds. Checked evidence aged past 15 s or contradictory evidence: held/rejected.
18. Partial departure: no complete cue. Guest returns or view blocks while occupancy stays occupied: explicit invalidation prevents assignment. A task delivered at 4 s but before expiry is valid yet misses the 3 s target.
19. New candidate, cancellation or own assignment → ranking stale; one coalesced C continuation refreshes the remaining queue. Failed/invalid/late ranking never replaces the last valid ranking.
20. A suitable alternative becomes ready, or an existing party is corrected from size 2 to size 4 while remaining `waiting` → last ranking becomes stale and in-flight contextual ranking/assignment cannot commit, including fallback mode. An unchanged party submission leaves the demand stamp unchanged.
21. Two tables register crops from one frame → accepted; repeat that frame for one table → no refresh/resolution. Advancing indices with repeated imagery cannot prove physical progress.
22. Fixture readiness/outcomes accepted and labeled simulation with Oshxona assessment off; simulated observation/verdict in replay → rejected.
23. Completed readiness check receives later outcome evidence → physical outcome updated, status remains completed, staff remains free.
24. Parse both §11 snapshots as JSON; validate all entity links, ranking entries, §4 layout IDs/capacities/monitoring flags, and F1 state timestamps against its fixture. Check that F1 and F1b have the same occupancy, layout and clearing candidates and differ in the readiness of `tbl_03`.
25. Start R1, then R1b (and restart either): new session and zeroed clocks/state, correct clip calibration, same venue/layout, old-session writes rejected, late snapshots dropped.

---

## 14. Decisions needing team approval

| # | Decision | Recommendation |
|---|---|---|
| 1 | **This file replaces both earlier contracts** (Part A v0.4 and the team fork v0.2) | approve first |
| 2 | C delivers policy as Python functions that A calls in the transaction | approve |
| 3 | IDs: incident → decision → candidate → task, all separate | approve (meets B's and C's needs) |
| 4 | Early cue: `cue_confirm_s` 1.0 s, `cue_ttl_s` 20 s, sampling 4×/s during cue watch | approve as starting values; tune on annotated footage |
| 5 | Polling first (B 500 ms, C 250 ms); WebSocket optional only after measurement | approve |
| 6 | Dependency stamps including `candidate_rev`; fallback scoped to timed checks, or `operational_rev` for contextual decisions | approve; preserve contextual correctness |
| 7 | `clear_table` is held without a `supported` verdict; the timed `readiness_check` uses the deterministic gate only | approve |
| 8 | Check tasks close on a staff report (`completed`); physical readiness needs evidence | approve |
| 9 | Pending candidates auto-cancel when obsolete; underway tasks never do | approve |
| 10 | Guest request moved to **P1** (one review asked P0, the other and B's plan say optional) | approve P1 |
| 11 | One Oshxona venue/camera for the selected demo; `GET /venue` = current venue; Punjabi deferred | user-confirmed demo scope |
| 12 | Both Oshxona clips are P0: `202812` (R1) and `202702` (R1b), each selected by `replay_id` in a fresh session; no joining or runtime carry-over | user-confirmed |
| 13 | The clips are **real CCTV**, not generated; B's spec to be corrected | B to confirm |
| 14 | Venue layout conventions (Y-up, origin back-left, CCW) | B to confirm |
| 15 | Feed thresholds: heartbeat 10 s, frozen 5 s ÷ speed, per-table stale 15 s video | approve; tune |
| 16 | Who drives hold/release, host check-in and availability during the live demo | B to confirm |
| 17 | Integration lead · footage rights (the clips look like reposted third-party CCTV with identifiable people) · crop sharing with the OpenAI API · reuse rules | **still open** |
| 18 | **No supported complete-table departure**: the early cue and T1 run on labeled fixture cues only; C's acceptance must not require a real departure on replay | **C to confirm** (or the team finds a new clip) |
| 19 | Oshxona `readiness_mode: off` (zero dishes detected) and only front sections `monitored`; B shows `not_monitored` tables as greyed out | approve; B to confirm |
