import { describe, expect, it } from 'vitest'
import { osrmSteps } from '../routing'
import { continueText, destinationSide, facingAway, guidanceStage, guidanceText, laneHint, stageDistances } from '../voiceGuide'
import type { LngLat } from '../types'

const at: LngLat = [-74.3, 40.78]
// Shapes taken from a real OSRM answer (Livingston NJ to Newark: I-280 exit 14, turn lanes).
const legs = [{
  steps: [
    { distance: 300, name: 'Laurel Avenue', maneuver: { type: 'depart', location: at, bearing_after: 90 } },
    { distance: 222, name: '', exits: '14;14A', destinations: 'Martin Luther King Boulevard', maneuver: { type: 'off ramp', modifier: 'slight right', location: at },
      intersections: [{ lanes: [{ valid: false, indications: ['straight'] }, { valid: false, indications: ['straight'] }, { valid: true, indications: ['slight right'] }] }] },
    { distance: 82, name: 'Dr. Martin Luther King Jr. Boulevard', maneuver: { type: 'turn', modifier: 'right', location: at },
      intersections: [{ lanes: [{ valid: true, indications: ['right'] }, { valid: true, indications: ['right', 'straight'] }] }] },
    { distance: 0, name: 'Market Street', maneuver: { type: 'arrive', modifier: 'right', location: at } },
  ],
}]

describe('route steps for drivers', () => {
  const steps = osrmSteps(legs)
  it('names the exit number and keeps the lanes to use', () => {
    expect(steps[1].text).toBe('Take exit 14 on the right toward Martin Luther King Boulevard')
    expect(steps[1].exit).toBe('14')
    expect(steps[1].lanes).toEqual([{ dirs: ['straight'], use: false }, { dirs: ['straight'], use: false }, { dirs: ['slight right'], use: true }])
    // Every lane works: nothing to show.
    expect(steps[2].lanes).toBeUndefined()
  })
  it('says which side the destination is on', () => {
    expect(steps[3].text).toBe('Arrive at your destination, on the right')
    expect(steps[3].side).toBe('right')
  })
  it('numbers stops after the ones already reached', () => {
    const two = osrmSteps([{ steps: [legs[0].steps[3]] }, { steps: [legs[0].steps[3]] }], 2)
    expect(two[0].text).toBe('Arrive at stop 3, on the right')
  })
})

describe('when to speak', () => {
  it('calls a highway exit out much earlier than a town turn', () => {
    expect(stageDistances(30, 'car').early).toBe(1500)
    expect(stageDistances(10, 'car').early).toBe(500)
    expect(guidanceStage(1400, 30, 'car')).toBe('early')
    expect(guidanceStage(1400, 10, 'car')).toBeNull()
    expect(guidanceStage(140, 10, 'car')).toBe('prepare')
    expect(guidanceStage(30, 10, 'car')).toBe('now')
    expect(guidanceStage(140, 30, 'car')).toBe('now')
  })
  it('uses a town speed when none is known', () => {
    expect(guidanceStage(600, null, 'car')).toBe('early')
    expect(guidanceStage(100, null, 'walk')).toBe('early')
  })
})

describe('what to say', () => {
  const steps = osrmSteps(legs)
  it('adds the lane and chains a close next turn', () => {
    expect(guidanceText(steps, 1, 'early', 1609, 'mi')).toBe('In 1.0 mi, take exit 14 on the right toward Martin Luther King Boulevard. Use the right lane.')
    expect(guidanceText(steps, 2, 'now', 20, 'mi')).toBe('Turn right onto Dr. Martin Luther King Jr. Boulevard.')
    // The ramp is short (222 m is not, 82 m is): the turn after it is chained.
    expect(guidanceText([steps[0], { ...steps[1], distanceMeters: 90 }, steps[2]], 1, 'prepare', 200, 'km'))
      .toContain(', then turn right onto Dr. Martin Luther King Jr. Boulevard.')
    expect(continueText('Essex Freeway', 12000, 'km')).toBe('Continue on Essex Freeway for 12 km.')
  })
  it('reads lanes left, right, middle', () => {
    const l = (...u: boolean[]) => u.map((use) => ({ dirs: ['straight'], use }))
    expect(laneHint(l(true, false, false))).toBe('Use the left lane')
    expect(laneHint(l(false, true, true))).toBe('Use the right 2 lanes')
    expect(laneHint(l(false, true, false))).toBe('Use the middle lane')
    expect(laneHint(l(true, true))).toBeNull()
  })
})

describe('arrival side and facing the wrong way', () => {
  // Driving north; the pin is east of the end point = on the right.
  const line: LngLat[] = [[-74.3, 40.78], [-74.3, 40.781]]
  it('finds the side from the pin', () => {
    expect(destinationSide(line, [-74.2998, 40.781])).toBe('right')
    expect(destinationSide(line, [-74.3002, 40.781])).toBe('left')
    expect(destinationSide(line, [-74.3, 40.7812])).toBeNull()
  })
  it('notices a car parked facing away from the route', () => {
    expect(facingAway(180, 0)).toBe(true)
    expect(facingAway(100, 0)).toBe(false)
    expect(facingAway(null, 0)).toBe(false)
  })
})
