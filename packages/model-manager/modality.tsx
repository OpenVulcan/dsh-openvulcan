import type { LibraryRow } from '../harness/directory.ts'
import type { Translate } from './locales.ts'
import type { MediaNode } from './media-tree.ts'

export const mediaIcons: Record<MediaNode, string> = {
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  fetch: 'M13 3H4v16h6M4 8h9m4 1v12m-4-4 4 4 4-4',
  vision: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  video_read: 'M3 5h18v14H3Zm7 4 5 3-5 3Z',
  audio_read: 'M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4',
  image_gen: 'M12 4H3v16h17v-9M3 17l5-5 4 4 3-3 5 5M18 2v6m-3-3h6',
  video_gen: 'M3 6h12v12H3Zm12 4 6-3v10l-6-3',
  audio_gen: 'M3 10v4m4-8v12m4-15v18m4-9v6m4-5v2M18 2v8m-4-4h8',
  music_gen: 'M9 18V5l12-2v13M9 18a3 3 0 1 1-3-3h3m12 1a3 3 0 1 1-3-3h3',
  model_3d: 'M12 2 3 7v10l9 5 9-5V7ZM3 7l9 5 9-5m-9 5v10',
  speech: 'M3 9h4l5-4v14l-5-4H3Zm13 0q3 3 0 6m3-9q5 6 0 12',
  transcribe: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0Zm-3 6a6 6 0 0 0 12 0m-6 6v3M9 21h6',
}

const icons = {
  ...mediaIcons,
  pdf: 'M5 2h9l5 5v15H5ZM14 2v6h5M8 13h8M8 17h5',
  edit: 'M13 5H3v16h16V11M18 2l4 4-11 11-5 1 1-5ZM15 5l4 4',
  down: 'M12 3v18m-6-6 6 6 6-6',
  up: 'M12 21V3m-6 6 6-6 6 6',
  text: 'M5 7V4h14v3m-7-3v16m-4 0h8',
  image: 'M3 3h18v18H3ZM3 17l5-5 4 4 4-5 5 5M10 8a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0',
}

export function Modality({ icon, label }: { icon: keyof typeof icons; label?: string }) {
  return <span className={'vk-mcat-modality-icon' + (label ? '' : ' muted')} title={label}
    aria-hidden={!label || undefined} role={label ? 'img' : undefined} aria-label={label}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true"><path d={icons[icon]} /></svg>
  </span>
}

export function Modalities({ row, t }: { row: LibraryRow; t: Translate }) {
  const inputs = row.inputModalities
  if (!inputs?.length) return null
  return <span className="vk-mcat-modality-summary">
    <span className="vk-mcat-modality-group">
      <Modality icon="down" />
      {inputs.includes('text') && <Modality icon="text" label={t('textIn')} />}
      {inputs.includes('image') && <Modality icon="image" label={t('imageIn')} />}
      {inputs.includes('audio') && <Modality icon="audio_read" label={t('audioInput')} />}
      {inputs.includes('file') && <Modality icon="pdf" label={t('pdfInput')} />}
      {inputs.includes('video') && <Modality icon="video_read" label={t('videoInput')} />}
    </span>
    <span className="vk-mcat-modality-group">
      <Modality icon="up" /><Modality icon="text" label={t('textOut')} />
    </span>
  </span>
}
