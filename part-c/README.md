# FloorMind Part C

Part C consumes ordered v0.8 events and snapshots, then submits decisions and guarded proposals to Part A. Part A owns the authoritative commit and Part B owns the real staff delivery surface. The local fixture authority is in-memory and accepts simulated world inputs.

## Verify locally

From the repository root with Node 22 or newer:

```sh
node --test part-c/*.test.mjs part-c/fixture/*.test.mjs
node part-c/fixture/rehearsal.mjs
```

The rehearsal drives the v0.8 command paths in-process. See the [completed fixture run](REHEARSAL.md) for results and open checks. `fixture/world.json` contains simulated world inputs. `fixture/scoring.mjs` contains the evaluation labels. The fixture verifier uses the `test_harness` origin. Scripted choices exercise the workflow; record actual inference results separately.

For the T1 staff surface on a host that permits a localhost listener:

```sh
node part-c/fixture/viewer.mjs
```

Open the printed local URL, select Aisha in **Staff work**, and follow the terminal prompts. **Run evidence** displays the first actionable render. The terminal records the matching cue, inference, assignment and browser render timestamps with their session, incident, task and selected server IDs. The record reports the three-second delivery goal and the assignment deadline separately.

## Connect the worker to Part A

```sh
FLOORMIND_STATE_URL=http://127.0.0.1:8000 \
FLOORMIND_APPROVED_MODEL_ADAPTER="$PWD/part-c/openai-decisions.mjs" \
node part-c/run.mjs
```

The bundled adapter reads `OPENAI_API_KEY` from the environment and calls OpenAI Decisions with structured facts. Timed checks currently support the synthetic fixture. The adapter declines timed replay checks until approved crop handling is integrated. Contextual ranking sends table and demand facts and the eligible server count.

The loader also accepts a team-approved local module exporting `createModel({model})`. It returns a model with `choose(input)`, returning `{choice, reason}` or `{refusal}`. The requested model is `gpt-6-luna`. The worker supplies the allowed choices and evaluated facts. The timed input includes an abort signal, absolute expiry and whitelisted evidence metadata. An approved adapter may use those references to fetch only a permitted bounded crop through the state service. Keep raw footage, API keys and filesystem paths out of inference inputs, logs and source control. Run a single worker for the Part A service. A restart replays its session history and uses persisted decisions and stable command IDs to reconcile writes.

With `OPENAI_API_KEY` already set in your terminal, run the synthetic smoke test from the repository root:

```sh
FLOORMIND_APPROVED_MODEL_ADAPTER="$PWD/part-c/openai-decisions.mjs" \
node part-c/smoke-model.mjs
```

To calculate and publish the current session's owner summary from authoritative event history:

```sh
FLOORMIND_STATE_URL=http://127.0.0.1:8000 node part-c/run.mjs --owner-summary
```

The adapter and team approvals are prerequisites for a live run. The fixture rehearsal supports local development while the team confirms the shared event payloads, fixture, verifier and owner-summary envelope.
