import type {} from '@react-three/fiber'

const selectedColor = '#eac580'
const chairColor = '#799e91'
const chairFrameColor = '#55716c'
const chairDepth = 0.42

function Chair({ width, occupied }: { width: number; occupied: boolean }) {
  return <>
    <mesh position={[0, 0.43, 0]}>
      <boxGeometry args={[width, 0.08, chairDepth]} />
      <meshStandardMaterial color={chairColor} />
    </mesh>
    <mesh position={[0, 0.61, 0.18]}>
      <boxGeometry args={[width, 0.36, 0.06]} />
      <meshStandardMaterial color={chairColor} />
    </mesh>
    {[-1, 1].map(side => (
      <mesh key={side} position={[side * width * 0.39, 0.196, 0]}>
        <boxGeometry args={[0.04, 0.392, 0.32]} />
        <meshStandardMaterial color={chairFrameColor} />
      </mesh>
    ))}
    {occupied && <group name="occupant">
      <mesh position={[0, 0.64, -0.03]}>
        <capsuleGeometry args={[Math.min(0.13, width * 0.36), 0.16, 4, 10]} />
        <meshStandardMaterial color="#b9cbc4" />
      </mesh>
      <mesh position={[0, 0.94, -0.03]}>
        <sphereGeometry args={[0.095, 12, 8]} />
        <meshStandardMaterial color="#ecf4ed" />
      </mesh>
    </group>}
  </>
}

export function TableFurniture({ seats, width, depth, selected, occupantCount }: {
  seats: number
  width: number
  depth: number
  selected: boolean
  occupantCount?: number
}) {
  const seatsPerSide = Math.ceil(seats / 2)
  const spacing = Math.min(0.76, width / seatsPerSide)
  const chairWidth = Math.min(0.46, spacing * 0.8)
  const seated = occupantCount !== undefined && Number.isInteger(occupantCount)
    ? Math.min(seats, Math.max(0, occupantCount))
    : 0
  const pedestalSize = Math.min(0.26, width * 0.35, depth * 0.35)

  return <group>
    <mesh position={[0, 0.705, 0]}>
      <boxGeometry args={[width, 0.09, depth]} />
      <meshStandardMaterial color={selected ? selectedColor : '#dddfc7'} />
    </mesh>
    <mesh position={[0, 0.33, 0]}>
      <boxGeometry args={[pedestalSize, 0.66, pedestalSize]} />
      <meshStandardMaterial color="#693b26" />
    </mesh>
    {Array.from({ length: seats }, (_, index) => {
      const positiveSide = index % 2 === 0
      const rowLength = positiveSide ? seatsPerSide : Math.floor(seats / 2)
      const x = (Math.floor(index / 2) - (rowLength - 1) / 2) * spacing
      const z = (positiveSide ? 1 : -1) * (depth / 2 + 0.28)

      return <group key={index} name="chair" position={[x, 0, z]} rotation={[0, positiveSide ? 0 : Math.PI, 0]}>
        <Chair width={chairWidth} occupied={index < seated} />
      </group>
    })}
    {selected && (
      <mesh name="selection-ring" position={[0, 0.015, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={[width / 2 + 0.34, depth / 2 + 0.76, 1]}>
        <ringGeometry args={[0.94, 1, 48]} />
        <meshBasicMaterial color={selectedColor} />
      </mesh>
    )}
  </group>
}

export function FloorSurface({ width, depth }: { width: number; depth: number }) {
  const halfWidth = width / 2
  const halfDepth = depth / 2
  const grid: number[] = []

  for (let x = 1; x < width; x += 1) {
    grid.push(x - halfWidth, 0, -halfDepth, x - halfWidth, 0, halfDepth)
  }
  for (let z = 1; z < depth; z += 1) {
    grid.push(-halfWidth, 0, z - halfDepth, halfWidth, 0, z - halfDepth)
  }

  return <group>
    <mesh position={[0, -0.06, 0]}>
      <boxGeometry args={[width, 0.12, depth]} />
      <meshStandardMaterial color="#21403c" />
    </mesh>
    <lineSegments position={[0, 0.004, 0]}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[new Float32Array(grid), 3]} />
      </bufferGeometry>
      <lineBasicMaterial color="#355651" />
    </lineSegments>
  </group>
}
