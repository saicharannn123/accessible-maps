import type { StyleSpecification } from 'maplibre-gl'
import { OSM_API_URL } from '../config'
import { commonsFile, kindFromTags, plainText } from './details'
import { distanceMeters } from './geo'
import { fetchWithTimeout } from './places'
import { safeWebUrl } from './safeUrl'
import type { LngLat } from './types'

/**
 * Everything the details card needs beyond the place's own tags, all from free, keyless sources:
 *
 * - Which named place (if any) really sits at a selected address, from OpenStreetMap: same house
 *   number and street, a named spot inside the building, or a small named complex around it.
 *   Anything else nearby is left to "Related places" and never shown as this address's name.
 * - Whether a US ZIP code really belongs to the address. Geocoders fill in a missing ZIP from the
 *   nearest postcode center, which can be the next town over; US Census address ranges (TIGER,
 *   through Nominatim) give the ZIP for the house number itself.
 * - Street-level photos from Panoramax (open, CC-licensed, no key) and satellite imagery from
 *   USGS (public domain, US) or Sentinel-2 cloudless by EOX (CC BY 4.0, rest of the world).
 */

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org'
const PANORAMAX_URL = 'https://api.panoramax.xyz/api'

// --- Places at an address ------------------------------------------------------------------------

export interface OsmElement {
  type: 'node' | 'way' | 'relation'
  id: number
  lat?: number
  lon?: number
  nodes?: number[]
  tags?: Record<string, string>
}

export interface AddressProperty {
  name: string
  kind?: string
  osm: string
  tags: Record<string, string>
  /** Why we're sure this place is at the address. */
  how: 'same address' | 'inside the building' | 'around the building'
}

export interface AddressMatch {
  property?: AddressProperty
  /** Buildings that carry this exact address (an apartment complex often has several). */
  buildings: number
  /** Units listed on those buildings (addr:unit). */
  units: number
}

const norm = (s: string | undefined) => (s ?? '').toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim()
const SKIP_KEYS = ['highway', 'power', 'route', 'railway', 'waterway', 'boundary', 'natural']

function insidePolygon([x, y]: LngLat, ring: LngLat[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/**
 * Which named place is confirmed at this address, from OSM map data around it. Pure, for tests.
 * `osm` is the selected object (e.g. "way/123"); `coords` its point.
 */
export function matchAddress(elements: OsmElement[], sel: { osm?: string; coords: LngLat; housenumber?: string; street?: string }): AddressMatch {
  const nodes = new Map<number, LngLat>()
  for (const e of elements) if (e.type === 'node' && e.lat != null && e.lon != null) nodes.set(e.id, [e.lon, e.lat])
  const ring = (e: OsmElement): LngLat[] | null => {
    if (e.type !== 'way' || !e.nodes || e.nodes.length < 4 || e.nodes[0] !== e.nodes[e.nodes.length - 1]) return null
    const pts = e.nodes.map((n) => nodes.get(n))
    return pts.every(Boolean) ? (pts as LngLat[]) : null
  }
  const selected = elements.find((e) => `${e.type}/${e.id}` === sel.osm)
  const selRing = selected ? ring(selected) : null
  const hn = norm(sel.housenumber), st = norm(sel.street)
  const sameAddr = (t: Record<string, string>) => !!hn && !!st && norm(t['addr:housenumber']) === hn && norm(t['addr:street']) === st

  let buildings = 0
  let units = 0
  const found: AddressProperty[] = []
  for (const e of elements) {
    const t = e.tags
    if (!t) continue
    if (t.building && sameAddr(t)) {
      buildings++
      units += (t['addr:unit'] ?? '').split(/[;,]/).filter((u) => u.trim()).length
    }
    if (!t.name || SKIP_KEYS.some((k) => k in t) || `${e.type}/${e.id}` === sel.osm) continue
    const base = { name: t.name, kind: kindFromTags(t), osm: `${e.type}/${e.id}`, tags: t }
    if (sameAddr(t)) { found.push({ ...base, how: 'same address' }); continue }
    if (e.type === 'node' && selRing && e.lat != null && e.lon != null && insidePolygon([e.lon, e.lat], selRing)) {
      found.push({ ...base, how: 'inside the building' }); continue
    }
    // A small named area (an apartment complex, a campus) that holds the selected point.
    const r = ring(e)
    if (r && (t.landuse === 'residential' || t.building || t.amenity || t.leisure || t.tourism || t.shop || t.office)) {
      const lons = r.map((p) => p[0]), lats = r.map((p) => p[1])
      const small = Math.max(...lons) - Math.min(...lons) < 0.012 && Math.max(...lats) - Math.min(...lats) < 0.01
      if (small && insidePolygon(sel.coords, r)) found.push({ ...base, how: 'around the building' })
    }
  }
  const rank = { 'same address': 0, 'inside the building': 1, 'around the building': 2 }
  found.sort((a, b) => rank[a.how] - rank[b.how])
  return { property: found[0], buildings, units }
}

/** OSM map data in a small box (~70 m) around a point, from the main OSM API. */
export async function osmAround([lng, lat]: LngLat, signal?: AbortSignal): Promise<OsmElement[]> {
  const dLat = 0.0006, dLng = 0.0008
  const bbox = [lng - dLng, lat - dLat, lng + dLng, lat + dLat].map((v) => v.toFixed(6)).join(',')
  const res = await fetchWithTimeout(`${OSM_API_URL}/map.json?bbox=${bbox}`, {}, 9000, signal)
  if (!res.ok) throw new Error(`OSM ${res.status}`)
  return ((await res.json()) as { elements?: OsmElement[] }).elements ?? []
}

// --- ZIP codes -------------------------------------------------------------------------------------

export interface PostcodeCheck {
  /** The ZIP code to show. */
  postcode: string
  source: 'map data' | 'US Census'
  /** The ZIP the search data guessed, when the Census disagrees, and the town it belongs to. */
  guessed?: string
  guessedTown?: string
}

interface NominatimHit {
  osm_type?: string
  category?: string
  type?: string
  address?: { house_number?: string; road?: string; postcode?: string; town?: string; city?: string; village?: string; hamlet?: string; suburb?: string }
}

/**
 * The ZIP from US Census address ranges (TIGER) for this house number, from Nominatim's answers.
 * Nominatim marks TIGER answers as a "place=house" on a street way. Pure, for tests.
 */
export function censusPostcode(hits: NominatimHit[], housenumber: string, street: string): string | undefined {
  const hit = hits.find((h) => h.category === 'place' && h.type === 'house' && h.osm_type === 'way' &&
    norm(h.address?.house_number) === norm(housenumber) && norm(h.address?.road) === norm(street) && h.address?.postcode)
  return hit?.address?.postcode?.slice(0, 5)
}

/** Check a US address's ZIP when the map data itself doesn't list one. */
export async function checkUsPostcode(a: { housenumber: string; street: string; town?: string; state?: string; guessed?: string }, signal?: AbortSignal): Promise<PostcodeCheck | undefined> {
  const q = new URLSearchParams({ street: `${a.housenumber} ${a.street}`, countrycodes: 'us', format: 'jsonv2', addressdetails: '1', limit: '10' })
  if (a.town) q.set('city', a.town)
  if (a.state) q.set('state', a.state)
  const res = await fetchWithTimeout(`${NOMINATIM_URL}/search?${q}`, {}, 9000, signal)
  if (!res.ok) throw new Error(`Nominatim ${res.status}`)
  const census = censusPostcode((await res.json()) as NominatimHit[], a.housenumber, a.street)
  if (!census) return undefined
  if (!a.guessed || a.guessed === census) return { postcode: census, source: 'US Census' }
  // Which town the guessed ZIP belongs to, so the card can say why it was wrong.
  let guessedTown: string | undefined
  try {
    const r = await fetchWithTimeout(`${NOMINATIM_URL}/search?${new URLSearchParams({ postalcode: a.guessed, countrycodes: 'us', format: 'jsonv2', addressdetails: '1', limit: '1' })}`, {}, 8000, signal)
    const h = r.ok ? ((await r.json()) as NominatimHit[])[0] : undefined
    guessedTown = h?.address?.town ?? h?.address?.city ?? h?.address?.village ?? h?.address?.hamlet
  } catch { if (signal?.aborted) throw new DOMException('Aborted', 'AbortError') }
  return { postcode: census, source: 'US Census', guessed: a.guessed, guessedTown }
}

// --- Street-level photos (Panoramax) -------------------------------------------------------------

export interface StreetPhoto {
  src: string
  /** The photo in the Panoramax viewer. */
  page: string
  author: string
  license?: string
  licenseUrl?: string
  taken?: string
  meters: number
  source?: 'Panoramax' | 'Mapillary'
}

interface PanoramaxFeature {
  id?: string
  geometry?: { coordinates?: [number, number] }
  assets?: Record<string, { href?: string }>
  properties?: { license?: string; datetime?: string }
  providers?: { name?: string; roles?: string[] }[]
  links?: { rel?: string; href?: string }[]
}

/** The nearest Panoramax picture from a search answer, with its credit. Pure, for tests. */
export function parsePanoramax(data: { features?: PanoramaxFeature[] }, at: LngLat, maxMeters = 120): StreetPhoto | undefined {
  let best: StreetPhoto | undefined
  for (const f of data.features ?? []) {
    const c = f.geometry?.coordinates
    const src = safeWebUrl(f.assets?.sd?.href ?? f.assets?.thumb?.href)
    if (!c || !src || !f.id || !/^[\w-]+$/.test(f.id)) continue
    const meters = distanceMeters([c[0], c[1]], at)
    if (meters > maxMeters || (best && best.meters <= meters)) continue
    const people = (f.providers ?? []).map((p) => p.name).filter((n): n is string => !!n)
    best = {
      src, meters,
      page: `https://api.panoramax.xyz/#focus=pic&pic=${f.id}&map=18/${c[1].toFixed(6)}/${c[0].toFixed(6)}`,
      author: people[people.length - 1] ?? 'Panoramax contributor',
      license: f.properties?.license,
      licenseUrl: safeWebUrl(f.links?.find((l) => l.rel === 'license')?.href),
      taken: f.properties?.datetime?.slice(0, 10),
      source: 'Panoramax',
    }
  }
  return best
}

async function panoramaxPhoto(at: LngLat, signal?: AbortSignal): Promise<StreetPhoto | undefined> {
  const q = new URLSearchParams({ place_position: `${at[0].toFixed(6)},${at[1].toFixed(6)}`, place_distance: '0-120', limit: '8' })
  const res = await fetchWithTimeout(`${PANORAMAX_URL}/search?${q}`, {}, 8000, signal)
  if (!res.ok) throw new Error(`Panoramax ${res.status}`)
  return parsePanoramax(await res.json(), at)
}

interface MapillaryImage { id?: string; thumb_1024_url?: string; computed_geometry?: { coordinates?: [number, number] }; captured_at?: number; creator?: { username?: string } }

/** The nearest Mapillary picture with its credit (Mapillary imagery is CC BY-SA 4.0). Pure, for tests. */
export function parseMapillary(data: { data?: MapillaryImage[] }, at: LngLat, maxMeters = 120): StreetPhoto | undefined {
  let best: StreetPhoto | undefined
  for (const im of data.data ?? []) {
    const c = im.computed_geometry?.coordinates
    const src = safeWebUrl(im.thumb_1024_url)
    if (!c || !src || !im.id || !/^\d+$/.test(im.id)) continue
    const meters = distanceMeters([c[0], c[1]], at)
    if (meters > maxMeters || (best && best.meters <= meters)) continue
    best = {
      src, meters, page: `https://www.mapillary.com/app/?pKey=${im.id}&focus=photo`,
      author: im.creator?.username ?? 'Mapillary contributor', license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', source: 'Mapillary',
      taken: im.captured_at ? new Date(im.captured_at).toISOString().slice(0, 10) : undefined,
    }
  }
  return best
}

const MAPILLARY_TOKEN = import.meta.env.VITE_MAPILLARY_TOKEN || undefined

async function mapillaryPhoto([lng, lat]: LngLat, signal?: AbortSignal): Promise<StreetPhoto | undefined> {
  if (!MAPILLARY_TOKEN) return undefined
  const d = 0.0011
  const q = new URLSearchParams({ access_token: MAPILLARY_TOKEN, fields: 'id,thumb_1024_url,computed_geometry,captured_at,creator',
    bbox: [lng - d, lat - d * 0.75, lng + d, lat + d * 0.75].map((v) => v.toFixed(6)).join(','), limit: '20' })
  const res = await fetchWithTimeout(`https://graph.mapillary.com/images?${q}`, {}, 8000, signal)
  if (!res.ok) throw new Error(`Mapillary ${res.status}`)
  return parseMapillary(await res.json(), [lng, lat])
}

/** Whether Mapillary street-level photos are switched on for this build. */
export const hasMapillary = !!MAPILLARY_TOKEN

/** The nearest street-level photo from Panoramax or (when switched on) Mapillary. */
export async function streetPhoto(at: LngLat, signal?: AbortSignal): Promise<StreetPhoto | undefined> {
  const [a, b] = await Promise.all([
    panoramaxPhoto(at, signal).catch(() => undefined),
    mapillaryPhoto(at, signal).catch(() => undefined),
  ])
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  return a && b ? (a.meters <= b.meters ? a : b) : a ?? b
}

/** Look for street-level photos elsewhere (Mapillary's own viewer; no key needed for a link). */
export const mapillaryLink = ([lng, lat]: LngLat) => `https://www.mapillary.com/app/?lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}&z=18`

// --- Satellite -----------------------------------------------------------------------------------

export interface SatelliteSource {
  id: 'usgs' | 'eox'
  label: string
  credit: string
  creditUrl: string
  tiles: string
  maxzoom: number
  /** Best zoom for a building-level preview. */
  zoom: number
  detail: 'high' | 'low'
}

const USGS: SatelliteSource = {
  id: 'usgs', label: 'USGS aerial imagery', credit: 'Imagery: USGS The National Map (public domain)',
  creditUrl: 'https://www.usgs.gov/programs/national-geospatial-program/national-map',
  tiles: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
  maxzoom: 16, zoom: 17, detail: 'high',
}
const EOX: SatelliteSource = {
  id: 'eox', label: 'Sentinel-2 satellite', credit: 'Sentinel-2 cloudless by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016), CC BY 4.0',
  creditUrl: 'https://s2maps.eu',
  tiles: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg',
  maxzoom: 14, zoom: 14.5, detail: 'low',
}

/** USGS covers the US and its territories; elsewhere Sentinel-2 (about 10 m per pixel). */
export function satelliteFor(country: string | undefined, [lng, lat]: LngLat): SatelliteSource {
  const c = country?.toUpperCase()
  if (c) return ['US', 'PR', 'VI', 'GU'].includes(c) ? USGS : EOX
  const conus = lng > -125 && lng < -66.5 && lat > 24.4 && lat < 49.4
  const alaska = lng > -170 && lng < -129 && lat > 51 && lat < 71.5
  const hawaii = lng > -161 && lng < -154 && lat > 18.8 && lat < 22.4
  return conus || alaska || hawaii ? USGS : EOX
}

export function satelliteStyle(src: SatelliteSource): StyleSpecification {
  return {
    version: 8,
    sources: { sat: { type: 'raster', tiles: [src.tiles], tileSize: 256, maxzoom: src.maxzoom } },
    layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#1f2937' } }, { id: 'sat', type: 'raster', source: 'sat' }],
  }
}

// --- Photos taken near the spot (Wikimedia Commons) ----------------------------------------------

export interface NearbyPhoto {
  src: string
  page: string
  author: string
  license?: string
  licenseUrl?: string
  title: string
  meters: number
}

interface CommonsGeoPage {
  title?: string
  coordinates?: { lat?: number; lon?: number }[]
  imageinfo?: { thumburl?: string; url?: string; descriptionurl?: string; extmetadata?: Record<string, { value?: string }> }[]
}

/**
 * The closest real photo (no maps, logos or documents) from a Commons geosearch answer. It is a
 * photo taken near the spot, so the card labels it "Nearby photo", never as the place itself.
 * Pure, for tests.
 */
export function parseCommonsNearby(data: { query?: { pages?: Record<string, CommonsGeoPage> } }, at: LngLat, maxMeters = 150): NearbyPhoto | undefined {
  let best: NearbyPhoto | undefined
  for (const pg of Object.values(data.query?.pages ?? {})) {
    const c = pg.coordinates?.[0]
    const info = pg.imageinfo?.[0]
    const file = commonsFile(pg.title)
    const src = safeWebUrl(info?.thumburl ?? info?.url)
    const page = safeWebUrl(info?.descriptionurl)
    if (!c || c.lat == null || c.lon == null || !info || !file || !src || !page) continue
    // Skip scans, diagrams and the like that slip past the file-type check.
    if (/\b(map|plan|diagram|logo|seal|flag|coat of arms|chart|scan|document)\b/i.test(file)) continue
    const meters = distanceMeters([c.lon, c.lat], at)
    if (meters > maxMeters || (best && best.meters <= meters)) continue
    const meta = info.extmetadata ?? {}
    const author = plainText(meta.Artist?.value) || plainText(meta.Credit?.value) || 'Unknown author'
    best = {
      src, page, meters, title: file.replace(/\.[a-z]+$/i, ''),
      author: author.length > 60 ? `${author.slice(0, 57)}…` : author,
      license: plainText(meta.LicenseShortName?.value) || undefined,
      licenseUrl: safeWebUrl(plainText(meta.LicenseUrl?.value)),
    }
  }
  return best
}

export async function nearbyPhoto([lng, lat]: LngLat, signal?: AbortSignal): Promise<NearbyPhoto | undefined> {
  const q = new URLSearchParams({
    action: 'query', generator: 'geosearch', ggscoord: `${lat.toFixed(6)}|${lng.toFixed(6)}`, ggsradius: '150', ggsnamespace: '6', ggslimit: '15',
    prop: 'imageinfo|coordinates', iiprop: 'url|extmetadata', iiurlwidth: '720', iiextmetadatafilter: 'Artist|Credit|LicenseShortName|LicenseUrl',
    format: 'json', origin: '*',
  })
  const res = await fetchWithTimeout(`https://commons.wikimedia.org/w/api.php?${q}`, {}, 9000, signal)
  if (!res.ok) throw new Error(`Commons ${res.status}`)
  return parseCommonsNearby(await res.json(), [lng, lat])
}
