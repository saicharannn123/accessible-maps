import { useCallback, useEffect, useRef, useState } from 'react'
import { blendHeading } from './locationFilter'

// Which way the phone is pointing, from its compass, so the dot's beam shows the way you face
// even while standing still (GPS only knows your direction once you move).
// iPhone Safari needs a tap to allow motion & orientation access, and forgets it each visit, so we
// also ask on the first tap anywhere on the page; Android Chrome gives it freely.
// Headings here are MAGNETIC; App.tsx turns them into true headings with declination.ts.

type IOSOrientationEvent = DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number }
type PermissionAPI = { requestPermission?: () => Promise<'granted' | 'denied'> }

function screenAngle(): number {
  const a = typeof screen !== 'undefined' ? screen.orientation?.angle : undefined
  return typeof a === 'number' ? a : Number((window as { orientation?: number }).orientation ?? 0) || 0
}

type OrientationLike = { webkitCompassHeading?: number; webkitCompassAccuracy?: number; absolute?: boolean; alpha: number | null; beta?: number | null; gamma?: number | null }

/**
 * The MAGNETIC compass heading (0 = magnetic north, clockwise) of the way the screen faces, or
 * null if the event has none. Add the local declination (declination.ts) to get a true heading.
 */
export function headingFromEvent(e: OrientationLike, angle = 0): number | null {
  // iPhone: already a tilt-compensated compass heading. A negative accuracy means it needs calibrating.
  if (typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)) {
    if (typeof e.webkitCompassAccuracy === 'number' && e.webkitCompassAccuracy < 0) return null
    return norm(e.webkitCompassHeading + angle)
  }
  // Android/Chrome: only an absolute (earth-referenced) reading is a compass.
  if (!e.absolute || e.alpha == null || !Number.isFinite(e.alpha)) return null
  return tiltCompensated(e.alpha, e.beta ?? 0, e.gamma ?? 0, angle)
}

const norm = (d: number) => ((d % 360) + 360) % 360
const RAD = Math.PI / 180

/**
 * Which way you face, from the phone's full orientation (W3C alpha/beta/gamma), however you hold it.
 * The old "360 − alpha" only works with the phone lying flat: held up in front of you (as people do
 * while walking) it could be off by tens of degrees. We take the screen's "up" edge (right when the
 * phone is flat) plus the direction the back of the phone looks (right when it's held upright),
 * flatten that onto the ground, and read its compass direction.
 */
export function tiltCompensated(alpha: number, beta: number, gamma: number, angle = 0): number | null {
  const cA = Math.cos(alpha * RAD), sA = Math.sin(alpha * RAD)
  const cB = Math.cos(beta * RAD), sB = Math.sin(beta * RAD)
  const cG = Math.cos(gamma * RAD), sG = Math.sin(gamma * RAD)
  // Device axes in east/north/up coordinates (rotation Z-X'-Y'' by alpha, beta, gamma).
  const X = [cA * cG - sA * sB * sG, sA * cG + cA * sB * sG]
  const Y = [-sA * cB, cA * cB]
  const Z = [cA * sG + sA * sB * cG, sA * sG - cA * sB * cG]
  // The screen's up edge: the device's top in portrait, its side in landscape.
  const cS = Math.cos(angle * RAD), sS = Math.sin(angle * RAD)
  const east = cS * Y[0] + sS * X[0] - Z[0]
  const north = cS * Y[1] + sS * X[1] - Z[1]
  if (Math.hypot(east, north) < 0.2) return null // pointing straight up or down: no clear direction
  return norm(Math.atan2(east, north) / RAD)
}

export interface Compass {
  heading: number | null
  /** Ask for compass access (iPhone needs this from a tap). Safe to call repeatedly. */
  request: () => void
}

export function useCompass(): Compass {
  const [heading, setHeading] = useState<number | null>(null)
  const asked = useRef(false)
  const smooth = useRef<number | null>(null)
  const lastSet = useRef({ t: 0, h: -999 })

  // Listen from the start: Android sends readings without asking, and iPhone starts sending them
  // once the visitor allows access through request().
  const request = useCallback(() => {
    if (asked.current || typeof DeviceOrientationEvent === 'undefined') return
    const ask = (DeviceOrientationEvent as unknown as PermissionAPI).requestPermission
    if (typeof ask !== 'function') return
    asked.current = true
    ask.call(DeviceOrientationEvent).catch(() => { asked.current = false })
  }, [])

  // iPhone: Safari only lets a tap ask, and only remembers the answer for this visit. When
  // location was already allowed, nobody taps "Use my location", so the compass never started and
  // the beam only appeared once you walked fast. Ask on the first tap anywhere instead.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') return
    if (typeof (DeviceOrientationEvent as unknown as PermissionAPI).requestPermission !== 'function') return
    const onTap = () => { request(); off() }
    const off = () => { document.removeEventListener('click', onTap, true); document.removeEventListener('touchend', onTap, true) }
    document.addEventListener('click', onTap, true)
    document.addEventListener('touchend', onTap, true)
    return off
  }, [request])

  useEffect(() => {
    if (typeof window === 'undefined') return
    let gotAbsolute = false
    const onEvent = (e: Event) => {
      const ev = e as IOSOrientationEvent
      // Prefer the absolute stream where both exist, but only once it really carries a compass:
      // some browsers send empty absolute events, which used to silence the working stream.
      if (e.type !== 'deviceorientationabsolute' && gotAbsolute) return
      const h = headingFromEvent(ev, screenAngle())
      if (h == null) return
      if (e.type === 'deviceorientationabsolute') gotAbsolute = true
      smooth.current = blendHeading(smooth.current, h)
      // At most ~8 updates a second, and only for a real change, so the map isn't redrawn constantly.
      const now = performance.now()
      const diff = Math.abs(((smooth.current - lastSet.current.h + 540) % 360) - 180)
      if (now - lastSet.current.t < 120 || diff < 1) return
      lastSet.current = { t: now, h: smooth.current }
      setHeading(Math.round(smooth.current))
    }
    window.addEventListener('deviceorientationabsolute', onEvent)
    window.addEventListener('deviceorientation', onEvent)
    return () => {
      window.removeEventListener('deviceorientationabsolute', onEvent)
      window.removeEventListener('deviceorientation', onEvent)
    }
  }, [])

  return { heading, request }
}
