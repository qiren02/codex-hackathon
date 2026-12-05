import assert from 'node:assert/strict';
import test from 'node:test';
import {createModel} from './openai-decisions.mjs';

const env = {OPENAI_API_KEY: 'fixture-key'};
const timed = {
  kind: 'timed_check',
  options: ['check_readiness', 'wait'],
  facts: {
    mode: 'fixture',
    cue: {visibility: 'usable', confidence: 0.92, detections: {seated_count: 0, private_note: 'omit'}},
    table: {occupancy: 'occupied', readiness: 'unknown'},
  },
  evidence: {path: '/local/private.jpg'},
};
const answer = (name, choice) => Response.json({model: 'gpt-6-luna', answers: [{type: 'choice', name, choice}]});

test('timed readiness sends one named choice with structured facts and the caller signal', async () => {
  const signal = new AbortController().signal;
  const model = createModel({env, fetchImpl: async (url, request) => {
    assert.equal(url, 'https://api.openai.com/v1/decisions');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.Authorization, 'Bearer fixture-key');
    assert.equal(request.signal, signal);
    const body = JSON.parse(request.body);
    assert.equal(body.model, 'gpt-6-luna');
    assert.deepEqual(body.questions[0].choices.map(option => option.value), timed.options);
    assert.equal(body.questions[0].name, 'next_action');
    assert.match(body.questions[0].instructions, /brief absence/);
    assert.match(body.questions[0].choices[1].description, /even when zero guests are seated/);
    assert.equal(body.input[0].content[0].data.cue.confidence, 0.92);
    assert.equal(body.input[0].content[0].data.cue.seated_remaining, 0);
    assert.doesNotMatch(request.body, /private_note|private\.jpg|fixture-key/);
    return answer('next_action', 'check_readiness');
  }});
  const result = await model.choose({...timed, signal});
  assert.equal(result.choice, 'check_readiness');
  assert.match(result.reason, /zero seated guests/i);
});

test('ranking preserves the supplied orders and abstention without sending staff names', async () => {
  const options = ['order:cnd_1,cnd_2', 'order:cnd_2,cnd_1', 'abstain'];
  const model = createModel({env, fetchImpl: async (_url, {body}) => {
    const request = JSON.parse(body);
    assert.deepEqual(request.questions[0].choices.map(option => option.value), options);
    assert.match(request.questions[0].choices[0].description, /clearing at tbl_01 .*2 seats.* then clearing at tbl_02 .*4 seats/);
    assert.match(request.questions[0].choices[1].description, /clearing at tbl_02 .*4 seats.* then clearing at tbl_01 .*2 seats/);
    assert.match(request.questions[0].choices[0].description, /pending since source second 30/);
    const {data} = request.input[0].content[0];
    assert.deepEqual(data.waiting_parties, [
      {size: 4, ready_alternatives: [{table_id: 'tbl_03', capacity: 4}]},
      {size: 5, ready_alternatives: []},
    ]);
    assert.equal(data.eligible_server_count, 1);
    assert.doesNotMatch(body, /Private Staff Name/);
    assert.doesNotMatch(body, /private-party/);
    return answer('ranking_order', 'abstain');
  }});
  assert.equal((await model.choose({
    kind: 'ranking', options, facts: {
      candidates: [
        {candidate_id: 'cnd_1', table_id: 'tbl_01', task_type: 'clear_table', created_video_s: 30},
        {candidate_id: 'cnd_2', table_id: 'tbl_02', task_type: 'clear_table', created_video_s: 45},
      ],
      waiting_parties: [{size: 4, party_id: 'private-party-1'}, {size: 5, party_id: 'private-party-2'}],
      tables: [
        {table_id: 'tbl_01', capacity: 2},
        {table_id: 'tbl_02', capacity: 4},
        {table_id: 'tbl_03', capacity: 4, occupancy: 'vacant', readiness: 'ready', evidence_current: true},
        {table_id: 'tbl_04', capacity: 6, occupancy: 'vacant', readiness: 'ready', evidence_current: false},
        {table_id: 'tbl_05', capacity: 6, occupancy: 'occupied', readiness: 'ready', evidence_current: true},
      ],
      staff: [{name: 'Private Staff Name', role: 'server', eligible_for_new_task: true}],
    },
  })).choice, 'abstain');
});

test('a typed provider refusal maps to the worker refusal format', async () => {
  const model = createModel({env, fetchImpl: async () => Response.json({
    answers: [{type: 'refusal', name: 'next_action'}],
  })});
  assert.match((await model.choose(timed)).refusal, /declined/i);
});

test('wrong or missing named answers and malformed JSON are invalid output', async t => {
  for (const [label, respond, rawResponse] of [
    ['unexpected choice', () => answer('next_action', 'clear_table'), {choice: 'clear_table'}],
    ['wrong answer name', () => answer('other', 'check_readiness'), undefined],
    ['malformed JSON', () => new Response('not JSON'), undefined],
    ['free text', () => answer('next_action', 'Private note about a guest'), undefined],
    ['oversized token', () => answer('next_action', 'a'.repeat(129)), undefined],
    ['credential', () => answer('next_action', env.OPENAI_API_KEY), undefined],
  ]) {
    await t.test(label, async () => {
      const model = createModel({env, fetchImpl: async () => respond()});
      await assert.rejects(model.choose(timed), error => {
        assert.equal(error.code, 'invalid_output');
        assert.deepEqual(error.rawResponse, rawResponse);
        return true;
      });
    });
  }
});

test('cancellation reaches the HTTP request and a pre-aborted call makes zero requests', async () => {
  const controller = new AbortController();
  let requests = 0;
  const model = createModel({env, fetchImpl: async (_url, {signal}) => {
    requests++;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
  }});
  const result = model.choose({...timed, signal: controller.signal});
  controller.abort();
  await assert.rejects(result, {name: 'AbortError'});
  await assert.rejects(model.choose({...timed, signal: controller.signal}), {name: 'AbortError'});
  assert.equal(requests, 1);
});

test('missing key and API failures leave secrets and provider bodies out of errors', async () => {
  assert.throws(() => createModel({env: {}}), /OPENAI_API_KEY/);
  const model = createModel({env, fetchImpl: async () => new Response('sensitive provider detail', {status: 403})});
  await assert.rejects(model.choose(timed), {message: 'OpenAI Decisions request failed (HTTP 403).'});
});

test('a replay readiness check waits for an approved crop integration', async () => {
  const model = createModel({env, fetchImpl: () => assert.fail('No request should be sent')});
  assert.match((await model.choose({...timed, facts: {...timed.facts, mode: 'replay'}})).refusal, /crop/i);
});
