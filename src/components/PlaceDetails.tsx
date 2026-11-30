import { useEffect, useRef, useState, type ReactNode } from 'react'
import * as maplibregl from 'maplibre-gl'
import { loadBaseStyle } from './MapView'
import type { MapStyleId } from '../config'
import { postalCodeName } from '../lib/address'
import type { DetailTarget, PlaceFacts } from '../lib/details'
import { mapillaryLink, satelliteFor, satelliteStyle, type SatelliteSource } from '../lib/imagery'
import { openStatus } from '../lib/hours'
import type { Wheelchair } from '../lib/places'
import { safeWebUrl, telHref } from '../lib/safeUrl'
import type { LngLat } from '../lib/types'

const ACCESS_LINE: Record<Wheelchair, string> = {
  yes: '♿ Wheelchair accessible',
  limited: '♿ Partly wheelchair accessible',
  no: 'Not wheelchair accessible',
  unknown: 'Accessibility unknown',
}

interface Props {
  target: DetailTarget
  /** Null while the lookup for this target is still running. */
  facts: PlaceFacts | null
  mapLook: MapStyleId
  now: Date
  /** e.g. "Selected place" or "Related place". */
  kicker?: string
  /** A small line above the card, e.g. "← All results". */
  back?: ReactNode
  onClose?: () => void
  onDirections: () => void
  onShowOnMap: () => void
  save: ReactNode
  /** Extra links under the details (related places, edit on OpenStreetMap). */
  footer?: ReactNode
}

const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url } }

type MediaMode = 'photo' | 'street' | 'nearby' | 'map' | 'satellite'
const MODE_LABEL: Record<MediaMode, string> = { photo: 'Photo', street: 'Street-level', nearby: 'Nearby photo', map: 'Map', satellite: 'Satellite' }
const HOW: Record<string, string> = {
  'same address': 'listed at this address',
  'inside the building': 'inside this building',
  'around the building': 'this building is part of it',
}

/** The details card for one selected place: imagery (photo, map, satellite, street-level), overview, details and actions. */
export function PlaceDetails({ target, facts, mapLook, now, kicker = 'Selected place', back, onClose, onDirections, onShowOnMap, save, footer }: Props) {
  const loading = facts == null
  const [failed, setFailed] = useState<string[]>([])
  const ok = <T extends { src: string }>(p: T | undefined) => (p && !failed.includes(p.src) ? p : undefined)
  const setFailedSrc = (src: string) => setFailed((f) => [...f, src])
  const [picked, setPicked] = useState<MediaMode | null>(null)
  const photo = ok(facts?.photo)
  const street = ok(facts?.streetPhoto)
  const near = ok(facts?.nearbyPhoto)
  const property = facts?.property
  const kind = property?.kind ?? facts?.kind ?? target.kind
  const streetLine = facts?.street ?? target.street
  const area = facts?.area ?? target.area
  const oneLine = !streetLine && !area ? target.address : undefined
  const postcode = facts?.postcode ?? target.postcode
  const country = facts?.country ?? target.country
  const hours = facts?.hours ?? target.hours
  const status = openStatus(hours, now)
  const website = facts?.website ?? safeWebUrl(target.website)
  const phone = facts?.phone ?? target.phone
  const wc: Wheelchair = facts?.wheelchair ?? target.wheelchair ?? 'unknown'
  const isAddress = !property && (facts?.kind === 'Address' || facts?.kind === 'Apartment building' || kind === 'Address' || (!kind && !!streetLine && target.name === streetLine))
  // A confirmed property at an address takes the title; the street address goes underneath.
  const showName = property?.name ?? target.name
  const sat = satelliteFor(country, target.coords)

  // The best picture first: the place's own photo, then street-level, then a photo taken nearby, then the map.
  const modes: MediaMode[] = [...(photo ? ['photo' as const] : []), ...(street ? ['street' as const] : []), ...(near ? ['nearby' as const] : []), 'map', 'satellite']
  const mode: MediaMode = picked && modes.includes(picked) ? picked : modes[0]

  return (
    <article className="place-card details-card" aria-busy={loading} aria-labelledby="details-title">
      {back && <div className="details-back">{back}</div>}
      <div className="details-media">
        {loading && mode !== 'satellite' ? (
          <div className="details-photo skeleton" role="status" aria-label="Loading place details" />
        ) : mode === 'photo' && photo ? (
          <figure className="details-figure">
            <img key={photo.src} className="details-photo" src={photo.src} alt={`Photo of ${showName}`} referrerPolicy="no-referrer"
              onError={() => setFailedSrc(photo.src)} />
            <figcaption className="media-credit on-photo">
              Photo: <a href={photo.page} target="_blank" rel="noreferrer">{photo.author}</a>
              {photo.license && <> · {photo.licenseUrl ? <a href={photo.licenseUrl} target="_blank" rel="noreferrer">{photo.license}</a> : photo.license}</>}
              {' '}· Wikimedia Commons
            </figcaption>
          </figure>
        ) : mode === 'street' && street ? (
          <figure className="details-figure">
            <img key={street.src} className="details-photo" src={street.src} alt={`Street-level photo about ${Math.round(street.meters)} m from ${showName}`} referrerPolicy="no-referrer"
              onError={() => setFailedSrc(street.src)} />
            <span className="media-badge">Street-level · {Math.round(street.meters)} m away{street.taken ? ` · ${street.taken.slice(0, 4)}` : ''}</span>
            <figcaption className="media-credit on-photo">
              Photo: <a href={street.page} target="_blank" rel="noreferrer">{street.author}</a>
              {street.license && <> · {street.licenseUrl ? <a href={street.licenseUrl} target="_blank" rel="noreferrer">{street.license}</a> : street.license}</>}
              {' '}· {street.source ?? 'Panoramax'}
            </figcaption>
          </figure>
        ) : mode === 'nearby' && near ? (
          <figure className="details-figure">
            <img key={near.src} className="details-photo" src={near.src} alt={`Photo taken about ${Math.round(near.meters)} m from ${showName}: ${near.title}`} referrerPolicy="no-referrer"
              onError={() => setFailedSrc(near.src)} />
            <span className="media-badge">Nearby photo · {Math.round(near.meters)} m away</span>
            <figcaption className="media-credit on-photo">
              <a href={near.page} target="_blank" rel="noreferrer">{near.title}</a> by {near.author}
              {near.license && <> · {near.licenseUrl ? <a href={near.licenseUrl} target="_blank" rel="noreferrer">{near.license}</a> : near.license}</>}
              {' '}· Wikimedia Commons
            </figcaption>
          </figure>
        ) : (
          <div className="details-nophoto">
            {mode === 'satellite'
              ? <MiniMap key="sat" at={target.coords} look={mapLook} satellite={sat} />
              : <MiniMap key="map" at={target.coords} look={mapLook} />}
            {mode === 'map' && !photo && !street && !near && <span className="media-badge">No photo yet</span>}
            {mode === 'satellite' && <span className="media-badge">{sat.label}{sat.detail === 'low' ? ' · low detail' : ''}</span>}
            <span className="media-credit on-map">
              {mode === 'satellite'
                ? <a href={sat.creditUrl} target="_blank" rel="noreferrer">{sat.credit}</a>
                : <><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a> · <a href="https://openmaptiles.org/" target="_blank" rel="noreferrer">© OpenMapTiles</a> · <a href="https://openfreemap.org/" target="_blank" rel="noreferrer">OpenFreeMap</a></>}
            </span>
          </div>
        )}
        {onClose && <button type="button" className="pin-close" aria-label="Clear the selected place" onClick={onClose}>✕</button>}
      </div>
      <div className="media-modes" role="group" aria-label="Picture of this place">
        {modes.map((m) => (
          <button key={m} type="button" aria-pressed={m === mode} className={m === mode ? 'active' : ''} onClick={() => setPicked(m)}>{MODE_LABEL[m]}</button>
        ))}
      </div>

      <div className="details-head">
        <span className="selected-kicker">{kicker}</span>
        <h2 id="details-title">{target.icon && !property ? <span aria-hidden="true">{target.icon} </span> : null}{showName}</h2>
        {kind && <span className="details-kind">{kind}</span>}

        <div className="details-address">
          {property && <p>{target.name}</p>}
          {streetLine && streetLine !== showName && streetLine !== target.name && <p>{streetLine}</p>}
          {area && <p>{area}</p>}
          {oneLine && <p>{oneLine}</p>}
          {!streetLine && !area && !oneLine && !loading && <p className="muted small">No street address listed</p>}
          {postcode && showName !== postcode && (
            <p className="postal-line"><span aria-hidden="true">📮 </span>{postalCodeName(country)} <strong>{postcode}</strong>
              {facts?.postcodeCheck && <span className="muted small"> · checked with US Census address ranges</span>}
            </p>
          )}
          {facts?.postcodeCheck?.guessed && (
            <p className="muted small zip-note">Search data guessed {facts.postcodeCheck.guessed}{facts.postcodeCheck.guessedTown ? ` (a ${facts.postcodeCheck.guessedTown} ZIP code)` : ''}; the Census range for this house number says {facts.postcodeCheck.postcode}.</p>
          )}
        </div>

      </div>
      {/* Its own row in the card (not inside the head), so on phones it can stay pinned to the bottom of the sheet. */}
      <div className="actions details-actions">
        <button type="button" className="primary" onClick={onDirections}>Directions</button>
        {save}
      </div>

      <div className="details-body">
        {property && (
          <p className="small property-line">
            <span aria-hidden="true">✔ </span>Confirmed in OpenStreetMap: {HOW[property.how] ?? property.how}.{' '}
            <a href={`https://www.openstreetmap.org/${property.osm}`} target="_blank" rel="noreferrer">See the map record</a>
          </p>
        )}
        {!loading && isAddress && ((facts.buildings ?? 0) > 1 || (facts.units ?? 0) > 2) && (
          <p className="small muted">
            {(facts.buildings ?? 0) > 1 ? `${facts.buildings} buildings share this address` : 'One building at this address'}
            {(facts.units ?? 0) > 2 ? ` · ${facts.units} units listed` : ''}. No property name is mapped here yet.
          </p>
        )}

        {loading ? (
          <div className="details-lines" aria-hidden="true"><span className="skeleton line" /><span className="skeleton line short" /></div>
        ) : facts.about ? (
          <p className="details-about">
            {facts.about.text}{' '}
            <span className="about-source">
              Source: {facts.about.url ? <a href={facts.about.url} target="_blank" rel="noreferrer">{facts.about.source}</a> : facts.about.source}
            </span>
          </p>
        ) : isAddress ? (
          <p className="muted small">No public place information is listed for this address. Nearby places are under Related places.</p>
        ) : null}

        <dl className="details-facts">
          <div>
            <dt><span aria-hidden="true">🕒</span> Hours</dt>
            <dd>
              {status ? <><b className={status.open ? 'is-open' : 'is-closed'}>{status.open ? 'Open' : 'Closed'}</b>{status.detail !== 'Closed' && <> · {status.detail}</>}</> : null}
              {hours ? <span className="muted small hours-raw">{hours}</span> : loading ? <span className="skeleton line short" /> : <span className="muted">Not listed</span>}
            </dd>
          </div>
          {(website || loading) && (
            <div>
              <dt><span aria-hidden="true">🌐</span> Website</dt>
              <dd>{website ? <a href={website} target="_blank" rel="noreferrer">{host(website)}</a> : <span className="skeleton line short" />}</dd>
            </div>
          )}
          {phone && telHref(phone) && (
            <div>
              <dt><span aria-hidden="true">📞</span> Phone</dt>
              <dd><a href={telHref(phone)}>{phone}</a></dd>
            </div>
          )}
          <div>
            <dt><span aria-hidden="true">♿</span> Access</dt>
            <dd>
              {loading && !target.wheelchair ? <span className="skeleton line short" /> : <>
                <span className={`wc wc-${wc}`}>{ACCESS_LINE[wc]}</span>
                {wc === 'unknown' && <span className="muted small"> · not yet verified</span>}
                {facts?.wheelchairNote && <span className="muted small access-note">{facts.wheelchairNote}</span>}
                {facts?.toiletsWheelchair === 'yes' && <span className="muted small access-note">Accessible restroom</span>}
              </>}
            </dd>
          </div>
        </dl>

        <button type="button" className="secondary show-on-map" onClick={onShowOnMap}>Show on map</button>
        {facts?.partial && <p className="muted small">Some details couldn't be loaded right now.</p>}
        {!loading && !street && (
          <a className="small" href={mapillaryLink(target.coords)} target="_blank" rel="noreferrer">Look for street-level photos on Mapillary ↗</a>
        )}
        <p className="muted small details-coords">{target.coords[1].toFixed(5)}, {target.coords[0].toFixed(5)}</p>
        {footer}
      </div>
    </article>
  )
}

/** A small, still map centered on the pin, for places without a confirmed photo. */
function MiniMap({ at, look, satellite }: { at: LngLat; look: MapStyleId; satellite?: SatelliteSource }) {
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<maplibregl.Map | null>(null)
  const marker = useRef<maplibregl.Marker | null>(null)
  const atRef = useRef(at)
  atRef.current = at

  useEffect(() => {
    let gone = false
    const styleP: Promise<maplibregl.StyleSpecification | string> = satellite ? Promise.resolve(satelliteStyle(satellite)) : loadBaseStyle(look)
    styleP.then((style) => {
      if (gone || !box.current) return
      try {
        // The card shows its own credit line under the preview, so MapLibre's box can't cover the
        // badge or the close button (it used to inherit the big map's offsets).
        const m = new maplibregl.Map({
          container: box.current, style, center: atRef.current, zoom: satellite?.zoom ?? 16, interactive: false,
          attributionControl: false,
        })
        const el = document.createElement('div')
        el.className = 'mini-pin'
        marker.current = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(atRef.current).addTo(m)
        map.current = m
        // The card may still be settling its size when the map starts.
        m.once('load', () => { m.resize(); m.jumpTo({ center: atRef.current }) })
      } catch {
        // No WebGL: the badge alone still says there's no photo.
      }
    })
    return () => { gone = true; map.current?.remove(); map.current = null; marker.current = null }
  }, [look, satellite])

  const [lng, lat] = at
  useEffect(() => {
    map.current?.jumpTo({ center: [lng, lat] })
    marker.current?.setLngLat([lng, lat])
  }, [lng, lat])

  return <div ref={box} className="mini-map" role="img" aria-label="Map preview of the selected spot" />
}
