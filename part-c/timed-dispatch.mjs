import { logicalId } from './ids.mjs';

export function timedDispatch({ client, clock = Date.now }) {
  return async ({ state, incident, decision }) => {
    const { session_id } = state;
    const { incident_id, table_id, evidence_id, expires_at } = incident;
    if (!(clock() < Date.parse(expires_at))) return;

    const current = await client.state();
    if (current.session_id !== session_id) return;

    const accepted = current.decisions.find(item => item.decision_id === decision.decision_id);
    const tableRev = accepted?.depends_on?.table_rev?.[table_id];
    if (accepted?.kind !== 'timed_check' || accepted.incident_id !== incident_id ||
        accepted.status !== 'ok' || accepted.choice !== 'check_readiness' || accepted.commit_result != null ||
        !accepted.evidence_ids?.includes(evidence_id) || !Number.isInteger(tableRev)) return;

    const assignee = current.staff.find(person => person.role === 'server' && person.eligible_for_new_task);
    const key = ['readiness_check', session_id, incident_id, accepted.decision_id];
    const proposal = {
      session_id,
      command_id: logicalId('cmd', ...key),
      proposal_id: logicalId('prp', ...key),
      decision_id: accepted.decision_id,
      incident_id,
      task_type: 'readiness_check',
      table_id,
      reason: accepted.reason,
      evidence_ids: [evidence_id],
      expected_outcome: { readiness: 'ready' },
      depends_on: { table_rev: { [table_id]: tableRev } },
      ...(assignee ? { assignee_staff_id: assignee.staff_id } : {}),
    };
    try {
      return await client.write('/actions', proposal);
    } catch (error) {
      if (error.status !== 422 || !Array.isArray(error.body?.reasons)) throw error;
      return { ...error.body, result: 'rejected' };
    }
  };
}
