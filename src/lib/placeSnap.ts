import type { LngLat } from './types'
import { snapToRoad, type RoadSnap } from './roadSnap'

// Puts your dot where you most likely are, not in the empty space between things.
// - Standing still (or barely moving): you're almost always inside a building or right at one.
//   When the reading lands outside but a building footprint is within the reading's accuracy, the
//   dot goes just inside the nearest building. Once you're in one, small wobble keeps you there
//   instead of hopping to the neighbour.
// - Walking or riding slowly: the dot goes onto the street, path or sidewalk you're moving along
//   (driving speed is handled by shownPosition in roadSnap.ts).
// A browser gets no indoor positioning: this only chooses the likeliest spot inside the accuracy
// circle. The circle itself stays the size the phone reports, so it stays honest.

/** A building footprint: outer ring, then any holes (rings of [lng, lat]). */
export type Footprint = LngLat[][]

/** Moving slower than this (m/s) counts as standing still. */
export const STILL_MAX_MPS = 0.8
/** Readings worse than this (m) are too vague to choose a building or street from. */
export const PLACE_MAX_ACCURACY = 60
/** How far inside the wall to draw you (m), so the dot doesn't sit on the outline. */
const INSET_M = 2.5

const M_LAT = 110540
const mLng = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180)

function inRing(x: number, y: number, ring: [number, number][]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Is p inside the footprint (inside the outer ring and not in a courtyard)? */
export function insideFootprint(p: LngLat, fp: Footprint): boolean {
  if (!fp.length || !inRing(p[0], p[1], fp[0])) return false
  for (let h = 1; h < fp.length; h++) if (inRing(p[0], p[1], fp[h])) return false
  return true
}

/** Nearest point on the footprint's walls to p, and how far away it is (m). */
function nearestWall(p: LngLat, fp: Footprint): { at: LngLat; away: number } | null {
  const kx = mLng(p[1])
  let best: { x: number; y: number; d: number } | null = null
  for (const ring of fp) {
    for (let i = 0; i < ring.length - 1; i++) {
      const ax = (ring[i][0] - p[0]) * kx, ay = (ring[i][1] - p[1]) * M_LAT
      const bx = (ring[i + 1][0] - p[0]) * kx, by = (ring[i + 1][1] - p[1]) * M_LAT
      const dx = bx - ax, dy = by - ay
      const len2 = dx * dx + dy * dy
      const t = len2 < 1e-6 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2))
      const x = ax + t * dx, y = ay + t * dy, d = Math.hypot(x, y)
      if (!best || d < best.d) best = { x, y, d }
    }
  }
  return best ? { at: [p[0] + best.x / kx, p[1] + best.y / M_LAT], away: best.d } : null
}

/** A point just inside the footprint, reached by going from p through its nearest wall. */
function justInside(p: LngLat, fp: Footprint): { at: LngLat; away: number } | null {
  const wall = nearestWall(p, fp)
  if (!wall) return null
  const kx = mLng(p[1])
  const ex = (wall.at[0] - p[0]) * kx, ey = (wall.at[1] - p[1]) * M_LAT
  const len = Math.hypot(ex, ey) || 1
  // Narrow buildings: try a smaller step in if the full one overshoots out the other side.
  for (const step of [INSET_M, INSET_M / 2, 0.5]) {
    const at: LngLat = [wall.at[0] + (ex / len) * step / kx, wall.at[1] + (ey / len) * step / M_LAT]
    if (insideFootprint(at, fp)) return { at, away: wall.away + step }
  }
  return { at: wall.at, away: wall.away }
}

/** Which building to show you in. `building` is its index in the list. */
export interface BuildingSnap { at: LngLat; building: number; away: number }

/** How far from the reading a building may be and still be chosen (m). */
export function buildingReach(accuracy: number): number {
  return Math.max(12, Math.min(accuracy * 1.5, 40))
}

/**
 * The building you're most likely in: the one the reading is inside, else the building you were
 * already in while the reading stays close to it, else the nearest within reach.
 * Null when no building is near enough (a park, a street, a car park): the dot stays put.
 */
export function snapToBuilding(p: LngLat, accuracy: number, buildings: Footprint[], previous: number | null = null): BuildingSnap | null {
  if (accuracy > PLACE_MAX_ACCURACY) return null
  const containing = buildings.findIndex((b) => insideFootprint(p, b))
  if (containing >= 0) return { at: p, building: containing, away: 0 }
  const reach = buildingReach(accuracy)
  if (previous != null && buildings[previous]) {
    const stay = justInside(p, buildings[previous])
    if (stay && stay.away <= reach + 10) return { at: stay.at, building: previous, away: stay.away }
  }
  let best: BuildingSnap | null = null
  buildings.forEach((b, i) => {
    const s = justInside(p, b)
    if (s && s.away <= reach && (!best || s.away < best.away)) best = { at: s.at, building: i, away: s.away }
  })
  return best
}

/** Onto the street or path you're walking along: near, and running the way you're going. */
export function snapWhileWalking(p: LngLat, heading: number | null, accuracy: number, ways: LngLat[][], previous: number | null = null): RoadSnap | null {
  if (accuracy > PLACE_MAX_ACCURACY) return null
  // Footpaths and sidewalks are often missing from the map: never pull a walker far.
  return snapToRoad(p, heading, Math.min(accuracy, 14), ways, previous)
}
