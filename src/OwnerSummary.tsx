import type { Snapshot } from './adapter'

const coverageFields = [
  ['denominator_s', 'Total window', ' s'],
  ['known_s', 'Time with known coverage', ' s'],
  ['observed_s', 'Observed time', ' s'],
  ['unknown_s', 'Unknown time', ' s'],
  ['unknown_duration_s', 'Unknown time', ' s'],
  ['overlap_s', 'Time with overlapping constraints', ' s'],
  ['usable_cases', 'Usable cases', ''],
] as const

function ObservationCoverage({ coverage }: { coverage: unknown }) {
  if (!coverage || typeof coverage !== 'object') return null
  const values = coverage as Record<string, unknown>
  const durations = coverageFields.flatMap(([field, label, unit]) => {
    const value = values[field]
    if (field === 'unknown_duration_s' && typeof values.unknown_s === 'number') return []
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? [{ label, value: `${value}${unit}` }] : []
  })
  const limits = Array.isArray(values.limits)
    ? values.limits.filter((limit): limit is string => typeof limit === 'string') : []
  const sources = Array.isArray(values.sources)
    ? values.sources.filter((source): source is string => typeof source === 'string').join(', ')
    : typeof values.source_kind === 'string' ? values.source_kind : ''
  if (!durations.length && !limits.length && !sources) return null

  return <details className="owner-coverage">
    <summary>Observation coverage</summary>
    <dl>
      {durations.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      {sources && <div><dt>Sources</dt><dd>{sources}</dd></div>}
      {!!limits.length && <div><dt>Coverage limits</dt><dd><ul>
        {limits.map((limit, index) => <li key={index}>{limit}</li>)}
      </ul></dd></div>}
    </dl>
  </details>
}

export function OwnerSummary({ owner, className }: { owner?: Snapshot['owner_summary']; className: string }) {
  return <section className={className} aria-label="Owner summary">
    <h2>Owner summary</h2>
    {owner?.status === 'available' ? <p>{owner.next_action ?? 'No next action supplied'}</p> :
      <p>{owner?.status === 'insufficient_evidence' ? 'Insufficient evidence' : 'Summary unavailable'}</p>}
    {owner?.status === 'insufficient_evidence' && owner.next_action && <p>{owner.next_action}</p>}
    {owner?.source && <p>Summary source: {owner.source}</p>}
    {owner?.sample_size != null && <p>Sample size: {owner.sample_size}</p>}
    {!!owner?.evidence_ids?.length && <p>Summary evidence: {owner.evidence_ids.join(', ')}</p>}
    {owner?.window && <p>Source time {owner.window.from_video_s}–{owner.window.to_video_s} s</p>}
    <ObservationCoverage coverage={owner?.coverage} />
    {owner?.constraints?.map((constraint, index) => <p key={index}>{constraint.kind.replaceAll('_', ' ')}
      {constraint.observed_delay_s != null && ` · ${constraint.observed_delay_s} s observed`}
      {!!constraint.evidence_ids?.length && ` · Evidence ${constraint.evidence_ids.join(', ')}`}</p>)}
  </section>
}
