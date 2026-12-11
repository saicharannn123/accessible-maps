import { distanceMeters } from './geo'
import { bearingDeg } from './navigation'
import type { LngLat, RouteResult } from './types'

// Live progress along a route while driving (or walking), from GPS readings.
//
// The old approach projected each reading onto the nearest point of the whole route. Two things
// went wrong with that on a real drive in Lowell, MA:
// - Where a route passes the same streets twice or runs beside itself (a loop round the block,
//   parallel one-way streets like Carter Street and Carter Avenue), a reading could match a later
//   part of the route: the next turn was skipped early, and leaving the route went unnoticed.
// - The car was drawn at the raw reading, so it sat beside the blue line and drifted while parked.
//
// Here progress only moves forward, inside a window around where you were, and only when your
// direction of travel agrees with the road. Weak or old readings never move it.

export interface TrackFix {
  at: LngLat
  /** Accuracy radius in meters. */
  accuracy: number
  /** Ground speed in m/s, when the device reports it. */
  speed: number | null
  /** Direction of travel in degrees, when the device reports it. */
  heading: number | null
  /** When the reading was taken (ms). */
  time: number
}

/** good: use it. weak: too rough to trust. stale: no new reading for a while. none: no reading yet. */
export type GpsQuality = 'good' | 'weak' | 'stale' | 'none'

/** Older than this and a reading no longer says where you are now. */
export const STALE_MS = 6000
/** A wider accuracy circle than this can't tell neighboring streets apart. */
export const WEAK_ACCURACY_M = 35
/** Slower than this counts as standing still (GPS wobble reads as a little speed when parked). */
export const STOPPED_MPS = 1.2

export interface TrackState {
  route: RouteResult | null
  /** Confirmed distance along the route, meters. Only grows. */
  along: number
  /** Where to draw you: on the route when matched, else the reading itself. */
  shown: LngLat | null
  /** True when `shown` is snapped onto the route. */
  snapped: boolean
  /** The way to point the car and the map. */
  bearing: number
  speed: number | null
  stopped: boolean
  /** Distance from the route of the latest good reading. */
  offMeters: number
  /** Good readings in a row that were off the route, and since when. */
  offCount: number
  offSince: number | null
  /** Leaving the route is confirmed (several good readings, a few seconds apart). */
  offRoute: boolean
  lastFix: TrackFix | null
  quality: GpsQuality
}

export const initialTrack = (): TrackState => ({
  route: null, along: 0, shown: null, snapped: false, bearing: 0, speed: null, stopped: true,
  offMeters: 0, offCount: 0, offSince: null, offRoute: false, lastFix: null, quality: 'none',
})

/** Cumulative distance along the line at each vertex. */
export function alongTable(line: LngLat[]): number[] {
  const out = [0]
  for (let i = 1; i < line.length; i++) out.push(out[i - 1] + distanceMeters(line[i - 1], line[i]))
  return out
}

/** The point `d` meters along the line. */
export function pointAt(line: LngLat[], along: number[], d: number): LngLat {
  if (line.length === 0) return [0, 0]
  if (d <= 0) return line[0]
  const total = along[along.length - 1]
  if (d >= total) return line[line.length - 1]
  let lo = 0, hi = along.length - 1
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (along[mid] <= d) lo = mid; else hi = mid }
  const span = along[hi] - along[lo] || 1
  const t = (d - along[lo]) / span
  return [line[lo][0] + (line[hi][0] - line[lo][0]) * t, line[lo][1] + (line[hi][1] - line[lo][1]) * t]
}

/** The part of the line between two distances along it. */
export function sliceLine(line: LngLat[], along: number[], from: number, to: number): LngLat[] {
  if (line.length < 2 || to <= from) return []
  const out: LngLat[] = [pointAt(line, along, from)]
  for (let i = 0; i < line.length; i++) if (along[i] > from && along[i] < to) out.push(line[i])
  out.push(pointAt(line, along, to))
  return out
}

const angleDiff = (a: number, b: number) => { const d = Math.abs((((a - b) % 360) + 360) % 360); return d > 180 ? 360 - d : d }

interface Candidate { along: number; away: number; bearing: number; score: number }

/** Best match of p on the segments of the line whose stretch overlaps [lo, hi] meters along it. */
function match(p: LngLat, line: LngLat[], along: number[], lo: number, hi: number, heading: number | null): Candidate | null {
  const kx = 111320 * Math.cos((p[1] * Math.PI) / 180), ky = 110540
  let best: Candidate | null = null
  for (let i = 0; i < line.length - 1; i++) {
    if (along[i + 1] < lo || along[i] > hi) continue
    const ax = (line[i][0] - p[0]) * kx, ay = (line[i][1] - p[1]) * ky
    const bx = (line[i + 1][0] - p[0]) * kx, by = (line[i + 1][1] - p[1]) * ky
    const dx = bx - ax, dy = by - ay
    const len2 = dx * dx + dy * dy
    if (!len2) continue
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2))
    const away = Math.hypot(ax + t * dx, ay + t * dy)
    const bearing = bearingDeg(line[i], line[i + 1])
    // Going against the road's direction makes a match much less likely.
    const turn = heading == null ? 0 : angleDiff(heading, bearing)
    const score = away + (turn > 100 ? 60 : turn > 55 ? 25 : 0)
    const a = Math.min(Math.max(along[i] + t * (along[i + 1] - along[i]), lo), hi)
    if (!best || score < best.score) best = { along: a, away, bearing, score }
  }
  return best
}

/** Quality of the latest reading at time `now`. */
export function gpsQuality(fix: TrackFix | null, now: number): GpsQuality {
  if (!fix) return 'none'
  if (now - fix.time > STALE_MS) return 'stale'
  if (!(fix.accuracy <= WEAK_ACCURACY_M)) return 'weak'
  return 'good'
}

/**
 * Take one GPS reading into the trip's progress. Pure: returns the new state.
 * `along` is the route's cumulative distance table (alongTable(route.geometry)).
 */
export function trackFix(prev: TrackState, route: RouteResult, along: number[], fix: TrackFix): TrackState {
  const line = route.geometry
  const total = along[along.length - 1] ?? 0
  const fresh = prev.route !== route
  const base: TrackState = fresh ? { ...initialTrack(), route, bearing: prev.bearing, shown: prev.shown } : prev
  const quality = gpsQuality(fix, fix.time)
  // Speed from the device, else from how far you moved since the last reading.
  let speed = fix.speed != null && Number.isFinite(fix.speed) && fix.speed >= 0 ? fix.speed : null
  const last = base.lastFix ?? prev.lastFix
  const dt = last ? (fix.time - last.time) / 1000 : 0
  if (speed == null && last && dt >= 0.5 && dt <= 10 && quality === 'good') speed = distanceMeters(last.at, fix.at) / dt
  const stopped = speed != null ? speed < STOPPED_MPS : base.stopped
  const heading = fix.heading != null && Number.isFinite(fix.heading) && speed != null && speed >= 2.5 ? fix.heading
    : last && quality === 'good' && distanceMeters(last.at, fix.at) >= Math.max(8, fix.accuracy * 0.6) ? bearingDeg(last.at, fix.at) : null

  if (line.length < 2) return { ...base, lastFix: fix, quality, speed, stopped, shown: fix.at }
  if (quality !== 'good') {
    // Too rough to tell which street you're on: keep the car where it was and wait.
    return { ...base, lastFix: fix, quality, speed: null, offCount: 0, offSince: null, offRoute: false,
      shown: base.shown ?? fix.at }
  }

  // Parked or at a light: don't let GPS wobble crawl the car along (or off) the road.
  if (!fresh && stopped && base.snapped && base.shown && distanceMeters(base.shown, fix.at) <= Math.max(15, fix.accuracy)) {
    return { ...base, lastFix: fix, quality, speed, stopped, offCount: 0, offSince: null, offRoute: false }
  }

  // Where along the route you can plausibly be now: a little behind, and as far ahead as your
  // speed could have taken you since the last reading. A new route is searched whole.
  const reach = Math.max(60, (speed ?? 20) * Math.min(Math.max(dt, 1), 10) * 2 + 40)
  const lo = fresh ? 0 : Math.max(0, base.along - 30)
  const hi = fresh ? total : Math.min(total, base.along + reach)
  const m = match(fix.at, line, along, lo, hi, heading)
  const onTolerance = Math.max(20, fix.accuracy * 1.2)
  const headingOk = heading == null || !m || angleDiff(heading, m.bearing) <= 55 || (speed ?? 0) < 2.5
  if (m && m.away <= onTolerance && headingOk) {
    const a = fresh ? m.along : Math.max(base.along, m.along)
    const shown = pointAt(line, along, a)
    // Point the car along the road a little ahead, so it turns smoothly through corners.
    const ahead = pointAt(line, along, Math.min(total, a + Math.max(20, (speed ?? 0) * 2)))
    const bearing = distanceMeters(shown, ahead) > 2 ? bearingDeg(shown, ahead) : base.bearing
    return { ...base, route, along: a, shown, snapped: true, bearing: stopped ? base.bearing || bearing : bearing,
      speed, stopped, offMeters: m.away, offCount: 0, offSince: null, offRoute: false, lastFix: fix, quality }
  }

  // Off the route (or matched only against the way the road goes). Show where you really are and
  // confirm it over a few readings before rerouting, so one bad reading can't trigger it.
  const offMeters = m ? m.away : Infinity
  const offCount = base.offCount + 1
  const offSince = base.offSince ?? fix.time
  const far = offMeters > Math.max(35, fix.accuracy * 1.5) || !headingOk
  const offRoute = far && ((offCount >= 3 && fix.time - offSince >= 2500) || (offMeters > 150 && offCount >= 2))
  return { ...base, route, shown: fix.at, snapped: false, bearing: heading ?? base.bearing, speed, stopped,
    offMeters, offCount, offSince, offRoute, lastFix: fix, quality }
}

export interface TrackProgress {
  nextStep: number
  toNextMeters: number
  remainingMeters: number
  arrived: boolean
}

/** Next instruction and distances, from confirmed progress only. */
export function progressOf(state: TrackState, route: RouteResult, stepAlong: number[], along: number[]): TrackProgress {
  const total = along[along.length - 1] ?? 0
  // A step counts as done once you're within a few meters of its corner.
  let next = stepAlong.findIndex((a, i) => i > 0 && a > state.along + 5)
  if (next < 0) next = Math.max(route.steps.length - 1, 0)
  const end = route.geometry[route.geometry.length - 1]
  const remaining = Math.max(0, total - state.along)
  return {
    nextStep: next,
    toNextMeters: Math.max(0, (stepAlong[next] ?? total) - state.along),
    remainingMeters: remaining,
    arrived: route.geometry.length > 0 && (remaining < 20 || (state.lastFix != null && state.quality === 'good' && end != null && distanceMeters(state.lastFix.at, end) < 25)),
  }
}

/** Map zoom for driving: closer near turns and in town, farther out at highway speed. */
export function driveZoom(speedMps: number | null, toTurnMeters: number | null): number {
  const v = speedMps ?? 0
  // 17.3 up to ~25 mph, easing out to 15.6 at ~65 mph.
  let z = v <= 11 ? 17.3 : v >= 29 ? 15.6 : 17.3 - ((v - 11) / 18) * 1.7
  if (toTurnMeters != null && toTurnMeters < 250 && v < 22) z = Math.max(z, 17.6 - (toTurnMeters / 250) * 0.5)
  return Math.round(z * 20) / 20
}

/**
 * How far along the route to DRAW the car: where you'll be when the marker's glide ends, not where
 * the last reading was taken. Each reading is a moment old on arrival and the marker then glides
 * for `glideS`, so at 50 km/h a car drawn at the reading trailed 15-25 m behind. Only when matched
 * to the route and moving; never more than 40 m ahead, and never past the end.
 */
export function leadAlong(state: TrackState, total: number, now: number, glideS: number): number {
  const fix = state.lastFix
  if (!state.snapped || state.stopped || !fix || state.speed == null || state.speed < 2) return state.along
  const ageS = Math.min(Math.max((now - fix.time) / 1000, 0), 1.5)
  return Math.min(total, state.along + Math.min(state.speed * (ageS + glideS), 40))
}
