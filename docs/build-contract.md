# FloorMind shared build contract

**Status: Parts B and C approved the proposed baseline. Part A is pending. Shared implementation sign-off remains open.**

## Team sign-off

- **Reviewed revision:** `0657d091a8ee5e34151154e971c3b5e22b801b5bc2da8242a88fd5e3cfd60a2e`
- **Schema under review:** [Merged v0.8 draft at the reviewed revision](https://github.com/qiren02/codex-hackathon/blob/0657d091a8ee5e34151154e971c3b5e22b801b5bc2da8242a88fd5e3cfd60a2e/docs/05-shared-contract-draft.md)
- **Shared fixture:** Path and contents pending team agreement.

| Workstream | Owner | Status |
|---|---|---|
| A · Perception and shared state | Part A owner | Pending |
| B · Spatial and staff | Nishynair | Approved for the reviewed revision |
| C · Operations intelligence | xieyi-bit | Approved for the reviewed revision |

Part A can record approval of the reviewed revision in this table or in a linked GitHub review. If the schema or policy changes, record the new revision and renew the affected approvals before marking the contract approved for implementation.

Use the [merged v0.8 draft](05-shared-contract-draft.md) for the exact payloads, commands, endpoints and examples. This document records the common implementation baseline and the decisions that still need approval. Keep payloads in one place. Once a decision is approved, update v0.8 and the decision status here together.

Source specs: [Part A](04-part-a-perception-spec.md), [Part B](semantic-twin-spec.md), and [Part C](06-part-c-operations-intelligence-spec.md).

## What each agent builds

| Owner | Writes or publishes | Reads and verifies |
|---|---|---|
| **A · Perception and state** | Publishes observations, feed health and evidence. Owns the single state writer, revision and event cursor, and validates and commits commands in a transaction. | Uses the shared venue and runs replay and fixture inputs through the same write path. Verifies that rejected commands leave state unchanged. |
| **B · Spatial and staff** | Sends supported host, staff and operator commands. Records when a committed assignment first becomes actionable in the staff UI. | Reads venue and complete snapshots through one adapter. Shows supplied rank, reasons, evidence, hold status, staff work and owner summary. |
| **C · Operations intelligence** | Publishes structured decisions, ordered candidate IDs, reasons, evaluated facts and evidence references. Proposes assignments and submits the owner summary. | Reads session-scoped events and authoritative state. Reconsiders pending work on relevant external changes. A validates writes and records the resulting gate decision. |

## Freeze examples together

- **Part A:** Confirm the early-departure cue fields for session, incident, table, evidence, source time and server-owned expiry. Provide request and response examples for decisions, candidate updates, atomic assignment and outcomes.
- **Part C:** Record the raw model choice, validated order, evaluated facts, reasons and evidence references. Store the assignment gate result separately.
- **Part B:** Use one full snapshot example that shows a recommendation without a task ID, a held recommendation, a committed assignment, staff progress and verified or unresolved outcome. Keep a valid ranked queue visible during a hold.

## Integration rules

- Use one shared venue and stable physical table IDs. Keep incident, decision, candidate, task and evidence IDs separate. Rank candidates. A creates a task ID only when assignment commits and preserves the candidate reference.
- Start B with `GET /venue` and complete `GET /state` snapshots. The proposed B interval is 500 ms. C reads session-scoped `GET /events`; the proposed interval is 250 ms. Apply newer revisions within a session. On a confirmed session change, retire old requests and reset the cursor, selection and evidence.
- Keep observation, decision, independent verification, assignment validation, staff report and physical outcome visible as distinct facts. A dispatch hold still allows recommendations. An acknowledged assignment keeps its assignee. A staff report releases the staff commitment under the lifecycle rules and leaves physical resolution open.
- Keep video replay, fixture events, external inputs, live model output and deterministic check outputs labeled. A clip displayed in Live Feed does not establish any connection to the current state without a matching session and evidence reference. Fixture replay and live replay share interfaces.
- The Twin, Live Feed and Raw Data tabs use the same accepted state where relevant. Home resets the camera and selection. Ask the agent uses labeled sample answers until C supplies an approved query interface.

## Shared checks

- **R1 and R1b:** Replay Oshxona clips `202812` and `202702` in separate sessions with the same venue, camera and table IDs. Verify observable table mappings against the reference. Match the table, camera and source time in replay evidence and label coverage gaps. Neither clip establishes a full departure or verified readiness.
- **F1 and F1b:** Keep both clearing candidates pending while dispatch is held. Compare a party-of-four arrival with and without a suitable ready alternative. Release dispatch and display the policy-authorized commit or explicit hold. Free another eligible server and verify pending work can change without reassigning acknowledged work.
- **T1:** Run an actionable readiness check and a matched wait case with zero new actionable tasks. For qualifying footage, measure wall-clock physical onset to the first actionable staff control. The delivery target is about three seconds. Report fixture cue-to-delivery timing separately and leave real triggering and paired human comparisons unverified until measured. Apply the separate assignment deadline from v0.8.
- **O1:** Show C's supplied coverage, constraints and recommendations with the evidence and limits. Keep business calculations upstream.

## Decisions to close before the team freeze

1. **A + B + C:** Freeze one versioned contract and one shared JSON fixture. Confirm API paths, polling intervals, session reset and cursor recovery, physical IDs, per-task evidence requirements, and permission to use footage and share crops. Smoke-test the actual inference endpoint and confirm billing access and available credits. Agree on evaluation denominators and pass thresholds.
2. **A + C:** Use v0.8's proposed stricter clearing gate until sign-off. Physical clearing requires a candidate-scoped supported verifier verdict. A neutral readiness check may use deterministic validation as specified. Confirm candidate ownership and retirement, decision invalidation, and whether candidate mutations trigger one coalesced C follow-up while routine C audit writes do not.
3. **A + C:** Freeze the owner-summary write envelope. Include status, window, sample size, source and evidence, the four constraint categories, unknown and overlap handling, and next action. Confirm how insufficient evidence is encoded.
4. **B + C:** Confirm the Ask interface only if it fits the build window. For T1, confirm fixture reporting and keep any real onset or paired human comparison results open until measured.
