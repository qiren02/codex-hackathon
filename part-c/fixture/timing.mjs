const elapsed = (start, end) => {
  const milliseconds = Date.parse(end) - Date.parse(start);
  return Number.isFinite(milliseconds) && milliseconds >= 0 ? milliseconds : null;
};

export function timedMeasurement(state, events, renders = []) {
  const cue = events.find(event => event.type === 'likely_departure');
  if (!cue) return null;
  const incidentId = cue.payload.incident_id;
  const decision = state.decisions.find(item => item.kind === 'timed_check' && item.incident_id === incidentId);
  const task = state.tasks.find(item => item.task_type === 'readiness_check' && item.incident_id === incidentId);
  const render = task && renders.filter(item => item.mode === 'fixture_browser' && item.session_id === state.session_id
    && item.selected_staff_id && item.selected_staff_id === task.assignee_staff_id
    && item.task_id === task.task_id && item.incident_id === incidentId
    && elapsed(task.assigned_at, item.at) != null)
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at))[0];
  const cueStartedAt = cue.payload.cue_started_at ?? null;
  const cueToRender = elapsed(cueStartedAt, render?.at);
  return {
    session_id: state.session_id,
    incident_id: incidentId,
    task_id: task?.task_id ?? null,
    mode: 'fixture',
    model_source: decision?.model_output?.raw_response?.source ?? null,
    cue_at: cueStartedAt,
    cue_started_at: cueStartedAt,
    cue_committed_at: cue.committed_at,
    model_start_at: decision?.model_output?.started_at ?? null,
    model_response_at: decision?.model_output?.responded_at ?? null,
    assigned_at: task?.assigned_at ?? null,
    assignment_expires_at: cue.payload.expires_at,
    first_actionable_render_at: render?.at ?? null,
    cue_to_commit_ms: elapsed(cueStartedAt, task?.assigned_at),
    cue_commit_to_assignment_ms: elapsed(cue.committed_at, task?.assigned_at),
    cue_to_render_ms: cueToRender,
    three_second_goal_met: cueToRender == null ? null : cueToRender <= 3000,
    assigned_before_expiry: task ? Date.parse(task.assigned_at) < Date.parse(cue.payload.expires_at) : null,
  };
}
