import { ModelMenu, ContextWindow } from './model-picker.js'

export function createComposerMenus({ React, h, t, icon, useView, crew = false }) {
  const prefix = crew ? 'crew-' : 'chat-'
  function Menu({ control, label, disabled, trigger, children }) {
    const [open, show] = React.useState(false)
    const button = React.useRef(null)
    const menu = React.useRef(null)
    const id = React.useId()
    React.useLayoutEffect(() => {
      if (disabled) show(false)
      const list = menu.current
      if (list) (list.querySelector('[aria-checked=true]') || list.querySelector('button')).focus()
    }, [open, disabled])
    function navigate(event) {
      const key = event.key
      if (key === 'Escape' && open) {
        show(false)
        button.current.focus()
      } else if (key === 'ArrowUp' || key === 'ArrowDown' || (open && (key === 'Home' || key === 'End'))) {
        if (!open) show(true)
        else {
          const items = [...menu.current.querySelectorAll('button')]
          const next = items.indexOf(event.target) + (key === 'ArrowUp' ? -1 : 1)
          items[key === 'Home' ? 0 : key === 'End' ? items.length - 1 : (next + items.length) % items.length].focus()
        }
      } else return
      event.preventDefault()
      event.stopPropagation()
    }
    return h('div', { className: 'ov-bot-compose-menu', onKeyDown: navigate,
      onBlur: e => { if (!e.currentTarget.contains(e.relatedTarget)) show(false) } },
      h('button', { type: 'button', ref: button, 'data-memory': control, title: label, 'aria-label': label,
        disabled, 'aria-haspopup': 'menu', 'aria-expanded': open, 'aria-controls': open ? id : undefined,
        onClick: () => show(!open) }, trigger),
      open && !disabled && h('div', { role: 'menu', id, ref: menu, 'aria-label': label,
        onClick: e => { if (e.target.closest('button')) show(false) } }, children))
  }

  function AddMenu({ disabled, onFiles, onImage, group }) {
    return h(Menu, { control: prefix + 'add', label: t('composerAdd'), disabled, trigger: icon('plus', 21) },
      h('button', { type: 'button', role: 'menuitem', tabIndex: -1, 'data-memory': prefix + 'addImage',
        onClick: onImage }, icon('image', 16), h('span', null, t('crew.addImage'))),
      h('button', { type: 'button', role: 'menuitem', tabIndex: -1, 'data-memory': crew ? 'crew-at' : 'chat-files',
        onClick: onFiles }, icon('file', 16), h('span', null, t(group ? 'crew.mentionAll' : 'mentionFiles')), icon('at', 15)))
  }

  function Images({ sources, remove, disabled }) {
    const dialog = React.useRef(null)
    function closeButton(action, title, onClick, disabled) {
      return h('button', { type: 'button', 'data-memory': prefix + action, className: 'ov-bot-crew-tool',
        title, 'aria-label': title, onClick, disabled }, icon('close'))
    }
    return h('div', { className: 'ov-bot-crew-images' },
      sources.map((src, i) => h('div', { key: i },
        h('button', { type: 'button', 'data-memory': prefix + 'image', 'aria-haspopup': 'dialog',
          onClick: () => {
            dialog.current.querySelector('img').src = src
            dialog.current.showModal()
          } }, h('img', { alt: t('crew.image') + ' ' + (i + 1), src })),
        remove && closeButton('removeImage', t('crew.removeImage'), () => remove(i), disabled))),
      h('dialog', { className: 'ov-bot-crew-zoom', ref: dialog, 'aria-label': t('crew.image'),
        onClose: e => e.currentTarget.querySelector('img').removeAttribute('src'),
        onClick: () => dialog.current.close(), onKeyDown: e => e.stopPropagation() },
        h('img', { alt: t('crew.image') }), closeButton('closeImage', t('log.close'))))
  }

  // Page responses carry only the count. Load image data just for messages
  // near the viewport, and release it again when they scroll out of view.
  function MessageImages({ message, sessionId }) {
    const ref = React.useRef(null)
    const [visible, show] = React.useState(false)
    React.useEffect(() => {
      const observer = new IntersectionObserver(entries => show(entries.at(-1).isIntersecting), { rootMargin: '200px' })
      observer.observe(ref.current)
      return () => observer.disconnect()
    }, [])
    const { data, error } = useView(visible ? 'cobot' : null,
      crew ? { op: 'crew', action: 'images', room: message.room, id: message.id } :
        { op: 'images', room: 'cobot', sessionId, id: message.id })
    return h('div', { className: 'ov-bot-crew-photos', ref },
      data?.images ? h(Images, { sources: data.images }) :
        h('small', null, icon('image'), error ? t('error.image_unavailable') : t('crew.image') + ' × ' + message.imageCount))
  }

  const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
  function readImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = reader.onabort = () => reject('image_invalid')
      reader.onload = () => {
        const image = new Image()
        image.onerror = () => reject('image_invalid')
        image.onload = () => image.naturalWidth * image.naturalHeight > 64000000
          ? reject('image_limit') : resolve({ src: reader.result, size: file.size })
        image.src = reader.result
      }
      reader.readAsDataURL(file)
    })
  }

  function useImages(field, draft, write, locked, close) {
    const upload = React.useRef(null)
    const [reading, read] = React.useState(false)
    const [error, warn] = React.useState()
    const disabled = locked || reading
    async function addImages(items) {
      if (disabled || !items.length) return
      const node = field.current
      close()
      if (items.some(file => !imageTypes.includes(file.type))) return warn('image_invalid')
      const all = [...draft.images, ...items]
      if (all.length > 4 || all.reduce((n, file) => n + file.size, 0) > 8 * 1024 * 1024) return warn('image_limit')
      warn()
      read(true)
      try {
        const images = await Promise.all(items.map(readImage))
        if (node && field.current === node) write(draft.text, draft.files, [...draft.images, ...images])
      } catch (reason) {
        warn(reason === 'image_limit' ? reason : 'image_invalid')
      } finally {
        read(false)
        if (field.current === node) node?.focus()
      }
    }
    function paste(event) {
      const { files, items } = event.clipboardData ?? {}
      const images = Array.from(files ?? []).filter(file => file.type.startsWith('image/'))
      // Some clipboard providers expose screenshots only through file items.
      if (!images.length) for (const item of Array.from(items ?? [])) {
        if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
        const file = item.getAsFile()
        if (file) images.push(file)
      }
      if (!images.length) return
      event.preventDefault()
      return addImages(images)
    }
    const input = h('input', { hidden: true, name: 'images', type: 'file', ref: upload, accept: imageTypes.join(','), multiple: true,
      onChange: e => {
        const items = Array.from(e.target.files)
        e.target.value = ''
        return addImages(items)
      } })
    const preview = !!draft.images.length && h(Images, { sources: draft.images.map(img => img.src), disabled, remove: index => {
      warn()
      write(draft.text, draft.files, draft.images.filter((_, i) => i !== index))
      field.current?.focus()
    } })
    return { input, preview, paste, choose: () => upload.current.click(), reading, error, clearError: () => warn() }
  }

  function QueuedMessage({ entry, quote, disabled, onWithdraw }) {
    const status = entry.failed ? 'crew.queueFailed' : entry.steering ? 'steerPending' : 'crew.queued'
    return h('article', { className: 'ov-bot-crew-row', 'data-who': 'user', 'data-queued': true,
      'data-message-id': 'queued-' + entry.id },
      h('div', { className: 'ov-bot-message', 'data-author': 'user' },
        h('div', { className: 'ov-bot-message-content' },
          quote,
          !!entry.imageCount && h('small', null, t('crew.queuedImages', { count: entry.imageCount })),
          entry.text && h('div', { className: 'ov-bot-plain', dir: 'auto' }, entry.text))),
      h('div', { className: 'ov-bot-crew-queue-status' },
        h('span', { role: 'status' }, t(status)),
        onWithdraw && h('button', { type: 'button', className: 'ov-bot-crew-link', disabled,
          'data-memory': prefix + 'withdraw', onClick: onWithdraw }, t('crew.withdraw'))))
  }

  return { AddMenu, ModelMenu, useImages, MessageImages, QueuedMessage }
}

export function createComposer({ React, h, t, icon, call, useView, createMentions, hasFileMention, createComposerMenus }) {
  const { usePicker, serialize } = createMentions({ React, h, t, icon, call, useView, hasFileMention })
  const { AddMenu, ModelMenu, useImages, MessageImages, QueuedMessage } = createComposerMenus({ React, h, t, icon, useView })

  function Composer({ name, field, draft, write, disabled: locked, readOnly, grants, running, model, context, onModel, onSend, onStop, task, missing, removeTask }) {
    const picker = usePicker(field, draft, write, readOnly, grants)
    const media = useImages(field, draft, write, locked, picker.close)
    const disabled = locked || media.reading
    const empty = missing || (!draft.text.trim() && !draft.files.length && !draft.images.length)
    const label = t('write', { name })

    // Older desktop shells don't implement field-sizing: content.
    React.useLayoutEffect(() => {
      const node = field.current
      if (!node || 'fieldSizing' in node.style) return
      node.style.height = 'auto'
      node.style.height = node.scrollHeight + 'px'
    }, [draft.text])

    async function send(event) {
      event.preventDefault()
      if (disabled || empty) return
      picker.close()
      const { text, files } = serialize(draft)
      if (await onSend(text, files, draft.images.map(image => image.src))) media.clearError()
    }
    function chip(file) {
      const path = file.title + '/' + file.path
      const label = t('mentionRemove', { file: path })
      return h('button', { key: file.token, type: 'button', disabled, 'data-memory': 'chat-reference',
        title: label, 'aria-label': label, onClick: () => {
          write(draft.text, draft.files.filter(f => f !== file))
          field.current.focus()
        } }, icon('file', 14), h('span', null, path), icon('remove', 13))
    }

    return h('form', { className: 'ov-bot-composer', onSubmit: send },
      picker.popup,
      media.error && h('p', { role: 'alert' }, t('error.' + media.error)),
      media.preview,
      (!!task || !!draft.files.length) && h('div', { className: 'ov-bot-references' },
        task && h('button', { type: 'button', disabled, 'data-memory': 'task-reference',
          title: task, 'aria-label': t('center.remove', { title: task }), onClick: removeTask },
          icon('activity', 14), h('span', null, task), icon('remove', 13)),
        draft.files.map(chip)),
      h('textarea', { ref: field, value: draft.text, readOnly: readOnly || media.reading, rows: 1, ...picker.input, onPaste: media.paste,
        'aria-label': label, placeholder: running ? t('steer', { name }) : label,
        onKeyDown: event => {
          if (picker.keyDown(event)) return
          if (event.key === 'Enter' && !event.shiftKey) send(event)
        } }),
      h('div', { className: 'ov-bot-compose-bar' },
        media.input, h(AddMenu, { disabled, onFiles: picker.toggle, onImage: media.choose }),
        h('span', { className: 'ov-bot-compose-hint', 'aria-hidden': true }, t('composerNewline')),
        context && model && h(ContextWindow, { rows: [{ ...context, model, name }] }),
        h(ModelMenu, { field, model, onModel, disabled, session: context?.session }),
        h('div', { className: 'ov-bot-compose-actions' },
          running && h('button', { type: 'button', disabled, 'data-memory': 'chat-stop',
            title: t('stop'), 'aria-label': t('stop'), onClick: onStop }, icon('stopped', 17)),
          h('button', { type: 'submit', disabled: disabled || empty,
            title: t('send'), 'aria-label': t('send') }, icon('up', 20)))))
  }
  Composer.MessageImages = MessageImages
  Composer.QueuedMessage = QueuedMessage
  return Composer
}
