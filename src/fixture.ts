import { projectSnapshot } from './adapter'
import type { Snapshot, VenueLayout } from './adapter'

export type Table = {
  id: string
  name: string
  seats: number
  displaySeats?: number
  x: number
  z: number
  width?: number
  depth?: number
  rotation?: number
  occupantCount?: number
  evidenceId?: string
  evidenceCrop?: string
  lastReliable?: number
  stateAge?: number
  provenance?: string
  observationState?: 'stale' | 'missing'
  clearingUnderway?: boolean
  readiness: 'Ready' | 'Needs clearing' | 'Not assessed'
  occupancy: 'Occupied' | 'Vacant' | 'Unknown' | 'Unmonitored'
}

const venue: VenueLayout = {
  venue_id: 'part-b-sample', name: 'Part B display sample',
  room: { width: 12, depth: 9 },
  entrance: { entity_id: 'sample-entry', position: { x: 1.8, z: 1.3 } },
  tables: [
    { table_id: 'table-2', label: 'Table 02', capacity: 2, monitored: true, position: { x: 2.8, z: 2.6 }, size: { w: 1.55, d: 1.18 }, rotation_deg: 0 },
    { table_id: 'table-4', label: 'Table 04', capacity: 4, monitored: true, position: { x: 8.4, z: 3.2 }, size: { w: 2.3, d: 1.18 }, rotation_deg: 0 },
    { table_id: 'table-6', label: 'Table 06', capacity: 2, monitored: false, position: { x: 4.3, z: 6.8 }, size: { w: 1.55, d: 1.18 }, rotation_deg: 0 },
  ],
}

export function fixtureSnapshot(sessionId: string, arrival: boolean) {
  const before = { candidate_id: 'clear-2', reason: 'Table 02 has been waiting for clearing longest.', evidence_ids: [] }
  const after = { candidate_id: 'clear-4', reason: 'A party of four is waiting. No other four-seat table is ready.', evidence_ids: [] }
  const raw: Snapshot = {
    session_id: sessionId, venue_id: venue.venue_id, revision: arrival ? 2 : 1,
    mode: 'fixture', footage_kind: 'none', video_time_s: arrival ? 60 : 0,
    dispatch_hold: { hold: true }, waiting_parties: arrival ? [{ size: 4, status: 'waiting' }] : [],
    tables: venue.tables.map(table => ({
      table_id: table.table_id, monitored: table.monitored,
      occupancy: table.monitored ? 'vacant' : 'unknown', readiness: table.monitored ? 'needs_clearing' : 'unknown',
      provenance: 'simulation',
    })),
    ranking: { status: 'current', items: arrival ? [after, before] : [before, { ...after, reason: 'Table 04 also needs clearing.' }] },
    candidates: [
      { candidate_id: 'clear-2', table_id: 'table-2', task_type: 'clear_table', status: 'pending', reason: before.reason },
      { candidate_id: 'clear-4', table_id: 'table-4', task_type: 'clear_table', status: 'pending', reason: after.reason },
    ],
    staff: [], tasks: [],
  }
  return projectSnapshot(raw, venue)
}
