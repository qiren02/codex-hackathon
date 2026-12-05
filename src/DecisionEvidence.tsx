import { useEffect, useState } from 'react'
import { evidenceCropUrl, readEvidence } from './adapter'
import type { Evidence } from './adapter'

export function DecisionEvidence({ id, tableNames }: { id: string; tableNames: ReadonlyMap<string, string> }) {
  const [record, setRecord] = useState<Evidence | null>()
  const [cropAvailable, setCropAvailable] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    void readEvidence(id, controller.signal)
      .then(value => { if (!controller.signal.aborted) setRecord(value) })
      .catch(() => { if (!controller.signal.aborted) setRecord(null) })
    return () => controller.abort()
  }, [id])

  if (!record) return <p>{id} · {record === null ? 'Evidence unavailable' : 'Loading evidence'}</p>
  const table = tableNames.get(record.table_id) ?? record.table_id
  return <figure>
    <figcaption>{table} · Camera {record.camera_id} · Source time {record.video_time_s.toFixed(1)} s · {record.source_kind}</figcaption>
    {cropAvailable ? <img className="crop" src={evidenceCropUrl(id)} alt={`Cited crop for ${table}`}
      onError={() => setCropAvailable(false)} /> : <p>Crop unavailable</p>}
  </figure>
}
