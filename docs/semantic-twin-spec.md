# FloorMind semantic twin specification

**Owner:** Part B, Spatial Intelligence. **Status:** Part B proposal for team consolidation. Organizer rules govern preparation, footage and asset reuse. Create implementation and fixtures during the official build window.

## Primary operator experience

Use a left menu with three tabs. **Twin** opens the main operator view, with the 3D floor in the center and ranked decisions and their details alongside it. **Live Feed** shows the video player and source label. Label sample files as replay and keep playback independent from fixture changes unless a shared source explicitly links them. **Owner Report** presents the supplied peak observation, floor statistics from the latest accepted snapshot, observation coverage, and metrics to track across shifts.

In Twin, update queue order from the supplied ranking. Clicking a decision highlights its mapped table and focuses the camera. Let operators pan and zoom. Put a **Home** button inside the scene that restores the starting camera and overview selection. Place **Ask the agent** below the scene. Connect it to an approved Part C question interface when available. In fixture mode, label example answers and limit them to facts contained in the sample state. Show an unavailable message for unsupported questions. Start with an angled overview, simple tables, a guest-request location and an entrance marker. Show table labels, capacity and readiness in text as well as color. Use the final overhead reference to place entities.

Prefer React Three Fiber with Drei for scene composition, picking and camera controls. Use the scaffold's raw Three.js renderer if it is already working or dependency setup threatens the 11:00 milestone. Use the procedural furniture only if reuse is permitted and the integrated scene is working. Key objects by stable physical entity IDs agreed with Part A. Asset IDs identify reusable furniture types and may repeat. Keep object and camera instances mounted across snapshot updates. Update indicators and affected objects in place, adding or removing geometry when the layout changes. [React Three Fiber installation](https://github.com/pmndrs/react-three-fiber/blob/master/docs/getting-started/installation.mdx) · [Drei controls](https://drei.docs.pmnd.rs/controls/introduction)

- **Initial view and reset.** Open in overview. After a session reset, clear task and entity selection and restore overview. The operator explicitly enables Follow for the demo. Neither initial load nor reset enables it automatically.
- **Replay controls.** Start playback directly from Twin. Twin and Live Feed share the same player within a session. Pause playback and mark the last feed stale if state polling fails. An unsupported camera mapping leaves the shared operational snapshot visible and the player unavailable. In the local demo, Play after the clip ends starts a new session and keeps replay history. Keep R1 playback before the approved 24.25 s file-time cutoff.
- **Reset replay.** In the dedicated local demo, both tabs offer a confirmation button that clears saved demo SQLite records and starts the same clip in a new replay session with dispatch held. Use the confirmed shared session to reset the player, selection and camera. The hosted prototype resets its browser-only fixture and playback.
- **Notification or entity click.** Clicking a task selects that task and focuses its mapped entity. Clicking a table selects the physical entity and lists all its linked tasks in authoritative order where supplied. It does not choose one implicitly. Use separate task and entity IDs. Both interactions enter manual mode and preserve selection across ranking changes. Move the camera smoothly and highlight the target. An unmapped notification opens details with no entity highlight or camera move.
- **Selection changes.** When a selected task resolves, keep its outcome visible while the record remains available. If it is removed or replaced with a different ID, clear the task selection. Keep the mapped entity selected if it remains available and show its current tasks. Otherwise return to overview. Never jump to a replacement task automatically.
- **Overview and Follow.** Overview restores the wide camera, clears selection and pauses automatic camera movement. Follow selects the first item in the supplied current ranking and focuses only when the mapped target changes. A task without a mapped target opens details in overview. Show **Queue unavailable** when authoritative ranking is missing or unavailable. Show **No pending tasks** only when the current authoritative list is present and empty. Pending or stale decisions may retain the last list with a status label. They do not move the camera.
- **Fallback.** If WebGL fails, use a simple labeled floor view with the same selection, notifications and inspector. An instant camera transition is acceptable if smooth motion causes an integration or accessibility problem.

## Integration boundary

The team-approved shared contract at `docs/build-contract.md` in the event repo is authoritative for the wire schema, queue order, staff eligibility, evidence freshness and assignments. Agree on the actual fields and commands at kickoff. Use one frontend adapter for authoritative snapshots, fixtures and supported commands. The adapter projects shared data into the view, including ready, needs clearing, readiness not assessed, occupied, vacant, unknown and unmonitored states. Display unmonitored tables distinctly. It accepts or rejects incoming updates, then projects layout, indicators, ranked notifications, assignments and evidence into props the scene can render. The scene never fetches or issues assignment writes. The screen forwards supported host and staff actions through shared commands and displays the resulting state. Ranking, eligibility and verification remain upstream.

| Situation | Adapter and UI behavior |
|---|---|
| Same session | Accept only a strictly newer complete snapshot. Ignore duplicate or lower revisions, including responses arriving out of order. A complete newer snapshot may skip revisions. |
| Session change | Adopt a new session through initial load, explicit reset or authoritative session change from the integration owner. On reset invalidate requests from the previous load, clear cached evidence, selection and pending command state, and return to overview. Ignore late responses from retired sessions. Revisions are compared within a session. |
| Missing or stale observation | Keep mapped furniture. Display the affected facts as unknown, with a stale or missing label as appropriate. Use the shared freshness signal or policy. Never carry an earlier observation forward as current. |
| Missing entity | Remove an entity only when authoritative layout changes. A task with a missing or unmapped table remains visible with details and an unavailable location. Never guess a table. |
| Fetch or agent failure | Retain the last accepted view with a visible refresh failure or stale indicator. Display the agent's held or unavailable status separately. Never show an old decision as fresh. |

### Part A and C handoff to confirm at kickoff

Parts A and C still need to approve the interface requirements below. The merged Part A contract becomes authoritative after team approval. Until then, feed an agreed, labeled fixture through the adapter and show unsupported capabilities as unavailable.

- **Transport:** Use the approved venue and snapshot endpoints. Start with HTTP polling at about 500 ms unless the approved contract specifies another interval. Route polling, recovery loads and fixtures through the same acceptance checks. Consider WebSocket only if measurements justify it.
- **Identity:** Keep physical entity, reusable asset, incident, decision, candidate, committed task and evidence IDs separate. Show ranked recommendations and held candidates even when they have no committed task. Keep candidate, task and entity selection distinct so ranking changes do not replace a manual selection.

- **Table projection:** Keep the four-state perception vocabulary and request occupancy and readiness as separately supported facts. `occupied` implies occupied with readiness unknown. `ready` and `needs_clearing` imply vacant with the corresponding readiness. A legacy `unknown` leaves both unknown unless an independently supported field says otherwise, such as visible vacancy with uncertain dishes. Show a numbered marker or simple seated silhouettes only when a reliable count is supplied. Zero and unknown have different meanings. Show clearing underway only from an acknowledged clearing task, labeled as task status.
- **Replay movement and seating.** For the two known Xynese clips, show simple dots using anonymous, clip-specific tracks sampled from the footage and projected onto the approximate floor. Follow the same video time as the visible player, and hide tracks when the source is stale or missing. Short gaps and occlusions can interrupt a track. Movement dots are a visual aid. Occupancy counts, monitored status, assignments and verification still come from the authoritative snapshot. Show three chairs along each long side and one at each short end of the eight-seat display table. Keep display geometry separate from the shared operational capacities.
- **Demand and decisions:** Consume waiting-party records from host input, and authoritative ranked work, including candidates and pending tasks with reasons, evidence references, decision time, evaluated revision and decision status. Display that freshness and the explicit dispatch-hold status. Never infer demand, treat an old rank as current, or auto-dispatch when the hold is released.
- **Evidence and staff:** Show the actual crop thumbnail when Part A supplies a usable evidence reference. Fall back to source, time and reason if the crop is missing. Show last reliable observation separately from state age and feed health. List each server's availability and existing commitment compactly. Use the upstream task type for guest checks and staff reports.

## CCTV-to-floor mapping

Agree with Part A on the Xynese clip and camera, a permitted reference frame, shared table IDs, capacities, positions, dimensions and rotations, and separate seating and tabletop regions where supported. Map each region to one physical ID and mark monitored coverage explicitly. Use metres and a Y-up XZ floor unless the approved contract specifies otherwise. Use the shared venue layout for approximate relative positions and orientation.

Check two distinguishable visible table sections. Send an observation for each through the shared interface and verify that only the matching object changes, its position and orientation match the reference, its notification focuses it and its evidence matches the table, camera and source time. Start with a labeled fixture if needed. Repeat with real replay and record any coverage or footage gaps.

## Operator commands

Use only approved shared commands. While a command is pending, show progress and disable repeat submission of that action for the same target. Show acceptance when the authoritative response confirms it, or rejection with the server reason when supplied. A failed connection is an unconfirmed result. Refresh shared state before retrying an ambiguous submission. Wait for an authoritative snapshot to show an assignment or physical resolution, including after dispatch release.

## Staff task delivery

Use the same frontend and adapter for a compact staff view. Show committed tasks for the selected server, with the table, required action, reason, status and supported acknowledgement and completion controls. A recommendation, hold or wait decision does not create a staff task.

For the timed readiness check, Part A supplies a likely-departure cue, Part C returns a structured decision and the backend validates and commits the task. Verify that the assigned server can act on it in the staff UI. Check a matched wait case for zero new actionable tasks. Keep staff reports separate from physical readiness.

Capture the wall-clock timestamp when the committed task first becomes actionable in the staff UI. Correlate it with the supported event onset using a shared incident or task ID and comparable timestamps. The target is about three seconds. Report fixture-based cue-to-delivery separately. API responses, commits, notifications and highlights are intermediate stages.

## Evidence, decisions and work

Use the inspector to display separate statuses with provenance where supplied.

| Status | Display |
|---|---|
| Observation | Source, time, visible fact or unknown. Distinguish analysis of generated footage, manual annotations, host or staff input and scripted fixtures. |
| Agent inference | Proposed action or hold and the reason for its position in the queue, with the cited evidence. |
| Independent verification | Show supported, contradicted or insufficient only when an explicit verifier result is supplied. Otherwise show not run or unavailable as appropriate. An assignment check does not produce an independent evidence verdict. |
| Assignment | Pending versus assigned or underway, named assignee when supplied, and current eligible staff availability. |
| Outcome | Staff-reported completion and physical verification are separate. Keep physical resolution open until the shared state records qualifying later evidence. |

Dynamic resource allocation is a core demo capability. When another role-eligible server becomes free, the agent should reconsider pending work and produce the next actionable recommendation or assignment through the shared gate. Preserve the assignee and status of work already underway. Display who is free, who is committed and why the new task moved. A missing gate or decision leaves the task pending with a visible reason.

## Demo story and pass conditions

- **R1 · Real perception.** Show supported seating changes from the Xynese replay, with corresponding table and evidence. Current footage does not establish departure or clearing. Readiness detection is disabled for this clip. Show monitoring gaps explicitly.
- **Foreground staff drill.** In the dedicated CCTV demo, **Staff tasks · simulation** opens the labeled T2 drill in one click, during or after replay. Show other tables as occupied and deliver a readiness check for T2 so staff can inspect whether it needs cleaning. Keep the staff report separate from any physical outcome. **Return to CCTV** restarts the original clip. The public prototype exercises the same interaction with a browser-only task.
- **T1 · Readiness check.** Use labeled departure cues unless qualifying footage becomes available. Show real model decisions, guarded assignment, staff delivery and the matched wait case.
- **F1b · Ready alternative.** Provide a suitable ready four-top in the matched case. Display the supplied rank and explanation without the unnecessary demand boost.
- **O1 · Owner intelligence.** Show Part C’s compact summary of coverage, supported constraints and recommended next actions. Keep analytics and ROI calculations upstream.

### F1 · Contextual operations

1. **Before the party.** Two clearing candidates are pending and unassigned. The two-top leads. The four-top also needs clearing and there is no other ready table suitable for the party. Enable the explicit upstream dispatch hold so both tasks remain pending.
2. **Arrival.** Host check-in confirms a party of four. The connected agent moves the four-top ahead, with a reason tied to capacity, readiness and demand. Follow mode focuses it. Keep both candidates pending through the rank change. Then release the hold through the shared command and show the result confirmed by shared state. If the approved policy holds physical dispatch without independent verification, show the recommendation and hold reason. Use a neutral check or manually authorized action only if the team approves that workflow. The entrance shot illustrates arrival.
3. **Service and staff change.** A visible gesture or explicit staff request adds a guest check-in. Show one task underway and outstanding work waiting while eligible staff are committed. Release a different eligible server through an explicit availability update. Show the agent propose or assign pending work to that server. An ineligible or still-committed server stays unavailable.
4. **Follow-up.** A staff report changes the task status only. Later fresh readiness evidence may confirm physical resolution. Missing or stale observations remain unknown.

The perception target is continuous replay with visible motion. Use the permitted clip and label its origin. Repeated, held or edited time-jump intervals cannot be counted as fresh continuous evidence. Fixtures support development, evaluation and labeled simulation. Manual annotations and staff entry are explicit sources. If suitable footage is unavailable, run the connected operational demo with labeled fixture inputs and fresh agent decisions. Show fixture provenance throughout. The [build plan](semantic-twin-build-plan.md) defines the checks.

## Minimum handoff for a fresh Codex agent

Place these together in the event repo during the approved setup window. Paths here are the handoff convention. If the team chooses different paths, update both Part B docs before handoff.

- `docs/semantic-twin-spec.md` and `docs/semantic-twin-build-plan.md` for Part B scope, order and stop conditions.
- `docs/build-contract.md` for the approved shared schema, commands, transport, policy and provenance.
- `venue.json` for stable physical IDs and floor positions, plus the one shared before/after fixture at the path documented by the contract. The team creates and checks these on the day.
- The Part A Perception spec, Part C Operations Intelligence spec, main acceptance criteria and Semantic Twin review once supplied.
- The event repo’s React scaffold and root `README.md` run instructions once created. Provide the permitted clip or a still if available for layout matching. The continuous clip is required for the perception demonstration. A labeled fixture supports the connected operations demo without it. Procedural furniture is optional and requires reuse approval.

Part B owns the scene, adapter, UI command feedback and browser checks. Parts A and C own shared state and ranking. Start with the first incomplete slice in the build plan and protect the freeze.
