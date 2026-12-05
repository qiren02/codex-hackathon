import type { Table } from './fixture'

export const overviewCamera: [number, number, number] = [10, 11, 12]
export const oshxonaReplayCamera: [number, number, number] = [0.8, 9.1, 13.4]

// Visual dimensions estimated from both Oshxona clips. The table IDs and
// positions stay bound to Part A. Operational capacity stays in the snapshot.
const oshxonaFurniture: Record<string, { seats: number; width: number; depth: number; rotationDeg: number }> = {
  tbl_01: { seats: 6, width: 1.9, depth: 0.8, rotationDeg: -67 },
  tbl_02: { seats: 8, width: 2.65, depth: 0.95, rotationDeg: -76 },
  tbl_03: { seats: 6, width: 1.9, depth: 0.8, rotationDeg: 8 },
  tbl_04: { seats: 6, width: 2.1, depth: 0.82, rotationDeg: -68 },
}

export function replayLayout(tables: Table[], venueId: string | undefined, replay: boolean): Table[] {
  if (!replay || venueId !== 'venue_oshxona') return tables
  return tables.map(table => {
    const furniture = oshxonaFurniture[table.id]
    if (!furniture) return table
    const { seats, width, depth, rotationDeg } = furniture
    return { ...table, displaySeats: seats, width, depth, rotation: rotationDeg * Math.PI / 180 }
  })
}
