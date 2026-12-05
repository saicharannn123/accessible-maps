import { afterEach, describe, expect, it, vi } from 'vitest'
import { dataAgeText, mapFixText, osmEditUrl, sendMapFix } from '../mapFix'
import { dateFromTileUrl } from '../ownTiles'

afterEach(() => vi.unstubAllGlobals())

describe('map mistakes', () => {
  it('writes a short note', () => {
    expect(mapFixText('oneway', '  Goes north  ')).toBe('Wrong one-way direction.\nGoes north\nReported from the BM Locator map.')
    expect(mapFixText('missing', '', 'Elm St')).toBe('Road is missing (Elm St).\nReported from the BM Locator map.')
  })

  it('opens the editor at the spot', () => {
    expect(osmEditUrl([-74.3151, 40.7871])).toBe('https://www.openstreetmap.org/edit#map=19/40.787100/-74.315100')
  })

  it('posts an OpenStreetMap note and returns its id', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ properties: { id: 4321 } })))
    vi.stubGlobal('fetch', fetch)
    expect(await sendMapFix([-74.3, 40.8], 'x')).toBe(4321)
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.openstreetmap.org/api/0.6/notes.json')
    expect(String(init.body)).toBe('lat=40.800000&lon=-74.300000&text=x')
  })

  it('reports a failed send', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 503 })))
    await expect(sendMapFix([0, 0], 'x')).rejects.toThrow('503')
  })

  it('reads how fresh the data is', () => {
    expect(dateFromTileUrl('https://tiles.openfreemap.org/planet/20261122_124456_pt/{z}/{x}/{y}.pbf')?.toISOString()).toBe('2026-11-22T12:44:56.000Z')
    expect(dateFromTileUrl('https://x/{z}/{x}/{y}.pbf')).toBeNull()
    expect(dataAgeText(new Date('2026-12-04T21:21:30Z'), new Date('2026-12-05T22:00:00Z'))).toMatch(/Dec 4 \(yesterday\)/)
    expect(dataAgeText(new Date('2026-11-22T12:00:00Z'), new Date('2026-12-05T22:00:00Z'))).toMatch(/13 days ago/)
  })
})
