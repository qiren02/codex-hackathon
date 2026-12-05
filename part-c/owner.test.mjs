import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOwnerSummary, publishOwnerSummary } from './owner.mjs';
import { StateClient } from './client.mjs';
import { createFixture } from './fixture/service.mjs';
import { ownerWorld } from './fixture/owner-world.mjs';

const table = (table_id, capacity) => ({
  table_id, capacity, occupancy: 'unknown', readiness: 'unknown',
  stale: false, evidence_id: null,
});

const event = (cursor, type, video_time_s, payload, provenance = 'fixture') => ({
  cursor, event_id: `evt_${cursor}`, session_id: 'ses_demo', venue_id: 'ven_demo',
  type, actor: 'fixture', provenance, video_time_s, segment_id: 'seg_1',
  received_at: new Date(video_time_s * 1000).toISOString(),
  committed_at: new Date(video_time_s * 1000).toISOString(), payload,
});

const tableEvent = (cursor, video_time_s, props, evidence_id, type = 'table_state_changed') => event(
  cursor, type, video_time_s,
  { ...props, evidence_id, stale: props.stale ?? false },
);

test('owner summary attributes evidenced waiting time to the observed constraint', () => {
  const state = {
    session_id: 'ses_demo', video_time_s: 100,
    tables: [table('t2', 2), table('t4', 4), table('t8', 4)],
  };
  const events = [
    tableEvent(1, 0, { table_id: 't2', capacity: 2, occupancy: 'vacant', readiness: 'needs_clearing' }, 'ev_reset'),
    tableEvent(2, 0, { table_id: 't4', capacity: 4, occupancy: 'occupied', readiness: 'unknown' }, 'ev_occupied_4'),
    tableEvent(3, 0, { table_id: 't8', capacity: 4, occupancy: 'occupied', readiness: 'unknown' }, 'ev_occupied'),
    event(4, 'waiting_party_changed', 10, { party_id: 'p2', size: 2, status: 'waiting', source: 'fixture' }),
    tableEvent(5, 14, { table_id: 't2', capacity: 2, occupancy: 'vacant', readiness: 'needs_clearing' }, 'ev_reset_14', 'table_evidence_refreshed'),
    tableEvent(6, 14, { table_id: 't4', capacity: 4, occupancy: 'occupied', readiness: 'unknown' }, 'ev_occupied_4_14', 'table_evidence_refreshed'),
    tableEvent(7, 14, { table_id: 't8', capacity: 4, occupancy: 'occupied', readiness: 'unknown' }, 'ev_occupied_14', 'table_evidence_refreshed'),
    tableEvent(8, 20, { table_id: 't2', capacity: 2, occupancy: 'vacant', readiness: 'ready' }, 'ev_reset_done'),
    event(9, 'waiting_party_changed', 30, { party_id: 'p2', size: 2, status: 'seated', source: 'fixture' }),
    tableEvent(10, 34, { table_id: 't2', capacity: 2, occupancy: 'vacant', readiness: 'ready' }, 'ev_ready_2_34', 'table_evidence_refreshed'),
    tableEvent(11, 34, { table_id: 't4', capacity: 4, occupancy: 'occupied', readiness: 'unknown' }, 'ev_occupied_4_34', 'table_evidence_refreshed'),
    tableEvent(12, 34, { table_id: 't8', capacity: 4, occupancy: 'occupied', readiness: 'unknown' }, 'ev_occupied_8_34', 'table_evidence_refreshed'),
    event(13, 'waiting_party_changed', 35, { party_id: 'p4', size: 4, status: 'waiting', source: 'fixture' }),
    tableEvent(14, 40, { table_id: 't4', capacity: 4, occupancy: 'vacant', readiness: 'ready' }, 'ev_ready'),
    event(15, 'waiting_party_changed', 45, { party_id: 'p4', size: 4, status: 'seated', source: 'fixture' }),
    tableEvent(16, 49, { table_id: 't2', capacity: 2, occupancy: 'vacant', readiness: 'ready' }, 'ev_ready_2_49', 'table_evidence_refreshed'),
    tableEvent(17, 49, { table_id: 't4', capacity: 4, occupancy: 'vacant', readiness: 'ready' }, 'ev_ready_4_49', 'table_evidence_refreshed'),
    tableEvent(18, 49, { table_id: 't8', capacity: 4, occupancy: 'occupied', readiness: 'unknown' }, 'ev_occupied_8_49', 'table_evidence_refreshed'),
    event(19, 'waiting_party_changed', 50, { party_id: 'p6', size: 6, status: 'waiting', source: 'fixture' }),
    event(20, 'waiting_party_changed', 60, { party_id: 'p6', size: 6, status: 'left', source: 'fixture' }),
  ];

  const summary = buildOwnerSummary({ state, events, fromVideoS: 0, toVideoS: 100 });
  assert.equal(summary.status, 'available');
  assert.deepEqual(summary.window, { from_video_s: 0, to_video_s: 100 });
  assert.deepEqual(summary.constraints.map(({ kind, observed_delay_s }) => [kind, observed_delay_s]), [
    ['reset_delay', 10],
    ['ready_not_seated', 15],
    ['table_mix_mismatch', 10],
    ['capacity_occupied', 5],
  ]);
  assert.equal(summary.coverage.denominator_s, 100);
  assert.equal(summary.coverage.known_s, 40);
  assert.equal(summary.coverage.unknown_s, 60);
  assert.equal(summary.coverage.sample_size, 3);
  assert.ok(summary.constraints.every(({ evidence_ids }) => evidence_ids.length > 0));
  assert.ok(summary.next_action);
});

test('insufficient event coverage is explicit and one incident cannot recommend layout change', () => {
  const summary = buildOwnerSummary({
    state: { session_id: 'ses_demo', video_time_s: 50, tables: [table('t4', 4)] },
    events: [event(1, 'waiting_party_changed', 10, { party_id: 'p1', size: 8, status: 'waiting', source: 'fixture' })],
    fromVideoS: 0,
    toVideoS: 50,
  });

  assert.equal(summary.status, 'insufficient_evidence');
  assert.equal(summary.coverage.unknown_s, 50);
  assert.deepEqual(summary.constraints, [{ kind: 'insufficient_evidence', evidence_ids: [] }]);
  assert.ok(summary.coverage.sources.includes('fixture'));
  assert.match(summary.next_action, /collect|observe|review/i);
});

test('overlapping wait intervals count once and stale table evidence leaves time unknown', () => {
  const summary = buildOwnerSummary({
    state: { session_id: 'ses_demo', video_time_s: 40, tables: [table('t4', 4)] },
    events: [
      tableEvent(1, 0, { table_id: 't4', capacity: 4, occupancy: 'vacant', readiness: 'ready' }, 'ev_ready'),
      event(2, 'waiting_party_changed', 10, { party_id: 'p1', size: 2, status: 'waiting', source: 'host_fixture' }),
      event(3, 'waiting_party_changed', 15, { party_id: 'p2', size: 2, status: 'waiting', source: 'host_fixture' }),
      event(4, 'waiting_party_changed', 20, { party_id: 'p1', size: 2, status: 'seated', source: 'host_fixture' }),
      event(5, 'waiting_party_changed', 25, { party_id: 'p2', size: 2, status: 'seated', source: 'host_fixture' }),
      event(6, 'waiting_party_changed', 30, { party_id: 'p3', size: 2, status: 'waiting', source: 'host_fixture' }),
      tableEvent(7, 14, { table_id: 't4', capacity: 4, occupancy: 'vacant', readiness: 'ready' }, 'ev_refresh_14', 'table_evidence_refreshed'),
      tableEvent(8, 29, { table_id: 't4', capacity: 4, occupancy: 'vacant', readiness: 'ready' }, 'ev_refresh_29', 'table_evidence_refreshed'),
      tableEvent(9, 35, { table_id: 't4', capacity: 4, occupancy: 'vacant', readiness: 'ready', stale: true }, 'ev_stale'),
      event(10, 'waiting_party_changed', 38, { party_id: 'p3', size: 2, status: 'left', source: 'host_fixture' }),
    ],
    fromVideoS: 0,
    toVideoS: 40,
  });

  assert.equal(summary.status, 'available');
  assert.equal(summary.coverage.known_s, 20);
  assert.equal(summary.coverage.unknown_s, 20);
  assert.equal(summary.coverage.sample_size, 3);
  assert.equal(summary.session_id, 'ses_demo');
  assert.ok(summary.command_id.startsWith('cmd_'));
  assert.equal(summary.constraints[0].kind, 'ready_not_seated');
  assert.equal(summary.constraints[0].observed_delay_s, 20);
  assert.deepEqual(summary.constraints[0].evidence_ids, ['ev_ready', 'ev_refresh_14', 'ev_refresh_29']);
});

test('unknown readiness on another suitable vacant table prevents reset attribution', () => {
  const summary = buildOwnerSummary({
    state: { session_id: 'ses_demo', video_time_s: 20, tables: [table('t2', 2), table('t4', 4)] },
    events: [
      tableEvent(1, 0, { table_id: 't2', capacity: 2, occupancy: 'vacant', readiness: 'needs_clearing' }, 'ev_reset'),
      tableEvent(2, 0, { table_id: 't4', capacity: 4, occupancy: 'vacant', readiness: 'unknown' }, 'ev_uncertain'),
      event(3, 'waiting_party_changed', 10, { party_id: 'p1', size: 2, status: 'waiting', source: 'fixture' }),
    ],
    fromVideoS: 10,
    toVideoS: 20,
  });

  assert.equal(summary.coverage.known_s, 0);
  assert.deepEqual(summary.constraints, [{ kind: 'insufficient_evidence', evidence_ids: [] }]);
});

test('summary is deterministic and publication writes the complete v0.8 body', async () => {
  const input = {
    state: { session_id: 'ses_pub', video_time_s: 10, tables: [table('t4', 4)] },
    events: [],
    fromVideoS: 0,
    toVideoS: 10,
  };
  const first = buildOwnerSummary(input);
  const second = buildOwnerSummary(input);
  assert.deepEqual(first, second);

  let write;
  const result = await publishOwnerSummary({
    write: async (...args) => { write = args; return { revision: 12 }; },
  }, input);
  assert.equal(write[0], '/owner/summary');
  assert.deepEqual(write[1], first);
  assert.equal(write[1].session_id, input.state.session_id);
  assert.ok(write[1].command_id);
  assert.deepEqual(result, { revision: 12 });
});

test('fixture authority stores the published owner summary in its snapshot', async () => {
  const authority = createFixture();
  const client = new StateClient('http://fixture.local', { fetchImpl: authority.fetch });
  const { state, events } = await ownerWorld(client);

  await publishOwnerSummary(client, {
    state,
    events,
    fromVideoS: 0,
    toVideoS: state.video_time_s,
  });

  const snapshot = await client.state();
  assert.equal(snapshot.owner_summary.status, 'available');
  assert.equal(snapshot.owner_summary.session_id, state.session_id);
  assert.deepEqual(snapshot.owner_summary.constraints.map(item => item.kind), [
    'reset_delay', 'ready_not_seated', 'table_mix_mismatch', 'capacity_occupied',
  ]);
  assert.equal((await client.events(state.session_id, 0)).events.at(-1).type, 'owner_summary_recorded');
});

test('the summary reports when several different constraints share the same source time', () => {
  const report = buildOwnerSummary({
    state: {session_id: 'ses_demo', video_time_s: 10, tables: [table('t2', 2), table('t4', 4)]},
    events: [
      tableEvent(1, 0, {table_id: 't2', capacity: 2, occupancy: 'vacant', readiness: 'ready'}, 'ev_ready'),
      tableEvent(2, 0, {table_id: 't4', capacity: 4, occupancy: 'occupied', readiness: 'unknown'}, 'ev_occupied'),
      event(3, 'waiting_party_changed', 0, {party_id: 'p1', size: 2, status: 'waiting'}),
      event(4, 'waiting_party_changed', 0, {party_id: 'p2', size: 4, status: 'waiting'}),
      event(5, 'waiting_party_changed', 0, {party_id: 'p3', size: 8, status: 'waiting'}),
    ],
  });
  assert.equal(report.coverage.known_s, 10);
  assert.equal(report.coverage.overlap_s, 10);
  assert.deepEqual(report.constraints.map(({observed_delay_s}) => observed_delay_s), [10, 10, 10]);
});
