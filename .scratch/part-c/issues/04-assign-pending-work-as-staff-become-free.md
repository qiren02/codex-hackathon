# 04 · Assign pending work as staff become free

**Blocked by** [03](03-rerank-work-when-a-party-arrives.md)

**Status** resolved

## Spec

After hold release, reconsider the ranked queue through A's assignment gate. Keep a physical clearing candidate pending with an explicit reason when no usable candidate-scoped verification exists. Demonstrate real assignment behavior with a labeled fixture verdict, then free another eligible server and reconsider the remaining clearing candidate.

**Handoff** A applies C's deterministic policy in the commit transaction. Agree which saved ranking authorizes assignment and what happens when it or staff eligibility changes. Use the clearing candidates already in F1 for the staff-availability step. Refresh fixture facts and reverify before each commit when needed.

## Acceptance criteria

- [x] Releasing the hold schedules one reconsideration and creates no task on its own. Without a usable supported verdict, C leaves the clearing recommendation visible with `verification_required`.
- [x] With fresh, labeled candidate-scoped fixture verification, the eligible server receives one task linked to its candidate and the accepted ranking. The fixture verdict is displayed as simulated.
- [x] While Aisha is committed and Ben is unavailable, additional work remains pending. When Ben becomes eligible, C reconsiders that work, and Aisha's acknowledged assignment and assignee remain intact.
- [x] If the selected server becomes busy or the ranking becomes stale before commit, the assignment is rejected or held with its reason. Concurrent attempts for one free server produce at most one assignment.
- [x] A relevant candidate state change after assignment re-ranks the remaining queue without recursive requests from audit writes.

## Comments

F1 passed through the fixture gate. Release preserved the recommendation while verification was missing. Fresh simulated verdicts produced assignments for Aisha and Ben, preserved Aisha’s acknowledged task, and left stale or competing requests without a second assignment.
