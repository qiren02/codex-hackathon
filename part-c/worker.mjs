import { digest, logicalId } from './ids.mjs';
import { auditModelResponse } from './runtime.mjs';
import { canProposeTimed } from './timed-dispatch.mjs';

const timedOptions = Object.freeze(['check_readiness', 'wait']);

function wrongSession(error) {
  return error?.status === 409 && error.body?.error === 'wrong_session';
}

function errorDetail(error) {
  return error?.message ?? String(error);
}

function modelVerdict(response, error, expired) {
  if (expired) return { status: 'late', reason: 'The cue deadline elapsed before a usable model response.' };
  if (error?.code === 'invalid_output') {
    return { status: 'invalid', reason: 'The adapter reported an invalid model response.' };
  }
  if (error?.code === 'timeout' || error?.name === 'TimeoutError') {
    return { status: 'failed', reason: 'The model request timed out.' };
  }
  if (error?.code === 'model_refused' || response?.refusal) {
    return { status: 'failed', reason: 'The model refused the request.' };
  }
  if (error) return { status: 'failed', reason: 'The model request failed.' };
  if (!timedOptions.includes(response?.choice) || typeof response?.reason !== 'string' || !response.reason.trim()) {
    return { status: 'invalid', reason: 'Invalid model response. Expected a listed choice and a reason.' };
  }
  return { status: 'ok', choice: response.choice, reason: response.reason.trim() };
}

function raceAbort(operation, signal) {
  signal.throwIfAborted();
  let abort;
  const aborted = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  return Promise.race([Promise.resolve().then(operation), aborted])
    .finally(() => signal.removeEventListener('abort', abort));
}

export class OperationsWorker {
  #client;
  #model;
  #clock;
  #onTimedDecision;
  #onEvent;
  #onPoll;
  #session;
  #polling;
  #stopped = false;
  #pending = new Set();
  #errors = [];

  constructor({ client, model, clock = Date.now, onTimedDecision, onEvent, onPoll }) {
    this.#client = client;
    this.#model = model;
    this.#clock = clock;
    this.#onTimedDecision = onTimedDecision;
    this.#onEvent = onEvent;
    this.#onPoll = onPoll;
  }

  poll() {
    if (this.#stopped) return Promise.resolve();
    this.#polling ??= this.#poll().finally(() => { this.#polling = undefined; });
    return this.#polling;
  }

  stop() {
    this.#setSession(null);
    this.#stopped = true;
  }

  #setSession(id) {
    if (this.#stopped || this.#session?.id === id) return;
    this.#session?.controller.abort(new DOMException('The session changed.', 'AbortError'));
    this.#session = id ? {
      id, cursor: 0, seenIncidents: new Set(), pendingDecisions: new Map(), controller: new AbortController(),
    } : undefined;
  }

  async #poll() {
    let state = await this.#client.state();
    this.#setSession(state.session_id);
    if (!this.#session) return;

    const session = this.#session;
    let page;
    try {
      page = await this.#client.events(session.id, session.cursor);
    } catch (error) {
      if (wrongSession(error)) {
        this.#setSession(error.body.current_session_id);
        return;
      }
      if (session.cursor === 0 || (error.status !== 410 && error.body?.error !== 'cursor_out_of_range')) {
        throw error;
      }
      session.cursor = 0;
      page = await this.#client.events(session.id, session.cursor);
    }

    const events = (Array.isArray(page) ? page : page.events)
      .filter(event => event.session_id === session.id && event.cursor > session.cursor);
    if (events.some(event => event.type === 'likely_departure' &&
        !state.incidents.some(incident => incident.incident_id === event.payload.incident_id))) {
      state = await this.#client.state();
      this.#setSession(state.session_id);
      if (this.#session !== session) return;
    }

    if (session.controller.signal.aborted) return;

    for (const work of session.pendingDecisions.values()) {
      if (work.decision && !work.saving) {
        this.#track(() => this.#persistTimed(session, work));
      }
    }

    for (const event of events) {
      if (event.cursor <= session.cursor) continue;
      session.cursor = event.cursor;
      if (event.type === 'likely_departure') this.#startTimed(session, state, event);
      if (this.#onEvent) this.#track(() => this.#onEvent({ event, state, signal: session.controller.signal }));
    }
    if (this.#onPoll) this.#track(() => this.#onPoll({state, signal: session.controller.signal}));
    this.#throwBackgroundError();
  }

  async idle() {
    while (this.#pending.size) await Promise.all(this.#pending);
    this.#throwBackgroundError();
  }

  #track(operation) {
    const pending = Promise.resolve().then(operation).catch(error => this.#errors.push(error));
    this.#pending.add(pending);
    void pending.then(() => this.#pending.delete(pending));
  }

  #throwBackgroundError() {
    if (this.#errors.length) throw this.#errors.shift();
  }

  #startTimed(session, state, event) {
    const incident = state.incidents.find(item => item.incident_id === event.payload.incident_id);
    if (!incident || session.seenIncidents.has(incident.incident_id)) return;
    const decision = state.decisions.find(item => item.kind === 'timed_check' && item.incident_id === incident.incident_id);
    const work = { state, event, incident, decision, recorded: Boolean(decision) };
    session.seenIncidents.add(incident.incident_id);
    session.pendingDecisions.set(incident.incident_id, work);
    if (decision) {
      this.#track(() => this.#persistTimed(session, work));
    } else {
      this.#track(() => this.#decideTimed(session, work));
    }
  }

  async #decideTimed(session, work) {
    const { state, event, incident } = work;
    const { session_id, mode } = state;
    const { incident_id, table_id, evidence_id, expires_at } = incident;
    const table = state.tables.find(item => item.table_id === table_id);
    const facts = {
      session_id,
      mode,
      cue: {
        incident_id,
        table_id,
        evidence_id,
        event_id: event.event_id,
        source_time_s: event.video_time_s,
        cue_started_at: event.payload.cue_started_at,
        received_at: event.received_at,
        committed_at: event.committed_at,
        expires_at,
        provenance: event.provenance,
        visibility: event.payload.visibility,
        confidence: event.payload.confidence,
        detections: event.payload.detections,
      },
      table: {
        table_id,
        occupancy: table?.occupancy,
        readiness: table?.readiness,
        occupant_count: table?.occupant_count,
        table_rev: table?.table_rev,
        provenance: table?.provenance,
      },
    };
    const input = { kind: 'timed_check', options: timedOptions, facts, evidence: null, expiresAt: expires_at };
    const deadline = Date.parse(expires_at);
    const controller = new AbortController();
    const signal = AbortSignal.any([session.controller.signal, controller.signal]);
    const remainingMs = deadline - this.#clock();
    let verdict;
    let response;
    let error;
    let startedAt;
    let respondedAt;
    let timedOut = false;

    if (!Number.isFinite(deadline) || !table) {
      verdict = { status: 'invalid', reason: 'The cue is missing its deadline or table facts.' };
    } else if (remainingMs <= 0 || incident.status === 'expired') {
      verdict = modelVerdict(null, null, true);
    } else if (incident.status !== 'open') {
      verdict = { status: 'failed', reason: `Departure cue is ${incident.status}.` };
    } else if (table.stale || (state.feed?.status && state.feed.status !== 'playing') ||
        (event.payload.visibility && event.payload.visibility !== 'usable')) {
      verdict = { status: 'failed', reason: 'Departure cue is blocked by stale or unusable evidence.' };
    } else {
      const timer = setTimeout(() => {
        controller.abort(new DOMException('The cue deadline elapsed.', 'TimeoutError'));
      }, remainingMs);
      try {
        const evidence = await raceAbort(() => this.#client.evidence(evidence_id, { signal }), signal);
        const age = state.video_time_s - evidence?.video_time_s;
        if (evidence?.evidence_id !== evidence_id || evidence.table_id !== table_id ||
            (evidence.session_id && evidence.session_id !== session_id) ||
            (event.segment_id && evidence.segment_id !== event.segment_id) ||
            evidence.held || evidence.blocked ||
            (mode === 'replay' && evidence.source_kind !== 'camera_real')) {
          verdict = { status: 'invalid', reason: 'Evidence does not match the departure cue.' };
        } else if (!(age >= 0 && age <= 15)) {
          verdict = { status: 'invalid', reason: 'Departure cue evidence is outside the 15-second source-time window.' };
        } else if (this.#clock() < deadline) {
          const { camera_id, segment_id, video_time_s, frame_index, source_kind } = evidence;
          input.evidence = { evidence_id, table_id, camera_id, segment_id, video_time_s, frame_index, source_kind };
          startedAt = this.#clock();
          response = await raceAbort(() => this.#model.choose({ ...input, signal }), signal);
          respondedAt = this.#clock();
        }
      } catch (caught) {
        error = caught;
        if (startedAt === undefined && error?.name !== 'TimeoutError') {
          verdict = { status: 'failed', reason: `Cue evidence unavailable: ${errorDetail(error)}` };
        }
      } finally {
        clearTimeout(timer);
      }

      const expired = this.#clock() >= deadline || controller.signal.aborted;
      timedOut = startedAt !== undefined &&
        (expired || error?.code === 'timeout' || error?.name === 'TimeoutError');
      verdict ??= modelVerdict(response, error, expired);
    }

    if (session.controller.signal.aborted) return;
    const finishedAt = this.#clock();
    const rawResponse = auditModelResponse(error?.rawResponse ?? response, this.#model.source);
    work.decision = {
      session_id,
      command_id: logicalId('cmd', 'timed_check', session_id, incident_id),
      decision_id: logicalId('dec', 'timed_check', session_id, incident_id),
      incident_id,
      kind: 'timed_check',
      status: verdict.status,
      choice: verdict.choice ?? null,
      reason: verdict.reason,
      evidence_ids: evidence_id ? [evidence_id] : [],
      inputs_digest: digest(input),
      depends_on: { table_rev: table ? { [table_id]: table.table_rev } : {} },
      decided_at: new Date(finishedAt).toISOString(),
      model_output: {
        raw_choice: rawResponse?.choice ?? null,
        raw_response: rawResponse,
        started_at: startedAt === undefined ? null : new Date(startedAt).toISOString(),
        responded_at: respondedAt === undefined ? null : new Date(respondedAt).toISOString(),
        ended_at: new Date(finishedAt).toISOString(),
        elapsed_ms: startedAt === undefined ? null : finishedAt - startedAt,
        timed_out: timedOut,
      },
    };
    await this.#persistTimed(session, work);
  }

  async #persistTimed(session, work) {
    if (session.controller.signal.aborted || work.saving) return;
    const { decision, incident, event, state } = work;
    work.saving = true;
    try {
      if (!work.recorded) {
        const result = await this.#client.write('/decisions', decision);
        work.recorded = result.recorded === true;
      }
      if (!work.recorded) return;
      if (!session.controller.signal.aborted && decision.status === 'ok' &&
          decision.choice === 'check_readiness' && canProposeTimed(decision.commit_result) &&
          incident.status === 'open' && this.#clock() < Date.parse(incident.expires_at)) {
        await this.#onTimedDecision?.({ state, event, incident, decision });
      }
      session.pendingDecisions.delete(incident.incident_id);
    } catch (error) {
      if (session.controller.signal.aborted || wrongSession(error)) return;
      if (error.status >= 400 && error.status < 500 && error.status !== 429) {
        session.pendingDecisions.delete(incident.incident_id);
      }
      throw error;
    } finally {
      work.saving = false;
    }
  }
}
