import { SettingsTabs } from '../../../settings/tabs.tsx'
import { ModelRuntime } from './model-picker.js'
import { markdownBytes, previewCharacters } from '../core/markdown-limits.ts'
import styles from './memory-page.css'

export function memoryPage({ React, h, t, ctx, picker, useAction, useView, Problem, Bookcase, Skills, Preferences, getRequest, consume }) {
  const { useState } = React
  const label = id => t('pages.' + id)
  function Notes({ settings }) {
    const [scope, set] = useState('profile')
    const [draft, change] = useState()
    const disabled = settings.readOnly
    const space = settings.workspaces.find(w => 'project:' + w.id === scope)
    const personal = scope === 'profile' || scope === 'global'
    const target = personal ? { scope:'global', page:scope === 'profile' ? 'profile' : 'notes' }
      : space && { page:'notes', workspaceId:space.id, path:space.path }
    const { data,error,replace } = useView(target && 'markdown', { ...target, op:'read' })
    const action = useAction('markdown')
    const text = draft?.text ?? data?.text ?? ''
    const edit = value => change({ text:value, revision:draft?.revision ?? data.revision })
    const locked = disabled || action.busy || !data
    async function save(text) {
      if (!text.trim() && data.exists && !window.confirm(label('confirm'))) return
      const update = { ...target, op:'save', text, revision:draft?.revision ?? data.revision }
      if (await action.run('markdown', update, replace)) change()
    }
    function download() {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([text],{type:'text/markdown;charset=utf-8'}))
      a.download = (personal ? scope : 'project') + '.md'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href),1000)
    }
    const input = React.useRef()
    const [invalid, reject] = useState(false)
    const [reading, read] = useState(false)
    return h('section',{className:'ov-md'},
      h('div',{className:'ov-md-tools'},
        h('select',{'aria-label':t('scope'),value:scope,disabled:!!draft || action.busy || reading,
          onChange:e=>{ set(e.target.value); reject(false); action.clearError() }},
          h('option',{value:'profile'},label('profile')),h('option',{value:'global'},label('global')),
          settings.workspaces.map(w=>h('option',{key:w.id,value:'project:'+w.id},t('projectMemory')+' · '+ (w.title||w.path)))),
        h('input',{type:'file',ref:input,hidden:true,accept:'.md,.markdown,text/markdown',
          onChange:async e=>{
            const file = e.target.files[0]
            e.target.value = ''
            if (!file || locked) return
            read(true)
            try {
              if (file.size > markdownBytes) throw Error()
              const value = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
              if (value.includes('\0')) throw Error()
              edit(value)
              reject(false)
            } catch { reject(true) } finally { read(false) }
          }}),
        h('button',{disabled:locked||reading,onClick:()=>input.current.click()},label('import')),
        h('button',{'data-memory':'markdown-export',disabled:!text,onClick:download},label('export'))),
      h('small',null,label('hint')),
      !settings.enabled && h('small',null,t('memoryOff')),
      invalid && h('small',{role:'alert'},label('invalid')),
      h(Problem,{error:error || action.error || (!target && {code:'project_unavailable'})}),
      h('textarea',{'data-memory':'markdown',spellCheck:false,disabled:locked||reading,value:text,
        'aria-label':label('markdown'),placeholder:label('placeholder'),onChange:e=>edit(e.target.value)}),
      h('div',{className:'ov-md-tools'},h('small',null,Array.from(text).length+' / '+previewCharacters.toLocaleString()+' · '+label('limit')),
        h('button',{disabled:locked||!data?.exists||reading,onClick:()=>save('')},label('delete')),
        h('button',{disabled:!draft||action.busy||reading,onClick:()=>{ change(); action.clearError() }},t('cancel')),
        h('button',{className:'ov-bot-solid','data-memory':'markdown-save',disabled:locked||!draft||reading,onClick:()=>save(text)},t('save'))))
  }
  function Manager({ settings,session,render,request }) {
    const [view,show] = useState(request?.tab === 'manage' ? 'library' : request?.tab === 'skills' ? 'skills' : 'markdown')
    const [place,move] = useState(() => {
      const target = request?.destination
      return { id:target?.workspaceId || (target?.sessionId ? 'current' : 'global'), sessionId:target?.sessionId, path:target?.workspacePath }
    })
    const [drawer,display] = useState(false)
    const pages = ['markdown','library','models','workspaces','skills']
    const onSettings = id => show(pages.includes(id) ? id : 'models')
    return h('div',{className:'ov-bot-shelf ov-memory-manager','data-drawer':drawer},
      h(SettingsTabs,{label:label('title')},pages.map(id=>h('button',{type:'button',className:'vk-dir-row',key:id,
        'data-memory':'page-'+id, 'aria-current':view===id?'page':undefined,onClick:()=>show(id)},label(id)))),
      h('div',{hidden:view!=='markdown',className:'ov-md-wrap'},h(Notes,{settings})),
      view==='library' && h(Bookcase,{settings,session,render,place,move,display,initial:request?.destination}),
      view==='skills' && h(Skills,{settings,session,render,active:true,initial:request?.destination,onSettings}),
      (view==='models'||view==='workspaces') && h('section',{className:'ov-bot-prefs-scroll'},
        h(Preferences,{settings,sessionId:session?.id,active:true,request:{tab:view},onSettings})))
  }
  function Page(props) {
    const [request] = useState(getRequest)
    React.useEffect(()=>{ consume(request) },[request])
    const session = props.useSessions(state => state.ids.map(id => state.byId[id]).find(s=>s?.retainedBy?.mainView && s.origin!=='subagent'))
    const {data,error} = useView('settings',{sessionId:session?.id},15000)
    return h(ModelRuntime.Provider,{value:{ctx,picker,t,useMobile:props.useMobile,useDocumentPortal:props.useDocumentPortal}},
      h('section',{'data-ov-memory':'',className:'ov-bot ov-bot-hub'},
        h('style',null,styles),h(Problem,{error}),
        data ? h(Manager,{settings:data,session,render:props.renderFactorySlot,request}) : !error && t('loading')))
  }
  return {Page, title:()=>label('title')}
}
