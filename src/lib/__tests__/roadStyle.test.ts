import { describe, expect, it } from 'vitest'
import type { StyleSpecification } from 'maplibre-gl'
import { featureFilter, validateStyleMin } from '@maplibre/maplibre-gl-style-spec'
import { withRoadFixes } from '../roadStyle'
import { signatureStyle } from '../cleanStyle'

const t = { source: 'openmaptiles', 'source-layer': 'transportation' }
const notBT = ['match', ['get', 'brunnel'], ['bridge', 'tunnel'], false, true]
// The road layers of OpenFreeMap's Liberty style that matter here, as published.
const liberty = {
  version: 8,
  sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#f8f4f0' } },
    { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water', paint: { 'fill-color': 'rgb(158,189,255)' } },
    { id: 'tunnel_street_casing', type: 'line', ...t, filter: ['all', ['==', ['get', 'brunnel'], 'tunnel'], ['match', ['get', 'class'], ['street', 'street_limited'], true, false]], paint: { 'line-color': '#cfcdca', 'line-width': 2 } },
    { id: 'road_minor_casing', type: 'line', ...t, filter: ['all', notBT, ['match', ['get', 'class'], ['minor'], true, false]], paint: { 'line-color': '#cfcdca', 'line-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0, 12.5, 1], 'line-width': 2 } },
    { id: 'road_minor', type: 'line', ...t, filter: ['all', notBT, ['match', ['get', 'class'], ['minor'], true, false]], paint: { 'line-color': '#fff', 'line-width': 2 } },
    { id: 'road_one_way_arrow', type: 'symbol', ...t, minzoom: 16, filter: ['==', ['get', 'oneway'], 1], layout: { 'icon-image': 'arrow', 'symbol-placement': 'line' } },
    { id: 'bridge_street_casing', type: 'line', ...t, filter: ['all', ['==', ['get', 'brunnel'], 'bridge'], ['match', ['get', 'class'], ['street', 'street_limited'], true, false]], paint: { 'line-color': '#cfcdca', 'line-width': 2 } },
    { id: 'bridge_street', type: 'line', ...t, filter: ['all', ['==', ['get', 'brunnel'], 'bridge'], ['match', ['get', 'class'], ['minor'], true, false]], paint: { 'line-color': '#fff', 'line-width': 2 } },
    { id: 'highway-name-minor', type: 'symbol', ...t, layout: { 'text-field': '{name}' } },
  ],
} as unknown as StyleSpecification

type L = { id: string; filter?: unknown; paint?: Record<string, unknown> }
const matches = (l: L, properties: Record<string, unknown>, type = 'LineString') =>
  featureFilter(l.filter as never, 'layers[0].filter').filter({ zoom: 15 }, { type, properties } as never)

describe('withRoadFixes', () => {
  const out = withRoadFixes(liberty)
  const byId = Object.fromEntries(out.layers.map((l) => [l.id, l as unknown as L]))

  it('makes a valid style and leaves the input alone', () => {
    expect(validateStyleMin(out)).toEqual([])
    expect(validateStyleMin(withRoadFixes(signatureStyle(liberty)))).toEqual([])
    expect(liberty.layers.length).toBe(9)
    expect(withRoadFixes(out)).toBe(out)
  })

  it('outlines small-street bridges and tunnels (OpenMapTiles calls them minor)', () => {
    expect(matches(byId.bridge_street_casing, { class: 'minor', brunnel: 'bridge' })).toBe(true)
    expect(matches(byId.tunnel_street_casing, { class: 'minor', brunnel: 'tunnel' })).toBe(true)
  })

  it('draws ferries, bus-only roads, construction, piers and unpaved roads', () => {
    expect(matches(byId.ferry_route, { class: 'ferry' })).toBe(true)
    expect(matches(byId.road_busway, { class: 'busway' })).toBe(true)
    expect(matches(byId.road_busway_casing, { class: 'bus_guideway' })).toBe(true)
    expect(matches(byId.road_construction, { class: 'minor_construction' })).toBe(true)
    expect(matches(byId.pier_line, { class: 'pier' })).toBe(true)
    expect(matches(byId.road_area_fill, { class: 'pedestrian' }, 'Polygon')).toBe(true)
    expect(matches(byId.road_unpaved, { class: 'track', surface: 'unpaved' })).toBe(true)
    expect(matches(byId.road_unpaved, { class: 'track', surface: 'paved' })).toBe(false)
    expect(matches(byId.road_unpaved, { class: 'path', surface: 'unpaved' })).toBe(false)
  })

  it('keeps the new layers in sensible places', () => {
    const order = out.layers.map((l) => l.id)
    expect(order.indexOf('ferry_route')).toBeLessThan(order.indexOf('tunnel_street_casing'))
    expect(order.indexOf('road_busway_casing')).toBeLessThan(order.indexOf('road_minor_casing'))
    expect(order.indexOf('road_unpaved')).toBe(order.indexOf('road_one_way_arrow') - 1)
    expect(byId.road_busway.paint?.['line-color']).toBe('#fff')
  })

  it('shows local streets from zoom 12', () => {
    expect(byId.road_minor_casing.paint?.['line-opacity']).toEqual(['interpolate', ['linear'], ['zoom'], 11.8, 0, 12.2, 0.55, 12.8, 1])
  })
})
