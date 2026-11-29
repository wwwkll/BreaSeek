/**
 * BreaSeek Client half: the orchestration switch in the composer tool row.
 *
 * The user owns this switch. Turning it on keeps BreaSeek active for every
 * following turn of this session until the user turns it off; nothing turns it
 * off automatically, because a switch that stops working on its own is
 * indistinguishable from a bug.
 *
 * The button cannot read the Host truth: the session `command()` face reports
 * only whether a command matched. So the click is the intent, the command is the
 * transmission, and a rejected command rolls the label back with a visible
 * error. `/cog1 status` remains the authoritative readout.
 *
 * A short `running` pulse is shown so a long orchestrated turn is visibly
 * different from an idle one, but it never changes the switch value.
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
     * One durable chart image, loaded through the Gateway-authorized loader the
     * Tool owner supplies. Rendering it directly (instead of routing it through
     * the generic ToolRow disclosure) is what makes the published chart card
     * visible by default rather than collapsed.
     */
    function PublishedChartImage(props) {
      const [src, setSrc] = React.useState('')
      const [error, setError] = React.useState('')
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
      if (error !== '') return h('div', { style: { fontSize: '12px', color: '#d9534f' } }, '图片加载失败：' + error)
      if (src === '') return h('div', { style: { fontSize: '12px', opacity: 0.7 } }, '图片加载中…')
      return h('img', {
        src,
        alt: (props.attachment && props.attachment.name) || '图表',
        style: {
          display: 'block',
          width: '100%',
          height: 'auto',
          maxWidth: '100%',
          // Chat CSS must not clamp one axis: a tall flow chart would keep the
          // full width and lose its height, which reads as horizontal stretching.
          maxHeight: 'none',
          borderRadius: '8px',
        },
      })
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
        return h('div', { style: { padding: '4px 2px', fontSize: '12px', color: '#d9534f' } },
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

    function Toggle(props) {
      const sessionId = props.sessionId
      const storageKey = 'cog1:switch:' + String(sessionId || '')
      const [on, setOn] = React.useState(false)
      const [error, setError] = React.useState('')
      const running = typeof props.useSession === 'function'
        ? props.useSession((snapshot) => Boolean(snapshot && snapshot.running))
        : false

      // The Host is the authority, but the client cannot read it: `command()`
      // reports only whether a command matched, never its reply. So the click
      // records the intent locally and the intent is re-asserted once per mount
      // (after a Host restart the Host switch is fresh while localStorage still
      // remembers "on"). `/cog1 on` is idempotent. The guard matters: every
      // command becomes a visible transcript row, so a re-run effect would print
      // an endless `cog1` log instead of one line.
      const synced = React.useRef(false)
      React.useEffect(() => {
        if (synced.current) return
        synced.current = true
        let remembered = ''
        try { remembered = window.localStorage.getItem(storageKey) || '' } catch { remembered = '' }
        if (remembered !== 'on') return
        setOn(true)
        Promise.resolve(props.runCommand(sessionId, '/cog1 on')).catch((failure) => {
          // The remembered intent is the user's decision, so a failed re-assert
          // reports the failure but never erases it: clearing it would turn
          // "the command failed once" into "the switch quietly turned itself
          // off", which is the exact behaviour this plugin must not have.
          setError(String((failure && failure.message) || failure || 'failed'))
        })
      }, [props, sessionId, storageKey])

      const flip = React.useCallback(() => {        const next = !on
        setOn(next)
        setError('')
        const line = next ? '/cog1 on' : '/cog1 off'
        props.runCommand(sessionId, line).then(() => {
          try {
            if (next) window.localStorage.setItem(storageKey, 'on')
            else window.localStorage.removeItem(storageKey)
          } catch { /* storage unavailable: the Host state is still correct */ }
        }).catch((failure) => {
          setOn(!next)
          setError(String((failure && failure.message) || failure || 'failed'))
        })
      }, [on, props, sessionId, storageKey])

      const accent = 'var(--dsw-alias-accent, #4b7bec)'
      const border = 'var(--dsw-alias-border, rgba(127,127,127,0.35))'
      const failed = error !== ''
      const label = failed ? 'BreaSeek 出错' : on ? (running ? 'BreaSeek 运行中' : 'BreaSeek 开') : 'BreaSeek 关'
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': on ? 'true' : 'false',
        'aria-label': failed
          ? `BreaSeek 开关出错：${error}`
          : 'BreaSeek 认知编排开关：开启后本会话持续走插件，直到你手动关闭',
        onClick: flip,
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          height: '24px',
          padding: '0 8px',
          marginRight: '4px',
          borderRadius: '999px',
          border: `1px solid ${failed ? '#d9534f' : on ? accent : border}`,
          background: on ? 'var(--dsw-alias-accent-subtle, rgba(75,123,236,0.14))' : 'transparent',
          color: failed ? '#d9534f' : on ? accent : 'inherit',
          font: 'inherit',
          fontSize: '12px',
          lineHeight: '1',
          cursor: 'pointer',
        },
      }, h('span', {
        'aria-hidden': true,
        style: {
          width: '6px',
          height: '6px',
          borderRadius: '50%',
          background: failed ? '#d9534f' : on ? 'currentColor' : 'var(--dsw-alias-border, rgba(127,127,127,0.5))',
        },
      }), label, failed && error !== ''
        // A failure that only lives in a tooltip is invisible in practice, and
        // the Client has no log the Host can read: print the reason here.
        ? h('span', {
          style: { marginLeft: '2px', fontSize: '11px', opacity: 0.85, maxWidth: '22ch', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        }, String(error).slice(0, 80))
        : null)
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
        }
        try { window.__COG1__ = report } catch { /* no window: nothing to report to */ }

        // The sessions service is looked up on every use, never captured once:
        // this plugin can activate before the session layer is provided, and a
        // stale `undefined` would turn every click into "sessions service
        // unavailable" without any visible cause. A missing service must never
        // stop the switch from appearing either.
        const resolveSessions = () => {
          try {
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
        const runCommand = (sessionId, line) => makeRunner(resolveSessions())(sessionId, line)
        const ToggleWithRunner = (slotProps) => h(Toggle, { ...slotProps, runCommand })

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
            disposeToolView = ctx.slots.register({ name: 'tool.call.toolview', key: 'publish_chart' }, PublishChartRow)
            report.toolView = true
            return () => {
              try { if (disposeToolView) disposeToolView() } catch { /* already disposed */ }
              disposeToolView = null
              report.toolView = false
            }
          } catch (error) {
            report.error = 'toolview: ' + String((error && error.message) || error)
            try { console.error('cog-1: cannot register publish_chart tool view', error) } catch { /* noop */ }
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

