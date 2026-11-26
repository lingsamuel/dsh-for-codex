import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { modeHandoffStyles } from '../../shared/web-mode-handoff.js'
import { SourceMark, SourceWordmark, sourceArtwork, sourceWordmarkArtwork } from './source-brand.jsx'

const duration = 560
const genericBadge = { id: 'codex', name: 'Codex' }

const styles = `
[data-codex-mode-brand] { display: inline-flex; align-items: center; min-width: 0; height: 24px; }
[data-codex-mode-brand], [data-codex-mode-mark] { vertical-align: middle; }
[data-codex-mode-mark] { display: inline-grid; place-items: center; }
[data-codex-mode-mark] :is(svg, img) { display: block; }
[data-codex-mode-mark] > :is([data-codex-mode-outgoing], [data-codex-mode-incoming]) {
  grid-area: 1 / 1;
  inline-size: 100%;
  block-size: 100%;
  display: grid;
  place-items: center;
}
[data-codex-mode-stack] { display: inline-grid; position: relative; min-width: 0; }
[data-codex-mode-stack] > * { grid-area: 1 / 1; width: max-content; max-width: 100%; padding-inline-end: 2px; box-sizing: border-box; }
[data-codex-mode-crop] { display: block; overflow: hidden; position: relative; }
[data-codex-mode-crop] :is(svg, img) { display: block; max-width: none; }
[data-codex-mode-crop] [data-codex-mode-word-text] { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
[data-codex-mode-badge] { display: inline-block; flex: none; padding-block: 5px; }
[data-codex-mode-badge][data-clickable] { cursor: pointer; }
[data-codex-mode-badge]:has(> [data-flipping]) { animation: codex-mode-fade-edge ${duration}ms linear both; }
[data-codex-mode-card] { display: grid; transform-style: preserve-3d; transform-origin: center; }
[data-codex-mode-card] > * { grid-area: 1 / 1; backface-visibility: hidden; }
[data-codex-mode-front] { transform: rotateY(0deg); }
[data-codex-mode-back] { transform: rotateY(180deg); }
[data-codex-mode-card][data-flipping] { animation: codex-mode-flip ${duration}ms ease-in-out both; }
[data-codex-mode-front="old"] { animation: codex-mode-hide-face ${duration}ms step-end both; }
[data-codex-mode-front="new"] { animation: codex-mode-show-face ${duration}ms step-end both; }
[data-codex-mode-outgoing] { animation: codex-mode-out ${duration}ms ease both; }
[data-codex-mode-incoming] { animation: codex-mode-in ${duration}ms ease both; }
[data-codex-mode-resizing] {
  animation: codex-mode-width ${duration}ms ease-in-out both;
}
@keyframes codex-mode-flip {
  from { transform: perspective(180px) rotateY(0deg); }
  to { transform: perspective(180px) rotateY(var(--codex-mode-turn)); }
}
/* 翻转以 ease-in-out 运行，约在 35% 和 65% 转至侧面。外层淡出可保留卡片内部的 3D 翻面。 */
@keyframes codex-mode-fade-edge {
  0%, 30%, 39%, 61%, 70%, 100% { opacity: 1; }
  33.5%, 36%, 64%, 66.5% { opacity: 0; }
}
@keyframes codex-mode-hide-face { 0% { opacity: 1; } 50%, 100% { opacity: 0; } }
@keyframes codex-mode-show-face { 0% { opacity: 0; } 50%, 100% { opacity: 1; } }
@keyframes codex-mode-out {
  0% { opacity: 1; transform: translateX(0); }
  45%, 100% { opacity: 0; transform: translateX(-6px); }
}
@keyframes codex-mode-in {
  0%, 38% { opacity: 0; transform: translateX(6px); }
  100% { opacity: 1; transform: translateX(0); }
}
@keyframes codex-mode-width {
  from { width: var(--codex-mode-width-from); }
  to { width: var(--codex-mode-width-to); }
}
`

function resize(from, to, active) {
  return {
    width: from,
    ...(active && { '--codex-mode-width-from': from + 'px', '--codex-mode-width-to': to + 'px' }),
  }
}

function BadgeCrop({ source }) {
  const badgeSource = sourceArtwork(source) ? source : genericBadge
  const { badge, badgeWidth, badgeStart, badgeTop } = sourceArtwork(badgeSource)
  return <span data-codex-mode-crop style={{ width: badgeWidth, height: 14 }}>
    {badge ? <img src={badge} width={badgeWidth} height={14} alt="" draggable={false} /> :
      <span style={{ position: 'absolute', left: -badgeStart, top: -badgeTop }}>
        <SourceWordmark source={badgeSource} includeMark={false} artworkOnly />
      </span>}
  </span>
}

function WordmarkCrop({ source }) {
  const art = sourceWordmarkArtwork(source)
  // 图片的图标已在原生 mark 插槽渲染。右侧留出裁剪余量，以免露出同幅图稿中的徽标。
  return <span data-codex-mode-crop style={{ width: art && art.badgeStart - art.wordStart - 2, height: 24 }}>
    <span style={art?.wordStart ? { position: 'absolute', left: -art.wordStart, top: -1 } : undefined}>
      <SourceWordmark source={source} includeMark={false} />
    </span>
  </span>
}

function ModeMark({ size, state, readSource }) {
  const current = useSyncExternalStore(state.subscribe, state.getSnapshot)
  const { mode, motion } = current
  const source = readSource(current, mode)
  // 鲸鱼图稿比方形图标矮，静止、动画和交接都使用同一个方形图标格。
  return <span data-codex-mode-mark aria-hidden={motion ? 'true' : undefined} style={{ width: size, height: size }}>
    {motion ? <>
      <span data-codex-mode-outgoing><SourceMark source={source} size={size} /></span>
      <span data-codex-mode-incoming onAnimationEnd={event => {
        if (motion.finishOnMark && event.target === event.currentTarget && event.animationName === 'codex-mode-in') motion.finish()
      }}><SourceMark source={readSource(current, motion.to)} size={size} /></span>
    </> : <SourceMark source={source} size={size} />}
  </span>
}

function ModeBrand({ state, readSource, toggleMenu, t }) {
  const current = useSyncExternalStore(state.subscribe, state.getSnapshot)
  const { mode, available, exclusive, pending, stale, motion } = current
  const from = readSource(current, mode)
  const to = motion && readSource(current, motion.to)
  const fromBadge = (sourceArtwork(from) ?? sourceArtwork(genericBadge)).badgeWidth
  const toBadge = to && (sourceArtwork(to) ?? sourceArtwork(genericBadge)).badgeWidth
  const clickable = available && !exclusive && !stale
  const words = useRef(null)
  useLayoutEffect(() => {
    if (!motion || !words.current) return
    const [oldWord, newWord] = words.current.children
    for (const [key, word] of [['from', oldWord], ['to', newWord]]) {
      words.current.style.setProperty(`--codex-mode-width-${key}`, word.getBoundingClientRect().width + 'px')
    }
  }, [motion])
  return <span data-codex-mode-brand>
    <span ref={words} data-codex-mode-stack data-codex-mode-resizing={motion ? '' : undefined}>
      <span data-codex-mode-outgoing={motion ? '' : undefined}><WordmarkCrop source={from} /></span>
      {motion && <span data-codex-mode-incoming><WordmarkCrop source={to} /></span>}
    </span>
    <span data-codex-mode-badge=""
      data-clickable={clickable && !pending ? '' : undefined}
      data-codex-mode-trigger={clickable && !pending ? '' : undefined}
      title={clickable && !pending ? t('mode') : undefined}
      onClick={event => {
        // 官方品牌区本身有新建会话动作。徽标只消费自己的点击。
        event.stopPropagation()
        if (clickable && !pending) toggleMenu(event.currentTarget)
      }}>
      <span data-codex-mode-card data-flipping={motion ? '' : undefined}
        data-codex-mode-resizing={motion ? '' : undefined}
        style={{ ...resize(fromBadge, toBadge, motion), '--codex-mode-turn': to?.id === 'codex' ? '360deg' : '-360deg' }}
        onAnimationEnd={event => {
          if (event.target === event.currentTarget && event.animationName === 'codex-mode-flip') motion?.finish()
        }}>
        <span data-codex-mode-front={motion ? 'old' : ''}><BadgeCrop source={from} /></span>
        {motion && <>
          <span data-codex-mode-back><BadgeCrop source={to} /></span>
          <span data-codex-mode-front="new"><BadgeCrop source={to} /></span>
        </>}
      </span>
    </span>
  </span>
}

/** 品牌显示随页面模式切换。在窄栏里继续使用原生侧栏展开控件。 */
export function installModeBrand(ctx, state, readSource, toggleMenu, t) {
  ctx.effect(() => {
    if (!document.head) return
    const style = document.createElement('style')
    style.textContent = modeHandoffStyles + styles
    document.head.append(style)
    return () => style.remove()
  })
  for (const [name, component] of [['sidebar.brand.mark', ModeMark], ['sidebar.brand.name', ModeBrand]]) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, priority: -2,
      inject: () => ({ state, readSource, toggleMenu, t }),
    }, component))
  }
}

/** 等可见徽标或折叠轨道图标的动画结束。后台标签页可能暂停 CSS 动画，届时仍要完成导航。 */
export async function playModeBrand(state, current, to) {
  if (current.mode === to || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const badge = document.querySelector('[data-codex-mode-badge]')
  const finishOnMark = !badge?.getClientRects().length
  if (finishOnMark && !document.querySelector('[data-codex-mode-mark]')?.getClientRects().length) return
  const { promise, resolve } = Promise.withResolvers()
  const timer = window.setTimeout(resolve, duration + 180)
  try {
    state.set({ ...state.getSnapshot(), motion: { to, finish: resolve, finishOnMark } })
    await promise
  } finally {
    window.clearTimeout(timer)
  }
}
