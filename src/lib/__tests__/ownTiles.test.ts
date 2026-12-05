import { describe, expect, it } from 'vitest'
import type { StyleSpecification } from 'maplibre-gl'
import { areaFromGeoJson, boxInArea, pointInArea, tileBounds, tileInside, withOwnTiles, type Coverage } from '../ownTiles'

const nj: Coverage = { bounds: [-75.6, 38.9, -73.9, 41.4], minZoom: 0, maxZoom: 14 }

describe('own map tiles', () => {
  it('works out tile corners', () => {
    expect(tileBounds(0, 0, 0)[0]).toBe(-180)
    expect(tileBounds(0, 0, 0)[2]).toBe(180)
    expect(tileBounds(1, 1, 0)[1]).toBeCloseTo(0)
  })

  it('serves only tiles fully inside our coverage', () => {
    // Livingston, NJ at zoom 14 is inside; the whole-world tile and Paris are not.
    const x = Math.floor(((-74.315 + 180) / 360) * 2 ** 14)
    const lat = (40.796 * Math.PI) / 180
    const y = Math.floor(((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * 2 ** 14)
    expect(tileInside(14, x, y, nj)).toBe(true)
    expect(tileInside(0, 0, 0, nj)).toBe(false)
    expect(tileInside(14, 8296, 5636, nj)).toBe(false)
    expect(tileInside(14, x, y, null)).toBe(false)
  })

  it('uses only the real outline of the area, not its bounding box', () => {
    // A rough New Jersey: its bounding box takes in Manhattan and Philadelphia, the outline doesn't.
    const outline = areaFromGeoJson({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[
      [-74.7, 41.36], [-73.9, 41.0], [-74.02, 40.7], [-73.95, 40.45], [-74.05, 39.6], [-74.9, 38.93], [-75.56, 39.6], [-75.0, 40.0], [-75.1, 40.6], [-74.7, 41.36],
    ]] } })!
    const box = { ...nj, area: outline }
    const tile = (lng: number, latDeg: number) => {
      const lat = (latDeg * Math.PI) / 180
      return [Math.floor(((lng + 180) / 360) * 2 ** 14), Math.floor(((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * 2 ** 14)]
    }
    const [lx, ly] = tile(-74.315, 40.796) // Livingston
    const [mx, my] = tile(-73.9857, 40.758) // Times Square
    const [px, py] = tile(-75.165, 39.952) // Philadelphia
    expect(tileInside(14, lx, ly, nj)).toBe(true)
    expect(tileInside(14, mx, my, nj)).toBe(true) // the old, rectangle-only check
    expect(tileInside(14, lx, ly, box)).toBe(true)
    expect(tileInside(14, mx, my, box)).toBe(false)
    expect(tileInside(14, px, py, box)).toBe(false)
    expect(pointInArea(-74.315, 40.796, outline)).toBe(true)
    expect(pointInArea(-73.9857, 40.758, outline)).toBe(false)
    // A box with all four corners inside but the border cutting through it is not inside.
    const notch = [[[[0, 0], [10, 0], [10, 10], [5, 10], [5, 4], [4, 4], [4, 10], [0, 10], [0, 0]]]]
    expect(boxInArea([1, 1, 9, 2], notch)).toBe(true)
    expect(boxInArea([1, 5, 9, 6], notch)).toBe(false)
    expect(areaFromGeoJson({ type: 'Point', coordinates: [0, 0] })).toBeNull()
  })

  it('points the OpenMapTiles source at our tiles with an OSM credit', () => {
    const style = {
      version: 8,
      sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
      layers: [],
    } as StyleSpecification
    const out = withOwnTiles(style)
    const src = out.sources.openmaptiles as { tiles: string[]; attribution: string }
    expect(src.tiles[0]).toBe('bmtiles://{z}/{x}/{y}?fallback=https%3A%2F%2Ftiles.openfreemap.org%2Fplanet')
    expect(src.attribution).toContain('© OpenStreetMap contributors')
    expect(withOwnTiles(out)).toBe(out)
  })
})
