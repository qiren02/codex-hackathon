import { logicalId } from './ids.mjs';

const relevantEvents = new Set([
  'session_started',
  'task_reported_done',
  'table_state_changed',
  'table_evidence_refreshed',
  'feed_status_changed',
]);

function reportedTask(task) {
  return task.reported?.outcome != null
    && ['completed', 'reported_done', 'unresolved'].includes(task.status)
    && task.physical_outcome?.status !== 'resolved';
}

function laterThanTask(sessionId, task, proof, baselines) {
  if (!baselines.length || !Number.isFinite(proof.video_time_s) || !Number.isInteger(proof.frame_index)) return false;
  if (proof.session_id != null && proof.session_id !== sessionId) return false;
  if (baselines.some(baseline => baseline.table_id !== task.table_id
      || (baseline.session_id != null && baseline.session_id !== sessionId)
      || baseline.camera_id !== proof.camera_id || baseline.segment_id !== proof.segment_id
      || !Number.isFinite(baseline.video_time_s) || !Number.isInteger(baseline.frame_index)
      || proof.video_time_s <= baseline.video_time_s || proof.frame_index <= baseline.frame_index)) return false;

  const reportedAt = task.reported.video_time_s;
  return !Number.isFinite(reportedAt) || proof.video_time_s > reportedAt;
}

async function evidenceFor(client, id, cache) {
  if (!cache.has(id)) cache.set(id, client.evidence(id));
  return cache.get(id);
}

async function qualifyingEvidence(client, state, task, cache, reportedAt) {
  if (state.feed?.status !== 'playing') return null;
  const reportSourceTime = task.reported?.video_time_s ?? reportedAt;
  if (!Number.isFinite(reportSourceTime)) return null;
  const table = state.tables.find(item => item.table_id === task.table_id);
  if (!table || table.stale || ['view_blocked', 'tabletop_blocked', 'stale', 'conflicting_evidence'].includes(table.reason)
      || table.occupancy !== 'vacant' || table.readiness !== 'ready' || !table.evidence_id) return null;

  let proof;
  try {
    proof = await evidenceFor(client, table.evidence_id, cache);
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
  if (proof.table_id !== task.table_id || proof.segment_id !== state.segment_id || proof.held || proof.blocked ||
      (state.mode === 'replay' && proof.source_kind !== 'camera_real')) return null;

  const ids = task.evidence_ids ?? [];
  if (!ids.length) return null;
  const baselines = [];
  for (const id of ids) {
    try {
      baselines.push(await evidenceFor(client, id, cache));
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }
  const age = state.video_time_s - proof.video_time_s;
  if (!Number.isFinite(age) || age < 0 || age > 15) return null;
  const taskWithReportTime = {
    ...task,
    reported: {...task.reported, video_time_s: reportSourceTime},
  };
  return laterThanTask(state.session_id, taskWithReportTime, proof, baselines) ? proof : null;
}

async function reconcile(client, {sessionId, signal, reportTimes}) {
  const state = await client.state();
  if (signal?.aborted || state.session_id !== sessionId) return;

  const evidenceCache = new Map();
  for (const task of state.tasks) {
    if (!reportedTask(task)) continue;
    const proof = await qualifyingEvidence(client, state, task, evidenceCache,
      reportTimes.get(task.task_id));
    if (signal?.aborted) return;

    let action;
    let evidenceId = null;
    let reason = null;
    if (proof) {
      action = 'resolve';
      evidenceId = proof.evidence_id;
    } else if (state.feed?.status === 'ended' && task.physical_outcome?.status !== 'unresolved') {
      action = 'unresolve';
      reason = 'The feed ended before later qualifying evidence confirmed the reported outcome.';
    }
    if (!action) continue;

    const body = {
      session_id: state.session_id,
      command_id: logicalId('cmd', 'physical_outcome', state.session_id, task.task_id, action, evidenceId ?? 'terminal'),
      ...(evidenceId ? {evidence_id: evidenceId} : {}),
      ...(reason ? {reason} : {}),
    };
    try {
      await client.write(`/tasks/${task.task_id}/${action}`, body);
    } catch (error) {
      if (error.status !== 422 && !(error.status === 409 && error.body?.error === 'wrong_session')) throw error;
    }
  }
}

export function physicalOutcomes({client}) {
  let current;

  function start(work) {
    if (!work?.pending || work.running || work.signal?.aborted) return;
    work.running = Promise.resolve().then(async () => {
      work.pending = false;
      try {
        await reconcile(client, work);
        work.retries = 0;
      } catch (error) {
        const retryable = error.status == null || error.status === 429 || error.status >= 500;
        if (!work.signal?.aborted && retryable && work.retries < 2) {
          work.retries++;
          work.pending = true;
        }
        throw error;
      }
    }).finally(() => { work.running = undefined; });
    return work.running;
  }

  function onEvent({event, signal}) {
    if (!relevantEvents.has(event.type) || signal?.aborted || !event.session_id) return;
    if (current?.sessionId !== event.session_id) {
      current = {sessionId: event.session_id, signal, reportTimes: new Map(), retries: 0};
    }
    if (event.type === 'task_reported_done' && event.payload?.task_id) {
      const sourceTime = event.payload.reported?.video_time_s ?? event.video_time_s;
      if (Number.isFinite(sourceTime)) current.reportTimes.set(event.payload.task_id, sourceTime);
    }
    current.pending = true;
    current.retries = 0;
    return start(current);
  }

  return Object.assign(onEvent, {retry: () => start(current)});
}
