import type { Table } from './fixture'
import type { FloorSnapshot } from './state'
import { OwnerSummary } from './OwnerSummary'
import './owner-report.css'

const shiftMetrics = [
  ['Peak periods', 'Compare peak occupancy across similar shifts. Rank 30-minute windows by guest arrivals to see when more floor and reset staff may be needed.', 'Check-in times, party sizes and venue time zone'],
  ['Average table occupancy', 'Divide occupied table-minutes by table-minutes with known occupancy during service.', 'Timestamped table states, service hours and observation gaps'],
  ['Average seat occupancy', 'Divide occupied seat-minutes by known seat-minutes. Compare with table occupancy to see whether the table mix fits demand.', 'Guest counts over time and capacity per table'],
  ['Guest wait time', 'Track average and 90th-percentile time from check-in to seating. Track parties that leave before seating separately.', 'Party IDs, check-in times, seating times and final outcomes'],
  ['Table reset time', 'Measure from confirmed vacancy to confirmed readiness. Use the median and 90th percentile to spot slow resets.', 'Timestamped vacancy and readiness events by table'],
  ['Table turns', 'Divide completed seating cycles by active tables per service. Compare similar shifts and table sizes.', 'Seating and departure events, table IDs and service windows'],
  ['Why parties wait', 'Break down waiting time by suitable tables occupied, needing a reset, already ready, or missing from the venue’s table mix. Report unknown intervals separately.', 'Waiting party sizes, table capacities and timestamped table states'],
]

function ObservedPeak() {
  return <section id="report-peak" aria-labelledby="report-peak-title">
    <div className="report-section-head">
      <h2 id="report-peak-title">Observed peak period</h2>
      <p>Supplied video observation · <time dateTime="2026-09-21">September 21, 2026</time></p>
    </div>
    <div className="report-peak-layout">
      <article className="report-peak-stat">
        <h3>Table occupancy</h3>
        <strong className="report-peak-value">100%</strong>
        <p><strong>6 of 6 tables occupied</strong></p>
        <p><time dateTime="2026-09-21T12:29">12:29 PM</time> to <time dateTime="2026-09-21T15:00">3:00 PM</time> · 2 hr 31 min</p>
      </article>
      <figure className="report-chart" aria-describedby="report-chart-note">
        <figcaption>Table occupancy · 12-hour view</figcaption>
        <div className="report-graph" aria-hidden="true">
          <div className="report-graph-scale"><span>100%</span><span>50%</span><span>0%</span></div>
          <div className="report-graph-area">
            <svg viewBox="0 0 720 100" preserveAspectRatio="none" focusable="false">
              <rect x="269" y="0" width="151" height="100" />
              <path className="report-illustrative" d="M0 87 C95 87 174 84 213 73 C236 65 240 48 248 28 C255 10 261 0 269 0 M420 0 C440 0 455 21 473 47 C495 76 543 81 610 81 S685 76 720 78" />
              <path className="report-observed" d="M269 0 H420" />
            </svg>
          </div>
          <div className="report-graph-times">
            <span>8 AM</span><span className="report-minor-tick" style={{ left: '16.67%' }}>10 AM</span>
            <span style={{ left: '33.33%' }}>12 PM</span><span style={{ left: '58.33%' }}>3 PM</span>
            <span className="report-minor-tick" style={{ left: '83.33%' }}>6 PM</span><span>8 PM</span>
          </div>
        </div>
        <ul className="report-graph-legend" aria-label="Line styles">
          <li>Reported occupancy</li><li>Illustrative occupancy</li>
        </ul>
        <p id="report-chart-note" className="report-chart-note">The reported peak was 100% from 12:29 PM to 3:00 PM. The dashed curve shows an example rise and fall outside that window.</p>
      </figure>
    </div>
  </section>
}

function describeTable(table: Table, monitored: boolean | undefined) {
  if (monitored === false || table.occupancy === 'Unmonitored') return { tone: 'unknown', label: 'Unmonitored' }
  if (table.observationState === 'stale') return { tone: 'unknown', label: 'Observation stale' }
  if (table.occupancy === 'Unknown') return { tone: 'unknown', label: 'Occupancy unknown' }
  if (table.occupancy === 'Occupied') return { tone: 'occupied', label: 'Occupied' }
  if (table.clearingUnderway) return { tone: 'attention', label: 'Vacant · clearing underway' }
  if (table.readiness === 'Ready') return { tone: 'ready', label: 'Vacant · ready' }
  if (table.readiness === 'Needs clearing') return { tone: 'attention', label: 'Vacant · needs clearing' }
  return { tone: 'unknown', label: 'Vacant · readiness unknown' }
}

function CurrentFloor({ snapshot, sourceLabel, connectionError }: {
  snapshot: FloorSnapshot; sourceLabel: string; connectionError: string
}) {
  const raw = snapshot.raw
  const tables = snapshot.tables ?? []
  const monitored = new Map(raw?.tables.map(table => [table.table_id, table.monitored]))
  const known = tables.filter(table => monitored.get(table.id) !== false &&
    (table.occupancy === 'Occupied' || table.occupancy === 'Vacant'))
  const occupied = known.filter(table => table.occupancy === 'Occupied').length
  const ready = known.filter(table => table.occupancy === 'Vacant' && table.readiness === 'Ready' && !table.clearingUnderway).length
  const needsClearing = known.filter(table => table.occupancy === 'Vacant' && table.readiness === 'Needs clearing').length
  const pendingClears = new Set(raw?.candidates.filter(candidate => candidate.task_type === 'clear_table' &&
    candidate.status === 'pending').map(candidate => candidate.candidate_id))
  const priority = snapshot.rankingStatus === 'current' ? snapshot.ranking?.find(work => pendingClears.has(work.id)) : undefined
  const dispatch = snapshot.dispatchHeld ? 'Dispatch on hold' : 'Dispatch released'

  return <section id="report-floor" aria-labelledby="report-floor-title">
    <div className="report-section-head">
      <h2 id="report-floor-title">Current floor snapshot</h2>
      <p>{raw ? `${sourceLabel} · Revision ${snapshot.revision} · Source time ${raw.video_time_s} s` : sourceLabel}</p>
    </div>
    {connectionError && <p className="report-connection" role="status">{connectionError}</p>}
    {raw && <>
      <div className="report-cards">
        <article className="report-card">
          <h3>Known table occupancy</h3>
          <strong className="report-value">{known.length ? `${Math.round(100 * occupied / known.length)}%` : '—'}</strong>
          <p>{occupied} occupied · {known.length} of {tables.length} tables have known occupancy</p>
        </article>
        <article className="report-card report-attention">
          <h3>Ready to seat</h3>
          <strong className="report-value">{known.length ? `${ready} of ${known.length}` : '—'}</strong>
          <p>Among tables with known occupancy</p>
        </article>
        <article className="report-card">
          <h3>Waiting parties</h3>
          <strong className="report-value">{raw.waiting_parties.filter(party => party.status === 'waiting').length}</strong>
          <p>Recorded in this snapshot</p>
        </article>
        <article className="report-card">
          <h3>Recorded tasks</h3>
          <strong className="report-value">{raw.tasks.length}</strong>
          <p>{dispatch}</p>
        </article>
      </div>
      <div className="report-floor-layout">
        <article className="report-floor-panel">
          <h3>Table status</h3>
          {tables.length ? <ul className="report-table-strip">
            {tables.map(table => {
              const { tone, label } = describeTable(table, monitored.get(table.id))
              return <li key={table.id} data-tone={tone}><strong>{table.name}</strong><span>{label}</span></li>
            })}
          </ul> : <p>No tables are listed for this venue.</p>}
        </article>
        <aside className="report-takeaway">
          <h3>What needs attention</h3>
          <p>{needsClearing} vacant {needsClearing === 1 ? 'table needs' : 'tables need'} clearing. {pendingClears.size} clearing {pendingClears.size === 1 ? 'recommendation' : 'recommendations'} pending.</p>
          <p>{priority ? <><strong>{priority.title}.</strong> {priority.reason}</> : 'No current clearing priority.'}</p>
        </aside>
      </div>
      <OwnerSummary className="report-owner-summary" owner={raw.owner_summary} />
    </>}
  </section>
}

export function OwnerReport({ snapshot, sourceLabel, connectionError }: {
  snapshot: FloorSnapshot; sourceLabel: string; connectionError: string
}) {
  return <article className="owner-report" aria-labelledby="owner-report-title">
    <header className="report-masthead">
      <div className="report-inner">
        <div className="report-topline">
          <span>FloorMind</span>
          <nav aria-label="Report sections">
            <a href="#report-peak">Peak occupancy</a>
            <a href="#report-floor">Floor snapshot</a>
            <a href="#report-metrics">Owner metrics</a>
          </nav>
        </div>
        <div className="report-intro">
          <h1 id="owner-report-title">Restaurant owner report</h1>
          <p>See which tables are available to seat guests and which measures can guide staffing, service and capacity decisions.</p>
        </div>
      </div>
    </header>
    <div className="report-inner report-content">
      <ObservedPeak />
      <CurrentFloor snapshot={snapshot} sourceLabel={sourceLabel} connectionError={connectionError} />
      <section id="report-metrics" aria-labelledby="report-metrics-title">
        <div className="report-section-head"><h2 id="report-metrics-title">Metrics to track across shifts</h2></div>
        <div className="report-metric-grid">
          {shiftMetrics.map(([name, description, inputs]) => <article className="report-metric" key={name}>
            <h3>{name}</h3><p>{description}</p><p><b>Data needed</b> {inputs}</p>
          </article>)}
        </div>
      </section>
    </div>
  </article>
}
