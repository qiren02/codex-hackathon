export function seatLayout(seats: number, width: number, depth: number, endChairs = false) {
  const ends = endChairs ? 2 : 0
  const sideSeats = seats - ends
  const rowCapacity = Math.ceil(sideSeats / 2)
  const spacing = Math.min(0.76, width / rowCapacity)
  const chairWidth = Math.min(0.46, spacing * 0.8)
  const positions = Array.from({ length: sideSeats }, (_, index) => {
    const positive = index % 2 === 0
    const rowLength = positive ? rowCapacity : Math.floor(sideSeats / 2)
    return {
      x: (Math.floor(index / 2) - (rowLength - 1) / 2) * spacing,
      z: (positive ? 1 : -1) * (depth / 2 + 0.28),
      rotation: positive ? 0 : Math.PI,
      width: chairWidth,
    }
  })
  if (ends) {
    for (const side of [1, -1]) {
      positions.push({ x: side * (width / 2 + 0.28), z: 0,
        rotation: side * Math.PI / 2, width: Math.min(0.46, depth * 0.8) })
    }
  }
  return positions
}
