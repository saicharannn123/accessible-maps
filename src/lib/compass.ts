import { useCallback, useEffect, useRef, useState } from 'react'
import { blendHeading } from './locationFilter'

// Which way the phone is pointing, from its compass, so the dot's beam shows the way you face
// even while standing still (GPS only knows your direction once you move).
// iPhone Safari needs a tap to allow motion & orientation access; Android Chrome gives it freely.

type IOSOrientationEvent = DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number }
type PermissionAPI = { requestPermission?: () => Promise<'granted' | 'denied'> }

function screenAngle(): number {
  const a = typeof screen !== 'undefined' ? screen.orientation?.angle : undefined
  return typeof a === 'number' ? a : Number((window as { orientation?: number }).orientation ?? 0) || 0
}

/** The compass heading (0 = north, clockwise) in an orientation event, or null if it has none. */
export function headingFromEvent(e: { webkitCompassHeading?: number; webkitCompassAccuracy?: number; absolute?: boolean; alpha: number | null }, angle = 0): number | null {
  // iPhone: already a compass heading. A negative accuracy means the compass needs calibrating.
  if (typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)) {
    if (typeof e.webkitCompassAccuracy === 'number' && e.webkitCompassAccuracy < 0) return null
    return (((e.webkitCompassHeading + angle) % 360) + 360) % 360
  }
  // Android/Chrome: alpha counts counter-clockwise from north, only meaningful when absolute.
  if (e.absolute && e.alpha != null && Number.isFinite(e.alpha)) return (((360 - e.alpha + angle) % 360) + 360) % 360
  return null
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

  useEffect(() => {
    if (typeof window === 'undefined') return
    let gotAbsolute = false
    const onEvent = (e: Event) => {
      const ev = e as IOSOrientationEvent
      if (e.type === 'deviceorientationabsolute') gotAbsolute = true
      else if (gotAbsolute) return // prefer the absolute stream where both exist
      const h = headingFromEvent(ev, screenAngle())
      if (h == null) return
      smooth.current = blendHeading(smooth.current, h)
      // At most ~8 updates a second, and only for a real change, so the map isn't redrawn constantly.
      const now = performance.now()
      const diff = Math.abs(((smooth.current - lastSet.current.h + 540) % 360) - 180)
      if (now - lastSet.current.t < 120 || diff < 2) return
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
