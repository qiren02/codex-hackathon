# Project Contract Agreement

The A/B/C interfaces and shared fixture still need team sign-off. Use the [consolidated integration agreement](build-contract.md) for the implementation baseline and open decisions. It builds on the [shared contract draft](05-shared-contract-draft.md).

## Cross-module handoff

| Owner | What to agree on before independent integration |
|---|---|
| **A · Perception and shared state** | Exact early-departure event with session, incident, table, evidence, source-time, and server-owned expiry fields. Exact requests and responses for decisions, pending candidates, atomic assignment, and outcome updates. A serves authoritative snapshots. |
| **C · Operations intelligence** | Raw model choice, validated order, evaluated facts, reason and evidence references, and the separately recorded gate result. Preserve the candidate ID when a task ID is created. Publish the owner summary through shared state. |
| **B · Spatial and staff interfaces** | One full snapshot covering a recommendation with no task ID, a held recommendation, an assignment, staff progress, and a verified or unresolved outcome. Render the authoritative order and keep a valid queue visible during a hold. The staff view counts first actionable render for committed work. |

Freeze **one versioned contract and one shared JSON fixture**. Confirm candidate ownership and retirement, decision invalidation rules, evidence requirements for each task, cursor recovery after session reset, actual endpoint and billing access, footage and crop permissions, and evaluation denominators and pass thresholds.
