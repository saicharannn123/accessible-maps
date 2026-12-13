import { ORS_KEY, ORS_URL, OSRM_URLS } from '../config'
import { distanceMeters, distanceToLine, formatDistance } from './geo'
import type { AccessData } from './overpass'
import { REPORT_LABELS } from './types'
import type { LngLat, Report, RouteResult, RouteStep, RouteWarning, Settings, TravelMode } from './types'
import { timeAgo } from './reports'

interface BaseRoute {
  geometry: LngLat[]
  distanceMeters: number
  durationSeconds: number
  stepFreeVerified: boolean
  steps: RouteStep[]
  lastMile?: RouteResult['lastMile']
  source?: string
}

/** Extra hints for the router, from live navigation. */
export interface RouteHints {
  /** Direction you're traveling at the start (degrees), so a reroute doesn't send you the other way
   * or onto a parallel one-way street going the opposite direction. */
  heading?: number | null
  /** How far from the start point the router may look for your road (the GPS accuracy). */
  startRadiusMeters?: number | null
  /** Stops already reached on this trip (a reroute leaves them out): numbers the rest correctly. */
  stopOffset?: number
}

/** A route that couldn't be found, with a message that says why in plain words. */
export class RouteError extends Error {
  readonly code: string
  constructor(message: string, code: string) { super(message); this.code = code }
}

/** ORS accepts only these incline limits for the wheelchair profile. */
function orsIncline(percent: number): number {
  return [3, 6, 10, 15].find((v) => percent <= v) ?? 15
}

/** Build the OpenRouteService request for a mobility profile. Exported for tests. */
export function orsRequest(coordinates: LngLat[], settings: Settings) {
  switch (settings.profile) {
    case 'wheelchair':
      return {
        profile: 'wheelchair',
        body: {
          coordinates,
          options: {
            profile_params: {
              restrictions: {
                maximum_incline: orsIncline(settings.maxInclinePercent),
                maximum_sloped_kerb: 0.03,
                smoothness_type: 'good',
              },
            },
          },
        },
      }
    case 'stroller':
      return {
        profile: 'wheelchair',
        body: {
          coordinates,
          options: {
            profile_params: {
              restrictions: {
                maximum_incline: orsIncline(Math.max(settings.maxInclinePercent, 10)),
                maximum_sloped_kerb: 0.06,
              },
            },
          },
        },
      }
    case 'cane':
    case 'night':
      return {
        profile: 'foot-walking',
        body: { coordinates, options: { avoid_features: ['steps'] } },
      }
  }
}

async function routeWithOrs(points: LngLat[], settings: Settings, key: string): Promise<BaseRoute> {
  const { profile, body } = orsRequest(points, settings)
  const res = await fetch(`${ORS_URL}/${profile}/geojson`, {
    method: 'POST',
    headers: { Authorization: key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    if (res.status === 404 || res.status === 400) {
      throw new Error('No step-free route found between these points. Try a nearby start or end.')
    }
    throw new Error(`Routing failed (${res.status})`)
  }
  const data = await res.json()
  const f = data.features[0]
  return {
    steps: orsSteps(f.properties.segments ?? [], f.geometry.coordinates),
    geometry: f.geometry.coordinates,
    distanceMeters: f.properties.summary.distance,
    durationSeconds: f.properties.summary.duration,
    // Wheelchair profiles avoid steps and high curbs; foot profiles here avoid steps.
    stepFreeVerified: true,
  }
}

/** Average speeds for on-foot modes; OSRM's foot profile assumes a brisk walk. */
const WALK_SPEED = 1.3 // m/s, about 4.7 km/h
const ACCESSIBLE_SPEED = 1.0 // m/s, a relaxed pace of about 3.6 km/h

/** Build the free OSRM request URL for a mode. Exported for tests. */
export function osrmUrl(mode: TravelMode, points: LngLat[], hints: RouteHints = {}): string {
  const base = mode === 'car' ? OSRM_URLS.car : mode === 'bike' ? OSRM_URLS.bike : OSRM_URLS.foot
  const coords = points.map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(';')
  let extra = ''
  // Starting direction: only the start gets one ("270,45;" then nothing for the other points).
  // Without it the router snaps to whichever road is nearest, and next to a pair of one-way
  // streets (Carter Street / Carter Avenue in Lowell are 40 m apart) that can be the one going
  // the other way, which sends you round the block.
  if (hints.heading != null && Number.isFinite(hints.heading) && mode !== 'walk' && mode !== 'accessible') {
    extra += `&bearings=${Math.round(((hints.heading % 360) + 360) % 360)},45${';'.repeat(points.length - 1)}`
  }
  if (hints.startRadiusMeters != null && Number.isFinite(hints.startRadiusMeters)) {
    const r = Math.round(Math.min(Math.max(hints.startRadiusMeters * 2, 25), 200))
    extra += `&radiuses=${r}${';unlimited'.repeat(points.length - 1)}`
  }
  return `${base}/${coords}?overview=full&geometries=geojson&steps=true${extra}`
}

/** The router's own error codes, as plain sentences. Exported for tests. */
export function osrmErrorMessage(mode: TravelMode, code: string | undefined, status: number): string {
  const what = mode === 'car' ? 'driving' : mode === 'bike' ? 'cycling' : 'walking'
  if (status === 429) return 'The free route server is busy. Try again in a moment.'
  if (code === 'NoRoute') return `No ${what} route connects these points on the current road data. Try a nearby street or entrance.`
  if (code === 'NoSegment') return `There's no ${mode === 'car' ? 'drivable road' : 'path'} close enough to one of these points. Pick a spot on or next to a road.`
  if (code === 'TooBig') return 'This trip is too long for the free route server.'
  return `Routing failed (${status}). Try again in a moment.`
}

interface OsrmWaypoint { location: LngLat; distance?: number; name?: string }

/** How far past the router's last road point the destination is before we say so. */
export const LAST_MILE_METERS = 30

/**
 * When the destination pin isn't on a road the router can use, the route ends at the nearest
 * drivable point instead. Say where that is, rather than drawing a line across buildings or
 * fields to the pin. Exported for tests.
 */
export function lastMileFrom(mode: TravelMode, line: LngLat[], destination: LngLat, wp: OsrmWaypoint | undefined, steps: OsrmStep[]): RouteResult['lastMile'] {
  const end = line[line.length - 1]
  if (!end) return undefined
  const gap = distanceMeters(end, destination)
  // A driveway or parking aisle marked private/customers only ("restricted" to the router) at
  // the very end: the public access point is where the route leaves the public road.
  let access: LngLat | null = null
  let accessRoad: string | undefined
  if (mode === 'car') {
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i]
      const restricted = (s.intersections ?? []).some((x) => x.classes?.includes('restricted'))
      if (!restricted) { if (access) accessRoad = s.name || s.ref || undefined; break }
      access = s.maneuver.location
    }
  }
  if (gap < LAST_MILE_METERS && !access) return undefined
  return {
    accessPoint: access ?? end,
    road: accessRoad ?? (wp?.name || undefined),
    walkMeters: Math.round(access ? distanceMeters(access, destination) : gap),
    restricted: access != null,
  }
}

async function routeWithOsrm(mode: TravelMode, points: LngLat[], hints: RouteHints): Promise<BaseRoute> {
  let res = await fetch(osrmUrl(mode, points, hints))
  let data = await res.json().catch(() => null)
  // A start radius or heading that is too strict (you're in a parking lot) can leave no road to
  // start from: try again without them before giving up.
  if (!res.ok && data?.code === 'NoSegment' && (hints.heading != null || hints.startRadiusMeters != null)) {
    res = await fetch(osrmUrl(mode, points))
    data = await res.json().catch(() => null)
  }
  if (!res.ok || data?.code !== 'Ok' || !data.routes?.length) {
    throw new RouteError(osrmErrorMessage(mode, data?.code ?? (res.ok ? 'NoRoute' : undefined), res.status), data?.code ?? String(res.status))
  }
  const r = data.routes[0]
  const walking = mode === 'walk' || mode === 'accessible'
  const geometry: LngLat[] = r.geometry.coordinates
  const legs: { steps?: OsrmStep[] }[] = r.legs ?? []
  const lastLegSteps = legs[legs.length - 1]?.steps ?? []
  return {
    steps: osrmSteps(legs, hints.stopOffset ?? 0),
    geometry,
    distanceMeters: r.distance,
    durationSeconds: walking ? r.distance / (mode === 'walk' ? WALK_SPEED : ACCESSIBLE_SPEED) : r.duration,
    stepFreeVerified: false,
    lastMile: walking ? undefined : lastMileFrom(mode, geometry, points[points.length - 1], data.waypoints?.[points.length - 1], lastLegSteps),
    source: 'OSRM · OpenStreetMap',
  }
}

interface OsrmStep {
  distance: number
  name?: string
  ref?: string
  destinations?: string
  exits?: string
  maneuver: { type: string; modifier?: string; location: LngLat; exit?: number; bearing_after?: number }
  intersections?: { classes?: string[]; lanes?: { valid: boolean; indications: string[] }[] }[]
}

/** Lanes at the maneuver's intersection, when some (not all) of them are the ones to use. */
function stepLanes(s: OsrmStep): RouteStep['lanes'] {
  const lanes = s.intersections?.[0]?.lanes
  if (!lanes || lanes.length < 2) return undefined
  const use = lanes.filter((l) => l.valid).length
  // All lanes valid tells the driver nothing; none valid is bad data.
  if (use === 0 || use === lanes.length) return undefined
  return lanes.map((l) => ({ dirs: l.indications?.length ? l.indications : ['none'], use: l.valid }))
}

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest']
/** 0-360 degrees to one of eight compass words. */
export const compassWord = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]

const ARROWS: Record<string, string> = {
  uturn: '↶', 'sharp right': '↱', right: '↱', 'slight right': '↗', straight: '↑',
  'slight left': '↖', left: '↰', 'sharp left': '↰',
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`

/** Turn OSRM legs into plain-English steps. Exported for tests. */
export function osrmSteps(legs: { steps?: OsrmStep[] }[], stopOffset = 0): RouteStep[] {
  const out: RouteStep[] = []
  legs.forEach((leg, li) => {
    for (const s of leg.steps ?? []) {
      const { type, modifier, location, exit } = s.maneuver
      const road = s.name || s.ref || ''
      const onto = road ? ` onto ${road}` : ''
      const on = road ? ` on ${road}` : ''
      const dir = modifier && modifier !== 'straight' ? modifier : null
      // Exit numbers on the sign ("14A"); OSRM lists several with ";" when a ramp serves more than one.
      const exitNo = s.exits ? s.exits.split(';')[0].trim() : ''
      const side = type === 'arrive' && (modifier?.includes('left') || modifier?.includes('right')) ? (modifier.includes('left') ? 'left' as const : 'right' as const) : undefined
      // Signs can list four or five places; the first two are what a driver reads.
      const toward = s.destinations ? s.destinations.split(',').slice(0, 2).map((x) => x.trim()).join(', ') : ''
      let text: string
      if (type === 'depart') text = `Head ${s.maneuver.bearing_after != null ? compassWord(s.maneuver.bearing_after) : 'out'}${on}`
      else if (type === 'arrive') {
        // A multi-stop trip has one leg per stop; only the last one is the destination.
        const onSide = side ? `, on the ${side}` : ''
        if (li < legs.length - 1) text = `Arrive at stop ${li + 1 + stopOffset}${onSide}`
        else text = `Arrive at your destination${onSide}`
      } else if (type === 'roundabout' || type === 'rotary') text = `At the roundabout, take the ${exit ? ordinal(exit) + ' ' : ''}exit${onto}`
      else if (type === 'exit roundabout' || type === 'exit rotary') text = `Leave the roundabout${onto}`
      else if (modifier === 'uturn') text = `Make a U-turn${on}`
      else if (type === 'continue' || type === 'new name' || (!dir && type !== 'fork' && type !== 'merge')) {
        // Skip "the street changes its name" steps that would just repeat themselves.
        if (type === 'new name' && out.length && out[out.length - 1].text.endsWith(road)) { out[out.length - 1].distanceMeters += s.distance; continue }
        text = `Continue${onto || on}`
      } else if (type === 'fork') text = `Keep ${dir?.includes('left') ? 'left' : 'right'} at the fork${onto}`
      else if (type === 'merge') text = `Merge${dir ? ' ' + dir.replace('slight ', '') : ''}${onto}`
      else if (type === 'on ramp') text = `Take the ramp${dir ? ' on the ' + dir.replace(/^(slight|sharp) /, '') : ''}${toward ? ' toward ' + toward : ''}`
      else if (type === 'off ramp') text = `Take ${exitNo ? 'exit ' + exitNo : 'the exit'}${dir ? ' on the ' + dir.replace(/^(slight|sharp) /, '') : ''}${toward ? ' toward ' + toward : onto}`
      else if (type === 'end of road') text = `At the end of the road, turn ${dir?.includes('left') ? 'left' : 'right'}${onto}`
      else text = `${dir?.startsWith('slight') ? 'Bear' : 'Turn'} ${dir?.replace(/^(slight|sharp) /, '')}${onto}`
      const icon = type === 'depart' ? '●' : type === 'arrive' ? '⚑' : type.includes('roundabout') || type.includes('rotary') ? '⟳' : ARROWS[modifier ?? 'straight'] ?? '↑'
      const lanes = stepLanes(s)
      out.push({ text, distanceMeters: s.distance, coords: location, icon, kind: type, ...(road ? { road } : {}),
        ...(lanes ? { lanes } : {}), ...(exitNo ? { exit: exitNo } : {}), ...(side ? { side } : {}) })
    }
  })
  return out
}

/** OpenRouteService segments carry ready-made instructions; we only add places and arrows. */
export function orsSteps(
  segments: { steps?: { instruction: string; distance: number; type: number; way_points: [number, number]; name?: string }[] }[],
  line: LngLat[],
): RouteStep[] {
  // ORS step types: 0 left, 1 right, 2 sharp left, 3 sharp right, 4 slight left, 5 slight right,
  // 6 straight, 7 roundabout, 8 exit roundabout, 9 U-turn, 10 goal, 11 depart, 12 keep left, 13 keep right.
  const icons = ['↰', '↱', '↰', '↱', '↖', '↗', '↑', '⟳', '⟳', '↶', '⚑', '●', '↖', '↗']
  return segments.flatMap((seg) => (seg.steps ?? []).map((s) => ({
    text: s.instruction,
    distanceMeters: s.distance,
    coords: line[s.way_points[0]] ?? line[0],
    icon: icons[s.type] ?? '↑',
    ...(s.name && s.name !== '-' ? { road: s.name } : {}),
  })))
}

/** Check a route against map obstacles, lighting and user reports. Exported for tests. */
export function findWarnings(
  route: Omit<BaseRoute, 'steps'>,
  settings: Settings,
  access: AccessData | null,
  reports: Report[],
  now = Date.now(),
): RouteWarning[] {
  const warnings: RouteWarning[] = []
  const line = route.geometry
  // Steps, curbs and sidewalk reports only matter on foot; plain walking just isn't promised step-free.
  const mode = settings.travelMode
  if (mode === 'car' || mode === 'bike') return warnings
  const accessible = mode === 'accessible'

  if (accessible && !route.stepFreeVerified && settings.profile !== 'night') {
    warnings.push({
      kind: 'not-verified',
      message:
        'This route uses plain walking directions, so it is not guaranteed step-free. Add a free OpenRouteService key for true step-free routing.',
    })
  }

  if (access) {
    for (const o of access.obstacles) {
      if (o.kind === 'elevator') continue
      const d = o.line ? Math.min(...o.line.map((p) => distanceToLine(p, line))) : distanceToLine(o.coords, line)
      if (d <= 8) {
        warnings.push({
          kind: 'steps',
          message: o.kind === 'steps' ? 'Steps on or next to the route' : 'Raised curb with no curb cut',
          coords: o.coords,
        })
      }
    }

    if (accessible && settings.profile === 'night') {
      let unlitMeters = 0
      let firstUnlit: LngLat | undefined
      for (const w of access.lighting) {
        if (w.lit) continue
        const near = w.line.filter((p) => distanceToLine(p, line) <= 10)
        if (near.length >= 2) {
          firstUnlit ??= near[0]
          unlitMeters += 20 * (near.length - 1)
        }
      }
      if (firstUnlit) {
        warnings.push({
          kind: 'unlit',
          message: `About ${formatDistance(unlitMeters)} of this route is on streets mapped as unlit`,
          coords: firstUnlit,
        })
      }
    }
  }

  for (const r of reports) {
    if (distanceToLine(r.coords, line) <= 30) {
      warnings.push({
        kind: 'report',
        message: `${REPORT_LABELS[r.type]} reported ${timeAgo(r.createdAt, now)}${r.note ? `: "${r.note}"` : ''}`,
        coords: r.coords,
      })
    }
  }
  return warnings
}

/** Plan a trip through all points in order: start, any stops, destination. */
export async function planRoute(
  points: LngLat[],
  settings: Settings,
  loadAccess: (route: LngLat[]) => Promise<AccessData | null>,
  reports: Report[],
  hints: RouteHints = {},
): Promise<RouteResult> {
  const mode = settings.travelMode
  const base = mode === 'accessible' && ORS_KEY
    ? await routeWithOrs(points, settings, ORS_KEY)
    : await routeWithOsrm(mode, points, hints)
  const onFoot = mode === 'walk' || mode === 'accessible'
  const access = onFoot ? await loadAccess(base.geometry).catch(() => null) : null
  return { ...base, warnings: findWarnings(base, settings, access, reports) }
}
