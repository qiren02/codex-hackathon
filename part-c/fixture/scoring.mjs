// Evaluation labels never enter the model input.
export const evaluationLabels = Object.freeze({
  supported_departure: {choice: 'check_readiness', assigned: 1},
  brief_absence: {choice: 'wait', assigned: 0},
  reset_underway: {choice: null, pre_inference: true, assigned: 0},
  insufficient_visibility: {choice: null, pre_inference: true, assigned: 0},
  f1: {first_table: 'tbl_02', assigned: 0},
  f1b: {first_table: 'tbl_01', assigned: 0},
  no_eligible_server: {choice: 'check_readiness', assigned: 0},
  newly_eligible_server: {assigned: 1},
});

export function scoreCase(name, observed) {
  const expected = evaluationLabels[name];
  if (!expected) throw new RangeError(`Unknown rehearsal case ${name}`);
  const choiceMatches = expected.choice === undefined || observed.raw_choice === expected.choice;
  const tableMatches = expected.first_table === undefined || observed.first_table === expected.first_table;
  const triggerMatches = !expected.pre_inference || observed.inference_requests === 0;
  return {
    name, expected, ...observed,
    raw_choice_matches_script_label: expected.choice == null ? null : choiceMatches,
    passed: choiceMatches && tableMatches && triggerMatches && observed.assignments === expected.assigned,
    inference_accuracy: 'unverified_scripted_fixture',
  };
}
