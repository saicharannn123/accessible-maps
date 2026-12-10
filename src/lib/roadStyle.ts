import type { StyleSpecification } from 'maplibre-gl'

// Road drawing fixes on top of OpenFreeMap's Liberty style, for every map look.
//
// An audit of the road features in the tiles (OpenFreeMap's and our own New Jersey file carry the
// same OpenMapTiles data) against the style's layers found roads that were in the data but never
// drawn, or drawn without an outline:
// - small-street bridges and tunnels had no outline: their outline layers ask for the classes
//   "street"/"street_limited", which OpenMapTiles doesn't use (it calls them "minor"), so a white
//   street on a bridge melted into the light land around it;
// - bus-only roads (class busway / bus_guideway), ferry routes, piers and roads under construction
//   had no layer at all;
// - pedestrian squares and other road areas (polygons) only had a pattern, which our own looks hide;
// - local streets only appeared from zoom 12.5, though the tiles carry them from zoom 12.
// It also adds what Google and Apple leave out: unpaved roads get a brown dotted center line.

type Layer = StyleSpecification['layers'][number]
type LineLayer = Extract<Layer, { type: 'line' }>
type Expr = unknown[]

const TRANSPORTATION = 'transportation'
export const CONSTRUCTION_CLASSES = [
  'motorway_construction', 'trunk_construction', 'primary_construction', 'secondary_construction', 'tertiary_construction',
  'minor_construction', 'service_construction', 'track_construction', 'path_construction', 'raceway_construction',
]
const NOT_BRIDGE_OR_TUNNEL: Expr = ['match', ['get', 'brunnel'], ['bridge', 'tunnel'], false, true]
const IS_LINE: Expr = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false]
const IS_AREA: Expr = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false]

/** Colors for the layers we add, taken from the style itself so they match each look. */
function colorOf(layers: Layer[], id: string, prop: string, fallback: string): string {
  const l = layers.find((x) => x.id === id) as { paint?: Record<string, unknown> } | undefined
  const v = l?.paint?.[prop]
  return typeof v === 'string' ? v : fallback
}

/** Replaces a match list's labels anywhere in a filter, e.g. ["street","street_limited"] → ["minor"]. */
function replaceLabels(filter: unknown, from: string[], to: string[]): unknown {
  if (!Array.isArray(filter)) return filter
  if (filter.length === from.length && filter.every((v, i) => v === from[i])) return [...to]
  return filter.map((f) => replaceLabels(f, from, to))
}

export function withRoadFixes(style: StyleSpecification): StyleSpecification {
  const roadLayers = style.layers.filter((l) => (l as { 'source-layer'?: string })['source-layer'] === TRANSPORTATION)
  if (!roadLayers.length || style.layers.some((l) => l.id === 'road_busway')) return style
  const source = (roadLayers[0] as { source: string }).source
  const layers: Layer[] = JSON.parse(JSON.stringify(style.layers))
  const byId = new Map(layers.map((l) => [l.id, l]))

  // 1. Outlines for small-street bridges and tunnels.
  for (const id of ['bridge_street_casing', 'tunnel_street_casing']) {
    const l = byId.get(id) as LineLayer | undefined
    if (l?.filter) l.filter = replaceLabels(l.filter, ['street', 'street_limited'], ['minor']) as LineLayer['filter']
  }

  // 2. Local streets from zoom 12, as a faint outline (the tiles have them from 12).
  const minorCasing = byId.get('road_minor_casing') as LineLayer | undefined
  for (const id of ['road_minor_casing', 'bridge_street_casing', 'tunnel_street_casing']) {
    const l = byId.get(id) as LineLayer | undefined
    if (l?.paint) l.paint['line-opacity'] = ['interpolate', ['linear'], ['zoom'], 11.8, 0, 12.2, 0.55, 12.8, 1]
  }

  const land = colorOf(layers, 'background', 'background-color', '#f3f3f0')
  const minor = colorOf(layers, 'road_minor', 'line-color', '#ffffff')
  const minorCase = colorOf(layers, 'road_minor_casing', 'line-color', '#cfcdca')
  const water = colorOf(layers, 'water', 'fill-color', '#a8d5f2')
  const add = (beforeId: string | undefined, ...extra: Layer[]) => {
    const at = beforeId ? layers.findIndex((l) => l.id === beforeId) : -1
    if (at < 0) {
      // No such layer in this look: put them under the first label.
      const firstSymbol = layers.findIndex((l) => l.type === 'symbol')
      layers.splice(firstSymbol < 0 ? layers.length : firstSymbol, 0, ...extra)
    } else layers.splice(at, 0, ...extra)
  }
  const firstRoad = layers.find((l) => (l as { 'source-layer'?: string })['source-layer'] === TRANSPORTATION)?.id
  const base = { source, 'source-layer': TRANSPORTATION }

  // 3. Ferry routes, piers and road areas (pedestrian squares, parking aisles drawn as areas).
  add(firstRoad,
    { id: 'ferry_route', type: 'line', ...base, minzoom: 7, filter: ['all', IS_LINE, ['==', ['get', 'class'], 'ferry']],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': mix(water, '#1d4f91', 0.55), 'line-dasharray': [3, 2], 'line-opacity': 0.75,
        'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.6, 12, 1.2, 16, 2] } } as unknown as Layer,
    { id: 'road_area_fill', type: 'fill', ...base, minzoom: 13, filter: ['all', IS_AREA, ['match', ['get', 'class'], ['pier', 'pedestrian', 'path', 'minor', 'service', 'track'], true, false]],
      paint: { 'fill-color': ['match', ['get', 'class'], 'pier', land, minor], 'fill-outline-color': minorCase } } as unknown as Layer,
    { id: 'pier_line', type: 'line', ...base, minzoom: 14, filter: ['all', IS_LINE, ['==', ['get', 'class'], 'pier']],
      layout: { 'line-cap': 'butt' },
      paint: { 'line-color': land, 'line-width': ['interpolate', ['exponential', 1.2], ['zoom'], 14, 1, 20, 10] } } as unknown as Layer,
  )

  // 4. Bus-only roads (drawn like local streets) and roads under construction (dashed, not yet open).
  const minorFill = byId.get('road_minor') as LineLayer | undefined
  const busFilter: Expr = ['all', IS_LINE, ['match', ['get', 'class'], ['busway', 'bus_guideway'], true, false]]
  const busCasing = minorCasing ? { ...structuredClone(minorCasing), id: 'road_busway_casing', filter: busFilter } : null
  const busFill = minorFill ? { ...structuredClone(minorFill), id: 'road_busway', filter: busFilter }
    : { id: 'road_busway', type: 'line', ...base, filter: busFilter, paint: { 'line-color': minor, 'line-width': 2 } }
  if (busCasing?.paint) delete busCasing.paint['line-opacity']
  add(minorCasing ? 'road_minor_casing' : undefined, ...(busCasing ? [busCasing as Layer] : []))
  add(minorFill ? 'road_minor' : undefined, busFill as Layer,
    { id: 'road_construction', type: 'line', ...base, minzoom: 13,
      filter: ['all', IS_LINE, ['match', ['get', 'class'], CONSTRUCTION_CLASSES, true, false]],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': minorCase, 'line-dasharray': [2, 1.5],
        'line-width': ['interpolate', ['exponential', 1.2], ['zoom'], 13, 1, 16, 3, 20, 10] } } as unknown as Layer,
  )

  // 5. Unpaved roads: a brown dotted center line on top of the road.
  const unpaved: Layer = {
    id: 'road_unpaved', type: 'line', ...base, minzoom: 14,
    filter: ['all', IS_LINE, NOT_BRIDGE_OR_TUNNEL, ['==', ['get', 'surface'], 'unpaved'],
      ['match', ['get', 'class'], ['primary', 'secondary', 'tertiary', 'minor', 'service', 'track', 'busway'], true, false]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#a47a45', 'line-opacity': 0.85, 'line-dasharray': [0.4, 2.2],
      'line-width': ['interpolate', ['exponential', 1.2], ['zoom'], 14, 1, 17, 2.2, 20, 4] },
  } as unknown as Layer
  const arrows = layers.findIndex((l) => l.id === 'road_one_way_arrow')
  add(arrows >= 0 ? 'road_one_way_arrow' : undefined, unpaved)

  return withStreetNames({ ...style, layers })
}

const NAME_LAYERS = ['highway-name-path', 'highway-name-minor', 'highway-name-major']

/**
 * Street names on every named road, the way a street atlas shows them:
 * - motorways and expressways get their names (Liberty only drew their number shields, so
 *   "Garden State Parkway" or "Lowell Connector" never appeared),
 * - local street names start at zoom 14 instead of 15, footpath names at 15 instead of 15.5, and
 *   main-road names at 11.5,
 * - labels pack closer (less padding, a label every ~200 px along long roads, sharper bends
 *   allowed) so neighboring short streets each keep their name instead of hiding each other.
 */
export function withStreetNames(style: StyleSpecification): StyleSpecification {
  if (style.layers.some((l) => l.id === 'highway-name-motorway')) return style
  const layers: Layer[] = JSON.parse(JSON.stringify(style.layers))
  const byId = new Map(layers.map((l) => [l.id, l]))
  const minZoom: Record<string, number> = { 'highway-name-path': 15, 'highway-name-minor': 14, 'highway-name-major': 11.5 }
  for (const id of NAME_LAYERS) {
    const l = byId.get(id) as (Layer & { layout?: Record<string, unknown> }) | undefined
    if (!l || l.type !== 'symbol') continue
    l.minzoom = minZoom[id]
    l.layout = { ...(l.layout ?? {}), 'text-padding': 1, 'symbol-spacing': 200, 'text-max-angle': 50 } as Layer['layout']
    if (id === 'highway-name-minor') {
      // Smaller at zoom 14 so a name fits along a short block; the look's own size takes over from 15.
      const size = (l.layout as Record<string, unknown>)['text-size']
      if (Array.isArray(size) && size[0] === 'interpolate') {
        const stops = size.slice(3) as number[]
        if (typeof stops[0] === 'number' && stops[0] > 14) (l.layout as Record<string, unknown>)['text-size'] = [...size.slice(0, 3), 14, 9.5, ...stops]
      }
    }
  }
  const major = byId.get('highway-name-major') as (Layer & { layout?: Record<string, unknown>; paint?: Record<string, unknown> }) | undefined
  if (major && major.type === 'symbol') {
    const motorway = {
      ...structuredClone(major), id: 'highway-name-motorway', minzoom: 10,
      filter: ['all', IS_LINE, ['==', ['get', 'class'], 'motorway']],
    } as unknown as Layer
    // Placed above the other names so highways win when labels compete for room.
    layers.splice(layers.indexOf(major) + 1, 0, motorway)
  }
  // Route-number shields went first and, one every 200 px, left no straight stretch long enough
  // for the name of a main road ("South Livingston Avenue" never showed, only "CR 649"). Names
  // now go first and shields fill the gaps, spaced further apart.
  const shields = layers.filter((l) => l.type === 'symbol' && /shield/.test(l.id))
  const firstName = layers.findIndex((l) => NAME_LAYERS.includes(l.id))
  if (shields.length && firstName >= 0) {
    for (const sh of shields) {
      const lay = (sh as { layout?: Record<string, unknown> }).layout
      if (lay && lay['symbol-spacing'] === 200) lay['symbol-spacing'] = 400
    }
    const rest = layers.filter((l) => !shields.includes(l))
    rest.splice(rest.findIndex((l) => NAME_LAYERS.includes(l.id)), 0, ...shields)
    return { ...style, layers: rest }
  }
  return { ...style, layers }
}

/** Blends two #rrggbb colors (anything else returns b). */
function mix(a: string, b: string, t: number): string {
  const p = (c: string) => (/^#[0-9a-f]{6}$/i.test(c) ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : null)
  const x = p(a), y = p(b)
  if (!x || !y) return b
  return '#' + x.map((v, i) => Math.round(v * (1 - t) + y[i] * t).toString(16).padStart(2, '0')).join('')
}
