export type PersonPosition = [id: number, x: number, z: number]
export type TrackSample = [time: number, people: PersonPosition[]]
const MAX_SAMPLE_GAP = 0.35

export function replayPeopleAt(samples: readonly TrackSample[], time: number): PersonPosition[] {
  let low = 0
  let high = samples.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (samples[middle][0] <= time) low = middle + 1
    else high = middle
  }
  const current = samples[low - 1]
  const next = samples[low]
  if (!current || time - current[0] > MAX_SAMPLE_GAP) return []
  if (!next || next[0] - current[0] > MAX_SAMPLE_GAP) return current[1]

  const fraction = (time - current[0]) / (next[0] - current[0])
  const positions = new Map(next[1].map(person => [person[0], person]))
  return current[1].map(([id, x, z]) => {
    const later = positions.get(id)
    return later ? [id, x + (later[1] - x) * fraction, z + (later[2] - z) * fraction] : [id, x, z]
  })
}
