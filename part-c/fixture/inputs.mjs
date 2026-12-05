import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export const world = JSON.parse(readFileSync(new URL('world.json', import.meta.url)));

export function fixtureInputs(client) {
  const runId = randomUUID();
  let sessionId;
  let sequence = 0;
  let frame = 0;
  const write = (path, fields) => client.write(path, {
    session_id: sessionId, command_id: `fixture_${runId}_${++sequence}`, ...fields,
  });

  async function start(label, hold = false) {
    const response = await client.write('/sessions', {
      command_id: `fixture_${runId}_${++sequence}`, venue_id: world.venue_id,
      mode: 'fixture', label, initial_dispatch_hold: hold,
    });
    sessionId = response.session_id;
    return response;
  }

  async function register(tableId, time, options = {}) {
    const evidenceId = `evd_${String(++frame).padStart(16, '0')}`;
    await write('/evidence', {
      evidence_id: evidenceId, table_id: tableId, source_kind: 'fixture_script', camera_id: world.camera_id,
      segment_id: world.segment_id, video_time_s: time, frame_index: frame, actor: 'fixture',
      provenance: 'simulation', ...options,
    });
    return evidenceId;
  }

  async function observe(tableId, time, occupancy, readiness, options = {}) {
    const evidenceId = await register(tableId, time, options);
    return write('/observations', {
      kind: 'table_observation', observation_id: `obs_${frame}`, table_id: tableId, video_time_s: time,
      occupancy, readiness, occupant_count: occupancy === 'vacant' ? 0 : null,
      reason: options.blocked ? 'view_blocked' : 'fixture_world_fact', confidence: 0.95,
      actor: 'fixture', provenance: 'simulation', evidence_id: evidenceId,
    });
  }

  async function cue(tableId, time, fields = {}) {
    const evidenceId = await register(tableId, time);
    const observationId = `obs_${frame}`;
    const reply = await write('/observations', {
      kind: 'likely_departure', observation_id: observationId, table_id: tableId, video_time_s: time,
      visibility: world.timed.cue.visibility, confidence: world.timed.cue.confidence, cue_started_at: new Date().toISOString(),
      actor: 'fixture', provenance: 'simulation', detections: {seated_count: 0}, evidence_id: evidenceId, ...fields,
    });
    return {...reply, observationId};
  }

  async function staff(person, available) {
    await write('/staff/checkins', {...person, status: 'in'});
    await write(`/staff/${person.staff_id}/availability`, {available});
  }

  async function refresh(time) {
    const state = await client.state();
    for (const table of state.tables.filter(item => item.evidence_id)) {
      await observe(table.table_id, time, table.occupancy, table.readiness);
    }
  }

  async function fixtureVerdict(candidateId) {
    const state = await client.state();
    const candidate = state.candidates.find(item => item.candidate_id === candidateId);
    const table = state.tables.find(item => item.table_id === candidate.table_id);
    return write(`/candidates/${candidateId}/verification`, {
      verification_id: `fixture_verdict_${sequence + 1}`, verdict: 'supported', origin: 'test_harness',
      verifier_id: 'fixture_harness', checked_evidence_ids: [table.evidence_id],
      checked_table_rev: table.table_rev, checked_at: new Date().toISOString(), notes: 'Scripted fixture verification',
    });
  }

  return {start, write, observe, cue, staff, refresh, fixtureVerdict};
}
