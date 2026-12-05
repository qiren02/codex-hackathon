import { useMemo, useRef, type RefObject } from 'react'
import { useFrame } from '@react-three/fiber'
import { InstancedMesh, Object3D } from 'three'
import { replayPeopleAt, type TrackSample } from './replay-motion'
import recordedTracks from './xynese-replay-tracks.json'

const tracks = recordedTracks as unknown as Record<string, TrackSample[]>
const MAX_VISIBLE_TRACKS = 32

export function hasReplayPeople(replayId: string | undefined) {
  return !!replayId && !!tracks[replayId]?.length
}

export function ReplayPeople({ replayId, videoRef, visible }: {
  replayId: string
  videoRef: RefObject<HTMLVideoElement | null>
  visible: boolean
}) {
  const blobs = useRef<InstancedMesh>(null)
  const transform = useMemo(() => new Object3D(), [])
  const samples = tracks[replayId]

  useFrame(() => {
    const instance = blobs.current
    const video = videoRef.current
    if (!instance) return
    const people = visible && video && samples ? replayPeopleAt(samples, video.currentTime) : []
    instance.count = Math.min(people.length, MAX_VISIBLE_TRACKS)
    for (let index = 0; index < instance.count; index++) {
      const [, x, z] = people[index]
      transform.position.set(x, 0.72, z)
      transform.updateMatrix()
      instance.setMatrixAt(index, transform.matrix)
    }
    instance.instanceMatrix.needsUpdate = true
  })

  return <instancedMesh ref={blobs} args={[undefined, undefined, MAX_VISIBLE_TRACKS]} count={0}
    frustumCulled={false} name="replay-person-tracks">
    <sphereGeometry args={[0.22, 12, 10]} />
    <meshStandardMaterial color="#78d8ee" />
  </instancedMesh>
}
