import type { RouteStep } from '../lib/types'

// Lane guidance under the next-turn banner: one box per lane, left to right, with the lane's
// painted arrows. The lanes you can take for the next maneuver are bright, the others dimmed.

const ANGLE: Record<string, number> = {
  straight: 0, none: 0, 'slight right': 45, right: 90, 'sharp right': 135,
  'slight left': -45, left: -90, 'sharp left': -135, merge_to_left: -30, merge_to_right: 30,
}

function Arrow({ dir }: { dir: string }) {
  if (dir === 'uturn') {
    return <path d="M15 26V11a5 5 0 0 0-10 0v6m-3.5-3.5L5 17l3.5-3.5" />
  }
  const a = ((ANGLE[dir] ?? 0) * Math.PI) / 180
  if (a === 0) return <path d="M12 26V4m-4.5 4.5L12 4l4.5 4.5" />
  const ex = 12 + Math.sin(a) * 9, ey = 14 - Math.cos(a) * 9
  // Arrow head: two short strokes back from the tip, 40° either side of the way it points.
  const head = (d: number) => {
    const b = a + Math.PI + d
    return `${(ex + Math.sin(b) * 5).toFixed(1)} ${(ey - Math.cos(b) * 5).toFixed(1)}`
  }
  return <path d={`M12 26V14L${ex.toFixed(1)} ${ey.toFixed(1)}M${head(0.7)}L${ex.toFixed(1)} ${ey.toFixed(1)}L${head(-0.7)}`} />
}

export function LaneGuide({ lanes }: { lanes: NonNullable<RouteStep['lanes']> }) {
  const use = lanes.filter((l) => l.use).length
  return (
    <div className="nav-lanes" role="img" aria-label={`Lanes: use ${use} of ${lanes.length}`}>
      {lanes.map((l, i) => (
        <span key={i} className={`nav-lane${l.use ? ' use' : ''}`}>
          <svg viewBox="0 0 24 30" width="22" height="27" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
            {l.dirs.map((d) => <Arrow key={d} dir={d} />)}
          </svg>
        </span>
      ))}
    </div>
  )
}
