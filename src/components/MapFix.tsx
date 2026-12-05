import { useEffect, useState } from 'react'
import { dataAgeText, MAP_FIX_TYPES, mapFixText, osmEditUrl, osmNoteUrl, sendMapFix, type MapFixType } from '../lib/mapFix'
import { roadDataInfo, type RoadDataInfo } from '../lib/ownTiles'
import type { LngLat } from '../lib/types'

/** Report tab → "Map mistake": how fresh the roads here are, and a way to get a wrong road fixed. */
export function MapFixForm({ spot, center, onUseCenter }: { spot: LngLat | null; center: LngLat; onUseCenter: () => void }) {
  const [info, setInfo] = useState<RoadDataInfo | null>(null)
  const [type, setType] = useState<MapFixType | null>(null)
  const [note, setNote] = useState('')
  const [state, setState] = useState<{ status: 'idle' | 'sending' | 'error' } | { status: 'sent'; id: number }>({ status: 'idle' })
  const where = spot ?? center
  const lng = Math.round(where[0] * 20) / 20, lat = Math.round(where[1] * 20) / 20

  useEffect(() => {
    let live = true
    roadDataInfo([lng, lat]).then((i) => { if (live) setInfo(i) }, () => { if (live) setInfo(null) })
    return () => { live = false }
  }, [lng, lat])

  const send = async () => {
    if (!spot || !type) return
    setState({ status: 'sending' })
    try {
      const id = await sendMapFix(spot, mapFixText(type, note))
      setState({ status: 'sent', id })
      setType(null); setNote('')
    } catch {
      setState({ status: 'error' })
    }
  }

  return (
    <section className="map-fix">
      <p>Roads on this map come from <a href="https://www.openstreetmap.org/" target="_blank" rel="noreferrer">OpenStreetMap</a>, the free map anyone can fix. Tell local mappers what’s wrong and it gets fixed for everyone.</p>
      <p className="map-fix-age small" data-source={info?.source}>
        {info?.date
          ? <>Roads here updated <strong>{dataAgeText(info.date)}</strong>. {info.source === 'own'
            ? 'This area is rebuilt every day, so a fix shows up by tomorrow.'
            : 'This area’s map is refreshed about once a week, so a fix shows up within a week or two.'}</>
          : 'Checking how fresh the roads here are…'}
      </p>
      <p className={spot ? 'ok' : 'muted'}>{spot ? 'Spot set. Tap the map again to move it.' : 'Tap the map where the road is wrong.'}
        {!spot && <> <button type="button" className="link" onClick={onUseCenter}>Use the middle of the map</button></>}</p>
      <div className="chips" role="radiogroup" aria-label="What’s wrong">
        {(Object.keys(MAP_FIX_TYPES) as MapFixType[]).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={type === k} className={type === k ? 'active' : ''} onClick={() => setType(k)}>{MAP_FIX_TYPES[k]}</button>
        ))}
      </div>
      <label className="field">
        <span>Details (optional)</span>
        <input value={note} maxLength={300} placeholder="e.g. Elm St is one-way going north, not south" onChange={(e) => setNote(e.target.value)} />
      </label>
      <button type="button" className="primary" disabled={!spot || !type || state.status === 'sending'} onClick={send}>
        {state.status === 'sending' ? 'Sending…' : 'Send to OpenStreetMap'}
      </button>
      {state.status === 'sent' && <p className="ok small" ref={(el) => el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })}>Thanks! Your note is on OpenStreetMap: <a href={osmNoteUrl(state.id)} target="_blank" rel="noreferrer">see note #{state.id}</a>.</p>}
      {state.status === 'error' && <p className="warn small">Couldn’t reach OpenStreetMap. Try again, or fix it there yourself.</p>}
      <p className="muted small">Notes are public and anonymous: don’t include personal details. Know how to fix it? <a href={osmEditUrl(where)} target="_blank" rel="noreferrer">Edit the map on OpenStreetMap</a>.</p>
    </section>
  )
}
