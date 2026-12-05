# FloorMind shared build contract

**Status: proposed integration baseline. Parts A, B and C still need to sign off.**

Use the [merged v0.8 draft](05-shared-contract-draft.md) for the exact payloads, commands, endpoints and examples. This document records the common implementation baseline and the decisions that still need approval. Keep payloads in one place. Once a decision is approved, update v0.8 and the decision status here together.

Source specs: [Part A](04-part-a-perception-spec.md), [Part B](semantic-twin-spec.md), [Part C](06-part-c-operations-intelligence-spec.md), and the [team agreement](Project%20Contract%20Agreement.md).

## What each agent builds

| Owner | Writes or publishes | Reads and verifies |
|---|---|---|
| **A · Perception and state** | Publishes observations, feed health and evidence. Owns the single state writer, revision and event cursor, and validates and commits commands in a transaction. | Uses the shared venue and runs replay and fixture inputs through the same write path. Verifies that rejected commands leave state unchanged. |
| **B · Spatial and staff** | Sends supported host, staff and operator commands. Records when a committed assignment first becomes actionable in the staff UI. | Reads venue and complete snapshots through one adapter. Shows supplied rank, reasons, evidence, hold status, staff work and owner summary. |
| **C · Operations intelligence** | Publishes structured decisions, ordered candidate IDs, reasons, evaluated facts and evidence references. Proposes assignments and submits the owner summary. | Reads session-scoped events and authoritative state. Reconsiders pending work on relevant external changes. A validates writes and records the resulting gate decision. |

## Integration rules

- Use one shared venue and stable physical table IDs. Keep incident, decision, candidate, task and evidence IDs separate. Rank candidates. A creates a task ID only when assignment commits and preserves the candidate reference.
- Start B with `GET /venue` and complete `GET /state` snapshots. The proposed B interval is 500 ms. C reads session-scoped `GET /events`; the proposed interval is 250 ms. Apply newer revisions within a session. On a confirmed session change, retire old requests and reset the cursor, selection and evidence.
- Keep observation, decision, independent verification, assignment validation, staff report and physical outcome visible as distinct facts. A dispatch hold still allows recommendations. An acknowledged assignment keeps its assignee. A staff report releases the staff commitment under the lifecycle rules and leaves physical resolution open.
- Keep video replay, fixture events, external inputs, live model output and deterministic check outputs labeled. A clip displayed in Live Feed does not establish any connection to the current state without a matching session and evidence reference. Fixture replay and live replay share interfaces.
- The Twin, Live Feed and Raw Data tabs use the same accepted state where relevant. Home resets the camera and selection. Ask the agent uses labeled sample answers until C supplies an approved query interface.

## Shared checks

- **R1:** Confirm two observable table mappings against the reference. Where live transitions are supported, match the table, camera and source time in replay evidence. Mark unsupported coverage separately.
- **F1 and F1b:** Keep both clearing candidates pending while dispatch is held. Compare a party-of-four arrival with and without a suitable ready alternative. Release dispatch and display the policy-authorized commit or explicit hold. Free another eligible server and verify pending work can change without reassigning acknowledged work.
- **T1:** Run an actionable readiness check and a matched wait case with zero new actionable tasks. Measure wall-clock cue or physical onset to the first actionable staff control. Label fixture timing separately. About three seconds is the delivery target. Apply the separate assignment deadline from v0.8.
- **O1:** Show C's supplied coverage, constraints and recommendations with the evidence and limits. Keep business calculations upstream.

## Sign-off required

1. **A + B + C:** Freeze exact API paths, polling intervals, session reset and cursor recovery, physical IDs, footage permissions, evidence access, and one shared JSON fixture. Confirm the evaluation sample and success thresholds.
2. **A + C:** Use v0.8's proposed stricter clearing gate until sign-off. Physical clearing requires a candidate-scoped supported verifier verdict. A neutral readiness check may use deterministic validation as specified. Confirm candidate ownership and retirement, decision invalidation, and whether candidate mutations trigger one coalesced C follow-up while routine C audit writes do not.
3. **A + C:** Freeze the owner-summary write envelope. Include status, window, sample size, source and evidence, the four constraint categories, unknown and overlap handling, and next action. Confirm how insufficient evidence is encoded.
4. **B + C:** Confirm the Ask interface only if it fits the build window. For T1, confirm fixture reporting and keep any real onset or paired human comparison results open until measured.
