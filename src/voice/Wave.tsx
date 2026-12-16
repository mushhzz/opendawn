import { useEffect, useState } from 'react'
import type { Meter } from './audio.ts'

export function Wave({ meter, small }: { meter: Meter; small?: boolean }) {
  const [levels, setLevels] = useState<number[]>(Array(small ? 9 : 35).fill(0))
  useEffect(() => {
    setLevels((history) => [...history.slice(1), meter.level])
  }, [meter])
  return (
    <span className="dv-wave" aria-hidden="true">
      {levels.map((level, index) => (
        <i key={index} style={{ height: 3 + level * (small ? 16 : 34) }} />
      ))}
    </span>
  )
}

export function elapsed(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
