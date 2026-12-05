import { useLayoutEffect, useRef, useState } from 'react'

export type StaffOutcome = 'done' | 'assisted' | 'table_ready' | 'table_not_ready'

export type StaffMember = {
  id: string
  name: string
  role?: string
  checkedIn: boolean
  available?: boolean
  committedTaskId?: string | null
  eligibleForNewTask?: boolean
}

export type StaffTask = {
  id: string
  incidentId?: string | null
  tableId: string
  tableLabel: string
  assigneeStaffId: string
  type: 'readiness_check' | 'clear_table' | 'guest_check'
  status: 'assigned' | 'acknowledged' | 'reported_done' | 'completed' | 'resolved' | 'unresolved'
  reason: string
  evidenceIds?: string[]
  reportedOutcome?: StaffOutcome | null
  verification?: { verdict: string; origin: string } | null
  physicalOutcome?: {
    status: 'pending' | 'resolved' | 'unresolved' | 'not_applicable'
    provenance?: 'observed' | 'simulation' | null
    evidence_id?: string | null
  } | null
}

type TaskAction = { type: 'ack' } | { type: 'report-done'; outcome: StaffOutcome; note?: string }

export type StaffCommand = { sessionId: string; taskId: string; staffId: string } & TaskAction

export type StaffCommandResult =
  | { status: 'accepted' }
  | { status: 'rejected'; reason: string }
  | { status: 'unconfirmed'; reason?: string }

export type StaffActionableEvent = {
  sessionId: string
  revision: number
  taskId: string
  incidentId: string | null
  staffId: string
  renderedAt: string
  renderedAtMs: number
}

export type StaffPanelProps = {
  sessionId: string
  revision: number
  refreshVersion?: number
  tasks: readonly StaffTask[]
  staff: readonly StaffMember[]
  sendCommand?: (command: StaffCommand) => Promise<StaffCommandResult>
  onActionable?: (event: StaffActionableEvent) => void
}

const taskLabels = {
  readiness_check: 'Check readiness',
  clear_table: 'Clear table',
  guest_check: 'Check on guest',
}

const taskStatuses = {
  assigned: 'Assigned',
  acknowledged: 'Acknowledged',
  reported_done: 'Reported done',
  completed: 'Completed',
  resolved: 'Resolved',
  unresolved: 'Unresolved',
}

const reportLabels = {
  done: 'Report clearing done',
  assisted: 'Report guest assisted',
  table_ready: 'Report table ready',
  table_not_ready: 'Report table not ready',
}

const reportedOutcomes = {
  done: 'Clearing done',
  assisted: 'Guest assisted',
  table_ready: 'Table ready',
  table_not_ready: 'Table not ready',
}

const reportOptions: Record<StaffTask['type'], readonly StaffOutcome[]> = {
  readiness_check: ['table_ready', 'table_not_ready'],
  clear_table: ['done'],
  guest_check: ['assisted'],
}

const physicalStatuses = {
  pending: 'Awaiting evidence',
  resolved: 'Verified from evidence',
  unresolved: 'Unresolved',
  not_applicable: 'Not applicable',
}

type Attempt = {
  taskStatus: StaffTask['status']
  refreshVersion?: number
  result: StaffCommandResult | { status: 'pending' }
}

function attemptBlocks(attempt: Attempt | undefined, status: StaffTask['status'], refreshVersion: number) {
  if (attempt?.taskStatus !== status) return false
  return attempt.result.status === 'pending' || attempt.result.status === 'accepted' ||
    (attempt.result.status === 'unconfirmed' && attempt.refreshVersion === refreshVersion)
}

function feedback(result: Attempt['result']) {
  switch (result.status) {
    case 'pending': return 'Sending command…'
    case 'accepted': return 'Awaiting updated task snapshot…'
    case 'rejected': return 'Rejected. ' + result.reason
    case 'unconfirmed': return result.reason ? 'Unconfirmed. ' + result.reason : 'Unconfirmed. Waiting for a task snapshot.'
  }
}

function TaskCard({ task, assignee, sessionId, revision, refreshVersion, hidden, sendCommand, onActionable }: {
  task: StaffTask
  assignee: StaffMember | undefined
  sessionId: string
  revision: number
  refreshVersion: number
  hidden: boolean
  sendCommand: StaffPanelProps['sendCommand']
  onActionable: StaffPanelProps['onActionable']
}) {
  const [attempt, setAttempt] = useState<Attempt>()
  const latestAttempt = useRef<Attempt>(undefined)
  const latestRefresh = useRef(refreshVersion)
  latestRefresh.current = refreshVersion
  const [note, setNote] = useState('')
  const firstControl = useRef<HTMLButtonElement>(null)
  const phaseAttempt = attempt?.taskStatus === task.status ? attempt.result : undefined
  const pending = attemptBlocks(attempt, task.status, refreshVersion)
  const active = task.status === 'assigned' || task.status === 'acknowledged'
  const enabled = !!sendCommand && assignee?.checkedIn === true && !pending

  useLayoutEffect(() => {
    const button = firstControl.current
    if (!enabled || !button || !onActionable) return

    let inView = false
    function record() {
      if (!inView || document.visibilityState !== 'visible' || !button || button.disabled ||
          getComputedStyle(button).visibility !== 'visible') return
      const renderedAtMs = Date.now()
      onActionable?.({
        sessionId,
        revision,
        taskId: task.id,
        incidentId: task.incidentId ?? null,
        staffId: task.assigneeStaffId,
        renderedAt: new Date(renderedAtMs).toISOString(),
        renderedAtMs,
      })
    }
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0
      record()
    })
    observer.observe(button)
    document.addEventListener('visibilitychange', record)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', record)
    }
  }, [enabled, onActionable, revision, sessionId, task.id, task.incidentId, task.assigneeStaffId, task.status])

  async function submit(action: TaskAction) {
    if (!sendCommand || !assignee?.checkedIn || !active ||
        attemptBlocks(latestAttempt.current, task.status, refreshVersion)) return

    const submission: Attempt = { taskStatus: task.status, result: { status: 'pending' } }
    latestAttempt.current = submission
    setAttempt(submission)
    let result: StaffCommandResult
    try {
      result = await sendCommand({ ...action, sessionId, taskId: task.id, staffId: assignee.id })
    } catch {
      result = { status: 'unconfirmed' }
    }
    if (latestAttempt.current !== submission) return
    const settled = { ...submission, result, refreshVersion: latestRefresh.current }
    latestAttempt.current = settled
    setAttempt(settled)
  }

  return <article className="staff-task" hidden={hidden}>
    <h3>{taskLabels[task.type]} · {task.tableLabel}</h3>
    <p>Assigned to {assignee?.name ?? task.assigneeStaffId}{assignee?.role && ' · ' + assignee.role}</p>
    <p>{task.reason}</p>
    <dl>
      <dt>Task status</dt><dd>{taskStatuses[task.status]}</dd>
      {task.reportedOutcome && <>
        <dt>Staff report</dt><dd>{reportedOutcomes[task.reportedOutcome]}</dd>
      </>}
      {task.physicalOutcome && <>
        <dt>Physical outcome</dt>
        <dd>{task.physicalOutcome.provenance === 'simulation' && 'Simulated outcome · '}{physicalStatuses[task.physicalOutcome.status]}</dd>
      </>}
    </dl>
    {active && <div className="staff-actions">
      {!sendCommand && <p>Staff commands unavailable</p>}
      {sendCommand && !assignee?.checkedIn && <p>Staff assignee is unavailable for task actions</p>}
      {task.status === 'assigned'
        ? <button ref={firstControl} type="button" disabled={!enabled} onClick={() => void submit({ type: 'ack' })}>Acknowledge</button>
        : <>
          <label>Report note (optional) <input value={note} disabled={!enabled} onChange={event => setNote(event.target.value)} /></label>
          {reportOptions[task.type].map((outcome, index) => <button
            key={outcome}
            ref={index === 0 ? firstControl : undefined}
            type="button"
            disabled={!enabled}
            onClick={() => {
              const trimmed = note.trim()
              void submit({ type: 'report-done', outcome, ...(trimmed ? { note: trimmed } : {}) })
            }}
          >{reportLabels[outcome]}</button>)}
        </>}
      {phaseAttempt && <p role="status">{feedback(phaseAttempt)}</p>}
    </div>}
  </article>
}

function StaffSession({ sessionId, revision, refreshVersion = revision, tasks, staff, sendCommand, onActionable }: StaffPanelProps) {
  const [selectedId, setSelectedId] = useState('')
  const selected = staff.find(member => member.id === selectedId) ?? staff.find(member => member.checkedIn) ?? staff[0]
  const assigned = tasks.filter(task => task.assigneeStaffId === selected?.id)
  const deliveries = useRef(new Set<string>())
  function recordFirstActionable(event: StaffActionableEvent) {
    if (!onActionable || deliveries.current.has(event.taskId)) return
    deliveries.current.add(event.taskId)
    onActionable(event)
  }

  return <section className="staff-panel" aria-label="Staff tasks">
    <h2>Staff tasks</h2>
    {staff.length > 0 && <label>Server <select value={selected?.id ?? ''} onChange={event => setSelectedId(event.target.value)}>
      {staff.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
    </select></label>}
    {assigned.length === 0 && <p>No committed staff tasks</p>}
    {tasks.map(task => <TaskCard
      key={task.id}
      task={task}
      assignee={staff.find(member => member.id === task.assigneeStaffId)}
      hidden={task.assigneeStaffId !== selected?.id}
      sessionId={sessionId}
      revision={revision}
      refreshVersion={refreshVersion}
      sendCommand={task.assigneeStaffId === selected?.id ? sendCommand : undefined}
      onActionable={onActionable ? recordFirstActionable : undefined}
    />)}
  </section>
}

export function StaffPanel(props: StaffPanelProps) {
  return <StaffSession key={props.sessionId} {...props} />
}
