import { distanceToLine } from './geo'
import type { LngLat, RouteStep } from './types'

/** A stretch of the route that runs along one road, in meters along the route line. */
export interface NamedStretch {
  from: number
  to: number
  /** The road's name from the router, or '' when the router had none. */
  name: string
  /** Index of the first route step in this stretch (to look the road up on the map when unnamed). */
  step: number
}

/**
 * Split the route into stretches by road, from the router's steps: step i drives along its road
 * from its maneuver to the next step's maneuver. Back-to-back steps on the same road join into one
 * stretch, so a long road gets one evenly repeated label instead of one per turn-free step.
 * Only the part from `start` on is kept (while navigating, the part you've driven is dropped).
 */
export function routeStretches(steps: RouteStep[], stepAlong: number[], total: number, start = 0): NamedStretch[] {
  const out: NamedStretch[] = []
  for (let i = 0; i < steps.length; i++) {
    const a = Math.max(stepAlong[i] ?? 0, start)
    const b = Math.min(i + 1 < steps.length ? (stepAlong[i + 1] ?? total) : total, total)
    if (!(b - a > 1)) continue
    const name = (steps[i].road ?? '').trim()
    const last = out[out.length - 1]
    if (last && name && last.name === name && Math.abs(last.to - a) < 2) last.to = b
    else out.push({ from: a, to: b, name, step: i })
  }
  return out
}

/** Properties of a road in OpenMapTiles' transportation / transportation_name layers. */
export interface TileRoad {
  name?: string
  'name:en'?: string
  name_en?: string
  ref?: string
  class?: string
  subclass?: string
  service?: string
  brunnel?: string
  /** 1 on highway on/off ramps. */
  ramp?: number | boolean
}

/**
 * A plain-words label for a road, named or not: the name (or route number), otherwise what kind of
 * way it is ("Parking lot", "Driveway", "Service road"...), so the line always says where you are.
 */
export function describeRoad(p: TileRoad, preferEnglish = true): string | null {
  const name = (preferEnglish ? p['name:en'] || p.name_en : '') || p.name
  if (name && name.trim()) return name.trim()
  if (p.ref && p.ref.trim()) return p.ref.trim()
  if (p.ramp === 1 || p.ramp === true) return 'Ramp'
  const svc = p.service
  if (svc === 'parking_aisle') return 'Parking lot'
  if (svc === 'driveway') return 'Driveway'
  if (svc === 'drive-through') return 'Drive-through'
  if (svc === 'alley') return 'Alley'
  switch (p.class) {
    case 'service': return 'Service road'
    case 'track': return 'Track'
    case 'path':
      if (p.subclass === 'cycleway') return 'Bike path'
      if (p.subclass === 'steps') return 'Steps'
      if (p.subclass === 'footway' || p.subclass === 'pedestrian') return 'Footpath'
      return 'Path'
    case 'motorway': return 'Highway'
    case 'minor': case 'tertiary': case 'secondary': case 'primary': case 'trunk': return 'Unnamed road'
    default: return null
  }
}

/** A road line from the map's tiles. */
export interface TileRoadLine { props: TileRoad; lines: LngLat[][] }

/**
 * The road at a spot, from the map's own road data: the nearest road line within `maxMeters`.
 * A named road wins over an unnamed one that is only a few meters closer (a parking aisle or
 * sidewalk drawn right beside a named street shouldn't hide the street's name).
 */
export function roadNear(at: LngLat, roads: TileRoadLine[], maxMeters = 20): string | null {
  let best: { label: string; score: number } | null = null
  for (const r of roads) {
    const label = describeRoad(r.props)
    if (!label) continue
    let d = Infinity
    for (const l of r.lines) d = Math.min(d, distanceToLine(at, l))
    if (d > maxMeters) continue
    const named = !!(r.props.name || r.props['name:en'] || r.props.name_en || r.props.ref)
    const score = d - (named ? 6 : 0)
    if (!best || score < best.score) best = { label, score }
  }
  return best?.label ?? null
}
