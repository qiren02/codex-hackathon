import { useFrame } from '@react-three/fiber'
import { useRef, type ReactNode } from 'react'
import type { Group } from 'three'
import { seatLayout } from './seat-layout'

const selectedColor = '#eac580'
const chairColor = '#799e91'
const chairFrameColor = '#55716c'
const chairDepth = 0.42

function ScalePresence({ visible, name, children }: {
  visible: boolean
  name: string
  children: ReactNode
}) {
  const group = useRef<Group>(null)

  useFrame((_, delta) => {
    if (!group.current) return

    const targetScale = visible ? 1 : 0
    const currentScale = group.current.scale.x
    if (Math.abs(targetScale - currentScale) < 0.005) {
      group.current.scale.setScalar(targetScale)
      return
    }

    const easing = 1 - Math.exp(-18 * delta)
    group.current.scale.setScalar(currentScale + (targetScale - currentScale) * easing)
  })

  return <group ref={group} name={name} scale={0}>{children}</group>
}

function Chair({ width, occupied, replayStyle }: { width: number; occupied: boolean; replayStyle: boolean }) {
  const seatColor = replayStyle ? '#e8c82c' : chairColor
  const frameColor = replayStyle ? '#454439' : chairFrameColor
  return <>
    <mesh position={[0, 0.43, 0]}>
      <boxGeometry args={[width, 0.08, chairDepth]} />
      <meshStandardMaterial color={seatColor} />
    </mesh>
    <mesh position={[0, 0.61, 0.18]}>
      <boxGeometry args={[width, 0.36, 0.06]} />
      <meshStandardMaterial color={seatColor} />
    </mesh>
    {[-1, 1].map(side => (
      <mesh key={side} position={[side * width * 0.39, 0.196, 0]}>
        <boxGeometry args={[0.04, 0.392, 0.32]} />
        <meshStandardMaterial color={frameColor} />
      </mesh>
    ))}
    <ScalePresence visible={occupied} name="occupant">
      <mesh position={[0, 0.64, -0.03]}>
        <capsuleGeometry args={[Math.min(0.13, width * 0.36), 0.16, 4, 10]} />
        <meshStandardMaterial color="#b9cbc4" />
      </mesh>
      <mesh position={[0, 0.94, -0.03]}>
        <sphereGeometry args={[0.095, 12, 8]} />
        <meshStandardMaterial color="#ecf4ed" />
      </mesh>
    </ScalePresence>
  </>
}

export function TableFurniture({ seats, width, depth, selected, occupantCount, occupied, replayStyle = false }: {
  seats: number
  width: number
  depth: number
  selected: boolean
  occupantCount?: number
  occupied?: boolean
  replayStyle?: boolean
}) {
  const hasKnownOccupantCount = occupantCount !== undefined && Number.isInteger(occupantCount)
  const seated = hasKnownOccupantCount
    ? Math.min(seats, Math.max(0, occupantCount))
    : 0
  const pedestalSize = Math.min(0.26, width * 0.35, depth * 0.35)

  return <group>
    <mesh position={[0, 0.705, 0]}>
      <boxGeometry args={[width, 0.09, depth]} />
      <meshStandardMaterial color={replayStyle ? '#e2bd2a' : selected ? selectedColor : '#dddfc7'} />
    </mesh>
    <mesh position={[0, 0.33, 0]}>
      <boxGeometry args={[pedestalSize, 0.66, pedestalSize]} />
      <meshStandardMaterial color="#693b26" />
    </mesh>
    {seatLayout(seats, width, depth, replayStyle).map((chair, index) =>
      <group key={index} name="chair" position={[chair.x, 0, chair.z]} rotation={[0, chair.rotation, 0]}>
        <Chair width={chair.width} occupied={!replayStyle && index < seated} replayStyle={replayStyle} />
      </group>)}
    <ScalePresence
      visible={!hasKnownOccupantCount && occupied === true}
      name="occupancy-status-marker"
    >
      <group position={[0, 1.22, 0]}>
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[0.15, 0.025, 8, 24]} />
          <meshStandardMaterial color={chairFrameColor} />
        </mesh>
        <mesh position={[0, 0.035, 0]}>
          <sphereGeometry args={[0.055, 12, 8]} />
          <meshStandardMaterial color="#ecf4ed" />
        </mesh>
      </group>
    </ScalePresence>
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
