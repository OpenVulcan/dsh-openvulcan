import { Glyph } from './controls.tsx'
import type { GroupProps } from './store.ts'

function Miniature({ grouped }: { grouped: boolean }) {
  const folders = grouped ? [[22, 22, 62], [22, 36, 45], [22, 66, 72]] : [[10, 9, 62], [10, 36, 45], [10, 50, 72], [10, 64, 50]]
  return <svg className="ov-pg-preview" viewBox="0 0 162 78" aria-hidden="true">
    <rect width="162" height="78" fill="var(--pg-bed)" />
    <rect x="6" y={grouped ? 29 : 15} width="150" height="14" rx="2" fill="var(--pg-active)" />
    {grouped && [8, 52].map((y, i) => <g key={y} transform={'translate(10 ' + y + ')'}>
      <path d="m0 0 3 3 3-3" stroke="var(--pg-accent)" strokeWidth="1.6" fill="none" />
      <rect x="11" y="-1" width={i ? 27 : 38} height="3.5" rx="1" fill="var(--pg-accent)" />
      <path d={i ? 'M43 1h94' : 'M54 1h83'} stroke="var(--pg-line)" />
    </g>)}
    {folders.map(([x, y, width], i) => <g key={y} transform={'translate(' + x + ' ' + y + ')'}>
      <path d="M0-3H4L5-1.5H9V3H0Z" fill="none" stroke="var(--pg-muted)" strokeWidth="1.15" strokeLinejoin="round" />
      <rect x="14" y="-1.5" width={width} height="3" rx="1" fill={grouped && i === 1 ? 'var(--pg-accent)' : 'var(--pg-ink)'} />
    </g>)}
    {!grouped && <path d="M25 22h78" stroke="var(--pg-accent)" strokeWidth="3" />}
  </svg>
}

export function GroupChoice({ store, t, selected, writable }: GroupProps & { selected: boolean; writable: boolean }) {
  return <fieldset className="ov-pg-choice" aria-label={t('layout')}>
    <div><strong>{t('layout')}</strong><small>{t('hint')}</small></div>
    <div className="ov-pg-cards">
      {[false, true].map(grouped => <button key={String(grouped)} type="button"
        data-ov-group-choice={grouped ? 'grouped' : 'native'} aria-pressed={grouped === selected} disabled={!writable}
        onClick={() => { if (selected !== grouped) void store.show(grouped) }}>
        <Miniature grouped={grouped} />
        <span>{t(grouped ? 'grouped' : 'native')}</span>
        {grouped === selected && <i><Glyph icon="check" /></i>}
      </button>)}
    </div>
  </fieldset>
}
