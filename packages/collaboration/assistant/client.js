import { createDrafts } from './drafts.js'
import { windowState, dockStatus } from './window-state.js'
import { floatingBots } from './window.js'
import { createPortraits } from './views/portraits.js'
import { attention, foldedKey, isWatching } from './attention.js'
import { ModelRuntime } from './views/model-picker.js'
import { createHub } from './views/settings.js'
import { createChat, createReplyText } from './views/chat.js'
import { createApprovals } from './views/approvals.js'
import { createCrew } from './views/crew.js'
import { createCrewForms } from './views/crew-forms.js'
import { createTaskCenter } from './views/task-center.js'
import { parseReviewDiff } from './views/review-diff.js'
import { createComposerMenus, createComposer } from './views/composer.js'
import { createTimeline } from './views/timeline.js'
import { createLibrary } from './views/library.js'
import { createSkills } from './views/skills.js'
import { createDashboard } from './views/dashboard.js'
import { createActivity } from './views/activity.js'
import { createAutomations } from './views/automations.js'
import { createReceipts } from './views/receipts.js'
import { registerAssignments } from './views/assignments.js'
import { createMentions } from './views/mentions.js'
import * as React from 'react'
import { MarkdownDelegateProvider } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { crewTargets } from '../cobot/cobot-crew-chat.ts'
import { hasFileMention } from './core/cobot-mentions.ts'
import en from './locale/en.json'
import zh from './locale/zh.json'
import controls from './views/controls.css'
import skin from './home.css'
import { version } from '../../openvulcan/package.json'
const dictionaries = { en, zh }

export function installAssistant(ctx, logo, picker, deliver = () => {}, workflows, memoryOnly = false) {
    const section = memoryOnly ? 'openvulcan-memory' : 'openvulcan-assistant'
    const store = windowState(() => localStorage)
    const publish = attention()
    const { createElement: h, useState, useEffect } = React
    const panel = 'openvulcan-collaboration'
    const changes = new EventTarget()
    ctx.effect(() => {
      const style = document.createElement('style')
      style.textContent = controls + skin
      document.head.appendChild(style)
      return () => style.remove()
    })
    const refresh = () => changes.dispatchEvent(new Event('refresh'))
    ctx.effect(() => ctx.locale.register(section, dictionaries))
    const t = ctx.locale.bind(section)
    const date = at => new Date(Number(at)).toLocaleString(t('language'), { dateStyle: 'medium', timeStyle: 'short' })
    function explain(error) {
      if (error?.code !== 'model_unavailable' && dictionaries.en?.['memoryFailure.' + error?.code])
        return t('memoryFailure.' + error.code)
      if (['access_changed', 'revoked'].includes(error?.code)) return t('error.conflict')
      if (error?.code === 'task_unavailable') return t('center.unavailable')
      if (error?.code === 'workspace_unavailable') return t('error.project_unavailable')
      const specific = ['invalid_input', 'model_unavailable', 'read_only', 'project_unavailable', 'file_unavailable', 'draft_unavailable',
        'task_in_progress', 'workspace_updating', 'handoff_empty', 'handoff_workspace', 'handoff_unavailable', 'assignment_too_long',
        'image_limit', 'image_invalid', 'image_unavailable', 'unsupported_reasoning_effort',
        'team_unavailable', 'worktree_requires_git_root', 'worktree_not_sent', 'worktree_unavailable', 'worktree_branch_managed',
        'review_changed', 'review_unavailable', 'clean_unavailable', 'worktree_branch_changed',
        'conflict', 'withdraw_unavailable', 'summary_too_long', 'snapshot_unavailable', 'cleanup_pending', 'not_sent', 'delivery_uncertain',
        'connector_unavailable', 'connector_write_failed', 'avatar_invalid', 'avatar_conflict', 'avatar_unavailable']
      return t('error.' + (specific.includes(error?.code) ? error.code : 'unavailable'))
    }
    async function call(method, args = {}, signal) {
      if (method === 'cobot') args = { ...args, language: t('language'), zone: Intl.DateTimeFormat().resolvedOptions().timeZone }
      const result = await ctx.connection.rpc.call('/api', 'openvulcan-assistant/' + method, args, signal)
      if (!result.ok) {
        if (method === 'cobot' && args.op === 'crew' && result.error.code === 'conflict' &&
          ['setPortrait', 'designPortrait', 'discardPortrait'].includes(args.action)) avatars.refresh(args.room)
        const withdraw = method === 'cobot' && (args.op === 'withdraw' || args.op === 'crew' && args.action === 'withdraw')
        const code = withdraw && result.error.code === 'conflict' ? 'withdraw_unavailable' : result.error.code
        throw Object.assign(new Error(result.error.message), { code })
      }
      if (method === 'cobot' && args.op === 'send' && result.value.accepted === false)
        throw Object.assign(new Error('not_sent'), { code: 'not_sent' })
      if (method === 'cobot' && args.op === 'crew') {
        if (args.action === 'setPortrait') avatars.refresh(args.room, result.value.portrait)
        if (args.action === 'saveBot' && args.bot?.id && args.bot.avatar) avatars.refresh(args.bot.id)
      }
      return result.value
    }

    // Fetch only mounted surfaces. Drop the old projection on a reconnect
    // or failure, even when the new peer can no longer read that workspace.
    function useView(method, input = {}, interval = 0, merge) {
      const key = JSON.stringify(input)
      const [view, set] = useState({})
      useEffect(() => {
        if (!method) {
          set({})
          return
        }
        let timer, run, previous, earlier
        let lastPage = 0
        const generation = ctx.connection.generation
        function stop() {
          clearTimeout(timer)
          run?.abort()
        }
        async function load(older = false, watch = false) {
          stop()
          if (generation && !generation.getSnapshot()) return set({})
          run = new AbortController()
          const { signal } = run
          try {
            const args = JSON.parse(key)
            if (merge && previous?.cursor) {
              args.cursor = previous.cursor
              if (older) args.before = previous.before
              else if (watch && Date.now() - lastPage < interval) args.watch = true
            }
            const page = await (typeof method === 'function' ? method(args, signal) : call(method, args, signal))
            if (signal.aborted) return
            // Refresh tasks periodically even on a continuous stream.
            if (merge && !page.patch) lastPage = Date.now()
            previous = merge ? merge(previous, page, older) : page
            // Keep the observer stable across live text updates. Consume the
            // callback once so repeated intersections cannot cancel a page.
            if (!previous?.before || page.reset) earlier = undefined
            if (merge && previous.before) earlier ??= function next() {
              if (earlier !== next) return
              earlier = undefined
              return load(true)
            }
            set({ key, data: previous, earlier })
          } catch (error) {
            if (signal.aborted) return
            previous = earlier = undefined
            set({ key, error })
          }
          if (!signal.aborted && interval) {
            // Only the live chat cursor supports waiting for a change. Batch
            // bursts of tokens and keep explicit refreshes immediate.
            const watchNext = merge && previous?.cursor?.revision !== undefined
            timer = setTimeout(() => load(false, watchNext), watchNext ? 32 : interval)
          }
        }
        const update = event => {
          if (!event?.detail || event.detail === method || (event.detail === 'activity' && method === 'usage') ||
            (event.detail === 'skills' && method === 'cobot' && input.action === 'skills')) void load()
        }
        changes.addEventListener('refresh', update)
        const off = generation?.subscribe(() => { previous = earlier = undefined; set({}); update() })
        update()
        return () => {
          earlier = undefined
          stop()
          off?.()
          changes.removeEventListener('refresh', update)
        }
      }, [method, key, interval, merge])
      return view.key === key ? { ...view, replace: data => set({key,data}) } : {}
    }
    function useAction(refreshOnly) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState()
      const pending = React.useRef(false)
      async function run(method, args, onSuccess) {
        if (pending.current) return false
        pending.current = true
        setBusy(true)
        setError(null)
        try {
          if (typeof method === 'function') await method(args)
          else {
            const result = await call(method, args)
            if (typeof onSuccess === 'function') onSuccess(result)
          }
          return true
        } catch (e) {
          setError(e)
          return false
        } finally {
          pending.current = false
          setBusy(false)
          if (refreshOnly) changes.dispatchEvent(new CustomEvent('refresh', { detail: refreshOnly }))
          else refresh()
        }
      }
      return { busy, error, run, clearError: () => setError(null) }
    }
    function Problem({ error, dismiss }) {
      return error && h('p', { role: 'alert' }, explain(error), ' ',
        h('button', { type: 'button', onClick: dismiss || refresh }, t(dismiss ? 'crew.close' : 'refresh')))
    }
    const avatars = createPortraits({ ctx, React, h, call })
    const Mark = avatars.Avatar
    let desktopFiles
    ctx.inject(['remote', 'remote:desktopFiles'], host => {
      desktopFiles = host.remote?.desktopFiles
      return () => { desktopFiles = undefined }
    })
    const imagePath = /\.(png|jpe?g|gif|webp|avif|bmp)$/i
    function ReplyFiles({ files, children }) {
      const [failed, setFailed] = useState('')
      const paths = new Map(files.paths)
      const fileDrag = ctx.get('fileDrag')?.actions
      const fileImages = fileDrag && {
        fileDrag,
        labels: { dialog: t('crew.image'), open: t('previewImage'), close: t('crew.close'),
          loading: t('loading'), failed: t('imageFailed') },
        resolve(path) {
          const full = paths.get(path)
          if (full && imagePath.test(full))
            return new URL('api/file?path=' + encodeURIComponent(full), document.baseURI).href
        },
      }
      async function openFile(path) {
        const full = paths.get(path)
        if (!full) return setFailed('fileUnavailable')
        const address = new Map(files.previews).get(path)
        const sidebar = address && ctx.get('sidebarRight')
        if (sidebar?.openResource) {
          try {
            await sidebar.openResource(address)
            setFailed('')
            return
          } catch { /* An older host may have no document viewer. */ }
        }
        if (!desktopFiles?.open) return setFailed('viewerUnavailable')
        try {
          // The CoBot panel has no session sidebar. Use the host desktop's
          // viewer for documents and reveal other files without launching them.
          const reveal = !imagePath.test(full) && !/\.(html?|pdf|txt|md)$/i.test(full)
          const result = await desktopFiles.open({ path: full, ...(reveal && { action: 'reveal' }) })
          setFailed(result?.ok ? '' : 'openFileFailed')
        } catch { setFailed('openFileFailed') }
      }
      const content = MarkdownDelegateProvider
        ? h(MarkdownDelegateProvider, { openFile, fileImages }, children) : children
      return h(React.Fragment, null, content,
        failed && h('small', { role: 'alert' }, t(failed)))
    }
    function Markdown({ text, render, running = false, replyFiles }) {
      const fallback = h('div', { className: 'ov-bot-plain' }, text)
      if (!render) return fallback
      // DSH fetches remote images even without a file delegate. Keep external
      // and reference-style images as links, without flattening the message.
      const body = text.includes('![') && /https?|&#/i.test(text)
        ? text.replace(/!\[(?![^[\]\n]*\]\(\s*<?(?:\/|[a-z]:[\\/]|[\p{L}\d_ .-]+[/.]))/giu, '[')
        : text
      const content = render('conversation.chat.reasoning.content', { text: body, running }, { fallback })
      return replyFiles && !running ? h(ReplyFiles, { files: replyFiles }, content) : content
    }
    const drafts = createDrafts()
    if (ctx.connection?.generation) ctx.effect(() => ctx.connection.generation.subscribe(drafts.reset))
    function useDraft(room) {
      const state = React.useSyncExternalStore(drafts.subscribe, () => drafts.read(room))
      return {
        ...state,
        write: draft => drafts.write(room, draft),
        side: (question, reply, contextual, thread) => drafts.send(room, state.draft, async () => {
          const result = await call('cobot', { op: 'crew', action: 'side', room, text: question, contextual, thread })
          reply({ room, text: result.text, thread:result.thread })
        }).finally(refresh),
        submit: body => drafts.send(room, state.draft, requestId =>
          call('cobot', { ...body, room, requestId })).finally(refresh),
      }
    }
    function useRoomRead(room, id, visible) {
      const { mode } = React.useSyncExternalStore(store.subscribe, store.get)
      useEffect(() => {
        if (!id || !visible || mode !== 'full') return
        let sending = false
        const read = () => {
          if (sending || !isWatching(store.get().mode === 'full', document)) return
          sending = true
          call('cobot', { op: 'crew', action: 'readReply', room, id })
            .then(refresh, () => { sending = false })
        }
        read()
        window.addEventListener('focus', read)
        document.addEventListener('visibilitychange', read)
        return () => {
          window.removeEventListener('focus', read)
          document.removeEventListener('visibilitychange', read)
        }
      }, [room, id, visible, mode])
    }
    const ui = { ctx, memoryOnly, picker, useRoomRead, useDraft, discardDraft: drafts.remove,
      visitSession(id) { return ctx.uiWorkspace.openSession(id) },
      visitSkills() {
        const nav = ctx.get('settingsNavigation')
        if (nav) { nav.open({ section:'openvulcan-skills' }); store.hide() }
      }, React, h, section, t, date, Mark, Markdown, createReplyText, Problem, useView, useAction }
    const approvals = createApprovals?.({ ...ui, call,
      refresh: () => changes.dispatchEvent(new CustomEvent('refresh', { detail: 'cobot' })) })
    let request, sequence = 0
    // The launcher and the content slot are independent React roots in DSH.
    let route = {}
    const listeners = new Set()
    function subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
    const useRoute = () => React.useSyncExternalStore(subscribe, () => route)
    function setRoute(next) {
      route = next
      for (const listener of listeners) listener()
    }
    function navigate(next) {
      setRoute(next)
      store.open()
    }
    function openCoBot(text) {
      let draft = typeof text === 'string' ? text : undefined
      navigate({ takeDraft() {
        const value = draft
        draft = undefined
        return value
      } })
    }
    function openCrew(page, room, target) {
      navigate({ page: room === 'cobot' ? undefined : page, room, takeTask() {
        const value = target
        target = undefined
        return value
      } })
    }
    function openHub(tab, destination, back) {
      if (memoryOnly) {
        request = {tab,destination}
        return ctx.get('settingsNavigation')?.open({section:'openvulcan-memory'})
      }
      const previous = route.hub ? {} : route
      request = { tab, destination, back: back ?? (() => navigate(previous)) }
      navigate({hub:true, request, sequence: ++sequence})
    }
    const crew = createCrew({ ...ui, avatars, call, openWorkflows, openCrew, openCoBot, openHub, createCrewForms, crewTargets,
      createMentions, hasFileMention, createComposerMenus, explain })
    const Automations = createAutomations({ ...ui, icon: crew.icon, explain })
    const { Window, Entry, useWindow, WindowPreferences } = floatingBots(store, {icon:crew.icon, Face:crew.Face, MainFace:avatars.Sidebar, taskPreview:crew.taskPreview, t, elapsed, openCrew, openHub, advanced:openWorkflows})
    const Hub = createHub({ ...ui, avatars, WindowPreferences, createLibrary, createActivity, createDashboard, createSkills, call, openCoBot,
      version, crewIcon: crew.icon, Permissions: crew.Connectors, AssistantPermissions: crew.AssistantPermissions,
      getRequest: () => route.request ?? request, consume: current => { if (request === current) request = undefined } })
    const openLibrary = target => openHub('manage', target)
    const openSkills = target => openHub('skills', target)
    const Receipt = createReceipts({ ...ui, call, openLibrary, openSkills, openCoBot:memoryOnly ? ()=>ctx.get('settingsNavigation')?.open({section:'openvulcan-collaboration'}) : openCoBot })
    if (memoryOnly) return Hub
    const assignmentLookup = registerAssignments({ ...ui, call, avatars, icon: crew.icon })
    const Chat = createChat({ ...ui, avatars, Receipt, openHub, call, createMentions, hasFileMention, createComposer, createComposerMenus, createTimeline, crewIcon: crew.icon,
      parseReviewDiff, createTaskCenter, openCrew, Automations, Overview: crew.Overview, Watch: crew.Watch, useSidebar: crew.useSidebar })
    function Assistant(props) {
      const destination = useRoute()
      const renderApprovals = (room, model) => approvals && h(approvals.Approvals, {
        room, model, SessionProvider: props.SessionProvider, renderSlot: props.renderSlot,
      })
      return destination.page
        ? h(crew.Panel, { ...props, ...destination, Automations, renderApprovals, useRoomTasks: Chat.useRoomTasks,
          key: destination.page + ':' + destination.room })
        : h(Chat, { ...props, destination, renderApprovals })
    }

    function elapsed(at) {
      const minutes = Math.floor((Date.now() - at) / 60000)
      const zh = t('language') === 'zh'
      if (minutes < 1) return t('justNow')
      if (minutes < 60) return minutes + (zh ? '分钟' : 'm')
      if (minutes < 1440) return Math.floor(minutes / 60) + (zh ? '小时' : 'h')
      if (minutes < 10080) return Math.floor(minutes / 1440) + (zh ? '天' : 'd')
      return new Date(at).toLocaleDateString(t('language'), { month: 'short', day: 'numeric' })
    }

    const sidebarAvatarSize = 32
    // The sidebar receives short excerpts, sometimes prefixed with a handoff.
    function sidebarSummary(text = '') {
      return text.replace(/(^|\s)#{1,6}\s+/gu, '$1')
        .replace(/!?\[([^\]\n]*)\]\([^\n)]*(?:\)|$)/gu, '$1')
        .replace(/\*\*([^*]+?)\*\*/gu, '$1')
        .replace(/`/gu, '').replace(/\s+/gu, ' ').trim()
    }

    function RoomTags({ tags, selected, choose }) {
      const strip = React.useRef(null)
      React.useLayoutEffect(() => {
        strip.current.querySelector('[aria-pressed=true]')?.scrollIntoView({ inline: 'nearest', block: 'nearest', container: 'nearest' })
      }, [selected])
      useEffect(() => {
        const node = strip.current
        // Retain native horizontal trackpad scrolling, and support a vertical mouse wheel.
        function wheel(event) {
          if (event.deltaX || event.shiftKey || event.ctrlKey || node.scrollWidth <= node.clientWidth) return
          const before = node.scrollLeft
          node.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1)
          if (node.scrollLeft !== before) event.preventDefault()
        }
        node.addEventListener('wheel', wheel, { passive: false })
        return () => node.removeEventListener('wheel', wheel)
      }, [])
      const language = t('language')
      const items = [...tags].sort(([a], [b]) => a.localeCompare(b, language))
      return h('div', { className: 'ov-bot ov-bot-launch-tags', role: 'group', 'aria-label': t('crew.tags'), ref: strip },
        [['', t('crew.tagAll')], ...items].map(([key, label]) =>
          h('button', { type: 'button', key, 'data-memory': 'crew-tag', 'data-tag': key ? label : '',
            title: label, 'aria-pressed': selected === key, disabled: !choose, onClick: () => choose(selected === key ? '' : key) }, label)))
    }

    function BotTags({ tags, filter }) {
      const strip = React.useRef(null)
      const [shown, show] = useState(3)
      const active = filter && tags.find(tag => crew.tagKey(tag) === filter)
      const ordered = active ? [active, ...tags.filter(tag => tag !== active)] : tags
      const total = tags.length
      // The name and timestamp have priority. Measure the space between them,
      // including when the pin appears. Folded chips remain measurable.
      React.useLayoutEffect(() => {
        const node = strip.current
        const chips = [...node.children]
        const more = chips.pop()
        const gap = parseFloat(getComputedStyle(node).columnGap)
        function fit() {
          const width = node.getBoundingClientRect().width
          const extra = more.getBoundingClientRect().width
          let count = extra <= width ? 0 : -1
          let used = 0
          for (const [i, chip] of chips.entries()) {
            used += (i ? gap : 0) + chip.getBoundingClientRect().width
            if (used + (i + 1 < total ? gap + extra : 0) <= width) count = i + 1
          }
          show(count)
        }
        fit()
        const observer = new ResizeObserver(fit)
        for (const item of [node, ...chips, more]) observer.observe(item)
        return () => observer.disconnect()
      }, [total])
      return h('span', { className: 'ov-bot-bot-tags', ref: strip, 'aria-hidden': true },
        ordered.slice(0, 3).map((tag, i) => h('span', { key: i, dir: 'auto', className: 'ov-bot-bot-tag',
          'data-active': tag === active || undefined, 'data-folded': i >= shown || undefined }, tag)),
        h('span', { className: 'ov-bot-bot-more', 'data-folded': shown < 0 || shown >= total || undefined },
          '+' + (shown > 0 && shown < total ? total - shown : total)))
    }

    const selectableBot = entry => !entry.group && entry.room !== 'cobot'
    function recentRoom(entry, { current, filter, readOnly, choose, pick }, pin, busy) {
      const { room, group, bots, at, text, imageCount, author, running, pinned = false, tags, attentionCount, inGroup } = entry
      const title = group?.name || bots[0].name
      const labels = !group && tags?.join(' · ')
      const summary = crew.taskPreview(entry) || (running && current !== room ? t('crew.replying') :
        (author ? author + ' · ' : '') + (sidebarSummary(text) || (imageCount ? '[' + t('crew.image') + ']' : '')))
      const hint = labels ? title + ' · ' + labels : title
      const description = labels ? [labels, summary].filter(Boolean).join(' · ') : summary
      const face = h(crew.Face, { group, bots, bot: group ? null : bots[0], size: sidebarAvatarSize })
      const preview = h('span', { className: 'ov-bot-chat-preview' },
        h('span', { className: 'ov-bot-bot-title' },
          h('span', { className: 'ov-bot-chat-name', dir: 'auto' }, title), labels && h(BotTags, { tags, filter })),
        h('time', { title: date(at) }, elapsed(at)),
        h('span', { className: 'ov-bot-chat-snippet', 'data-attention': !!attentionCount || undefined, dir: 'auto' },
          summary || t(group ? 'crew.groups' : 'crew.botHello')))
      if (pick) {
        const selectable = selectableBot(entry)
        return h(selectable ? 'label' : 'div', { key: room, className: 'ov-bot-launch-room', title: hint },
          selectable && pick(room, title, description), face, preview)
      }
      const action = t(pinned ? 'crew.unpin' : 'crew.pin')
      return h('div', { className: 'ov-bot-launch-room', key: room, 'data-pinned': pinned, 'data-bot-actions': !group || undefined },
        h('button', { type: 'button', 'data-memory': 'crew-launch', 'data-room': room,
          'aria-current': current === room ? 'page' : undefined, 'aria-label': title, 'aria-description': description,
          'data-recent': true, onClick: () => openCrew('chat', room), title: hint }, face, preview,
          entry.unread && h('span', { role: 'status', 'aria-label': t('unread', { name: title }) })),
        pin ? h('button', { type: 'button', className: 'ov-bot-launch-pin', 'data-memory': 'crew-pin', 'data-room': room,
          title: action, 'aria-label': action + ' ' + title, 'aria-pressed': pinned, 'aria-disabled': busy,
          onClick: () => pin('cobot', { op: 'crew', action: 'pin', room, pinned: !pinned }) }, crew.icon('pin', 14)) :
          pinned && h('span', { className: 'ov-bot-launch-pin', title: t('crew.pin') }, crew.icon('pin', 14)),
        !group && h(crew.BotMenu, { bot: { id: room, name: title },
          blocked: readOnly ? t('error.read_only') : inGroup ? t('crew.inGroup') : running ? t('crew.replying') : undefined,
          choose: (kind, id) => choose({ kind, id, name: title }) }))
    }

    function RoomList(props) {
      const { recent, current, readOnly, list, savedOffset } = props
      const { run, busy, error } = useAction('cobot')
      const index = recent.findIndex(entry => entry.room === current)
      const firstUnpinned = recent.findIndex(entry => !entry.pinned)
      function edges(node) {
        node.toggleAttribute('data-above', node.scrollTop > 1)
        node.toggleAttribute('data-below', node.scrollHeight - node.clientHeight - node.scrollTop > 1)
      }
      // A status refresh alone must not pull someone back to the selected room.
      React.useLayoutEffect(() => {
        const node = list.current
        // The picker remounts this list. Restore only on an explicit mode switch,
        // not when navigating to another chat or opening a newly created group.
        const offset = savedOffset.current
        savedOffset.current = undefined
        if (offset != null) node.scrollTop = offset
        function reveal() {
          const focused = node.querySelector('.ov-bot-launch-room:focus-within')
          const target = focused || (offset == null ? node.children[index] : null)
          target?.scrollIntoView({ block: 'nearest', container: 'nearest' })
          edges(node)
        }
        reveal()
        const observer = new ResizeObserver(reveal)
        observer.observe(node)
        // A quick grow/shrink can clamp scrollTop but leave the observed
        // height unchanged by the next frame. Keep keyboard focus in view.
        function onResize() {
          if (node.matches(':focus-within')) reveal()
        }
        window.addEventListener('resize', onResize)
        return () => {
          observer.disconnect()
          window.removeEventListener('resize', onResize)
        }
      }, [current, index, recent.length, firstUnpinned])
      return h('section', { className: 'ov-bot ov-bot-launch-rooms', ref: list, 'aria-label': t('crew.list'),
        onScroll: event => edges(event.currentTarget) },
        recent.map(entry => recentRoom(entry, props, !readOnly && run, busy)), h(Problem, { error }))
    }

    function RoomSearch({ title, primary, recent, query, search, close, ...listProps }) {
      // The sidebar has every room in display order. Only the directory has roles and group goals.
      const { data, error } = useView('cobot', { op: 'crew', action: 'list' }, 5000)
      const directory = new Map(data && [...data.bots, ...data.groups].map(room => [room.id, room]))
      const matches = crew.roomFilter(query)
      const main = matches({ name: title })
      const results = recent.filter(row => matches(directory.get(row.room) ||
        { name: row.group?.name || row.bots[0].name, tags: row.tags }))
      function keyDown(event) {
        if (event.nativeEvent.isComposing || event.target.closest('[role=menu]')) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          close()
          return
        }
        if (event.key !== 'Enter' || event.target.type !== 'search' || !query.trim()) return
        event.preventDefault()
        event.stopPropagation()
        if (main && !results.length) openCoBot()
        else if (!main && results.length === 1) openCrew('chat', results[0].room)
      }
      return h('section', { className: 'ov-bot ov-bot-launch-search', 'aria-label': t('crew.list'), onKeyDown: keyDown },
        h('div', { className: 'ov-bot-launch-query' }, crew.icon('search', 15),
          h('input', { type: 'search', autoFocus: true, autoComplete: 'off', dir: 'auto', value: query,
            'aria-label': t('crew.search'), placeholder: t('crew.searchChats'), title: t('crew.search'),
            onChange: e => search(e.target.value) }),
          h('button', { type: 'button', 'data-memory': 'crew-search-close', title: t('hub.close'),
            'aria-label': t('hub.close'), onClick: close }, crew.icon('close', 14))),
        main && primary,
        results.length > 0 && h(RoomList, { ...listProps, recent: results }),
        error ? h(Problem, { error }) : !main && !results.length &&
          h('small', { role: 'status' }, t(data ? 'crew.empty' : 'loading')))
    }

    function Launcher({wide, children}) {
      const holder = React.useRef(null)
      // Keep the native workspace controls aligned with New session as the Bot list expands.
      // 展开或折叠助手列表时，工作区操作仍与新会话对齐。
      React.useLayoutEffect(() => {
        const wrap = holder.current
        const row = wrap.querySelector('.ov-native-new')
        const sidebar = wrap.closest('[data-slot="sidebar"]')
        if (!sidebar || !row) return
        const update = () => sidebar.style.setProperty('--ov-bot-section-height',
          Math.max(0, wrap.getBoundingClientRect().height - row.getBoundingClientRect().height) + 'px')
        const resize = new ResizeObserver(update)
        resize.observe(wrap)
        resize.observe(row)
        update()
        return () => {
          resize.disconnect()
          sidebar.style.removeProperty('--ov-bot-section-height')
        }
      }, [])
      const state = useWindow()
      return h('div',{className:'ov-bot-launch',ref:holder,'data-wide':wide},
        h('div',{className:'ov-native-new'},children), !state.top && h(Entry,{wide}))
    }
    function Directory({data,unread}) {
      const wide = true
      const { page, room, hub } = useRoute()
      const active = !page && !hub && !route.workflows
      const [collapsed, fold] = useState(() => {
        try { return localStorage.getItem(foldedKey) === '1' } catch { return false }
      })
      useEffect(() => {
        try { localStorage.setItem(foldedKey, collapsed ? '1' : '0') } catch { /* Optional preference. */ }
      }, [collapsed])
      const current = page === 'chat' && room
      const recent = wide && data?.enabled && data.preview
      const title = data?.nickname || t('cobotTitle')
      const summary = sidebarSummary(recent?.text)
      const primary = t('crew.mainBadge')
      const label = wide && h('span', { className: 'ov-bot-bot-title' },
        h('span', { className: 'ov-bot-chat-name', dir: 'auto' }, data?.nickname || 'OpenVulcan'),
        h('span', { className: 'ov-bot-main-badge' }, primary))
      const rooms = wide && data?.enabled && data.crew
      const [query, search] = useState()
      const searching = query !== undefined
      const [filter, setFilter] = useState('')
      const [batchMode, setBatchMode] = useState()
      const editable = !!rooms && !data.readOnly
      const batch = editable && (batchMode === 'select' || batchMode === 'removing')
      const tags = new Map()
      if (rooms) for (const entry of rooms.recent) for (const tag of entry.tags || []) {
        const key = crew.tagKey(tag)
        if (key && !tags.has(key)) tags.set(key, tag)
      }
      // Losing the last matching tag on refresh must not widen Select all.
      const filterKey = rooms && filter ? crew.tagKey(filter) : ''
      if (batch && filter && !tags.has(filterKey)) tags.set(filterKey, filter)
      const selectedTag = tags.has(filterKey) ? filterKey : ''
      useEffect(() => {
        if (!rooms) search()
        if (rooms && filter && !selectedTag) setFilter('')
      }, [!!rooms, filter, selectedTag])
      const visible = selectedTag ? rooms.recent.filter(entry => entry.tags?.some(tag => crew.tagKey(tag) === selectedTag)) : rooms?.recent
      const bots = editable ? visible.filter(selectableBot) : []
      useEffect(() => {
        // On reconnect discard the selection and names, but don't lose the warning
        // that a confirmed deletion may have stopped partway through.
        if (!editable && batchMode === 'select') setBatchMode()
        if (!editable && batchMode === 'removing') setBatchMode('interrupted')
      }, [editable, batchMode])
      const fullRow = !!(recent || (rooms && rooms.recent.length))
      const show = !rooms || !collapsed || batch
      const [creating, create] = useState()
      const [target, choose] = useState()
      const listSearch = React.useRef(null)
      const selectButton = React.useRef(null)
      const list = React.useRef(null)
      const savedOffset = React.useRef()
      function closeSearch() {
        search()
        listSearch.current?.focus({ preventScroll: true })
      }
      function startSelection() {
        savedOffset.current = list.current?.scrollTop
        setBatchMode('select')
      }
      function finishSelection() {
        if (batch) savedOffset.current = list.current?.scrollTop
        setBatchMode()
        requestAnimationFrame(() => (selectButton.current || listSearch.current)?.focus({ preventScroll: true }))
      }
      function created(id) {
        setBatchMode()
        search()
        fold(false)
        setFilter('')
        openCrew('chat', id)
      }
      function leaveRemovedRoom(id) {
        if (route.page === 'chat' && route.room === id) setRoute({ page: 'list' })
      }
      function removed(id) {
        choose()
        leaveRemovedRoom(id)
        requestAnimationFrame(() => listSearch.current?.focus({ preventScroll: true }))
      }
      const primaryRow = show && h('button', { type: 'button', 'data-memory': 'cobot-launch', onClick: openCoBot, title,
        disabled: batch, 'aria-current': !batch && active ? 'page' : undefined, 'aria-label': title,
        'aria-description': [primary, summary].filter(Boolean).join(' · '), 'data-recent': fullRow },
        h(avatars.Sidebar, { size: fullRow ? sidebarAvatarSize : 25 }),
        recent ? h('span', { className: 'ov-bot-chat-preview' }, label,
          h('time', { title: date(recent.at) }, elapsed(recent.at)),
          h('span', { className: 'ov-bot-chat-snippet', dir: 'auto' }, summary)) : label,
        unread &&
          h('span', { role: 'status', 'aria-label': t('unread', { name: title }) }))
      // Keep the same rows and filter in view while choosing bots. Don't expose
      // navigation, pinning or row menus inside the selection surface.
      function renderRooms(pick) {
        const primary = h('div', { className: 'ov-bot ov-bot-launch-room', 'data-bot-actions': !pick || undefined }, primaryRow,
          !pick && h(crew.BotMenu, { bot: { id: 'cobot', name: title }, blocked: t('crew.mainRemoveBlocked'), cleanup: editable,
            choose: key => key === 'row-cleanup' ? create('cleanup') : openHub('assistant', { room: 'cobot' }) }))
        if (searching) return h(RoomSearch, { title, primary, recent: rooms.recent, current, list, savedOffset, query, search,
          readOnly: data.readOnly, choose, close: closeSearch })
        return h(React.Fragment, null,
          tags.size > 0 && h(RoomTags, { tags, selected: selectedTag, choose: pick ? undefined : key => setFilter(tags.get(key) || '') }),
          primary,
          visible.length > 0 && h(RoomList, { key: selectedTag, filter: selectedTag, recent: visible, current,
            list, savedOffset, readOnly: data.readOnly, choose, pick }))
      }
      return h('div', { className: 'ov-bot-launch', 'data-wide': wide },
        batch ? h(crew.BotSelection, { bots, renderRooms, tag: tags.get(selectedTag), close: finishSelection, created, removed: leaveRemovedRoom,
          removing: active => setBatchMode(active ? 'removing' : 'select') }) :
        wide && h('div', { className: 'ov-bot ov-bot-launch-label' }, rooms ?
          h('button', { type: 'button', 'aria-expanded': show, onClick: () => { search(); fold(!collapsed) } },
            h('span', null, t('assistantGroup')), h('span', null, '· ' + rooms.count),
            !show && (unread || rooms?.recent.some(r => r.unread)) && h('i', { className: 'ov-bot-folded-unread', role: 'status', 'aria-label': t('unread', { name: title }) }),
            crew.icon('right', 13)) : t('assistantGroup'),
          rooms && h('button', { type: 'button', ref: listSearch, 'data-memory': 'crew-list', title: t('crew.search'),
            'aria-label': t('crew.searchChats'), 'aria-expanded': searching,
            onClick: () => { fold(false); search(searching ? undefined : '') } }, crew.icon('search', 16)),
          bots.length > 0 && h('button', { type: 'button', ref: selectButton, 'data-memory': 'crew-select', disabled: searching,
            title: t('crew.selectBots'), 'aria-label': t('crew.selectBots'), onClick: startSelection }, crew.icon('list', 17)),
          editable && h(crew.CreateMenu, { choose: create })),
        wide && batchMode === 'interrupted' && h('div', { className: 'ov-bot ov-bot-batch-warning', role: 'alert' },
          h('span', null, t('crew.removeInterrupted')),
          h('button', { type: 'button', 'aria-label': t('crew.close'), onClick: finishSelection }, crew.icon('close', 14))),
        rooms && creating && (creating === 'cleanup' ? h(crew.CleanupDialog, { close: () => create(), readOnly: data.readOnly }) :
          h(crew.CreateDialog, { kind: creating, close: () => create(), created })),
        !batch && show && (rooms ? renderRooms() : primaryRow),

        wide && target && h(crew.RoomAction, { key: target.id, target, close: () => choose(), removed }))
    }

    // The native header menu owns the session ID. Opening the menu alone
    // must not read the conversation or trigger a model request.
    ctx.inject(['contextMenus'], host => {
      const menus = host.contextMenus
      const key = section + '.handoff'
      const pending = new Set()
      async function handoff(sessionId) {
        if (pending.has(sessionId)) return
        pending.add(sessionId)
        try {
          menus.notify(t('handoff.pending'))
          const { taskId } = await call('cobot', { op: 'handoff', sessionId })
          changes.dispatchEvent(new CustomEvent('refresh', { detail: 'cobot' }))
          menus.notify(t('handoff.saved'), true, {
            label: t('crew.viewTask'), failureLabel: t('center.unavailable'),
            run: () => openCrew('chat', 'cobot', taskId),
          })
        } catch (error) {
          menus.notify(explain(error))
        } finally {
          pending.delete(sessionId)
        }
      }
      host.slots.inject('contextMenu.icon', () => host.slots.register({
        name: 'contextMenu.icon', key,
      }, () => crew.icon('tasks', 16)))
      host.effect(() => menus.register({
        id: key, target: 'sessionHeader', order: 300, observe: () => [ctx.locale],
        resolve: ({ sessionId }) => [{
          id: 'handoff', label: t(pending.has(sessionId) ? 'handoff.pending' : 'handoff.label'), icon: { key },
          separatorBefore: true, disabled: pending.has(sessionId), run: () => handoff(sessionId),
        }],
      }))
    })

    ctx.slots.inject('openvulcan.assistant.approval', () => ctx.slots.register({ name: 'openvulcan.assistant.approval' }, approvals.Card))
    function Home(props) {
      const destination = useRoute()
      return h(ModelRuntime.Provider, {value:{ctx, picker, t, useMobile: props.useMobile, useDocumentPortal: props.useDocumentPortal}},
        h('div', { className:'ov-assistant-home', 'data-hub': destination.hub || undefined },
        destination.workflows ? workflows(() => navigate(destination.previous), destination.scope) :
        destination.hub ? h(Hub, { ...props,key:destination.sequence }) : h(Assistant, props)))
    }
    function openWorkflows(id, group = false) {
      if (route.workflows && !route.scope) return store.open()
      navigate({workflows:true,previous:route.workflows ? route.previous : route,scope:typeof id === 'string' ? { id, group } : undefined})
    }
    function Dock(props) {
      const destination = useRoute()
      const { mode } = useWindow()
      const active = mode === 'full' && !destination.page && !destination.hub && !destination.workflows
      const { data } = useView('cobot', { op: 'status', crew: true }, 3000)
      // Batch mounted rows only when an archive changes. Polling all rows
      // with every status refresh would repeatedly read unrelated sessions.
      useEffect(() => {
        if (assignmentLookup) changes.dispatchEvent(new CustomEvent('refresh', { detail: assignmentLookup }))
      }, [data?.archiveRevision, data?.enabled])
      useEffect(() => {
        publish(data, isWatching(active, document), kind =>
          deliver(kind, t('notice.' + kind), () => openCoBot()))
      }, [active, data])
      const hide = data?.sessionId && h('style', null,
        '[role="treeitem"][data-row-key="session:' + CSS.escape(data.sessionId) + '"] { display:none !important }')
      const mainUnread = !!(data?.enabled && data.unreadId)
      const unread = mainUnread || !!data?.crew?.recent?.some(room => room.unread)
      const summary = dockStatus(data, mainUnread, destination.room || 'cobot')
      const { status, count } = summary
      useEffect(()=>store.set({unread,status,count}),[unread,status,count])
      const Portal = props.useDocumentPortal()
      return h(React.Fragment,null,hide,
        h(Portal,null,h(Window,{summary,destination,navigation:h(Directory,{data,unread:mainUnread})},h(Home,props))))
    }
    ctx.slots.inject('sidebar.session.action', () => ctx.slots.register({
      name:'sidebar.session.action', id:panel, order:-100, locale:section,
    }, Launcher))
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name:'shell.overlay', id:'openvulcan-bot-dock', order:15, locale:section,
      children: { 'openvulcan.assistant.approval': {kind:'single', scope:'session'} },
    }, Dock))
    return {openHub,openCoBot,openWorkflows,logo}
}

export function installMemory(ctx,logo,picker) {
  return installAssistant(ctx,logo,picker,undefined,undefined,true)
}
