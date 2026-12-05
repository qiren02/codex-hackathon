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
    try {
      return await client.write(`/candidates/${encodeURIComponent(candidate_id)}/assign`, {
        session_id, command_id, staff_id, decision_id, depends_on,
      });
    } catch (error) {
      if (error.status !== 422 || !Array.isArray(error.body?.reasons)) throw error;
      return {...error.body, result: 'rejected'};
    }
  };
}
