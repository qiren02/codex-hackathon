# 05 · Update physical outcome after a staff report

**Blocked by** [02](02-deliver-a-guarded-readiness-check.md)

**Status** resolved

## Spec

Close the staff side of a timed readiness check on the server's report. C follows later table evidence and submits the appropriate outcome through A. Display staff completion and physical outcome separately. Apply the same evidence rule to clearing work when the fixture assignment path is available.

**Handoff** B reports staff completion through A. A publishes the report, new table evidence and task outcome fields. C uses the shared resolve or unresolve route and tests the resulting snapshot.

## Acceptance criteria

- [x] Staff reporting `table_ready` completes the readiness check and frees the server. Physical readiness remains pending or unresolved until evidence qualifies.
- [x] A distinct later frame with fresh supported readiness for the same session and table updates the physical outcome. The readiness-check task stays completed and the server stays free.
- [x] Missing, stale, contradictory, duplicate-frame or wrong-session evidence never produces a resolved outcome. A terminal no-evidence fixture case shows unresolved.
- [x] Fixture evidence and its outcome remain labeled as simulation. When the clearing fixture is available, staff report and the later clearing resolution are also shown as distinct states.

## Comments

The composed fixture worker kept staff completion separate from physical readiness for both check and clearing tasks. Later matching simulated evidence resolved the physical outcome. The terminal run without qualifying evidence remained unresolved.
