import { useEffect, useLayoutEffect, useRef, useReducer, useState } from 'react'
import type { ComponentRef } from 'react'
import { Canvas } from '@react-three/fiber'
import { Html, OrbitControls } from '@react-three/drei'
import { fixtureSnapshot } from './fixture'
import { apiBase, checkInParty, newCommandId, projectSnapshot, readEvidence, readSessionLabel, readShared, readSnapshot,
  releaseDispatch, sendDemoReplayAction, sendStaffAction, setStaffAvailability } from './adapter'
import type { CommandResult, DemoReplayAction, Evidence, VenueLayout } from './adapter'
import { initialView, updateView } from './state'
import { FloorSurface, TableFurniture } from './Furniture'
import { StaffPanel } from './StaffPanel'
import { DecisionEvidence } from './DecisionEvidence'
import type { StaffActionableEvent, StaffCommand } from './StaffPanel'
import { footage, readReplayClock } from './replay'
import type { ReplayClock } from './replay'
import { hasReplayPeople, ReplayPeople } from './ReplayPeople'
import { xyneseReplayCamera, overviewCamera, replayLayout } from './replay-layout'
import './style.css'

const supportsWebGL = !!document.createElement('canvas').getContext('webgl2')
const tabs = ['Twin', 'Live Feed', 'Raw Data'] as const

type OperatorAttempt = {
  session: string
  id: string
  action: string
  label: string
  startedRevision: number
  submit: (session: string, commandId: string) => Promise<CommandResult>
  retryAfterPoll?: number
  needsRefresh?: boolean
  result: CommandResult | { status: 'pending' }
}

type DemoReplayOptions = {
  reset_enabled: boolean
  restart_enabled?: boolean
  staff_drill_enabled?: boolean
  staff_drill_active?: boolean
}

type DemoReplayAttempt = {
  action: DemoReplayAction
  sourceSession: string
  commandId: string
  result: CommandResult | { status: 'pending' }
}

function syncReplayVideo(video: HTMLVideoElement, clock: ReplayClock, replayEnd: number, running: boolean) {
  if (clock.mediaTime == null || video.readyState < 1) return
  const nextTime = Math.min(clock.mediaTime, replayEnd, video.duration)
  if (Number.isFinite(nextTime) && Math.abs(video.currentTime - nextTime) > (running ? 0.55 : 0.03)) {
    video.currentTime = nextTime
  }
  video.playbackRate = Math.max(0.0625, Math.min(16, clock.mediaRate))
}

function FloorCamera({ version, target, overview }: {
  version: number; target: [number, number, number]; overview: [number, number, number]
}) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  const [x, y, z] = target
  useLayoutEffect(() => {
    const orbit = controls.current
    if (!orbit) return
    const damping = orbit.enableDamping
    orbit.enableDamping = false
    orbit.update()
    orbit.object.position.set(...overview)
    orbit.target.set(0, 0, 0)
    orbit.update()
    orbit.saveState()
    orbit.enableDamping = damping
  }, [version, overview])
  useLayoutEffect(() => {
    controls.current?.target.set(x, y, z)
    controls.current?.update()
  }, [x, y, z, version])

  return <OrbitControls ref={controls} enableDamping minDistance={5} maxDistance={23} maxPolarAngle={Math.PI / 2.18} />
}

function App() {
  const [tab, setTab] = useState<(typeof tabs)[number]>('Twin')
  const [clip, setClip] = useState(0)
  const [replayClock, setReplayClock] = useState<ReplayClock | null>(null)
  const [feedPlaying, setFeedPlaying] = useState(false)
  const [sampleTime, setSampleTime] = useState(0)
  const [mediaError, setMediaError] = useState('')
  const [demoOptions, setDemoOptions] = useState<{ sessionId: string; options: DemoReplayOptions } | null>(null)
  const [demoAttempt, setDemoAttempt] = useState<DemoReplayAttempt | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [labelLayer, setLabelLayer] = useState<HTMLDivElement | null>(null)
  const [view, dispatch] = useReducer(updateView, {
    ...initialView,
    snapshot: apiBase ? { sessionId: 'loading', revision: 0, dispatchHeld: true, ranking: null, tables: [] }
      : fixtureSnapshot('sample', false),
  })
  const [staffVisible, setStaffVisible] = useState(false)
  const [sessionLabel, setSessionLabel] = useState<{ session: string; label: string } | null>(null)
  const [delivery, setDelivery] = useState<StaffActionableEvent | null>(null)
  const [cameraVersion, resetCamera] = useState(0)
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [connectionError, setConnectionError] = useState('')
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [commands, setCommands] = useState<Record<string, OperatorAttempt>>({})
  const inFlight = useRef(new Set<string>())
  const pollSequence = useRef(0)
  const [evidence, setEvidence] = useState<{ session: string; record: Evidence } | null>(null)

  useEffect(() => {
    if (!apiBase) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let venue: VenueLayout | undefined
    let sessionId: string | undefined
    let acceptedRevision = -1
    const retired = new Set<string>()
    const poll = async () => {
      const sequence = ++pollSequence.current
      try {
        const raw = await readSnapshot(controller.signal)
        if (retired.has(raw.session_id) || (sessionId === raw.session_id && raw.revision < acceptedRevision)) return
        if (!venue || venue.venue_id !== raw.venue_id || sessionId !== raw.session_id) {
          venue = await readShared<VenueLayout>('/venue', controller.signal)
          if (venue.venue_id !== raw.venue_id) throw new Error('The venue changed while state was loading.')
        }
        if (controller.signal.aborted) return
        const snapshot = projectSnapshot(raw, venue)
        // Heartbeats can advance the media clock without changing the domain revision.
        setReplayClock(readReplayClock(raw, venue))
        if (sessionId !== raw.session_id) {
          if (sessionId) retired.add(sessionId)
          sessionId = raw.session_id
          dispatch({ type: 'reset', snapshot })
          resetCamera(version => version + 1)
          setAnswer('')
          setCommands({})
        } else {
          dispatch({ type: 'snapshot', snapshot })
        }
        acceptedRevision = raw.revision
        setCommands(previous => {
          const refreshed = Object.values(previous).filter(attempt => attempt.session === raw.session_id &&
            attempt.needsRefresh && sequence > (attempt.retryAfterPoll ?? 0))
          if (!refreshed.length) return previous
          return { ...previous, ...Object.fromEntries(refreshed.map(attempt =>
            [attempt.action, { ...attempt, needsRefresh: false }])) }
        })
        setRefreshVersion(version => version + 1)
        setConnectionError('')
      } catch {
        if (!controller.signal.aborted) setConnectionError('Shared state refresh failed. The last view may be stale.')
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 500)
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [])
  const snapshot = view.snapshot!
  const isReplay = snapshot.raw?.mode === 'replay'
  const isRealReplay = isReplay && snapshot.raw?.footage_kind === 'real'
  const options = demoOptions?.sessionId === snapshot.sessionId ? demoOptions.options : null
  const staff = snapshot.staff ?? []
  const tasks = snapshot.tasks ?? []
  const offerStaffDrill = isRealReplay && options?.staff_drill_enabled === true && !staff.length && !tasks.length
  const currentDemoAttempt = demoAttempt?.sourceSession === snapshot.sessionId ? demoAttempt : null
  const demoBusy = currentDemoAttempt?.result.status === 'pending' || currentDemoAttempt?.result.status === 'accepted'
  const activeDemoAction = demoAttempt?.result.status === 'accepted' && demoAttempt.result.sessionId === snapshot.sessionId
    ? demoAttempt.action : null
  const isStaffDrill = !isReplay && (options?.staff_drill_active === true || activeDemoAction === 'staff-drill')
  useEffect(() => {
    const sessionId = snapshot.raw?.session_id
    if (!sessionId) return
    const controller = new AbortController()
    void readShared<DemoReplayOptions>('/demo/replay', controller.signal)
      .then(options => { if (!controller.signal.aborted) setDemoOptions({ sessionId, options }) })
      .catch(() => {})
    return () => controller.abort()
  }, [snapshot.raw?.session_id])
  useEffect(() => {
    if (isStaffDrill) {
      setFeedPlaying(false)
      setTab('Twin')
      setStaffVisible(true)
    }
    if (isReplay && activeDemoAction) {
      setFeedPlaying(true)
      if (activeDemoAction === 'restart') setStaffVisible(false)
    }
  }, [activeDemoAction, isReplay, isStaffDrill])
  const xyneseReplay = isReplay && snapshot.raw?.venue_id === 'venue_xynese'
  const cameraOverview = xyneseReplay ? xyneseReplayCamera : overviewCamera
  const tables = replayLayout(snapshot.tables ?? [], snapshot.raw?.venue_id, isReplay)
  const room = snapshot.venue?.room ?? { width: 12, depth: 9 }
  const entrance = snapshot.venue?.entrance
  const labeledSession = snapshot.raw?.session_id
  useEffect(() => {
    if (!labeledSession) return
    const controller = new AbortController()
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const lookup = async () => {
      try {
        const label = await readSessionLabel(labeledSession, controller.signal)
        if (label && !controller.signal.aborted) setSessionLabel({ session: labeledSession, label })
      } catch {
        if (!controller.signal.aborted) retryTimer = setTimeout(() => void lookup(), 1_000)
      }
    }
    void lookup()
    return () => {
      controller.abort()
      clearTimeout(retryTimer)
    }
  }, [labeledSession])
  const activeLabel = sessionLabel?.session === labeledSession ? sessionLabel?.label : undefined
  const sourceLabel = isReplay
    ? `Replay session · ${activeLabel ?? 'provenance unavailable'}`
    : isStaffDrill ? 'Simulated staff drill' : apiBase && !snapshot.raw ? 'Waiting for shared state' : 'Simulated fixture'
  const fixtureLabel = !isReplay && activeLabel ? `Fixture session · ${activeLabel}` : null
  const clock = replayClock?.sessionId === snapshot.sessionId ? replayClock : null
  const sourceClip = isReplay
    ? footage.find(item => item.replayId === clock?.replayId && clock.status !== 'unavailable')
    : isStaffDrill ? undefined : footage[clip]
  useLayoutEffect(() => { setMediaError('') }, [snapshot.sessionId, sourceClip])
  const mediaTime = clock?.mediaTime ?? 0
  // Leave enough room for the browser to pause before the first excluded frame.
  const replayEnd = clock?.cutoff != null ? Math.max(0, clock.cutoff - Math.max(0.1, clock.mediaRate * 0.075)) : Infinity
  const replayFinished = clock?.status === 'ended'
  const replayCanRestart = isRealReplay && replayFinished && options?.restart_enabled === true
  const replayCanPlay = !connectionError && clock?.status === 'playing' && clock.mediaTime !== null && mediaTime < replayEnd
  const mediaRunning = !demoBusy && feedPlaying && (!isReplay || replayCanPlay)
  function playVideo(video: HTMLVideoElement) {
    video.muted = true
    void video.play().catch(error => {
      if (videoRef.current === video && error.name !== 'AbortError') setMediaError('The browser could not play this clip.')
    })
  }
  useEffect(() => {
    const video = videoRef.current
    if (!video || !sourceClip) return

    function sync() {
      if (!video) return
      if (isReplay && feedPlaying && !connectionError && clock) {
        syncReplayVideo(video, clock, replayEnd, mediaRunning)
      } else if (!isReplay) {
        video.playbackRate = 1
      }
      if (mediaRunning && video.paused && !video.ended && video.currentTime < replayEnd) {
        playVideo(video)
      } else if (!mediaRunning && !video.paused) {
        video.pause()
      }
    }

    sync()
    video.addEventListener('loadedmetadata', sync)
    return () => video.removeEventListener('loadedmetadata', sync)
  }, [clock, connectionError, feedPlaying, isReplay, mediaRunning, replayEnd, sourceClip])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !Number.isFinite(replayEnd)) return
    let frame = 0
    const stopAtEnd = () => {
      if (video.currentTime >= replayEnd) video.pause()
    }
    const checkFrame = () => {
      stopAtEnd()
      frame = requestAnimationFrame(checkFrame)
    }
    if (mediaRunning) frame = requestAnimationFrame(checkFrame)
    video.addEventListener('timeupdate', stopAtEnd)
    return () => {
      cancelAnimationFrame(frame)
      video.removeEventListener('timeupdate', stopAtEnd)
    }
  }, [mediaRunning, replayEnd, sourceClip, snapshot.sessionId])
  const toggleFeed = () => {
    if (isReplay && replayFinished) {
      if (replayCanRestart) void runDemoAction('restart')
      return
    }
    setMediaError('')
    const video = videoRef.current
    if (!video) return
    if (feedPlaying) {
      video.pause()
    } else if (!isReplay || (clock && replayCanPlay)) {
      if (isReplay && clock) syncReplayVideo(video, clock, replayEnd, true)
      if (!isReplay && video.ended) video.currentTime = 0
      playVideo(video)
    }
    setFeedPlaying(!feedPlaying)
  }
  const runDemoAction = async (action: DemoReplayAction) => {
    const sourceSession = snapshot.sessionId
    const key = `${sourceSession}:demo-replay`
    if (demoBusy || connectionError || inFlight.current.has(key)) return
    if (action === 'reset' && !window.confirm('Clear the demo database and restart this clip from the beginning?')) return
    const commandId = currentDemoAttempt?.action === action && currentDemoAttempt.result.status === 'unconfirmed'
      ? currentDemoAttempt.commandId : newCommandId()
    inFlight.current.add(key)
    setDemoAttempt({ action, sourceSession, commandId, result: { status: 'pending' } })
    setMediaError('')
    const result = await sendDemoReplayAction(action, sourceSession, commandId)
    inFlight.current.delete(key)
    setDemoAttempt(previous => previous?.commandId === commandId ? { ...previous, result } : previous)
  }
  const playButtonActive = feedPlaying && !replayFinished
  const demoError = currentDemoAttempt?.result.status === 'rejected' || currentDemoAttempt?.result.status === 'unconfirmed'
    ? currentDemoAttempt.result.reason : ''
  const demoDrillControl = isStaffDrill && options?.restart_enabled
    ? <button type="button" disabled={demoBusy || !!connectionError}
      onClick={() => void runDemoAction('restart')}>Return to CCTV</button>
    : offerStaffDrill
      ? <button type="button" disabled={demoBusy || !!connectionError}
        onClick={() => void runDemoAction('staff-drill')}>Open simulated T2 check</button> : null
  const feedControl = (context: 'Twin' | 'Live Feed') => <>
    {!isStaffDrill && <button type="button" onClick={toggleFeed}
      disabled={demoBusy || (replayFinished ? !replayCanRestart || !!connectionError : !sourceClip)}
      aria-label={`${playButtonActive ? 'Pause' : 'Play'} ${context} feed`}>
      {playButtonActive ? 'Pause feed' : 'Play feed'}
    </button>}
    {isReplay && options?.reset_enabled && <button type="button" onClick={() => void runDemoAction('reset')}
      disabled={demoBusy || !!connectionError}>Reset replay</button>}
    {demoBusy && <span role="status" className="feed-status">{currentDemoAttempt.action === 'staff-drill'
      ? 'Opening staff drill…' : currentDemoAttempt.action === 'reset' ? 'Resetting replay…' : 'Restarting replay…'}</span>}
    {demoError && <span role="status" className="feed-status">{demoError}</span>}
  </>
  const feedStatus = isStaffDrill ? '' : mediaError || (isReplay
    ? connectionError ? 'Replay paused · shared state is stale'
      : !sourceClip ? 'Matching clip unavailable' : clock?.status !== 'playing' ? `Replay feed · ${clock?.status ?? 'unavailable'}`
      : clock.mediaTime == null ? 'Waiting for the first reported frame' : `Replay time ${mediaTime.toFixed(1)} s`
    : `Sample video · ${sampleTime.toFixed(1)} s · separate from Twin state`)
  const tableNames = new Map(tables.map(table => [table.id, table.name]))
  const owner = snapshot.raw?.owner_summary
  const agent = snapshot.raw?.agent
  const queueUnavailable = snapshot.ranking === null || snapshot.rankingStatus === 'unavailable'
  const rankingRefreshing = snapshot.rankingStatus === 'stale' || snapshot.rankingStatus === 'pending'
  const queueEmpty = !connectionError && snapshot.ranking?.length === 0 &&
    (!snapshot.rankingStatus || snapshot.rankingStatus === 'current')
  const offerReplayReview = isRealReplay && !connectionError && !mediaError && sourceClip &&
    !snapshot.ranking?.length && !snapshot.unranked?.length
  const openGuestLocations = new Set(snapshot.raw?.guest_requests?.filter(request => request.status === 'open').map(request => request.table_id))
  const sendStaffCommand = (action: StaffCommand) => sendStaffAction(action, snapshot.sessionId)
  function isOperatorLocked(action: string) {
    const attempt = commands[action]
    if (!attempt || attempt.session !== snapshot.sessionId) return false
    const { result } = attempt
    return result.status === 'pending' || result.status === 'unconfirmed'
      || (result.status === 'accepted' && snapshot.revision < (result.revision ?? attempt.startedRevision + 1))
  }
  async function submitCommand(attempt: OperatorAttempt) {
    const { session, id, action } = attempt
    const key = `${session}:${action}`
    if (session !== snapshot.sessionId || inFlight.current.has(key)) return
    inFlight.current.add(key)
    setCommands(previous => ({ ...previous, [action]: { ...attempt, result: { status: 'pending' }, needsRefresh: false } }))
    const result = await attempt.submit(session, id)
    inFlight.current.delete(key)
    const retryAfterPoll = result.status === 'unconfirmed' ? pollSequence.current : undefined
    setCommands(previous => previous[action]?.id === id
      ? { ...previous, [action]: { ...attempt, result, retryAfterPoll, needsRefresh: retryAfterPoll != null } } : previous)
  }
  function runCommand(action: string, label: string, submit: OperatorAttempt['submit']) {
    if (!snapshot.raw || connectionError || isOperatorLocked(action)) return
    void submitCommand({
      action, label, session: snapshot.sessionId, id: newCommandId(), startedRevision: snapshot.revision,
      submit, result: { status: 'pending' },
    })
  }
  const selected = tables.find(table => table.id === view.entityId)
  const rankedDecision = snapshot.ranking?.find(work => work.id === view.workId)
  const decision = rankedDecision ?? snapshot.unranked?.find(work => work.id === view.workId)
  const previousDecision = rankingRefreshing && rankedDecision != null
  const selectedTask = tasks.find(task => task.id === view.taskId)
  const citedEvidence = [...new Set(selectedTask?.evidenceIds ?? decision?.evidenceIds ?? [])]
  if (selected?.evidenceId && citedEvidence.includes(selected.evidenceId)) {
    citedEvidence.splice(citedEvidence.indexOf(selected.evidenceId), 1)
    citedEvidence.unshift(selected.evidenceId)
  }
  const citationLabel = selectedTask ? 'Task evidence' : 'Decision evidence'
  const evidenceId = selected?.evidenceId
  const tableId = selected?.id
  const evidenceSession = snapshot.sessionId
  useEffect(() => {
    if (!evidenceId) return
    const controller = new AbortController()
    void readEvidence(evidenceId, controller.signal)
      .then(record => {
        if (!controller.signal.aborted && record.evidence_id === evidenceId && record.table_id === tableId) {
          setEvidence({ session: evidenceSession, record })
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [evidenceId, tableId, evidenceSession])
  const selectedEvidence = evidence?.session === evidenceSession && evidence.record.evidence_id === evidenceId
    && evidence.record.table_id === tableId ? evidence.record : null
  const unmappedFollow = view.mode === 'follow' && view.workId !== null && view.cameraEntityId === null
  const needsOverview = view.mode === 'overview' || unmappedFollow
  useEffect(() => {
    if (needsOverview) resetCamera(version => version + 1)
  }, [needsOverview])
  const cameraTable = tables.find(table => table.id === view.cameraEntityId)
  const target: [number, number, number] = cameraTable ? [cameraTable.x, 0, cameraTable.z] : [0, 0, 0]
  const home = () => { dispatch({ type: 'overview' }); resetCamera(version => version + 1) }

  return <div className="shell">
    <aside className="rail">
      <strong className="brand">FloorMind</strong>
      <nav aria-label="Workspace">
        {tabs.map(name => <button key={name} aria-current={tab === name ? 'page' : undefined} onClick={() => setTab(name)}>{name}</button>)}
      </nav>
    </aside>
    <main>
      <section aria-label="Live Feed" aria-hidden={tab !== 'Live Feed'}>
        <div hidden={tab !== 'Live Feed'}>
          <h1>Live Feed</h1>
          <p>{isReplay
            ? sourceClip && !connectionError && !mediaError ? 'Replay matched to the Twin session'
              : connectionError ? 'Shared replay state is stale' : 'Matching CCTV replay unavailable'
            : isStaffDrill ? 'Simulated staff drill' : 'Sample replay'}</p>
          {!isReplay && !isStaffDrill && <label>Clip <select value={clip} onChange={event => {
            setFeedPlaying(false)
            setMediaError('')
            setSampleTime(0)
            setClip(Number(event.target.value))
          }}>
            {footage.map((item, index) => <option key={item.replayId} value={index}>Sample {index + 1}</option>)}
          </select></label>}
          {feedControl('Live Feed')}
          {demoDrillControl}
          {feedStatus && <span className="feed-status">{feedStatus}</span>}
        </div>
        {/* The Twin reads this player's clock while its controls are on the other tab. */}
        {sourceClip && <div className={`replay-player${tab === 'Live Feed' ? '' : ' offscreen'}`} inert={tab !== 'Live Feed'}>
          <video key={`${sourceClip.replayId}:${snapshot.sessionId}`} ref={videoRef}
            src={clock?.cutoff == null ? sourceClip.url : `${sourceClip.url}#t=0,${clock.cutoff}`}
            controls={!isReplay && tab === 'Live Feed'} controlsList="nofullscreen" disablePictureInPicture playsInline muted preload="metadata"
            onPlay={() => { if (!isReplay) setFeedPlaying(true) }}
            onPause={() => { if (!isReplay && videoRef.current?.readyState) setFeedPlaying(false) }}
            onEnded={() => { if (!isReplay) setFeedPlaying(false) }}
            onTimeUpdate={event => { if (!isReplay) setSampleTime(event.currentTarget.currentTime) }}
            onError={() => setMediaError('This clip is unavailable.')} />
          <span className="replay-camera-label" aria-hidden="true">XYNESE</span></div>}
      </section>
      {tab === 'Raw Data' && <>
        <h1>Raw Data</h1>
        <p className="session-source">{sourceLabel} · Revision {snapshot.revision}</p>
        {fixtureLabel && <p className="session-source">{fixtureLabel}</p>}
        <pre>{JSON.stringify(snapshot.raw ?? { ...snapshot, tables }, null, 2)}</pre>
      </>}
      <div hidden={tab !== 'Twin'}>
        <header className="heading"><div><h1>Shift floor</h1><p className="session-source">{sourceLabel}</p>
          {fixtureLabel && <p className="session-source">{fixtureLabel}</p>}{connectionError && <p role="status">{connectionError}</p>}</div>
          <div className="actions">
            {isStaffDrill && demoDrillControl}
            {offerStaffDrill && !staffVisible
              ? <button type="button" className="staff-drill-button" disabled={demoBusy || !!connectionError}
                onClick={() => void runDemoAction('staff-drill')}>Staff tasks · simulation</button>
              : <button type="button" aria-pressed={staffVisible} onClick={() => setStaffVisible(visible => !visible)}>Staff tasks</button>}
            <button onClick={() => dispatch({ type: 'follow' })} disabled={!!connectionError} aria-pressed={view.mode === 'follow'}>Follow priority</button>
            <button className="primary" disabled={!!snapshot.waitingPartySize || !!(apiBase && !snapshot.raw) || isOperatorLocked('check-in') || !!connectionError} onClick={() => {
              if (apiBase) runCommand('check-in', 'Party check-in', (session, commandId) => checkInParty(session, commandId, 4))
              else dispatch({ type: 'snapshot', snapshot: fixtureSnapshot(snapshot.sessionId, true) })
              setAnswer('')
            }}>Check in party of four</button>
            {apiBase ? <button disabled={!snapshot.raw || !snapshot.dispatchHeld || isOperatorLocked('dispatch') || !!connectionError}
              onClick={() => runCommand('dispatch', 'Dispatch release', releaseDispatch)}>Release dispatch</button>
              : <button onClick={() => {
                dispatch({ type: 'reset', snapshot: fixtureSnapshot(crypto.randomUUID(), false) })
                setAnswer('')
                setFeedPlaying(false)
                setSampleTime(0)
                setMediaError('')
                resetCamera(version => version + 1)
              }}>Reset fixture</button>}
            {Object.values(commands).filter(attempt => attempt.session === snapshot.sessionId).map(attempt =>
              <div key={attempt.action}>
                <p role="status">{attempt.label} · {attempt.result.status}
                  {'reason' in attempt.result ? ` · ${attempt.result.reason}` : ''}</p>
                {(attempt.result.status === 'unconfirmed' ||
                  (attempt.result.status === 'pending' && attempt.retryAfterPoll != null)) && <button
                  aria-disabled={attempt.result.status === 'pending' || !!attempt.needsRefresh || !!connectionError}
                  onClick={() => {
                    if (attempt.result.status === 'unconfirmed' && !attempt.needsRefresh && !connectionError) void submitCommand(attempt)
                  }}>Retry {attempt.label.toLowerCase()}</button>}
              </div>)}
          </div>
        </header>
        <div className="workspace">
          <div>
            <section aria-label="Restaurant floor" className="floor" data-focus={view.entityId ?? 'overview'}>
              <div ref={setLabelLayer} className="table-label-layer" />
              {labelLayer && (supportsWebGL ? <Canvas camera={{ position: cameraOverview, fov: xyneseReplay ? 44 : 37 }}>

                <color attach="background" args={['#142726']} />
                <ambientLight intensity={1.6} />
                <directionalLight position={[2, 8, 4]} intensity={2} />
                <FloorCamera version={cameraVersion} target={target} overview={cameraOverview} />
                <FloorSurface width={room.width} depth={room.depth} />
                {xyneseReplay && sourceClip && <ReplayPeople replayId={sourceClip.replayId} videoRef={videoRef}
                  visible={!demoBusy && !connectionError && !mediaError && clock?.mediaTime != null
                    && ['playing', 'paused', 'ended'].includes(clock.status)} />}
                {entrance && <group position={[entrance.position.x - room.width / 2, 0, entrance.position.z - room.depth / 2]}>
                  <Html portal={{ current: labelLayer }} center position={[0, 2.4, 0]} zIndexRange={[1, 0]}>
                    <span className="table-label">Entrance</span>
                  </Html>
                </group>}
                {tables.map(table => {
                  const active = table.id === view.entityId
                  const width = table.width ?? (table.seats === 4 ? 2.3 : 1.55)
                  return <group key={table.id} position={[table.x, 0, table.z]} rotation={[0, table.rotation ?? 0, 0]}
                    onClick={event => { event.stopPropagation(); dispatch({ type: 'select', entityId: table.id, workId: null }) }}>
                    <TableFurniture seats={table.displaySeats ?? table.seats} replayStyle={table.displaySeats != null} width={width} depth={table.depth ?? 1.18}
                      selected={active} occupantCount={table.occupantCount} occupied={table.occupancy === 'Occupied'} />
                    <Html portal={{ current: labelLayer }} center position={[0, xyneseReplay ? 1.88 : 1.24, 0]}
                      zIndexRange={active ? [40, 31] : [30, 2]} style={{ pointerEvents: 'none' }}>
                      <div className={`table-label anchored ${xyneseReplay ? 'replay-table' : ''} ${active ? 'selected' : ''} ${table.occupancy === 'Unmonitored' ? 'unmonitored' : ''}`}>
                        <strong>{table.name} <small>{table.displaySeats != null ? `≈${table.displaySeats}` : table.seats} seats</small></strong>
                        <span>{table.occupancy}{table.occupancy === 'Occupied' && table.occupantCount != null && ` · ${table.occupantCount}`}</span>
                        {table.occupancy === 'Occupied' && table.occupantCount == null && <span>Count unknown</span>}
                        {table.occupancy !== 'Unmonitored' && table.readiness !== 'Not assessed' && <span>{table.readiness}</span>}
                        {table.observationState && <span>{table.observationState === 'stale' ? 'Stale observation' : 'Observation missing'}</span>}
                        {table.clearingUnderway && <span>Assigned task · Clearing underway</span>}
                        {openGuestLocations.has(table.id) && <span>Guest assistance requested</span>}
                      </div>
                    </Html>
                  </group>
                })}
              </Canvas> : <div className="fallback"><h2>2D floor view</h2>{tables.map(table => <button key={table.id}
                aria-pressed={view.entityId === table.id}
                onClick={() => dispatch({ type: 'select', entityId: table.id, workId: null })}
              >{table.name}, {table.displaySeats != null ? `≈${table.displaySeats}` : table.seats} seats · {table.occupancy} · {table.readiness}
                {table.observationState && <span> · {table.observationState === 'stale' ? 'Stale observation' : 'Observation missing'}</span>}
                {table.clearingUnderway && <span> · Assigned task: Clearing underway</span>}
                {openGuestLocations.has(table.id) && <span> · Guest assistance requested</span>}
                {view.entityId === table.id && <strong className="selected-marker">Selected</strong>}
              </button>)}</div>)}
              <button className="home" onClick={home}>Home</button>
              <div className="twin-playback">
                {feedControl('Twin')}
                {feedStatus && <span className="feed-status">{feedStatus}</span>}
              </div>
              <span className="floor-note">{xyneseReplay && hasReplayPeople(sourceClip?.replayId)
                ? 'Cyan dots show approximate CCTV movement' : 'Drag to rotate · Right-drag to pan · Scroll to zoom'}</span>
            </section>
            <section className="ask" aria-label="Ask the agent">
              <h2>Ask the agent</h2>
              <form onSubmit={event => {
                event.preventDefault()
                const text = question.trim().toLowerCase()
                if (!text) return
                const ranking = snapshot.ranking?.[0]
                setAnswer(apiBase ? 'The live question interface is unavailable.' : /priority|priorit|why|first|next/.test(text) && ranking
                  ? `${ranking.title}. ${ranking.reason}`
                  : /party|waiting/.test(text)
                    ? snapshot.waitingPartySize ? `A party of ${snapshot.waitingPartySize} is waiting.` : 'The fixture records no waiting party.'
                    : 'This prototype can answer sample questions about the top priority or waiting party.')
              }}>
                <input aria-label="Question" value={question} onChange={event => setQuestion(event.target.value)} placeholder="Why is this table first?" />
                <button type="submit">Ask</button>
              </form>
              {answer && <p role="status">{!apiBase && <strong>Fixture answer. </strong>}{answer}</p>}
            </section>
          </div>
          <div>
          <section className="queue" aria-label="Ranked work" hidden={staffVisible}>
            <h2>Priority decisions</h2>
            <p>{snapshot.dispatchHeld ? 'Dispatch held' : 'Dispatch enabled'} · {snapshot.waitingPartySize ? `Party of ${snapshot.waitingPartySize} waiting` : 'No waiting party'}</p>
            {snapshot.holdReason && <p>{snapshot.holdReason}</p>}
            {agent && agent.status !== 'idle' && <p>Agent status · {agent.status}{agent.detail && ` · ${agent.detail}`}</p>}
            {connectionError && snapshot.ranking && <p>Showing the last accepted ranking.</p>}
            {rankingRefreshing && <p role="status">Updating priorities. Showing the previous order.</p>}
            {snapshot.rankingStatus && snapshot.rankingStatus !== 'current' && !rankingRefreshing && <p>Ranking {snapshot.rankingStatus}</p>}
            {snapshot.decidedAt && <p>Decided {snapshot.decidedAt}{snapshot.evaluatedRevision == null ? '' : ` · Evaluated revision ${snapshot.evaluatedRevision}`}</p>}
            {queueUnavailable && <p>Queue unavailable</p>}
            {queueEmpty && <p>No pending tasks</p>}
            {offerReplayReview && <div className="operator-review">
              <h3>Operator review</h3>
              <p>Review the recorded CCTV in Live Feed.</p>
              <button type="button" onClick={() => setTab('Live Feed')}>Inspect CCTV replay</button>
            </div>}
            <ol>{snapshot.ranking?.map(work => <li key={work.id}>
              <button aria-pressed={view.workId === work.id}
                onClick={() => dispatch({ type: 'select', entityId: work.entityId, workId: work.id })}>
                <strong>{work.title}</strong>{!rankingRefreshing && <span>{work.reason}</span>}
              </button>
            </li>)}</ol>
            {!!snapshot.unranked?.length && <section className="details" aria-label="Unranked recommendations">
              <h3>Unranked recommendations</h3>
              {snapshot.unranked.map(work => <button key={work.id} aria-pressed={view.workId === work.id}
                onClick={() => dispatch({ type: 'select', entityId: work.entityId, workId: work.id })}>
                <strong>{work.title}</strong><span>{work.holdReason ?? work.reason}</span>
              </button>)}
            </section>}
            {(selected || decision) && <section className="details" aria-label="Details">
              <h3>{selected?.name ?? 'Location unavailable'}</h3>
              {!!citedEvidence.length && <div className="decision-evidence">
                {citedEvidence.length === 1 ? <p>{citationLabel}: {citedEvidence[0]}</p> :
                  <details className="table-observation">
                    <summary>{citationLabel} · {citedEvidence.length} references</summary>
                    <p>{citedEvidence.join(', ')}</p>
                  </details>}
                {citedEvidence.map(id =>
                  <DecisionEvidence key={`${snapshot.sessionId}/${id}`} id={id} tableNames={tableNames} />)}
              </div>}
              {!citedEvidence.length && selected?.evidenceCrop && <img className="crop" src={apiBase + selected.evidenceCrop} alt={`Evidence for ${selected.name}`} />}
              {selected && <p>{selected.displaySeats != null ? `Approx. ${selected.displaySeats}` : selected.seats} seats · {selected.occupancy} · {selected.readiness}</p>}
              {selected?.observationState && <p>{selected.observationState === 'stale' ? 'Stale observation' : 'Observation missing'}</p>}
              {selected?.clearingUnderway && <p>Assigned task · Clearing underway</p>}
              {selected?.lastReliable != null && <p>Last reliable observation at {selected.lastReliable.toFixed(1)} s</p>}
              {selected?.stateAge != null && <p>State age {selected.stateAge.toFixed(1)} s</p>}
              {snapshot.raw?.feed && <p>Feed {snapshot.raw.feed.status}</p>}
              {selected?.provenance && <p>Table observation source {selected.provenance}</p>}
              {selectedEvidence && <p>Camera {selectedEvidence.camera_id} · Source time {selectedEvidence.video_time_s.toFixed(1)} s · {selectedEvidence.source_kind}</p>}
              {!!citedEvidence.length && selected?.evidenceCrop && <details className="table-observation">
                <summary>Latest table observation crop</summary>
                <img className="crop" src={apiBase + selected.evidenceCrop} alt={`Evidence for ${selected.name}`} />
              </details>}
              {selected && !decision && !view.taskId && [...(snapshot.ranking ?? []), ...(snapshot.unranked ?? [])]
                .filter(work => work.entityId === selected.id).map(work =>
                  <button key={work.id} onClick={() => dispatch({ type: 'select', entityId: selected.id, workId: work.id })}>
                    {work.title} · {rankingRefreshing && snapshot.ranking?.some(item => item.id === work.id)
                      ? 'Previous ranking' : work.holdReason ?? work.reason}
                  </button>)}
              {selected && !decision && !view.taskId && tasks.filter(task => task.tableId === selected.id).map(task =>
                <button key={task.id} onClick={() => dispatch({ type: 'select', entityId: selected.id, workId: null, taskId: task.id })}>
                  {task.type.replaceAll('_', ' ')} · {task.status.replaceAll('_', ' ')}
                </button>)}
              {selectedTask && <>
                <p>{selectedTask.type.replaceAll('_', ' ')} · {selectedTask.status.replaceAll('_', ' ')}</p>
                <p>Assigned to {staff.find(member => member.id === selectedTask.assigneeStaffId)?.name ?? selectedTask.assigneeStaffId}</p>
                <p>{selectedTask.reason}</p>
                {selectedTask.reportedOutcome && <p>Staff report: {selectedTask.reportedOutcome.replaceAll('_', ' ')}</p>}
                {selectedTask.physicalOutcome && <p>Physical outcome: {selectedTask.physicalOutcome.status.replaceAll('_', ' ')}
                  {selectedTask.physicalOutcome.provenance === 'simulation' && ' · simulated'}</p>}
              </>}
              {decision && !decision.verification && <p>Independent verification not run.</p>}
              {decision?.holdReason && <p>Hold reason: {decision.holdReason}</p>}
              {decision?.verification && <p>{decision.verification.origin === 'test_harness' ? 'Fixture verdict' : 'Evidence verdict'}: {decision.verification.verdict}</p>}
              {decision && <p>{previousDecision ? 'Previous ranking · Waiting for an updated decision' : decision.reason}</p>}
            </section>}
            {snapshot.raw?.decisions?.filter(record => record.kind === 'hold' || record.choice === 'wait').slice(-3).map(record =>
              <p key={record.decision_id}>Agent decision · {record.choice}: {record.reason}</p>)}
          </section>
          <section className="queue" aria-label="Staff work" hidden={!staffVisible}>
            {offerStaffDrill ? <div className="staff-drill-prompt">
              <h2>Staff tasks</h2>
              <p>Switch from recorded CCTV to practice a simulated readiness check at T2.</p>
              {demoDrillControl}
            </div> : <StaffPanel sessionId={snapshot.sessionId} revision={snapshot.revision} refreshVersion={refreshVersion}
              staff={staff} tasks={tasks} sendCommand={apiBase && snapshot.raw && !connectionError ? sendStaffCommand : undefined}
              onActionable={setDelivery} />}
            {tasks.filter(task => task.type === 'clear_table').map(task =>
              <p key={task.id}>{task.tableLabel} · {task.verification ?
                `${task.verification.origin === 'test_harness' ? 'Simulated verification' : 'Evidence verification'}: ${task.verification.verdict}`
                : 'Independent verification not run'}{task.physicalOutcome?.evidence_id && ` · Outcome evidence ${task.physicalOutcome.evidence_id}`}</p>
            )}
            {staff.map(member => <p key={member.id}>{member.name} · {member.committedTaskId ? 'Committed' :
              member.eligibleForNewTask ? 'Eligible for new work' : member.checkedIn ? 'Unavailable for new work' : 'Checked out'}</p>)}
            {delivery?.sessionId === snapshot.sessionId && <p>
              First actionable render: {delivery.renderedAt} · {delivery.taskId}
              {delivery.incidentId && ` · Incident ${delivery.incidentId}`}
              {' · Server '}{staff.find(member => member.id === delivery.staffId)?.name ?? delivery.staffId}
            </p>}
            {staff.filter(member => member.checkedIn && !member.committedTaskId).map(member =>
              <button key={member.id} disabled={isOperatorLocked(`availability:${member.id}`) || !!connectionError}
                onClick={() => runCommand(`availability:${member.id}`, `${member.name} availability`,
                  (session, commandId) => setStaffAvailability(session, commandId, member.id, !member.available))}>
                {member.available ? 'Mark unavailable' : 'Mark available'} · {member.name}
              </button>)}
          </section>
          <section className="queue owner" aria-label="Owner summary">
            <h2>Owner summary</h2>
            <p>{owner?.status === 'available' ? owner.next_action ?? 'No next action supplied' :
              owner?.status === 'insufficient_evidence' ? 'Insufficient evidence' : 'Summary unavailable'}</p>
            {owner?.source && <p>Summary source: {owner.source}</p>}
            {owner?.sample_size != null && <p>Sample size: {owner.sample_size}</p>}
            {!!owner?.evidence_ids?.length && <p>Summary evidence: {owner.evidence_ids.join(', ')}</p>}
            {owner?.window && <p>Source time {owner.window.from_video_s}–{owner.window.to_video_s} s</p>}
            {owner?.coverage != null && <details><summary>Observation coverage</summary><pre>{JSON.stringify(owner.coverage, null, 2)}</pre></details>}
            {owner?.constraints?.map((constraint, index) => <p key={index}>{constraint.kind.replaceAll('_', ' ')}
              {!!constraint.evidence_ids?.length && ` · Evidence ${constraint.evidence_ids.join(', ')}`}</p>)}
          </section>
          </div>
        </div>
      </div>
    </main>
  </div>
}

import { createRoot } from 'react-dom/client'
createRoot(document.getElementById('root')!).render(<App />)
