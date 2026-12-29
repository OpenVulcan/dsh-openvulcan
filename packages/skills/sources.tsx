import { resources, type Catalog, type DownloadSettings, type Origin, type Resource, type Speeds } from './contracts.ts'
import type { SkillText } from './locales.ts'

const services = {
  skills: ['npm','npmmirror'], node: ['nodejs.org','npmmirror'], pnpm: ['npm','npmmirror'], npm: ['npm','npmmirror'],
  uv: ['PyPI','Aliyun'], python: ['Astral','npmmirror'], pypi: ['PyPI','Aliyun'],
} as const

export function resourceName(key: Resource, t: SkillText) {
  switch (key) {
    case 'skills': return t('packages')
    case 'npm': return t('nodeDeps')
    case 'pypi': return t('pythonDeps')
    case 'node': return 'Node.js'
    case 'python': return 'Python'
    default: return key
  }
}

export function service(key: Resource, origin: Origin) {
  return services[key][origin === 'npm' ? 0 : 1]
}

export function Sources({ settings, resolved, speeds, disabled, save, measure, t }: Pick<Catalog, 'settings' | 'resolved'> & {
  t: SkillText; speeds?: Speeds; disabled: boolean; save(next: DownloadSettings): void; measure(): void
}) {
  const { overrides } = settings
  function choose(key: Resource, choice: string) {
    const next = { ...overrides }
    if (choice === 'npm' || choice === 'mirror') next[key] = choice
    else delete next[key]
    save({ ...settings, overrides: next })
  }
  function fastest() {
    if (!speeds) return
    const next = { ...overrides }
    for (const key of resources) {
      const { npm, mirror } = speeds[key]
      if (npm === mirror) continue
      const winner = mirror != null && (npm == null || mirror < npm) ? 'mirror' : 'npm'
      if (winner === resolved) delete next[key]
      else next[key] = winner
    }
    save({ ...settings, overrides: next })
  }
  return <section className="ov-sk-sources" aria-label={t('registry')}>
    <div className="ov-sk-actions">
      <label><button type="button" role="switch" className="vk-switch" aria-checked={settings.automatic}
        aria-label={t('switchOnTimeout')} data-state={settings.automatic ? 'checked' : 'unchecked'} disabled={disabled}
        onClick={() => save({ ...settings, automatic: !settings.automatic })} />{t('switchOnTimeout')}</label>
      <button type="button" disabled={disabled} onClick={measure}>{t('measure')}</button>
      {speeds && <button type="button" disabled={disabled} onClick={fastest}>{t('fastest')}</button>}
      <button type="button" disabled={disabled} onClick={() => save({ preset:'host', automatic:true, overrides:{} })}>{t('resetSources')}</button>
    </div>
    <div className="ov-sk-source-grid">{resources.map(key => <label key={key}>
      <span>{resourceName(key, t)}</span>
      <select aria-label={resourceName(key,t)} disabled={disabled} value={overrides[key] ?? ''}
        onChange={e => choose(key,e.target.value)}>
        <option value="">{t('inheritSource')} · {resolved ? service(key,resolved) : '—'}</option>
        {(['npm','mirror'] as const).map(id => <option value={id} key={id}>{service(key,id)}</option>)}
      </select>
      {speeds && <small>{(['npm','mirror'] as const).map(id =>
        service(key,id) + ' ' + (speeds[key][id] == null ? '—' : speeds[key][id] + ' ms')).join('  /  ')}</small>}
    </label>)}</div>
  </section>
}
