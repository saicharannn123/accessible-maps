import { formatDistance, type DistanceUnits } from './geo'
import { bearingDeg } from './navigation'
import type { LngLat, RouteStep, TravelMode } from './types'

// When and what to say for the next turn, the way a driver needs it: once early (so you can change
// lanes), once again shortly before ("prepare"), and once at the turn itself ("now"). The distances
// grow with your speed, so on a highway the early call comes about 50 seconds ahead and in town
// a few hundred feet ahead.

export type GuideStage = 'early' | 'prepare' | 'now'
export const STAGE_RANK: Record<GuideStage, number> = { early: 1, prepare: 2, now: 3 }

/** Typical speed when the device doesn't report one (m/s). */
const DEFAULT_SPEED: Record<TravelMode, number> = { car: 13, bike: 5, walk: 1.3, accessible: 1 }
/** Shortest trigger distances (m), so a slow car still hears each call in time. */
const MIN_DIST: Record<'drive' | 'foot', [early: number, prepare: number, now: number]> = {
  drive: [400, 150, 35],
  foot: [150, 50, 12],
}

/** Distances (m) at which each call is due, for a speed in m/s. Exported for tests. */
export function stageDistances(speedMps: number | null, mode: TravelMode): Record<GuideStage, number> {
  const v = speedMps != null && Number.isFinite(speedMps) && speedMps > 1 ? speedMps : DEFAULT_SPEED[mode]
  const [e, p, n] = MIN_DIST[mode === 'car' || mode === 'bike' ? 'drive' : 'foot']
  return { early: Math.max(e, v * 50), prepare: Math.max(p, v * 14), now: Math.max(n, v * 5) }
}

/** Which call is due `toNext` meters before a maneuver, or null while it's still far away. */
export function guidanceStage(toNext: number, speedMps: number | null, mode: TravelMode): GuideStage | null {
  const d = stageDistances(speedMps, mode)
  if (toNext <= d.now) return 'now'
  if (toNext <= d.prepare) return 'prepare'
  if (toNext <= d.early) return 'early'
  return null
}

/** "Use the right lane", "Use the left 2 lanes"... from the router's lane list (left to right). */
export function laneHint(lanes: RouteStep['lanes']): string | null {
  if (!lanes || lanes.length < 2) return null
  const idx = lanes.flatMap((l, i) => (l.use ? [i] : []))
  if (!idx.length || idx.length === lanes.length) return null
  const n = idx.length, first = idx[0], last = idx[n - 1]
  const lane = n === 1 ? 'lane' : `${n} lanes`
  if (first === 0 && last < lanes.length - 1) return n === 1 ? 'Use the left lane' : `Use the left ${lane}`
  if (last === lanes.length - 1 && first > 0) return n === 1 ? 'Use the right lane' : `Use the right ${lane}`
  if (n === 1) return 'Use the middle lane'
  return null
}

export const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1)

/**
 * The sentence to say for step `i` at a stage. `following` is the step after it: when it comes
 * within a short distance of this one, it's chained ("then turn left onto Main Street").
 */
export function guidanceText(steps: RouteStep[], i: number, stage: GuideStage, toNext: number, units: DistanceUnits): string {
  const s = steps[i]
  if (!s) return ''
  const lanes = stage !== 'now' ? laneHint(s.lanes) : null
  const next = steps[i + 1]
  const chain = stage !== 'early' && next && next.kind !== 'arrive' && s.kind !== 'arrive' && s.distanceMeters < 150
    ? `, then ${lower(next.text)}` : ''
  const act = stage === 'now' ? s.text : `In ${formatDistance(toNext, units)}, ${lower(s.text)}`
  return `${act}${chain}.${lanes ? ` ${lanes}.` : ''}`
}

/** "Continue on Main Street for 2 miles", said when a long stretch begins. */
export function continueText(road: string | null | undefined, meters: number, units: DistanceUnits): string {
  return `Continue${road ? ` on ${road}` : ''} for ${formatDistance(meters, units)}.`
}

const angleDiff = (a: number, b: number) => { const d = Math.abs((((a - b) % 360) + 360) % 360); return d > 180 ? 360 - d : d }

/**
 * Which side the destination pin is on, seen from the end of the route. The router says so for
 * most trips (the arrive step's side); this is the fallback from the geometry.
 */
export function destinationSide(line: LngLat[], dest: LngLat | null): 'left' | 'right' | null {
  if (!dest || line.length < 2) return null
  const end = line[line.length - 1]
  // Direction of travel over the last stretch (a few meters, skipping duplicate points).
  let j = line.length - 2
  while (j > 0 && Math.abs(line[j][0] - end[0]) + Math.abs(line[j][1] - end[1]) < 1e-6) j--
  const travel = bearingDeg(line[j], end)
  const kx = Math.cos((end[1] * Math.PI) / 180)
  if (Math.hypot((dest[0] - end[0]) * kx, dest[1] - end[1]) * 111000 < 4) return null
  const toDest = bearingDeg(end, dest)
  const rel = ((toDest - travel) % 360 + 360) % 360
  // Straight ahead or behind says nothing about the side.
  if (angleDiff(rel, 0) < 25 || angleDiff(rel, 180) < 25) return null
  return rel < 180 ? 'right' : 'left'
}

/**
 * Facing the wrong way at the start: true when your heading (compass when still, GPS course when
 * moving) points more than 135° away from the way the route sets off.
 */
export function facingAway(heading: number | null, routeStart: number | null): boolean {
  return heading != null && routeStart != null && angleDiff(heading, routeStart) > 135
}
