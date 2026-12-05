// BM Locator's own map data.
//
// A GitHub Actions job (.github/workflows/build-map-data.yml) builds our own vector tiles from
// OpenStreetMap with Planetiler, in the same OpenMapTiles layout the map styles already use, and
// the site serves them as one PMTiles file at tiles/bm-locator.pmtiles. The map's tile source is
// swapped for the bmtiles:// protocol below: a tile that lies fully inside our coverage comes from
// our own file; any other tile (or every tile, when the file is missing, e.g. in local dev) still
// comes from OpenFreeMap. The whole-world file (build-world-map.yml, stored on Cloudflare R2) fills
// in everywhere else, so once it exists OpenFreeMap is only a safety net.
import * as maplibregl from 'maplibre-gl'
import type { StyleSpecification, VectorSourceSpecification } from 'maplibre-gl'
import { PMTiles } from 'pmtiles'

export const OWN_TILES_FILE = 'tiles/bm-locator.pmtiles'
/**
 * The real outline of the area our file was built for (Geofabrik's extract boundary, GeoJSON),
 * published next to it by build-map-data.yml. The file's own bounds are only a rectangle: for New
 * Jersey that rectangle takes in New York City, Philadelphia and Wilmington, where our file has no
 * roads, so going by the rectangle left those cities blank.
 */
export const OWN_TILES_AREA = 'tiles/bm-locator-area.geojson'
/**
 * The whole-world file on our own storage (Cloudflare R2), set at build time from the
 * R2_PUBLIC_URL repo variable. The home-area file above is rebuilt daily, so it is checked first.
 */
const WORLD_TILES_URL: string | undefined = import.meta.env.VITE_MAP_DATA_URL || undefined
const PROTOCOL = 'bmtiles'
/** The OpenMapTiles source id that OpenFreeMap's styles (and our restyles of them) draw from. */
const SOURCE_ID = 'openmaptiles'

/** OpenStreetMap's licence (ODbL) and the OpenMapTiles schema licence both need this credit. */
export const OWN_ATTRIBUTION =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a> · ' +
  '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a>'
const FALLBACK_ATTRIBUTION = ' · <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> outside our area'

export interface Coverage {
  /** [west, south, east, north] in degrees. */
  bounds: [number, number, number, number]
  minZoom: number
  maxZoom: number
  /** The outline the data really covers (GeoJSON MultiPolygon coordinates). Without it, the bounds. */
  area?: number[][][][]
}

interface OwnArchive {
  archive: PMTiles
  coverage: Promise<Coverage | null>
}

let archives: OwnArchive[] | null = null
/** OpenFreeMap TileJSON URL → its tile URL template, fetched once. */
const fallbackTemplates = new Map<string, Promise<string | null>>()
let registered = false

/** Our tile files, freshest first: the daily home-area file, then the whole world. */
function ownArchives(): OwnArchive[] {
  if (!archives) {
    const urls = [OWN_TILES_FILE, ...(WORLD_TILES_URL ? [WORLD_TILES_URL] : [])]
    archives = urls.map((u) => {
      const archive = new PMTiles(new URL(u, document.baseURI).href)
      // The home-area file is only used where we know its outline: no outline, no own tiles there.
      const area = u === OWN_TILES_FILE ? fetchArea(new URL(OWN_TILES_AREA, document.baseURI).href) : Promise.resolve(undefined)
      const coverage = Promise.all([archive.getHeader(), area]).then(
        ([h, a]) => (a === null ? null : { bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat], minZoom: h.minZoom, maxZoom: h.maxZoom, area: a }) as Coverage | null,
        () => null,
      )
      return { archive, coverage }
    })
  }
  return archives
}

/** The area outline as MultiPolygon coordinates; null when it is missing or unreadable. */
async function fetchArea(url: string): Promise<number[][][][] | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    return areaFromGeoJson(await res.json())
  } catch {
    return null
  }
}

/** Polygon / MultiPolygon (bare, Feature or FeatureCollection) → MultiPolygon coordinates. */
export function areaFromGeoJson(g: unknown): number[][][][] | null {
  const geo = g as { type?: string; geometry?: unknown; features?: { geometry?: unknown }[]; coordinates?: unknown }
  if (geo?.type === 'FeatureCollection') return areaFromGeoJson(geo.features?.[0])
  if (geo?.type === 'Feature') return areaFromGeoJson(geo.geometry)
  if (geo?.type === 'Polygon' && Array.isArray(geo.coordinates)) return [geo.coordinates as number[][][]]
  if (geo?.type === 'MultiPolygon' && Array.isArray(geo.coordinates)) return geo.coordinates as number[][][][]
  return null
}

/** Even-odd point-in-polygon over every ring (holes included). */
export function pointInArea(lng: number, lat: number, area: number[][][][]): boolean {
  let inside = false
  for (const poly of area) for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j]
      if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
    }
  }
  return inside
}

function segmentsCross(a: number[], b: number[], c: number[], d: number[]): boolean {
  const o = (p: number[], q: number[], r: number[]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0
}

/** True when the box [w, s, e, n] lies wholly inside the outline: corners in, no border through it. */
export function boxInArea([w, s, e, n]: [number, number, number, number], area: number[][][][]): boolean {
  const corners = [[w, s], [e, s], [e, n], [w, n]]
  if (!corners.every(([x, y]) => pointInArea(x, y, area))) return false
  for (const poly of area) for (const ring of poly) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [x, y] = ring[i]
      if (x > w && x < e && y > s && y < n) return false
      for (let k = 0; k < 4; k++) if (segmentsCross(ring[i], ring[i + 1], corners[k], corners[(k + 1) % 4])) return false
    }
  }
  return true
}

/** The tile from the freshest of our files that fully covers it, if any. */
async function ownTile(z: number, x: number, y: number, signal: AbortSignal) {
  for (const { archive, coverage } of ownArchives()) {
    if (!tileInside(z, x, y, await coverage)) continue
    const tile = await archive.getZxy(z, x, y, signal).catch(() => undefined)
    if (tile?.data) return tile
  }
  return undefined
}

/** The tile's corners in degrees: [west, south, east, north]. */
export function tileBounds(z: number, x: number, y: number): [number, number, number, number] {
  const n = 2 ** z
  const lon = (i: number) => (i / n) * 360 - 180
  const lat = (j: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * j) / n))) * 180) / Math.PI
  return [lon(x), lat(y + 1), lon(x + 1), lat(y)]
}

/** True when the whole tile lies inside our coverage, so our file has all of its data. */
export function tileInside(z: number, x: number, y: number, c: Coverage | null): boolean {
  if (!c || z < c.minZoom || z > c.maxZoom) return false
  const [w, s, e, n] = tileBounds(z, x, y)
  const [cw, cs, ce, cn] = c.bounds
  if (!(w >= cw && e <= ce && s >= cs && n <= cn)) return false
  return !c.area || boxInArea([w, s, e, n], c.area)
}

function fallbackTemplate(tileJsonUrl: string): Promise<string | null> {
  let t = fallbackTemplates.get(tileJsonUrl)
  if (!t) {
    t = fetch(tileJsonUrl)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { tiles?: string[] } | null) => j?.tiles?.[0] ?? null)
      .catch(() => null)
    fallbackTemplates.set(tileJsonUrl, t)
  }
  return t
}

/** Registers bmtiles://{z}/{x}/{y}?fallback=<TileJSON url> with MapLibre (once). */
export function registerOwnTiles() {
  if (registered) return
  registered = true
  maplibregl.addProtocol(PROTOCOL, async (params, abort) => {
    const m = /^bmtiles:\/\/(\d+)\/(\d+)\/(\d+)(?:\?fallback=(.*))?$/.exec(params.url)
    if (!m) throw new Error(`Bad tile url ${params.url}`)
    const [z, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const tile = await ownTile(z, x, y, abort.signal)
    if (tile?.data) return { data: new Uint8Array(tile.data), cacheControl: tile.cacheControl, expires: tile.expires }
    const template = m[4] ? await fallbackTemplate(decodeURIComponent(m[4])) : null
    if (!template) return { data: new Uint8Array() } // nothing to show here
    const res = await fetch(template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)), { signal: abort.signal })
    if (res.status === 204 || res.status === 404) return { data: new Uint8Array() }
    if (!res.ok) throw new Error(`Tile ${z}/${x}/${y}: ${res.status}`)
    return { data: new Uint8Array(await res.arrayBuffer()) }
  })
}

/**
 * Points the style's OpenMapTiles source at our own tiles (falling back to the original source
 * outside our coverage) and gives it BM Locator's credit line.
 */
export function withOwnTiles(style: StyleSpecification): StyleSpecification {
  const src = style.sources?.[SOURCE_ID] as VectorSourceSpecification | undefined
  if (!src || src.type !== 'vector') return style
  if (src.tiles?.[0]?.startsWith(`${PROTOCOL}://`)) return style
  const fallback = src.url ? `?fallback=${encodeURIComponent(src.url)}` : ''
  const own: VectorSourceSpecification = {
    type: 'vector',
    tiles: [`${PROTOCOL}://{z}/{x}/{y}${fallback}`],
    minzoom: 0,
    maxzoom: 14, // OpenMapTiles tiles stop at 14; MapLibre zooms them further on its own
    attribution: OWN_ATTRIBUTION + (fallback && !WORLD_TILES_URL ? FALLBACK_ATTRIBUTION : ''),
  }
  return { ...style, sources: { ...style.sources, [SOURCE_ID]: own } }
}

/** OpenFreeMap's world tiles (TileJSON); the build date is in its tile URLs. */
export const OPENFREEMAP_TILEJSON = 'https://tiles.openfreemap.org/planet'

export interface RoadDataInfo {
  /** When the OpenStreetMap data behind the roads here was taken, if known. */
  date: Date | null
  /** 'own': BM Locator's daily file for this area; 'openfreemap': the world tiles. */
  source: 'own' | 'openfreemap'
}

/** "…/planet/20261122_124456_pt/{z}/{x}/{y}.pbf" → 2026-11-22T12:44:56Z. */
export function dateFromTileUrl(url: string): Date | null {
  const m = /\/(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_/.exec(url)
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null
}

/** How fresh the road data is at a spot, and where it comes from. */
export async function roadDataInfo([lng, lat]: [number, number]): Promise<RoadDataInfo> {
  for (const { archive, coverage } of ownArchives()) {
    const c = await coverage
    if (!c) continue
    const [w, s, e, n] = c.bounds
    if (lng < w || lng > e || lat < s || lat > n) continue
    if (c.area && !pointInArea(lng, lat, c.area)) continue
    const meta = (await archive.getMetadata().catch(() => null)) as Record<string, unknown> | null
    const t = meta?.['planetiler:osm:osmosisreplicationtime']
    const date = typeof t === 'string' && !Number.isNaN(Date.parse(t)) ? new Date(t) : null
    return { date, source: 'own' }
  }
  const template = await fallbackTemplate(OPENFREEMAP_TILEJSON)
  return { date: template ? dateFromTileUrl(template) : null, source: 'openfreemap' }
}
