import * as React from 'react'
import { fitBox, funnel, miniBox, resizeBox } from './window-state.js'

const { createElement:h, useRef, useState, useLayoutEffect, useEffect, useSyncExternalStore } = React
function bounds() {
  const frame = document.documentElement
  const bar = document.querySelector('[data-ov-workspace-bar]')?.getBoundingClientRect()
  const top = Math.max(0,bar?.bottom || parseFloat(getComputedStyle(frame).getPropertyValue('--dsh-frame-top-clearance')) || 0)
  const bottom = document.querySelector('[data-shell-bottom]')?.getBoundingClientRect().height || 0
  return { left:0, top, width:frame.clientWidth, height:Math.max(1,frame.clientHeight - top - bottom) }
}
function control(icon,name) {
  const paths = { minimize:'M4 12h16', maximize:'M4 4h16v16H4Z',restore:'M8 8V4h12v12h-4M4 8h12v12H4Z',
    menu:'M3 4h18v16H3zM9 4v16', workflows:'M3 4h7v6H3zM14 14h7v6h-7zM6 10v7h8' }
  return paths[name] ? h('svg',{width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.65,'aria-hidden':true},
    h('path',{d:paths[name]})) : icon(name,16)
}

export function floatingBots(store, {icon, Face, MainFace, taskPreview, t, elapsed, openCrew, openHub, advanced}) {
  const useWindow = () => useSyncExternalStore(store.subscribe,store.get)
  const statusText = ({ status = 'connecting', count }) => t('dock.'+status) + (count ? ' · '+count : '')
  function Entry({ top = false, wide = true }) {
    const state = useWindow()
    if (top !== state.top) return null
    const text = statusText(state)
    const compact = !wide || state.mode==='full'
    const alert = state.status==='waiting' || state.unread
    return h('button', {type:'button', className:'ov-bots-launcher', 'data-top':top || undefined, 'data-status':state.status,
      'data-memory':'bots-open', 'aria-label':'Bots', 'aria-description':text, title:'Bots · '+text,'aria-expanded':state.mode === 'full', onClick:store.open},
      icon('bot',17), wide && h('span',null,'Bots'),
      !compact && h('small',{role:'status'},text),
      compact && alert && h('i',{'aria-label':text,role:'status'}),
      !compact && state.unread && ['running','waiting'].includes(state.status) && h('i',{'aria-label':t('dock.unread'),role:'img'}))
  }
  function WindowPreferences() {
    const { top, hideOnClose } = useWindow()
    return h(React.Fragment, null,
      h('label', {className:'ov-bot-switch-row'}, h('span', null, t('dock.placement')),
        h('select', {'data-memory':'bots-position', value:top?'top':'sidebar', onChange:e=>store.set({top:e.target.value==='top'})},
          h('option',{value:'sidebar'},t('dock.sidebar')), h('option',{value:'top'},t('dock.top')))),
      h('label', {className:'ov-bot-switch-row'},
        h('span', null, t('dock.closeAction'), h('small', null, t(hideOnClose?'dock.hideHint':'dock.minimizeHint'))),
        h('select', {'data-memory':'bots-close-action', value:hideOnClose?'hide':'minimize', onChange:e=>store.set({hideOnClose:e.target.value==='hide'})},
          h('option',{value:'minimize'},t('dock.minimize')), h('option',{value:'hide'},t('dock.close')))))
  }
  function roomHint({room, status, at, count, taskCount, detail, taskState, reviewReason}) {
    if (status === 'waiting') return room === 'cobot'
      ? t('dock.hint.review') : taskPreview({taskState, attentionCount:count, reviewReason})
    if (status === 'unread') return t('dock.newReply')
    if (taskState === 'resuming') return t('crew.task.resuming')
    if (detail && detail !== 'working') return t('dock.hint.'+detail)
    if (taskCount) return t('crew.tasksRunning',{count:taskCount})
    if (status === 'running') return t('dock.hint.working')
    return at ? t('dock.recent',{time:elapsed(at)}) : t('dock.ready')
  }
  function Room({ row, visible }) {
    const { room, group, bots, status } = row
    const name = row.name || t('cobotTitle')
    const hint = roomHint(row)
    return h('button',{type:'button', className:'ov-bots-chip-room', 'data-memory':'bots-room', 'data-status':status,
      title:t('dock.openRoom',{name})+' · '+hint, onClick:()=>openCrew('chat',room)},
      visible ? room==='cobot' ? h(MainFace,{size:32}) : h(Face,{bot:group?null:bots[0],group,bots,size:32}) : null,
      h('span',{className:'ov-bots-description'},h('strong',{dir:'auto'},name),h('small',null,hint)),icon('right',15))
  }
  function Window({ summary, navigation, destination, children }) {
    const { mode, maximized, mini, box, hideOnClose } = useWindow()
    const full = mode === 'full'
    const [mounted, mount] = useState(full)
    const [area, update] = useState(bounds)
    const size = fitBox(area,box,maximized)
    const [nav,setNav] = useState()
    const compact = size.width < 780
    const show = nav ?? !compact
    const frame = useRef(null), chip = useRef(null), drag = useRef(null)
    const previous = useRef(mode)
    // Preserve click targets during polling, but still update each room's activity.
    // 展开后只刷新状态，避免点击时列表换位。
    const [order, setOrder] = useState()
    const { rows, status } = summary
    const expanded = !!order && rows.length > 1
    const visibleRows = expanded
      ? rows.toSorted((a,b)=>(order.get(a.room) ?? order.size)-(order.get(b.room) ?? order.size))
      : rows.slice(0,1)
    useEffect(()=>{ if (mode!=='mini' || rows.length < 2) setOrder(undefined) },[mode,rows.length])
    const cancelClick = useRef(false)
    useLayoutEffect(() => {
      const refresh = () => update(bounds())
      const observer = new ResizeObserver(refresh)
      for (const el of document.querySelectorAll('html,[data-shell-bottom],[data-ov-workspace-bar]')) observer.observe(el)
      window.addEventListener('resize',refresh)
      refresh()
      return () => { observer.disconnect(); window.removeEventListener('resize',refresh) }
    },[])
    useEffect(()=>{ if(compact) setNav(false) },[compact,destination])
    useEffect(()=>{ if(!compact) setNav(undefined) },[compact])
    useLayoutEffect(()=>{
      const button = chip.current
      if(!button) return
      const snap=()=>{
        const pos=miniBox({left:area.left+12,top:area.top+12,width:area.width-24,height:area.height-24},
          button.getBoundingClientRect(),mini)
        button.style.left=pos.left+'px'
        button.style.top=pos.top+'px'
      }
      snap()
      const observer=new ResizeObserver(snap)
      observer.observe(button)
      return ()=>observer.disconnect()
    },[area,mini,expanded])
    useLayoutEffect(()=>{
      const last=previous.current
      previous.current=mode
      const el=frame.current
      if (full) mount(true)
      const finish=()=>{
        if (!full) mount(false)
        if (full && el) {
          if(!el.contains(document.activeElement)) (el.querySelector('textarea:enabled') || el).focus({preventScroll:true})
        }
      }
      if (mode==='hidden'||last==='hidden'||!el?.animate||matchMedia('(prefers-reduced-motion: reduce)').matches) {
        finish()
        return
      }
      const effect=el.animate(funnel(el.getBoundingClientRect(),chip.current.getBoundingClientRect()),{
        // Keep the collapsed frame until React unmounts it. A restored window must release its transform.
        // 最小化时保持收起的末帧直到卸载，恢复后则释放变换，避免干扰拖动和弹层。
        fill:full?'backwards':'both', duration:full?380:420, direction:full?'reverse':'normal',
        easing:'cubic-bezier(.36,.05,.34,1)' })
      effect.onfinish=finish
      return ()=>{effect.onfinish=null;effect.cancel()}
    },[mode])
    function begin(e,edge,small=false) {
      if(e.button!==0 || !e.isPrimary || (!small && (maximized || e.target.closest('button,select,label')))) return
      cancelClick.current=false
      const node=small?chip.current:frame.current
      const rect=node.getBoundingClientRect()
      const from={left:rect.left,top:rect.top,width:rect.width,height:rect.height}
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current={id:e.pointerId,edge,from,node,small,x:e.clientX,y:e.clientY}
    }
    function move(e) {
      const g=drag.current
      if(!g||e.pointerId!==g.id||!g.node.isConnected) return
      const dx=e.clientX-g.x, dy=e.clientY-g.y
      if(!g.next && Math.hypot(dx,dy)<4) return
      const {from}=g
      g.next=g.small ? {left:Math.max(0,Math.min(area.width-from.width,from.left+dx)),
        top:Math.max(area.top,Math.min(area.top+area.height-from.height,from.top+dy))} : resizeBox(area,from,g.edge,dx,dy)
      for(const [k,v] of Object.entries(g.next)) g.node.style[k]=v+'px'
    }
    function end(e) {
      const g=drag.current
      if(!g||e.pointerId!==g.id) return
      drag.current=null
      if(!g.next) return
      cancelClick.current=g.small
      store.set(g.small?{mini:{left:g.next.left+g.from.width/2<area.width/2,top:g.next.top}}:{box:g.next})
    }
    const gesture={onPointerMove:move,onPointerUp:end,onPointerCancel:end,onLostPointerCapture:end}
    function tool(name,click,label=name) {
      return h('button',{type:'button','data-memory':'bots-'+name,title:t('dock.'+label),'aria-label':t('dock.'+label),onClick:click},control(icon,name))
    }
    const toggle=()=>store.set({maximized:!maximized})
    const onKeyDown=e=>{
      if (e.key==='Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing &&
        !e.target.closest('dialog,[role=menu],[role=listbox],[aria-expanded=true],.ov-bot-hub-dialog,[aria-modal=true]')) {
        e.stopPropagation()
        store.minimize()
      }
    }
    return h(React.Fragment,null,
      h(Entry,{top:true}),
      h('div',{ref:chip,className:'ov-bots-chip','data-status':status,'aria-hidden':mode!=='mini',inert:mode!=='mini',
        style:{maxHeight:Math.max(1,area.height-24)},...gesture},
        h('div',{className:'ov-bots-chip-head'},
          h('button',{type:'button','data-memory':'bots-restore','aria-label':t('dock.restore'),title:t('dock.restore'),
            onPointerDown:e=>begin(e,'',true),onClick:e=>{if(!e.detail||!cancelClick.current)store.open()}},
            icon('bot',17),h('strong',null,'Bots'),h('span',{role:'status'},statusText(summary))),
          rows.length>1 && h('button',{type:'button','data-memory':'bots-more','aria-expanded':expanded,
            'aria-label':t(expanded?'dock.less':'dock.more'),title:t(expanded?'dock.less':'dock.more'),
            onClick:()=>setOrder(expanded ? undefined : new Map(rows.map((row,i)=>[row.room,i])))},icon('down',15)),
          tool('close',store.hide)),
        rows.length>0 && h('div',{className:'ov-bots-chip-rooms'},
          visibleRows.map(row=>h(Room,{key:row.room,row,visible:mode==='mini'})))),
      (full||mounted) && h('section',{...gesture,ref:frame,className:'ov-bots-window',style:size,role:'dialog',tabIndex:-1,
        'aria-label':'Bots','data-max':maximized||undefined,'data-compact':compact||undefined,inert:!full,onKeyDown},
        h('div',{className:'ov-bots-bar',onPointerDown:e=>begin(e,''),onDoubleClick:e=>{if(!e.target.closest('button,label'))toggle()}},
          tool('menu',()=>setNav(!show)),h('strong',null,'Bots'),
          tool('workflows',advanced),tool('settings',()=>openHub('assistant')),
          hideOnClose && tool('minimize',store.minimize),tool(maximized?'restore':'maximize',toggle),
          tool('close',store.close,hideOnClose?'close':'minimize')),
        h('div',{className:'ov-bots-body'},show && h('aside',{className:'ov-bots-nav'},navigation),
          show && compact && h('button',{type:'button',className:'ov-bots-shade','aria-label':t('dock.menu'),onClick:()=>setNav(false)}),children),
        !maximized && ['n','s','e','w','ne','nw','se','sw'].map(edge=>h('div',{key:edge,'data-grip':edge,onPointerDown:e=>begin(e,edge)}))))
  }
  return { Entry, Window, useWindow, WindowPreferences }
}
