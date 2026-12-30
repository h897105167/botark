import { useEffect, useRef, useState } from 'react'
import { useMuseMotion } from '@/store/museMotion'
import { useBotStore } from '@/store/botStore'

export function MusePortrait({ id, poster, working, className }: {
  id: string; poster: string; working?: boolean; className: string
}) {
  const entry = useMuseMotion(s => s.entries.get(id))
  const enabled = useBotStore(s => s.bots.some(b => b.id === id && b.avatarMode === 'muse' && b.activeAccountId === entry?.accountId))
  const clips = enabled && entry?.poster === poster ? entry.clips : undefined
  const [failed, setFailed] = useState<string>()
  const preferred = working && clips?.working ? clips.working : clips?.idle
  const src = preferred === failed ? clips?.idle === failed ? undefined : clips?.idle : preferred
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const video = ref.current
    if (!video || !src) return
    let visible = true
    const update = () => {
      if (document.hidden || !visible) video.pause()
      else void video.play().catch(() => {})
    }
    const observer = new IntersectionObserver(([item]) => {
      visible = !!item?.isIntersecting
      update()
    })
    observer.observe(video)
    document.addEventListener('visibilitychange', update)
    update()
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', update)
      video.pause()
    }
  }, [src])
  if (!src) return <img src={poster} alt="" aria-hidden draggable={false} className={className} />
  return <video ref={ref} muted loop playsInline disablePictureInPicture aria-hidden
    poster={poster} src={src} onError={() => setFailed(src)} className={className} />
}
