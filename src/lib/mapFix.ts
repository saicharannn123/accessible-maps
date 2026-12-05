import { OSM_API_URL } from '../config'
import type { LngLat } from './types'

// "Something's wrong with this road": the roads on the map are OpenStreetMap's, so the fix belongs
// there, where it reaches every map built on it. A report becomes an OpenStreetMap note at the
// spot (anyone can leave one, no account), which local mappers check and fix; once fixed, the
// change reaches BM Locator with the next map update.

export const MAP_FIX_TYPES = {
  missing: 'Road is missing',
  gone: 'Road isn’t there',
  name: 'Wrong road name',
  oneway: 'Wrong one-way direction',
  turn: 'Wrong turn rule',
  closed: 'Closed for good',
  shape: 'Drawn in the wrong place',
  other: 'Something else',
} as const
export type MapFixType = keyof typeof MAP_FIX_TYPES

export function mapFixText(type: MapFixType, note: string, road?: string): string {
  const lines = [`${MAP_FIX_TYPES[type]}${road ? ` (${road})` : ''}.`]
  if (note.trim()) lines.push(note.trim().slice(0, 500))
  lines.push('Reported from the BM Locator map.')
  return lines.join('\n')
}

/** OpenStreetMap's editor, opened at the spot. */
export const osmEditUrl = ([lng, lat]: LngLat) => `https://www.openstreetmap.org/edit#map=19/${lat.toFixed(6)}/${lng.toFixed(6)}`
export const osmNoteUrl = (id: number) => `https://www.openstreetmap.org/note/${id}`

/** Leaves an anonymous OpenStreetMap note; returns its id. */
export async function sendMapFix(at: LngLat, text: string): Promise<number> {
  const body = new URLSearchParams({ lat: at[1].toFixed(6), lon: at[0].toFixed(6), text })
  const res = await fetch(`${OSM_API_URL}/notes.json`, { method: 'POST', body })
  if (!res.ok) throw new Error(`OpenStreetMap answered ${res.status}`)
  const j = (await res.json()) as { properties?: { id?: unknown } }
  const id = Number(j.properties?.id)
  if (!Number.isFinite(id)) throw new Error('No note id')
  return id
}

/** "Dec 4" (or "Dec 4, 2025" in another year) and how long ago. */
export function dataAgeText(date: Date, now = new Date()): string {
  const days = Math.floor((now.getTime() - date.getTime()) / 86_400_000)
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
  const ago = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
  return `${day} (${ago})`
}
