import type { LngLat } from './types'

// Keeps your dot on the road while you drive or ride, and where you are NOW rather than where the
// last reading was taken.
// - Phone GPS in a car is typically 5-15 m off, often on the sidewalk, in a building or on the
//   parallel street. At driving speed you are certainly on a road, so we move the dot onto the
//   nearest road that runs the way you're going (a road crossing at right angles can't be yours).
// - The dot glides for a second between readings, and each reading is already a moment old when it
//   arrives, so at 50 km/h a dot drawn at the reading sat 15-25 m behind the car. We draw it
//   where you will be when the glide ends: ahead along the road by your speed × that time.
// Walking is left alone: sidewalks and paths are often missing from the map, and the lead is tiny.

/** Faster than this (m/s, ~15 km/h) you're in a vehicle or on a bike: snap to roads. */
export const SNAP_MIN_MPS = 4
/** Faster than this (m/s) draw the dot ahead by your speed. */
export const LEAD_MIN_MPS = 2
/** Never draw the dot further ahead than this (m): a sharp turn would put it off the road. */
export const MAX_LEAD_M = 40

const M_LAT = 110540
const mLng = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180)

export interface RoadSnap {
  at: LngLat
  /** How far the reading was from the road (m). */
  away: number
  /** Direction of the road at that spot, turned to match your direction of travel. */
  bearing: number
  /** Index of the road line in the list it was matched against. */
  road: number
}

/** Smallest angle between two directions, 0..180. */
export function angleBetween(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360)
  return d > 180 ? 360 - d : d
}

/**
 * The best road for a reading: near enough for the reading's accuracy, running the way you're
 * heading (either direction along it), the road you were already on winning close calls.
 * Returns null when no road fits, so the dot stays where GPS put it (a car park, a new road).
 */
export function snapToRoad(p: LngLat, heading: number | null, accuracy: number, roads: LngLat[][], previousRoad: number | null = null): RoadSnap | null {
  const kx = mLng(p[1])
  const reach = Math.max(12, Math.min(accuracy * 1.5, 35))
  let best: (RoadSnap & { score: number }) | null = null
  roads.forEach((line, r) => {
    for (let i = 0; i < line.length - 1; i++) {
      const ax = (line[i][0] - p[0]) * kx, ay = (line[i][1] - p[1]) * M_LAT
      const bx = (line[i + 1][0] - p[0]) * kx, by = (line[i + 1][1] - p[1]) * M_LAT
      const dx = bx - ax, dy = by - ay
      const len2 = dx * dx + dy * dy
      if (len2 < 0.25) continue
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2))
      const cx = ax + t * dx, cy = ay + t * dy
      const away = Math.hypot(cx, cy)
      if (away > reach) continue
      let bearing = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360
      let turn = 0
      if (heading != null) {
        turn = angleBetween(heading, bearing)
        if (turn > 90) { bearing = (bearing + 180) % 360; turn = 180 - turn }
        if (turn > 35) continue
      }
      const score = away + turn * 0.3 - (r === previousRoad ? 4 : 0)
      if (!best || score < best.score) best = { at: [p[0] + cx / kx, p[1] + cy / M_LAT], away, bearing, road: r, score }
    }
  })
  if (!best) return null
  const { score: _score, ...snap } = best as RoadSnap & { score: number }
  return snap
}

/** The point `meters` from p in direction `bearing` (flat math, fine for tens of meters). */
export function offset(p: LngLat, bearing: number, meters: number): LngLat {
  const b = (bearing * Math.PI) / 180
  return [p[0] + (Math.sin(b) * meters) / mLng(p[1]), p[1] + (Math.cos(b) * meters) / M_LAT]
}

export interface Motion {
  speed: number | null
  heading: number | null
  accuracy: number
  /** When the reading was taken (ms). */
  time: number
}

/**
 * Where to draw your dot: on the road and ahead by how far you travel before the next reading.
 * `glideS` is how long the marker takes to reach the point it's given.
 */
export function shownPosition(p: LngLat, motion: Motion | null, roads: LngLat[][], now: number, glideS: number, previousRoad: number | null = null): { at: LngLat; road: number | null } {
  if (!motion || motion.speed == null || motion.heading == null || motion.speed < LEAD_MIN_MPS) return { at: p, road: null }
  const ageS = Math.min(Math.max((now - motion.time) / 1000, 0), 1.5)
  const lead = Math.min(motion.speed * (ageS + glideS), MAX_LEAD_M)
  const canSnap = motion.speed >= SNAP_MIN_MPS && motion.accuracy <= 30 && roads.length > 0
  const snap = canSnap ? snapToRoad(p, motion.heading, motion.accuracy, roads, previousRoad) : null
  if (!snap) return { at: offset(p, motion.heading, lead), road: null }
  // Ahead along the road, then back onto it (it may curve).
  const ahead = offset(snap.at, snap.bearing, lead)
  const again = snapToRoad(ahead, snap.bearing, 20, roads, snap.road)
  return { at: again?.at ?? ahead, road: snap.road }
}
