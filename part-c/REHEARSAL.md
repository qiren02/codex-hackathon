# Part C rehearsal

The in-process rehearsal used the simulated Oshxona world, the v0.8 fixture authority and scripted decisions. The fixture authority ran the assignment checks and stored the authoritative snapshots. The operator and staff display use those snapshots. Fixture verifier verdicts and physical outcomes carry simulation provenance.

| Run | Observed fixture result |
| --- | --- |
| T1 | A supported departure cue produced one neutral readiness check. A brief-absence cue produced a recorded wait with zero work. Reset underway and blocked visibility were stopped before inference. An unavailable server produced zero actionable tasks. |
| F1 | The two-top led until a party of four arrived with no suitable ready alternative. The four-top rose to first. Dispatch release alone produced no task. A fresh simulated verdict enabled assignment to Aisha. Ben received the remaining work after becoming available and receiving fresh candidate verification. Aisha kept the acknowledged assignment. |
| F1b | A suitable ready four-top removed the demand boost. The two-top stayed first under dispatch hold. |
| Outcomes | The readiness report completed staff work and freed the server. A distinct later frame resolved the simulated physical result. Clearing also retained a separate report and physical result. The terminal no-evidence case remained unresolved. |
| O1 | The full owner summary covered 20 of 24 source seconds across three waiting parties and reported four constraint types. The sparse history returned insufficient evidence. |

## Run record

Run from the repository root:

```sh
node --test part-c/*.test.mjs part-c/fixture/*.test.mjs
node part-c/fixture/rehearsal.mjs
```

At code revision `961eede`, the suite passed all 68 tests and the rehearsal exited successfully. The supported T1 fixture had one model call and one assignment. Cue to commit was 2 ms in this single in-process sample. The wait had one model call and zero assignments. Reset underway and blocked visibility each made zero timed model calls. The rehearsal emits revision, labels, raw choices, gate results and timing as JSON. The O1 fixture uses a provisional threshold of three evidenced waiting parties and at least 25% of the source window covered. The fixture service uses the contract's proposed 20-second assignment deadline.

## Verification still open

- The approved inference adapter was unavailable, so model access, billing and credits could not be checked. Recorded choices exercise the fixture flow. Live inference accuracy remains unmeasured.
- Localhost binding returned `EPERM`. Chrome and the cached Chromium headless shell stopped during startup. First actionable browser render was unmeasured with zero browser samples. The instrumented fixture viewer records that timestamp when it can run.
- The provided replay clips contain no qualifying complete departure. Footage-triggered delivery, three-second attainment in service and paired human comparison remain unverified.
- The team still needs to run the shared Part A and Part B implementation with the approved fixture, confirm the provisional coverage thresholds and freeze the remaining wire decisions.
