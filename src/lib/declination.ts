import { GNM, GTNM, HNM, HTNM, WMM_EPOCH, WMM_VALID_UNTIL } from './wmm2025'

// Phone compasses point to MAGNETIC north, but the map is drawn to TRUE north. The gap
// ("declination") is about 12° west in New Jersey, 14° west near Boston and 0° in Mumbai, so a
// raw compass beam pointed visibly off the street you were facing. This works out the gap for any
// place on Earth with the World Magnetic Model (WMM2025, the model phones and GPS units use),
// following NOAA's spherical-harmonic sum (degree 12). Pure and fast: about 0.1 ms a call.

const N = 12
const A = 6378.137 // WGS84 equatorial radius (km)
const B = 6356.7523142 // WGS84 polar radius (km)
const R0 = 6371.2 // geomagnetic reference radius (km)

const root: number[] = Array.from({ length: N + 1 }, (_, n) => (n >= 2 ? Math.sqrt((2 * n - 1) / (2 * n)) : 0))
const roots: [number, number][][] = Array.from({ length: N + 1 }, (_, m) =>
  Array.from({ length: N + 1 }, (_, n): [number, number] =>
    n >= Math.max(m + 1, 2) ? [Math.sqrt((n - 1) * (n - 1) - m * m), 1 / Math.sqrt(n * n - m * m)] : [0, 0]))

/** Year as a decimal, e.g. 1 July 2026 → 2026.5. */
export function decimalYear(d: Date): number {
  const y = d.getUTCFullYear()
  const start = Date.UTC(y, 0, 1), end = Date.UTC(y + 1, 0, 1)
  return y + (d.getTime() - start) / (end - start)
}

/**
 * Magnetic declination in degrees at a place (east positive): add it to a magnetic compass
 * heading to get a true heading. Outside the model's years it still answers, clamped to them.
 */
export function declination(lat: number, lng: number, when: Date = new Date(), altitudeKm = 0): number {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return 0
  const year = Math.min(Math.max(decimalYear(when), WMM_EPOCH), WMM_VALID_UNTIL)
  const t = year - WMM_EPOCH
  const la = Math.max(-89.999, Math.min(89.999, lat)) * Math.PI / 180
  const lo = lng * Math.PI / 180
  const sinLat = Math.sin(la), cosLat = Math.cos(la)
  const h = altitudeKm
  const sr = Math.sqrt(A * A * cosLat * cosLat + B * B * sinLat * sinLat)
  const theta = Math.atan2(cosLat * (h * sr + A * A), sinLat * (h * sr + B * B))
  const r = Math.sqrt(h * h + 2 * h * sr + (A ** 4 - (A ** 4 - B ** 4) * sinLat * sinLat) / (A * A - (A * A - B * B) * sinLat * sinLat))
  const c = Math.cos(theta), s = Math.sin(theta)

  // Schmidt semi-normalised associated Legendre functions and their derivatives.
  const P = Array.from({ length: N + 1 }, () => new Array<number>(N + 1).fill(0))
  const DP = Array.from({ length: N + 1 }, () => new Array<number>(N + 1).fill(0))
  P[0][0] = 1; P[1][1] = s; P[1][0] = c
  DP[1][1] = c; DP[1][0] = -s
  for (let n = 2; n <= N; n++) {
    P[n][n] = P[n - 1][n - 1] * s * root[n]
    DP[n][n] = (DP[n - 1][n - 1] * s + P[n - 1][n - 1] * c) * root[n]
  }
  for (let m = 0; m <= N; m++) {
    for (let n = Math.max(m + 1, 2); n <= N; n++) {
      const [r0, r1] = roots[m][n]
      P[n][m] = (P[n - 1][m] * c * (2 * n - 1) - P[n - 2][m] * r0) * r1
      DP[n][m] = ((DP[n - 1][m] * c - P[n - 1][m] * s) * (2 * n - 1) - DP[n - 2][m] * r0) * r1
    }
  }

  let bR = 0, bTheta = 0, bPhi = 0
  const ratio = R0 / r
  let fn = ratio * ratio
  for (let n = 1; n <= N; n++) {
    let c1 = 0, c2 = 0, c3 = 0
    for (let m = 0; m <= n; m++) {
      const g = GNM[n][m] + t * GTNM[n][m], hh = HNM[n][m] + t * HTNM[n][m]
      const cm = Math.cos(m * lo), sm = Math.sin(m * lo)
      const tmp = g * cm + hh * sm
      c1 += tmp * P[n][m]
      c2 += tmp * DP[n][m]
      c3 += m * (g * sm - hh * cm) * P[n][m]
    }
    fn *= ratio
    bR += (n + 1) * c1 * fn
    bTheta -= c2 * fn
    bPhi += c3 * fn / (s || 1e-8)
  }
  const psi = theta - (Math.PI / 2 - la)
  const x = -bTheta * Math.cos(psi) - bR * Math.sin(psi)
  const y = bPhi
  return x === 0 && y === 0 ? 0 : Math.atan2(y, x) * 180 / Math.PI
}
