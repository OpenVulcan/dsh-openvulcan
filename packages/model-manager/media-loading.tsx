import { useEffect, useState } from 'react'
import { mediaSteps, type MediaStep } from '../model-catalog/media-stream.ts'
import type { Translate } from './locales.ts'

export function MediaLoading({ t, step }: { t: Translate; step: MediaStep | 'mediaLoadWeb' | 'mediaLoadVoice' | 'mediaLoadSettings' }) {
  const [start] = useState(() => performance.now())
  const [seconds, elapsed] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => elapsed((performance.now() - start) / 1000), 200)
    return () => clearInterval(timer)
  }, [start])
  const index = mediaSteps.findIndex(id => id === step)
  return <div className="ov-media-loading" data-media-step={step}>
    <div className="ov-media-status">
      <strong role="status">{t(step)}</strong>
      <span>{index >= 0 && (index + 1) + ' / ' + mediaSteps.length + ' · '}{seconds.toFixed(1)} s</span>
    </div>
    <div className="ov-media-track" aria-hidden="true">
      {(index < 0 ? [step] : mediaSteps).map((id, i) =>
        <span key={id} data-state={id === step ? 'active' : i < index ? 'done' : 'pending'} />)}
    </div>
  </div>
}
