import type { FloorSnapshot, RankedWork } from './state'
import type { Table } from './fixture'
import type { StaffCommand, StaffMember, StaffTask } from './StaffPanel'

export type VenueLayout = {
  venue_id: string
  name: string
  room: { width: number; depth: number }
  camera?: { replays?: { replay_id: string; time_scale: number; usable_until_s?: number | null }[] }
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
  feed?: { status: string; last_new_frame_video_s?: number | null; playback_speed?: number }
  agent?: { status: string; detail?: string | null }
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
    evidence_ids?: string[]
    verification?: { verdict: string; origin: string } | null
  }[]
  tables: {
    table_id: string
    occupancy: 'occupied' | 'vacant' | 'unknown'
    occupant_count?: number | null
    readiness: 'ready' | 'needs_clearing' | 'unknown' | null
    operational_status?: 'clearing_underway' | null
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
    evidence_ids?: string[]
    reported?: { outcome?: 'done' | 'assisted' | 'table_ready' | 'table_not_ready' | null }
    physical_outcome?: { status: 'pending' | 'resolved' | 'unresolved' | 'not_applicable'; provenance?: 'observed' | 'simulation' | null; evidence_id?: string | null }
  }[]
  decisions?: { decision_id: string; kind: string; choice: string; status: string; reason: string }[]
  owner_summary?: {
    status: 'available' | 'insufficient_evidence' | 'unavailable'
    window?: { from_video_s: number; to_video_s: number }
    coverage?: unknown
    source?: string
    sample_size?: number
    evidence_ids?: string[]
    constraints?: { kind: string; evidence_ids: string[]; observed_delay_s?: number }[]
    next_action?: string
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const records = (value: unknown, strings: string[] = [], booleans: string[] = []): boolean =>
  Array.isArray(value) && value.every(item => object(item) &&
    strings.every(key => typeof item[key] === 'string') &&
    booleans.every(key => typeof item[key] === 'boolean'))

const textOrNull = (field: unknown) => field == null || typeof field === 'string'
const idsOrNull = (field: unknown) => field == null || (Array.isArray(field) && field.every(id => typeof id === 'string'))
const enumValue = (field: unknown, values: readonly string[]) => typeof field === 'string' && values.includes(field)

function validVerification(field: unknown) {
  return field == null || (object(field) && typeof field.verdict === 'string' && typeof field.origin === 'string')
}

function validTaskFields(task: Record<string, unknown>): boolean {
  return enumValue(task.task_type, ['readiness_check', 'clear_table', 'guest_check']) &&
    enumValue(task.status, ['assigned', 'acknowledged', 'reported_done', 'completed', 'resolved', 'unresolved']) &&
    idsOrNull(task.evidence_ids) && validVerification(task.verification) && textOrNull(task.incident_id) &&
    (task.reported == null || (object(task.reported) && (task.reported.outcome == null ||
      enumValue(task.reported.outcome, ['done', 'assisted', 'table_ready', 'table_not_ready'])))) &&
    (task.physical_outcome == null || (object(task.physical_outcome) &&
      enumValue(task.physical_outcome.status, ['pending', 'resolved', 'unresolved', 'not_applicable']) &&
      textOrNull(task.physical_outcome.evidence_id)))
}

function validOwnerSummary(value: unknown): boolean {
  if (!object(value) || typeof value.status !== 'string' ||
      !['available', 'insufficient_evidence', 'unavailable'].includes(value.status)) return false
  return textOrNull(value.source) && textOrNull(value.next_action) && idsOrNull(value.evidence_ids) &&
    (value.sample_size == null || (typeof value.sample_size === 'number' && Number.isSafeInteger(value.sample_size) && value.sample_size >= 0)) &&
    (value.window == null || (object(value.window) &&
      typeof value.window.from_video_s === 'number' && typeof value.window.to_video_s === 'number')) &&
    (value.constraints == null || (Array.isArray(value.constraints) && value.constraints.every(constraint =>
      object(constraint) && typeof constraint.kind === 'string' && idsOrNull(constraint.evidence_ids) &&
      (constraint.observed_delay_s == null || (typeof constraint.observed_delay_s === 'number' &&
        Number.isFinite(constraint.observed_delay_s) && constraint.observed_delay_s >= 0)))))
}

export function parseSnapshot(value: unknown): Snapshot {
  if (!object(value) || typeof value.session_id !== 'string' || typeof value.venue_id !== 'string' ||
      typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      (value.mode !== 'fixture' && value.mode !== 'replay') || typeof value.video_time_s !== 'number' ||
      !object(value.dispatch_hold) || typeof value.dispatch_hold.hold !== 'boolean' || !textOrNull(value.dispatch_hold.reason) ||
      !records(value.tables, ['table_id', 'occupancy'], ['monitored']) ||
      !records(value.waiting_parties, ['status']) ||
      !records(value.candidates, ['candidate_id', 'table_id', 'task_type', 'status', 'reason']) ||
      !records(value.staff, ['staff_id', 'name', 'role'], ['checked_in', 'available']) ||
      !records(value.tasks, ['task_id', 'table_id', 'assignee_staff_id', 'task_type', 'status', 'reason']) ||
      (value.agent != null && (!object(value.agent) || typeof value.agent.status !== 'string' ||
        (value.agent.detail != null && typeof value.agent.detail !== 'string'))) ||
      (value.decisions != null && !records(value.decisions, ['decision_id', 'kind', 'choice', 'reason'])) ||
      (value.guest_requests != null && !records(value.guest_requests, ['table_id', 'status'])) ||
      (value.ranking !== null && (!object(value.ranking) || typeof value.ranking.status !== 'string' ||
        !records(value.ranking.items, ['candidate_id', 'reason']))) ||
      (value.owner_summary != null && !validOwnerSummary(value.owner_summary)) ||
      (value.feed != null && (!object(value.feed) || typeof value.feed.status !== 'string')) ||
      !(value.tasks as Record<string, unknown>[]).every(validTaskFields) ||
      !(value.tables as Record<string, unknown>[]).every(table =>
        textOrNull(table.provenance) && textOrNull(table.evidence_id) && textOrNull(table.evidence_crop_url)) ||
      !(value.candidates as Record<string, unknown>[]).every(candidate =>
        textOrNull(candidate.hold_reason) && validVerification(candidate.verification)) ||
      (object(value.ranking) && (!textOrNull(value.ranking.decided_at) ||
        (value.ranking.evaluated_revision != null && typeof value.ranking.evaluated_revision !== 'number'))) ||
      !(value.waiting_parties as Record<string, unknown>[]).every(party => typeof party.size === 'number')) {
    throw new Error('Incomplete shared snapshot.')
  }
  return value as unknown as Snapshot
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
        occupantCount: typeof reliable?.occupant_count === 'number' ? reliable.occupant_count : undefined,
      evidenceId: reliable?.evidence_id ?? undefined,
      evidenceCrop: reliable?.evidence_crop_url ?? undefined,
      lastReliable: typeof fact?.last_reliable_video_s === 'number' ? fact.last_reliable_video_s : undefined,
      stateAge: fact?.state_since_video_s == null ? undefined : Math.max(0, raw.video_time_s - fact.state_since_video_s),
      provenance: fact?.provenance,
      observationState: unmonitored ? undefined : fact?.stale ? 'stale' : !fact ? 'missing' : undefined,
      clearingUnderway: fact?.operational_status === 'clearing_underway',
    }
  })
  const names = new Map(tables.map(table => [table.id, table.name]))
  function describe(candidateId: string, reason: string, evidenceIds: string[] = []): RankedWork {
    const candidate = candidates.get(candidateId)
    const entityId = candidate && names.has(candidate.table_id) ? candidate.table_id : null
    const title = entityId ? `${actions[candidate?.task_type ?? ''] ?? 'Review'} ${names.get(entityId)}` : 'Review recommendation'
    const cited = Array.isArray(evidenceIds) ? evidenceIds.filter(id => typeof id === 'string') : []
    return { id: candidateId, entityId, title, reason, evidenceIds: cited,
      holdReason: candidate?.hold_reason, verification: candidate?.verification }
  }

  const ranking = raw.ranking?.items.map(item => describe(item.candidate_id, item.reason, item.evidence_ids)) ?? null
  const rankedIds = new Set(ranking?.map(work => work.id))
  const unranked = raw.candidates.filter(candidate => candidate.status === 'pending' && !rankedIds.has(candidate.candidate_id))
    .map(candidate => describe(candidate.candidate_id, candidate.reason, candidate.evidence_ids))
  const staff: StaffMember[] = raw.staff.map(member => ({
    id: member.staff_id, name: member.name, role: member.role, checkedIn: member.checked_in,
    available: member.available, committedTaskId: member.committed_task_id, eligibleForNewTask: member.eligible_for_new_task,
  }))
  const tasks: StaffTask[] = raw.tasks.map(task => ({
    id: task.task_id, incidentId: task.incident_id, tableId: task.table_id,
    tableLabel: names.get(task.table_id) ?? task.table_id, assigneeStaffId: task.assignee_staff_id,
    type: task.task_type, status: task.status, reason: task.reason,
    evidenceIds: task.evidence_ids, reportedOutcome: task.reported?.outcome, physicalOutcome: task.physical_outcome,
    verification: task.verification,
  }))
  return {
    sessionId: raw.session_id, revision: raw.revision, dispatchHeld: raw.dispatch_hold.hold,
    holdReason: raw.dispatch_hold.reason, waitingPartySize: raw.waiting_parties.find(party => party.status === 'waiting')?.size,
    ranking, unranked, rankingStatus: raw.ranking?.status, decidedAt: raw.ranking?.decided_at,
    evaluatedRevision: raw.ranking?.evaluated_revision, raw, tables, venue, staff, tasks,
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
  | { status: 'accepted'; revision?: number; sessionId?: string }
  | { status: 'rejected'; reason: string }
  | { status: 'unconfirmed'; reason: string }

export const newCommandId = () => `cmd_${crypto.randomUUID()}`

export type DemoReplayAction = 'reset' | 'restart' | 'staff-drill'

export const sendDemoReplayAction = (action: DemoReplayAction, sessionId: string, commandId: string) =>
  sendSharedCommand(`/demo/replay/${action}`, sessionId, {}, commandId, 12000)

// Staff action retries are scoped to one task and lifecycle action.
const unconfirmedStaffIds = new Map<string, string>()

async function sendSharedCommand(path: string, sessionId: string, body: Record<string, unknown>,
                                 attemptId?: string, timeoutMs = 5000): Promise<CommandResult> {
  const staffKey = attemptId ? null : JSON.stringify([sessionId, path, body])
  const commandId = attemptId ?? (staffKey && unconfirmedStaffIds.get(staffKey)) ?? newCommandId()
  if (staffKey) unconfirmedStaffIds.set(staffKey, commandId)
  try {
    const response = await fetch(apiBase + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, session_id: sessionId, command_id: commandId }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const result = await response.json()
    if (response.status >= 500) return { status: 'unconfirmed', reason: 'Server response failed. Refresh state before retrying.' }
    if (staffKey) unconfirmedStaffIds.delete(staffKey)
    if (response.ok) return {
      status: 'accepted', revision: result.revision,
      ...(typeof result.session_id === 'string' ? { sessionId: result.session_id } : {}),
    }
    return { status: 'rejected', reason: result.reasons?.join(', ') || result.error || `HTTP ${response.status}` }
  } catch {
    return { status: 'unconfirmed', reason: 'Connection lost. Refresh state before retrying.' }
  }
}

export async function readSessionLabel(sessionId: string, signal: AbortSignal): Promise<string | null> {
  const query = new URLSearchParams({ session_id: sessionId, after: '0', limit: '1' })
  const result = await readShared<unknown>(`/events?${query}`, signal)
  if (!object(result) || result.session_id !== sessionId || !Array.isArray(result.events)) return null
  const event = result.events[0]
  if (!object(event) || event.type !== 'session_started' || !object(event.payload) ||
      typeof event.payload.label !== 'string') return null
  return event.payload.label.trim() || null
}

export async function readSnapshot(signal: AbortSignal): Promise<Snapshot> {
  return parseSnapshot(await readShared<unknown>('/state', signal))
}

export async function readEvidence(id: string, signal: AbortSignal): Promise<Evidence> {
  const evidence = await readShared<Evidence>(`/evidence/${encodeURIComponent(id)}`, signal)
  if (evidence.evidence_id !== id || typeof evidence.table_id !== 'string' ||
      typeof evidence.camera_id !== 'string' || typeof evidence.video_time_s !== 'number' ||
      typeof evidence.source_kind !== 'string') {
    throw new Error('Evidence reference is unavailable.')
  }
  return evidence
}

export const evidenceCropUrl = (id: string) => `${apiBase}/evidence/${encodeURIComponent(id)}/crop.jpg`

export function sendStaffAction(action: StaffCommand, sessionId: string): Promise<CommandResult> {
  if (action.sessionId !== sessionId) return Promise.resolve({ status: 'rejected', reason: 'The session changed.' })
  return sendSharedCommand(`/tasks/${encodeURIComponent(action.taskId)}/${action.type}`, sessionId,
    action.type === 'ack' ? { staff_id: action.staffId } : { staff_id: action.staffId, outcome: action.outcome, note: action.note })
}

export const checkInParty = (sessionId: string, commandId: string, size: number) =>
  sendSharedCommand('/host/parties', sessionId, { size, status: 'waiting', source: 'host' }, commandId)

export const releaseDispatch = (sessionId: string, commandId: string) =>
  sendSharedCommand('/dispatch/hold', sessionId, { hold: false, reason: 'Operator released dispatch' }, commandId)

export const setStaffAvailability = (sessionId: string, commandId: string, staffId: string, available: boolean) =>
  sendSharedCommand(`/staff/${encodeURIComponent(staffId)}/availability`, sessionId, { available }, commandId)
