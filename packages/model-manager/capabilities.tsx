import { fields, type Fields } from '../harness/providers.ts'
import type { Translate } from './locales.ts'
import { levelName } from './levels.ts'

type Props = {
  t: Translate
  levels: string[]
  identity: boolean
  value?: Fields[string]
  defaults?: readonly string[]
  change(value: Fields | false | undefined): void
}

export function Mapping({ t, levels, identity, value, defaults, change }: Props) {
  if (!levels.length) return null
  const map = fields(value) ? value : undefined
  const initial = levels.filter(l => defaults?.length ? defaults.includes(l) : l !== 'off')
  const wire = (level: string) => level === 'off' ? null : level
  return <div className="ov-mapping">
    <label>{t('mapping')}
      <select value={map ? 'levels' : value === false ? 'off' : ''} onChange={e =>
        change(e.target.value === 'off' ? false : e.target.value
          ? Object.fromEntries(initial.map(l => [l, wire(l)])) : undefined)}>
        <option value="">{t('automatic')}</option>
        <option value="off">{t('disabled')}</option>
        <option value="levels">{t('customEffort')}</option>
      </select>
    </label>
    {map && <>
      {!identity && <p>{t('mappingHint')}</p>}
      <div className="ov-level-grid">
        {levels.map(l => {
          const checked = Object.hasOwn(map, l)
          return <div key={l} className="ov-level-entry">
            <label className="ov-ack" title={l}>
              <input type="checkbox" checked={checked} onChange={e => {
                const next = { ...map }
                if (e.target.checked) next[l] = wire(l)
                else delete next[l]
                change(next)
              }} />{levelName(l, t)}
            </label>
            <span aria-hidden="true">→</span>
            <input type="text" autoComplete="off" aria-label={t('mapping') + ' · ' + l}
              disabled={!checked} readOnly={identity} placeholder={checked ? t('automatic') : '—'}
              value={typeof map[l] === 'string' ? map[l] : ''}
              onChange={e => change({ ...map, [l]: !e.target.value && l === 'off' ? null : e.target.value })} />
          </div>
        })}
      </div>
    </>}
  </div>
}

export function InputTypes({ t, inputs, change, inherit }: {
  t: Translate; inputs: readonly Fields[string][]; change(value: Fields[string][]): void; inherit: boolean
}) {
  return <div>
    <div className="ov-input-types" role="group" aria-label={t('inputs')}>
      <span>{t('inputs')}</span>
      {(['text', 'image'] as const).map(kind =>
        <label key={kind} className="ov-ack">
          <input type="checkbox" disabled={!inherit && inputs.length === 1 && inputs.includes(kind)}
            checked={inputs.includes(kind)}
            onChange={e => change(e.target.checked ? [...inputs, kind] : inputs.filter(k => k !== kind))} />
          {t(kind)}
        </label>)}
    </div>
    {inherit && <p>{t('inputHint')}</p>}
  </div>
}
