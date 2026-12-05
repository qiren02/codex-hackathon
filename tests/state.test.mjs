import assert from 'node:assert/strict'
import test from 'node:test'
import { updateView, initialView } from '../src/state.ts'
import { contractExample } from './contract-examples.mjs'

const before = {
  sessionId: 'demo', revision: 1, dispatchHeld: true,
  ranking: [
    { id: 'clear-2', entityId: 'table-2', reason: 'Waiting longer.' },
    { id: 'clear-4', entityId: 'table-4', reason: 'Also needs clearing.' },
  ],
}
const after = {
  ...before, revision: 2, ranking: [
    { ...before.ranking[1], reason: 'Party of four has no ready alternative.' },
    before.ranking[0],
  ],
}
test('follow targets the supplied first entity after reprioritization', () => {
  let state = updateView(initialView, { type: 'snapshot', snapshot: before })
  assert.equal(state.entityId, null)
  state = updateView(state, { type: 'follow' })
  assert.equal(state.entityId, 'table-2')
  state = updateView(state, { type: 'snapshot', snapshot: after })
  assert.equal(state.entityId, 'table-4')
  assert.equal(state.workId, 'clear-4')
  assert.equal(state.snapshot.ranking[0].reason, after.ranking[0].reason)
  assert.equal(updateView(state, { type: 'snapshot', snapshot: before }), state)
})
test('manual selection stays put while ranking changes', () => {
  let state = updateView(initialView, { type: 'snapshot', snapshot: before })
  state = updateView(state, { type: 'select', entityId: 'table-2', workId: 'clear-2' })
  state = updateView(state, { type: 'snapshot', snapshot: after })
  assert.equal(state.entityId, 'table-2')
  assert.equal(state.workId, 'clear-2')
  assert.equal(state.snapshot.ranking[0].id, 'clear-4')
})
test('explicit reset clears focus and rejects late snapshots from the previous session', () => {
  let state = updateView(initialView, { type: 'snapshot', snapshot: after })
  state = updateView(state, { type: 'follow' })
  state = updateView(state, { type: 'reset', snapshot: { ...before, sessionId: 'new' } })
  assert.equal(state.mode, 'overview')
  assert.equal(state.entityId, null)
  assert.equal(updateView(state, { type: 'snapshot', snapshot: after }), state)
})

test('a stale ranking keeps the previous follow target', () => {
  let state = updateView(initialView, { type: 'snapshot', snapshot: before })
  state = updateView(state, { type: 'follow' })
  state = updateView(state, { type: 'snapshot', snapshot: { ...after, rankingStatus: 'stale' } })
  assert.equal(state.entityId, 'table-2')
})

test('an unavailable ranking does not move the camera while following', () => {
  let state = updateView(initialView, { type: 'snapshot', snapshot: before })
  state = updateView(state, { type: 'follow' })
  state = updateView(state, { type: 'snapshot', snapshot: { ...after, ranking: null } })
  assert.equal(state.entityId, 'table-2')
  assert.equal(state.cameraEntityId, 'table-2')
  assert.equal(state.mode, 'follow')
})

test('projects the contract venue and F1 snapshot without inventing readiness or rank', async () => {
  const { projectSnapshot } = await import('../src/adapter.ts')
  const venue = contractExample('## 4. Venue layout files')
  const fixture = contractExample('**F1 — fixture contextual operations:**')
  const replay = contractExample('**R1 — real Xynese replay')
  const view = projectSnapshot(fixture, venue)
  assert.deepEqual(view.ranking.map(work => work.id), fixture.ranking.items.map(item => item.candidate_id))
  assert.equal(view.tables.find(table => table.id === 'tbl_01').occupancy, 'Vacant')
  assert.equal(view.tables.find(table => table.id === 'tbl_01').occupantCount, 0)
  assert.equal(view.tables.find(table => table.id === 'tbl_02').clearingUnderway, true)
  const staleView = projectSnapshot({ ...fixture, tables: fixture.tables
    .filter(table => table.table_id !== 'tbl_03')
    .map(table => table.table_id === 'tbl_02' ? { ...table, stale: true } : table) }, venue)
  const staleTable = staleView.tables.find(table => table.id === 'tbl_02')
  assert.equal(staleTable.occupancy, 'Unknown')
  assert.equal(staleTable.observationState, 'stale')
  assert.equal(staleTable.clearingUnderway, true)
  assert.equal(staleView.tables.find(table => table.id === 'tbl_03').observationState, 'missing')
  const replayView = projectSnapshot(replay, venue)
  assert.equal(replayView.tables.find(table => table.id === 'tbl_01').occupancy, 'Unmonitored')
  assert.equal(replayView.tables.find(table => table.id === 'tbl_02').occupantCount, undefined)
  assert.equal(replayView.tables.find(table => table.id === 'tbl_02').readiness, 'Not assessed')
  assert.equal(replayView.ranking, null)
})

test('manual task selection keeps its outcome, then returns to the table or overview as records disappear', () => {
  const tables = [{ id: 'table-2' }, { id: 'table-4' }]
  const first = { ...before, tables, raw: { tasks: [{ task_id: 'tsk_01', status: 'assigned' }] } }
  let state = updateView(initialView, { type: 'snapshot', snapshot: first })
  state = updateView(state, { type: 'select', entityId: 'table-2', workId: null, taskId: 'tsk_01' })
  state = updateView(state, { type: 'snapshot', snapshot: {
    ...first, revision: 2, raw: { tasks: [{ task_id: 'tsk_01', status: 'resolved' }] },
  } })
  assert.equal(state.taskId, 'tsk_01')
  assert.equal(state.entityId, 'table-2')
  state = updateView(state, { type: 'snapshot', snapshot: { ...first, revision: 3, raw: { tasks: [] } } })
  assert.equal(state.taskId, null)
  assert.equal(state.entityId, 'table-2')
  state = updateView(state, { type: 'snapshot', snapshot: { ...first, revision: 4, tables: [tables[1]] } })
  assert.equal(state.mode, 'overview')
  assert.equal(state.entityId, null)
  assert.equal(state.cameraEntityId, null)
})

test('unmapped Follow returns to overview while a manual unmapped click keeps the current camera', () => {
  let state = updateView(initialView, { type: 'snapshot', snapshot: before })
  state = updateView(state, { type: 'follow' })
  const unmapped = { id: 'unmapped', entityId: null, reason: 'Location unavailable.' }
  state = updateView(state, { type: 'select', entityId: null, workId: unmapped.id })
  assert.equal(state.cameraEntityId, 'table-2')
  state = updateView(state, { type: 'snapshot', snapshot: { ...after, ranking: [unmapped] } })
  state = updateView(state, { type: 'follow' })
  assert.equal(state.cameraEntityId, null)
  assert.equal(state.entityId, null)
  assert.equal(state.workId, unmapped.id)
})

test('malformed optional replay mappings leave the clip unavailable', async () => {
  const { readReplayClock } = await import('../src/replay.ts')
  const snapshot = { mode: 'replay', replay_id: 'xynese_202812', session_id: 'replay' }
  for (const replays of [{}, [null], [{ replay_id: 'xynese_202812', time_scale: 1.4, usable_until_s: 'bad' }]]) {
    assert.equal(readReplayClock(snapshot, { camera: { replays } }).status, 'unavailable')
  }
})

test('Xynese eight-seat tables have three chairs on each long side and one at each end', async () => {
  const { seatLayout } = await import('../src/seat-layout.ts')
  const seats = seatLayout(8, 2.65, 0.95, true)
  assert.equal(seats.filter(seat => seat.z > 0).length, 3)
  assert.equal(seats.filter(seat => seat.z < 0).length, 3)
  assert.deepEqual(seats.filter(seat => seat.z === 0).map(seat => seat.rotation), [Math.PI / 2, -Math.PI / 2])
})

test('display tracks interpolate matching IDs and expire across unseen frames', async () => {
  const { replayPeopleAt } = await import('../src/replay-motion.ts')
  const samples = [[0, [[10, 0, 0], [11, 0, 1]]], [0.2, [[10, 1, 0], [12, 2, 0]]], [0.9, [[10, 4, 0]]]]
  assert.deepEqual(replayPeopleAt(samples, 0.1), [[10, 0.5, 0], [11, 0, 1]])
  assert.deepEqual(replayPeopleAt(samples, 0.7), [])
  assert.deepEqual(replayPeopleAt(samples, 0.9), [[10, 4, 0]])
  assert.deepEqual(replayPeopleAt(samples, 1.3), [])
})
