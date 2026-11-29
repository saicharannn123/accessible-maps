import { describe, expect, it } from 'vitest'
import drive from './fixtures/lowell-drive.json'
import { distanceMeters } from '../geo'
import { bearingDeg, stepPositions } from '../navigation'
import { alongTable, driveZoom, gpsQuality, initialTrack, pointAt, progressOf, sliceLine, trackFix, type TrackFix, type TrackState } from '../navTracker'
import { lastMileFrom, osrmErrorMessage, osrmSteps, osrmUrl } from '../routing'
import type { LngLat, RouteResult } from '../types'

// A real route from the router (OSRM, OpenStreetMap data), fetched Nov 29, 2026 for the drive in
// the user's screenshots: Carter Avenue, Lowell → right on Gorham Street → Thorndike Street → left
// ramp to the Lowell Connector → US 3 South → exit to MA 129 → Chelmsford.
const r = drive.routes[0]
const route: RouteResult = {
  geometry: r.geometry.coordinates as LngLat[],
  distanceMeters: r.distance, durationSeconds: r.duration, stepFreeVerified: false, warnings: [],
  steps: osrmSteps(r.legs as unknown as Parameters<typeof osrmSteps>[0]),
}
const along = alongTable(route.geometry)
const stepAlong = stepPositions(route)
const total = along[along.length - 1]

// OpenStreetMap geometry (Nov 29, 2026): two one-way streets 40 m apart.
// Carter Street (way 8890521) runs east only; Carter Avenue (way 8891379) runs west only.
const CARTER_STREET_EAST_PART: LngLat = [-71.3075, 42.62988]

let clock = 1_000_000
const fixAt = (at: LngLat, o: Partial<TrackFix> = {}): TrackFix => ({ at, accuracy: 8, speed: 10, heading: null, time: (clock += 1000), ...o })
const feed = (s: TrackState, f: TrackFix) => trackFix(s, route, along, f)
const stepIndex = (text: string) => route.steps.findIndex((s) => s.text.includes(text))

/** Drive along the route from `from` to `to` meters at `speed` m/s, one reading a second. */
function driveAlong(s: TrackState, from: number, to: number, speed: number, jitter = 0): TrackState {
  for (let d = from; d <= to; d += speed) {
    const p = pointAt(route.geometry, along, d)
    const q = pointAt(route.geometry, along, Math.min(total, d + 5))
    const off: LngLat = [p[0] + jitter * 0.00001 * Math.sin(d), p[1] + jitter * 0.00001 * Math.cos(d)]
    s = feed(s, fixAt(off, { speed, heading: bearingDeg(p, q) }))
  }
  return s
}

describe('the real Lowell route', () => {
  it('has the turns from the screenshots in order', () => {
    const texts = route.steps.map((s) => s.text)
    expect(texts[0]).toBe('Head west on Carter Avenue')
    expect(texts).toContain('Turn right onto Gorham Street')
    expect(texts).toContain('Continue onto Thorndike Street')
    expect(texts).toContain('Take the ramp on the left')
    expect(texts).toContain('Merge left onto US 3')
    expect(texts.some((t) => t.startsWith('Take the exit on the right toward MA 129'))).toBe(true)
  })
})

describe('live tracking', () => {
  it('starting from a stop shows the first instruction and the turn onto Gorham Street', () => {
    const s = feed(initialTrack(), fixAt([-71.3075, 42.62952], { speed: 0 }))
    expect(s.snapped).toBe(true)
    expect(s.along).toBeLessThan(10)
    const p = progressOf(s, route, stepAlong, along)
    expect(route.steps[p.nextStep].text).toBe('Turn right onto Gorham Street')
    expect(p.toNextMeters).toBeGreaterThan(40)
    expect(p.toNextMeters).toBeLessThan(80)
  })

  it('a reading on the parallel one-way (Carter Street, going east) is not taken as being on the route', () => {
    let s = feed(initialTrack(), fixAt([-71.3072, 42.62950], { speed: 0 }))
    const start = s.along
    s = feed(s, fixAt(CARTER_STREET_EAST_PART, { speed: 8, heading: 90 }))
    expect(s.snapped).toBe(false)
    expect(s.along).toBe(start)
    expect(s.offRoute).toBe(false) // one reading is not enough to reroute
    s = feed(s, fixAt([-71.3070, 42.62989], { speed: 8, heading: 90 }))
    s = feed(s, fixAt([-71.3066, 42.62992], { speed: 8, heading: 90 }))
    expect(s.offRoute).toBe(true)
  })

  it('keeps the car still on the road while stopped at a light, however the GPS wobbles', () => {
    let s = driveAlong(initialTrack(), 0, 150, 6)
    const held = s.along, at = s.shown!
    for (let i = 0; i < 8; i++) s = feed(s, fixAt([at[0] + (i % 2 ? 0.00008 : -0.00006), at[1] + (i % 3 ? 0.00005 : -0.00007)], { speed: 0.3 }))
    expect(s.along).toBe(held)
    expect(s.shown).toEqual(at)
    expect(s.offRoute).toBe(false)
  })

  it('never advances a turn or reroutes on weak or old GPS', () => {
    let s = driveAlong(initialTrack(), 0, 200, 10)
    const before = s.along
    const far: LngLat = [-71.3200, 42.6400] // way off: a glitch
    s = feed(s, fixAt(far, { accuracy: 80 }))
    expect(s.quality).toBe('weak')
    expect(s.along).toBe(before)
    expect(s.offRoute).toBe(false)
    expect(s.shown).not.toEqual(far)
    expect(gpsQuality(s.lastFix, s.lastFix!.time + 7000)).toBe('stale')
  })

  it('follows the whole drive turn by turn without skipping ahead', () => {
    let s = initialTrack()
    let lastStep = 0
    for (let d = 0; d <= total; d += 12) {
      const p = pointAt(route.geometry, along, d)
      const q = pointAt(route.geometry, along, Math.min(total, d + 5))
      s = feed(s, fixAt(p, { speed: d > 900 && d < 7000 ? 27 : 12, heading: bearingDeg(p, q) }))
      expect(s.offRoute).toBe(false)
      expect(Math.abs(s.along - d)).toBeLessThan(15) // confirmed progress matches where the car is
      const n = progressOf(s, route, stepAlong, along).nextStep
      expect(n).toBeGreaterThanOrEqual(lastStep) // instructions only move forward
      expect(stepAlong[n]).toBeGreaterThan(s.along) // ... and never past one you haven't reached
      lastStep = n
    }
    expect(progressOf(s, route, stepAlong, along).arrived).toBe(true)
  })

  it('notices a missed ramp: keeps going straight up Thorndike Street', () => {
    const ramp = stepAlong[stepIndex('Take the ramp on the left')]
    let s = driveAlong(initialTrack(), 0, ramp - 20, 10)
    expect(s.offRoute).toBe(false)
    // Carry on straight in the direction of Thorndike Street instead of bearing left.
    const a = pointAt(route.geometry, along, ramp - 40), b = pointAt(route.geometry, along, ramp - 5)
    const h = bearingDeg(a, b)
    const kx = 111320 * Math.cos((b[1] * Math.PI) / 180)
    for (let m = 15; m <= 90 && !s.offRoute; m += 12) {
      const p: LngLat = [b[0] + (Math.sin((h * Math.PI) / 180) * m) / kx, b[1] + (Math.cos((h * Math.PI) / 180) * m) / 110540]
      s = feed(s, fixAt(p, { speed: 12, heading: h }))
    }
    expect(s.offRoute).toBe(true)
    expect(s.along).toBeLessThan(ramp + 10) // the ramp wasn't marked as driven
  })

  it('crossing a later part of the route does not jump progress ahead', () => {
    let s = driveAlong(initialTrack(), 0, 300, 10)
    const later = pointAt(route.geometry, along, 3000)
    s = feed(s, fixAt(later, { speed: 10, heading: 200 }))
    expect(s.along).toBeLessThan(330)
  })

  it('zooms out at highway speed and in near turns', () => {
    expect(driveZoom(27, 2000)).toBeLessThan(16)
    expect(driveZoom(8, 1000)).toBeGreaterThan(17)
    expect(driveZoom(8, 30)).toBeGreaterThan(driveZoom(8, 1000))
  })

  it('splits the line exactly at the car', () => {
    const done = sliceLine(route.geometry, along, 0, 500), ahead = sliceLine(route.geometry, along, 500, total)
    expect(distanceMeters(done[done.length - 1], ahead[0])).toBeLessThan(0.01)
  })
})

describe('routing requests and answers', () => {
  it('tells the router which way you are heading at the start', () => {
    const u = osrmUrl('car', [[-71.3075, 42.6297], [-71.324, 42.587]], { heading: 271.6, startRadiusMeters: 12 })
    expect(u).toContain('bearings=272,45;')
    expect(u).toContain('radiuses=25;unlimited')
    expect(osrmUrl('car', [[0, 0], [1, 1], [2, 2]], { heading: 90 })).toContain('bearings=90,45;;')
    expect(osrmUrl('walk', [[0, 0], [1, 1]], { heading: 90 })).not.toContain('bearings')
  })

  it('explains a route that cannot be found instead of drawing one', () => {
    expect(osrmErrorMessage('car', 'NoRoute', 400)).toMatch(/No driving route/)
    expect(osrmErrorMessage('car', 'NoSegment', 400)).toMatch(/drivable road/)
  })

  it('flags a destination off the drivable roads (the Chelmsford pin is 34 m from a parking aisle)', () => {
    const lm = lastMileFrom('car', route.geometry, [-71.3240, 42.5870], drive.waypoints[1] as never, r.legs[0].steps as never)
    expect(lm).toBeDefined()
    expect(lm!.walkMeters).toBeGreaterThan(25)
    expect(lm!.restricted).toBe(false)
    expect(lastMileFrom('car', route.geometry, route.geometry[route.geometry.length - 1], undefined, [])).toBeUndefined()
  })

  it('stops at the public access point when the last stretch is a private road', () => {
    const line: LngLat[] = [[0, 0], [0, 0.001], [0, 0.002]]
    const steps = [
      { distance: 111, name: 'Main Street', maneuver: { type: 'depart', location: [0, 0] as LngLat } },
      { distance: 111, name: '', maneuver: { type: 'turn', modifier: 'left', location: [0, 0.001] as LngLat }, intersections: [{ classes: ['restricted'] }] },
      { distance: 0, name: '', maneuver: { type: 'arrive', location: [0, 0.002] as LngLat }, intersections: [{ classes: ['restricted'] }] },
    ]
    const lm = lastMileFrom('car', line, [0, 0.002], undefined, steps)
    expect(lm?.restricted).toBe(true)
    expect(lm?.accessPoint).toEqual([0, 0.001])
    expect(lm?.road).toBe('Main Street')
  })
})
