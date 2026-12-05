# 03 · Re-rank work when a party arrives

**Blocked by** [01](01-record-a-timed-wait.md)

**Status** resolved

## Spec

Use current authoritative facts to propose pending candidates for tables that need clearing and publish the order while dispatch is held. In the two-candidate case, give the model both permitted orders and an abstention option. Use the supplied order in Part B's queue. C handles relevant changes and lets Part A validate the ranking against the live state.

**Handoff** A supplies current readiness, demand, candidate and staff state. Use F1 and F1b with the same IDs and timings and explicit fixture refreshes. At the ranking checkpoint, change only the suitable alternative's readiness.

## Acceptance criteria

- [x] With the two-top and four-top pending, the initial F1 queue shows the two-top first. A party of four with no suitable ready alternative raises the four-top and explains the demand, readiness and capacity facts behind it.
- [x] The matched F1b case has a suitable ready four-top and removes that demand boost. Both cases keep two unassigned candidates visible until dispatch release.
- [x] The accepted ranking contains a complete, unique order of current candidate IDs with reasons and evidence. The raw model choice is inspectable separately. An invalid, abstained or stale answer produces no fresh actionable order, and B can label the previous ranking stale.
- [x] Changing relevant candidate, demand or suitability facts during inference invalidates a superseded result. Routine heartbeats, same-state refreshes and decision audit writes produce no new ranking request. Relevant candidate mutations coalesce into one follow-up per agreed state change.

## Comments

The matched F1 and F1b runs preserved the held queue and changed priority only with no suitable ready alternative. Stale and invalid choices remained audit records.
