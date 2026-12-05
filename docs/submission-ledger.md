# FloorMind submission ledger

## Current status

All three workstream PRs are merged. The combined browser rehearsal passed on [the tested application commit](https://github.com/qiren02/codex-hackathon/commit/ac302931fbe9145f9418449db2a06d95da6a974546083bf35809dfa66a783322) on public `main`. Submission remains open.

- **Part A · Perception and state.** The merged API passed 118 Python checks. Two checks that require optional vision dependencies were skipped. [PR #3](https://github.com/qiren02/codex-hackathon/pull/3)
- **Part B · Spatial Twin.** The production build and all 26 checks passed. The final review fixes cover malformed snapshots, fresh state before retry, keyboard focus, committed-task evidence, and guest-request markers in the 2D fallback. [PR #1](https://github.com/qiren02/codex-hackathon/pull/1)
- **Part C · Operations intelligence.** All 87 Node checks passed on the equivalent combined build. [PR #2](https://github.com/qiren02/codex-hackathon/pull/2)

## Submission checklist

Aim to submit by **4:15 PM MYT on 5 December 2026**. Use the form’s **4:30 PM MYT** cutoff. [Submission form](https://forms.gle/P5uvgRbM5CDuy7DY8)

| Form item | Status |
|---|---|
| Group number | 13 |
| Team name | XYNESE |
| Product name | FloorMind |
| Point of contact and email | Pending. Enter directly in the form. |
| Project write-up | Paused. Maximum 1,500 characters. Cover the problem, built solution, build direction and use of Codex. |
| Build direction | Proposed direction is **AI-Native Products & Operations**. |
| Public repository | [qiren02/codex-hackathon](https://github.com/qiren02/codex-hackathon) |
| Optional demo URL | [Public prototype](https://floormind-shift-demo.nishynair.chatgpt.site/). It uses labeled fixtures. |
| Existing personal or open-source project | Confirm event-day provenance with the team. If required by the form, include the original link and describe the hackathon work. |
| Final submission | Confirm the submitter and keep the receipt. |

## Demo evidence

The combined run used the actual Part A HTTP API, Part C worker and Part B browser interface, with scripted decisions and controlled inputs. Google Chrome passed all four operator and staff scenarios on the tested application commit.

- **Party of four.** Checking in the party moved the four-top ahead of the two-top. The Twin focused the four-top and displayed cited evidence. Releasing dispatch left clearing unassigned because independent verification was required.
- **Ready alternative.** With a suitable four-top already ready, Chrome confirmed that the refreshed ranking kept the two-top first with the same waiting party.
- **Readiness check and wait.** A controlled cue reached Aisha’s actionable staff view. Acknowledging it enabled the outcome control. The matched wait created zero tasks. The expired-cue HTTP case also created zero tasks.
- **Owner summary.** The shared HTTP run verified available, insufficient and unavailable summaries, including coverage when a same-state observation refreshed the evidence.
- **Evidence limits.** The approved live model adapter and physical-event-to-staff timing remain unverified. A fixture cue, a direct API response and a real physical event measure different things. The supplied replay and controlled scenarios have separate provenance.

Use the [demo run sheet](part-b-demo-run-sheet.md) and [Part B eval scorecard](part-b-evals.md) for rehearsal. Keep the labeled fixture demo available as a fallback.

## Chrome test notes

- **Controlled cue label.** The readiness test uses replay mode to exercise the server’s gate. The header reads “CCTV replay” even though the test uses a simulated departure cue and a schematic crop. Label the input explicitly if this test appears in the demo.
- **Replay freshness.** On the first attempt Chrome took long enough to start that the fixture went stale. The app marked observations stale. Warming Chrome before feeding the fixture gave a stable run.
- **Ranking refresh.** Immediately after the host checks in the party, the queue can briefly show its previous order and explanation with the “Ranking stale” label. Wait for the current explanation before showing the matched comparison.
- **Stage layout.** At 1440 × 900, some table labels overlap with Follow priority enabled, and the evidence crop can fall below the fold. Both the selected table and the rank change remain visible.
- **Browser noise.** Chrome requests an absent favicon. Three.js warns that `THREE.Clock` is deprecated. Neither interrupted the scenario. No uncaught page errors were recorded in the completed run.

## Presentation direction

Frame FloorMind around a decision any restaurant team can recognize. Two tables need clearing and the two-top is first. A four-person party checks in. A ready two-top cannot seat them, so the four-top moves up and the Twin shows why. Then show the comparison with another four-top already ready. The same party no longer changes the priority.

For an independent owner, FloorMind can give a new team member enough context to make a good call during a rush. For a larger restaurant, it gives the host and servers a shared picture of priorities and commitments. Show how an action reaches staff and when the system holds for evidence. The event build demonstrates this workflow at one venue.

## How we used Codex

We used a visual prototype to agree on interactions, a shared contract to let all three workstreams build in parallel, and small tickets with acceptance checks. Independent review and browser verification helped turn defects into regression tests.

A useful example for the judges is the ranking handoff. Paper tracing and a real HTTP check revealed a ranking request that returned HTTP 200 without publishing a usable queue. The final acceptance check verifies that the rank was published and that the returned snapshot contains the expected order. Describe the process benefit without assigning a numerical speedup.

- [Shared build contract](build-contract.md)
- [Part A evaluation](part-a-evaluation.md)
- [Part B evaluation](part-b-evals.md)
- [Part C acceptance evaluations](../part-c/ACCEPTANCE-EVALS.md)
- [Organizer event page](https://luma.com/rugks7th)
