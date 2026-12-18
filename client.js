// dsh-thread-rail — browser half.
//
// A deliberately light-weight turn rail for DSH. It projects nothing on the
// client: the host adds one bounded `threadRail` projection (turn, prompt,
// answer, time, image count, and the user-message seq for deep jumps).
//
// The component mounts in the composer dock only to get a per-session React
// lifecycle, then portals a fixed rail into the conversation's right gutter:
//
//   * a quiet column of short ticks, no persistent pill or hover expansion;
//   * hover/focus previews and a searchable jump palette (body portal);
//   * scroll-spy active-turn tracking, frozen during an explicit jump;
//   * `session.loadThrough(seq)` with a `loadOlder()` fallback for deep jumps;
//   * the native rail is hidden only while our rail is actually shown, by a
//     ref-counted class on <html>; the transcript scrollbar is never touched.
//
// Browser globals are only accessed from effects and event handlers, so the
// module can be loaded (and unit tested) without a DOM until apply() runs.

window.__ModuleLoader__.load({
  id: 'dsh-thread-rail',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { createPortal } = ReactDOM
    const { useCallback, useEffect, useId, useMemo, useRef, useState } = React
    const h = React.createElement

    const MODULE_ID = 'dsh-thread-rail'
    const NAME = 'thread-rail'
    const SLOT = 'conversation.input.dock'
    const STYLE_ID = 'dsh-thread-rail-styles'
    const NATIVE_HIDE_CLASS = 'dsh-thread-rail-hide-native'
    const NATIVE_SELECTORS = 'nav[aria-label="轮次导航"], nav[aria-label="Turn navigation"]'
    const NO_PROJECTION = () => undefined

    const RAIL_WIDTH = 30
    const RAIL_TOP_PAD = 26
    const TICK_HEIGHT = 11
    const JUMP_SETTLE_MS = 100
    const JUMP_POLL_MS = 60
    const JUMP_THROUGH_SETTLE_MS = 5000
    const ACTIVE_LINE_RATIO = 0.3
    const ALIGN_OFFSET = 4
    const MIN_RAIL_BAND = 120
    const GUTTER_PADDING = 8
    const MIN_GAP_BASE = 42

    const STRINGS = {
      zh: {
        rail: '对话导航',
        search: '搜索对话',
        searchTitle: '搜索对话',
        searchPlaceholder: '搜索提问或回答…',
        turns: '{n} 轮',
        matches: '{n} / {total}',
        noMatches: '没有匹配的轮次',
        searchHint: '↑↓ 选择 · Enter 跳转 · Esc 关闭',
        turnLabel: '第 {n} 轮',
        jumpLabel: '第 {n} 轮',
        jumpLabelNamed: '第 {n} 轮：{text}',
        images: '{n} 张图片',
        noPrompt: '（无文字提问）',
        noAnswer: '（暂无回答）',
        loading: '正在加载更早的历史…',
        failed: '未能定位该轮次，请重试',
        current: '当前',
      },
      en: {
        rail: 'Conversation turns',
        search: 'Search conversation',
        searchTitle: 'Search conversation',
        searchPlaceholder: 'Search prompts or answers…',
        turns: '{n} turns',
        matches: '{n} / {total}',
        noMatches: 'No matching turns',
        searchHint: '↑↓ select · Enter jump · Esc close',
        turnLabel: 'Turn {n}',
        jumpLabel: 'Jump to turn {n}',
        jumpLabelNamed: 'Jump to turn {n}: {text}',
        images: '{n} images',
        noPrompt: '(no text prompt)',
        noAnswer: '(no answer yet)',
        loading: 'Loading earlier history…',
        failed: 'Could not locate that turn. Try again.',
        current: 'Current',
      },
    }

    function fmt(template, values) {
      return template.replace(/\{(\w+)\}/g, (_, key) => {
        const value = values[key]
        return value === undefined ? '' : String(value)
      })
    }

    function stringsForUi() {
      let lang = 'zh'
      try {
        if (typeof document !== 'undefined') lang = document.documentElement.lang || document.body?.getAttribute?.('lang') || 'zh'
      } catch {
        // fall through to zh
      }
      return (lang || 'zh').toLowerCase().startsWith('zh') ? STRINGS.zh : STRINGS.en
    }

    function requestFrame(callback) {
      if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback)
      return setTimeout(callback, 16)
    }

    function cancelFrame(id) {
      if (!id) return
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
      else clearTimeout(id)
    }

    function delay(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms))
    }

    function nextFrame() {
      return new Promise((resolve) => requestFrame(resolve))
    }

    function normalizeItems(projected, outline) {
      const primary = Array.isArray(projected) ? projected : Array.isArray(projected?.turns) ? projected.turns : null
      // Once our surface-aware projection has produced a value (including an
      // empty array), it is authoritative. Only fall back to the built-in
      // outline while the primary value has not loaded yet; otherwise a stale
      // outline entry can resurrect a reverted turn.
      const source = primary !== null ? primary : Array.isArray(outline) ? outline : []
      const byTurn = new Map()

      const absorb = (entry) => {
        if (entry === null || typeof entry !== 'object') return
        const turn = entry.turn
        if (!Number.isSafeInteger(turn) || turn < 0) return
        const prompt = typeof entry.prompt === 'string' ? entry.prompt : ''
        const answer = typeof entry.answer === 'string'
          ? entry.answer
          : typeof entry.response === 'string' ? entry.response : ''
        const images = Number.isFinite(entry.images) ? Math.max(0, Math.floor(entry.images)) : 0
        if (prompt === '' && answer === '' && images === 0) return
        byTurn.set(turn, {
          turn,
          seq: Number.isFinite(entry.seq) ? entry.seq : null,
          time: Number.isFinite(entry.time) ? entry.time : null,
          prompt,
          answer,
          images,
        })
      }

      for (const entry of source) absorb(entry)

      return Array.from(byTurn.values()).sort((a, b) => a.turn - b.turn)
    }

    function tokenizeQuery(query) {
      return query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    }

    function searchEntries(items, query) {
      const tokens = tokenizeQuery(query)
      const entries = items.map((item, index) => ({ item, ordinal: index + 1 }))
      if (tokens.length === 0) return entries
      return entries.filter(({ item }) => {
        const haystack = `${item.prompt}\n${item.answer}`.toLowerCase()
        return tokens.every((token) => haystack.includes(token))
      })
    }

    function formatClock(time) {
      if (!Number.isFinite(time)) return ''
      try {
        return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      } catch {
        return ''
      }
    }

    function findUserRow(scroller, turn) {
      if (scroller === null || scroller === undefined) return null
      const row = scroller.querySelector(`[data-chat-turn="${turn}"][data-chat-flow-kind="user"]`)
      return row
    }

    function pickActiveTurn(scroller, rows, geometry, allowedTurns, items) {
      if (items.length === 0) return null
      // While the transcript is at its tail, the newest turn is the useful
      // highlight even if its prompt has not crossed the reading line yet.
      // Reading the scroll metrics (rather than a private DOM flag) also
      // avoids racing the chat view's own attribute update after a scroll.
      const maxScroll = scroller.scrollHeight - scroller.clientHeight
      if (maxScroll - scroller.scrollTop <= 64) return items[items.length - 1].turn

      const line = geometry.bandTop + (geometry.bandBottom - geometry.bandTop) * ACTIVE_LINE_RATIO
      const visible = []
      for (const row of rows) {
        const turn = Number(row.getAttribute('data-chat-turn'))
        if (!Number.isSafeInteger(turn) || !allowedTurns.has(turn)) continue
        const rect = row.getBoundingClientRect()
        if (rect.height <= 0) continue
        visible.push({ turn, top: rect.top })
      }
      if (visible.length === 0) return null
      visible.sort((a, b) => a.top - b.top)
      let active = null
      for (const entry of visible) {
        if (entry.top <= line) active = entry.turn
        else break
      }
      return active === null ? visible[0].turn : active
    }

    function alignRow(scroller, row, geometryRef) {
      if (!scroller || !row) return
      const scrollerRect = scroller.getBoundingClientRect()
      if (scrollerRect.height <= 0) return
      const geometry = geometryRef.current
      let targetTop
      if (geometry !== null) {
        const bandHeight = Math.max(0, geometry.bandBottom - geometry.bandTop)
        // Land just above the same line the scroll-spy reads. A jump then
        // survives the hand-off back to scroll tracking even when several
        // short turns sit close together.
        targetTop = geometry.bandTop + bandHeight * ACTIVE_LINE_RATIO - ALIGN_OFFSET
      } else {
        targetTop = scrollerRect.top + 24
      }
      const rowRect = row.getBoundingClientRect()
      const delta = rowRect.top - targetTop
      if (Math.abs(delta) > 1) {
        scroller.scrollTop = Math.max(0, scroller.scrollTop + delta)
      }
    }

    async function waitForOlderIdle(session, token, tokenRef) {
      const start = Date.now()
      while (Date.now() - start < 6000) {
        if (tokenRef.current !== token) return
        const snapshot = typeof session.getSnapshot === 'function' ? session.getSnapshot() : null
        if (snapshot === null || snapshot.loadingOlder !== true) return
        await delay(40)
      }
    }

    function waitForUserRow(scroller, turn, token, tokenRef, timeoutMs) {
      return new Promise((resolve) => {
        const deadline = Date.now() + timeoutMs
        const attempt = () => {
          if (tokenRef.current !== token) {
            resolve(null)
            return
          }
          const row = findUserRow(scroller, turn)
          if (row !== null) {
            resolve(row)
            return
          }
          if (Date.now() >= deadline) {
            resolve(null)
            return
          }
          setTimeout(attempt, JUMP_POLL_MS)
        }
        attempt()
      })
    }

    function sameGeometry(left, right) {
      if (left === null || right === null) return left === right
      return left.left === right.left
        && left.centerY === right.centerY
        && left.bandTop === right.bandTop
        && left.bandBottom === right.bandBottom
        && left.maxListHeight === right.maxListHeight
    }

    function ensureStyles() {
      try {
        if (typeof document === 'undefined') return
        if (document.getElementById(STYLE_ID) !== null) return
        const style = document.createElement('style')
        style.id = STYLE_ID
        style.dataset.plugin = MODULE_ID
        style.textContent = cssText()
        const parent = document.head || document.documentElement
        if (parent) parent.appendChild(style)
      } catch {
        // Visual polish is optional; never fail plugin boot over CSS.
      }
    }

    let nativeHideRefs = 0
    function hideNativeRail() {
      if (typeof document === 'undefined') return
      nativeHideRefs += 1
      if (nativeHideRefs === 1) document.documentElement.classList.add(NATIVE_HIDE_CLASS)
    }

    function releaseNativeRail() {
      if (typeof document === 'undefined') return
      nativeHideRefs = Math.max(0, nativeHideRefs - 1)
      if (nativeHideRefs === 0) document.documentElement.classList.remove(NATIVE_HIDE_CLASS)
    }

    function SearchIcon({ size = 14 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': true,
        focusable: 'false',
      },
      h('path', {
        d: 'M7.25 12.5a5.25 5.25 0 1 1 0-10.5 5.25 5.25 0 0 1 0 10.5Zm0-1.4a3.85 3.85 0 1 0 0-7.7 3.85 3.85 0 0 0 0 7.7Zm3.9-.6 2.7 2.7',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    function ThreadRail(props) {
      const t = stringsForUi()
      const useProjection = typeof props.useProjection === 'function' ? props.useProjection : NO_PROJECTION
      const projected = useProjection('threadRail')
      const outline = useProjection('turnOutline')
      const items = useMemo(() => normalizeItems(projected, outline), [projected, outline])
      const hasPrimary = Array.isArray(projected) || Array.isArray(projected?.turns)
      const outlineStale = useMemo(() => {
        if (!hasPrimary) return false
        const known = new Set(items.map((item) => item.turn))
        // If the built-in outline still names turns that our surface-aware
        // projection has removed, it is stale. Suppress the native navigator
        // even when our rail is not visible, so it cannot expose cut turns.
        return normalizeItems(undefined, outline).some((item) => !known.has(item.turn))
      }, [hasPrimary, items, outline])
      const allowedTurns = useMemo(() => new Set(items.map((item) => item.turn)), [items])
      const sessionId = props.sessionId
      const sessionsService = props.sessionsService
      const paletteId = useId()

      const [geometry, setGeometry] = useState(null)
      const [activeTurn, setActiveTurn] = useState(null)
      const [previewTurn, setPreviewTurn] = useState(null)
      const [paletteOpen, setPaletteOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [highlightIndex, setHighlightIndex] = useState(0)
      const [jumpingTarget, setJumpingTarget] = useState(null)
      const [jumpFailed, setJumpFailed] = useState(false)

      const anchorRef = useRef(null)
      const searchBtnRef = useRef(null)
      const searchInputRef = useRef(null)
      const listRef = useRef(null)
      const scrollerRef = useRef(null)
      const scrollportRef = useRef(null)
      const geometryRef = useRef(geometry)
      const activeSyncRef = useRef(null)
      const pinnedRef = useRef(false)
      const jumpTokenRef = useRef(0)
      const requestMeasureRef = useRef(() => {})

      geometryRef.current = geometry
      const showRail = geometry !== null && items.length >= 2
      const suppressNativeRail = showRail || outlineStale

      const previewIndex = previewTurn === null ? -1 : items.findIndex((item) => item.turn === previewTurn)
      const previewEntry = previewIndex >= 0 ? items[previewIndex] : null
      const activeIndex = activeTurn === null ? -1 : items.findIndex((item) => item.turn === activeTurn)
      const matches = useMemo(() => searchEntries(items, query), [items, query])
      const safeHighlight = matches.length === 0
        ? 0
        : Math.min(Math.max(highlightIndex, 0), matches.length - 1)

      /* ---------------------------------------------------------------- */
      /* Session reset                                                    */
      /* ---------------------------------------------------------------- */
      useEffect(() => {
        setActiveTurn(null)
        setPreviewTurn(null)
        setPaletteOpen(false)
        setQuery('')
        setHighlightIndex(0)
        setJumpingTarget(null)
        setJumpFailed(false)
        pinnedRef.current = false
        return () => {
          jumpTokenRef.current += 1
          pinnedRef.current = false
        }
      }, [sessionId])

      /* ---------------------------------------------------------------- */
      /* Geometry: find the real conversation scroller via the dock anchor */
      /* ---------------------------------------------------------------- */
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        let disposed = false
        let frame = 0
        let poll = 0
        let observer = null
        const observed = new Set()

        const applyGeometry = (next) => {
          geometryRef.current = next
          setGeometry((previous) => sameGeometry(previous, next) ? previous : next)
        }

        const measure = () => {
          if (disposed) return
          const anchor = anchorRef.current
          if (!anchor) return
          const scroller = anchor.closest('[data-conversation-scroll]')
          if (!scroller) {
            scrollportRef.current = null
            applyGeometry(null)
            return
          }
          scrollportRef.current = scroller
          const flow = scroller.querySelector('[data-chat-flow]')
          const composer = scroller.querySelector('[data-composer-seat]')

          if (observer !== null) {
            const targets = [scroller, flow, composer].filter(Boolean)
            for (const element of Array.from(observed)) {
              if (!targets.includes(element)) {
                observer.unobserve(element)
                observed.delete(element)
              }
            }
            for (const element of targets) {
              if (!observed.has(element)) {
                observer.observe(element)
                observed.add(element)
              }
            }
          }

          if (!flow) {
            applyGeometry(null)
            return
          }
          const scrollerRect = scroller.getBoundingClientRect()
          const flowRect = flow.getBoundingClientRect()
          if (scrollerRect.width <= 0 || scrollerRect.height <= 0 || flowRect.width <= 0) {
            applyGeometry(null)
            return
          }

          const scrollbar = Math.max(0, Math.round(scroller.offsetWidth - scroller.clientWidth))
          const gap = scrollerRect.right - flowRect.right
          const composerRect = composer ? composer.getBoundingClientRect() : null
          const top = scrollerRect.top + 12
          let bottom = scrollerRect.bottom - 12
          if (composerRect !== null && composerRect.height > 0) {
            bottom = Math.min(bottom, composerRect.top - 12)
          }
          const left = Math.round(flowRect.right + GUTTER_PADDING)
          const bandHeight = bottom - top
          if (gap < MIN_GAP_BASE + scrollbar || bandHeight < MIN_RAIL_BAND) {
            applyGeometry(null)
            return
          }
          if (left + RAIL_WIDTH > scrollerRect.right - 2) {
            applyGeometry(null)
            return
          }

          const next = {
            left,
            centerY: Math.round(top + bandHeight / 2),
            bandTop: Math.round(top),
            bandBottom: Math.round(bottom),
            maxListHeight: Math.max(72, Math.round(Math.min(420, bandHeight - RAIL_TOP_PAD - 12))),
          }
          applyGeometry(next)
        }

        const schedule = () => {
          if (disposed || frame !== 0) return
          frame = requestFrame(() => {
            frame = 0
            measure()
          })
        }

        if (typeof ResizeObserver !== 'undefined') observer = new ResizeObserver(schedule)
        requestMeasureRef.current = schedule
        schedule()
        poll = window.setInterval(schedule, 700)
        window.addEventListener('resize', schedule)
        return () => {
          disposed = true
          if (requestMeasureRef.current === schedule) requestMeasureRef.current = () => {}
          window.clearInterval(poll)
          window.removeEventListener('resize', schedule)
          if (frame !== 0) cancelFrame(frame)
          if (observer !== null) observer.disconnect()
        }
      }, [sessionId])

      /* Re-measure when the number of turns grows/shrinks. */
      useEffect(() => {
        requestMeasureRef.current()
      }, [items.length, sessionId])

      /* ---------------------------------------------------------------- */
      /* Native rail hide (ref-counted; also suppresses stale native data) */
      /* ---------------------------------------------------------------- */
      useEffect(() => {
        if (!suppressNativeRail) return undefined
        hideNativeRail()
        return releaseNativeRail
      }, [suppressNativeRail])

      /* If the rail disappears while the palette is open, close the palette. */
      useEffect(() => {
        if (!showRail) {
          setPaletteOpen(false)
          setQuery('')
          setHighlightIndex(0)
          setPreviewTurn(null)
        }
      }, [showRail])

      /* ---------------------------------------------------------------- */
      /* Active-turn tracking (freezes during a jump)                      */
      /* ---------------------------------------------------------------- */
      useEffect(() => {
        if (!showRail) {
          activeSyncRef.current = null
          return undefined
        }
        const scroller = scrollportRef.current
        if (!scroller) return undefined
        let frame = 0
        let disposed = false

        const sync = () => {
          frame = 0
          if (disposed) return
          if (pinnedRef.current) return
          const geom = geometryRef.current
          if (geom === null) return
          const rows = scroller.querySelectorAll('[data-chat-turn][data-chat-flow-kind="user"]')
          const next = pickActiveTurn(scroller, rows, geom, allowedTurns, items)
          if (next !== null) {
            setActiveTurn((previous) => previous === next ? previous : next)
          }
        }
        const schedule = () => {
          if (disposed || frame !== 0) return
          frame = requestFrame(sync)
        }

        activeSyncRef.current = schedule
        const onScroll = () => schedule()
        // A click-initiated jump pins the highlight to its destination. The
        // next real user scroll gesture releases the pin; scroll events caused
        // by the jump itself never do (they are indistinguishable from other
        // programmatic scrolling, so only intent events are used here).
        const unpin = () => {
          if (!pinnedRef.current) return
          pinnedRef.current = false
          schedule()
        }
        const intentEvents = [
          ['wheel', { passive: true }],
          ['touchmove', { passive: true }],
          ['pointerdown', { passive: true }],
          ['keydown', undefined],
        ]
        scroller.addEventListener('scroll', onScroll, { passive: true })
        for (const [type, options] of intentEvents) scroller.addEventListener(type, unpin, options)
        schedule()
        return () => {
          disposed = true
          if (activeSyncRef.current === schedule) activeSyncRef.current = null
          scroller.removeEventListener('scroll', onScroll)
          for (const [type, options] of intentEvents) scroller.removeEventListener(type, unpin, options)
          if (frame !== 0) cancelFrame(frame)
        }
      }, [showRail, items, allowedTurns, geometry, sessionId])

      /* ---------------------------------------------------------------- */
      /* Palette highlighting and focus                                    */
      /* ---------------------------------------------------------------- */
      useEffect(() => {
        if (!paletteOpen) return
        setHighlightIndex((previous) => {
          const next = matches.length === 0 ? 0 : Math.min(Math.max(previous, 0), matches.length - 1)
          return next === previous ? previous : next
        })
      }, [paletteOpen, matches])

      useEffect(() => {
        if (!paletteOpen) return undefined
        const id = requestFrame(() => {
          const input = searchInputRef.current
          if (input !== null) {
            input.focus()
            if (typeof input.select === 'function') input.select()
          }
        })
        return () => cancelFrame(id)
      }, [paletteOpen])

      useEffect(() => {
        if (!paletteOpen) return
        const list = listRef.current
        if (list === null) return
        const option = list.querySelector(`[data-dtr-option="${safeHighlight}"]`)
        if (option === null) return
        const listRect = list.getBoundingClientRect()
        const optionRect = option.getBoundingClientRect()
        if (optionRect.height <= 0 || listRect.height <= 0) return
        if (optionRect.top < listRect.top) list.scrollTop -= listRect.top - optionRect.top
        else if (optionRect.bottom > listRect.bottom) list.scrollTop += optionRect.bottom - listRect.bottom
      }, [paletteOpen, safeHighlight, matches.length])

      /* Keep the active mark visible inside the thin rail scroller. */
      useEffect(() => {
        if (!showRail || activeTurn === null) return
        const scroller = scrollerRef.current
        if (scroller === null) return
        const option = scroller.querySelector(`[data-dtr-turn="${activeTurn}"]`)
        if (option === null) return
        const scrollerRect = scroller.getBoundingClientRect()
        const optionRect = option.getBoundingClientRect()
        if (scrollerRect.height <= 0 || optionRect.height <= 0) return
        const padding = 12
        if (optionRect.top < scrollerRect.top + padding) {
          scroller.scrollTop -= scrollerRect.top + padding - optionRect.top
        } else if (optionRect.bottom > scrollerRect.bottom - padding) {
          scroller.scrollTop += optionRect.bottom - (scrollerRect.bottom - padding)
        }
      }, [showRail, activeTurn, items.length])

      /* ---------------------------------------------------------------- */
      /* Actions                                                           */
      /* ---------------------------------------------------------------- */
      const jumpTo = useCallback(async (item) => {
        const token = jumpTokenRef.current + 1
        jumpTokenRef.current = token
        pinnedRef.current = true

        setPaletteOpen(false)
        setQuery('')
        setHighlightIndex(0)
        setPreviewTurn(null)
        setJumpFailed(false)
        setJumpingTarget(item.turn)

        const scroller = scrollportRef.current
          ?? anchorRef.current?.closest('[data-conversation-scroll]')
          ?? null
        if (scroller === null) {
          if (jumpTokenRef.current === token) {
            setJumpingTarget(null)
            setJumpFailed(true)
            pinnedRef.current = false
          }
          return
        }

        try {
          let row = findUserRow(scroller, item.turn)
          if (row === null) {
            let session = null
            try {
              session = sessionsService?.binding?.(sessionId)?.session ?? null
            } catch {
              session = null
            }
            if (session === null) throw new Error('session unavailable')

            await waitForOlderIdle(session, token, jumpTokenRef)
            if (jumpTokenRef.current !== token) return

            if (typeof session.loadThrough === 'function' && Number.isFinite(item.seq)) {
              try {
                await session.loadThrough(item.seq)
              } catch {
                // fall through to the older-history loop / DOM polling
              }
              if (jumpTokenRef.current !== token) return
              // ChatView assembles the paged window asynchronously after
              // loadThrough resolves; give the DOM a short window before
              // spending a fallback page.
              row = await waitForUserRow(scroller, item.turn, token, jumpTokenRef, JUMP_THROUGH_SETTLE_MS)
            }

            if (row === null && typeof session.loadOlder === 'function') {
              for (let attempt = 0; attempt < 12; attempt += 1) {
                if (jumpTokenRef.current !== token) return
                row = findUserRow(scroller, item.turn)
                if (row !== null) break
                const snapshot = typeof session.getSnapshot === 'function' ? session.getSnapshot() : null
                if (snapshot !== null) {
                  if (snapshot.hasMore !== true) break
                  if (snapshot.loadingOlder === true) {
                    await waitForOlderIdle(session, token, jumpTokenRef)
                    await nextFrame()
                    continue
                  }
                }
                try {
                  await session.loadOlder()
                } catch {
                  break
                }
                await waitForOlderIdle(session, token, jumpTokenRef)
                await nextFrame()
                if (jumpTokenRef.current !== token) return
              }
            }

            if (row === null) {
              row = await waitForUserRow(scroller, item.turn, token, jumpTokenRef, 3000)
            }
          }

          if (jumpTokenRef.current !== token) return
          if (row === null) throw new Error('turn row not found')

          alignRow(scroller, row, geometryRef)
          await nextFrame()
          if (jumpTokenRef.current !== token) return
          alignRow(scroller, findUserRow(scroller, item.turn) ?? row, geometryRef)
          await delay(JUMP_SETTLE_MS)
          if (jumpTokenRef.current !== token) return
          alignRow(scroller, findUserRow(scroller, item.turn) ?? row, geometryRef)
          await nextFrame()
          if (jumpTokenRef.current !== token) return
          alignRow(scroller, findUserRow(scroller, item.turn) ?? row, geometryRef)

          setActiveTurn(item.turn)
          setJumpingTarget(null)
          setJumpFailed(false)
          pinnedRef.current = true
        } catch {
          if (jumpTokenRef.current !== token) return
          setJumpingTarget(null)
          setJumpFailed(true)
          pinnedRef.current = false
          activeSyncRef.current?.()
        }
      }, [sessionId, sessionsService])

      const closePalette = useCallback(() => {
        setPaletteOpen(false)
        setQuery('')
        setHighlightIndex(0)
        requestFrame(() => {
          const button = searchBtnRef.current
          if (button !== null && typeof button.focus === 'function') button.focus()
        })
      }, [])

      const openPalette = useCallback((event) => {
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
        setPreviewTurn(null)
        setQuery('')
        const currentIndex = activeTurn === null ? -1 : items.findIndex((item) => item.turn === activeTurn)
        setHighlightIndex(currentIndex >= 0 ? currentIndex : 0)
        setPaletteOpen(true)
      }, [activeTurn, items])

      const selectEntry = useCallback((entry) => {
        closePalette()
        void jumpTo(entry.item)
      }, [closePalette, jumpTo])

      const handleSearchKeyDown = useCallback((event) => {
        if (event.nativeEvent?.isComposing || event.keyCode === 229) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          event.stopPropagation()
          if (matches.length === 0) return
          setHighlightIndex((previous) => {
            const current = Math.min(Math.max(previous, 0), matches.length - 1)
            return event.key === 'ArrowDown'
              ? (current + 1) % matches.length
              : (current - 1 + matches.length) % matches.length
          })
        } else if (event.key === 'Enter') {
          event.preventDefault()
          event.stopPropagation()
          const entry = matches[safeHighlight]
          if (entry) selectEntry(entry)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closePalette()
        }
      }, [matches, safeHighlight, selectEntry, closePalette])

      const handlePaletteKeyDown = useCallback((event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closePalette()
        }
      }, [closePalette])

      const handleRootKeyDown = useCallback((event) => {
        if (event.key === 'Escape') {
          if (paletteOpen) {
            event.stopPropagation()
            closePalette()
          } else if (previewTurn !== null) {
            event.stopPropagation()
            setPreviewTurn(null)
          }
          return
        }
        if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !paletteOpen) {
          const target = event.target
          const tag = target && typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
          if (tag === 'input' || tag === 'textarea' || target?.isContentEditable === true) return
          event.preventDefault()
          event.stopPropagation()
          openPalette(event)
        }
      }, [paletteOpen, previewTurn, closePalette, openPalette])

      const onSearchButtonClick = useCallback((event) => {
        event.stopPropagation()
        openPalette(event)
      }, [openPalette])

      /* ---------------------------------------------------------------- */
      /* Derived portal layout                                             */
      /* ---------------------------------------------------------------- */
      let previewStyle = null
      if (previewEntry !== null && geometry !== null && typeof window !== 'undefined' && !paletteOpen && jumpingTarget === null) {
        const width = Math.max(180, Math.min(360, geometry.left - 22))
        previewStyle = {
          left: Math.max(8, geometry.left - width - 14),
          top: geometry.bandTop + 8,
          width,
          maxHeight: Math.max(100, Math.min(260, geometry.bandBottom - geometry.bandTop - 16)),
        }
      }

      let paletteStyle = null
      if (paletteOpen && geometry !== null && typeof window !== 'undefined') {
        const availableHeight = geometry.bandBottom - geometry.bandTop - 8
        const maxHeight = Math.min(560, Math.max(160, availableHeight))
        const width = Math.min(430, Math.max(240, window.innerWidth - 32))
        const left = Math.max(8, geometry.left - width - 14)
        const top = availableHeight >= maxHeight
          ? geometry.bandTop + 4
          : Math.max(8, geometry.bandBottom - maxHeight - 8)
        paletteStyle = { left, top, width, maxHeight }
      }

      let noticeStyle = null
      const noticeText = jumpingTarget !== null
        ? t.loading
        : jumpFailed ? t.failed : null
      if (noticeText !== null && geometry !== null && typeof window !== 'undefined') {
        noticeStyle = {
          top: geometry.bandTop + 6,
          right: Math.max(8, window.innerWidth - geometry.left + 14),
        }
      }

      /* ---------------------------------------------------------------- */
      /* Portal content                                                    */
      /* ---------------------------------------------------------------- */
      let previewNode = null
      if (previewStyle !== null && previewEntry !== null) {
        const clock = formatClock(previewEntry.time)
        previewNode = h('div', {
          className: 'dtr-preview',
          style: previewStyle,
          'aria-hidden': 'true',
        },
        h('div', { className: 'dtr-previewMeta' },
          h('span', null, fmt(t.turnLabel, { n: previewIndex + 1 })),
          clock !== '' ? h('span', { className: 'dtr-previewSep' }, '·') : null,
          clock !== '' ? h('span', null, clock) : null,
          previewEntry.images > 0 ? h('span', { className: 'dtr-previewSep' }, '·') : null,
          previewEntry.images > 0 ? h('span', null, fmt(t.images, { n: previewEntry.images })) : null
        ),
        h('div', { className: 'dtr-previewPrompt' }, previewEntry.prompt || t.noPrompt),
        previewEntry.answer !== ''
          ? h('div', { className: 'dtr-previewAnswer' }, previewEntry.answer)
          : h('div', { className: 'dtr-previewAnswer' }, t.noAnswer))
      }

      const paletteNode = paletteOpen && paletteStyle !== null
        ? [
            h('div', {
              key: 'dtr-scrim',
              className: 'dtr-scrim',
              onClick: closePalette,
              'aria-hidden': 'true',
            }),
            h('section', {
              key: 'dtr-palette',
              className: 'dtr-palette',
              style: paletteStyle,
              role: 'dialog',
              'aria-label': t.searchTitle,
              onKeyDown: handlePaletteKeyDown,
            },
            h('div', { className: 'dtr-palHead' },
              h('span', { className: 'dtr-palTitle' }, t.searchTitle),
              h('span', { className: 'dtr-palCount' }, query.trim() !== ''
                ? fmt(t.matches, { n: matches.length, total: items.length })
                : fmt(t.turns, { n: items.length }))
            ),
            h('div', { className: 'dtr-searchWrap' },
              h(SearchIcon, { size: 14 }),
              h('input', {
                ref: searchInputRef,
                className: 'dtr-input',
                value: query,
                placeholder: t.searchPlaceholder,
                'aria-label': t.search,
                role: 'combobox',
                'aria-autocomplete': 'list',
                'aria-expanded': true,
                'aria-controls': `${paletteId}-list`,
                'aria-activedescendant': matches.length > 0 ? `${paletteId}-opt-${safeHighlight}` : undefined,
                autoComplete: 'off',
                spellCheck: false,
                onChange: (event) => {
                  setQuery(event.target.value)
                  setHighlightIndex(0)
                },
                onKeyDown: handleSearchKeyDown,
              })
            ),
            h('div', {
              className: 'dtr-list',
              ref: listRef,
              id: `${paletteId}-list`,
              role: 'listbox',
              'aria-label': t.searchTitle,
            },
            matches.length === 0
              ? h('div', { className: 'dtr-empty' }, t.noMatches)
              : matches.map((entry, index) => {
                const isCurrent = entry.item.turn === activeTurn
                const isSelected = index === safeHighlight
                return h('button', {
                  key: entry.item.turn,
                  type: 'button',
                  role: 'option',
                  id: `${paletteId}-opt-${index}`,
                  className: 'dtr-option'
                    + (isCurrent ? ' dtr-option-current' : '')
                    + (isSelected ? ' dtr-option-selected' : ''),
                  'aria-selected': isSelected,
                  'data-dtr-option': index,
                  onMouseEnter: () => setHighlightIndex(index),
                  onMouseDown: (event) => event.preventDefault(),
                  onClick: () => selectEntry(entry),
                },
                h('span', { className: 'dtr-ord' }, `#${entry.ordinal}`),
                h('span', { className: 'dtr-optBody' },
                  h('span', { className: 'dtr-optPrompt' }, entry.item.prompt || t.noPrompt),
                  h('span', { className: 'dtr-optAnswer' }, entry.item.answer || t.noAnswer)
                ),
                isCurrent ? h('span', { className: 'dtr-badge' }, t.current) : null)
              })),
            h('div', { className: 'dtr-palFoot' }, t.searchHint)
            ),
          ]
        : null

      const noticeNode = noticeText !== null && noticeStyle !== null
        ? h('div', {
            className: 'dtr-notice' + (jumpFailed ? ' dtr-notice-error' : ''),
            style: noticeStyle,
            role: 'status',
            'aria-live': 'polite',
          }, noticeText)
        : null

      const railNode = showRail
        ? h(React.Fragment, null,
            h('nav', {
              className: 'dtr-root' + (paletteOpen ? ' dtr-open' : ''),
              style: {
                left: geometry.left,
                top: geometry.centerY,
                transform: 'translateY(-50%)',
              },
              'aria-label': t.rail,
              onKeyDown: handleRootKeyDown,
              onMouseLeave: () => setPreviewTurn(null),
            },
            h('button', {
              ref: searchBtnRef,
              type: 'button',
              className: 'dtr-searchBtn',
              title: t.search,
              'aria-label': t.search,
              'aria-haspopup': 'dialog',
              'aria-expanded': paletteOpen,
              onClick: onSearchButtonClick,
            }, h(SearchIcon, { size: 14 })),
            h('div', {
              ref: scrollerRef,
              className: 'dtr-scroller'
                + (activeIndex > 0 ? ' dtr-fade-top' : '')
                + (activeIndex >= 0 && activeIndex < items.length - 1 ? ' dtr-fade-bottom' : ''),
              style: { maxHeight: geometry.maxListHeight },
            },
            items.map((item, index) => {
              const ordinal = index + 1
              const isActive = item.turn === activeTurn
              const isBusy = item.turn === jumpingTarget
              const labelText = item.prompt
                || (item.images > 0 ? fmt(t.images, { n: item.images }) : t.noPrompt)
              const label = labelText === ''
                ? fmt(t.jumpLabel, { n: ordinal })
                : fmt(t.jumpLabelNamed, { n: ordinal, text: labelText.slice(0, 36) })
              return h('button', {
                key: item.turn,
                type: 'button',
                className: 'dtr-tickBtn'
                  + (isActive ? ' dtr-on' : '')
                  + (isBusy ? ' dtr-busy' : ''),
                'aria-label': label,
                'aria-current': isActive ? 'true' : undefined,
                'data-dtr-turn': item.turn,
                'data-dtr-active': isActive ? 'true' : undefined,
                'data-dtr-busy': isBusy ? 'true' : undefined,
                onClick: () => { void jumpTo(item) },
                onPointerEnter: () => setPreviewTurn(item.turn),
                onPointerLeave: () => setPreviewTurn((previous) => previous === item.turn ? null : previous),
                onFocus: () => setPreviewTurn(item.turn),
                onBlur: () => setPreviewTurn((previous) => previous === item.turn ? null : previous),
              }, h('span', { className: 'dtr-bar', 'aria-hidden': 'true' }))
            }))),
            previewNode,
            paletteNode,
            noticeNode
          )
        : null

      return h(React.Fragment, null,
        h('span', { ref: anchorRef, className: 'dtr-anchor', 'aria-hidden': 'true' }),
        showRail && typeof document !== 'undefined' && document.body
          ? createPortal(railNode, document.body)
          : null)
    }

    function apply(ctx) {
      ensureStyles()
      try {
        ctx.slots.inject(SLOT, () => ctx.slots.register({
          name: SLOT,
          id: NAME,
          order: 40,
          inject: () => ({ sessionsService: ctx.sessions }),
        }, ThreadRail))
      } catch (error) {
        try {
          console.warn('[thread-rail] slot registration failed:', error)
        } catch {
          // ignore
        }
      }
    }

    function cssText() {
      return `
.dtr-anchor{display:none!important}
.dtr-root{position:fixed;z-index:18;box-sizing:border-box;width:${RAIL_WIDTH}px;padding-top:${RAIL_TOP_PAD}px;font-family:inherit;pointer-events:auto;user-select:none}
.dtr-searchBtn{position:absolute;top:0;left:3px;display:grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-tertiary);opacity:0;pointer-events:none;cursor:pointer;transition:opacity 120ms ease,background-color 120ms ease,color 120ms ease}
.dtr-root:hover .dtr-searchBtn,.dtr-root:focus-within .dtr-searchBtn,.dtr-root.dtr-open .dtr-searchBtn{opacity:1;pointer-events:auto}
.dtr-searchBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dtr-searchBtn:focus-visible{outline:2px solid var(--dsw-focus-ring-color,#4d9fff);outline-offset:1px}
.dtr-scroller{box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-end;width:100%;padding:4px 0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none}
.dtr-scroller::-webkit-scrollbar{width:0;height:0}
.dtr-scroller.dtr-fade-top{-webkit-mask-image:linear-gradient(to bottom,transparent 0,#000 16px,#000 100%);mask-image:linear-gradient(to bottom,transparent 0,#000 16px,#000 100%)}
.dtr-scroller.dtr-fade-bottom{-webkit-mask-image:linear-gradient(to bottom,#000 0,#000 calc(100% - 16px),transparent 100%);mask-image:linear-gradient(to bottom,#000 0,#000 calc(100% - 16px),transparent 100%)}
.dtr-scroller.dtr-fade-top.dtr-fade-bottom{-webkit-mask-image:linear-gradient(to bottom,transparent 0,#000 16px,#000 calc(100% - 16px),transparent 100%);mask-image:linear-gradient(to bottom,transparent 0,#000 16px,#000 calc(100% - 16px),transparent 100%)}
.dtr-tickBtn{box-sizing:border-box;display:flex;flex:none;align-items:center;justify-content:flex-end;width:${RAIL_WIDTH}px;min-width:${RAIL_WIDTH}px;height:${TICK_HEIGHT}px;margin:0;padding:0 4px 0 0;border:0;border-radius:6px;background:transparent;outline:none;cursor:pointer}
.dtr-tickBtn:focus-visible{outline:2px solid var(--dsw-focus-ring-color,#4d9fff);outline-offset:-1px}
.dtr-bar{display:block;width:12px;height:2px;border-radius:2px;background:var(--dsw-alias-label-tertiary);opacity:.62;pointer-events:none;transition:width 140ms ease,height 140ms ease,opacity 140ms ease,background-color 140ms ease}
.dtr-tickBtn:hover .dtr-bar{width:18px;background:var(--dsw-alias-label-secondary);opacity:.9}
.dtr-tickBtn.dtr-on .dtr-bar{width:22px;height:3px;background:var(--dsw-alias-label-primary);opacity:1}
.dtr-tickBtn.dtr-busy .dtr-bar{width:22px;background:var(--dsw-alias-label-primary);opacity:1;animation:dtr-pulse 950ms ease-in-out infinite}
@keyframes dtr-pulse{0%,100%{opacity:.3}50%{opacity:1}}
.dtr-preview{position:fixed;z-index:18;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-panel);overflow:hidden;pointer-events:none;font-size:12px;line-height:1.5}
.dtr-previewMeta{display:flex;align-items:center;gap:6px;overflow:hidden;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;white-space:nowrap;text-overflow:ellipsis}
.dtr-previewSep{opacity:.5}
.dtr-previewPrompt{display:-webkit-box;overflow:hidden;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;overflow-wrap:anywhere;white-space:pre-wrap;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.dtr-previewAnswer{display:-webkit-box;overflow:hidden;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;white-space:pre-wrap;-webkit-box-orient:vertical;-webkit-line-clamp:3}
.dtr-notice{position:fixed;z-index:18;box-sizing:border-box;max-width:240px;padding:6px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-secondary);box-shadow:var(--dsw-elevation-panel);font-size:12px;line-height:18px;pointer-events:none;opacity:0;animation:dtr-notice-in 160ms ease 260ms forwards}
.dtr-notice.dtr-notice-error{color:var(--dsw-alias-state-error-primary);opacity:1;animation:none}
@keyframes dtr-notice-in{from{opacity:0;transform:translateY(-2px)}to{opacity:1;transform:none}}
.dtr-scrim{position:fixed;inset:0;z-index:19;background:transparent}
.dtr-palette{position:fixed;z-index:19;box-sizing:border-box;display:flex;flex-direction:column;min-height:0;overflow:hidden;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-panel);font-size:13px;line-height:1.45}
.dtr-palHead{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dtr-palTitle{overflow:hidden;color:var(--dsw-alias-label-primary);font-weight:600;text-overflow:ellipsis;white-space:nowrap}
.dtr-palCount{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px}
.dtr-searchWrap{display:flex;align-items:center;gap:8px;margin:8px 10px 6px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-tertiary)}
.dtr-searchWrap:focus-within{border-color:var(--dsw-focus-ring-color,#4d9fff)}
.dtr-input{flex:1;min-width:0;height:34px;padding:0;border:0;outline:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit}
.dtr-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.dtr-list{flex:1 1 auto;min-height:0;margin:0 6px;padding:0 0 6px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
.dtr-option{box-sizing:border-box;display:flex;align-items:flex-start;gap:8px;width:100%;margin:0;padding:7px 8px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dtr-option[aria-selected="true"]{background:var(--dsw-alias-interactive-bg-hover)}
.dtr-ord{flex:none;min-width:20px;padding-top:1px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:18px;font-variant-numeric:tabular-nums}
.dtr-option-current .dtr-ord{color:var(--dsw-alias-label-primary);font-weight:600}
.dtr-optBody{display:flex;flex:1;flex-direction:column;gap:2px;min-width:0}
.dtr-optPrompt{overflow:hidden;color:var(--dsw-alias-label-primary);text-overflow:ellipsis;white-space:nowrap}
.dtr-optAnswer{overflow:hidden;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.dtr-badge{flex:none;margin-top:1px;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-size:10px;line-height:16px}
.dtr-empty{padding:20px 12px;color:var(--dsw-alias-label-tertiary);font-size:12px;text-align:center}
.dtr-palFoot{flex:none;padding:7px 12px;overflow:hidden;border-top:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;white-space:nowrap;text-overflow:ellipsis}
html.${NATIVE_HIDE_CLASS} ${NATIVE_SELECTORS}{display:none!important}
@media (prefers-reduced-motion:reduce){
.dtr-searchBtn,.dtr-bar{transition:none}
.dtr-tickBtn.dtr-busy .dtr-bar{animation:none;opacity:1}
.dtr-notice{animation:none;opacity:1}
}
`
    }

    return {
      name: NAME,
      inject: ['slots', 'sessions'],
      apply,
      __test: {
        normalizeItems,
        searchEntries,
        pickActiveTurn,
        formatClock,
        findUserRow,
        strings: STRINGS,
        alignRow,
      },
    }
  },
})
