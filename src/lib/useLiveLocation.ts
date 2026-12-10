import { useCallback, useEffect, useRef, useState } from 'react'
import { smoothFix, withMotion, STALE_AFTER_S, type SmoothedLocation } from './locationFilter'
import type { LocationFix } from './speed'
import type { LngLat } from './types'

/**
 * - checking:    working out whether the site already has permission
 * - prompt:      the visitor hasn't decided yet; we show our own "turn on location" card first
 * - asking:      the browser's permission prompt is showing, or we're waiting for the first fix
 * - live:        following the visitor's position
 * - denied:      the visitor or the browser blocked location for this site
 * - unavailable: allowed, but the device couldn't work out where it is
 * - unsupported: this browser (or an in-app browser, or a non-https page) can't share location
 */
export type LocationStatus = 'checking' | 'prompt' | 'asking' | 'live' | 'denied' | 'unavailable' | 'unsupported'

export interface LiveLocation {
  status: LocationStatus
  /** Where to draw you: the steadied position (see locationFilter.ts), not the latest raw reading. */
  position: LngLat | null
  /** Honest accuracy radius in meters for that position. */
  accuracy: number | null
  /** True when no new reading has arrived for a while (the dot shows where you were). */
  stale: boolean
  /** The latest raw reading, with speed, heading and when it was taken (null until the first). */
  fix: LocationFix | null
  /** The latest reading with speed/direction filled in from the one before when the device sent none. */
  course: LocationFix | null
  /** Ask the browser for location and start following it. Call from a click. */
  start: () => void
  /** Hide our "turn on location" card without asking. */
  dismiss: () => void
}

/**
 * For testing and demos: `?at=42.2626,-71.8023` pretends the visitor is at that spot
 * (latitude,longitude), so any place can be checked from any computer.
 */
function simulatedPosition(): LngLat | null {
  if (typeof window === 'undefined') return null
  const at = new URLSearchParams(window.location.search).get('at')
  const m = at?.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/)
  if (!m) return null
  const lat = Number(m[1]), lng = Number(m[2])
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lng, lat] : null
}

// maximumAge 0: never accept a cached reading, which can be minutes old and far from you.
const WATCH_OPTIONS: PositionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }

export function useLiveLocation(): LiveLocation {
  const [simulated] = useState(simulatedPosition)
  const real = useRealLocation(simulated == null)
  if (simulated) return { status: 'live', position: simulated, accuracy: 20, stale: false, fix: null, course: null, start: () => {}, dismiss: () => {} }
  return real
}

function useRealLocation(enabled: boolean): LiveLocation {
  const supported = typeof navigator !== 'undefined' && 'geolocation' in navigator && window.isSecureContext
  const [status, setStatus] = useState<LocationStatus>(supported ? 'checking' : 'unsupported')
  const [smoothed, setSmoothed] = useState<SmoothedLocation | null>(null)
  const [fix, setFix] = useState<LocationFix | null>(null)
  const [course, setCourse] = useState<LocationFix | null>(null)
  const [stale, setStale] = useState(false)
  const watchId = useRef<number | null>(null)
  const lastArrived = useRef(0)
  const lastRaw = useRef<LocationFix | null>(null)

  const start = useCallback(() => {
    if (!supported) { setStatus('unsupported'); return }
    if (watchId.current != null) navigator.geolocation.clearWatch(watchId.current)
    setStatus((s) => (s === 'live' ? s : 'asking'))
    watchId.current = navigator.geolocation.watchPosition(
      (pos) => {
        const c = pos.coords
        if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) return
        // A reading stamped in the future (clock skew) counts from when it arrived.
        const raw: LocationFix = { lng: c.longitude, lat: c.latitude, accuracy: c.accuracy,
          // iPhone reports -1 (and Chrome NaN) when it doesn't know.
          speed: c.speed != null && Number.isFinite(c.speed) && c.speed >= 0 ? c.speed : null,
          heading: c.heading != null && Number.isFinite(c.heading) && c.heading >= 0 ? c.heading : null,
          at: Math.min(pos.timestamp || Date.now(), Date.now()) }
        lastArrived.current = Date.now()
        setFix(raw)
        // The filter gets speed/direction worked out from the last reading when the device sends none.
        const moving = withMotion(lastRaw.current, raw)
        lastRaw.current = raw
        setCourse(moving)
        setSmoothed((s) => smoothFix(s, moving))
        setStale(false)
        setStatus('live')
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setStatus('denied')
          if (watchId.current != null) navigator.geolocation.clearWatch(watchId.current)
          watchId.current = null
        } else {
          // Timeouts and "position unavailable" can clear up on their own; keep watching.
          setStatus((s) => (s === 'live' ? s : 'unavailable'))
        }
      },
      WATCH_OPTIONS,
    )
  }, [supported])

  // Out-of-date check, and a restart when the page comes back to the front: phones pause
  // location while the browser is in the background, and the watch sometimes never resumes.
  useEffect(() => {
    if (!enabled || status !== 'live') return
    const check = () => setStale(Date.now() - lastArrived.current > STALE_AFTER_S * 1000)
    const id = window.setInterval(check, 5000)
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      check()
      if (Date.now() - lastArrived.current > 10_000) start()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', onVisible) }
  }, [enabled, status, start])

  const dismiss = useCallback(() => setStatus((s) => (s === 'prompt' ? 'unavailable' : s)), [])

  // On open: if the visitor already allowed location, start following right away.
  // If they haven't decided, show our card so they know why we ask. If blocked, say how to fix it.
  useEffect(() => {
    if (!supported || !enabled) return
    let perm: PermissionStatus | null = null
    let cancelled = false
    const onChange = () => {
      if (!perm) return
      if (perm.state === 'granted') start()
      else if (perm.state === 'denied') setStatus('denied')
    }
    const decide = (state: PermissionState | 'unknown') => {
      if (cancelled) return
      if (state === 'granted') start()
      else if (state === 'denied') setStatus('denied')
      else setStatus('prompt')
    }
    if (navigator.permissions?.query) {
      navigator.permissions.query({ name: 'geolocation' })
        .then((p) => { perm = p; p.addEventListener('change', onChange); decide(p.state) })
        .catch(() => decide('unknown'))
    } else {
      queueMicrotask(() => decide('unknown'))
    }
    return () => {
      cancelled = true
      perm?.removeEventListener('change', onChange)
      if (watchId.current != null) navigator.geolocation.clearWatch(watchId.current)
      watchId.current = null
    }
  }, [supported, enabled, start])

  const position = smoothed?.at ?? null
  const accuracy = smoothed ? Math.round(smoothed.accuracy) : null
  return { status, position, accuracy, stale, fix, course, start, dismiss }
}

/** Plain-language steps to turn location back on, for the visitor's browser and device. */
export function locationHelp(): { browser: string; device: string } {
  const ua = navigator.userAgent
  const iOS = /iPhone|iPad|iPod/.test(ua)
  const android = /Android/.test(ua)
  const mac = /Macintosh/.test(ua) && !iOS
  const windows = /Windows/.test(ua)
  const safari = /Safari/.test(ua) && !/Chrome|Chromium|Edg|CriOS|FxiOS/.test(ua)

  let browser = 'Click the icon at the left of the address bar (a lock or sliders), set Location to Allow, then reload the page.'
  if (iOS) browser = 'Tap "aA" (Safari) or the ⋯ menu in the address bar, open Website Settings, set Location to Allow, then reload.'
  else if (safari) browser = 'In Safari choose Settings, then Websites, then Location, set this site to Allow, then reload.'

  let device = ''
  if (windows) device = 'If that doesn\'t help, open Windows Settings > Privacy & security > Location and turn on location for your browser.'
  else if (mac) device = 'If that doesn\'t help, open System Settings > Privacy & Security > Location Services and turn it on for your browser.'
  else if (iOS) device = 'If that doesn\'t help, open Settings > Privacy & Security > Location Services and turn it on for your browser.'
  else if (android) device = 'If that doesn\'t help, pull down the quick settings and turn on Location.'
  return { browser, device }
}
