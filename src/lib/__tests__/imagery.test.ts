import { describe, expect, it } from 'vitest'
import { censusPostcode, matchAddress, parseCommonsNearby, parseMapillary, parsePanoramax, satelliteFor, type OsmElement } from '../imagery'
import mill from './fixtures/mill-road-276.json'

// OSM map data around 276 Mill Road, Chelmsford MA (two apartment buildings, no name mapped).
const MILL = (mill as { elements: OsmElement[] }).elements
const AT: [number, number] = [-71.3179905, 42.5866249]

describe('matchAddress', () => {
  it('276 Mill Road: two buildings and 72 units share the address, but no property name is mapped', () => {
    const m = matchAddress(MILL, { osm: 'way/1055219979', coords: AT, housenumber: '276', street: 'Mill Road' })
    expect(m.property).toBeUndefined()
    expect(m.buildings).toBe(2)
    expect(m.units).toBe(72)
  })

  const square = (id: number, lng: number, lat: number, d: number): OsmElement[] => [
    { type: 'node', id: id + 1, lat: lat - d, lon: lng - d }, { type: 'node', id: id + 2, lat: lat - d, lon: lng + d },
    { type: 'node', id: id + 3, lat: lat + d, lon: lng + d }, { type: 'node', id: id + 4, lat: lat + d, lon: lng - d },
  ]
  const building: OsmElement = { type: 'way', id: 10, nodes: [101, 102, 103, 104, 101], tags: { building: 'residential', 'addr:housenumber': '276', 'addr:street': 'Mill Road' } }

  it('confirms a named place with the same house number and street', () => {
    const shop: OsmElement = { type: 'node', id: 5, lat: 42.6, lon: -71.3, tags: { name: 'Corner Store', shop: 'convenience', 'addr:housenumber': '276', 'addr:street': 'Mill Rd.' } }
    const m = matchAddress([...square(100, AT[0], AT[1], 0.0002), building, shop], { osm: 'way/10', coords: AT, housenumber: '276', street: 'Mill Rd' })
    expect(m.property).toMatchObject({ name: 'Corner Store', how: 'same address', kind: 'Convenience' })
  })

  it('confirms a named spot inside the building, and a small named complex around it', () => {
    const office: OsmElement = { type: 'node', id: 6, lat: AT[1], lon: AT[0] + 0.0001, tags: { name: 'Leasing Office', office: 'property_management' } }
    expect(matchAddress([...square(100, AT[0], AT[1], 0.0002), building, office], { osm: 'way/10', coords: AT, housenumber: '276', street: 'Mill Road' }).property)
      .toMatchObject({ name: 'Leasing Office', how: 'inside the building' })
    const complex: OsmElement = { type: 'way', id: 20, nodes: [201, 202, 203, 204, 201], tags: { landuse: 'residential', name: 'Example Commons' } }
    expect(matchAddress([...square(100, AT[0], AT[1], 0.0002), ...square(200, AT[0], AT[1], 0.002), building, complex], { osm: 'way/10', coords: AT, housenumber: '276', street: 'Mill Road' }).property)
      .toMatchObject({ name: 'Example Commons', how: 'around the building' })
  })

  it('never takes a nearby place that is merely close by, a street, or a whole town', () => {
    const cafe: OsmElement = { type: 'node', id: 7, lat: AT[1] + 0.0004, lon: AT[0], tags: { name: 'Nearby Café', amenity: 'cafe', 'addr:housenumber': '280', 'addr:street': 'Mill Road' } }
    const road: OsmElement = { type: 'way', id: 30, nodes: [301, 302], tags: { highway: 'secondary', name: 'Mill Road' } }
    const town: OsmElement = { type: 'way', id: 40, nodes: [401, 402, 403, 404, 401], tags: { landuse: 'residential', name: 'Big Town Area' } }
    const m = matchAddress([...square(100, AT[0], AT[1], 0.0002), ...square(400, AT[0], AT[1], 0.05), building, cafe, road, town], { osm: 'way/10', coords: AT, housenumber: '276', street: 'Mill Road' })
    expect(m.property).toBeUndefined()
  })
})

describe('censusPostcode', () => {
  // Nominatim's real answers for "276 Mill Road, Chelmsford": the OSM building (ZIP guessed from the
  // nearest postcode center) and the US Census TIGER range on the street.
  const hits = [
    { osm_type: 'way', category: 'building', type: 'residential', address: { house_number: '276', road: 'Mill Road', postcode: '01862' } },
    { osm_type: 'way', category: 'place', type: 'house', address: { house_number: '276', road: 'Mill Road', postcode: '01824' } },
  ]
  it('takes the ZIP from the Census address range', () => expect(censusPostcode(hits, '276', 'Mill Road')).toBe('01824'))
  it('needs the same house number and street', () => {
    expect(censusPostcode(hits, '278', 'Mill Road')).toBeUndefined()
    expect(censusPostcode(hits.slice(0, 1), '276', 'Mill Road')).toBeUndefined()
  })
})

describe('parsePanoramax', () => {
  const at: [number, number] = [2.3522, 48.8566]
  const feature = (id: string, lng: number, lat: number) => ({
    id, geometry: { coordinates: [lng, lat] as [number, number] },
    assets: { sd: { href: `https://panoramax.example.org/${id}/sd.jpg` } },
    properties: { license: 'CC-BY-SA-4.0', datetime: '2023-05-20T17:55:28+00:00' },
    providers: [{ name: 'instance' }, { name: 'jane' }],
    links: [{ rel: 'license', href: 'https://spdx.org/licenses/CC-BY-SA-4.0.html' }],
  })
  it('picks the nearest picture with its author and license', () => {
    const p = parsePanoramax({ features: [feature('far-1', 2.3527, 48.8566), feature('near-1', 2.3521, 48.8566)] }, at)
    expect(p).toMatchObject({ src: 'https://panoramax.example.org/near-1/sd.jpg', author: 'jane', license: 'CC-BY-SA-4.0', taken: '2023-05-20' })
    expect(p!.page).toContain('pic=near-1')
  })
  it('ignores pictures too far away or with unsafe links', () => {
    expect(parsePanoramax({ features: [feature('far', 2.36, 48.8566)] }, at)).toBeUndefined()
    const bad = { ...feature('bad', 2.3522, 48.8566), assets: { sd: { href: 'javascript:alert(1)' } } }
    expect(parsePanoramax({ features: [bad] }, at)).toBeUndefined()
  })
})

describe('satelliteFor', () => {
  it('uses USGS aerial imagery in the US and Sentinel-2 elsewhere', () => {
    expect(satelliteFor('US', AT).id).toBe('usgs')
    expect(satelliteFor(undefined, AT).id).toBe('usgs')
    expect(satelliteFor('FR', [2.35, 48.85]).id).toBe('eox')
    expect(satelliteFor(undefined, [77.2, 28.6]).id).toBe('eox')
  })
})

describe('parseCommonsNearby', () => {
  const at: [number, number] = [-71.3499, 42.5998]
  const page = (title: string, lat: number, lon: number, url = 'https://upload.wikimedia.org/x/720px-a.jpg') => ({
    title, coordinates: [{ lat, lon }],
    imageinfo: [{ thumburl: url, descriptionurl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(title)}`,
      extmetadata: { Artist: { value: '<a href="//x">Jane</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } }],
  })
  it('takes the closest real photo and labels it with its distance and credit', () => {
    const p = parseCommonsNearby({ query: { pages: {
      1: page('File:Town Common, Chelmsford MA.jpg', 42.6000, -71.3499),
      2: page('File:Chelmsford town map 1890.jpg', 42.5998, -71.3499),
      3: page('File:Chelmsford logo.svg', 42.5998, -71.3499),
      4: page('File:Far away.jpg', 42.61, -71.3499),
    } } }, at)
    expect(p).toMatchObject({ title: 'Town Common, Chelmsford MA', author: 'Jane', license: 'CC BY-SA 4.0' })
    expect(Math.round(p!.meters)).toBe(22)
  })
  it('gives nothing when no photo is close enough or links are unsafe', () => {
    expect(parseCommonsNearby({ query: { pages: { 1: page('File:Far.jpg', 42.61, -71.3499) } } }, at)).toBeUndefined()
    expect(parseCommonsNearby({ query: { pages: { 1: page('File:Bad.jpg', 42.5998, -71.3499, 'javascript:alert(1)') } } }, at)).toBeUndefined()
    expect(parseCommonsNearby({}, at)).toBeUndefined()
  })
})

describe('parseMapillary', () => {
  const at: [number, number] = [-71.318, 42.5866]
  it('takes the nearest picture with its contributor and the CC BY-SA license', () => {
    const p = parseMapillary({ data: [
      { id: '111', thumb_1024_url: 'https://scontent.example/a.jpg', computed_geometry: { coordinates: [-71.3185, 42.5866] }, creator: { username: 'far' } },
      { id: '222', thumb_1024_url: 'https://scontent.example/b.jpg', computed_geometry: { coordinates: [-71.3181, 42.5866] }, captured_at: 1690000000000, creator: { username: 'near' } },
      { id: 'x;y', thumb_1024_url: 'https://scontent.example/c.jpg', computed_geometry: { coordinates: [-71.318, 42.5866] } },
    ] }, at)
    expect(p).toMatchObject({ author: 'near', license: 'CC BY-SA 4.0', source: 'Mapillary', taken: '2023-07-22' })
    expect(p!.page).toContain('pKey=222')
  })
})
