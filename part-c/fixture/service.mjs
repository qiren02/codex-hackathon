import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const venue = {
  venue_id: 'venue_oshxona',
  tables: [2, 4, 4, 2].map((capacity, i) => ({table_id: `tbl_0${i + 1}`, label: `T${i + 1}`, capacity})),
};
const activeTask = task => ['assigned', 'acknowledged', 'reported_done'].includes(task.status);
const busyTask = task => ['assigned', 'acknowledged'].includes(task.status);

export function createFixture({clock = Date.now} = {}) {
  const commands = new Map();
  let state, events, evidence, observations, proposals, blockedFrames;
  const now = () => new Date(clock()).toISOString();
  function emit(type, payload, actor = 'fixture') {
    events.push({
      cursor: events.length + 1, event_id: `${state.session_id}:${events.length + 1}`,
      session_id: state.session_id, venue_id: venue.venue_id, type, actor,
      provenance: 'simulation', video_time_s: state.video_time_s, segment_id: state.segment_id,
      received_at: now(), committed_at: now(), payload: structuredClone(payload),
    });
  }
  function dependenciesMatch(deps = {}) {
    return Object.entries(deps.table_rev ?? {}).every(([id, rev]) => tableFor(id)?.table_rev === rev)
      && Object.entries(state.stamps).every(([key, rev]) => deps[key] === undefined || deps[key] === rev);
  }
  function relevantChange(key) {
    if (key) state.stamps[key]++;
    if (state.ranking?.status === 'current') {
      state.ranking.status = 'stale';
      emit('ranking_stale', {decision_id: state.ranking.decision_id}, 'system');
    }
  }
  const tableFor = id => state.tables.find(table => table.table_id === id);
  const candidateFor = id => state.candidates.find(candidate => candidate.candidate_id === id);
  function evidenceCurrent(id, table) {
    const proof = evidence.get(id);
    const age = state.video_time_s - proof?.video_time_s;
    return table && proof?.table_id === table.table_id && proof.segment_id === state.segment_id
      && proof.camera_id === 'cam_oshxona_1'
      && (!proof.held && !proof.blocked) && age >= 0 && age <= 15 && state.feed.status === 'playing';
  }
  const tableCurrent = table => table && !table.stale
    && !['view_blocked', 'tabletop_blocked', 'stale'].includes(table.reason)
    && evidenceCurrent(table.evidence_id, table);

  function verificationEvidenceCurrent(id, table) {
    return evidenceCurrent(id, table)
      && evidence.get(id).frame_index > (blockedFrames.get(table.table_id) ?? -1);
  }

  function changeCommitment(staff, taskId) {
    staff.committed_task_id = taskId;
    staff.eligible_for_new_task = staff.checked_in && staff.available && !taskId;
    relevantChange('staff_rev');
  }

  const ok = (body = {}) => [200, body];
  const rejected = (...reasons) => [422, {error: 'rejected', reasons}];
  function cancelTimedCandidate(incident) {
    for (const candidate of state.candidates) {
      if (candidate.incident_id === incident.incident_id && candidate.task_type === 'readiness_check'
          && candidate.status === 'pending') {
        candidate.status = 'cancelled';
        candidate.hold_reason = incident.invalidation_reason ?? incident.status;
        relevantChange('candidate_rev');
        emit('candidate_cancelled', candidate, 'system');
      }
    }
  }
  function expireIncidents() {
    for (const incident of state.incidents) {
      if (incident.status === 'open' && clock() >= Date.parse(incident.expires_at)) {
        incident.status = 'expired';
        state.revision++;
        emit('incident_expired', incident, 'system');
        cancelTimedCandidate(incident);
      }
    }
  }
  const currentDecision = id => state.decisions.find(decision => decision.decision_id === id);
  function assign(candidate, staffId, decision, dependencies) {
    const table = tableFor(candidate.table_id);
    const staff = state.staff.find(person => person.staff_id === staffId);
    const incident = state.incidents.find(item => item.incident_id === candidate.incident_id);
    const verdict = candidate.verification;
    let reason;
    if (state.dispatch_hold.hold) reason = 'dispatch_held';
    else if (candidate.status !== 'pending') reason = 'not_pending';
    else if (!decision || decision.status !== 'ok' || !dependenciesMatch(dependencies)
      || !dependenciesMatch(decision.depends_on)) reason = 'stale_decision';
    else if (candidate.task_type === 'readiness_check') {
      if (decision.choice !== 'check_readiness' || decision.incident_id !== incident?.incident_id) reason = 'invalidated';
      else if (incident?.status === 'expired') reason = 'expired';
      else if (incident?.invalidation_reason === 'view_blocked') reason = 'evidence_not_current';
      else if (incident?.status !== 'open') reason = 'invalidated';
      else if (clock() >= Date.parse(incident.expires_at)) reason = 'expired';
      else if (table.readiness === 'ready' || table.table_rev !== incident.table_rev) reason = 'invalidated';
      else if (!tableCurrent(table) || !evidenceCurrent(incident.evidence_id, table)
        || !candidate.evidence_ids.includes(incident.evidence_id)) reason = 'evidence_not_current';
    } else if (candidate.task_type === 'clear_table') {
      if (state.ranking?.status !== 'current' || state.ranking.decision_id !== decision.decision_id
        || state.ranking.candidate_ids[0] !== candidate.candidate_id) reason = 'stale_decision';
      else if (!tableCurrent(table) || table.occupancy !== 'vacant' || table.readiness !== 'needs_clearing') reason = 'obsolete';
      else if (verdict?.verdict !== 'supported' || verdict.checked_table_rev !== table.table_rev
        || !verdict.checked_evidence_ids.length
        || !verdict.checked_evidence_ids.every(id => verificationEvidenceCurrent(id, table))) reason = 'verification_required';
    } else reason = 'obsolete';
    if (!reason && !staff?.checked_in) reason = 'staff_not_checked_in';
    if (!reason && !staff.available) reason = 'staff_unavailable';
    if (!reason && staff.role !== 'server') reason = 'role_not_eligible';
    if (!reason && staff.committed_task_id) reason = 'staff_busy';
    if (!reason && state.tasks.some(task => activeTask(task) && task.table_id === candidate.table_id
      && task.task_type === candidate.task_type)) reason = 'duplicate_task';
    if (reason) {
      candidate.hold_reason = reason;
      if (decision) decision.commit_result = reason;
      emit('assign_rejected', {candidate_id: candidate.candidate_id, staff_id: staffId, reasons: [reason]}, 'system');
      return rejected(reason);
    }
    const ranked = decision.kind === 'ranking' ? state.ranking.items.find(item => item.candidate_id === candidate.candidate_id) : null;
    const task = {
      task_id: `tsk_${state.tasks.length + 1}`, candidate_id: candidate.candidate_id,
      incident_id: candidate.incident_id, decision_id: decision.decision_id, task_type: candidate.task_type,
      table_id: candidate.table_id, assignee_staff_id: staffId, status: 'assigned', reason: ranked?.reason ?? candidate.reason,
      evidence_ids: [table.evidence_id, ...candidate.evidence_ids.filter(id => id !== table.evidence_id)],
      expected_outcome: candidate.expected_outcome, verification: verdict ?? null,
      physical_outcome: {status: 'pending', evidence_id: null, evaluated_at: null, provenance: null},
      reported: {outcome: null, at: null}, provenance: 'simulation',
      created_video_s: state.video_time_s, assigned_at: now(),
    };
    state.tasks.push(task);
    Object.assign(candidate, {status: 'dispatched', task_id: task.task_id, hold_reason: null});
    decision.commit_result = 'assigned';
    relevantChange('candidate_rev');
    changeCommitment(staff, task.task_id);
    emit('task_assigned', task, 'system');
    return ok({result: 'assigned', candidate_id: candidate.candidate_id, task_id: task.task_id, committed_at: task.assigned_at});
  }

  function endFeed() {
    for (const table of state.tables) {
      const changed = table.occupancy !== 'unknown' || table.readiness !== 'unknown';
      Object.assign(table, {occupancy: 'unknown', readiness: 'unknown', occupant_count: null,
        stale: true, reason: 'feed_ended'});
      if (changed) {
        table.table_rev++;
        table.state_since_video_s = state.video_time_s;
        emit('table_state_changed', table, 'system');
      }
    }
    relevantChange();
    for (const incident of state.incidents.filter(item => item.status === 'open')) {
      incident.status = 'invalidated';
      incident.invalidation_reason = 'feed_ended';
      emit('likely_departure_invalidated', incident, 'system');
    }
    for (const candidate of state.candidates.filter(item => item.status === 'pending')) {
      candidate.status = 'cancelled';
      candidate.hold_reason = 'feed_ended';
      relevantChange('candidate_rev');
      emit('candidate_cancelled', candidate, 'system');
    }
  }

  function observe(body) {
    const {kind, observation_id, table_id, evidence_id, video_time_s} = body;
    if (observation_id && observations.has(observation_id)) return observations.get(observation_id);
    if (!Number.isFinite(video_time_s) || video_time_s < state.video_time_s) return rejected('late_observation');
    const nextTime = video_time_s;
    if (state.feed.status === 'ended') {
      return kind === 'heartbeat' && body.playback === 'ended' ? ok() : rejected('feed_ended');
    }
    if (kind === 'heartbeat') {
      state.video_time_s = nextTime;
      const status = body.playback ?? 'playing';
      if (state.feed.status !== status) {
        state.feed.status = status;
        relevantChange();
        emit('feed_status_changed', {status});
        if (status === 'ended') endFeed();
      }
      return ok();
    }
    const table = tableFor(table_id);
    if (!table || !evidence.has(evidence_id) || evidence.get(evidence_id).table_id !== table_id) return rejected('invalid_evidence');
    const proof = evidence.get(evidence_id);
    if (proof.video_time_s !== nextTime || proof.held) return rejected('invalid_evidence');
    const currentProof = evidence.get(table.evidence_id);
    if (kind === 'table_observation' && currentProof && proof.frame_index <= currentProof.frame_index) return rejected('duplicate_frame');
    state.video_time_s = nextTime;
    state.feed.last_new_frame_video_s = nextTime;

    let response;
    if (kind === 'likely_departure') {
      if (table.occupancy !== 'occupied' || !tableCurrent(table) || body.visibility !== 'usable'
        || !evidenceCurrent(evidence_id, table)) {
        return rejected('unsupported_cue');
      }
      const incident = {incident_id: `inc_${state.incidents.length + 1}`, observation_id, table_id,
        kind, status: 'open', opened_video_s: nextTime, video_time_s: nextTime,
        evidence_id, cue_started_at: body.cue_started_at, expires_at: new Date(clock() + 20_000).toISOString(),
        table_rev: table.table_rev, visibility: body.visibility, confidence: body.confidence, provenance: 'simulation'};
      state.incidents.push(incident);
      emit(kind, incident);
      response = ok({incident_id: incident.incident_id, expires_at: incident.expires_at});
    } else if (kind === 'likely_departure_invalidated') {
      const incident = state.incidents.find(record => record.observation_id === body.invalidates_observation_id && record.table_id === table_id);
      if (!incident) return rejected('invalid_incident');
      incident.status = 'invalidated';
      incident.invalidation_reason = body.reason;
      emit(kind, {...incident, reason: body.reason});
      cancelTimedCandidate(incident);
      response = ok({incident_id: incident.incident_id});
    } else if (kind === 'table_observation') {
      const blocked = proof.blocked || ['view_blocked', 'tabletop_blocked'].includes(body.reason);
      if (blocked) {
        blockedFrames.set(table_id, proof.frame_index);
      }
      const changed = table.occupancy !== body.occupancy || table.readiness !== body.readiness;
      Object.assign(table, {occupancy: body.occupancy, readiness: body.readiness, reason: body.reason,
        evidence_id, last_reliable_video_s: nextTime, stale: Boolean(blocked)});
      if (changed) {
        table.table_rev++;
        table.state_since_video_s = nextTime;
        relevantChange();
        emit('table_state_changed', table);
      } else emit('table_evidence_refreshed', table);
      if (table.stale || table.readiness === 'ready' || (changed && table.occupancy === 'occupied')) {
        for (const incident of state.incidents.filter(item => item.table_id === table_id && item.status === 'open')) {
          incident.status = 'invalidated';
          incident.invalidation_reason = table.stale ? 'view_blocked' : 'table_facts_changed';
          emit('likely_departure_invalidated', incident, 'system');
          cancelTimedCandidate(incident);
        }
      }
      for (const candidate of state.candidates.filter(item => item.table_id === table_id
        && item.status === 'pending' && item.task_type === 'clear_table')) {
        if (table.occupancy !== 'vacant' || table.readiness !== 'needs_clearing') {
          candidate.status = 'cancelled';
          relevantChange('candidate_rev');
          emit('candidate_cancelled', candidate, 'system');
        } else if (blocked) {
          candidate.hold_reason = 'verification_required';
        }
      }
      response = ok();
    } else return rejected('unsupported_observation');
    if (observation_id) observations.set(observation_id, response);
    return response;
  }

  function command(path, body) {
    if (path === '/sessions') {
      if (body.mode !== 'fixture') return rejected('fixture_only');
      state = {
        type: 'snapshot', session_id: `ses_${randomUUID()}`, revision: 0, venue_id: venue.venue_id, mode: 'fixture',
        label: body.label ?? 'Part C simulated fixture', footage_kind: 'none', replay_id: null, segment_id: 'seg_1',
        video_time_s: 0, feed: {status: 'playing', last_new_frame_video_s: 0},
        dispatch_hold: {hold: Boolean(body.initial_dispatch_hold), reason: null},
        stamps: {demand_rev: 0, candidate_rev: 0, staff_rev: 0},
        tables: venue.tables.map(table => ({...table, occupancy: 'unknown', readiness: 'unknown', stale: false,
          evidence_id: null, table_rev: 0, state_since_video_s: 0, provenance: 'simulation'})),
        incidents: [], decisions: [], waiting_parties: [], staff: [], candidates: [], tasks: [], ranking: null, agent: {status: 'idle'},
        guest_requests: [], owner_summary: {status: 'unavailable'},
      };
      events = [];
      evidence = new Map();
      observations = new Map();
      proposals = new Map();
      blockedFrames = new Map();
      emit('session_started', {mode: 'fixture'});
      return [201, {session_id: state.session_id, venue_id: state.venue_id, mode: state.mode, footage_kind: 'none'}];
    }
    if (path === '/evidence') {
      if (body.source_kind !== 'fixture_script' || !tableFor(body.table_id)
        || body.segment_id !== state.segment_id || !Number.isFinite(body.video_time_s)
        || !Number.isInteger(body.frame_index) || !body.camera_id || !body.evidence_id) return rejected('invalid_evidence');
      if (evidence.has(body.evidence_id)) return rejected('duplicate_evidence_id');
      evidence.set(body.evidence_id, {...body});
      return ok({evidence_id: body.evidence_id});
    }
    if (path === '/observations') return observe(body);
    if (path === '/dispatch/hold') {
      if (state.dispatch_hold.hold !== body.hold) {
        state.dispatch_hold = {hold: body.hold, reason: body.reason, changed_at: now()};
        emit('dispatch_hold_changed', state.dispatch_hold, 'operator');
      }
      return ok();
    }
    if (path === '/host/parties') {
      const party_id = body.party_id ?? `pty_${state.waiting_parties.length + 1}`;
      const previous = state.waiting_parties.find(party => party.party_id === party_id);
      if (!previous || previous.status !== body.status || previous.size !== body.size) {
        const party = {party_id, size: body.size, status: body.status, source: body.source ?? 'fixture',
          table_id: body.table_id ?? null, checked_in_video_s: previous?.checked_in_video_s ?? state.video_time_s};
        if (previous) Object.assign(previous, party);
        else state.waiting_parties.push(party);
        relevantChange('demand_rev');
        emit('waiting_party_changed', party, 'host');
      }
      return ok({party_id});
    }
    if (path === '/staff/checkins') {
      let staff = state.staff.find(item => item.staff_id === body.staff_id);
      if (staff?.committed_task_id && body.status === 'out') return rejected('staff_busy');
      if (!staff) {
        staff = {staff_id: body.staff_id, committed_task_id: null, available: false};
        state.staff.push(staff);
      }
      const checkedIn = body.status === 'in';
      if (staff.checked_in !== checkedIn || staff.role !== body.role) {
        Object.assign(staff, {name: body.name, role: body.role, checked_in: checkedIn,
          eligible_for_new_task: checkedIn && staff.available && !staff.committed_task_id});
        relevantChange('staff_rev');
        emit(checkedIn ? 'staff_checked_in' : 'staff_checked_out', staff, 'staff');
      }
      return ok();
    }
    const availability = path.match(/^\/staff\/([^/]+)\/availability$/);
    if (availability) {
      const staff = state.staff.find(item => item.staff_id === availability[1]);
      if (!staff?.checked_in) return rejected('staff_not_checked_in');
      if (staff.available !== body.available) {
        staff.available = body.available;
        changeCommitment(staff, staff.committed_task_id);
        emit('staff_availability_changed', staff, 'staff');
      }
      return ok();
    }
    if (path === '/decisions') {
      const existing = currentDecision(body.decision_id);
      if (existing) return ok({decision_id: existing.decision_id, recorded: true, ranking_published: state.ranking?.decision_id === existing.decision_id});
      const decision = {...body, commit_result: null};
      state.decisions.push(decision);
      const pending = state.candidates.filter(candidate => candidate.status === 'pending').map(item => item.candidate_id);
      const order = body.candidate_ids;
      const validOrder = Array.isArray(order)
        && order.length === pending.length && new Set(order).size === pending.length && order.every(id => pending.includes(id))
        && body.items?.length === order.length && body.items.every((item, i) => item.candidate_id === order[i] && item.rank === i + 1);
      if (body.kind === 'ranking' && body.status === 'ok') {
        const completeStamps = Object.keys(state.stamps).every(key => Number.isInteger(body.depends_on?.[key]))
          && state.tables.every(table => Number.isInteger(body.depends_on?.table_rev?.[table.table_id]));
        if (!validOrder || !completeStamps) decision.status = 'invalid';
        else if (state.feed.status !== 'playing' || !dependenciesMatch(body.depends_on)) decision.status = 'late';
        if (decision.status !== body.status) decision.submitted_status = body.status;
      }
      const publish = body.kind === 'ranking' && decision.status === 'ok';
      if (publish) state.ranking = {decision_id: body.decision_id, status: 'current', candidate_ids: order,
        items: body.items, decided_at: body.decided_at, depends_on: body.depends_on};
      emit('decision_recorded', decision, 'agent');
      return ok({decision_id: body.decision_id, recorded: true, ranking_published: publish});
    }
    if (path === '/actions') {
      if (proposals.has(body.proposal_id)) return proposals.get(body.proposal_id);
      const table = tableFor(body.table_id);
      const decision = currentDecision(body.decision_id);
      const incident = state.incidents.find(item => item.incident_id === body.incident_id);
      const duplicate = [...state.candidates.filter(item => item.status === 'pending'), ...state.tasks.filter(activeTask)]
        .some(item => item.table_id === body.table_id && item.task_type === body.task_type);
      let reason;
      if (!decision || decision.status !== 'ok' || !dependenciesMatch(body.depends_on)) reason = 'stale_decision';
      else if (duplicate) reason = 'duplicate_task';
      else if (!tableCurrent(table) || !body.evidence_ids?.length || !body.evidence_ids.every(id => evidenceCurrent(id, table))) reason = 'evidence_not_current';
      else if (body.task_type === 'clear_table') {
        if (table.occupancy !== 'vacant' || table.readiness !== 'needs_clearing') reason = 'obsolete';
      } else if (body.task_type === 'readiness_check') {
        if (incident?.status === 'expired' || (incident && clock() >= Date.parse(incident.expires_at))) reason = 'expired';
        else if (incident?.invalidation_reason === 'view_blocked') reason = 'evidence_not_current';
        else if (!incident || incident.status !== 'open' || incident.table_id !== body.table_id
          || decision.choice !== 'check_readiness' || decision.incident_id !== incident.incident_id
          || table.table_rev !== incident.table_rev || table.readiness === 'ready') reason = 'invalidated';
        else if (!body.evidence_ids.includes(incident.evidence_id)) reason = 'evidence_not_current';
      } else reason = 'obsolete';
      if (reason) {
        if (decision) decision.commit_result = reason;
        emit('proposal_rejected', {proposal_id: body.proposal_id, reasons: [reason]}, 'system');
        const response = rejected(reason);
        proposals.set(body.proposal_id, response);
        return response;
      }
      const candidate = {...body, candidate_id: `cnd_${state.candidates.length + 1}`, status: 'pending', task_id: null,
        hold_reason: body.task_type === 'clear_table' ? 'verification_required'
          : state.dispatch_hold.hold ? 'dispatch_held' : 'no_eligible_staff', verification: null};
      if (body.assignee_staff_id && !state.dispatch_hold.hold) {
        const assignment = assign(candidate, body.assignee_staff_id, decision, body.depends_on);
        if (assignment[0] === 200) state.candidates.push(candidate);
        proposals.set(body.proposal_id, assignment);
        return assignment;
      }
      state.candidates.push(candidate);
      relevantChange('candidate_rev');
      decision.commit_result = candidate.hold_reason === 'dispatch_held' ? 'dispatch_held' : 'pending';
      emit('candidate_proposed', candidate, 'agent');
      const response = ok({result: 'pending', task_id: null, candidate_id: candidate.candidate_id, hold_reason: candidate.hold_reason});
      proposals.set(body.proposal_id, response);
      return response;
    }
    const candidateRoute = path.match(/^\/candidates\/([^/]+)\/(verification|assign)$/);
    if (candidateRoute) {
      const candidate = candidateFor(candidateRoute[1]);
      if (!candidate) return rejected('unknown_candidate');
      if (candidateRoute[2] === 'assign') return assign(candidate, body.staff_id, currentDecision(body.decision_id), body.depends_on);
      const table = tableFor(candidate.table_id);
      if (candidate.status !== 'pending' || body.origin !== 'test_harness'
        || body.checked_table_rev !== table.table_rev || !body.checked_evidence_ids?.length
        || !tableCurrent(table) || !body.checked_evidence_ids.every(id => verificationEvidenceCurrent(id, table))) return rejected('invalid_verification');
      candidate.verification = {...body, provenance: 'simulation'};
      emit('candidate_verification_recorded', {candidate_id: candidate.candidate_id, ...candidate.verification});
      return ok({candidate_id: candidate.candidate_id, verification_id: body.verification_id,
        verdict: body.verdict, origin: body.origin, provenance: 'simulation'});
    }
    const taskRoute = path.match(/^\/tasks\/([^/]+)\/(ack|report-done|resolve|unresolve)$/);
    if (taskRoute) {
      const task = state.tasks.find(item => item.task_id === taskRoute[1]);
      if (!task) return rejected('unknown_task');
      const action = taskRoute[2];
      if (action === 'ack' || action === 'report-done') {
        if (body.staff_id !== task.assignee_staff_id || !busyTask(task)) return rejected('invalid_staff_action');
        if (action === 'ack') {
          task.status = 'acknowledged';
          emit('task_acknowledged', task, 'staff');
        } else {
          if (!['done', 'assisted', 'table_ready', 'table_not_ready'].includes(body.outcome)) return rejected('invalid_staff_outcome');
          const staff = state.staff.find(item => item.staff_id === body.staff_id);
          task.reported = {outcome: body.outcome, at: now(), video_time_s: state.video_time_s, note: body.note ?? null};
          task.status = task.task_type === 'readiness_check' ? 'completed' : 'reported_done';
          changeCommitment(staff, null);
          emit('task_reported_done', task, 'staff');
        }
      } else {
        const table = tableFor(task.table_id);
        const proof = evidence.get(body.evidence_id);
        if (!['completed', 'reported_done', 'unresolved'].includes(task.status)
          || task.physical_outcome.status === 'resolved') return rejected('invalid_outcome_target');
        if (action === 'resolve' && (!tableCurrent(table) || table.readiness !== 'ready' || table.occupancy !== 'vacant'
          || table.evidence_id !== body.evidence_id || !evidenceCurrent(body.evidence_id, table)
          || proof.video_time_s <= (task.reported.video_time_s ?? task.created_video_s)
          || task.evidence_ids.some(id => {
            const baseline = evidence.get(id);
            return !baseline || proof.camera_id !== baseline.camera_id || proof.segment_id !== baseline.segment_id
              || proof.frame_index <= baseline.frame_index || proof.video_time_s <= baseline.video_time_s;
          }))) return rejected('evidence_not_current');
        const outcome = action === 'resolve' ? 'resolved' : 'unresolved';
        task.physical_outcome = {status: outcome, evidence_id: body.evidence_id ?? null, evaluated_at: now(),
          provenance: 'simulation', reason: body.reason ?? null};
        if (task.task_type === 'clear_table') task.status = outcome;
        emit(task.task_type === 'readiness_check' ? 'task_outcome_updated' : `task_${outcome}`, task, 'agent');
      }
      return ok({task_id: task.task_id, status: task.status, physical_outcome: task.physical_outcome});
    }
    if (path === '/owner/summary') {
      state.owner_summary = {...body, provenance: 'simulation'};
      emit('owner_summary_recorded', state.owner_summary, 'agent');
      return ok({summary_id: body.summary_id});
    }
    return [404, {error: 'unknown_route'}];
  }

  function route(method, url, body) {
    const path = url.pathname;
    if (state) expireIncidents();
    if (method === 'GET') {
      if (path === '/venue') return ok(venue);
      if (path === '/state') {
        if (!state) return [404, {error: 'no_session'}];
        const tables = state.tables.map(table => ({
          ...table,
          stale: table.stale || state.feed.status !== 'playing'
            || (table.last_reliable_video_s != null && state.video_time_s - table.last_reliable_video_s > 15),
          operational_status: state.tasks.some(task => task.table_id === table.table_id
            && task.task_type === 'clear_table' && task.status === 'acknowledged') ? 'clearing_underway' : null,
          open_incident_ids: state.incidents.filter(item => item.table_id === table.table_id && item.status === 'open').map(item => item.incident_id),
          open_candidate_ids: state.candidates.filter(item => item.table_id === table.table_id && item.status === 'pending').map(item => item.candidate_id),
          open_task_ids: state.tasks.filter(item => item.table_id === table.table_id && activeTask(item)).map(item => item.task_id),
        }));
        return ok({...state, tables});
      }
      if (path === '/events') {
        const session = url.searchParams.get('session_id');
        if (!state || session !== state.session_id) return [409, {error: 'wrong_session', current_session_id: state?.session_id}];
        const after = Number(url.searchParams.get('after') ?? 0);
        const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 100));
        return ok({session_id: state.session_id, events: events.filter(event => event.cursor > after).slice(0, limit)});
      }
      const id = path.match(/^\/evidence\/([^/]+)$/)?.[1];
      if (id && evidence?.has(id)) return ok(evidence.get(id));
      return [404, {error: 'unknown_route'}];
    }
    if (method !== 'POST') return [405, {error: 'method_not_allowed'}];
    if (path !== '/sessions' && (!state || body.session_id !== state.session_id)) {
      return [409, {error: 'wrong_session', current_session_id: state?.session_id, revision: state?.revision ?? 0}];
    }
    if (!body.command_id) return rejected('missing_command_id');
    const key = `${path === '/sessions' ? 'sessions' : state.session_id}:${body.command_id}`;
    if (commands.has(key)) return commands.get(key);
    const [status, result] = command(path, body);
    if (state) state.revision++;
    const response = [status, {...result, revision: state?.revision ?? 0}];
    commands.set(key, response);
    return response;
  }
  async function fetchFixture(input, init = {}) {
    const request = new Request(input, init);
    let body;
    try { body = request.method === 'POST' ? await request.json() : null; }
    catch { return Response.json({error: 'invalid_json'}, {status: 400}); }
    if (request.method === 'POST' && (!body || typeof body !== 'object')) {
      return Response.json({error: 'invalid_json'}, {status: 400});
    }
    const [status, result] = route(request.method, new URL(request.url), body);
    return Response.json(result, {status});
  }
  return {fetch: fetchFixture};
}

export async function startFixture({clock, port = 0, page, onRender} = {}) {
  const fixture = createFixture({clock});
  const server = createServer(async (request, response) => {
    try {
      if (request.url === '/surface.mjs' && page) {
        response.writeHead(200, {'content-type': 'text/javascript; charset=utf-8'});
        response.end(await readFile(new URL('surface.mjs', import.meta.url)));
        return;
      }
      if (request.url === '/' && page) {
        response.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
        response.end(page);
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      if (onRender && request.method === 'POST' && request.url === '/fixture/render') {
        const render = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        onRender(render);
        response.writeHead(204);
        response.end();
        return;
      }
      const result = await fixture.fetch(`http://fixture.local${request.url}`, {
        method: request.method, body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(await result.text());
    } catch (error) {
      response.writeHead(500, {'content-type': 'application/json'});
      response.end(JSON.stringify({error: 'fixture_error', detail: error.message}));
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return {url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve))};
}
