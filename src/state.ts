import type { Snapshot, VenueLayout } from './adapter'
import type { Table } from './fixture'
import type { StaffMember, StaffTask } from './StaffPanel'

export type RankedWork = {
  id: string
  entityId: string | null
  title: string
  reason: string
  evidenceIds?: string[]
  holdReason?: string | null
  verification?: { verdict: string; origin: string } | null
}
export type FloorSnapshot = {
  sessionId: string
  revision: number
  dispatchHeld: boolean
  holdReason?: string | null
  waitingPartySize?: number
  rankingStatus?: 'current' | 'stale' | 'pending' | 'held' | 'unavailable'
  decidedAt?: string
  evaluatedRevision?: number
  staff?: StaffMember[]
  tasks?: StaffTask[]
  raw?: Snapshot
  tables?: Table[]
  venue?: VenueLayout
  ranking: RankedWork[] | null
  unranked?: RankedWork[]
}
type View = {
  snapshot: FloorSnapshot | null
  mode: 'overview' | 'follow' | 'manual'
  workId: string | null
  taskId: string | null
  entityId: string | null
  cameraEntityId: string | null
}
type Action =
  | { type: 'snapshot' | 'reset'; snapshot: FloorSnapshot }
  | { type: 'select'; entityId: string | null; workId: string | null; taskId?: string }
  | { type: 'overview' | 'follow' }

export const initialView: View = { snapshot: null, mode: 'overview', workId: null, taskId: null, entityId: null, cameraEntityId: null }

function follow(view: View): View {
  const { ranking, rankingStatus } = view.snapshot ?? {}
  if (!ranking || (rankingStatus && rankingStatus !== 'current')) {
    return { ...view, mode: 'follow' }
  }
  const first = ranking[0]
  return { ...view, mode: 'follow', workId: first?.id ?? null, taskId: null, entityId: first?.entityId ?? null,
    cameraEntityId: first?.entityId ?? null }
}

export function updateView(view: View, action: Action): View {
  switch (action.type) {
    case 'reset':
      return { ...initialView, snapshot: action.snapshot }
    case 'snapshot': {
      const { snapshot } = action
      if (view.snapshot && (snapshot.sessionId !== view.snapshot.sessionId ||
          snapshot.revision <= view.snapshot.revision)) return view
      const workId = (snapshot.ranking?.some(work => work.id === view.workId) ||
        snapshot.unranked?.some(work => work.id === view.workId)) ? view.workId : null
      const taskId = snapshot.raw?.tasks.some(task => task.task_id === view.taskId) ? view.taskId : null
      const mapped = (id: string | null) => !id || !snapshot.tables || snapshot.tables.some(table => table.id === id)
      if (!mapped(view.entityId) || !mapped(view.cameraEntityId)) return { ...initialView, snapshot }
      const next = { ...view, snapshot, workId, taskId }
      return view.mode === 'follow' ? follow(next) : next
    }
    case 'select':
      return { ...view, mode: 'manual', entityId: action.entityId, workId: action.workId, taskId: action.taskId ?? null, cameraEntityId: action.entityId ?? view.cameraEntityId }
    case 'follow':
      return follow(view)
    case 'overview':
      return { ...initialView, snapshot: view.snapshot }
  }
}
