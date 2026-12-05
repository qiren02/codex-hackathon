# 01 · Record a timed wait

**Blocked by** None

**Status** resolved

## Spec

Process one `likely_departure` cue from Part A's session-scoped event feed and publish a timed decision that the operator can inspect. A bounded decision request chooses `check_readiness` or `wait`. Start by making the wait path work with no new candidate or task. Reuse the same decision path for an approved live runtime and a labeled fixture response.

**Handoff** Agree with A on one shared fixture and its cue envelope, including session, incident, table, evidence, source time, and server-owned expiry. Use A's read and decision-write APIs, with a fixture double available for C development. Agree with B on how the no-task decision appears in its snapshot.

## Acceptance criteria

- [x] A labeled cue from the current session reaches C and produces one persisted timed `wait` decision with a reason, source evidence and no candidate or actionable task.
- [x] A duplicate cue or replayed cursor produces no second logical decision or model request for that incident. A session reset retires old in-flight work and C resumes from the new session's cursor.
- [x] Smoke-test the specified runtime, model, billing and credits with permitted input. Record the structured choice, elapsed wall time and timeout result, or record which access is unavailable and show the labeled fixture fallback.
- [x] A refused, malformed or timed-out response produces an inspectable failure reason and no work. Raw choice and gate outcome can be inspected separately.

## Comments

Fixture wait and guard cases passed. Runtime smoke recorded the unavailable approved adapter and used the labeled scripted fallback.
