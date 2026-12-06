import { describe, expect, it } from 'vitest'
import { describeRoad, roadNear, routeStretches } from '../routeNames'
import type { RouteStep } from '../types'

const step = (road?: string): RouteStep => ({ text: 't', distanceMeters: 0, coords: [0, 0], icon: '↑', ...(road ? { road } : {}) })

describe('routeStretches', () => {
  it('splits the route by road and joins back-to-back steps on the same road', () => {
    const steps = [step('Carter Ave'), step('Carter Ave'), step('Gorham St'), step()]
    expect(routeStretches(steps, [0, 100, 250, 400], 400)).toEqual([
      { from: 0, to: 250, name: 'Carter Ave', step: 0 },
      { from: 250, to: 400, name: 'Gorham St', step: 2 },
    ])
  })
  it('keeps unnamed steps (to look up on the map) and drops the part already driven', () => {
    const steps = [step(), step('Main St'), step()]
    expect(routeStretches(steps, [0, 50, 300], 300, 120)).toEqual([
      { from: 120, to: 300, name: 'Main St', step: 1 },
    ])
    expect(routeStretches(steps, [0, 50, 300], 300)[0]).toEqual({ from: 0, to: 50, name: '', step: 0 })
  })
})

describe('describeRoad', () => {
  it('names the road, or says what kind of way it is', () => {
    expect(describeRoad({ name: 'Main Street', 'name:en': 'Main Street' })).toBe('Main Street')
    expect(describeRoad({ ref: 'US 3', class: 'motorway' })).toBe('US 3')
    expect(describeRoad({ class: 'service', service: 'parking_aisle' })).toBe('Parking lot')
    expect(describeRoad({ class: 'service', service: 'driveway' })).toBe('Driveway')
    expect(describeRoad({ class: 'service' })).toBe('Service road')
    expect(describeRoad({ class: 'path', subclass: 'footway' })).toBe('Footpath')
    expect(describeRoad({ class: 'motorway', ramp: 1 })).toBe('Ramp')
    expect(describeRoad({ class: 'rail' })).toBeNull()
  })
})

describe('roadNear', () => {
  // About 11 m per 0.0001° of latitude.
  const street = { props: { name: 'Main Street', class: 'minor' }, lines: [[[0, 0], [0.001, 0]] as [number, number][]] }
  const aisle = { props: { class: 'service', service: 'parking_aisle' }, lines: [[[0, 0.00008], [0.001, 0.00008]] as [number, number][]] }
  it('finds the nearest road within range', () => {
    expect(roadNear([0.0005, 0.00015], [aisle])).toBe('Parking lot')
    expect(roadNear([0.0005, 0.01], [street, aisle])).toBeNull()
  })
  it('prefers a named street over an unnamed way only a few meters closer', () => {
    expect(roadNear([0.0005, 0.00006], [street, aisle])).toBe('Main Street')
    // Well inside the parking lot, the lot wins.
    expect(roadNear([0.0005, 0.00014], [street, aisle])).toBe('Parking lot')
  })
})
