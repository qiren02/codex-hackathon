import { logicalId } from './ids.mjs';

export function rankedAssignment({client}) {
  return async ({state}) => {
    const {session_id, dispatch_hold, ranking} = state;
    if (dispatch_hold.hold || ranking?.status !== 'current') return;

    const candidate = state.candidates.find(item => item.candidate_id === ranking.candidate_ids[0]);
    if (candidate?.status !== 'pending' || candidate.task_type !== 'clear_table') return;

    const assignee = state.staff.find(person => person.role === 'server' && person.eligible_for_new_task);
    if (!assignee) return;

    const {decision_id, depends_on} = ranking;
    if (!['demand_rev', 'staff_rev', 'candidate_rev'].every(key => Number.isInteger(depends_on?.[key])) ||
        !state.tables.every(table => Number.isInteger(depends_on.table_rev?.[table.table_id]))) return;

    const {candidate_id} = candidate;
    const staff_id = assignee.staff_id;
    // A new supported verdict or operator release can change the gate outcome without changing the ranking.
    const verificationId = candidate.verification?.verdict === 'supported' ? candidate.verification.verification_id : null;
    const command_id = logicalId('cmd', 'assign_ranked', session_id, decision_id, candidate_id, staff_id,
      verificationId, dispatch_hold.changed_at);
    return assign(client, candidate_id, {session_id, command_id, staff_id, decision_id, depends_on});
  };
}

async function assign(client, candidateId, body) {
  try {
    return await client.write(`/candidates/${encodeURIComponent(candidateId)}/assign`, body);
  } catch (error) {
    if (error.status !== 422 || !Array.isArray(error.body?.reasons)) throw error;
    return {...error.body, result: 'rejected'};
  }
}

export function pendingTimedAssignment({client, clock = Date.now}) {
  let session;
  return async ({state, signal}) => {
    if (signal?.aborted || state.dispatch_hold.hold || state.feed.status !== 'playing') return;
    const {session_id} = state;
    if (session?.id !== session_id) session = {id: session_id, attempts: new Set()};
    const {attempts} = session;
    const available = state.staff.filter(person => person.role === 'server' && person.eligible_for_new_task);
    for (const candidate of state.candidates) {
      if (!available.length || signal?.aborted) return;
      if (candidate.status !== 'pending' || candidate.task_type !== 'readiness_check') continue;
      const {candidate_id, table_id, incident_id, decision_id} = candidate;
      const incident = state.incidents.find(item => item.incident_id === incident_id);
      if (incident?.status !== 'open' || incident.table_id !== table_id ||
          !(clock() < Date.parse(incident.expires_at))) continue;
      const decision = state.decisions.find(item => item.decision_id === decision_id);
      const tableRev = decision?.depends_on?.table_rev?.[table_id];
      if (decision?.kind !== 'timed_check' || decision.status !== 'ok' || decision.choice !== 'check_readiness' ||
          decision.incident_id !== incident_id || !decision.evidence_ids?.includes(incident.evidence_id) ||
          !Number.isInteger(tableRev)) continue;

      const {staff_id} = available[0];
      const command_id = logicalId('cmd', 'assign_timed', session_id, decision_id, candidate_id, staff_id,
        state.stamps.staff_rev, state.dispatch_hold.changed_at);
      if (attempts.has(command_id)) continue;
      attempts.add(command_id);
      try {
        const result = await assign(client, candidate_id, {session_id, command_id, staff_id, decision_id,
          depends_on: {table_rev: {[table_id]: tableRev}}});
        if (result.result === 'assigned') available.shift();
      } catch (error) {
        if (signal?.aborted || (error.status === 409 && error.body?.error === 'wrong_session')) return;
        attempts.delete(command_id);
        throw error;
      }
    }
  };
}
