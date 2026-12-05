# Part C acceptance evaluations

Scope is the current Part C branch against `origin/main`. Criteria are numbered in their original order in the [local tickets](../.scratch/part-c/issues/). The [Part C spec](../docs/06-part-c-operations-intelligence-spec.md), [shared contract](../docs/05-shared-contract-draft.md), and [build contract](../docs/build-contract.md) establish the pass conditions. Checkmarks in the tickets are historical status. The results below come from the evidence named in each row.

**Fixture** means the criterion passed at the local test boundary. **Partial** means some required observations were absent. **Blocked** means the decisive run could not be made. **Fallback** means the spec's fallback branch was exercised. **Failed** means observed behavior contradicted the criterion. Any row involving Part B must be rerun on the connected staff or operator surface before integration sign-off.

## How to run

From the repository root with Node 22 or newer:

```sh
node --test part-c/*.test.mjs part-c/fixture/*.test.mjs part-c/eval/*.test.mjs
node part-c/fixture/rehearsal.mjs
node part-c/smoke-model.mjs
node part-c/fixture/viewer.mjs
```

The last two commands need the approved inference adapter and a browser-capable host, respectively. Use independent expected labels before inference. Compare the raw choice, pre-inference holds, gate rejections and actionable assignments as separate results. For connected runs, save provider and model identity, billing and credit evidence, and the revision, service versions, fixture, evaluator clock, mode and correlated session, incident, candidate and task IDs. Select the assigned server before cue injection and capture evidence of the selection. Count a task once even when it offers several actionable controls. Verify the expected table, purpose and assignee. Compare the fixture cue to first actionable render against 3,000 ms and disqualify aggregate-view samples. Use physical onset as a separate origin for qualifying footage. Record the assignment deadline separately. Freeze live sample counts and thresholds with A/B/C before collection. Report correct paired wins, medians with denominators, late, wrong, duplicate and missed cases. Keep the human blind to target, onset and AI alerts on the same normal-speed replay and staff surface.

## Ticket 01 · Record a timed wait

| Criterion | Evaluation and pass condition | Evidence | Result |
|---|---|---|---|
| 01.1 | Deliver a current-session labeled cue with a `wait` response. Exactly one persisted decision contains reason and source evidence, with zero candidates and tasks. | `worker.test.mjs`, rehearsal brief absence | Fixture |
| 01.2 | Replay the cursor and duplicate the cue, restart, then reset while inference is in flight. One logical decision and call for the old incident, no old-session action, and the new cursor processes its cue. | `worker.test.mjs` duplicate/restart and reset cases | Fixture |
| 01.3 | Run the approved model smoke with permitted input and retain choice, elapsed and timeout. If access is unavailable, record what is missing and replay the labeled fallback. | `smoke-model.mjs` and rehearsal | Fallback |
| 01.4 | Refuse, malform and time out separate responses. Each records an inspectable reason and separate raw choice/gate fields and makes no work. | `worker.test.mjs` refusal, unsupported choice and deadline cases | Fixture |

## Ticket 02 · Deliver a guarded readiness check

| Criterion | Evaluation and pass condition | Evidence | Result |
|---|---|---|---|
| 02.1 | A valid fresh cue and one eligible server yield exactly one neutral actionable task on that server's view with matching table, reason, evidence, incident and candidate. | `timed-dispatch.test.mjs` and fixture staff projection. Connected browser pending. | Partial |
| 02.2 | Independently vary wait, expiry, returning guest, blocked/stale proof, operator hold and unavailable/busy staff. Expect zero actionable tasks and an authoritative hold or rejection reason. In wait, expect the recorded wait reason. | `timed-dispatch.test.mjs` wait, invalidation, commit-time gating and competing proposals | Fixture |
| 02.3 | Repeat and race the proposal, lose a commit reply and restart, change session, then vary an unrelated revision alone. Expect idempotency, zero double booking and old-session writes, and acceptance of still-valid work on unrelated change. | `timed-dispatch.test.mjs` recovery, reset, duplicate, race and revision cases | Fixture |
| 02.4 | Correlate the accepted decision, cue evidence, incident and authority expiry through action commit. Advance the authority clock beyond expiry before commit and expect no actionable task. | `timed-dispatch.test.mjs` commit-time expiry and neutral task binding | Fixture |
| 02.5 | Hold contextual inference unresolved while a fresh timed cue arrives. The valid timed assignment commits before contextual inference completes. | `timed-dispatch.test.mjs` concurrent inference case | Fixture |
| 02.6 | Capture onset, model start and response, commit and first actionable browser render on the same incident/task. Report the fixture label, delivery target and separate expiry outcome. | `fixture/timing.test.mjs` synthetic correlation and rehearsal timings. Actual render pending. | Partial |

## Ticket 03 · Re-rank work when a party arrives

| Criterion | Evaluation and pass condition | Evidence | Result |
|---|---|---|---|
| 03.1 | In F1, observe two-top first, then add a party of four with no suitable ready alternative. Four-top leads and reason cites demand, readiness and capacity. | `context.test.mjs` F1/F1b and rehearsal | Fixture |
| 03.2 | Repeat with a ready four-top as the sole readiness difference. The two-top remains first, and both sessions keep two unassigned recommendations under hold. | `context.test.mjs` F1/F1b and rehearsal | Fixture |
| 03.3 | Valid output covers each current candidate once, with reasons and evidence. Inspect raw choice independently. Inject invalid, abstained and stale responses and retain the old queue as stale with no new current order. Confirm the stale label on B. | `context.test.mjs` invalid, abstention and stale cases. Connected display pending. | Partial |
| 03.4 | Mutate candidate, demand or suitability facts while inference is pending. Superseded results stay stale and cause one follow-up per relevant change. Send heartbeats, unchanged refreshes and audit events and count zero extra requests. | `context.test.mjs` suitability mutation and `eval/acceptance.test.mjs` demand/candidate mutation and audit cases | Fixture |

## Ticket 04 · Assign pending work as staff become free

| Criterion | Evaluation and pass condition | Evidence | Result |
|---|---|---|---|
| 04.1 | Release hold once with no supported verdict. One reconsideration leaves the recommendation pending with `verification_required` and zero assignments. | `assignment.test.mjs` release case and rehearsal | Fixture |
| 04.2 | Attach a fresh candidate-scoped fixture verdict. One eligible server gets the task with links to the candidate and accepted ranking. Confirm the simulated label on the staff view. | `assignment.test.mjs` F1 assignment. Browser display pending. | Partial |
| 04.3 | Commit and acknowledge Aisha's task with Ben unavailable, then enable Ben. The pending candidate becomes actionable for Ben and Aisha's task ID, state and assignee persist. | `assignment.test.mjs` F1 staffing case and rehearsal | Fixture |
| 04.4 | Change demand or make the selected server busy between proposal and commit. Expect a reasoned rejection or hold, and at most one assignment for simultaneous attempts on the same server. | `assignment.test.mjs` demand and concurrent reservation cases | Fixture |
| 04.5 | After a candidate assignment, confirm the pending queue re-ranks and settles. Count model calls before and after the ensuing audit writes to detect recursive triggers. | `assignment.test.mjs` F1 staffing, `context.test.mjs`, and `eval/acceptance.test.mjs` | Fixture |

## Ticket 05 · Update physical outcome after a staff report

| Criterion | Evaluation and pass condition | Evidence | Result |
|---|---|---|---|
| 05.1 | Report `table_ready`. Server becomes free and the check completes. Physical readiness remains pending until qualifying evidence. | `outcomes.test.mjs` readiness report case | Fixture |
| 05.2 | Supply a distinct later fresh ready frame for the same session/table. Resolve physical readiness and preserve the completed task and free server. | `outcomes.test.mjs` readiness report case | Fixture |
| 05.3 | Independently inject missing, stale, contradictory, duplicate-frame and wrong-session proof. Expect no resolution. End the feed without proof and expect unresolved. | `outcomes.test.mjs` terminal case and `eval/acceptance.test.mjs` | Fixture |
| 05.4 | Both report and physical outcome are distinct for readiness and clearing. Fixture evidence and resulting outcome stay labeled simulation in the state and operator presentation. Verify separately that the staff report can communicate both ready and not ready. | `outcomes.test.mjs` readiness and clearing; connected display pending | Partial |

## Ticket 06 · Show the owner what constrained seating

| Criterion | Evaluation and pass condition | Evidence | Result |
|---|---|---|---|
| 06.1 | Replay the same window twice and compare outputs. Fixture identifies reset delay, ready but unseated capacity, size mismatch and occupied suitable capacity using supporting evidence. | `owner.test.mjs` attribution and determinism; rehearsal O1 | Fixture |
| 06.2 | Verify window, denominator, sample size, coverage, sources, evidence and supported next action. Unknown and overlapping spans reconcile without double-counting. | `owner.test.mjs` attribution and overlap cases; rehearsal O1 | Fixture |
| 06.3 | Run sparse and ambiguous histories. Expect `insufficient_evidence` and no layout recommendation from one incident. | `owner.test.mjs` sparse and ambiguous readiness cases | Fixture |
| 06.4 | Submit the summary and compare the authority snapshot to the rendered owner view. Both retain fixture and evidence limits. | `owner.test.mjs` publication and snapshot. Connected display pending. | Partial |

## Ticket 07 · Score and rehearse the integrated demo

| Criterion | Evaluation and pass condition | Evidence | Result |
|---|---|---|---|
| 07.1 | Rehearse delivered check and matched wait, F1 and F1b, staffing, outcome separation and O1. Record revision, command and mode. Confirm delivered state on the connected staff view. | `fixture/rehearsal.test.mjs` and CLI; connected staff view pending | Partial |
| 07.2 | Preset labels independently. Score raw choices before the gate and track holds, gate reasons and assignments separately for supported departure, brief absence, acknowledged reset, visibility, ready alternative and staff availability. | `fixture/rehearsal.test.mjs` and scoring mechanics pass. The CLI distinguishes trigger rejection, model choice and assignment gate results. No-eligible-staff assignments come from before and after snapshots. | Fixture |
| 07.3 | Capture matched browser renders for labeled cases, report sample count and three-second attainment. Log late, wrong, duplicate and missed cases if observed. Score expiry independently. | `fixture/timing.test.mjs` scoring mechanics; real samples pending | Blocked |
| 07.4 | Compare paired human/automation results when qualifying permitted footage exists. Otherwise explicitly mark both footage-triggered delivery and paired comparison unverified. | Rehearsal evidence gaps and [recorded footage limitation](REHEARSAL.md) | Fallback |
| 07.5 | Replay the documented fixture and verify mode is visible and scripted, actual inference on fixtures and footage-based inference have distinct provenance. | Fixtures, rehearsal report and viewer labels; live modes pending | Fixture |

## Design review of the branch

The app UI in scope is the fixture operator queue, staff work, owner summary and run evidence. The fixture serves the rehearsal team. [Part B's spec](../docs/semantic-twin-spec.md) describes the connected twin and staff experience. The branch contains no `DESIGN.md`. The [brand guide](../docs/brand.md) supplies a palette and type baseline. No prior design review was visible in the branch history.

Overall design completeness is **5/10** for rehearsal. A 10 would let a server see and complete the right task immediately, let an operator distinguish a stale suggestion from committed work, and let an owner understand the summary's limits without opening raw JSON, all on desktop and in a narrow staff viewport.

| Pass | Rating | Finding and proposed follow-up check |
|---|---:|---|
| Information architecture | 6/10 | The server action competes with the queue, owner and audit panels. At phone width, verify whether the assigned server can locate the table and act without first reading the operator queue. |
| Interaction states | 6/10 | The queue distinguishes stale, unavailable and empty. Exercise action pending, retry, rejected and stale responses in the browser. Check that the previous control disappears or becomes disabled after acceptance. |
| User journey | 5/10 | The fixture sends only `table_ready`. The [contract](../docs/05-shared-contract-draft.md#8-write-commands) also supports `table_not_ready`. A server finding a table still occupied has no truthful negative report action. The submitted outcome is visible through raw JSON, while the main staff card shows lifecycle and physical state. |
| Visual hierarchy | 6/10 | The fixture uses a consistent four-panel grid and little decoration. The owner coverage block uses raw JSON. Check whether an owner can find observed coverage, unknown time and the next action by scanning. |
| Design system | 4/10 | The wordmark and text status labels carry through. The fixture uses different colors and system typography from the published prototype guide. Confirm the intended brand scope before applying tokens. |
| Responsive and accessibility | 4/10 | Grid CSS adapts and native buttons have keyboard semantics. Verify focus retention across polling and control updates, duplicate control names, long text, status announcements and target sizes on a narrow viewport. |
| Decisions to resolve | 5/10 | Define which assigned-server control marks delivery and which selection evidence Part B captures. The aggregate view currently shares the deduplication key with the assigned-server view. |

Existing assets to reuse are the authority snapshot, stable IDs, fixture worlds, event labels and timing instrumentation. This review concerns the current branch and evaluation plan. Application fixes, visual redesign and production deployment require separate work. The checks above carry no approval to change the interface. The review used existing product requirements and code inspection. Visual mockups and interface changes were outside the requested evaluation scope.


## Observed run

Evaluated revision `3f78f31` against merge base `2017f03` on 2026-12-05. Astra independently checked all 32 ticket criteria and cleared the local fixture run with corrections to task counting, browser attribution, adapter evidence and scoring. The base suite and supplemental probes passed **79 of 79** tests. The scripted rehearsal passed with F1 at `tbl_02`, F1b at `tbl_01`, Aisha's task preserved after Ben became available, and O1 reporting 20 of 24 source seconds and three parties. The sparse case returned `insufficient_evidence`.

The positive T1 fixture recorded one call and one assignment, with **3 ms from cue to commit** in one run and assignment within expiry. The matched wait recorded one call and zero assignments. Acknowledged reset and insufficient visibility each made zero timed calls. Browser samples were **0** and three-second attainment is unmeasured. The viewer failed with `listen EPERM` on localhost, and an independent Chromium launch exited with `SIGTRAP`. The approved adapter smoke reported unavailable, so model identity, billing and credits remain unverified. The project record says neither supplied clip shows a qualifying complete departure.

**Historical scoring defect.** In [the rehearsal scorer](fixture/rehearsal.mjs#L70), the reset case reported zero inference requests and `unsupported_cue` in `gate_rejections`. Keep trigger failures separate from assignment-gate rejections. The scorer also derives `wrong` from raw-choice mismatch, `duplicate` from a rejected duplicate proposal, and `late` from expiry. Derive those delivery metrics from rendered tasks and timestamps instead. Derive staffing deltas from snapshots. The fixture report says `measured_delivery_runs: 2` alongside zero render samples. The current scorer reports two timed fixture cases and zero measured deliveries. Delivery outcomes remain unmeasured until a browser run captures an assigned-server sample.

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|---|---|---|---:|---|---|
| CEO Review | — | Strategy | 0 | Out of scope | — |
| Independent ticket review | User-requested Astra | Acceptance coverage | 1 | Completed | 32 criteria reviewed. Four interpretation corrections applied. |
| Eng Review | — | Architecture | 0 | Out of scope | Local fixture verification ran. |
| Design Review | `/plan-design-review` | Staff, operator and owner UX | 1 | Issues open | 5/10. Seven passes. No interface changes approved. |
| DX Review | — | Developer experience | 0 | Out of scope | — |

**OUTSIDE COVERAGE:** Astra completed the independent ticket review in Codex. Browser render evidence was unavailable.

**VERDICT:** Local fixture suite passed. Connected acceptance remains open and the current rehearsal scorer fails the trigger/gate separation criterion.

**UNRESOLVED DECISIONS:**

- Agree on the first actionable control and evidence required to attribute it to the assigned server.
- Agree on the fixture's intended brand scope and the staff reporting interaction for negative readiness.
- Agree on connected sample counts, evaluation denominators, live thresholds and the shared fixture.
