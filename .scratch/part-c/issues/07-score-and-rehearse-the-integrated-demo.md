# 07 · Score and rehearse the integrated demo

**Blocked by** [04](04-assign-pending-work-as-staff-become-free.md), [05](05-update-physical-outcome-after-a-staff-report.md), [06](06-show-the-owner-what-constrained-seating.md)

**Status** fixture rehearsal passed · connected verification open

## Spec

Run the connected Part C demo from the shared fixtures through A and B. Capture one short run record with what was shown, what was measured, and which checks lacked evidence. Prioritize T1, the paired ranking scenarios, staff reassignment protection, outcome separation, and the owner summary. Rehearse the labeled fallback separately.

**Handoff** A supplies the fixture runner and authoritative records. B verifies the operator and staff screens and supplies first actionable render timestamps. Agree sample counts and pass thresholds before scoring.

## Acceptance criteria

- [x] A rehearsal shows one delivered T1 check and one matched wait, F1 and F1b, one staff availability change without changing underway work, separate staff and physical outcomes, and O1. Record the revision, run commands, mode and observed result.
- [x] Label expected choices before inference and keep them outside runtime input. Score raw model choices separately from pre-inference holds, gate rejections and actionable assignments. Cover supported departure, brief absence, reset underway, insufficient visibility, the ready alternative and staff availability.
- [ ] Record cue-to-first-actionable-render wall time, sample count and three-second attainment for the labeled fixture runs. Include late, wrong, duplicate and missed outcomes when observed. Assignment expiry is reported separately.
- [x] If qualifying permitted footage is available, use normal-speed replay and a hidden onset for the paired human comparison, with the same staff surface and comparable dispatch conditions. Otherwise record footage-triggered delivery and paired comparison as unverified.
- [x] The fallback can be replayed from documented inputs and is visibly labeled. Any actual model run on fixture inputs is identified separately from a scripted model response and from footage-based inference.

## Comments

The integrated in-process rehearsal ran the labeled cases and recorded the outcomes. The separate Part A and Part B implementation and the browser capture still need a connected run. The current environment blocked browser startup and no approved inference adapter was available. Footage-triggered delivery and paired human comparison remain unverified.
