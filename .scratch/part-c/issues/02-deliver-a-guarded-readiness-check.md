# 02 · Deliver a guarded readiness check

**Blocked by** [01](01-record-a-timed-wait.md)

**Status** implemented · browser verification open

## Spec

Turn a fresh supported early-departure cue into one neutral readiness check for an eligible server. C supplies its deterministic policy checks to Part A and proposes through the shared action route. A performs the live checks and commits the task and server reservation in one transaction. B shows committed work on the staff surface. Keep this path to one model call and let it proceed while a contextual request is in flight.

**Handoff** A owns persistence and assignment commit. B owns the first actionable render and its timestamp. Agree with A on which stored timed decision authorizes the action and the server's rejection responses.

## Acceptance criteria

- [x] Given an open, fresh departure cue, a valid `check_readiness` choice and one eligible server, the staff view shows exactly one actionable neutral task with the correct table, reason and evidence. The task links to its incident and candidate.
- [x] A matched `wait`, expired response, returning guest, blocked or stale evidence, dispatch hold, or unavailable or busy server creates zero actionable tasks. The authoritative result identifies the hold or rejection reason.
- [x] A repeated proposal, restart after a write with an unknown result, or competing proposal causes no duplicate task or double booking. Old-session work is discarded. An unrelated revision alone leaves an otherwise valid proposal eligible.
- [x] C keeps the incident, accepted decision, evidence and server-owned deadline bound through the commit attempt. A reply after expiry cannot become actionable.
- [x] With a contextual model request in flight, a fresh timed cue still reaches its decision and assignment path without waiting for that request to finish.
- [ ] The run records cue wall time, model start and response, commit and first actionable browser render with a shared incident or task ID. Fixture timing is labeled. The three-second delivery goal and assignment expiry are recorded separately.

## Comments

The authoritative fixture snapshot and staff projection passed. The browser capture is instrumented. First actionable render remains open because this environment denied localhost listening and browser startup.
