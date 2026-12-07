'use client'

import { type ReactElement, type ReactNode, useEffect, useRef, useState } from 'react'

import { DEFAULT_LOCALE, getDictionary, type SupportedLocale } from '@/i18n'

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

export interface HeroBackgroundVideoProps {
  /** Decorative layers drawn over the video inside the same `aria-hidden` media layer. */
  children?: ReactNode
  controlClassName: string
  layerClassName: string
  locale?: SupportedLocale
  /** The hero background image, when the page has one, shown until the video plays. */
  poster?: string | undefined
  src: string
  videoClassName: string
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(REDUCED_MOTION_QUERY).matches
}

function startPlayback(video: HTMLVideoElement): void {
  // Muted playback is what browsers allow without a gesture; React sets `muted` as a property only.
  video.muted = true
  video.play().catch(() => {
    // Playback refused (for example a data-saver policy): the poster or first frame stays shown.
  })
}

/**
 * Home hero background video (audit C-10, WCAG 2.2.2 "Pause, Stop, Hide"):
 * - the markup never carries `autoplay`, so without JavaScript the video stays still;
 * - `preload="metadata"` and `poster` keep the first paint light;
 * - playback starts from JavaScript only when the visitor has not asked for reduced motion, and
 *   stops if they switch to reduced motion while it plays;
 * - a visible, keyboard-operable button (labelled from the dictionary) pauses and plays it. The
 *   button sits outside the `aria-hidden` media layer so assistive technology can reach it.
 */
export function HeroBackgroundVideo({
  children,
  controlClassName,
  layerClassName,
  locale = DEFAULT_LOCALE,
  poster,
  src,
  videoClassName,
}: HeroBackgroundVideoProps): ReactElement {
  const dict = getDictionary(locale)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    if (!video) {
      return
    }
    const syncPlaying = (): void => {
      setIsPlaying(!video.paused && !video.ended)
    }
    const playbackEvents = ['play', 'playing', 'pause', 'ended'] as const
    for (const eventName of playbackEvents) {
      video.addEventListener(eventName, syncPlaying)
    }

    const mql =
      typeof window.matchMedia === 'function' ? window.matchMedia(REDUCED_MOTION_QUERY) : null
    const onMotionPreferenceChange = (event: MediaQueryListEvent): void => {
      if (event.matches) {
        video.pause()
      }
    }
    mql?.addEventListener('change', onMotionPreferenceChange)

    if (!prefersReducedMotion()) {
      startPlayback(video)
    }

    return () => {
      for (const eventName of playbackEvents) {
        video.removeEventListener(eventName, syncPlaying)
      }
      mql?.removeEventListener('change', onMotionPreferenceChange)
    }
  }, [])

  const togglePlayback = (): void => {
    const video = videoRef.current
    if (!video) {
      return
    }
    if (video.paused || video.ended) {
      startPlayback(video)
    } else {
      video.pause()
    }
  }

  const label = isPlaying ? dict.home.pauseHeroVideo : dict.home.playHeroVideo

  return (
    <>
      <div aria-hidden="true" className={layerClassName}>
        <video
          ref={videoRef}
          className={videoClassName}
          loop
          muted
          playsInline
          poster={poster}
          preload="metadata"
          src={src}
        />
        {children}
      </div>
      <button
        type="button"
        aria-label={label}
        className={controlClassName}
        data-hero-video-toggle=""
        data-state={isPlaying ? 'playing' : 'paused'}
        onClick={togglePlayback}
      >
        {isPlaying ? (
          <svg width={14} height={14} viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <rect x="3" y="2.5" width="2.75" height="9" rx="1" fill="currentColor" />
            <rect x="8.25" y="2.5" width="2.75" height="9" rx="1" fill="currentColor" />
          </svg>
        ) : (
          <svg width={14} height={14} viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M3.5 2.5L11.5 7L3.5 11.5V2.5Z" fill="currentColor" />
          </svg>
        )}
      </button>
    </>
  )
}
