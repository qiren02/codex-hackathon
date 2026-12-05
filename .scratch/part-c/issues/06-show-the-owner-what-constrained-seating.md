# 06 · Show the owner what constrained seating

**Blocked by** None

**Status** resolved

## Spec

Calculate a compact owner summary from an ordered fixture event history while the other tickets build their live paths. Count evidenced waiting intervals and distinguish reset delay, ready capacity waiting to be seated, table-size mismatch, and suitable capacity already occupied. Send the result through Part A's owner-summary write so B can render it from shared state.

**Handoff** Agree with A and B on one available and one insufficient-evidence snapshot. Use the v0.8 route and agree the coverage shape, units, denominator and overlapping-interval handling before integration.

## Acceptance criteria

- [x] The same input window produces the same summary. Labeled fixtures demonstrate all four constraint categories where evidence supports them, including reset delay and table-size mismatch.
- [x] The summary includes the observation window, sample size or denominator, coverage, sources, evidence references and one supported next action. Unknown time is explicit, and overlapping intervals are counted only once in the total.
- [x] A sparse or ambiguous history produces `insufficient_evidence`. One incident alone does not produce a layout recommendation.
- [x] C submits the summary and the authoritative snapshot exposes it to B. The displayed summary retains its fixture source and evidence limits.

## Comments

The owner summary round-tripped through the fixture authority. The complete case covered 20 of 24 source seconds across three waiting parties. The sparse case published insufficient evidence.
