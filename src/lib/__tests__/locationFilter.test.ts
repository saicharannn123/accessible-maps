import { describe, expect, it } from 'vitest'
import { blendHeading, gpsQualityOf, smoothFix, type SmoothedLocation } from '../locationFilter'
import { headingFromEvent } from '../compass'
import { resolveMarker } from '../marker'
import { distanceMeters } from '../geo'
import type { LocationFix } from '../speed'

const HOME = { lng: -74.3157, lat: 40.7959 }
const M_LAT = 1 / 111_320
const fix = (o: Partial<LocationFix> & { t: number }): LocationFix =>
  ({ lng: HOME.lng, lat: HOME.lat, accuracy: 8, speed: null, heading: null, at: o.t * 1000, ...o })
const run = (fixes: LocationFix[]) => fixes.reduce<SmoothedLocation | null>((s, f) => smoothFix(s, f), null)!
const home: [number, number] = [HOME.lng, HOME.lat]

describe('smoothFix', () => {
  it('holds the dot steady while you stand still and GPS wobbles', () => {
    // Readings jump ±6 m around home every second.
    const wobble = [6, -5, 4, -6, 5, -4, 6, -5, 3, -6].map((m, i) => fix({ t: i + 1, lat: HOME.lat + m * M_LAT }))
    const s = run(wobble)
    expect(distanceMeters(s.at, home)).toBeLessThan(3)
  })

  it('ignores a rough Wi-Fi/cell reading right after a good GPS one', () => {
    const s = run([fix({ t: 1 }), fix({ t: 2 }), fix({ t: 3, lat: HOME.lat + 600 * M_LAT, accuracy: 1200 })])
    expect(distanceMeters(s.at, home)).toBeLessThan(5)
    expect(s.accuracy).toBeLessThan(15)
  })

  it('believes rough readings once they keep coming (GPS lost for good)', () => {
    const far = HOME.lat + 600 * M_LAT
    const fixes = [fix({ t: 1 }), ...Array.from({ length: 8 }, (_, i) => fix({ t: 2 + i, lat: far, accuracy: 1200 }))]
    const s = run(fixes)
    expect(distanceMeters(s.at, [HOME.lng, far])).toBeLessThan(5)
    expect(s.accuracy).toBeGreaterThan(1000)
  })

  it('jumps straight to a sharp GPS fix after a rough first guess', () => {
    const s = run([fix({ t: 1, lat: HOME.lat + 900 * M_LAT, accuracy: 1500 }), fix({ t: 2, accuracy: 6 })])
    expect(distanceMeters(s.at, home)).toBeLessThan(2)
    expect(s.accuracy).toBeLessThan(10)
  })

  it('keeps up with you while walking north (no trailing dot)', () => {
    const fixes = Array.from({ length: 20 }, (_, i) => fix({ t: i, lat: HOME.lat + i * 1.4 * M_LAT, speed: 1.4, heading: 0 }))
    const s = run(fixes)
    expect(distanceMeters(s.at, [HOME.lng, HOME.lat + 19 * 1.4 * M_LAT])).toBeLessThan(2)
  })

  it('keeps up while driving with readings that have no speed', () => {
    const fixes = Array.from({ length: 10 }, (_, i) => fix({ t: i, lat: HOME.lat + i * 20 * M_LAT, speed: null }))
    const s = run(fixes)
    expect(distanceMeters(s.at, [HOME.lng, HOME.lat + 9 * 20 * M_LAT])).toBeLessThan(10)
  })

  it('moves straight to you after the tab slept while you travelled', () => {
    const s = run([fix({ t: 1 }), fix({ t: 900, lat: HOME.lat + 5000 * M_LAT, accuracy: 10 })])
    expect(distanceMeters(s.at, [HOME.lng, HOME.lat + 5000 * M_LAT])).toBeLessThan(3)
  })

  it('ignores repeated and out-of-order readings', () => {
    const a = run([fix({ t: 5 })])
    expect(smoothFix(a, fix({ t: 5, lat: HOME.lat + 0.01 }))).toBe(a)
    expect(smoothFix(a, fix({ t: 4, lat: HOME.lat + 0.01 }))).toBe(a)
  })

  it('never claims to be more exact than the device said', () => {
    const s = run(Array.from({ length: 30 }, (_, i) => fix({ t: i, accuracy: 10 })))
    expect(s.accuracy).toBeGreaterThanOrEqual(10)
  })
})

describe('gpsQualityOf', () => {
  it('names the accuracy bands', () => {
    expect(gpsQualityOf(null)).toBeNull()
    expect(gpsQualityOf(6)).toBe('good')
    expect(gpsQualityOf(35)).toBe('fair')
    expect(gpsQualityOf(150)).toBe('weak')
    expect(gpsQualityOf(2000)).toBe('rough')
  })
})

describe('compass', () => {
  it('reads iPhone and Android compass events', () => {
    expect(headingFromEvent({ webkitCompassHeading: 90, webkitCompassAccuracy: 10, alpha: 0 })).toBe(90)
    expect(headingFromEvent({ webkitCompassHeading: 90, webkitCompassAccuracy: -1, alpha: 0 })).toBeNull()
    expect(headingFromEvent({ absolute: true, alpha: 90 })).toBe(270)
    expect(headingFromEvent({ absolute: false, alpha: 90 })).toBeNull()
    expect(headingFromEvent({ webkitCompassHeading: 350, alpha: 0 }, 90)).toBe(80)
  })

  it('smooths the short way round north', () => {
    expect(blendHeading(350, 10, 0.5)).toBe(0)
    expect(blendHeading(null, -10)).toBe(350)
  })

  it('shows a beam on the automatic dot once a heading is known', () => {
    expect(resolveMarker('auto', false, 'walk')).toBe('dot')
    expect(resolveMarker('auto', false, 'walk', true)).toBe('beam')
    expect(resolveMarker('dot', false, 'walk', true)).toBe('dot')
  })
})

describe('smoothFix standing still', () => {
  it('holds within a couple of meters when the phone says you are not moving', () => {
    const wobble = [6, -5, 4, -6, 5, -4, 6, -5, 3, -6, 5, -4].map((m, i) => fix({ t: i + 1, lat: HOME.lat + m * M_LAT, speed: 0 }))
    const shown = wobble.map((_, i) => run(wobble.slice(0, i + 1)).at[1])
    const later = shown.slice(4)
    expect((Math.max(...later) - Math.min(...later)) / M_LAT).toBeLessThan(2.5)
  })
})
