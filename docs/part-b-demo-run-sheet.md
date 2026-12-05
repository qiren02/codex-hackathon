# Part B demo run sheet

## Public submission walkthrough

Open the [public FloorMind prototype](https://floormind-shift-demo.nishynair.chatgpt.site/). No local setup is required.

1. In **Twin**, click **Play sample**. The cyan dots follow approximate movement from the footage. Open **Live Feed** and confirm the same clip is still playing, then return to Twin.
2. Enable **Follow priority** and select **Check in party of eight**. The prototype moves its simulated eight-seat table to the top. The connected four-person scenario uses the shared venue's operational capacities.
3. Select **Staff tasks · simulation**. Aisha sees a check for the foreground table, T2. Choose **Acknowledge**, then **Report checked**. The report leaves table readiness unverified.
4. Open **Owner Report** during the staff drill to see the simulated task and table status. The historical peak and illustrative trend are separate from the demo session. Select **Return to CCTV** from Twin to restart the clip. **Reset replay** starts an empty browser rehearsal.

The prototype uses recorded CCTV and browser-only simulated decisions and staff tasks. Use the connected demo to show backend evidence and committed task records.

## Local fallback

Use a 1440 × 900 browser window. Open the local fixture at <http://127.0.0.1:4185/> and select **Twin**; use **Reset fixture** if it has already been played. If the server is unavailable, from the repository root run `npm ci` (Node.js 24), then `npm run dev -- --port 4185 --strictPort`, and open that address. If replay clips are Git LFS pointers, run `git lfs pull` first. This fallback runs the local labeled sample without `VITE_FLOORMIND_API` set; it does not connect Parts A or C.

### 60–90 second fallback walkthrough

- **0–15 s:** “FloorMind helps a shift manager see what needs attention and where.” Point to **Simulated fixture**, the floor and the ranked decisions. Dispatch is held; Table 02 is initially first.
- **15–40 s:** Select **Follow priority**, then **Check in party of four**. Table 04 moves to the top and the floor follows it. Read the reason: a party of four is waiting and no other four-seat table is ready. The details identify the observation as simulation and say independent verification was not run.
- **40–55 s:** Select **Clear Table 02** to show manual selection, then **Reset fixture**. Open **Staff tasks**: the sample says **No committed staff tasks**. The owner summary is unavailable.
- **55–75 s:** Open **Live Feed** and point out the **Sample replay** label. Open **Owner Report** and show the simulated floor snapshot, held dispatch and recorded task count. Return to Twin.
- **75–90 s, if time:** State the distinction: the selected Xynese clips are real recorded footage, while this local state and priority shift are simulated. Playback alone does not establish a link to the displayed state. Neither selected clip supports a complete-table departure; timed readiness uses fixture cues.

## Connected rehearsal

After the shared service is available, start Part B with the API URL documented in the README. Open Chrome and load the Twin before sending timed fixture events. Starting Chrome after seeding the fixture can make its observations stale. Check three paths separately and record which ones passed.

1. Open the Twin connected to Part A. Start R1 or R1b with the [replay worker command](../README.md#run-an-xynese-replay), then select **Play feed** in the Twin. The matching clip follows Part A’s reported source time. Switch to **Live Feed** to watch the same player. Pausing the player leaves the Twin connected to authoritative state. When no authorized replay is connected, sample clips play separately from the Twin state. Check that each supported observation and crop belongs to the correct table and source time. The replay layout uses approximate furniture and seating from the footage. The simulated operations cases retain their own authoritative capacities. A position-free occupancy marker means a table is occupied and the count is unknown.
2. Run F1 and F1b with the shared fixture. Wait for the current reasons before showing the rank change or ready alternative. Release dispatch and show the confirmed assignment or hold reason. If the team tests a staff availability change, confirm the underway assignee stays in place.
3. In the dedicated replay demo, select **Staff tasks · simulation** while the clip is playing or after it ends. Confirm Aisha can acknowledge the committed T2 readiness check and report her finding. Use **Return to CCTV** to restart the source clip. For timed T1 evaluation, run the matched check and wait fixtures separately and record the cue source and first actionable time.

Record the strongest verified path for backup. State whether each run used real replay, fixture cues with real model decisions, or deterministic snapshots.

## Timing and sign-off

The signature T1 target is about **3 seconds from physical onset to the first actionable staff control** for qualifying footage. Fixture cue-to-delivery timing must be reported separately. No timing measurement or paired human baseline was performed in this rehearsal; both remain open. Open **Staff tasks** before a timed check and pair the cue and visible action using session, incident and task IDs. Do not present this fixture walkthrough as a measured T1 result.

The connected replay has verified observation coverage for T2. The other tables are outside the validated coverage for this clip. The staff drill uses an explicitly simulated departure.

## Local browser rehearsal

On 5 December 2026, the existing fixture at `http://127.0.0.1:4185/` was checked in Playwright at 1440 × 900 and 390 × 844. At both sizes, Follow priority focused Table 02, checking in a party of four focused and ranked Table 04 first, selecting Table 02 focused it, and Reset fixture returned to overview. Document width matched the viewport and no browser console or page errors were observed during these interactions. The 1440 × 900 check also opened Staff tasks, Live Feed and Raw Data and observed the labels described above. This is a local browser check, not team rehearsal sign-off.
