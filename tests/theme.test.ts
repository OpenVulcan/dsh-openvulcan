import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { connectTheme, saveAppearance, selectedSkin, type Form, type ThemeContext } from '../packages/theme/controller.ts'
import { VULCAN_THEME_IDS, type Appearance } from '../packages/theme/options.ts'

test('only system following changes the palette with the OS', () => {
  assert.equal(selectedSkin('vulcan-auto', false), 'vulcan-light')
  assert.equal(selectedSkin('vulcan-auto', true), 'vulcan-dark')
  for (const choice of ['dsh', ...VULCAN_THEME_IDS] as const) {
    assert.equal(selectedSkin(choice, true), choice)
    assert.equal(selectedSkin(choice, false), choice)
  }
})

test('restoring a skin clears only its override and respects custom inherited choices', async () => {
  const writes: unknown[] = []
  const base: Partial<Appearance> = {}
  const form: Form<Appearance> = {
    getSnapshot: () => ({ status: 'ready', writable: true, base }),
    subscribe: () => () => {},
    set: async (field, value) => { writes.push([field, value]); return true },
    unset: async field => { writes.push([field]); return true },
  }
  await saveAppearance(form, 'skin', 'dsh')
  await saveAppearance(form, 'squareCorners', false)
  base.skin = 'vulcan-auto'
  await saveAppearance(form, 'skin', 'dsh')
  await saveAppearance(form, 'skin', 'vulcan-auto')
  assert.deepEqual(writes, [['skin'], ['squareCorners'], ['skin', 'dsh'], ['skin']])
})

test('a delayed read-only profile applies once and disabling the plugin restores the prior native theme', () => {
  let saved: Appearance | undefined
  let preference = 'dark'
  let overrides = 0
  const choices: string[] = []
  const registered = new Set<string>()
  const root = {
    dataset: {} as Record<string, string>,
    attrs: new Set<string>(),
    toggleAttribute(key: string, on: boolean) { if (on) this.attrs.add(key); else this.attrs.delete(key) },
    removeAttribute(key: string) { this.attrs.delete(key) },
  }
  const media = Object.assign(new EventTarget(), { matches: false })
  const changes = new EventTarget()
  const form: Form<Appearance> = {
    getSnapshot: () => ({ writable: false, status: saved ? 'ready' : 'loading', value: saved }),
    set: () => assert.fail('loading and unloading a saved skin must never edit plugin settings'),
    unset: () => assert.fail('a read-only profile cannot be cleared'),
    subscribe(fn) {
      changes.addEventListener('change', fn)
      return () => changes.removeEventListener('change', fn)
    },
  }
  const context: ThemeContext = {
    configForms: {
      get<T>() { return { ...form, getSnapshot: () => ({ status: 'ready', writable: false, value: { preference: 'dark' } as T }) } as Form<T> },
    },
    on: () => () => {},
    theme: {
      getTheme: () => ({ preference, active: { id: preference } }),
      setTheme(id) { choices.push(id); preference = id },
      register({ id }) { registered.add(id); return () => registered.delete(id) },
      overrideTokens() { overrides++; return () => { overrides-- } },
    },
  }
  const off = connectTheme(context, form, media as MediaQueryList, root as unknown as HTMLElement)
  assert.equal(choices.length, 0)
  saved = { skin: 'vulcan-auto', squareCorners: false, readingWidth: 'wide' }
  changes.dispatchEvent(new Event('change'))
  changes.dispatchEvent(new Event('change'))
  assert.equal(root.dataset.ovSkin, 'vulcan-light')
  assert.equal(root.dataset.ovReadingWidth, 'wide')
  saved.readingWidth = 'standard'
  changes.dispatchEvent(new Event('change'))
  assert.equal(root.dataset.ovReadingWidth, undefined)
  saved.readingWidth = 'full'
  changes.dispatchEvent(new Event('change'))
  assert.equal(overrides, 1)
  assert(root.attrs.has('data-ov-square'))
  media.matches = true
  media.dispatchEvent(new Event('change'))
  assert.equal(root.dataset.ovSkin, 'vulcan-dark')
  assert.equal(saved.squareCorners, false)
  assert(root.attrs.has('data-ov-square'))
  off()
  media.matches = false
  media.dispatchEvent(new Event('change'))
  changes.dispatchEvent(new Event('change'))
  assert.deepEqual(choices, ['vulcan-light', 'vulcan-dark', 'dark'])
  assert.equal(registered.size, 0)
  assert.equal(overrides, 0)
  assert.equal(root.dataset.ovSkin, undefined)
  assert.equal(root.dataset.ovReadingWidth, undefined)
  assert.equal(root.attrs.size, 0)
})
