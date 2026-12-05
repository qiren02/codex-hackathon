# FloorMind Part C — Operations intelligence

Status: ready-for-agent

## Problem Statement

During routine service, staff have to spot changes on the floor, decide what matters now, and find someone available to act. A restaurant can look full while a party waits for a suitable table that could be reset or seated sooner. The owner needs to know which constraint was observed before deciding whether to improve turnover, change the table mix or floor layout, or add capacity.

FloorMind must fit into normal service, choose useful actions from several facts, and give the owner evidence to act on. Inference accuracy and dispatch correctness must be measurable independently.

## Solution

Run FloorMind alongside normal floor activity. From a likely departure, it can request a neutral readiness check. When parties, table availability, and competing work change, it can reconsider priority and explain the decision. Staff see actionable work through the existing or equivalent task surface. The operator can inspect the evidence and follow the outcome. The owner sees a short, evidence-backed view of the seating bottleneck, what change could address it, and the assumptions needed to estimate its value.

### Build acceptance criteria

| Capability | Observable pass condition |
|---|---|
| Automatic trigger | On a permitted normal-speed replay, a fresh likely-departure cue triggers the timed decision before stabilized vacancy, without a staff alert, manual approval, or an advance incident marker. Approved host and staff inputs can feed the workflow without duplicate entry. |
| Inference accuracy | Compare the model's structured choice with independent labels for supported departure, brief absence, reset underway, insufficient visibility, and a relevant context change. Record incorrect choices and abstentions before the dispatch gate runs. Count cases filtered before inference as trigger or policy results. |
| Contextual ranking | With two clearing candidates pending, a waiting party of four and no suitable ready alternative move the four-top ahead of the two-top. Supplying a suitable ready alternative removes that demand-based boost. Part B receives the authoritative ordered candidate IDs with evidence and a reason. A staff availability change reconsiders pending work and preserves assignments already underway. |
| Guarded dispatch | A supported readiness-check choice creates exactly one actionable task for an eligible server with the correct table, purpose, and evidence. A wait, invalid evidence or model output, expired response, dispatch hold, or unavailable staff creates no automatic assignment. The hold is recorded with a reason. Retries and competing proposals never duplicate assignments or double-book staff. |
| Outcome verification | Staff completion updates task progress while physical readiness stays unverified until qualifying later evidence supports it. Missing, stale, or contradictory evidence leaves the physical outcome unresolved. |
| Owner output | The summary distinguishes reset delay, a ready table waiting to be seated, table mix mismatch, and occupied suitable capacity when the evidence supports the distinction. It includes the observation window, coverage, evidence, and an operational change to evaluate. It reports insufficient evidence where appropriate and labels any conditional ROI estimate separately from measured results. |
| End-to-end latency | Compare correct task delivery against routine human monitoring using the same hidden onset and the same actionable endpoint. Include human noticing time. Record the first supported cue, inference start and response, assignment commit, and first actionable staff render. Report paired correct speed wins and three-second attainment separately. |

## User Stories

1. As a server, I want FloorMind to notice likely departures during ordinary service, so that I can keep serving without monitoring a camera or flagging tables.
2. As a host, I want ordinary waiting-party information to inform table priority, so that I can seat guests sooner without entering the same party twice.
3. As a server, I want a neutral check when readiness needs inspection, so that I can verify the situation without being told to clear a table on weak evidence.
4. As a server, I want the task to show the table, reason, and expected next step, so that I can act immediately.
5. As a server, I want my existing commitment to count toward availability, so that I am assigned work I can actually do.
6. As a server, I want the workload to reflect my ordinary completion report when one exists, so that I can take the next task.
7. As a host, I want a suitable ready table to reduce the urgency of resetting another table, so that the system accounts for seating alternatives.
8. As a guest, I want a suitable table made available promptly, so that avoidable reset delays do not add to my wait.
9. As an operator, I want to inspect which facts informed a recommendation, so that I can tell whether the system understood the floor.
10. As an operator, I want blocked views, stale evidence, and absent information surfaced with a reason, so that I can tell why dispatch was held.
11. As an operator, I want pending work reconsidered when new capacity or demand appears, so that the floor responds to changing needs.
12. As an operator, I want ongoing assignments preserved when the queue changes, so that servers can finish their work.
13. As an operator, I want the committed assignment or hold shown in the floor view, so that I can distinguish a recommendation from work sent to staff.
14. As an operator, I want staff reports and footage-verified outcomes shown separately, so that I can see whether the table was physically ready.
15. As an owner, I want wait time attributed to supported constraints, so that I can distinguish layout and table mix questions from operational delays.
16. As an owner, I want to see the observation window, usable cases, and unknown intervals, so that I can judge how much weight to put on the result.
17. As an owner, I want value scenarios with editable or explicitly stated inputs, so that I can judge the opportunity using my own demand, margins, and costs.
18. As an evaluator, I want the raw model choice and gate result recorded separately, so that a blocked bad proposal still counts against model accuracy.
19. As an evaluator, I want timing measured to actionable delivery for both workflows, so that I can compare the actual service handoff.
20. As an evaluator, I want recorded evidence, external inputs, and simulations visibly labeled, so that I can assess which results each input supports.
21. As an integration engineer, I want duplicate and late events to leave committed work consistent, so that retrying a request or restarting a replay cannot create extra assignments.

## Implementation Decisions

### Ownership and shared inputs

- Part A supplies an early likely-departure cue and fresh evidence independently of the stabilized vacancy transition. It owns authoritative events, snapshots, and atomic writes. Part C reads ordered events and current state, owns decision policy, and proposes actions and outcomes. Part B displays authoritative state, ranking, dispatch and verification status, and the owner output. Measure task delivery at the staff surface.
- Use stable session, incident, candidate, table, evidence, decision, and task references. A recommendation or wait must be inspectable before any task exists. A committed task links back to its candidate, when applicable, so Part B can retain selection and evidence. Part A persists these records once, and Part B consumes the same snapshot for operator and staff views.
- Use source time for footage evidence and wall time for response measurement and deadlines. Carry freshness and provenance with each fact. Keep raw footage local and send only the permitted bounded crop and necessary structured context. Use existing approved sources or labeled fixture data for external inputs.

### Decision paths and triggers

- **Timed readiness check.** A fresh, supported early-departure cue triggers one bounded OpenAI Decisions request with `gpt-6-luna` and a named choice of `check_readiness` or `wait`. Supply the permitted crop and relevant facts. Bind the request and any proposal to the current session, incident, table, evidence and Part A's absolute deadline. Keep one request in flight per incident. Handle the timed path without waiting for a contextual request to finish. A failed, refused, malformed, or expired response records a reason and cannot dispatch.
- **Contextual ranking.** Reconsider pending work when a relevant occupancy, readiness or suitability fact changes, a waiting party arrives or leaves, staff availability or commitments change, or dispatch hold is released. Coalesce related context changes without delaying the timed handler. Use two handlers in one operations worker. Heartbeats, routine evidence refreshes, and the worker's own writes do not trigger inference. Route qualifying later footage to outcome verification.
- **Ordered output.** For the two-candidate case, provide both valid candidate orders and abstention as explicit model choices. Translate the validated model choice into ordered candidate IDs and derive the next candidate from the first entry. Publish the order, decision status and freshness, a concise fact-grounded reason, and evidence references. Validate IDs against the supplied candidates. A missing or invalid model answer leaves no fresh authoritative ranking. Part B renders the order supplied by Part A. Retain the raw model choice separately from the validated result and committed action.
- **Recovery.** Consume A's ordered events with a session-scoped cursor. Record a stable identity for the logical decision and proposal so duplicates and restarts can reconcile with the authoritative record before sending work again. Discard old-session work and superseded results. Late responses cannot become actionable after expiry.

### Dispatch and outcome policy

| Situation | Expected behavior |
|---|---|
| Timed check allowed | A fresh supported departure and valid `check_readiness` choice can produce a neutral inspection before confirmed vacancy. The deterministic gate rechecks the action, table and evidence, deadline, hold, active work, and eligibility. This path uses one model call and no independent verifier. |
| Evidence or context changes | A returning guest, blocked view, or expired evidence invalidates the timed proposal. A changed candidate set, waiting demand, or suitable ready alternative can invalidate a contextual order. A staff availability change can hold assignment while the current ranking remains valid. An unrelated revision alone is allowed. |
| Assignment held or contested | Part A revalidates the relevant facts inside the same transaction that reserves a server and records the task. A held recommendation stays visible with a reason. Releasing a hold triggers reevaluation and does not itself assign work. Preserve active assignments. Competing proposals, repeated events, and retried writes never create a duplicate task or a second active assignment for the same incident. |
| Physical clearing proposed | Require confirmed `needs_clearing` and stronger evidence. When deterministic checks cannot establish the claim, require independent verification. If that verification is unavailable, record the recommendation and hold physical dispatch. A successful dispatch gate is not an independent verifier verdict. |
| Follow-up | A staff report can complete the neutral inspection. Mark physical readiness verified only with fresh, qualifying later evidence from the same session and table that supports the expected outcome. Missing, stale, or contradictory evidence leaves the outcome unresolved. |

### Owner output

- Calculate counts, durations, and coverage deterministically from event history for one authoritative capacity and service summary. Distinguish a suitable table waiting for reset, a ready table waiting to be seated, a table-size mismatch, and all suitable capacity already occupied. Track unknown and overlapping intervals without double-counting them. Attach the sample size, time window, sources, and evidence for the suggested next action. Part B renders the summary from shared state.
- Tie the suggestion to the apparent constraint. For example, repeated reset delay supports reviewing staffing or task handoffs. Repeated unmet demand for a particular party size supports evaluating the table mix or layout. Show insufficient evidence when the observations cannot distinguish them. One incident is an illustration and cannot establish a layout recommendation.
- Calculate an optional value scenario from supplied inputs or clearly labeled assumptions. Estimate operating benefit as incremental seatings that demand could fill × contribution per seating, less incremental operating cost over the same period. If a positive investment cost and evaluation period are supplied, estimate ROI as (operating benefit − investment cost) ÷ investment cost. Keep the model's interpretation grounded in calculated facts and label estimates separately from observed results.

## Testing Decisions

- **Connected replay through operator and staff views, ending with the owner summary.** This is the primary test seam. Verify one delivered check, one correct wait, the four-top priority change and ready-alternative case, a staff availability change, and separate report and physical outcome states. Verify Part B's rendered state and the owner summary. Label fixture and external inputs. Use Part B's fixture approach for queue and status behavior and the shared replay approach for perception and timing.
- **Public state, decision, and task records for deterministic checks.** Exercise duplicate events, restart and old-session recovery, competing proposals, expired responses, returning guests, blocked or stale evidence, a changed ready alternative, unavailable staff, unrelated revisions, and premature resolution. Check event records, hold reasons, committed assignments and outcome status. Verify that a contextual request in flight does not block the timed handler and that heartbeats and decision writes do not trigger another inference. Check the owner summary for reset delay, unsuitable table mix, overlapping intervals, and insufficient coverage. If the optional value calculation is built, verify it with known inputs. Part A's draft fixture and public-API cases are prior art.
- **Model accuracy before the gate.** Label the expected choices independently before running the real model. Use matched scenarios that change one relevant fact at a time. Include a departure requiring inspection, brief absence, reset underway, insufficient visibility, a party of four with and without a ready alternative, no eligible server, and a newly eligible server. Keep expected answers outside runtime inputs. Report correct and incorrect model choices, appropriate abstentions, invalid outputs, and pre-inference holds. Report gate rejections and actionable assignments separately. A fixture using actual inference can verify decisions against fixture inputs. Claims about footage-based inference require actual runs against labeled permitted footage.
- **Paired timing.** Use normal-speed untrimmed replay with ordinary activity and a predefined observation window. Hide the evaluator's onset annotation, target table, cropped evidence, and AI alerts from the human. Give both paths comparable dispatch conditions and use the same staff view. Record wall-clock timestamps for incident onset, first supported cue, inference start and response, assignment commit, and first actionable staff render. Report correct paired wins, medians with denominators, three-second attainment, and late, wrong, duplicate, and missed cases. Report expected holds separately and agree on the evaluation counts and pass thresholds before collecting results.

## Out of Scope

- Production deployment and integrations, automatic venue redesign, autonomous pricing, POS, kitchen coverage, and automatic staff identity or availability inference from video.
- Mandatory physical clearing dispatch in the timed readiness-check path. A separate clearing action requires stronger evidence and separate measurement.
- Guaranteed optimal service, revenue uplift, causal claims from prerecorded footage, or quantified ROI without inputs and an evaluation period.

## Integration sign-off

| Boundary | Exact examples to freeze |
|---|---|
| A → C | Early departure with session, incident, table, evidence reference, source time, and server-owned expiry. Relevant readiness, demand and staff changes plus session reset and cursor recovery. |
| C → A | No-task decision, validated contextual order with evaluated facts and references, action request and assigned or held response, physical verification or unresolved outcome, and owner summary. Confirm candidate creation and retirement, and how candidate identity links to an assigned task. |
| A → B | A complete snapshot with an unassigned recommendation, current or stale ranking, dispatch hold or rejection, committed task and assignee, staff progress, independent verification when available, physical outcome, and owner summary with coverage. Align when the staff view records first actionable render. |

Freeze one versioned contract and one shared JSON fixture with Parts A and B. Confirm exact command and snapshot fields, candidate ownership, freshness and deadline settings, evidence requirements, evaluation thresholds, footage and crop permissions, and runtime access at kickoff.

## Six-hour build window

| Elapsed | Milestone |
|---|---|
| **0:00–0:30** | Freeze shared payloads and fixture. Smoke-test the runtime endpoint, model and credits with permitted image input. Check structured choice, latency, and timeout behavior. |
| **0:30–1:45** | Establish event consumption and decision writes, then connect the early departure through to one actionable staff task. Verify an expected wait and an expired response. |
| **1:45–3:00** | Integrate contextual ranking, ready alternatives, dispatch hold, and staff availability changes. |
| **3:00–3:45** | Connect outcome verification and the compact owner summary. |
| **3:45–5:15** | Run matched model cases, deterministic gate checks, and paired human timing. Resolve integration issues. |
| **5:15–6:00** | Freeze features, rehearse, verify the labeled fallback, and submit. |

If the endpoint or model is unavailable, use a team-approved permitted substitute and record it. If there is no approved substitute, use labeled fixtures to exercise policy and UI only. If permitted footage is unavailable and the runtime is available, use labeled fixture inputs with real model decisions. Mark footage-based inference, latency and human comparison results as unverified when the required runs cannot be performed. Defer interactive ROI tooling before cutting the compact owner summary.
