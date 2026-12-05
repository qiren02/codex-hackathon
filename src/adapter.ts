import type { FloorSnapshot, RankedWork } from './state'
import type { Table } from './fixture'

export type VenueLayout = {
  venue_id: string
  name: string
  room: { width: number; depth: number }
  entrance?: { entity_id: string; position: { x: number; z: number } }
  tables: {
    table_id: string
    label: string
    capacity: number
    monitored: boolean
    position: { x: number; z: number }
    size: { w: number; d: number }
    rotation_deg: number
  }[]
}

export type Evidence = {
  evidence_id: string
  table_id: string
  camera_id: string
  video_time_s: number
  source_kind: string
}

export type Snapshot = {
  session_id: string
  venue_id: string
  revision: number
  mode: 'fixture' | 'replay'
  footage_kind: string
  replay_id?: string | null
  video_time_s: number
  feed?: { status: string; last_new_frame_video_s?: number | null }
  dispatch_hold: { hold: boolean; reason?: string | null }
  waiting_parties: { size: number; status: string }[]
  guest_requests?: { table_id: string; status: string }[]
  ranking: {
    status: 'current' | 'stale' | 'pending' | 'held' | 'unavailable'
    decision_id?: string
    decided_at?: string
    evaluated_revision?: number
    items: { candidate_id: string; reason: string; evidence_ids: string[] }[]
  } | null
  candidates: {
    candidate_id: string
    table_id: string
    task_type: string
    status: string
    reason: string
    hold_reason?: string | null
    verification?: { verdict: string; origin: string } | null
  }[]
  tables: {
    table_id: string
    occupancy: 'occupied' | 'vacant' | 'unknown'
    occupant_count?: number | null
    readiness: 'ready' | 'needs_clearing' | 'unknown' | null
    reason?: string
    monitored: boolean
    stale?: boolean
    provenance?: string
    last_reliable_video_s?: number | null
    state_since_video_s?: number
    evidence_id?: string | null
    evidence_crop_url?: string | null
  }[]
  staff: {
    staff_id: string
    name: string
    role: string
    checked_in: boolean
    available: boolean
    eligible_for_new_task?: boolean
    committed_task_id?: string | null
  }[]
  tasks: {
    task_id: string
    incident_id?: string | null
    table_id: string
    assignee_staff_id: string
    task_type: 'readiness_check' | 'clear_table' | 'guest_check'
    status: 'assigned' | 'acknowledged' | 'reported_done' | 'completed' | 'resolved' | 'unresolved'
    reason: string
    verification?: { verdict: string; origin: string } | null
    reported?: { outcome?: 'done' | 'assisted' | 'table_ready' | 'table_not_ready' | null }
    physical_outcome?: { status: 'pending' | 'resolved' | 'unresolved' | 'not_applicable'; provenance?: 'observed' | 'simulation' | null; evidence_id?: string | null }
  }[]
  decisions?: { decision_id: string; kind: string; choice: string; status: string; reason: string }[]
  owner_summary?: {
    status: 'available' | 'insufficient_evidence' | 'unavailable'
    window?: { from_video_s: number; to_video_s: number }
    coverage?: unknown
    constraints?: { kind: string; evidence_ids: string[] }[]
    next_action?: string
  }
}

const actions: Record<string, string> = {
  clear_table: 'Clear',
  readiness_check: 'Check readiness at',
  guest_check: 'Assist guests at',
}

export function projectSnapshot(raw: Snapshot, venue: VenueLayout): FloorSnapshot {
  const facts = new Map(raw.tables.map(table => [table.table_id, table]))
  const candidates = new Map(raw.candidates.map(candidate => [candidate.candidate_id, candidate]))
  const tables: Table[] = venue.tables.map(table => {
    const fact = facts.get(table.table_id)
    const monitored = fact?.monitored ?? table.monitored
    const unmonitored = raw.mode === 'replay' && !monitored
    const reliable = fact && !fact.stale && !unmonitored ? fact : undefined
    return {
      id: table.table_id, name: table.label, seats: table.capacity,
      x: table.position.x - venue.room.width / 2, z: table.position.z - venue.room.depth / 2,
      width: table.size.w, depth: table.size.d, rotation: table.rotation_deg * Math.PI / 180,
      readiness: reliable?.readiness === 'ready' ? 'Ready' : reliable?.readiness === 'needs_clearing' ? 'Needs clearing' : 'Not assessed',
      occupancy: unmonitored ? 'Unmonitored' : reliable?.occupancy === 'occupied' ? 'Occupied' : reliable?.occupancy === 'vacant' ? 'Vacant' : 'Unknown',
      occupantCount: reliable?.occupant_count ?? undefined,
      evidenceId: reliable?.evidence_id ?? undefined,
      evidenceCrop: reliable?.evidence_crop_url ?? undefined,
      lastReliable: fact?.last_reliable_video_s ?? undefined,
      stateAge: fact?.state_since_video_s == null ? undefined : Math.max(0, raw.video_time_s - fact.state_since_video_s),
      provenance: fact?.provenance,
    }
  })
  const names = new Map(tables.map(table => [table.id, table.name]))
  function describe(candidateId: string, reason: string, evidenceIds: string[] = []): RankedWork {
    const candidate = candidates.get(candidateId)
    const entityId = candidate && names.has(candidate.table_id) ? candidate.table_id : null
    const title = entityId ? `${actions[candidate?.task_type ?? ''] ?? 'Review'} ${names.get(entityId)}` : 'Review recommendation'
    return { id: candidateId, entityId, title, reason, evidenceIds,
      holdReason: candidate?.hold_reason, verification: candidate?.verification }
  }

  const ranking = raw.ranking?.items.map(item => describe(item.candidate_id, item.reason, item.evidence_ids)) ?? null
  const rankedIds = new Set(ranking?.map(work => work.id))
  const unranked = raw.candidates.filter(candidate => candidate.status === 'pending' && !rankedIds.has(candidate.candidate_id))
    .map(candidate => describe(candidate.candidate_id, candidate.reason))
  return {
    sessionId: raw.session_id, revision: raw.revision, dispatchHeld: raw.dispatch_hold.hold,
    holdReason: raw.dispatch_hold.reason, waitingPartySize: raw.waiting_parties.find(party => party.status === 'waiting')?.size,
    ranking, unranked, rankingStatus: raw.ranking?.status, decidedAt: raw.ranking?.decided_at,
    evaluatedRevision: raw.ranking?.evaluated_revision, raw, tables, venue,
  }
}

export const apiBase = (import.meta.env?.VITE_FLOORMIND_API ?? '').replace(/\/$/, '')

export async function readShared<T>(path: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(5000)
  const response = await fetch(apiBase + path, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: 'no-store',
  })
  if (!response.ok) throw new Error(`HTTP ${response.status} on ${path}`)
  return response.json() as Promise<T>
}

export type CommandResult =
  | { status: 'accepted'; revision?: number }
  | { status: 'rejected'; reason: string }
  | { status: 'unconfirmed'; reason: string }

// Keep the same key when a timeout leaves a command's outcome unknown.
const unconfirmedIds = new Map<string, string>()

export async function sendSharedCommand(path: string, sessionId: string, body: Record<string, unknown>): Promise<CommandResult> {
  const key = JSON.stringify([sessionId, path, body])
  const commandId = unconfirmedIds.get(key) ?? `cmd_${crypto.randomUUID()}`
  unconfirmedIds.set(key, commandId)
  try {
    const response = await fetch(apiBase + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, session_id: sessionId, command_id: commandId }),
      signal: AbortSignal.timeout(5000),
    })
    const result = await response.json()
    if (response.status >= 500) return { status: 'unconfirmed', reason: 'Server response failed. Refresh state before retrying.' }
    unconfirmedIds.delete(key)
    if (response.ok) return { status: 'accepted', revision: result.revision }
    return { status: 'rejected', reason: result.reasons?.join(', ') || result.error || `HTTP ${response.status}` }
  } catch {
    return { status: 'unconfirmed', reason: 'Connection lost. Refresh state before retrying.' }
  }
}
