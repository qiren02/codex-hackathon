import type { Snapshot, VenueLayout } from './adapter'

export const footage = [
  { replayId: 'oshxona_202702', url: new URL('../assets/replay/VID_20261204_202702.mp4', import.meta.url).href },
  { replayId: 'oshxona_202812', url: new URL('../assets/replay/VID_20261204_202812.mp4', import.meta.url).href },
]

export type ReplayClock = {
  sessionId: string
  replayId: string
  status: string
  mediaTime: number | null
  mediaRate: number
}

export function readReplayClock(snapshot: Snapshot, venue: VenueLayout): ReplayClock | null {
  if (snapshot.mode !== 'replay' || !snapshot.replay_id) return null
  const mapping = venue.camera?.replays?.find(item => item.replay_id === snapshot.replay_id)
  const clip = footage.find(item => item.replayId === snapshot.replay_id)
  const scale = mapping?.time_scale

  if (!clip || typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
    return { sessionId: snapshot.session_id, replayId: snapshot.replay_id,
      status: 'unavailable', mediaTime: null, mediaRate: 1 }
  }

  const sourceTime = snapshot.feed?.last_new_frame_video_s
  const speed = snapshot.feed?.playback_speed ?? 1
  const cutoff = mapping?.usable_until_s ?? Infinity
  return {
    sessionId: snapshot.session_id,
    replayId: snapshot.replay_id,
    status: snapshot.feed?.status ?? 'unavailable',
    mediaTime: typeof sourceTime === 'number' && Number.isFinite(sourceTime)
      ? Math.min(cutoff, Math.max(0, sourceTime / scale)) : null,
    mediaRate: Number.isFinite(speed) && speed > 0 ? speed / scale : 1,
  }
}
