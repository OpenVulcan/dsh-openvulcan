import { useEffect, useRef, useState } from 'react'
import { example, parseManifest, type Delta, type LocalInfo, type Operation } from '../media/manifest.ts'
import { catalogPath, maxImportBytes } from '../model-catalog/routes.ts'
import type { Translate } from './locales.ts'

async function request<T>(mode: string, input: object = {}, signal?: AbortSignal): Promise<T> {
  const response = await fetch(catalogPath, {
    method: 'POST', cache: 'no-store', redirect: 'error', signal,
    headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'local-media', mode, ...input }),
  })
  if (!response.ok) throw new Error('Media manifest request failed.')
  return response.json()
}

export function MediaManifest({ t, close, saved, action }: {
  action: Operation; t: Translate; close(): void; saved(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [info, setInfo] = useState<LocalInfo>()
  const [text, setText] = useState('')
  const [account, setAccount] = useState('')
  const [delta, setDelta] = useState<Delta>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const node = dialog.current!
    const controller = new AbortController()
    node.showModal()
    void request<LocalInfo>('read', {}, controller.signal).then(value => {
      setInfo(value)
      setText(JSON.stringify(value.manifest, null, 2))
      setAccount(value.targets[0]?.account ?? '')
    }).catch(() => { if (!controller.signal.aborted) setError(t('catalogError')) })
    return () => { controller.abort(); node.close() }
  }, [t])
  const target = info?.targets.find(v => v.account === account)
  function update(value: string) {
    setDelta(undefined)
    setError('')
    setText(value)
  }
  function append() {
    try {
      const doc = parseManifest(JSON.parse(text))
      const route = example(target, action)
      const prefix = route.id
      let n = 1
      while (doc.routes.some(r => r.id === route.id)) route.id = prefix + '-' + ++n
      doc.routes.push(route)
      update(JSON.stringify(doc, null, 2))
    } catch { setError(t('manifestError')) }
  }
  async function submit() {
    if (busy || !info) return
    setBusy(true)
    setError('')
    try {
      const manifest = parseManifest(JSON.parse(text))
      const data = { revision: info.revision, manifest }
      if (!delta) setDelta(await request<Delta>('preview', data))
      else {
        await request('save', { ...data, digest: delta.digest })
        saved()
      }
    } catch (reason) {
      setDelta(undefined)
      const detail = reason instanceof Error && reason.message.startsWith('Invalid media manifest field: ')
        ? ' · ' + reason.message.split(': ')[1] : ''
      setError(t('manifestError') + detail)
    } finally { setBusy(false) }
  }
  function download() {
    if (!info) return
    const a = document.createElement('a')
    const url = URL.createObjectURL(new Blob([JSON.stringify(info.manifest, null, 2)], { type: 'application/json' }))
    a.href = url
    a.download = 'openvulcan-media.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <dialog ref={dialog} className="ov-modal ov-manifest" aria-label={t('localManifest')}
    onKeyDown={e => { if (e.key === 'Escape' || e.key === 'Tab') e.stopPropagation() }}
    onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <div className="ov-heading"><h2>{t('localManifest')}</h2>
      <button type="button" disabled={busy} aria-label={t('close')} onClick={close}>×</button>
    </div>
    <p>{t('manifestHint')} <code>openvulcan-media-config</code></p>
    {info && <>
      <div className="ov-actions">
        <select aria-label={t('accountChoice')} value={account} disabled={busy || !target}
          onChange={event => setAccount(event.target.value)}>
          {!target && <option value="">{t('addAccount')}</option>}
          {info.targets.map(v => <option key={v.account} value={v.account}>{v.name} · {v.label === v.name ? v.provider : v.label}</option>)}
        </select>
        <button type="button" disabled={busy || !target} onClick={append}>{t('appendTemplate')}</button>
        <input type="file" hidden ref={file} accept=".json,application/json" onChange={async event => {
          const selected = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!selected) return
          setBusy(true)
          try {
            if (selected.size > maxImportBytes) throw new Error()
            update(JSON.stringify(parseManifest(JSON.parse(await selected.text())), null, 2))
          } catch { setError(t('manifestError')) }
          finally { setBusy(false) }
        }} />
        <button type="button" disabled={busy} onClick={() => file.current?.click()}>{t('importCatalog')}</button>
        <button type="button" disabled={busy} onClick={download}>{t('exportManifest')}</button>
      </div>
      {target && <p><code>{target.origin + target.basePath}</code></p>}
      <textarea aria-label={t('localManifest')} value={text} readOnly={busy} spellCheck={false}
        autoComplete="off" onChange={e => update(e.target.value)} />
      {delta && <div role="status" className="ov-manifest-delta">
        {(['insert', 'replace', 'remove'] as const).map(k => <div key={k} data-change={k} data-empty={!delta[k].length}>
          {t(k === 'insert' ? 'manifestInsert' : k === 'replace' ? 'manifestReplace' : 'manifestRemove')}
          {' · ' + (delta[k].join(', ') || '—')}
        </div>)}
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="ov-actions">
      <button type="button" onClick={close} disabled={busy}>{t('cancel')}</button>
      <button type="button" disabled={busy || !info || !!delta && !delta.insert.length && !delta.remove.length && !delta.replace.length}
        className="ov-primary" data-save={!!delta} onClick={() => void submit()}>{t(delta ? 'saveModel' : 'manifestPreview')}</button>
    </div>
  </dialog>
}
