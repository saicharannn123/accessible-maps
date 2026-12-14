import { describe, expect, it } from 'vitest'
import { buildingReach, insideFootprint, snapToBuilding, snapWhileWalking, type Footprint } from '../placeSnap'
import { offset } from '../roadSnap'
import { distanceMeters } from '../geo'
import type { LngLat } from '../types'

const O: LngLat = [-71.318, 42.5866]
/** A square building `size` m wide whose south-west corner is `east` m east and `north` m north of O. */
function box(east: number, north: number, size: number): Footprint {
  const sw = offset(offset(O, 90, east), 0, north)
  const se = offset(sw, 90, size), ne = offset(se, 0, size), nw = offset(sw, 0, size)
  return [[sw, se, ne, nw, sw]]
}
const A = box(10, -10, 20) // starts 10 m east of O
const B = box(-45, -10, 20) // ends 25 m west of O

describe('insideFootprint', () => {
  it('knows inside from outside, and courtyards are outside', () => {
    expect(insideFootprint(offset(O, 90, 20), A)).toBe(true)
    expect(insideFootprint(O, A)).toBe(false)
    const ring = box(0, 0, 40)[0], hole = box(10, 10, 20)[0]
    expect(insideFootprint(offset(offset(O, 90, 20), 0, 20), [ring, hole])).toBe(false)
    expect(insideFootprint(offset(offset(O, 90, 5), 0, 5), [ring, hole])).toBe(true)
  })
})

describe('snapToBuilding', () => {
  it('keeps a reading that is already inside a building', () => {
    const p = offset(O, 90, 15)
    expect(snapToBuilding(p, 10, [A, B])).toEqual({ at: p, building: 0, away: 0 })
  })
  it('moves a reading just outside into the nearest building', () => {
    const s = snapToBuilding(O, 10, [A, B])!
    expect(s.building).toBe(0)
    expect(insideFootprint(s.at, A)).toBe(true)
    expect(distanceMeters(O, s.at)).toBeGreaterThan(10)
    expect(distanceMeters(O, s.at)).toBeLessThan(14)
  })
  it('leaves the dot alone when no building is within the accuracy', () => {
    expect(snapToBuilding(offset(O, 0, 60), 8, [A, B])).toBeNull()
    expect(snapToBuilding(O, 200, [A, B])).toBeNull()
    expect(buildingReach(5)).toBe(12)
    expect(buildingReach(100)).toBe(40)
  })
  it("stays in the building you're in when a wobble lands nearer the neighbour", () => {
    const wobble = offset(O, 270, 12) // 13 m from B, 22 m from A
    expect(snapToBuilding(wobble, 12, [A, B])!.building).toBe(1)
    expect(snapToBuilding(wobble, 12, [A, B], 0)!.building).toBe(0)
    expect(insideFootprint(snapToBuilding(wobble, 12, [A, B], 0)!.at, A)).toBe(true)
  })
  it('a narrow building still gets the dot inside', () => {
    const thin = box(5, -5, 3)
    const s = snapToBuilding(O, 10, [thin])!
    expect(insideFootprint(s.at, thin)).toBe(true)
  })
})

describe('snapWhileWalking', () => {
  const street: LngLat[] = [offset(O, 270, 200), offset(O, 90, 200)]
  it('puts a walker 8 m off onto the street they walk along', () => {
    const s = snapWhileWalking(offset(O, 0, 8), 90, 10, [street])!
    expect(distanceMeters(s.at, O)).toBeLessThan(0.5)
  })
  it("doesn't pull a walker onto a far street or one crossing their way", () => {
    expect(snapWhileWalking(offset(O, 0, 30), 90, 10, [street])).toBeNull()
    expect(snapWhileWalking(offset(O, 0, 8), 0, 10, [street])).toBeNull()
    expect(snapWhileWalking(offset(O, 0, 8), 90, 100, [street])).toBeNull()
  })
})
