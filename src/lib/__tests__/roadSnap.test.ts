import { describe, expect, it } from 'vitest'
import { angleBetween, offset, shownPosition, snapToRoad } from '../roadSnap'
import { distanceMeters } from '../geo'
import { initialTrack, leadAlong } from '../navTracker'
import type { LngLat } from '../types'

const O: LngLat = [-74.3168, 40.7957]
// An east-west street through O, a north-south one 25 m east, and a parallel street 30 m north.
const eastWest: LngLat[] = [offset(O, 270, 300), offset(O, 90, 300)]
const northSouth: LngLat[] = [offset(offset(O, 90, 25), 180, 300), offset(offset(O, 90, 25), 0, 300)]
const parallel: LngLat[] = [offset(offset(O, 0, 30), 270, 300), offset(offset(O, 0, 30), 90, 300)]
const roads = [eastWest, northSouth, parallel]

describe('snapToRoad', () => {
  it('puts a reading 10 m off the street back onto it', () => {
    const s = snapToRoad(offset(O, 0, 10), 90, 8, roads)!
    expect(s.road).toBe(0)
    expect(distanceMeters(s.at, O)).toBeLessThan(1)
  })
  it('ignores a closer road that crosses the way you are going', () => {
    // 12 m south of the main street, 5 m from the cross street: driving east means the main street.
    const p = offset(offset(O, 90, 20), 180, 12)
    expect(snapToRoad(p, 90, 10, roads)!.road).toBe(0)
    expect(snapToRoad(p, 0, 10, roads)!.road).toBe(1)
  })
  it('keeps you on your road when a parallel one is about as close', () => {
    const p = offset(O, 0, 15.5) // between two parallel streets 30 m apart
    expect(snapToRoad(p, 90, 12, roads, 0)!.road).toBe(0)
    expect(snapToRoad(p, 90, 12, roads, 2)!.road).toBe(2)
  })
  it('leaves you where you are when no road fits (car park, new road)', () => {
    expect(snapToRoad(offset(O, 180, 80), 90, 8, roads)).toBeNull()
  })
  it('measures angles the short way round', () => {
    expect(angleBetween(350, 10)).toBe(20)
    expect(angleBetween(90, 270)).toBe(180)
  })
})

describe('shownPosition', () => {
  const motion = (speed: number, heading = 90, accuracy = 8) => ({ speed, heading, accuracy, time: 1000 })
  it('driving: on the road and ahead by speed × (reading age + glide)', () => {
    const p = offset(O, 0, 9)
    const { at } = shownPosition(p, motion(15), roads, 1500, 1) // 0.5 s old + 1 s glide = 22.5 m ahead
    const want = offset(O, 90, 22.5)
    expect(distanceMeters(at, want)).toBeLessThan(1.5)
  })
  it('walking: drawn where the reading is', () => {
    const p = offset(O, 0, 9)
    expect(shownPosition(p, motion(1.3), roads, 1500, 1).at).toEqual(p)
  })
  it('never leads more than 40 m', () => {
    const { at } = shownPosition(O, motion(35), [], 2500, 1)
    expect(distanceMeters(at, O)).toBeCloseTo(40, 0)
  })
  it('rough GPS while driving: ahead but not snapped', () => {
    const p = offset(O, 0, 9)
    const r = shownPosition(p, motion(15, 90, 60), roads, 1000, 1)
    expect(r.road).toBeNull()
  })
})

describe('leadAlong (navigation car)', () => {
  const base = { ...initialTrack(), snapped: true, stopped: false, along: 100, speed: 14, lastFix: { at: O, accuracy: 5, speed: 14, heading: 90, time: 1000 } }
  it('draws the car where it will be when the glide ends', () => {
    expect(leadAlong(base, 5000, 1500, 1)).toBeCloseTo(121, 0)
  })
  it('holds still when stopped or not on the route, and stops at the end', () => {
    expect(leadAlong({ ...base, stopped: true }, 5000, 1500, 1)).toBe(100)
    expect(leadAlong({ ...base, snapped: false }, 5000, 1500, 1)).toBe(100)
    expect(leadAlong(base, 110, 1500, 1)).toBe(110)
  })
})
