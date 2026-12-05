import { digest, logicalId } from './ids.mjs';
import { auditModelResponse } from './runtime.mjs';

const rankEvents = new Set([
  'session_started', 'table_state_changed', 'feed_status_changed', 'waiting_party_changed',
  'staff_checked_in', 'staff_checked_out', 'staff_availability_changed', 'candidate_proposed',
  'candidate_cancelled', 'ranking_stale', 'task_assigned', 'task_reported_done', 'task_resolved',
  'task_unresolved',
]);
const openTasks = new Set(['assigned', 'acknowledged', 'reported_done']);
const blockedReasons = new Set(['view_blocked', 'tabletop_blocked', 'stale']);

function dependencies(state) {
  return {
    ...state.stamps,
    table_rev: Object.fromEntries(state.tables.map(table => [table.table_id, table.table_rev])),
  };
}

function completeDependencies(state, deps) {
  return ['demand_rev', 'candidate_rev', 'staff_rev'].every(key => Number.isInteger(deps[key])) &&
    state.tables.every(table => Number.isInteger(deps.table_rev[table.table_id]));
}

function evidenceCurrent(state, table) {
  const age = state.video_time_s - table.last_reliable_video_s;
  return Boolean(table.evidence_id && !table.stale && !blockedReasons.has(table.reason) &&
    state.feed.status === 'playing' && Number.isFinite(table.last_reliable_video_s) && age >= 0 && age <= 15);
}

function pendingContext(state) {
  return {
    session_id: state.session_id,
    mode: state.mode,
    video_time_s: state.video_time_s,
    dispatch_hold: state.dispatch_hold.hold,
    candidates: state.candidates.filter(candidate => candidate.status === 'pending').map(candidate => ({
      candidate_id: candidate.candidate_id,
      table_id: candidate.table_id,
      task_type: candidate.task_type,
      created_video_s: candidate.created_video_s ?? state.tables.find(table => table.table_id === candidate.table_id)?.state_since_video_s ?? 0,
      evidence_ids: candidate.evidence_ids,
    })).sort((first, second) => first.created_video_s - second.created_video_s),
    waiting_parties: state.waiting_parties.filter(party => party.status === 'waiting'),
    tables: state.tables.map(table => ({
      table_id: table.table_id,
      label: table.label ?? table.table_id,
      capacity: table.capacity,
      occupancy: table.occupancy,
      readiness: table.readiness,
      evidence_id: table.evidence_id,
      evidence_current: evidenceCurrent(state, table),
    })),
    staff: state.staff,
  };
}

function rankInput(state, feedCursor) {
  const dependsOn = dependencies(state);
  const facts = pendingContext(state);
  // Evidence can refresh while the operational facts and freshness stay the same.
  const key = digest({
    session_id: state.session_id,
    depends_on: dependsOn,
    // Playback transitions invalidate earlier attempts even if the same facts return.
    ...(feedCursor ? {feed_cursor: feedCursor} : {}),
    candidates: facts.candidates.map(candidate => candidate.candidate_id),
    waiting_parties: facts.waiting_parties.map(party => [party.party_id, party.size]),
    tables: facts.tables.map(table => [
      table.table_id, table.occupancy, table.readiness, table.capacity, table.evidence_current,
    ]),
  });
  return {facts, dependsOn, key};
}

function clearingTables(state) {
  const hasClearing = item => item.task_type === 'clear_table';
  const occupied = new Set([
    ...state.candidates.filter(candidate => candidate.status === 'pending' && hasClearing(candidate)),
    ...state.tasks.filter(task => openTasks.has(task.status) && hasClearing(task)),
  ].map(item => item.table_id));
  return state.tables.filter(table => table.occupancy === 'vacant' && table.readiness === 'needs_clearing' &&
    !occupied.has(table.table_id) && evidenceCurrent(state, table))
    .sort((first, second) => first.state_since_video_s - second.state_since_video_s);
}

async function proposeClearing(client, state, table, clock) {
  let proof;
  try {
    proof = await client.evidence(table.evidence_id);
  } catch (error) {
    if (error.status === 404) return;
    throw error;
  }
  const age = state.video_time_s - proof.video_time_s;
  if (proof.table_id !== table.table_id || proof.evidence_id !== table.evidence_id ||
      (proof.session_id && proof.session_id !== state.session_id) ||
      proof.segment_id !== state.segment_id || proof.held || proof.blocked || !(age >= 0 && age <= 15) ||
      (state.mode === 'replay' && proof.source_kind !== 'camera_real')) return;

  const depends_on = dependencies(state);
  if (!completeDependencies(state, depends_on)) return;
  const key = ['clear_table', state.session_id, table.table_id, table.evidence_id, depends_on];
  const decision_id = logicalId('dec', ...key);
  const reason = `${table.label ?? table.table_id} is vacant and needs clearing.`;
  const evidence_ids = [table.evidence_id];
  const accepted = state.decisions.find(decision => decision.decision_id === decision_id);
  const recorded = accepted ?? await client.write('/decisions', {
    session_id: state.session_id,
    command_id: logicalId('cmd', 'decision', ...key),
    decision_id,
    kind: 'hold',
    choice: 'propose',
    status: 'ok',
    reason,
    evidence_ids,
    depends_on,
    inputs_digest: digest({table, depends_on}),
    decided_at: new Date(clock()).toISOString(),
    model_output: null,
  });
  if (accepted ? accepted.status !== 'ok' : recorded.recorded !== true) return;
  try {
    await client.write('/actions', {
      session_id: state.session_id,
      command_id: logicalId('cmd', 'proposal', ...key),
      proposal_id: logicalId('prp', ...key),
      decision_id,
      task_type: 'clear_table',
      table_id: table.table_id,
      reason: accepted?.reason ?? reason,
      evidence_ids: accepted?.evidence_ids ?? evidence_ids,
      expected_outcome: {readiness: 'ready'},
      depends_on: accepted?.depends_on ?? depends_on,
    });
  } catch (error) {
    if (error.status !== 422 || !Array.isArray(error.body?.reasons)) throw error;
  }
}

function orderOptions(candidates) {
  const ids = candidates.map(candidate => candidate.candidate_id);
  if (ids.length < 2) return new Map([['rank_pending', ids]]);
  const orders = ids.map(id => [id, ...ids.filter(other => other !== id)]);
  return new Map(orders.map(order => [`order:${order.join(',')}`, order]));
}

function rankingDescription(facts, order) {
  const ready = facts.tables.filter(table => table.evidence_current && table.occupancy === 'vacant' && table.readiness === 'ready');
  const parties = facts.waiting_parties.map(party => {
    const suitable = ready.filter(table => table.capacity >= party.size);
    const possibilities = (suitable.length ? suitable : ready)
      .map(table => `${table.label} is ready and seats ${table.capacity}`);
    const detail = possibilities.length ? ` ${possibilities.join('. ')}.` : '';
    return `A party of ${party.size} is waiting.${detail}${suitable.length ? '' : ' No suitable table is ready.'}`;
  });
  const context = parties.join(' ') || 'No parties are waiting.';
  const oldest = facts.candidates[0]?.candidate_id;
  const evidence_ids = [...new Set(facts.tables.filter(table => table.evidence_current).map(table => table.evidence_id))];
  const items = order.map((id, index) => {
    const candidate = facts.candidates.find(item => item.candidate_id === id);
    const table = facts.tables.find(item => item.table_id === candidate.table_id);
    const work = candidate.task_type === 'clear_table' ? 'needs clearing' : 'has pending work';
    return {
      candidate_id: id,
      rank: index + 1,
      reason: `${context} ${table.label} seats ${table.capacity} and ${work}.${
        id === oldest && facts.candidates.length > 1 ? ' It is the oldest pending candidate.' : ''
      }`,
      evidence_ids,
    };
  });
  return {items, evidence_ids, reason: items[0]?.reason ?? 'No work is pending.'};
}

async function publishRanking({client, model, clock, state, input, work}) {
  const {facts, dependsOn, key} = input;
  const sessionSignal = work.signal;
  const orders = orderOptions(facts.candidates);
  const options = [...orders.keys()];
  const needsModel = facts.candidates.length > 1;
  if (needsModel) options.push('abstain');
  const modelInput = {kind: 'ranking', options, facts};
  const startedAt = clock();
  let response;
  let error;
  let choice = options[0];
  let status = 'ok';
  let reason;
  if (needsModel) {
    const signal = AbortSignal.any([sessionSignal, AbortSignal.timeout(30_000)]);
    let onAbort;
    try {
      signal.throwIfAborted();
      const aborted = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, {once: true});
      });
      response = await Promise.race([model.choose({...modelInput, signal}), aborted]);
      choice = response?.choice;
      if (response?.refusal) {
        status = 'failed';
        reason = 'The model refused the ranking request.';
      } else if (choice === 'abstain' && typeof response.reason === 'string' && response.reason.trim()) {
        status = 'failed';
        reason = 'The model abstained from ordering the pending work.';
      } else if (!orders.has(choice) || typeof response.reason !== 'string' || !response.reason.trim()) {
        status = 'invalid';
        reason = 'The model response must contain a listed ranking choice and a reason.';
      }
    } catch (caught) {
      error = caught;
      choice = null;
      status = caught?.code === 'invalid_output' ? 'invalid' : 'failed';
      reason = status === 'invalid' ? 'The adapter reported an invalid ranking response.' : 'The ranking request failed.';
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }
  if (sessionSignal.aborted) return {published: false};

  const latest = await client.state();
  if (sessionSignal.aborted || latest.session_id !== state.session_id) return {published: false};
  const changed = latest.feed.status !== 'playing' || rankInput(latest, work.feedCursor).key !== key;
  if (changed && status === 'ok') {
    status = 'late';
    reason = 'The ranking inputs changed before the response could be applied.';
  }
  const order = status === 'ok' ? orders.get(choice) : [];
  const candidateIds = facts.candidates.map(candidate => candidate.candidate_id);
  if (status === 'ok' && (order.length !== candidateIds.length || new Set(order).size !== order.length ||
      !order.every(id => candidateIds.includes(id)))) {
    status = 'invalid';
    reason = 'The ranking must order every pending candidate exactly once.';
  }
  const description = rankingDescription(facts, status === 'ok' ? order : []);
  const finishedAt = clock();
  const rawResponse = auditModelResponse(error?.rawResponse ?? response, model.source);
  const result = await client.write('/decisions', {
    session_id: state.session_id,
    command_id: logicalId('cmd', 'ranking', key),
    decision_id: logicalId('dec', 'ranking', key),
    kind: 'ranking',
    status,
    choice: orders.has(choice) || choice === 'abstain' ? choice : null,
    ...(status === 'ok' ? {candidate_ids: order, items: description.items} : {}),
    reason: reason ?? description.reason,
    evidence_ids: description.evidence_ids,
    inputs_digest: digest(modelInput),
    depends_on: dependsOn,
    decided_at: new Date(finishedAt).toISOString(),
    model_output: needsModel ? {
      raw_choice: rawResponse?.choice ?? null,
      raw_response: rawResponse,
      started_at: new Date(startedAt).toISOString(),
      ended_at: new Date(finishedAt).toISOString(),
      elapsed_ms: finishedAt - startedAt,
    } : null,
  });
  const accepted = await client.state();
  return {
    published: result.ranking_published === true && accepted.session_id === state.session_id &&
      accepted.ranking?.status === 'current' && accepted.ranking.decision_id === result.decision_id,
    changed: changed || (accepted.session_id === state.session_id && rankInput(accepted, work.feedCursor).key !== key),
  };
}

function isWrongSession(error) {
  return error?.status === 409 && error.body?.error === 'wrong_session';
}

export function contextualOperations({client, model, clock = Date.now, onRanked}) {
  let session;

  async function reconsider(work, pending) {
    const {event, notify} = pending;
    let state = await client.state();
    if (state.session_id !== work.id || state.feed.status !== 'playing') return;

    for (const target of clearingTables(state)) {
      const table = clearingTables(state).find(item => item.table_id === target.table_id);
      if (!table) continue;
      await proposeClearing(client, state, table, clock);
      state = await client.state();
      if (state.session_id !== work.id || work.signal.aborted) return;
    }

    if (state.feed.status !== 'playing') return;
    const input = rankInput(state, work.feedCursor);
    const hasQueue = input.facts.candidates.length > 0 || state.ranking != null;
    let published = false;
    if (hasQueue && completeDependencies(state, input.dependsOn) && work.lastKey !== input.key) {
      const decision = state.decisions.find(item => item.decision_id === logicalId('dec', 'ranking', input.key));
      if (!decision) {
        const result = await publishRanking({client, model, clock, state, input, work});
        published = result.published;
        if (result.changed) work.pending ??= {event};
      } else {
        published = state.ranking?.status === 'current' && state.ranking.decision_id === decision.decision_id;
      }
      work.lastKey = input.key;
    }

    if ((published || notify) && onRanked && !work.signal.aborted) {
      pending.notify ??= event;
      const accepted = await client.state();
      if (accepted.session_id !== work.id || accepted.feed.status !== 'playing') return;
      await onRanked({state: accepted, event: pending.notify});
      const after = await client.state();
      if (after.session_id !== work.id) return;
      if (rankInput(after, work.feedCursor).key !== rankInput(accepted, work.feedCursor).key) work.pending ??= {event};
    }
  }

  async function drain(work) {
    while (work.pending && !work.signal.aborted) {
      const pending = work.pending;
      work.pending = undefined;
      try {
        await reconsider(work, pending);
      } catch (error) {
        if (work.signal.aborted || isWrongSession(error)) return;
        const retryable = error.status == null || error.status === 429 || error.status >= 500;
        if (retryable && (pending.retries ?? 0) < 2) {
          work.pending = {...(work.pending ?? pending), notify: work.pending?.notify ?? pending.notify,
            retries: (pending.retries ?? 0) + 1};
        }
        throw error;
      }
    }
  }

  function start(work) {
    if (!work?.pending || work.running || work.signal.aborted) return;
    work.running = Promise.resolve().then(() => drain(work))
      .finally(() => { work.running = undefined; });
    return work.running;
  }

  function onEvent({event, signal}) {
    const notify = event.type === 'candidate_verification_recorded' ||
      (event.type === 'dispatch_hold_changed' && event.payload.hold === false);
    if (!notify && !rankEvents.has(event.type)) return;
    if (session?.id !== event.session_id) {
      session?.controller.abort();
      const controller = new AbortController();
      session = {
        id: event.session_id,
        controller,
        signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
        cursor: 0,
        feedCursor: 0,
      };
    }

    const work = session;
    if (event.cursor <= work.cursor || work.signal.aborted) return;
    work.cursor = event.cursor;
    if (event.type === 'feed_status_changed') work.feedCursor = event.cursor;
    work.pending = {event, notify: notify ? event : work.pending?.notify};
    return start(work);
  }

  return Object.assign(onEvent, {retry: () => start(session)});
}
