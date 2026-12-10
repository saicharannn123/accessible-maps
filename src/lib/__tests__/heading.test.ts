import { describe, expect, it } from 'vitest'
import type { StyleSpecification } from 'maplibre-gl'
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec'
import { declination } from '../declination'
import { headingFromEvent, tiltCompensated } from '../compass'
import { chooseHeading, trueHeading, withMotion } from '../locationFilter'
import { withStreetNames } from '../roadStyle'
import type { LocationFix } from '../speed'

const DEC_2026 = new Date('2026-12-10T12:00:00Z')

describe('magnetic declination (WMM2025)', () => {
  // Reference values from NOAA's WMM2025 calculator for December 2026, to 0.1°.
  it.each([
    ['Livingston, NJ', 40.79, -74.31, -12.33],
    ['Chelmsford, MA', 42.6, -71.37, -13.85],
    ['Mumbai', 19.07, 72.88, -0.01],
    ['Paris', 48.85, 2.35, 2.11],
  ])('%s', (_name, lat, lng, want) => {
    expect(declination(lat, lng, DEC_2026)).toBeCloseTo(want, 1)
  })

  it('turns a magnetic compass reading into a true heading', () => {
    // Facing true north in New Jersey, the compass reads about 12° east of north.
    expect(trueHeading(12, declination(40.79, -74.31, DEC_2026))).toBe(0)
    expect(trueHeading(null, -12)).toBeNull()
  })
})

describe('compass however the phone is held', () => {
  it('flat on the table: the screen top', () => {
    expect(tiltCompensated(0, 0, 0)).toBeCloseTo(0)
    expect(tiltCompensated(90, 0, 0)).toBeCloseTo(270)
  })

  it('held upright in front of you: the way the back of the phone looks', () => {
    // Upright facing north (alpha 0, beta 90) and facing east (alpha 270, beta 90).
    expect(tiltCompensated(0, 90, 0)).toBeCloseTo(0)
    expect(tiltCompensated(270, 90, 0)).toBeCloseTo(90)
    // Tilted 60° toward you, turned to face west: still west, the old formula agreed only when flat.
    expect(tiltCompensated(90, 60, 0)).toBeCloseTo(270)
  })

  it('tilted sideways while walking still points where the screen top faces', () => {
    // Rolled 30° (gamma) facing north: the old "360 - alpha" got this right only by luck; check it stays north-ish.
    const h = tiltCompensated(0, 45, 30)!
    expect(Math.min(h, 360 - h)).toBeLessThan(25)
  })

  it('landscape: the screen top is the phone side', () => {
    expect(headingFromEvent({ absolute: true, alpha: 0, beta: 0, gamma: 0 }, 90)).toBeCloseTo(90)
  })
})

describe('which heading to show', () => {
  const f = (speed: number | null, heading: number | null, accuracy = 8) => ({ speed, heading, accuracy })
  it('driving: GPS direction of travel beats the compass', () => {
    expect(chooseHeading(f(13, 45), 300)).toBe(45)
  })
  it('walking or standing: the compass', () => {
    expect(chooseHeading(f(1.3, 45), 300)).toBe(300)
    expect(chooseHeading(f(0, null), 300)).toBe(300)
  })
  it('no compass: GPS direction once clearly moving', () => {
    expect(chooseHeading(f(1.3, 45), null)).toBe(45)
    expect(chooseHeading(f(0.3, 45), null)).toBeNull()
  })
  it('rough GPS at speed falls back to the compass', () => {
    expect(chooseHeading(f(13, 45, 80), 300)).toBe(300)
  })
})

describe('speed and direction when the device sends none', () => {
  const at = (lat: number, t: number, acc = 5): LocationFix => ({ lng: -74.31, lat, accuracy: acc, speed: null, heading: null, at: t * 1000 })
  it('works them out from two sharp readings', () => {
    const m = withMotion(at(40.79, 0), at(40.79 + 15 / 111_320, 1))
    expect(m.speed).toBeCloseTo(15, 0)
    expect(m.heading).toBeCloseTo(0, 0)
  })
  it('leaves wobble and rough readings alone', () => {
    expect(withMotion(at(40.79, 0), at(40.79 + 2 / 111_320, 1)).speed).toBeNull()
    expect(withMotion(at(40.79, 0, 60), at(40.79 + 50 / 111_320, 1)).speed).toBeNull()
  })
})

describe('street names on every road', () => {
  const t = { source: 'openmaptiles', 'source-layer': 'transportation_name' }
  const name = (id: string, minzoom: number) => ({ id, type: 'symbol', ...t, minzoom, filter: ['==', ['get', 'class'], 'minor'], layout: { 'text-field': ['get', 'name'], 'symbol-placement': 'line', 'text-size': 12 } })
  const style = {
    version: 8,
    sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
    layers: [
      { id: 'background', type: 'background' },
      name('highway-name-path', 15.5), name('highway-name-minor', 15), name('highway-name-major', 12.2),
      { id: 'highway-shield-non-us', type: 'symbol', ...t, layout: { 'icon-image': 'road_6', 'symbol-placement': 'line', 'symbol-spacing': 200 } },
      { id: 'label_city', type: 'symbol', source: 'openmaptiles', 'source-layer': 'place', layout: { 'text-field': ['get', 'name'] } },
    ],
  } as unknown as StyleSpecification
  const out = withStreetNames(style)
  const ids = out.layers.map((l) => l.id)

  it('is a valid style, adds motorway names and shows street names sooner', () => {
    expect(validateStyleMin(out)).toEqual([])
    expect(ids).toContain('highway-name-motorway')
    expect(out.layers.find((l) => l.id === 'highway-name-minor')!.minzoom).toBe(14)
    expect(out.layers.find((l) => l.id === 'highway-name-path')!.minzoom).toBe(15)
  })

  it('places names before route shields (shields sit below them in the layer list)', () => {
    expect(ids.indexOf('highway-shield-non-us')).toBeLessThan(ids.indexOf('highway-name-path'))
    expect(ids.indexOf('highway-name-motorway')).toBeGreaterThan(ids.indexOf('highway-name-major'))
  })

  it('runs once', () => {
    expect(withStreetNames(out)).toBe(out)
  })
})
