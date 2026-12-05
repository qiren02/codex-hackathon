import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { StateClient } from '../client.mjs';
import { createPartCWorker } from '../operations.mjs';
import { publishOwnerSummary } from '../owner.mjs';
import { createFixture } from './service.mjs';
import { contextWorld } from './context-world.mjs';
import { startTimedWorld, readHistory } from './timed-world.mjs';
import { ownerWorld } from './owner-world.mjs';
import { rehearsalModel } from './model.mjs';
import { world } from './inputs.mjs';
import { scoreCase } from './scoring.mjs';
import { timedMeasurement } from './timing.mjs';

const evidenceGaps = [
  'footage_triggered_delivery_unverified',
  'paired_human_comparison_unverified',
  'runtime_adapter_unavailable',
];

async function settle(worker) {
  // Event handlers can publish follow-up events; a second pass consumes those records.
  for (let pass = 0; pass < 3; pass++) {
    await worker.poll();
    await worker.idle();
  }
}

async function timedCase(client, {worker, inferenceInputs}, name, options = {}) {
  const worldRun = options.run ?? await startTimedWorld(client, `T1 fixture · ${name}`);
  const inputCount = inferenceInputs.length;
  const afterCursor = options.run
    ? (await readHistory(client, options.run.sessionId)).at(-1)?.cursor ?? 0
    : 0;
  let rejectedCue;
  try {
    await worldRun.cue(options.cueFields ?? {});
  } catch (error) {
    if (error.status !== 422) throw error;
    rejectedCue = error.body?.reasons ?? ['rejected'];
  }
  await settle(worker);
  let state = await client.state();
  let events = (await readHistory(client, state.session_id)).filter(event => event.cursor > afterCursor);
  let staffReport;
  let physicalOutcome;
  if (options.completeStaff) {
    const task = state.tasks.find(item => item.task_type === 'readiness_check');
    if (!task) throw new Error('Supported T1 cue did not create a readiness task.');
    await worldRun.inputs.write(`/tasks/${task.task_id}/report-done`, {
      staff_id: task.assignee_staff_id, outcome: 'table_ready', note: 'Fixture staff report',
    });
    await settle(worker);
    state = await client.state();
    staffReport = state.tasks.find(item => item.task_id === task.task_id)?.reported;
    await worldRun.ready();
    await settle(worker);
    state = await client.state();
    events = (await readHistory(client, state.session_id)).filter(event => event.cursor > afterCursor);
    physicalOutcome = state.tasks.find(item => item.task_id === task.task_id)?.physical_outcome;
  }
  const incidentId = events.find(event => event.type === 'likely_departure')?.payload.incident_id;
  const decision = state.decisions.find(item => item.kind === 'timed_check' && item.incident_id === incidentId);
  const assignments = state.tasks.filter(item => item.task_type === 'readiness_check' && item.incident_id === incidentId).length;
  const modelInputs = inferenceInputs.slice(inputCount).filter(input => input.kind === 'timed_check');
  const observed = {
    raw_choice: decision?.model_output?.raw_choice ?? null,
    assignments,
    inference_requests: modelInputs.length,
    gate_rejections: [...(rejectedCue ?? []), ...events.filter(item => item.type === 'assign_rejected')
      .flatMap(item => item.payload.reasons ?? [])],
    pre_inference_hold: modelInputs.length === 0,
    model_inputs_include_labels: modelInputs.some(input => 'evaluation_label' in input || 'expected' in input),
    staff_report: staffReport ?? null,
    physical_outcome: physicalOutcome ?? null,
    ...(options.run ? {clearing_task: options.run.clearingTask} : {}),
  };
  const measured = timedMeasurement(state, events);
  const expected = scoreCase(name, observed);
  const outcomeCounts = {
    late: events.filter(item => item.type === 'incident_expired'
      || (item.type === 'assign_rejected' && item.payload.reasons?.includes('expired'))).length,
    wrong: expected.raw_choice_matches_script_label === false ? 1 : 0,
    duplicate: events.filter(item => item.type === 'assign_rejected'
      && item.payload.reasons?.includes('duplicate_task')).length,
    missed: expected.expected.assigned === 1 && assignments === 0 ? 1 : 0,
  };
  return {
    ...expected,
    observed,
    outcome_counts: outcomeCounts,
    timing: {
      ...(measured ?? {session_id: state.session_id, incident_id: null, cue_to_commit_ms: null,
        cue_to_render_ms: null, three_second_goal_met: null, assigned_before_expiry: null}),
      sample_count: 0,
      first_actionable_render_samples: 0,
      three_second_attainment: null,
      assignment_expiry_reported_separately: measured?.assigned_before_expiry ?? null,
    },
    model_source: decision?.model_output?.raw_response?.source ?? null,
  };
}

async function rankForScenario(client, worker, alternativeReady) {
  const scenario = await contextWorld(client, {alternativeReady});
  await settle(worker);
  await scenario.markClearing('tbl_01');
  await settle(worker);
  await scenario.markClearing('tbl_02');
  await settle(worker);
  const beforeDemand = await client.state();
  const baselineFirst = beforeDemand.candidates.find(item => item.candidate_id === beforeDemand.ranking?.candidate_ids?.[0]);
  await scenario.addDemand();
  await settle(worker);
  const state = await client.state();
  const first = state.candidates.find(candidate => candidate.candidate_id === state.ranking?.candidate_ids?.[0]);
  return {scenario, state, baselineFirstTable: baselineFirst?.table_id ?? null, firstTable: first?.table_id ?? null};
}

async function integratedRanking(client, rehearsal) {
  const {worker} = rehearsal;
  const {scenario, state: beforeRelease, baselineFirstTable, firstTable} = await rankForScenario(client, worker, false);
  await scenario.release();
  await settle(worker);
  let state = await client.state();
  const releaseEvents = await readHistory(client, state.session_id);
  const verificationGate = {
    rejected_for: releaseEvents.filter(item => item.type === 'assign_rejected')
      .flatMap(item => item.payload.reasons ?? []).filter(reason => reason === 'verification_required'),
    tasks_before_supported_verdict: state.tasks.length,
  };
  const selected = state.candidates.find(item => item.table_id === 'tbl_02' && item.status === 'pending');
  if (!selected) throw new Error('F1 did not leave its table 02 candidate pending for verification.');

  const tasksBeforeVerification = state.tasks.length;
  await scenario.inputs.fixtureVerdict(selected.candidate_id);
  await settle(worker);
  state = await client.state();
  const firstTask = state.tasks.find(item => item.table_id === 'tbl_02' && item.task_type === 'clear_table');
  if (!firstTask) throw new Error('F1 supported verdict did not dispatch table 02 work.');
  const firstAssignee = firstTask.assignee_staff_id;
  await scenario.inputs.write(`/tasks/${firstTask.task_id}/ack`, {staff_id: firstAssignee});
  await settle(worker);
  const afterAcknowledge = await client.state();
  const clearingTask = afterAcknowledge.tasks.find(item => item.task_id === firstTask.task_id);
  const clearingTable = afterAcknowledge.tables.find(item => item.table_id === clearingTask?.table_id);
  if (clearingTask?.status !== 'acknowledged' || clearingTable?.operational_status !== 'clearing_underway') {
    throw new Error('Reset-underway fixture requires acknowledged clearing work.');
  }
  const reset = await timedCase(client, rehearsal, 'reset_underway', {run: {
    sessionId: afterAcknowledge.session_id,
    clearingTask,
    cue: () => scenario.inputs.cue(clearingTask.table_id, afterAcknowledge.video_time_s),
  }});
  const beforeBen = afterAcknowledge.tasks.length;
  const noEligibleCandidate = afterAcknowledge.candidates.find(item => item.table_id === 'tbl_01' && item.status === 'pending');
  const noEligibleStaff = afterAcknowledge.staff.filter(person => person.eligible_for_new_task).length;
  const noEligibleServer = {
    candidate_table: noEligibleCandidate?.table_id ?? null,
    eligible_servers: noEligibleStaff,
    assignments_before: beforeBen,
    new_assignments: 0,
    hold_reason: noEligibleCandidate?.hold_reason ?? 'no_eligible_staff',
  };

  await scenario.makeBenAvailable();
  await settle(worker);
  state = await client.state();
  const secondCandidate = state.candidates.find(item => item.table_id === 'tbl_01' && item.status === 'pending');
  if (!secondCandidate) throw new Error('F1 did not retain a pending table 01 candidate after Ben checked in.');
  await scenario.inputs.fixtureVerdict(secondCandidate.candidate_id);
  await settle(worker);
  state = await client.state();
  const secondTask = state.tasks.find(item => item.table_id === 'tbl_01' && item.task_type === 'clear_table');
  const firstAfterReassignment = state.tasks.find(item => item.task_id === firstTask.task_id);
  if (!secondTask) throw new Error('Ben availability did not dispatch table 01 work.');

  await scenario.inputs.write(`/tasks/${firstTask.task_id}/report-done`, {
    staff_id: firstAssignee, outcome: 'done', note: 'Fixture staff report',
  });
  await settle(worker);
  const reported = await client.state();
  const reportedTask = reported.tasks.find(item => item.task_id === firstTask.task_id);
  await scenario.observeReady('tbl_02');
  await settle(worker);
  const resolved = await client.state();
  const resolvedTask = resolved.tasks.find(item => item.task_id === firstTask.task_id);

  return {
    first_table: firstTable,
    baseline_first_table: baselineFirstTable,
    reset,
    tasks_before_verification: tasksBeforeVerification,
    verification_gate: verificationGate,
    no_eligible_server: noEligibleServer,
    staff: {
      first_assignee: firstAssignee,
      next_assignee: secondTask.assignee_staff_id,
      first_task_after_reassignment: firstAfterReassignment,
      second_task: secondTask,
    },
    outcomes: {
      staff_report: reportedTask?.status === 'reported_done'
        ? {...reportedTask.reported, status: reportedTask.status} : reportedTask,
      physical: resolvedTask?.physical_outcome,
    },
  };
}

export async function rehearseIntegratedDemo({client} = {}) {
  if (!client) throw new TypeError('rehearseIntegratedDemo requires a Part C StateClient.');
  // A counted wrapper lets the report distinguish pre-inference gates from model decisions.
  const inferenceInputs = [];
  const model = rehearsalModel();
  const countedModel = {
    source: model.source,
    async choose(input) {
      inferenceInputs.push(input);
      return model.choose(input);
    },
  };
  const worker = createPartCWorker({client, model: countedModel});

  const rehearsal = {worker, inferenceInputs};
  const supported = await timedCase(client, rehearsal, 'supported_departure', {completeStaff: true});
  const briefAbsence = await timedCase(client, rehearsal, 'brief_absence', {
    cueFields: {confidence: world.timed.brief_absence.confidence},
  });
  const blocked = await timedCase(client, rehearsal, 'insufficient_visibility', {
    cueFields: world.timed.blocked_view,
  });
  const f1 = await integratedRanking(client, rehearsal);
  const {reset} = f1;

  const f1bScenario = await rankForScenario(client, worker, true);
  const f1b = {baseline_first_table: f1bScenario.baselineFirstTable, first_table: f1bScenario.firstTable,
    stage: 'ranking_only', assignments: f1bScenario.state.tasks.length};
  if (f1b.assignments !== 0) throw new Error('F1b comparison must stop at ranking without assignment.');

  const summaryInput = await ownerWorld(client);
  await publishOwnerSummary(client, {state: summaryInput.state, events: summaryInput.events,
    fromVideoS: 0, toVideoS: summaryInput.state.video_time_s});
  const owner = (await client.state()).owner_summary;
  const sparseOwnerRun = await ownerWorld(client, {sparse: true});
  await publishOwnerSummary(client, {state: sparseOwnerRun.state, events: sparseOwnerRun.events,
    fromVideoS: 0, toVideoS: sparseOwnerRun.state.video_time_s});
  const sparseOwner = (await client.state()).owner_summary;

  const f1RankModelInputs = inferenceInputs.filter(input => input.kind === 'ranking').length;
  const scoredTimed = [supported, briefAbsence, reset, blocked];
  const scoringFailures = scoredTimed.filter(item => !item.passed);
  if (scoringFailures.length) throw new Error(`Timed fixture score failed: ${scoringFailures.map(item => item.name).join(', ')}`);
  if (f1.first_table !== 'tbl_02' || f1b.first_table !== 'tbl_01') {
    throw new Error(`Paired ranking did not match labels: F1=${f1.first_table}, F1b=${f1b.first_table}`);
  }
  if (f1.verification_gate.tasks_before_supported_verdict !== 0
      || !f1.verification_gate.rejected_for.includes('verification_required')) {
    throw new Error('F1 did not hold dispatch for verification before creating a task.');
  }
  if (f1.staff.first_assignee !== 'stf_aisha' || f1.staff.next_assignee !== 'stf_ben'
      || f1.no_eligible_server.eligible_servers !== 0
      || f1.no_eligible_server.new_assignments !== 0
      || !f1.staff.second_task
      || f1.outcomes.physical?.status !== 'resolved') {
    throw new Error('Staff availability, outcome separation, or physical resolution did not match the fixture labels.');
  }
  if (owner.status !== 'available' || sparseOwner.status !== 'insufficient_evidence') {
    throw new Error('Owner summary fixture did not report both supported and insufficient evidence states.');
  }
  if (supported.observed.staff_report?.outcome !== 'table_ready'
      || supported.observed.physical_outcome?.status !== 'resolved'
      || supported.observed.staff_report.outcome === supported.observed.physical_outcome.status) {
    throw new Error('T1 staff report and later physical outcome were not recorded separately.');
  }
  return {
    revision: null,
    run_command: 'node part-c/fixture/rehearsal.mjs',
    mode: 'fixture',
    model_mode: 'scripted_model_response',
    fixture_input_source: 'part-c/fixture/world.json',
    expected_labels_in_runtime_input: false,
    timed: [supported, briefAbsence, reset, blocked],
    completed_t1_outcome: {staff_report: supported.observed.staff_report,
      physical: supported.observed.physical_outcome},
    rankings: {
      f1: {initial_table: f1.baseline_first_table, first_table: f1.first_table,
        assignments_before_supported_verification: f1.tasks_before_verification,
        verification_gate: f1.verification_gate},
      f1b,
    },
    staff: {...f1.staff, no_eligible_server: f1.no_eligible_server,
      newly_eligible_server: {staff_id: f1.staff.next_assignee,
        task_assigned: f1.staff.second_task != null,
        assignment_count: f1.staff.second_task ? 1 : 0}},
    outcomes: f1.outcomes,
    owner: {full: owner, sparse: sparseOwner},
    model_request_counts: {
      timed_fixture_requests: supported.observed.inference_requests + briefAbsence.observed.inference_requests,
      pre_inference_requests: reset.observed.inference_requests + blocked.observed.inference_requests,
      pre_inference_case_count: 2,
      ranking_fixture_requests: f1RankModelInputs,
    },
    timing: {
      cue_to_first_actionable_render_wall_time_ms: null,
      sample_count: 0,
      render_sample_count: 0,
      measured_delivery_runs: 2,
      three_second_attainment: null,
      browser_first_actionable_render_status: 'unverified_no_render_telemetry',
      assignment_expiry_reported_separately: [supported.timing, briefAbsence.timing]
        .map(item => item.assignment_expiry_reported_separately),
    },
    evidence_gaps: evidenceGaps,
  };
}

async function main() {
  const fixture = createFixture();
  const client = new StateClient('http://fixture.local', {fetchImpl: fixture.fetch});
  const record = await rehearseIntegratedDemo({client});
  record.revision = execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    process.stderr.write(`${JSON.stringify({status: 'failed', error: error.message})}\n`);
    process.exitCode = 1;
  });
}
