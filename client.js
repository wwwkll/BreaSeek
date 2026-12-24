/**
 * BreaSeek Client half: the per-session mode selector in the composer tool row.
 *
 * The user owns one of three modes per session: off, research (existing
 * BreaSeek orchestration), or dev (the coding-mode workflow). A selection takes
 * effect on the next turn; a switch out of dev cancels future dev work on the
 * Host immediately. Nothing changes mode automatically.
 *
 * The Client cannot read Host truth: the session `command()` face reports only
 * whether a command matched. A click records the local request, sends
 * `/cog1 mode …`, and a rejected command rolls the selection back with a
 * visible error. The Host reply in the transcript is authoritative.
 *
 * In dev mode the tool row always shows “继续”, even when no task is resumable:
 * the click is a request through `/cog1 continue`, and the Host returns the
 * reason if it cannot resume. The settings gear and panel appear only in
 * research mode and open only by click. A short `running` dot never changes the
 * selected mode.
 */
window.__ModuleLoader__.load({
  id: '@local/cog-1',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Run one slash-command line in this session, releasing the reference after. */
    function makeRunner(sessions) {
      return function run(sessionId, line) {
        return new Promise((resolve, reject) => {
          if (!sessions || typeof sessions.retain !== 'function') {
            reject(new Error('sessions service unavailable'))
            return
          }
          if (!sessionId) {
            reject(new Error('no session id'))
            return
          }
          let reference
          try {
            reference = sessions.retain(sessionId, { source: 'gateway' })
          } catch (error) {
            reject(error)
            return
          }
          const release = () => {
            try { reference.release() } catch { /* already released */ }
          }
          Promise.resolve(reference.ready)
            .then((binding) => binding.session.command(line))
            .then((result) => {
              if (result && result.ok === false) {
                const failure = result.error
                throw new Error(String((failure && failure.message) || 'command failed'))
              }
              resolve(result)
            })
            .catch(reject)
            .finally(release)
        })
      }
    }

    /**
     * Fullscreen original-image viewer: the same interaction the harness
     * composer attachments offer (click a thumbnail, inspect the original,
     * close with Esc or a click outside). Wheel zooms, drag pans when zoomed,
     * double-click resets. Drawn as a plain fixed overlay so it needs no
     * portal, no harness component and no build step.
     */
    const LIGHTBOX_SCALE_MIN = 1
    const LIGHTBOX_SCALE_MAX = 12
    const LIGHTBOX_HINT = '滚轮缩放 · 拖动平移 · 双击复位 · Esc 或点击空白关闭'

    function Lightbox(props) {
      const [scale, setScale] = React.useState(1)
      const [offset, setOffset] = React.useState({ x: 0, y: 0 })
      const dragRef = React.useRef(null)
      const stageRef = React.useRef(null)

      // Esc closes; the page behind must not scroll while the overlay is up.
      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            props.onClose()
          } else if (event.key === '0') {
            setScale(1)
            setOffset({ x: 0, y: 0 })
          }
        }
        window.addEventListener('keydown', onKey, true)
        const previousOverflow = document.documentElement.style.overflow
        document.documentElement.style.overflow = 'hidden'
        return () => {
          window.removeEventListener('keydown', onKey, true)
          document.documentElement.style.overflow = previousOverflow
        }
      }, [props.onClose])

      // React attaches wheel handlers passively, so the zoom listener is
      // registered directly with the non-passive option it needs.
      React.useEffect(() => {
        const stage = stageRef.current
        if (!stage) return undefined
        const onWheel = (event) => {
          event.preventDefault()
          const factor = Math.pow(1.0015, -event.deltaY)
          setScale((current) => {
            const next = Math.min(LIGHTBOX_SCALE_MAX, Math.max(LIGHTBOX_SCALE_MIN, current * factor))
            if (next === LIGHTBOX_SCALE_MIN) setOffset({ x: 0, y: 0 })
            return next
          })
        }
        stage.addEventListener('wheel', onWheel, { passive: false })
        return () => { stage.removeEventListener('wheel', onWheel) }
      }, [])

      const pannable = scale > 1
      const onPointerDown = (event) => {
        if (!pannable) return
        dragRef.current = { x: event.clientX - offset.x, y: event.clientY - offset.y }
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* pointer already gone */ }
      }
      const onPointerMove = (event) => {
        if (!dragRef.current) return
        setOffset({ x: event.clientX - dragRef.current.x, y: event.clientY - dragRef.current.y })
      }
      const onPointerUp = () => { dragRef.current = null }
      const onDoubleClick = () => {
        if (scale === 1) setScale(2.5)
        else { setScale(1); setOffset({ x: 0, y: 0 }) }
      }

      return h('div', {
        role: 'dialog',
        'aria-label': '图片查看',
        onClick: props.onClose,
        style: {
          position: 'fixed', inset: 0, zIndex: 2147483000,
          background: 'rgba(0,0,0,0.78)', display: 'flex',
          flexDirection: 'column', alignItems: 'center',
        },
      },
      h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '12px',
          padding: '10px 16px', color: 'rgba(255,255,255,0.85)',
          fontSize: '12px', userSelect: 'none',
        },
      },
      h('span', null, LIGHTBOX_HINT),
      h('button', {
        type: 'button',
        'aria-label': '关闭图片查看',
        onClick: (event) => { event.stopPropagation(); props.onClose() },
        style: {
          border: '1px solid rgba(255,255,255,0.35)', background: 'transparent',
          color: 'rgba(255,255,255,0.9)', borderRadius: '6px',
          width: '26px', height: '26px', fontSize: '14px', cursor: 'pointer', lineHeight: 1,
        },
      }, '×')),
      h('div', {
        ref: stageRef,
        onClick: (event) => { if (event.target === event.currentTarget) props.onClose() },
        style: {
          flex: 1, width: '100%', overflow: 'hidden',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          cursor: pannable ? 'grab' : 'zoom-out',
        },
      },
      h('img', {
        src: props.src,
        alt: props.alt || '图片',
        draggable: false,
        onClick: (event) => { event.stopPropagation(); if (!pannable) props.onClose() },
        onDoubleClick,
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onPointerCancel: onPointerUp,
        style: {
          maxWidth: '94vw', maxHeight: '88vh', objectFit: 'contain',
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          transformOrigin: 'center center',
          transition: dragRef.current ? 'none' : 'transform 120ms ease-out',
          userSelect: 'none',
        },
      })))
    }

    /**
     * One durable chart image, loaded through the Gateway-authorized loader the
     * Tool owner supplies. Rendering it directly (instead of routing it through
     * the generic ToolRow disclosure) is what makes the published chart card
     * visible by default rather than collapsed. Clicking the loaded image opens
     * the fullscreen original viewer.
     */
    function PublishedChartImage(props) {
      const [src, setSrc] = React.useState('')
      const [error, setError] = React.useState('')
      const [open, setOpen] = React.useState(false)
      React.useEffect(() => {
        let live = true
        setSrc('')
        setError('')
        if (typeof props.loadImage !== 'function') {
          setError('图片加载器不可用')
          return () => { live = false }
        }
        Promise.resolve(props.loadImage(props.attachment))
          .then((url) => { if (live) setSrc(String(url || '')) })
          .catch((failure) => { if (live) setError(String((failure && failure.message) || failure || 'load failed')) })
        return () => { live = false }
      }, [props.attachment, props.loadImage])
      if (error !== '') return h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-state-error-primary, #d9534f)' } }, '图片加载失败：' + error)
      if (src === '') return h('div', { style: { fontSize: '12px', opacity: 0.7 } }, '图片加载中…')
      return h(React.Fragment, null,
      h('img', {
        src,
        alt: (props.attachment && props.attachment.name) || '图表',
        title: '点击放大查看',
        onClick: () => setOpen(true),
        style: {
          display: 'block',
          width: '100%',
          height: 'auto',
          maxWidth: '100%',
          // Chat CSS must not clamp one axis: a tall flow chart would keep the
          // full width and lose its height, which reads as horizontal stretching.
          maxHeight: 'none',
          borderRadius: '8px',
          cursor: 'zoom-in',
        },
      }),
      open && h(Lightbox, { src, alt: (props.attachment && props.attachment.name) || '图表', onClose: () => setOpen(false) }))
    }

    /**
     * Tool view for the other image-bearing tools (`draw_chart`, `svg_figure`,
     * `web_image`): the generic disclosure flattens image blocks to JSON, so
     * claiming their keys turns every plugin image into a visible, zoomable
     * gallery instead. The shapes mirror PublishChartRow: a running call shows
     * a placeholder, a failed call its error text, and a settled call its
     * summary plus one zoomable image per image block.
     */
    function ImagesToolRow(props) {
      const block = props.block
      const content = block && Array.isArray(block.content) ? block.content : []
      const images = content
        .filter((part) => part && part.type === 'image' && part.attachment)
        .map((part) => part.attachment)
      const texts = content
        .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
      if (props.phase !== 'result') {
        return h('div', { style: { padding: '4px 2px', fontSize: '12px', opacity: 0.7 } }, '图片生成中…')
      }
      if (block && block.isError) {
        return h('div', { style: { padding: '4px 2px', fontSize: '12px', color: 'var(--dsw-alias-state-error-primary, #d9534f)' } },
          texts.join(' ') || '图片未生成')
      }
      const summary = texts[0]
      return h('div', {
        style: {
          display: 'flex', flexDirection: 'column', gap: '6px',
          padding: '6px 2px 2px', maxWidth: '100%',
        },
      },
      summary !== undefined && h('div', { style: { fontSize: '12px', fontWeight: 600 } }, summary),
      ...images.map((attachment, index) => h(PublishedChartImage, {
        key: String((attachment && attachment.attachmentId) || index),
        attachment,
        loadImage: props.loadImage,
      })),
      images.length === 0 && h('div', { style: { fontSize: '12px', opacity: 0.7 } },
        texts.join(' ') || '（无图片返回）'))
    }

    /**
     * Custom Tool view for `publish_chart`: a compact status row. The visible
     * image lives in the Chat turn tail; if that row is unavailable, this
     * fallback still renders the image inside the tool row.
     */
    function PublishChartRow(props) {
      const block = props.block
      const content = block && Array.isArray(block.content) ? block.content : []
      const images = content
        .filter((part) => part && part.type === 'image' && part.attachment)
        .map((part) => part.attachment)
      const texts = content
        .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
      if (props.phase !== 'result') {
        return h('div', { style: { padding: '4px 2px', fontSize: '12px', opacity: 0.7 } }, '图表发布中…')
      }
      if (block && block.isError) {
        return h('div', { style: { padding: '4px 2px', fontSize: '12px', color: 'var(--dsw-alias-state-error-primary, #d9534f)' } },
          texts.join(' ') || '图表未发布')
      }
      if (images.length === 0) {
        return h('div', { style: { padding: '4px 2px', fontSize: '12px', opacity: 0.7 } },
          texts.join(' ') || '图表未发布')
      }
      // The inline Chat node is the visible copy. Keep the tool row compact when
      // that node is installed, so expanding "已调用工具" does not show the same
      // image twice; fall back to the image if the node is unavailable.
      let nodeReady = false
      try {
        const record = window.__COG1__
        nodeReady = Boolean(record && record.chartNode && record.chartEvents)
      } catch { nodeReady = false }
      if (nodeReady) {
        return h('div', { style: { padding: '4px 2px', fontSize: '12px', opacity: 0.7 } },
          (texts[0] || '图表已发布') + '（见图）')
      }
      return h('div', {
        style: {
          display: 'flex', flexDirection: 'column', gap: '6px',
          padding: '6px 2px 2px', maxWidth: '100%',
        },
      },
      h('div', { style: { fontSize: '12px', fontWeight: 600 } }, '图表已发布'),
      ...images.map((attachment, index) => h(PublishedChartImage, {
        key: String((attachment && attachment.attachmentId) || index),
        attachment,
        loadImage: props.loadImage,
      })))
    }

    /**
     * One published chart, rendered at the chat position of its
     * `publish_chart` tool result. The Chat owner supplies the authorized image
     * loader, so this component never builds a filesystem path.
     */
    function ChartNodeView(props) {
      const attachment = props.node && props.node.data && props.node.data.attachment
      if (!attachment) return null
      return h('div', {
        style: { display: 'flex', flexDirection: 'column', gap: '6px', margin: '8px 0', maxWidth: '100%' },
      }, h('div', { style: { fontSize: '12px', fontWeight: 600, opacity: 0.75 } }, '图表已发布'),
      h(PublishedChartImage, { attachment, loadImage: props.loadImage }))
    }

    /**
     * A visible Chat node at the publish result's own sequence, not a turn-tail
     * row. It therefore appears where the chart was published rather than after
     * the whole answer. Existing session events are enough: the tool/result
     * already carries the image attachment; no new event type is needed.
     */
    const publishedChartDefinition = {
      kind: 'breaseek-chart',
      target: 'chat',
      match(event) {
        if (!event || event.type !== 'tool/result' || !event.data) return null
        const message = event.data.message
        if (!message || message.isError === true) return null
        const content = Array.isArray(message.content) ? message.content : []
        const hasImage = content.some(part => part && part.type === 'image' && part.attachment)
        if (!hasImage) return null
        const text = content
          .filter(part => part && part.type === 'text' && typeof part.text === 'string')
          .map(part => part.text)
          .join(' ')
        if (!text.includes('已发布图表')) return null
        const callId = (message.source && message.source.callId) || message.toolCallId || event.seq
        return { id: String(callId), role: 'start' }
      },
      start(_context, match) {
        const message = match.event.data.message
        const content = Array.isArray(message.content) ? message.content : []
        const image = content.find(part => part && part.type === 'image' && part.attachment)
        return { attachment: image.attachment, seq: match.event.seq }
      },
      update(context) {
        return context.state
      },
      buildViewNode(context) {
        if (context.state === undefined) return null
        const start = context.start ?? context.matches[0]
        if (start === undefined) return null
        return {
          key: context.key,
          kind: 'breaseek-chart',
          id: context.id,
          target: 'chat',
          anchorSeq: start.event.seq,
          location: start.location ?? { kind: 'unresolved' },
          groupTree: 'turn',
          visibility: 'visible',
          data: { attachment: context.state.attachment },
        }
      },
    }

    /**
     * Floating settings panel (§4): thinking mode + pressure reference,
     * floating upward from the Toggle.
     *
     * The panel writes through `session.command()`: Apply sends one
     * `/cog1 set …` line and Reset sends `/cog1 reset`. The Host keeps the
     * authoritative values and applies them from the next turn; the command
     * reply is not readable from the Client, so the panel never claims a
     * value was saved and its displayed values are local until re-applied.
     * Diagnostics stay folded and only report locally known state.
     */
    const BUDGET_MIN = 2000
    const BUDGET_MAX = 200000
    const SLIDER_MIN = 5000
    const SLIDER_MAX = 100000

    /** Local-only range hint; out-of-range input is rejected, never clamped. */
    function budgetErrorFor(text) {
      const trimmed = String(text == null ? '' : text).trim()
      if (trimmed === '') return '请输入 ' + BUDGET_MIN + '–' + BUDGET_MAX + ' 的整数'
      const value = Number(trimmed)
      if (!Number.isInteger(value)) return '必须是整数（未修改已生效设置）'
      if (value < BUDGET_MIN || value > BUDGET_MAX) {
        return '超出范围 ' + BUDGET_MIN + '–' + BUDGET_MAX + '（未修改已生效设置）'
      }
      return ''
    }

    function SettingsPanel(props) {
      const [mode, setMode] = React.useState('off')
      const [budgetText, setBudgetText] = React.useState('15000')
      const [modeDirty, setModeDirty] = React.useState(false)
      const [budgetDirty, setBudgetDirty] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [sent, setSent] = React.useState(false)
      const [error, setError] = React.useState('')
      const budgetError = budgetErrorFor(budgetText)
      const sliderValue = (() => {
        const value = Number(String(budgetText).trim())
        if (!Number.isInteger(value)) return SLIDER_MIN
        if (value < SLIDER_MIN) return SLIDER_MIN
        if (value > SLIDER_MAX) return SLIDER_MAX
        return value
      })()
      const row = { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' }
      const modes = [
        ['off', '关闭'],
        ['key', '关键决策'],
        ['full', '完整规划'],
      ]
      const changed = modeDirty || budgetDirty
      const applyDisabled = busy || !changed || budgetError !== ''
      const buttonBase = {
        font: 'inherit',
        fontSize: '12px',
        padding: '3px 10px',
        borderRadius: '6px',
      }

      const pickMode = (value) => {
        setMode(value)
        setModeDirty(true)
        setSent(false)
        setError('')
      }
      const pickBudget = (value) => {
        setBudgetText(value)
        setBudgetDirty(true)
        setSent(false)
        setError('')
      }
      const apply = () => {
        if (applyDisabled) return
        const parts = []
        if (modeDirty) parts.push('thinking ' + mode)
        if (budgetDirty) parts.push('budget ' + String(Number(String(budgetText).trim())))
        setBusy(true)
        setError('')
        Promise.resolve(props.runCommand(props.sessionId, '/cog1 set ' + parts.join(' ')))
          .then(() => {
            setModeDirty(false)
            setBudgetDirty(false)
            setSent(true)
          })
          .catch((failure) => {
            setError(String((failure && failure.message) || failure || 'failed'))
          })
          .finally(() => setBusy(false))
      }
      const reset = () => {
        setBusy(true)
        setError('')
        Promise.resolve(props.runCommand(props.sessionId, '/cog1 reset'))
          .then(() => {
            setMode('off')
            setBudgetText('15000')
            setModeDirty(false)
            setBudgetDirty(false)
            setSent(true)
          })
          .catch((failure) => {
            setError(String((failure && failure.message) || failure || 'failed'))
          })
          .finally(() => setBusy(false))
      }

      return h('div', {
        role: 'dialog',
        'aria-label': 'BreaSeek 设置',
        // The panel is a sibling of the main switch: nothing here may bubble
        // into the switch click, the composer, or the Esc-Esc stop sequence.
        onClick: (event) => { event.stopPropagation() },
        onMouseDown: (event) => { event.stopPropagation() },
        onKeyDown: (event) => { event.stopPropagation() },
        style: {
          position: 'absolute',
          bottom: 'calc(100% + 6px)',
          left: '0',
          zIndex: 1000,
          minWidth: '252px',
          maxWidth: '280px',
          background: 'var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, Canvas))',
          color: 'var(--dsw-alias-label-primary, inherit)',
          border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
          borderRadius: '10px',
          boxShadow: '0 8px 28px rgba(0,0,0,0.22)',
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        },
      },
      h('div', { style: { fontSize: '12px', fontWeight: 700 } }, 'BreaSeek 设置'),
      h('div', {
        style: {
          borderTop: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.25))',
          paddingTop: '8px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        },
      },
      h('div', { style: row },
        h('span', { style: { minWidth: '56px' } }, 'M2 思考'),
        ...modes.map(([value, label]) => h('label', {
          key: value,
          style: { display: 'inline-flex', alignItems: 'center', gap: '3px', cursor: 'pointer' },
        },
        h('input', {
          type: 'radio',
          name: 'cog1-thinking-' + String(props.sessionId || ''),
          value,
          checked: mode === value,
          onChange: () => pickMode(value),
        }), label))),
      h('div', { style: row },
        h('span', { style: { minWidth: '56px' } }, '压力参考'),
        h('input', {
          type: 'range',
          min: SLIDER_MIN,
          max: SLIDER_MAX,
          step: 500,
          value: sliderValue,
          'aria-label': '压力参考字数滑块（常用 5000–100000）',
          onChange: (event) => pickBudget(String(event.target.value)),
          style: { flex: 1, minWidth: 0 },
        }),
        h('input', {
          type: 'text',
          inputMode: 'numeric',
          value: budgetText,
          'aria-label': '压力参考字数（2000–200000）',
          onChange: (event) => pickBudget(event.target.value),
          style: { width: '64px', font: 'inherit', fontSize: '12px' },
        }),
        h('span', null, '字')),
      budgetError !== '' && h('div', {
        role: 'alert',
        style: { fontSize: '11px', color: 'var(--dsw-alias-state-error-primary, #d9534f)' },
      }, budgetError),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
        h('button', {
          type: 'button',
          disabled: applyDisabled,
          onClick: apply,
          style: {
            ...buttonBase,
            border: '1px solid var(--dsw-alias-brand-primary, #4b7bec)',
            background: 'var(--dsw-alias-brand-primary, #4b7bec)',
            color: '#fff',
            opacity: applyDisabled ? 0.5 : 1,
            cursor: applyDisabled ? 'not-allowed' : 'pointer',
          },
        }, '应用'),
        h('button', {
          type: 'button',
          disabled: busy,
          onClick: reset,
          style: {
            ...buttonBase,
            border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))',
            background: 'transparent',
            color: 'inherit',
            opacity: busy ? 0.5 : 1,
            cursor: busy ? 'not-allowed' : 'pointer',
          },
        }, '恢复默认'),
        error !== '' && h('span', {
          style: { fontSize: '11px', color: 'var(--dsw-alias-state-error-primary, #d9534f)' },
        }, error),
        error === '' && sent && h('span', { style: { fontSize: '11px', opacity: 0.7 } }, '已发送，下一轮生效'))),
      h('div', {
        style: {
          borderTop: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.25))',
          paddingTop: '6px',
          display: 'flex',
          flexDirection: 'column',
          gap: '2px',
          fontSize: '11px',
        },
      },
      h('div', null, '模式 ', props.switchOn ? '研究模式' : '未在研究模式', ' · 运行 ', props.running ? '中' : '否'),
      h('details', null,
        h('summary', { style: { cursor: 'pointer', opacity: 0.75 } }, '诊断信息'),
        h('div', {
          style: { paddingTop: '4px', opacity: 0.75, display: 'flex', flexDirection: 'column', gap: '2px' },
        },
        h('div', null, '本地刷新于 ', props.refreshedAt),
        h('div', null, '滑块常用 ' + SLIDER_MIN + '–' + SLIDER_MAX + '，数字框 ' + BUDGET_MIN + '–' + BUDGET_MAX),
        h('div', null, '面板不回读宿主值，以 /cog1 state 为准')))))
    }

    /**
     * The tool row: three-state selector, dev-only Continue button, and the
     * research-only gear that pins the settings panel. The panel opens only by
     * click; Esc or an outside click closes it. Writes travel through the same
     * command runner as the mode selector and never poll the Host.
     */
    function ToggleWithPanel(props) {
      const sessionId = props.sessionId
      const MODES = [
        { value: 'off', label: '关闭' },
        { value: 'research', label: '研究模式' },
        { value: 'dev', label: '开发模式' },
      ]
      const modeKey = 'cog1:mode:' + String(sessionId || '')
      const legacyKey = 'cog1:switch:' + String(sessionId || '')
      // The Client cannot read Host state. localStorage is only the last local
      // request; the Host persists and owns the real selection.
      const readLocal = React.useCallback(() => {
        try {
          const stored = window.localStorage.getItem(modeKey)
          if (stored === 'off' || stored === 'research' || stored === 'dev') return stored
          return window.localStorage.getItem(legacyKey) === 'on' ? 'research' : 'off'
        } catch { return 'off' }
      }, [modeKey, legacyKey])
      const [mode, setMode] = React.useState(readLocal)
      const [pinned, setPinned] = React.useState(false)
      const [refreshedAt, setRefreshedAt] = React.useState('')
      const [error, setError] = React.useState('')
      const [continueError, setContinueError] = React.useState('')
      const [continueSent, setContinueSent] = React.useState(false)
      const wrapRef = React.useRef(null)
      const open = mode === 'research' && pinned
      const running = typeof props.useSession === 'function'
        ? props.useSession((snapshot) => Boolean(snapshot && snapshot.running))
        : false

      const refreshLocal = React.useCallback(() => {
        const now = new Date()
        const pad = (value) => String(value).padStart(2, '0')
        setRefreshedAt(pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()))
      }, [])

      // A remembered non-off choice is re-asserted once per mount, like the
      // legacy switch: the Host is authoritative, but a restart that lost its
      // state should not silently drop the user's last selection. This is a
      // request, never a read-back.
      const synced = React.useRef(false)
      React.useEffect(() => {
        if (synced.current) return
        synced.current = true
        const remembered = readLocal()
        if (remembered === 'off') return
        Promise.resolve(props.runCommand(sessionId, '/cog1 mode ' + remembered)).then(() => {
          try { window.localStorage.removeItem(legacyKey) } catch { /* storage unavailable */ }
        }).catch((failure) => {
          setError(String((failure && failure.message) || failure || 'failed'))
        })
      }, [props, sessionId, readLocal, legacyKey])

      const chooseMode = React.useCallback((next) => {
        if (next === mode) return
        const previous = mode
        setMode(next)
        setError('')
        setContinueError('')
        setContinueSent(false)
        setPinned(false)
        Promise.resolve(props.runCommand(sessionId, '/cog1 mode ' + next)).then(() => {
          try {
            if (next === 'off') window.localStorage.removeItem(modeKey)
            else window.localStorage.setItem(modeKey, next)
            window.localStorage.removeItem(legacyKey)
          } catch { /* storage unavailable: the Host state is still correct */ }
        }).catch((failure) => {
          setMode(previous)
          setError(String((failure && failure.message) || failure || 'failed'))
        })
      }, [mode, props, sessionId, modeKey, legacyKey])

      const requestContinue = React.useCallback(() => {
        setContinueError('')
        setContinueSent(false)
        Promise.resolve(props.runCommand(sessionId, '/cog1 continue')).then(() => {
          // A matched command is only a request. The Host validates and its
          // reply (including any rejection reason) is what the transcript shows.
          setContinueSent(true)
        }).catch((failure) => {
          setContinueError(String((failure && failure.message) || failure || 'failed'))
        })
      }, [props, sessionId])

      // Esc closes without bubbling: the composer Esc-Esc stop sequence must
      // never fire because a settings panel was open.
      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            setPinned(false)
          }
        }
        window.addEventListener('keydown', onKey, true)
        return () => { window.removeEventListener('keydown', onKey, true) }
      }, [open])

      // Clicking outside closes; clicks inside never reach here.
      React.useEffect(() => {
        if (!open) return undefined
        const onOutside = (event) => {
          const root = wrapRef.current
          if (root && typeof root.contains === 'function' && !root.contains(event.target)) {
            setPinned(false)
          }
        }
        document.addEventListener('mousedown', onOutside)
        return () => { document.removeEventListener('mousedown', onOutside) }
      }, [open])

      const accent = 'var(--dsw-alias-brand-primary, #4b7bec)'
      const border = 'var(--dsw-alias-border-l2, rgba(127,127,127,0.35))'
      return h('span', {
        ref: wrapRef,
        style: { position: 'relative', display: 'inline-flex', alignItems: 'center' },
      },
      h('div', {
        role: 'group',
        'aria-label': 'BreaSeek 模式',
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '2px',
          height: '24px',
          padding: '2px',
          marginRight: '4px',
          borderRadius: '999px',
          border: '1px solid ' + border,
        },
      },
      MODES.map((item) => {
        const active = mode === item.value
        return h('button', {
          key: item.value,
          type: 'button',
          'aria-pressed': active ? 'true' : 'false',
          title: 'BreaSeek ' + item.label + '（下一回合生效）',
          onClick: () => chooseMode(item.value),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            height: '18px',
            padding: '0 7px',
            borderRadius: '999px',
            border: 'none',
            background: active ? 'color-mix(in srgb, ' + accent + ' 18%, transparent)' : 'transparent',
            color: active ? accent : 'inherit',
            font: 'inherit',
            fontSize: '12px',
            lineHeight: '1',
            cursor: 'pointer',
          },
        }, item.label)
      }),
      running && h('span', {
        'aria-label': 'BreaSeek 运行中',
        title: 'BreaSeek 运行中',
        style: { width: '6px', height: '6px', margin: '0 4px 0 2px', borderRadius: '50%', background: accent },
      })),
      mode === 'dev' && h('button', {
        type: 'button',
        onClick: requestContinue,
        title: '请求继续当前研发任务；不可恢复时宿主会返回原因，结果以会话记录为准',
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          height: '24px',
          padding: '0 8px',
          marginRight: '4px',
          borderRadius: '999px',
          border: '1px solid ' + border,
          background: 'transparent',
          color: 'inherit',
          font: 'inherit',
          fontSize: '12px',
          lineHeight: '1',
          cursor: 'pointer',
        },
      }, '继续'),
      mode === 'research' && h('button', {
        type: 'button',
        'aria-label': 'BreaSeek 设置',
        'aria-expanded': open ? 'true' : 'false',
        title: 'BreaSeek 设置',
        onClick: (event) => {
          event.stopPropagation()
          refreshLocal()
          setPinned((value) => !value)
        },
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: '24px',
          width: '24px',
          marginLeft: '2px',
          borderRadius: '999px',
          border: '1px solid ' + border,
          background: open ? 'color-mix(in srgb, ' + accent + ' 16%, transparent)' : 'transparent',
          color: 'inherit',
          fontSize: '12px',
          cursor: 'pointer',
          lineHeight: '1',
        },
      }, '⚙'),
      open && h(SettingsPanel, {
        sessionId,
        switchOn: mode === 'research',
        running,
        refreshedAt: refreshedAt === '' ? '—' : refreshedAt,
        runCommand: props.runCommand,
      }),
      (error !== '' || continueError !== '') && h('span', {
        role: 'alert',
        title: error || continueError,
        style: {
          marginLeft: '2px',
          fontSize: '11px',
          color: 'var(--dsw-alias-state-error-primary, #d9534f)',
          maxWidth: '26ch',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        },
      }, String(error || continueError).slice(0, 80)),
      mode === 'dev' && continueSent && continueError === '' && h('span', {
        style: { fontSize: '11px', opacity: 0.7 },
      }, '已请求继续'))
    }

    return {
      inject: ['slots', 'uiConversation'],
      apply(ctx) {
        // One page-readable record of what the client half managed to do. If the
        // switch is ever missing again, `__COG1__` in the browser console says
        // whether the bundle loaded, whether the slot was injected, and why the
        // registration failed, instead of failing silently.
        const report = {
          bundled: true, applied: false, sessions: false, injected: false, registered: false,
          toolView: false, chartEvents: false, chartNode: false, error: '', chartError: '',
          modeSelector: false, continueButton: false, settingsPanel: false, panelComms: '',
        }
        try { window.__COG1__ = report } catch { /* no window: nothing to report to */ }

        // The sessions service is looked up on every use, never captured once:
        // this plugin can activate before the session layer is provided, and a
        // stale `undefined` would turn every click into "sessions service
        // unavailable" without any visible cause. A missing service must never
        // stop the switch from appearing either.
        const resolveSessions = () => {          try {
            let current
            if (typeof ctx.get === 'function') current = ctx.get('sessions')
            if (!current) current = ctx.sessions
            report.sessions = Boolean(current)
            return current
          } catch (error) {
            report.sessions = false
            report.error = 'sessions lookup: ' + String((error && error.message) || error)
            try { console.error('cog-1: sessions service lookup failed', error) } catch { /* noop */ }
            return undefined
          }
        }
        // The Conversation service owns event registration. This plugin is still
        // usable without it; the chart node is the only feature that degrades,
        // never the switch.
        const resolveConversation = () => {
          try {
            let current = ctx.uiConversation
            if (!current && typeof ctx.get === 'function') current = ctx.get('uiConversation')
            return current
          } catch (error) {
            report.chartError = 'uiConversation lookup: ' + String((error && error.message) || error)
            return undefined
          }
        }

        resolveSessions()
        // The panel writes through the same command runner as the switch and
        // never polls: writes land in the transcript, read-back stays unavailable.
        const runCommand = (sessionId, line) => makeRunner(resolveSessions())(sessionId, line)
        const ToggleWithRunner = (slotProps) => h(ToggleWithPanel, { ...slotProps, runCommand })
        report.modeSelector = true
        report.continueButton = true
        report.settingsPanel = true
        report.panelComms = 'mode selector + Continue write through /cog1 mode|continue; settings write through /cog1 set|reset; read-back unconfirmed, no slash polling'

        let dispose = null
        let disposeToolView = null
        let disposeChartNode = null
        let disposeChartEvents = null
        // First choice is the compact tool row; the ambient dock below the
        // composer is the documented fallback. Trying both means a missing
        // declaration only moves the switch, it never removes it.
        const seats = ['conversation.input.left', 'conversation.composer.dock']
        const install = () => {
          if (dispose) return () => undefined
          let failure = null
          for (const seat of seats) {
            try {
              dispose = ctx.slots.register({ name: seat, id: 'cog-1-toggle', order: 40 }, ToggleWithRunner)
              report.seat = seat
              report.registered = true
              report.error = ''
              stopRetry()
              return () => {
                try { if (dispose) dispose() } catch { /* already disposed */ }
                dispose = null
                report.registered = false
              }
            } catch (error) {
              failure = error
            }
          }
          report.error = 'register: ' + String((failure && failure.message) || failure)
          try { console.error('cog-1: cannot register the switch in either seat', failure) } catch { /* noop */ }
          return undefined
        }

        const installToolView = () => {
          if (disposeToolView) return () => undefined
          try {
            // One keyed row per image-bearing tool: publish_chart keeps its
            // compact "见图" copy, the other three claim the generic fallback
            // so their image blocks render as a zoomable gallery instead of
            // flattened JSON.
            const rows = [
              ['publish_chart', PublishChartRow],
              ['draw_chart', ImagesToolRow],
              ['svg_figure', ImagesToolRow],
              ['web_image', ImagesToolRow],
            ]
            const disposers = rows.map(([key, row]) =>
              ctx.slots.register({ name: 'tool.call.toolview', key }, row))
            disposeToolView = () => {
              for (const off of disposers) {
                try { off() } catch { /* already disposed */ }
              }
            }
            report.toolView = true
            return () => {
              try { if (disposeToolView) disposeToolView() } catch { /* already disposed */ }
              disposeToolView = null
              report.toolView = false
            }
          } catch (error) {
            report.error = 'toolview: ' + String((error && error.message) || error)
            try { console.error('cog-1: cannot register the image tool views', error) } catch { /* noop */ }
            return undefined
          }
        }

        const installChartNode = () => {
          if (disposeChartNode) return () => undefined
          try {
            disposeChartNode = ctx.slots.register({
              name: 'conversation.chat.node',
              key: 'breaseek-chart',
            }, ChartNodeView)
            report.chartNode = true
            return () => {
              try { if (disposeChartNode) disposeChartNode() } catch { /* already disposed */ }
              disposeChartNode = null
              report.chartNode = false
            }
          } catch (error) {
            report.chartError = 'chartNode: ' + String((error && error.message) || error)
            try { console.error('cog-1: cannot register the inline chart node', error) } catch { /* noop */ }
            return undefined
          }
        }

        // The seat is declared by the conversation package, which may materialize
        // after this plugin activates. `inject` covers that ordering, and this
        // bounded retry covers the case where the declaration arrives without a
        // notification: a switch that never appears is indistinguishable from a
        // switch that is off.
        let attempts = 0
        let timer = null
        const stopRetry = () => {
          if (timer !== null) {
            try { clearInterval(timer) } catch { /* noop */ }
            timer = null
          }
        }
        const startRetry = () => {
          if (timer !== null || dispose !== null) return
          timer = setInterval(() => {
            attempts += 1
            if (dispose !== null || attempts > 40) {
              stopRetry()
              return
            }
            install()
          }, 250)
        }
        try {
          const conversation = resolveConversation()
          if (conversation && conversation.events && typeof conversation.events.register === 'function') {
            disposeChartEvents = conversation.events.register(publishedChartDefinition)
            report.chartEvents = true
          } else {
            report.chartError = 'events.register unavailable'
          }
        } catch (error) {
          report.chartError = 'events.register: ' + String((error && error.message) || error)
          try { console.error('cog-1: cannot register the chart event definition', error) } catch { /* noop */ }
        }

        try {
          ctx.effect(() => () => {
            stopRetry()
            if (disposeToolView) {
              try { disposeToolView() } catch { /* already disposed */ }
              disposeToolView = null
            }
            if (disposeChartNode) {
              try { disposeChartNode() } catch { /* already disposed */ }
              disposeChartNode = null
            }
            if (disposeChartEvents) {
              try { disposeChartEvents() } catch { /* already disposed */ }
              disposeChartEvents = null
            }
          })
        } catch { /* older contexts have no effect scope */ }

        try {
          ctx.slots.inject('tool.call.toolview', installToolView)
        } catch (error) {
          report.error = 'toolview inject: ' + String((error && error.message) || error)
          installToolView()
        }

        try {
          ctx.slots.inject('conversation.chat.node', installChartNode)
        } catch (error) {
          report.chartError = 'chartNode inject: ' + String((error && error.message) || error)
          installChartNode()
        }

        try {
          ctx.slots.inject('conversation.composer.bar', install)
          report.injected = true
          report.applied = true
        } catch (error) {
          // A slot declaration that has not arrived yet must not swallow the
          // switch: register directly and keep the error visible.
          report.error = 'inject: ' + String((error && error.message) || error)
          try { console.error('cog-1: composer slot injection failed; registering directly', error) } catch { /* noop */ }
          install()
          report.applied = report.registered
        }
        startRetry()
      },
    }
  },
})

