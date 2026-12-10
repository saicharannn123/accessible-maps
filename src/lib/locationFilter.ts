import type { LocationFix } from './speed'
import { distanceMeters } from './geo'
import { bearingDeg } from './navigation'
import type { LngLat } from './types'

// Turns the stream of raw readings from the device into one steady, honest position for the
// "you are here" dot:
// - A small Kalman filter weighs each reading by its accuracy, so the dot stops wobbling while you
//   stand still, and a rough Wi-Fi or cell-tower reading (±500 m) can't yank it away from a good
//   GPS one (±5 m) taken a moment ago.
// - When the device reports speed and direction, the filter predicts ahead along it, so the dot
//   doesn't trail behind you while walking or driving.
// - The accuracy it reports is never smaller than what the device itself recently claimed:
//   averaging readings can't fix errors they share, so we don't pretend to be more exact.

/** Metres per degree of latitude (and of longitude at the equator). */
const M_PER_DEG = 111_320

export interface SmoothedLocation {
  at: LngLat
  /** Honest accuracy radius in meters for the shown position. */
  accuracy: number
  /** Time of the last reading folded in (ms). */
  time: number
  /** Filter variance in m². */
  variance: number
  /** Best accuracy the device claimed recently, slowly widening with time (m). */
  rawBest: number
  /** Readings in a row that were much rougher than the current estimate. */
  roughInRow: number
}

/** How far you might wander per second when the device doesn't say how fast you're going (m/s). */
const WANDER_MPS = 2
/** ...and when it says you're standing still: small, so the dot holds firm against wobble. */
const STILL_MPS = 0.6
/** Readings rougher than this are Wi-Fi/cell guesses, not satellite GPS. */
export const ROUGH_M = 100
/** After this many rough readings in a row, believe them (you may have moved somewhere GPS can't reach). */
const TRUST_ROUGH_AFTER = 6

const clampAcc = (a: number) => (Number.isFinite(a) && a > 0 ? a : 50)

/** Fold one raw reading into the smoothed position. Pure: returns a new state. */
export function smoothFix(prev: SmoothedLocation | null, fix: LocationFix): SmoothedLocation {
  const acc = clampAcc(fix.accuracy)
  const fresh = (): SmoothedLocation => ({ at: [fix.lng, fix.lat], accuracy: acc, time: fix.at, variance: acc * acc, rawBest: acc, roughInRow: 0 })
  if (!prev) return fresh()
  // Old or repeated reading (some browsers resend the cached one): ignore it.
  if (fix.at <= prev.time) return prev
  const dt = Math.min((fix.at - prev.time) / 1000, 600)

  // Predict where you are now: along your course when moving, otherwise widen the uncertainty.
  const lat0 = prev.at[1]
  const mPerLng = M_PER_DEG * Math.max(0.01, Math.cos((lat0 * Math.PI) / 180))
  let x = 0, y = 0 // metres east/north of prev.at
  const moving = fix.speed != null && fix.speed > 0.5 && fix.heading != null && Number.isFinite(fix.heading)
  if (moving) {
    const h = (fix.heading! * Math.PI) / 180
    x = Math.sin(h) * fix.speed! * dt
    y = Math.cos(h) * fix.speed! * dt
  }
  const still = fix.speed != null && fix.speed < 0.3
  const q = still ? STILL_MPS : Math.max(WANDER_MPS, (fix.speed ?? 0) * (moving ? 0.5 : 1.5))
  const predicted = prev.variance + q * q * dt * Math.max(dt, 1)

  // How far the reading is from the prediction, in metres.
  const zx = (fix.lng - prev.at[0]) * mPerLng
  const zy = (fix.lat - lat0) * M_PER_DEG
  const gap = Math.hypot(zx - x, zy - y)

  // A good reading far outside what we expected means the old estimate was wrong
  // (a rough first guess, or the tab slept while you travelled): start again from it.
  if (acc <= 30 && gap > 3 * Math.sqrt(predicted) + 2 * acc) return fresh()

  const rough = acc > Math.max(ROUGH_M, 3 * Math.sqrt(predicted))
  const roughInRow = rough ? prev.roughInRow + 1 : 0
  if (rough && roughInRow >= TRUST_ROUGH_AFTER) return { ...fresh(), roughInRow }

  const r = acc * acc
  const k = predicted / (predicted + r)
  x += k * (zx - x)
  y += k * (zy - y)
  const variance = (1 - k) * predicted
  const rawBest = Math.min(acc, prev.rawBest + WANDER_MPS * 0.5 * dt)
  const at: LngLat = [prev.at[0] + x / mPerLng, lat0 + y / M_PER_DEG]
  return { at, accuracy: Math.max(Math.sqrt(variance), rawBest), time: fix.at, variance, rawBest, roughInRow }
}

export type GpsQuality = 'good' | 'fair' | 'weak' | 'rough'

/** How exact the shown position is, in words people understand. */
export function gpsQualityOf(accuracy: number | null): GpsQuality | null {
  if (accuracy == null) return null
  if (accuracy <= 20) return 'good'
  if (accuracy <= 50) return 'fair'
  if (accuracy <= ROUGH_M * 3) return 'weak'
  return 'rough'
}

/** Seconds without a new reading before the dot counts as out of date. */
export const STALE_AFTER_S = 30

/** Smooth a compass heading (degrees) toward a new reading, going the short way round. */
export function blendHeading(prev: number | null, next: number, weight = 0.3): number {
  if (prev == null) return ((next % 360) + 360) % 360
  const turn = ((next - prev + 540) % 360) - 180
  return (((prev + turn * weight) % 360) + 360) % 360
}

/**
 * Which way to point your beam/arrow (true degrees), or null when nobody knows yet.
 * - Riding or driving (over ~8 km/h with a sharp fix): the GPS direction of travel. It is exact at
 *   speed, and a phone in a cup holder or pocket faces anywhere.
 * - Walking or standing: the compass (already turned to true north), because GPS direction at
 *   walking pace swings around and doesn't exist while you stand still.
 * - No compass (desktop, compass blocked): GPS direction once you are clearly moving.
 */
export function chooseHeading(fix: { speed: number | null; heading: number | null; accuracy: number } | null, compassTrue: number | null): number | null {
  const course = fix && fix.heading != null && Number.isFinite(fix.heading) && fix.speed != null ? fix.heading : null
  if (course != null && fix!.speed! >= 2.2 && fix!.accuracy <= 30) return course
  if (compassTrue != null) return compassTrue
  if (course != null && fix!.speed! >= 0.7) return course
  return null
}

/** A compass reading (magnetic) turned into a true heading with the local declination. */
export function trueHeading(magnetic: number | null, declinationDeg: number): number | null {
  if (magnetic == null) return null
  return ((Math.round(magnetic + declinationDeg) % 360) + 360) % 360
}

/**
 * Some browsers (Firefox, many Android phones while walking, iPhone at low speed) send readings
 * without speed or direction. Without them the filter can't predict ahead and the dot trails
 * behind you, most when driving. Work them out from the previous reading when both are sharp and
 * you clearly moved more than GPS wobble; otherwise leave them unknown.
 */
export function withMotion(prev: LocationFix | null, fix: LocationFix): LocationFix {
  if (fix.speed != null && fix.heading != null) return fix
  if (!prev || prev.accuracy > 30 || fix.accuracy > 30) return fix
  const dt = (fix.at - prev.at) / 1000
  if (!(dt >= 0.5 && dt <= 10)) return fix
  const d = distanceMeters([prev.lng, prev.lat], [fix.lng, fix.lat])
  if (d < Math.max(3, (prev.accuracy + fix.accuracy) * 0.5)) return fix
  const speed = d / dt
  if (speed > 110) return fix // a jump, not travel
  return { ...fix, speed: fix.speed ?? speed, heading: fix.heading ?? bearingDeg([prev.lng, prev.lat], [fix.lng, fix.lat]) }
}
