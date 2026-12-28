/**
 * Client half of dsh-brake (row id: manual-brake; config namespace:
 * manual-brake): a session-scoped dock above the composer that
 * lists every running tool call with its own End button, and shows a stalled
 * main model request with an End & retry action once its stream has been silent
 * for ten seconds.
 *
 * DSH 0.3.0-rc.2 has no per-tool-call action slot. Rather than reading or
 * positioning against another plugin's DOM, this Client uses only the supported
 * `conversation.input.dock` list slot and its own React tree. Host row state
 * and open-call detail are pushed over long-lived Server-Sent Events responses
 * on the authenticated Connection Fetch bridge; no DOM is queried, measured
 * or mutated, and no periodic status/detail request is issued.
 */

window.__ModuleLoader__.load({
  id: 'dsh-brake',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState, useSyncExternalStore } = React
    // DSH's shared UI primitives, resolved from the page's baseline module table.
    // Their styles travel with the DSH bundles; this plugin only adds scoped
    // layout CSS for the dock card and the compact settings rows.
    const {
      Button, CodeBlock, DisclosureRow, FailureNotice, IconChevronDownOutlineRegular,
      IconCodeOutlineRegular, IconRefreshOutlineRegular, IconSlidersTwoOutlineRegular,
      IconStopFillRegular, IconTerminalOutlineRegular, IconWarningOutlineRegular,
      Input, Menu, Switch, Tag,
    } = require('@deepseek-ai/dsh-client-ui-primitives/client')

    const NS = 'manualBrake'
    const BASE = '/api/local/dsh-brake'
    const STOP_URL = BASE + '/stop'
    const MODEL_RETRY_URL = BASE + '/model-retry'
    const EVENTS_URL = BASE + '/events'
    const DETAIL_EVENTS_URL = BASE + '/detail-events'
    const RECONNECT_MIN_MS = 1000
    const RECONNECT_MAX_MS = 15000
    const FEEDBACK_MS = 4200
    const REQUEST_TIMEOUT_MS = 10000
    const MODEL_IDLE_MS = 10000
    const SETTINGS_NS = 'manual-brake'
    const SETTINGS_DEFAULTS = Object.freeze({
      showCallIds: 'show',
      modelIdleSeconds: '10',
      liveOutput: 'show',
      liveOutputChars: '32768',
    })
    const SETTINGS_CHOICES = Object.freeze({
      showCallIds: Object.freeze(['show', 'hide']),
      modelIdleSeconds: Object.freeze(['5', '10', '15', '30', '60']),
      liveOutput: Object.freeze(['show', 'hide']),
      liveOutputChars: Object.freeze(['8192', '16384', '32768', '65536']),
    })
    const INTENT_OPTIONS = Object.freeze([
      Object.freeze({ value: 'stop', key: 'options.intent.stop' }),
      Object.freeze({ value: 'stop-and-retry', key: 'options.intent.stopAndRetry' }),
      Object.freeze({ value: 'do-not-retry', key: 'options.intent.doNotRetry' }),
    ])

    function intentKey(intent) {
      const option = INTENT_OPTIONS.find(candidate => candidate.value === intent)
      return option === undefined ? 'options.intent.stop' : option.key
    }

    function normalizeSettings(value) {
      const source = value !== null && typeof value === 'object' ? value : {}
      const result = {}
      for (const key of Object.keys(SETTINGS_DEFAULTS)) {
        result[key] = SETTINGS_CHOICES[key].includes(source[key]) ? source[key] : SETTINGS_DEFAULTS[key]
      }
      return result
    }

    function sameSettings(left, right) {
      for (const key of Object.keys(SETTINGS_DEFAULTS)) {
        if (left[key] !== right[key]) return false
      }
      return true
    }

    // Shared between the dock (reads live preferences) and the Plugins-page
    // configuration card (writes through DSH's configForms service).
    function createSettingsStore() {
      const listeners = new Set()
      let form = null
      let unsubscribeForm = null
      let snapshot = Object.freeze({ status: 'loading', writable: false, value: SETTINGS_DEFAULTS })
      const emit = () => {
        for (const listener of [...listeners]) listener()
      }
      const sync = () => {
        if (form === null) return
        let state
        try { state = form.getSnapshot() } catch { return }
        if (state === null || typeof state !== 'object') return
        const status = state.status === 'ready' || state.status === 'unavailable' ? state.status : 'loading'
        const writable = state.writable === true
        const value = normalizeSettings(state.value)
        if (status === snapshot.status && writable === snapshot.writable && sameSettings(value, snapshot.value)) return
        snapshot = Object.freeze({ status, writable, value })
        emit()
      }
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        attach(next) {
          if (form !== null && unsubscribeForm !== null) unsubscribeForm()
          form = next
          unsubscribeForm = typeof next.subscribe === 'function' ? next.subscribe(sync) : null
          sync()
          return () => {
            if (form !== next) return
            if (unsubscribeForm !== null) unsubscribeForm()
            unsubscribeForm = null
            form = null
            snapshot = Object.freeze({ status: 'loading', writable: false, value: SETTINGS_DEFAULTS })
            emit()
          }
        },
        async set(key, value) {
          if (form === null || !SETTINGS_CHOICES[key]?.includes(value)) return false
          try { return await form.set(key, value) === true } catch { return false }
        },
      }
    }

    const settingsStore = createSettingsStore()

    /* ------------------------------------------------------------- strings */

    const STRINGS = {
      en: {
        'dock.label': 'Running tool calls',
        'dock.title': 'Running tool calls',
        'dock.count': '{count} running',
        'dock.idle': 'No active tool calls or stalled model requests.',
        'dock.nested': 'Nested',
        'action.end': 'End',
        'action.stopping': 'Stopping…',
        'action.tooltip': 'End this tool call immediately and notify the agent',
        'action.aria': 'End tool call',
        'action.ariaNested': 'End nested tool call',
        'options.show': 'Options',
        'options.hide': 'Hide options',
        'options.intentLabel': 'After stopping, ask the agent to:',
        'options.intent.stop': 'Nothing specific (default)',
        'options.intent.stopAndRetry': 'Retry this call',
        'options.intent.doNotRetry': 'Do not retry this call',
        'options.noteLabel': 'Note for the agent (optional)',
        'options.notePlaceholder': 'Optional reason or context, sent as a quoted note',
        'options.applyHint': 'Applies when you press End for this call.',
        'detail.show': 'View code',
        'detail.hide': 'Hide code',
        'detail.title': 'Call code / input',
        'detail.loading': 'Loading call input…',
        'detail.failed': 'Could not load this call input (it may have finished).',
        'detail.truncated': '… (truncated)',
        'code.copy': 'Copy',
        'code.copied': 'Copied',
        'output.title': 'Live output',
        'output.empty': 'No output yet.',
        'output.unavailable': 'Live output is not available for this tool while it runs; it will appear in the tool result when the call finishes.',
        'toast.notRunning': 'This tool call is no longer running.',
        'toast.failed': 'Could not end this tool call. Please try again.',
        'toast.alreadyCancelling': 'This tool call is already being cancelled.',
        'model.label': 'Model request',
        'model.dockTitle': 'Stalled model request',
        'model.idle': '{seconds}s silent',
        'model.action': 'End & retry',
        'model.retrying': 'Retrying…',
        'model.tooltip': 'End the current model request, cancel this turn, then ask the Agent to retry from the existing conversation history.',
        'model.aria': 'End stalled model request and ask the agent to retry',
        'toast.modelNotRunning': 'This model request is no longer running.',
        'toast.modelRetrying': 'Ended the stalled request. The Agent will retry from the existing history.',
        'toast.modelFailed': 'Could not end and retry this model request. Please try again.',
        'config.intro': "Changes save automatically and apply to the dock immediately.",
        'config.loading': "Loading preferences…",
        'config.readOnly': "These preferences are read-only in this environment.",
        'config.group.toolCalls': "Tool calls",
        'config.group.modelRequests': "Model requests",
        'config.group.liveOutput': "Live output",
        'config.showCallIds': "Show call IDs in tool rows",
        'config.modelIdleSeconds': "Treat a main model request as stalled after",
        'config.seconds': "{seconds} seconds",
        'config.liveOutput': "Show live output for built-in shell calls",
        'config.liveOutputChars': "Live output limit",
        'config.chars': "{count} characters",
        'config.show': "Show",
        'config.hide': "Hide",
        'config.saving': "Saving…",
        'config.saved': "Preference saved.",
        'config.saveFailed': "Could not save this preference. Try again.",
      },
      zh: {
        'dock.label': '运行中的工具调用',
        'dock.title': '运行中的工具调用',
        'dock.count': '{count} 个运行中',
        'dock.idle': '当前没有运行中的工具调用或无响应的模型请求。',
        'dock.nested': '子调用',
        'action.end': '结束',
        'action.stopping': '正在结束…',
        'action.tooltip': '立即结束此工具调用并通知智能体',
        'action.aria': '结束工具调用',
        'action.ariaNested': '结束子工具调用',
        'options.show': '选项',
        'options.hide': '收起选项',
        'options.intentLabel': '结束后给智能体的指示：',
        'options.intent.stop': '不指定（默认）',
        'options.intent.stopAndRetry': '重试这次调用',
        'options.intent.doNotRetry': '不要重试这次调用',
        'options.noteLabel': '给智能体的备注（可选）',
        'options.notePlaceholder': '可填写停止原因或补充说明，会作为引用备注发送',
        'options.applyHint': '点击这一行的“结束”时生效。',
        'detail.show': '查看代码',
        'detail.hide': '收起代码',
        'detail.title': '调用代码 / 入参',
        'detail.loading': '正在读取调用内容…',
        'detail.failed': '无法读取调用内容（可能已经结束）。',
        'detail.truncated': '…（已截断）',
        'code.copy': '复制',
        'code.copied': '已复制',
        'output.title': '运行输出',
        'output.empty': '暂无输出。',
        'output.unavailable': '该工具在运行中不提供实时输出；调用结束后会在工具结果中显示输出。',
        'toast.notRunning': '这个工具调用已不在运行。',
        'toast.failed': '无法结束此工具调用，请重试。',
        'toast.alreadyCancelling': '这个工具调用已经在取消中。',
        'model.label': '模型请求',
        'model.dockTitle': '无响应的模型请求',
        'model.idle': '已静默 {seconds} 秒',
        'model.action': '结束并重试',
        'model.retrying': '正在重试…',
        'model.tooltip': '结束当前模型请求并取消本轮，然后通知智能体基于现有对话历史重试。',
        'model.aria': '结束无响应的模型请求并通知智能体重试',
        'toast.modelNotRunning': '该模型请求已不在运行。',
        'toast.modelRetrying': '已结束无响应的模型请求，智能体将基于现有历史重试。',
        'toast.modelFailed': '无法结束并重试该模型请求，请重试。',
        'config.intro': "更改会自动保存，并立即应用到停靠条。",
        'config.loading': "正在加载偏好设置…",
        'config.readOnly': "这些偏好在当前环境中为只读。",
        'config.group.toolCalls': "工具调用",
        'config.group.modelRequests': "模型请求",
        'config.group.liveOutput': "运行输出",
        'config.showCallIds': "在工具调用行中显示调用 ID",
        'config.modelIdleSeconds': "主模型请求静默多久后视为无响应",
        'config.seconds': "{seconds} 秒",
        'config.liveOutput': "内置 shell 调用运行时显示实时输出",
        'config.liveOutputChars': "实时输出上限",
        'config.chars': "{count} 个字符",
        'config.show': "显示",
        'config.hide': "隐藏",
        'config.saving': "正在保存…",
        'config.saved': "偏好设置已保存。",
        'config.saveFailed': "无法保存该偏好设置，请重试。",
      },
      ja: {
        'dock.label': '実行中のツール呼び出し',
        'dock.title': '実行中のツール呼び出し',
        'dock.count': '{count} 件実行中',
        'dock.idle': '実行中のツール呼び出しや応答のないモデルリクエストはありません。',
        'dock.nested': 'ネスト',
        'action.end': '終了',
        'action.stopping': '停止中…',
        'action.tooltip': 'このツール呼び出しを直ちに終了し、エージェントに通知します',
        'action.aria': 'ツール呼び出しを終了',
        'action.ariaNested': 'サブツール呼び出しを終了',
        'options.show': 'オプション',
        'options.hide': 'オプションを隠す',
        'options.intentLabel': '終了後、エージェントへの指示：',
        'options.intent.stop': '指定しない（既定）',
        'options.intent.stopAndRetry': 'この呼び出しを再試行',
        'options.intent.doNotRetry': 'この呼び出しを再試行しない',
        'options.noteLabel': 'エージェントへのメモ（任意）',
        'options.notePlaceholder': '停止理由や補足（任意、引用メモとして送信）',
        'options.applyHint': 'この呼び出しの「終了」を押すと適用されます。',
        'detail.show': 'コードを表示',
        'detail.hide': 'コードを隠す',
        'detail.title': '呼び出しコード / 入力',
        'detail.loading': '呼び出し内容を読み込み中…',
        'detail.failed': '呼び出し内容を読み込めませんでした（終了した可能性があります）。',
        'detail.truncated': '…（省略）',
        'code.copy': 'コピー',
        'code.copied': 'コピーしました',
        'output.title': '実行出力',
        'output.empty': '出力はまだありません。',
        'output.unavailable': 'このツールは実行中にリアルタイム出力を提供しません。呼び出し終了後、ツール結果に出力が表示されます。',
        'toast.notRunning': 'このツール呼び出しは現在実行されていません。',
        'toast.failed': 'ツール呼び出しを終了できませんでした。もう一度お試しください。',
        'toast.alreadyCancelling': 'このツール呼び出しはすでにキャンセル中です。',
        'model.label': 'モデルリクエスト',
        'model.dockTitle': '応答のないモデルリクエスト',
        'model.idle': '{seconds} 秒間無出力',
        'model.action': '終了して再試行',
        'model.retrying': '再試行中…',
        'model.tooltip': '現在のモデルリクエストを終了してこのターンをキャンセルし、既存の会話履歴を使って再試行するようエージェントに通知します。',
        'model.aria': '応答のないモデルリクエストを終了してエージェントに再試行を依頼',
        'toast.modelNotRunning': 'このモデルリクエストは現在実行されていません。',
        'toast.modelRetrying': '応答のないリクエストを終了しました。エージェントは既存の履歴から再試行します。',
        'toast.modelFailed': 'このモデルリクエストを終了して再試行できませんでした。もう一度お試しください。',
        'config.intro': "変更は自動的に保存され、ドックへすぐ反映されます。",
        'config.loading': "設定を読み込み中…",
        'config.readOnly': "この環境ではこれらの設定は読み取り専用です。",
        'config.group.toolCalls': "ツール呼び出し",
        'config.group.modelRequests': "モデルリクエスト",
        'config.group.liveOutput': "リアルタイム出力",
        'config.showCallIds': "ツール行に呼び出し ID を表示",
        'config.modelIdleSeconds': "メインモデルリクエストを無応答とみなすまでの時間",
        'config.seconds': "{seconds} 秒",
        'config.liveOutput': "組み込みシェル呼び出しの実行中にリアルタイム出力を表示",
        'config.liveOutputChars': "リアルタイム出力の上限",
        'config.chars': "{count} 文字",
        'config.show': "表示",
        'config.hide': "非表示",
        'config.saving': "保存中…",
        'config.saved': "設定を保存しました。",
        'config.saveFailed': "この設定を保存できませんでした。もう一度お試しください。",
      },
      es: {
        'dock.label': 'Llamadas a herramientas en ejecución',
        'dock.title': 'Llamadas a herramientas en ejecución',
        'dock.count': '{count} en ejecución',
        'dock.idle': 'No hay llamadas a herramientas activas ni solicitudes al modelo sin respuesta.',
        'dock.nested': 'Anidada',
        'action.end': 'Finalizar',
        'action.stopping': 'Deteniendo…',
        'action.tooltip': 'Finaliza esta llamada a herramienta de inmediato y avisa al agente',
        'action.aria': 'Finalizar llamada a herramienta',
        'action.ariaNested': 'Finalizar subllamada a herramienta',
        'options.show': 'Opciones',
        'options.hide': 'Ocultar opciones',
        'options.intentLabel': 'Tras detenerla, pedir al agente:',
        'options.intent.stop': 'Nada concreto (predeterminado)',
        'options.intent.stopAndRetry': 'Reintentar esta llamada',
        'options.intent.doNotRetry': 'No reintentar esta llamada',
        'options.noteLabel': 'Nota para el agente (opcional)',
        'options.notePlaceholder': 'Motivo o contexto opcional, enviado como nota citada',
        'options.applyHint': 'Se aplica al pulsar Finalizar en esta llamada.',
        'detail.show': 'Ver código',
        'detail.hide': 'Ocultar código',
        'detail.title': 'Código / entrada de la llamada',
        'detail.loading': 'Cargando entrada de la llamada…',
        'detail.failed': 'No se pudo cargar la entrada de esta llamada (puede haber terminado).',
        'detail.truncated': '… (truncado)',
        'code.copy': 'Copiar',
        'code.copied': 'Copiado',
        'output.title': 'Salida en vivo',
        'output.empty': 'Aún no hay salida.',
        'output.unavailable': 'Esta herramienta no ofrece salida en vivo mientras se ejecuta; aparecerá en el resultado de la herramienta al finalizar.',
        'toast.notRunning': 'Esta llamada a herramienta ya no está en ejecución.',
        'toast.failed': 'No se pudo finalizar esta llamada a herramienta. Inténtalo de nuevo.',
        'toast.alreadyCancelling': 'Esta llamada a herramienta ya se está cancelando.',
        'model.label': 'Solicitud al modelo',
        'model.dockTitle': 'Solicitud al modelo sin respuesta',
        'model.idle': '{seconds} s sin salida',
        'model.action': 'Finalizar y reintentar',
        'model.retrying': 'Reintentando…',
        'model.tooltip': 'Finaliza la solicitud al modelo, cancela este turno y pide al agente que reintente con el historial existente.',
        'model.aria': 'Finalizar la solicitud al modelo sin respuesta y pedir al agente que reintente',
        'toast.modelNotRunning': 'Esta solicitud al modelo ya no está en ejecución.',
        'toast.modelRetrying': 'Se finalizó la solicitud sin respuesta. El agente reintentará con el historial existente.',
        'toast.modelFailed': 'No se pudo finalizar y reintentar esta solicitud al modelo. Inténtalo de nuevo.',
        'config.intro': "Los cambios se guardan automáticamente y se aplican al dock de inmediato.",
        'config.loading': "Cargando preferencias…",
        'config.readOnly': "Estas preferencias son de solo lectura en este entorno.",
        'config.group.toolCalls': "Llamadas a herramientas",
        'config.group.modelRequests': "Solicitudes al modelo",
        'config.group.liveOutput': "Salida en vivo",
        'config.showCallIds': "Mostrar los ID de llamada en las filas de herramientas",
        'config.modelIdleSeconds': "Considerar una solicitud principal al modelo sin respuesta tras",
        'config.seconds': "{seconds} segundos",
        'config.liveOutput': "Mostrar la salida en vivo de las llamadas a shell integradas",
        'config.liveOutputChars': "Límite de salida en vivo",
        'config.chars': "{count} caracteres",
        'config.show': "Mostrar",
        'config.hide': "Ocultar",
        'config.saving': "Guardando…",
        'config.saved': "Preferencia guardada.",
        'config.saveFailed': "No se pudo guardar esta preferencia. Inténtalo de nuevo.",
      },
      fr: {
        'dock.label': "Appels d'outils en cours",
        'dock.title': "Appels d'outils en cours",
        'dock.count': '{count} en cours',
        'dock.idle': "Aucun appel d'outil actif ni requête modèle sans réponse.",
        'dock.nested': 'Imbriqué',
        'action.end': 'Terminer',
        'action.stopping': 'Arrêt…',
        'action.tooltip': "Terminer immédiatement cet appel d'outil et prévenir l'agent",
        'action.aria': "Terminer l'appel d'outil",
        'action.ariaNested': "Terminer le sous-appel d'outil",
        'options.show': 'Options',
        'options.hide': 'Masquer les options',
        'options.intentLabel': "Après l'arrêt, demander à l'agent de :",
        'options.intent.stop': 'Rien de précis (par défaut)',
        'options.intent.stopAndRetry': 'Réessayer cet appel',
        'options.intent.doNotRetry': 'Ne pas réessayer cet appel',
        'options.noteLabel': "Note pour l'agent (facultatif)",
        'options.notePlaceholder': 'Raison ou contexte facultatif, envoyé comme note citée',
        'options.applyHint': "S'applique lorsque vous cliquez sur Terminer pour cet appel.",
        'detail.show': 'Voir le code',
        'detail.hide': 'Masquer le code',
        'detail.title': "Code / entrée de l'appel",
        'detail.loading': "Chargement de l'entrée de l'appel…",
        'detail.failed': "Impossible de charger l'entrée de cet appel (il a peut-être terminé).",
        'detail.truncated': '… (tronqué)',
        'code.copy': 'Copier',
        'code.copied': 'Copié',
        'output.title': 'Sortie en direct',
        'output.empty': 'Aucune sortie pour le moment.',
        'output.unavailable': "Cet outil ne fournit pas de sortie en direct pendant son exécution ; elle apparaîtra dans le résultat de l'outil à la fin.",
        'toast.notRunning': "Cet appel d'outil n'est plus en cours d'exécution.",
        'toast.failed': "Impossible de terminer cet appel d'outil. Veuillez réessayer.",
        'toast.alreadyCancelling': "Cet appel d'outil est déjà en cours d'annulation.",
        'model.label': 'Requête modèle',
        'model.dockTitle': 'Requête modèle sans réponse',
        'model.idle': '{seconds} s sans sortie',
        'model.action': 'Arrêter et réessayer',
        'model.retrying': 'Nouvelle tentative…',
        'model.tooltip': "Arrête la requête modèle en cours, annule ce tour, puis demande à l'agent de réessayer avec l'historique existant.",
        'model.aria': "Arrêter la requête modèle sans réponse et demander à l'agent de réessayer",
        'toast.modelNotRunning': "Cette requête modèle n'est plus en cours.",
        'toast.modelRetrying': "La requête sans réponse a été arrêtée. L'agent va réessayer avec l'historique existant.",
        'toast.modelFailed': "Impossible d'arrêter et de relancer cette requête modèle. Veuillez réessayer.",
        'config.intro': "Les modifications sont enregistrées automatiquement et s'appliquent immédiatement à la barre.",
        'config.loading': "Chargement des préférences…",
        'config.readOnly': "Ces préférences sont en lecture seule dans cet environnement.",
        'config.group.toolCalls': "Appels d'outils",
        'config.group.modelRequests': "Requêtes modèle",
        'config.group.liveOutput': "Sortie en direct",
        'config.showCallIds': "Afficher les ID d'appel dans les lignes d'outils",
        'config.modelIdleSeconds': "Considérer une requête modèle principale comme bloquée après",
        'config.seconds': "{seconds} secondes",
        'config.liveOutput': "Afficher la sortie en direct des appels de shell intégrés",
        'config.liveOutputChars': "Limite de sortie en direct",
        'config.chars': "{count} caractères",
        'config.show': "Afficher",
        'config.hide': "Masquer",
        'config.saving': "Enregistrement…",
        'config.saved': "Préférence enregistrée.",
        'config.saveFailed': "Impossible d'enregistrer cette préférence. Veuillez réessayer.",
      },
      de: {
        'dock.label': 'Laufende Tool-Aufrufe',
        'dock.title': 'Laufende Tool-Aufrufe',
        'dock.count': '{count} laufen',
        'dock.idle': 'Keine aktiven Tool-Aufrufe oder nicht antwortenden Modellanfragen.',
        'dock.nested': 'Verschachtelt',
        'action.end': 'Beenden',
        'action.stopping': 'Wird beendet…',
        'action.tooltip': 'Diesen Tool-Aufruf sofort beenden und den Agenten benachrichtigen',
        'action.aria': 'Tool-Aufruf beenden',
        'action.ariaNested': 'Untergeordneten Tool-Aufruf beenden',
        'options.show': 'Optionen',
        'options.hide': 'Optionen ausblenden',
        'options.intentLabel': 'Nach dem Beenden den Agenten bitten:',
        'options.intent.stop': 'Nichts Bestimmtes (Standard)',
        'options.intent.stopAndRetry': 'Diesen Aufruf erneut versuchen',
        'options.intent.doNotRetry': 'Diesen Aufruf nicht erneut versuchen',
        'options.noteLabel': 'Hinweis für den Agenten (optional)',
        'options.notePlaceholder': 'Optionaler Grund oder Kontext, als zitierten Hinweis senden',
        'options.applyHint': 'Gilt, wenn Sie für diesen Aufruf auf Beenden drücken.',
        'detail.show': 'Code anzeigen',
        'detail.hide': 'Code ausblenden',
        'detail.title': 'Aufrufcode / Eingabe',
        'detail.loading': 'Aufrufeingabe wird geladen…',
        'detail.failed': 'Die Aufrufeingabe konnte nicht geladen werden (der Aufruf ist möglicherweise beendet).',
        'detail.truncated': '… (gekürzt)',
        'code.copy': 'Kopieren',
        'code.copied': 'Kopiert',
        'output.title': 'Live-Ausgabe',
        'output.empty': 'Noch keine Ausgabe.',
        'output.unavailable': 'Dieses Tool bietet während der Ausführung keine Live-Ausgabe; sie erscheint nach Abschluss im Tool-Ergebnis.',
        'toast.notRunning': 'Dieser Tool-Aufruf wird nicht mehr ausgeführt.',
        'toast.failed': 'Der Tool-Aufruf konnte nicht beendet werden. Bitte erneut versuchen.',
        'toast.alreadyCancelling': 'Dieser Tool-Aufruf wird bereits abgebrochen.',
        'model.label': 'Modellanfrage',
        'model.dockTitle': 'Nicht antwortende Modellanfrage',
        'model.idle': '{seconds}s ohne Ausgabe',
        'model.action': 'Beenden & erneut versuchen',
        'model.retrying': 'Wird wiederholt…',
        'model.tooltip': 'Beendet die laufende Modellanfrage, bricht diesen Zug ab und fordert den Agenten auf, mit dem vorhandenen Verlauf erneut zu versuchen.',
        'model.aria': 'Nicht antwortende Modellanfrage beenden und den Agenten zum erneuten Versuch auffordern',
        'toast.modelNotRunning': 'Diese Modellanfrage läuft nicht mehr.',
        'toast.modelRetrying': 'Die nicht antwortende Anfrage wurde beendet. Der Agent versucht es mit dem vorhandenen Verlauf erneut.',
        'toast.modelFailed': 'Die Modellanfrage konnte nicht beendet und erneut versucht werden. Bitte erneut versuchen.',
        'config.intro': "Änderungen werden automatisch gespeichert und sofort auf das Dock angewendet.",
        'config.loading': "Einstellungen werden geladen…",
        'config.readOnly': "Diese Einstellungen sind in dieser Umgebung schreibgeschützt.",
        'config.group.toolCalls': "Tool-Aufrufe",
        'config.group.modelRequests': "Modellanfragen",
        'config.group.liveOutput': "Live-Ausgabe",
        'config.showCallIds': "Aufruf-IDs in Tool-Zeilen anzeigen",
        'config.modelIdleSeconds': "Eine Haupt-Modellanfrage gilt als nicht antwortend nach",
        'config.seconds': "{seconds} Sekunden",
        'config.liveOutput': "Live-Ausgabe für integrierte Shell-Aufrufe anzeigen",
        'config.liveOutputChars': "Limit für Live-Ausgabe",
        'config.chars': "{count} Zeichen",
        'config.show': "Anzeigen",
        'config.hide': "Ausblenden",
        'config.saving': "Wird gespeichert…",
        'config.saved': "Einstellung gespeichert.",
        'config.saveFailed': "Diese Einstellung konnte nicht gespeichert werden. Bitte erneut versuchen.",
      },
      ru: {
        'dock.label': 'Выполняющиеся вызовы инструментов',
        'dock.title': 'Выполняющиеся вызовы инструментов',
        'dock.count': '{count} выполняется',
        'dock.idle': 'Нет активных вызовов инструментов или не отвечающих запросов к модели.',
        'dock.nested': 'Вложенный',
        'action.end': 'Завершить',
        'action.stopping': 'Остановка…',
        'action.tooltip': 'Немедленно завершить этот вызов инструмента и уведомить агента',
        'action.aria': 'Завершить вызов инструмента',
        'action.ariaNested': 'Завершить вложенный вызов инструмента',
        'options.show': 'Параметры',
        'options.hide': 'Скрыть параметры',
        'options.intentLabel': 'После остановки попросить агента:',
        'options.intent.stop': 'Ничего конкретного (по умолчанию)',
        'options.intent.stopAndRetry': 'Повторить этот вызов',
        'options.intent.doNotRetry': 'Не повторять этот вызов',
        'options.noteLabel': 'Примечание для агента (необязательно)',
        'options.notePlaceholder': 'Необязательная причина или контекст, отправляется как цитируемая заметка',
        'options.applyHint': 'Применяется при нажатии «Завершить» для этого вызова.',
        'detail.show': 'Показать код',
        'detail.hide': 'Скрыть код',
        'detail.title': 'Код / входные данные вызова',
        'detail.loading': 'Загрузка входных данных вызова…',
        'detail.failed': 'Не удалось загрузить входные данные вызова (возможно, он уже завершён).',
        'detail.truncated': '… (обрезано)',
        'code.copy': 'Копировать',
        'code.copied': 'Скопировано',
        'output.title': 'Вывод в реальном времени',
        'output.empty': 'Вывода пока нет.',
        'output.unavailable': 'Этот инструмент не предоставляет вывод в реальном времени во время выполнения; он появится в результате инструмента после завершения.',
        'toast.notRunning': 'Этот вызов инструмента больше не выполняется.',
        'toast.failed': 'Не удалось завершить этот вызов инструмента. Повторите попытку.',
        'toast.alreadyCancelling': 'Этот вызов инструмента уже отменяется.',
        'model.label': 'Запрос к модели',
        'model.dockTitle': 'Запрос к модели без ответа',
        'model.idle': '{seconds} с без вывода',
        'model.action': 'Завершить и повторить',
        'model.retrying': 'Повтор…',
        'model.tooltip': 'Завершает текущий запрос к модели, отменяет этот ход и просит агента повторить запрос с существующей историей диалога.',
        'model.aria': 'Завершить запрос к модели без ответа и попросить агента повторить',
        'toast.modelNotRunning': 'Этот запрос к модели больше не выполняется.',
        'toast.modelRetrying': 'Запрос без ответа завершён. Агент повторит его с существующей историей.',
        'toast.modelFailed': 'Не удалось завершить и повторить запрос к модели. Попробуйте ещё раз.',
        'config.intro': "Изменения сохраняются автоматически и сразу применяются к панели.",
        'config.loading': "Загрузка настроек…",
        'config.readOnly': "В этой среде эти настройки доступны только для чтения.",
        'config.group.toolCalls': "Вызовы инструментов",
        'config.group.modelRequests': "Запросы к модели",
        'config.group.liveOutput': "Вывод в реальном времени",
        'config.showCallIds': "Показывать ID вызова в строках инструментов",
        'config.modelIdleSeconds': "Считать основной запрос к модели зависшим после",
        'config.seconds': "{seconds} с",
        'config.liveOutput': "Показывать вывод в реальном времени для встроенных вызовов оболочки",
        'config.liveOutputChars': "Лимит вывода в реальном времени",
        'config.chars': "{count} символов",
        'config.show': "Показать",
        'config.hide': "Скрыть",
        'config.saving': "Сохранение…",
        'config.saved': "Настройка сохранена.",
        'config.saveFailed': "Не удалось сохранить эту настройку. Попробуйте ещё раз.",
      },
      pt: {
        'dock.label': 'Chamadas de ferramentas em execução',
        'dock.title': 'Chamadas de ferramentas em execução',
        'dock.count': '{count} em execução',
        'dock.idle': 'Nenhuma chamada de ferramenta ativa ou pedido ao modelo sem resposta.',
        'dock.nested': 'Aninhada',
        'action.end': 'Encerrar',
        'action.stopping': 'Interrompendo…',
        'action.tooltip': 'Encerrar esta chamada de ferramenta imediatamente e avisar o agente',
        'action.aria': 'Encerrar chamada de ferramenta',
        'action.ariaNested': 'Encerrar subchamada de ferramenta',
        'options.show': 'Opções',
        'options.hide': 'Ocultar opções',
        'options.intentLabel': 'Após encerrar, pedir ao agente que:',
        'options.intent.stop': 'Nada específico (padrão)',
        'options.intent.stopAndRetry': 'Repetir esta chamada',
        'options.intent.doNotRetry': 'Não repetir esta chamada',
        'options.noteLabel': 'Nota para o agente (opcional)',
        'options.notePlaceholder': 'Motivo ou contexto opcional, enviado como nota citada',
        'options.applyHint': 'Aplica-se ao pressionar Encerrar nesta chamada.',
        'detail.show': 'Ver código',
        'detail.hide': 'Ocultar código',
        'detail.title': 'Código / entrada da chamada',
        'detail.loading': 'Carregando entrada da chamada…',
        'detail.failed': 'Não foi possível carregar a entrada desta chamada (ela pode ter terminado).',
        'detail.truncated': '… (truncado)',
        'code.copy': 'Copiar',
        'code.copied': 'Copiado',
        'output.title': 'Saída ao vivo',
        'output.empty': 'Ainda sem saída.',
        'output.unavailable': 'Esta ferramenta não oferece saída ao vivo durante a execução; ela aparecerá no resultado da ferramenta ao finalizar.',
        'toast.notRunning': 'Esta chamada de ferramenta não está mais em execução.',
        'toast.failed': 'Não foi possível encerrar esta chamada de ferramenta. Tente novamente.',
        'toast.alreadyCancelling': 'Esta chamada de ferramenta já está sendo cancelada.',
        'model.label': 'Pedido ao modelo',
        'model.dockTitle': 'Pedido ao modelo sem resposta',
        'model.idle': '{seconds}s sem saída',
        'model.action': 'Encerrar e tentar novamente',
        'model.retrying': 'Tentando novamente…',
        'model.tooltip': 'Encerra o pedido ao modelo em andamento, cancela este turno e pede ao agente que tente novamente com o histórico existente.',
        'model.aria': 'Encerrar pedido ao modelo sem resposta e pedir ao agente para tentar novamente',
        'toast.modelNotRunning': 'Este pedido ao modelo não está mais em execução.',
        'toast.modelRetrying': 'O pedido sem resposta foi encerrado. O agente tentará novamente com o histórico existente.',
        'toast.modelFailed': 'Não foi possível encerrar e tentar novamente este pedido ao modelo. Tente novamente.',
        'config.intro': "As alterações são salvas automaticamente e aplicadas à barra imediatamente.",
        'config.loading': "Carregando preferências…",
        'config.readOnly': "Estas preferências são somente leitura neste ambiente.",
        'config.group.toolCalls': "Chamadas de ferramenta",
        'config.group.modelRequests': "Pedidos ao modelo",
        'config.group.liveOutput': "Saída ao vivo",
        'config.showCallIds': "Mostrar IDs de chamada nas linhas de ferramenta",
        'config.modelIdleSeconds': "Considerar um pedido principal ao modelo sem resposta após",
        'config.seconds': "{seconds} segundos",
        'config.liveOutput': "Mostrar saída ao vivo para chamadas de shell integradas",
        'config.liveOutputChars': "Limite da saída ao vivo",
        'config.chars': "{count} caracteres",
        'config.show': "Mostrar",
        'config.hide': "Ocultar",
        'config.saving': "Salvando…",
        'config.saved': "Preferência salva.",
        'config.saveFailed': "Não foi possível salvar esta preferência. Tente novamente.",
      },
    }

    /* --------------------------------------------------------------- wire */

    async function readJson(response) {
      let data = null
      try { data = await response.json() } catch { data = null }
      if (data !== null && typeof data === 'object' && data.ok === false && typeof data.error === 'string') {
        return data
      }
      if (!response.ok) throw new Error('HTTP ' + response.status)
      if (data === null || typeof data !== 'object') throw new Error('Invalid response')
      return data
    }

    const SSE_BOUNDARY = /\r?\n\r?\n/

    function parseSseBlock(block) {
      let event = 'message'
      const data = []
      for (const line of block.split(/\r?\n/)) {
        if (line === '' || line.startsWith(':')) continue
        const colon = line.indexOf(':')
        const field = colon === -1 ? line : line.slice(0, colon)
        let value = colon === -1 ? '' : line.slice(colon + 1)
        if (value.startsWith(' ')) value = value.slice(1)
        if (field === 'event') event = value
        else if (field === 'data') data.push(value)
      }
      if (data.length === 0) return null
      try {
        return { event, data: JSON.parse(data.join('\n')) }
      } catch {
        return null
      }
    }

    // Consume one long-lived SSE response. Returning true from onEvent stops
    // reading early (used by terminal details); an abort rejects reader.read().
    async function readEventStream(response, signal, onEvent) {
      if (response.body === null || typeof response.body?.getReader !== 'function') {
        throw new Error('Invalid event stream')
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (signal.aborted) return false
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let match
          while ((match = SSE_BOUNDARY.exec(buffer)) !== null) {
            const block = buffer.slice(0, match.index)
            buffer = buffer.slice(match.index + match[0].length)
            const parsed = parseSseBlock(block)
            if (parsed !== null && onEvent(parsed.event, parsed.data) === true) return true
          }
        }
        buffer += decoder.decode()
        if (buffer.trim() !== '') {
          const parsed = parseSseBlock(buffer)
          if (parsed !== null && onEvent(parsed.event, parsed.data) === true) return true
        }
        return false
      } finally {
        try { reader.releaseLock() } catch {}
      }
    }

    function isEventStream(response) {
      const type = typeof response.headers?.get === 'function' ? response.headers.get('content-type') : ''
      return typeof type === 'string' && type.toLowerCase().includes('text/event-stream')
    }

    // The Host pushes a fresh full row snapshot on every committed change and
    // once more on reconnect. There is no periodic request here.
    async function streamRowEvents(sessionId, signal, onSnapshot) {
      const response = await fetch(EVENTS_URL + '?sessionId=' + encodeURIComponent(sessionId), {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { accept: 'text/event-stream' },
        signal,
      })
      if (!isEventStream(response) || !response.ok) throw new Error('HTTP ' + response.status)
      await readEventStream(response, signal, (event, data) => {
        if (event !== 'state' || data === null || typeof data !== 'object' || data.ok !== true) return false
        onSnapshot(data)
        return false
      })
    }

    // One open panel owns one detail stream. The Host sends the current code
    // and output immediately and then a coalesced snapshot only when the Job's
    // output ring advances, followed by a terminal gone event.
    async function streamDetailEvents(call, signal, onEvent) {
      const url = DETAIL_EVENTS_URL
        + '?sessionId=' + encodeURIComponent(call.sessionId)
        + '&callId=' + encodeURIComponent(call.callId)
      const response = await fetch(url, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { accept: 'text/event-stream' },
        signal,
      })
      if (isEventStream(response) && response.ok) {
        let terminal = false
        await readEventStream(response, signal, (event, data) => {
          if (event === 'detail' && data !== null && typeof data === 'object' && data.ok === true) {
            onEvent({ type: 'detail', detail: data })
            return false
          }
          if (event === 'gone') {
            terminal = true
            onEvent({ type: 'gone', detail: data })
            return true
          }
          return false
        })
        if (terminal) return { terminal: true }
        if (signal.aborted) return { aborted: true }
        throw new Error('Detail stream ended')
      }
      let data = null
      try { data = await response.json() } catch { data = null }
      if (data !== null && typeof data === 'object' && data.ok === false
        && (data.error === 'not_running' || data.error === 'invalid_request')) {
        onEvent({ type: 'gone', detail: data })
        return { terminal: true }
      }
      throw new Error('HTTP ' + response.status)
    }

    function reconnectDelay(attempt) {
      return Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.min(attempt, 4))
    }

    // Abortable one-shot retry delay. This runs only after a push stream is
    // lost; it is connection recovery, not a recurring status request.
    function waitForRetry(delay, signal) {
      return new Promise((resolve) => {
        if (signal.aborted) {
          resolve()
          return
        }
        let timer = null
        const done = () => {
          if (timer !== null) clearTimeout(timer)
          signal.removeEventListener('abort', done)
          resolve()
        }
        timer = setTimeout(done, delay)
        signal.addEventListener('abort', done, { once: true })
      })
    }

    async function stopToolCall(sessionId, callId, options, signal) {
      const body = { sessionId, callId }
      if (options !== null && typeof options === 'object') {
        if (options.intent === 'stop-and-retry' || options.intent === 'do-not-retry') {
          body.intent = options.intent
        }
        if (typeof options.note === 'string' && options.note.trim() !== '') {
          body.note = options.note
        }
      }
      const response = await fetch(STOP_URL, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      })
      return readJson(response)
    }

    async function retryStalledModelRequest(sessionId, requestId, signal) {
      const response = await fetch(MODEL_RETRY_URL, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, requestId }),
        signal,
      })
      return readJson(response)
    }

    function callKey(call) {
      return call.sessionId + '\u0000' + call.callId
    }

    function normalizeCalls(raw) {
      const calls = []
      for (const value of raw) {
        if (value === null || typeof value !== 'object') continue
        if (typeof value.callId !== 'string' || value.callId === '') continue
        if (typeof value.sessionId !== 'string' || value.sessionId === '') continue
        const rootCallId = typeof value.rootCallId === 'string' && value.rootCallId !== ''
          ? value.rootCallId
          : value.callId
        calls.push({
          sessionId: value.sessionId,
          callId: value.callId,
          rootCallId,
          nested: value.callId !== rootCallId,
          toolName: typeof value.toolName === 'string' ? value.toolName : '',
          title: typeof value.title === 'string' ? value.title : '',
          stopping: value.stopping === true,
        })
      }
      return calls
    }

    function normalizeOutput(raw) {
      if (raw !== null && typeof raw === 'object' && raw.available === true && typeof raw.text === 'string') {
        return { available: true, text: raw.text, truncated: raw.truncated === true }
      }
      return { available: false, text: '', truncated: false }
    }

    function normalizeRequests(raw) {
      const requests = []
      for (const value of raw) {
        if (value === null || typeof value !== 'object') continue
        if (typeof value.id !== 'string' || value.id === '') continue
        if (typeof value.sessionId !== 'string' || value.sessionId === '') continue
        const idle = typeof value.idleMs === 'number' && Number.isFinite(value.idleMs) ? value.idleMs : 0
        requests.push({
          id: value.id,
          sessionId: value.sessionId,
          provider: typeof value.provider === 'string' ? value.provider : '',
          model: typeof value.model === 'string' ? value.model : '',
          idleMs: Math.max(0, idle),
        })
      }
      return requests
    }

    /* ----------------------------------------------------------- component */

    const SELECT_FIELDS = [
      {
        key: 'modelIdleSeconds',
        choices: SETTINGS_CHOICES.modelIdleSeconds,
        optionLabel: (t, choice) => t('config.seconds', { seconds: choice }),
      },
      {
        key: 'liveOutputChars',
        choices: SETTINGS_CHOICES.liveOutputChars,
        optionLabel: (t, choice) => t('config.chars', { count: choice }),
      },
    ]

    // Scoped layout CSS for the containers and rows DSH primitives do not
    // provide: the dock card geometry (same width, centering, radius, surface
    // and elevation as the original plugin and the stock dock cards), the
    // options/detail wrappers, and the settings card's compact grouped
    // two-column rows with a token-styled dropdown trigger. Controls, icons,
    // code blocks, and feedback stay DSH primitives; every color and theme
    // value below comes from DSH tokens.
    const DOCK_CSS = [
      '.dsh-mb-dock{box-sizing:border-box;flex:none;width:calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));max-width:calc(var(--dsh-composer-card-max-width) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));margin:0 auto;padding:8px 12px;border:0;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-1));box-shadow:var(--dsw-elevation-panel);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}',
      '.dsh-mb-head{display:flex;align-items:center;gap:8px;min-width:0}',
      '.dsh-mb-head-icon{display:inline-flex;flex:none;align-items:center;justify-content:center;width:16px;height:16px;color:var(--dsw-alias-state-error-primary)}',
      '.dsh-mb-title{flex:none;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}',
      '.dsh-mb-count{flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.dsh-mb-items{display:flex;flex-direction:column;align-items:stretch;gap:6px;margin-top:6px;min-width:0}',
      '.dsh-mb-entry{display:flex;flex-direction:column;min-width:0}',
      '.dsh-mb-row{box-sizing:border-box;width:100%;min-width:0;padding:3px 4px 3px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px}',
      '.dsh-mb-row .dsh-mb-row-content{flex:1 1 auto;min-width:0;width:auto}',
      '.dsh-mb-row [data-disclosure-header][data-has-accessory] > [data-disclosure-row]{flex:1 1 auto;min-width:0}',
      '.dsh-mb-row .dsh-mb-row-layout{flex:1 1 auto;min-width:0;gap:6px}',
      '.dsh-mb-row .dsh-mb-row-action{flex:none;white-space:nowrap}',
      '.dsh-mb-row .dsh-mb-tool{flex:none;font-size:12px;font-weight:600;line-height:18px;white-space:nowrap;color:var(--dsw-alias-label-primary)}',
      '.dsh-mb-summary{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.dsh-mb-row-tag{flex:none}',
      '.dsh-mb-id{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-family:ui-monospace,monospace;font-size:11px;line-height:17px}',
      '.dsh-mb-empty{padding:3px 4px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.dsh-mb-feedback{margin-top:6px;font-size:12px;line-height:18px;overflow-wrap:anywhere}',
      '.dsh-mb-detail{box-sizing:border-box;margin-top:4px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-mb-options{display:flex;flex-direction:column;gap:6px}',
      '.dsh-mb-detail-label{margin:0 0 4px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}',
      '.dsh-mb-option-label{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}',
      '.dsh-mb-detail-note{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.dsh-mb-output{margin-top:8px;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-mb-options .dsh-mb-intent-control{width:100%;justify-content:space-between}',
    ].join('')

    const CONFIG_CSS = [
      '.dsh-mb-config{box-sizing:border-box;width:100%;max-width:960px;padding:4px 0;color:var(--dsw-alias-label-primary)}',
      '.dsh-mb-config-group{display:flex;flex-direction:column;gap:10px}',
      '.dsh-mb-config-group+.dsh-mb-config-group{margin-top:18px;padding-top:18px;border-top:1px solid var(--dsw-alias-border-l2)}',
      '.dsh-mb-config-group-title{margin:0;color:inherit;font-size:16px;font-weight:600;line-height:24px;letter-spacing:.01em}',
      '.dsh-mb-config-row{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:10px 0}',
      '.dsh-mb-config-label{min-width:0;font-size:14px;font-weight:400;line-height:22px;color:var(--dsw-alias-label-primary)}',
      '.dsh-mb-config-note{margin:0 0 6px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}',
      '.dsh-mb-config-footer{margin-top:14px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.dsh-mb-config-footer.is-error{color:var(--dsw-alias-state-error-primary)}',
      '.dsh-mb-config-menu{flex:none;min-width:140px;max-width:55%}',
      '.dsh-mb-config-trigger{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;height:32px;margin:0;padding:0 8px 0 10px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:22px;cursor:pointer}',
      '.dsh-mb-config-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dsh-mb-config-trigger:disabled{cursor:default;opacity:.5}',
      '.dsh-mb-config-trigger-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-mb-config-chevron{flex:none;color:var(--dsw-alias-label-secondary)}',
      '@media (max-width:520px){.dsh-mb-config-row{gap:14px}}',
    ].join('')

    /**
     * Bundle configuration card: the compact grouped two-column rows of the
     * original plugin. Switches are DSH Switch primitives, the bounded choices
     * are DSH Menu dropdowns (portal, keyboard, and focus handled by the
     * primitive) behind a token-styled trigger, and every change saves
     * immediately through DSH's configForms store.
     */
    function ConfigPage({ t }) {
      const snapshot = useSyncExternalStore(settingsStore.subscribe, settingsStore.getSnapshot)
      const [busyKey, setBusyKey] = useState(null)
      const [notice, setNotice] = useState(null)
      const [openSelectKey, setOpenSelectKey] = useState(null)
      const ready = snapshot.status === 'ready'
      const editable = ready && snapshot.writable === true
      const value = snapshot.value
      useEffect(() => {
        if (openSelectKey === null) return
        if (!editable || (openSelectKey === 'liveOutputChars' && value.liveOutput === 'hide')) setOpenSelectKey(null)
      }, [openSelectKey, editable, value.liveOutput])
      if (snapshot.status === 'unavailable') return null
      const save = (key, next) => {
        if (!editable || busyKey !== null || value[key] === next) return
        setBusyKey(key)
        setNotice(null)
        setOpenSelectKey(null)
        return settingsStore.set(key, next).then((ok) => {
          setBusyKey(current => current === key ? null : current)
          setNotice(ok ? { tone: 'ok', text: t('config.saved') } : { tone: 'error', text: t('config.saveFailed') })
        }, () => {
          setBusyKey(current => current === key ? null : current)
          setNotice({ tone: 'error', text: t('config.saveFailed') })
        })
      }
      const switchRow = (key, label) => {
        const checked = value[key] === 'show'
        const disabled = !editable || busyKey !== null
        return h('div', { key, className: 'dsh-mb-config-row', 'data-manual-brake-setting': key }, [
          h('span', { key: 'label', id: 'dsh-mb-setting-' + key + '-label', className: 'dsh-mb-config-label' }, label),
          h(Switch, {
            key: 'switch',
            checked,
            label,
            disabled,
            onChange: (next) => { void save(key, next ? 'show' : 'hide') },
          }),
        ])
      }
      const selectRow = (field, label) => {
        const key = field.key
        const current = field.choices.includes(value[key]) ? value[key] : field.choices[0]
        const disabled = !editable || busyKey !== null || (key === 'liveOutputChars' && value.liveOutput === 'hide')
        const open = openSelectKey === key && !disabled
        const labelId = 'dsh-mb-setting-' + key + '-label'
        const valueId = 'dsh-mb-setting-' + key + '-value'
        const trigger = h('button', {
          key: 'trigger',
          id: 'dsh-mb-setting-' + key,
          type: 'button',
          className: 'dsh-mb-config-trigger',
          disabled,
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          'aria-labelledby': labelId + ' ' + valueId,
          onClick: () => setOpenSelectKey(currentKey => currentKey === key ? null : key),
        }, [
          h('span', { key: 'value', id: valueId, className: 'dsh-mb-config-trigger-label' }, field.optionLabel(t, current)),
          h(IconChevronDownOutlineRegular, { key: 'chevron', size: 12, className: 'dsh-mb-config-chevron' }),
        ])
        return h('div', { key, className: 'dsh-mb-config-row', 'data-manual-brake-setting': key }, [
          h('span', { key: 'label', id: labelId, className: 'dsh-mb-config-label' }, label),
          h(Menu, {
            key: 'menu',
            className: 'dsh-mb-config-menu',
            open,
            onClose: () => setOpenSelectKey(currentKey => currentKey === key ? null : currentKey),
            onSelect: (id) => {
              setOpenSelectKey(null)
              if (field.choices.includes(id)) void save(key, id)
            },
            selectedId: current,
            items: field.choices.map(choice => ({ id: choice, label: field.optionLabel(t, choice) })),
            portal: true,
            autoFocus: true,
            minWidthFromAnchor: true,
            anchor: trigger,
          }),
        ])
      }
      const failed = notice !== null && notice.tone === 'error'
      return h(React.Fragment, null, [
        h('style', { key: 'style' }, CONFIG_CSS),
        h('div', { key: 'config', className: 'dsh-mb-config', 'data-manual-brake-config': '' }, [
          !ready
            ? h('p', { key: 'loading', className: 'dsh-mb-config-note', role: 'status' }, t('config.loading'))
            : null,
          ready && !snapshot.writable
            ? h('p', { key: 'readonly', className: 'dsh-mb-config-note', role: 'status' }, t('config.readOnly'))
            : null,
          h('div', { key: 'toolCalls', className: 'dsh-mb-config-group', role: 'group', 'aria-label': t('config.group.toolCalls') }, [
            h('h3', { key: 'title', className: 'dsh-mb-config-group-title' }, t('config.group.toolCalls')),
            switchRow('showCallIds', t('config.showCallIds')),
          ]),
          h('div', { key: 'modelRequests', className: 'dsh-mb-config-group', role: 'group', 'aria-label': t('config.group.modelRequests') }, [
            h('h3', { key: 'title', className: 'dsh-mb-config-group-title' }, t('config.group.modelRequests')),
            selectRow(SELECT_FIELDS[0], t('config.modelIdleSeconds')),
          ]),
          h('div', { key: 'liveOutput', className: 'dsh-mb-config-group', role: 'group', 'aria-label': t('config.group.liveOutput') }, [
            h('h3', { key: 'title', className: 'dsh-mb-config-group-title' }, t('config.group.liveOutput')),
            switchRow('liveOutput', t('config.liveOutput')),
            selectRow(SELECT_FIELDS[1], t('config.liveOutputChars')),
          ]),
          ready
            ? h('div', {
              key: 'status',
              className: 'dsh-mb-config-footer' + (failed ? ' is-error' : ''),
              role: failed ? 'alert' : 'status',
              'data-manual-brake-config-notice': failed ? 'error' : notice !== null ? 'ok' : undefined,
            }, busyKey !== null ? t('config.saving') : notice !== null ? notice.text : t('config.intro'))
            : null,
        ]),
      ])
    }

    function ActiveCallsDock({ sessionId, t }) {
      const settingsSnapshot = useSyncExternalStore(settingsStore.subscribe, settingsStore.getSnapshot)
      const settings = settingsSnapshot.value
      const [calls, setCalls] = useState([])
      const [busyKeys, setBusyKeys] = useState({})
      const [viewKeys, setViewKeys] = useState({})
      const [optionKeys, setOptionKeys] = useState({})
      const [stopOptions, setStopOptions] = useState({})
      const [intentMenuKey, setIntentMenuKey] = useState(null)
      const [details, setDetails] = useState({})
      const [detailLoading, setDetailLoading] = useState({})
      const [detailErrors, setDetailErrors] = useState({})
      const [feedback, setFeedback] = useState(null)
      const [feedbackTone, setFeedbackTone] = useState('error')
      const [requests, setRequests] = useState([])
      const [modelBusyId, setModelBusyId] = useState(null)
      const [clockTick, setClockTick] = useState(0)
      const mountedRef = useRef(true)
      const busyRef = useRef(new Set())
      const stopControllersRef = useRef(new Set())
      const modelControllersRef = useRef(new Set())
      const modelBusyRef = useRef(null)
      const detailStreamsRef = useRef(new Map())
      const detailControllersRef = useRef(new Set())
      const feedbackTimerRef = useRef(null)

      function showFeedback(message, tone = 'error') {
        if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current)
        setFeedbackTone(tone)
        setFeedback(message)
        feedbackTimerRef.current = setTimeout(() => {
          feedbackTimerRef.current = null
          if (mountedRef.current) setFeedback(null)
        }, FEEDBACK_MS)
      }

      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
          for (const controller of stopControllersRef.current) controller.abort()
          stopControllersRef.current.clear()
          for (const controller of modelControllersRef.current) controller.abort()
          modelControllersRef.current.clear()
          for (const controller of detailControllersRef.current) controller.abort()
          detailControllersRef.current.clear()
          if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current)
        }
      }, [])

      // Rows come only from the Host's pushed snapshots for this Session. The
      // stream is re-opened when the browser reports the connection returned;
      // while it is down the last confirmed rows stay visible.
      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') {
          setCalls([])
          setRequests([])
          return undefined
        }
        let disposed = false
        let attempt = 0
        let lastCalls = '[]'
        let controller = null
        const applySnapshot = (raw) => {
          const own = normalizeCalls(Array.isArray(raw.calls) ? raw.calls : [])
            .filter(call => call.sessionId === sessionId)
          const serializedCalls = JSON.stringify(own)
          if (serializedCalls !== lastCalls) {
            lastCalls = serializedCalls
            setCalls(own)
          }
          const ownRequests = normalizeRequests(Array.isArray(raw.requests) ? raw.requests : [])
            .filter(request => request.sessionId === sessionId)
          // Each pushed snapshot carries the Host's idle time for that instant.
          // Anchoring it to the local clock lets the row threshold and silent
          // seconds advance without any further request; always re-anchor even
          // when the numeric fields happen to equal the previous snapshot.
          const observedAt = Date.now()
          setRequests(ownRequests.map(request => ({ ...request, observedAt })))
        }
        const connect = async () => {
          if (disposed) return
          const current = new AbortController()
          controller = current
          try {
            await streamRowEvents(sessionId, current.signal, (raw) => {
              if (disposed || current.signal.aborted) return
              attempt = 0
              applySnapshot(raw)
            })
          } catch (error) {
            // Stream failure or abort: fall through to the one-shot retry.
          }
          if (disposed || current.signal.aborted) return
          const delay = reconnectDelay(attempt)
          attempt += 1
          await waitForRetry(delay, current.signal)
          if (!disposed && !current.signal.aborted) void connect()
        }
        setCalls([])
        setRequests([])
        void connect()
        return () => {
          disposed = true
          if (controller !== null) controller.abort()
        }
      }, [sessionId])

      const updateStopOption = (call, patch) => {
        const key = callKey(call)
        setStopOptions(previous => ({
          ...previous,
          [key]: { ...(previous[key] ?? { intent: 'stop', note: '' }), ...patch },
        }))
      }

      const toggleOptions = (call) => {
        const key = callKey(call)
        setIntentMenuKey(current => current === key ? null : current)
        setOptionKeys(previous => ({ ...previous, [key]: previous[key] !== true }))
      }

      const stopOne = (call) => {
        const key = callKey(call)
        if (busyRef.current.has(key)) return
        busyRef.current.add(key)
        setBusyKeys(previous => ({ ...previous, [key]: true }))
        const controller = new AbortController()
        stopControllersRef.current.add(controller)
        const timeoutId = setTimeout(() => {
          const error = new Error('Stop request timed out')
          error.name = 'TimeoutError'
          controller.abort(error)
        }, REQUEST_TIMEOUT_MS)
        stopToolCall(call.sessionId, call.callId, stopOptions[key] ?? { intent: 'stop', note: '' }, controller.signal).then((result) => {
          if (!mountedRef.current) return
          if (result?.ok === true) {
            setCalls(previous => previous.map(item =>
              callKey(item) === key ? { ...item, stopping: true } : item))
            setOptionKeys(previous => {
              if (previous[key] !== true) return previous
              return { ...previous, [key]: false }
            })
            setIntentMenuKey(current => current === key ? null : current)
            return
          }
          if (result?.error === 'not_running') {
            setCalls(previous => previous.filter(item => callKey(item) !== key))
            showFeedback(t('toast.notRunning'))
            return
          }
          if (result?.error === 'already_cancelling') {
            showFeedback(t('toast.alreadyCancelling'))
            return
          }
          showFeedback(t('toast.failed'))
        }, (error) => {
          if (!mountedRef.current || error?.name === 'AbortError') return
          showFeedback(t('toast.failed'))
        }).finally(() => {
          clearTimeout(timeoutId)
          busyRef.current.delete(key)
          stopControllersRef.current.delete(controller)
          if (mountedRef.current) {
            setBusyKeys(previous => {
              if (previous[key] !== true) return previous
              const next = { ...previous }
              delete next[key]
              return next
            })
          }
        })
      }

      const retryModel = (request) => {
        if (modelBusyRef.current !== null) return
        modelBusyRef.current = request.id
        setModelBusyId(request.id)
        const controller = new AbortController()
        modelControllersRef.current.add(controller)
        const timeoutId = setTimeout(() => {
          const error = new Error('Model retry request timed out')
          error.name = 'TimeoutError'
          controller.abort(error)
        }, REQUEST_TIMEOUT_MS)
        retryStalledModelRequest(request.sessionId, request.id, controller.signal).then((result) => {
          if (!mountedRef.current) return
          if (result?.ok === true) {
            setRequests(previous => previous.filter(item => item.id !== request.id))
            showFeedback(t('toast.modelRetrying'), 'ok')
            return
          }
          if (result?.error === 'not_running') {
            setRequests(previous => previous.filter(item => item.id !== request.id))
            showFeedback(t('toast.modelNotRunning'))
            return
          }
          showFeedback(t('toast.modelFailed'))
        }, (error) => {
          if (!mountedRef.current || error?.name === 'AbortError') return
          showFeedback(t('toast.modelFailed'))
        }).finally(() => {
          clearTimeout(timeoutId)
          modelControllersRef.current.delete(controller)
          if (modelBusyRef.current === request.id) {
            modelBusyRef.current = null
            if (mountedRef.current) setModelBusyId(null)
          }
        })
      }

      const clearDetailError = (key) => {
        setDetailErrors(previous => {
          if (previous[key] === undefined) return previous
          const next = { ...previous }
          delete next[key]
          return next
        })
      }

      const clearDetailLoading = (key) => {
        setDetailLoading(previous => {
          if (previous[key] !== true) return previous
          const next = { ...previous }
          delete next[key]
          return next
        })
      }

      // Open one pushed detail stream for an expanded call. The stream carries
      // the current code immediately and then coalesced output snapshots while
      // the Job writes, so no periodic detail request is needed. A lost stream
      // is retried with backoff until the panel closes or the call settles.
      const openDetail = (call, initial, live, chars) => {
        const key = callKey(call)
        const existing = detailStreamsRef.current.get(key)
        if (existing !== undefined) {
          if (existing.live === live && existing.chars === chars) return
          existing.controller.abort()
          detailStreamsRef.current.delete(key)
        }
        if (initial) {
          setDetailLoading(previous => ({ ...previous, [key]: true }))
          clearDetailError(key)
        }
        const controller = new AbortController()
        const entry = { controller, live, chars }
        detailStreamsRef.current.set(key, entry)
        detailControllersRef.current.add(controller)
        const signal = controller.signal
        let hasDetail = !initial
        const run = async () => {
          let attempt = 0
          while (!signal.aborted) {
            try {
              const outcome = await streamDetailEvents(call, signal, (event) => {
                if (!mountedRef.current || signal.aborted) return
                if (event.type === 'detail') {
                  attempt = 0
                  hasDetail = true
                  const detail = event.detail
                  setDetails(previous => ({
                    ...previous,
                    [key]: {
                      code: typeof detail.code === 'string' ? detail.code : '',
                      truncated: detail.truncated === true,
                      output: normalizeOutput(detail.output),
                    },
                  }))
                  clearDetailError(key)
                  clearDetailLoading(key)
                  return
                }
                if (event.type === 'gone') {
                  clearDetailLoading(key)
                  if (!hasDetail) {
                    setDetailErrors(previous => ({ ...previous, [key]: t('detail.failed') }))
                  }
                }
              })
              if (signal.aborted) return
              if (outcome !== null && typeof outcome === 'object' && outcome.terminal === true) return
            } catch (error) {
              if (signal.aborted || error?.name === 'AbortError') return
              if (!hasDetail) {
                clearDetailLoading(key)
                setDetailErrors(previous => ({ ...previous, [key]: t('detail.failed') }))
              }
            }
            if (signal.aborted) return
            const delay = reconnectDelay(attempt)
            attempt += 1
            await waitForRetry(delay, signal)
          }
        }
        void run().finally(() => {
          detailControllersRef.current.delete(controller)
          if (detailStreamsRef.current.get(key) !== entry) return
          detailStreamsRef.current.delete(key)
          if (mountedRef.current) clearDetailLoading(key)
        })
      }

      const toggleDetail = (call) => {
        const key = callKey(call)
        if (viewKeys[key] === true) {
          setViewKeys(previous => ({ ...previous, [key]: false }))
          const entry = detailStreamsRef.current.get(key)
          if (entry !== undefined) {
            detailStreamsRef.current.delete(key)
            entry.controller.abort()
          }
          return
        }
        setViewKeys(previous => ({ ...previous, [key]: true }))
        openDetail(call, details[key] === undefined, settings.liveOutput === 'show', settings.liveOutputChars)
      }

      // Reconcile open detail streams with expanded rows and live preferences.
      // Collapsing a row, settling a call, hiding live output, or changing the
      // output limit aborts the old push stream; nothing here polls.
      useEffect(() => {
        const live = settings.liveOutput === 'show'
        const chars = settings.liveOutputChars
        const expanded = new Set()
        for (const call of calls) {
          const key = callKey(call)
          if (viewKeys[key] !== true) continue
          expanded.add(key)
          const current = detailStreamsRef.current.get(key)
          if (current === undefined) {
            openDetail(call, details[key] === undefined, live, chars)
          } else if (current.live !== live || current.chars !== chars) {
            openDetail(call, false, live, chars)
          }
        }
        for (const [key, entry] of [...detailStreamsRef.current]) {
          if (expanded.has(key)) continue
          detailStreamsRef.current.delete(key)
          entry.controller.abort()
        }
      }, [calls, viewKeys, settings.liveOutput, settings.liveOutputChars])

      const modelIdleSeconds = Number(settings.modelIdleSeconds)
      const modelIdleMs = Number.isFinite(modelIdleSeconds) && modelIdleSeconds > 0 ? modelIdleSeconds * 1000 : MODEL_IDLE_MS

      // One-shot local timer for model rows: wake exactly when the next request
      // reaches the stall threshold, then once per second while a stalled row
      // is visible to refresh the silent-seconds label. No network request.
      useEffect(() => {
        const at = Date.now()
        let delay = Infinity
        for (const request of requests) {
          const idle = request.idleMs + (typeof request.observedAt === 'number' ? Math.max(0, at - request.observedAt) : 0)
          if (idle >= modelIdleMs) {
            const untilNextSecond = 1000 - (idle % 1000)
            delay = Math.min(delay, untilNextSecond > 0 ? untilNextSecond : 1000)
          } else {
            delay = Math.min(delay, modelIdleMs - idle)
          }
        }
        if (!Number.isFinite(delay)) return undefined
        const timer = setTimeout(() => {
          if (mountedRef.current) setClockTick(value => value + 1)
        }, Math.max(20, delay))
        return () => clearTimeout(timer)
      }, [requests, modelIdleMs, clockTick])

      const nowMs = Date.now()
      const idleMsOf = (request) => request.idleMs + (
        typeof request.observedAt === 'number' ? Math.max(0, nowMs - request.observedAt) : 0
      )
      const stalledRequests = requests.filter(request => idleMsOf(request) >= modelIdleMs)
      const showCallIds = settings.showCallIds === 'show'
      const showLiveOutput = settings.liveOutput === 'show'

      const itemNodes = calls.map(call => {
        const key = callKey(call)
        const stopping = call.stopping || busyKeys[key] === true
        const expanded = viewKeys[key] === true
        const optionsOpen = optionKeys[key] === true
        const stopChoice = stopOptions[key] ?? { intent: 'stop', note: '' }
        const optionsLabel = optionsOpen ? t('options.hide') : t('options.show')
        const toolLabel = call.toolName === '' ? call.callId : call.toolName
        const label = stopping ? t('action.stopping') : t('action.end')
        const accessibleName = (call.nested ? t('action.ariaNested') : t('action.aria'))
          + ': ' + toolLabel + ' [' + call.callId + ']'
          + (call.title === '' ? '' : ' — ' + call.title)
        const tooltip = (stopping ? t('action.stopping') : t('action.tooltip'))
          + ' · ' + toolLabel + ' · ' + call.callId
          + (call.title === '' ? '' : ' · ' + call.title)
        const viewLabel = expanded ? t('detail.hide') : t('detail.show')
        const detail = details[key]
        const loading = detailLoading[key] === true
        const detailError = typeof detailErrors[key] === 'string' ? detailErrors[key] : null

        const output = detail?.output ?? { available: false, text: '', truncated: false }
        const outputNode = !output.available
          ? h('p', { key: 'unavailable', className: 'dsh-mb-detail-note' }, t('output.unavailable'))
          : output.text === ''
            ? h('p', { key: 'empty', className: 'dsh-mb-detail-note' }, t('output.empty'))
            : [
              h(CodeBlock, {
                key: 'text',
                code: output.text,
                copyLabel: t('code.copy'),
                copiedLabel: t('code.copied'),
              }),
              output.truncated
                ? h('p', { key: 'truncated', className: 'dsh-mb-detail-note' }, t('detail.truncated'))
                : null,
            ]

        const intent = INTENT_OPTIONS.some(option => option.value === stopChoice.intent) ? stopChoice.intent : 'stop'
        const intentLabelId = 'manual-brake-intent-label-' + call.callId
        const intentValueId = 'manual-brake-intent-value-' + call.callId
        const intentId = 'manual-brake-intent-' + call.callId
        const noteId = 'manual-brake-note-' + call.callId
        const menuOpen = intentMenuKey === key && !stopping
        const intentTrigger = h(Button, {
          key: 'intent-trigger',
          id: intentId,
          className: 'dsh-mb-intent-control',
          variant: 'outline',
          size: 'sm',
          disabled: stopping,
          'aria-haspopup': 'menu',
          'aria-expanded': menuOpen,
          'aria-labelledby': intentLabelId + ' ' + intentValueId,
          'data-manual-brake-intent': intent,
          onClick: () => { setIntentMenuKey(current => current === key ? null : key) },
        }, [
          h('span', { key: 'value', id: intentValueId }, t(intentKey(intent))),
          h(IconChevronDownOutlineRegular, { key: 'chevron', size: 12 }),
        ])
        const stopOptionsNode = !optionsOpen
          ? null
          : h('div', {
            key: 'options',
            className: 'dsh-mb-detail dsh-mb-options',
            'data-manual-brake-stop-options': '',
          }, [
            h('span', { key: 'intent-label', id: intentLabelId, className: 'dsh-mb-option-label' }, t('options.intentLabel')),
            h(Menu, {
              key: 'intent-menu',
              open: menuOpen,
              onClose: () => { setIntentMenuKey(current => current === key ? null : current) },
              onSelect: (id) => {
                setIntentMenuKey(null)
                if (INTENT_OPTIONS.some(option => option.value === id)) updateStopOption(call, { intent: id })
              },
              selectedId: intent,
              items: INTENT_OPTIONS.map(option => ({ id: option.value, label: t(option.key) })),
              portal: true,
              autoFocus: true,
              minWidthFromAnchor: true,
              anchor: intentTrigger,
            }),
            h('label', { key: 'note-label', htmlFor: noteId, className: 'dsh-mb-option-label' }, t('options.noteLabel')),
            h(Input, {
              key: 'note-input',
              id: noteId,
              type: 'text',
              value: stopChoice.note,
              maxLength: 280,
              disabled: stopping,
              placeholder: t('options.notePlaceholder'),
              'aria-label': t('options.noteLabel'),
              'data-manual-brake-note': '',
              onChange: (event) => updateStopOption(call, { note: event.target.value }),
            }),
            h('p', { key: 'hint', className: 'dsh-mb-detail-note' }, t('options.applyHint')),
          ])

        const detailNode = !expanded
          ? null
          : h('div', { key: 'detail', className: 'dsh-mb-detail', 'data-manual-brake-detail': '' }, [
            h('p', { key: 'label', className: 'dsh-mb-detail-label' }, t('detail.title')),
            loading
              ? h('p', { key: 'loading', className: 'dsh-mb-detail-note', role: 'status' }, t('detail.loading'))
              : detailError !== null
                ? h(FailureNotice, { key: 'error', message: detailError, role: 'alert' })
                : detail !== undefined
                  ? [
                    h(CodeBlock, {
                      key: 'code',
                      code: detail.code === '' ? '—' : detail.code,
                      copyLabel: t('code.copy'),
                      copiedLabel: t('code.copied'),
                    }),
                    detail.truncated
                      ? h('p', { key: 'truncated', className: 'dsh-mb-detail-note' }, t('detail.truncated'))
                      : null,
                    showLiveOutput
                      ? h('div', { key: 'output', className: 'dsh-mb-output' }, [
                        h('p', { key: 'label', className: 'dsh-mb-detail-label' }, t('output.title')),
                        outputNode,
                      ])
                      : null,
                  ]
                  : h('p', { key: 'empty', className: 'dsh-mb-detail-note' }, t('detail.loading')),
          ])

        const rowNode = h(DisclosureRow, {
          key: 'row',
          className: 'dsh-mb-row',
          contentClassName: 'dsh-mb-row-content',
          contentLayoutClassName: 'dsh-mb-row-layout',
          titleClassName: 'dsh-mb-tool',
          icon: h(IconTerminalOutlineRegular, { size: 16 }),
          title: toolLabel,
          open: expanded,
          expandable: false,
          onToggle: () => toggleDetail(call),
          running: stopping,
          keepContentWhenOpen: true,
          collapsedContent: [
            h('span', { key: 'summary', className: 'dsh-mb-summary', title: call.title === '' ? undefined : call.title }, call.title),
            call.nested
              ? h(Tag, { key: 'nested', tone: 'neutral', className: 'dsh-mb-row-tag' }, t('dock.nested'))
              : null,
            showCallIds
              ? h('span', { key: 'id', className: 'dsh-mb-id', title: call.callId }, '#' + call.callId)
              : null,
          ],
          headerAccessory: [
            h(Button, {
              key: 'view',
              className: 'dsh-mb-row-action',
              variant: 'ghost',
              size: 'sm',
              icon: h(IconCodeOutlineRegular, { size: 14 }),
              title: viewLabel,
              'aria-label': viewLabel + ': ' + toolLabel + ' [' + call.callId + ']',
              'aria-expanded': expanded ? 'true' : 'false',
              'data-manual-brake-view': 'code',
              onClick: () => toggleDetail(call),
            }, viewLabel),
            h(Button, {
              key: 'options',
              className: 'dsh-mb-row-action',
              variant: 'ghost',
              size: 'sm',
              icon: h(IconSlidersTwoOutlineRegular, { size: 14 }),
              title: optionsLabel,
              'aria-label': optionsLabel + ': ' + toolLabel + ' [' + call.callId + ']',
              'aria-expanded': optionsOpen ? 'true' : 'false',
              'data-manual-brake-options': optionsOpen ? 'open' : 'closed',
              onClick: () => toggleOptions(call),
            }, optionsLabel),
            h(Button, {
              key: 'end',
              className: 'dsh-mb-row-action',
              variant: 'outline',
              size: 'sm',
              icon: h(IconStopFillRegular, { size: 14 }),
              disabled: stopping,
              title: tooltip,
              'aria-label': accessibleName,
              'aria-busy': stopping ? 'true' : undefined,
              'data-manual-brake-state': stopping ? 'stopping' : 'ready',
              onClick: () => stopOne(call),
            }, label),
          ],
        })

        return h('div', {
          key,
          className: 'dsh-mb-entry',
          'data-manual-brake-call': call.callId,
          'data-manual-brake-nested': call.nested ? 'true' : undefined,
        }, [
          rowNode,
          stopOptionsNode,
          detailNode,
        ])
      })

      const modelNodes = stalledRequests.map(request => {
        const seconds = Math.max(1, Math.floor(idleMsOf(request) / 1000))
        const idleLabel = t('model.idle', { seconds })
        const identity = [request.provider, request.model].filter(part => part !== '').join(' / ')
        const identityLabel = identity === '' ? t('model.label') : identity
        const busy = modelBusyId === request.id
        const disabled = modelBusyId !== null
        const label = busy ? t('model.retrying') : t('model.action')
        const tooltip = (busy ? t('model.retrying') : t('model.tooltip'))
          + ' · ' + identityLabel + ' · ' + idleLabel
        const rowNode = h(DisclosureRow, {
          key: 'row',
          className: 'dsh-mb-row',
          contentClassName: 'dsh-mb-row-content',
          contentLayoutClassName: 'dsh-mb-row-layout',
          titleClassName: 'dsh-mb-tool',
          icon: h(IconWarningOutlineRegular, { size: 16 }),
          title: t('model.label'),
          open: false,
          expandable: false,
          onToggle: () => {},
          running: busy,
          keepContentWhenOpen: true,
          collapsedContent: [
            h('span', { key: 'model', className: 'dsh-mb-summary', title: identityLabel }, identityLabel),
            h('span', { key: 'idle', className: 'dsh-mb-row-tag', title: idleLabel }, h(Tag, { tone: 'warning' }, idleLabel)),
          ],
          headerAccessory: h(Button, {
            key: 'retry',
            className: 'dsh-mb-row-action',
            variant: 'outline',
            size: 'sm',
            icon: h(IconRefreshOutlineRegular, { size: 14 }),
            disabled,
            title: tooltip,
            'aria-label': t('model.aria') + ': ' + identityLabel + ' · ' + idleLabel,
            'aria-busy': busy ? 'true' : undefined,
            'data-manual-brake-model-state': busy ? 'retrying' : 'ready',
            onClick: () => retryModel(request),
          }, label),
        })
        return h('div', {
          key: 'model:' + request.id,
          className: 'dsh-mb-entry',
          'data-manual-brake-model': request.id,
          'data-manual-brake-idle': String(seconds),
        }, rowNode)
      })

      const allNodes = itemNodes.concat(modelNodes)
      const modelOnly = calls.length === 0 && stalledRequests.length > 0
      const dockTitle = modelOnly ? t('model.dockTitle') : t('dock.title')
      const dockLabel = modelOnly ? t('model.dockTitle') : t('dock.label')

      return h(React.Fragment, null, [
        h('style', { key: 'style' }, DOCK_CSS),
        h('div', {
          key: 'dock',
          className: 'dsh-mb-dock',
          role: 'group',
          'aria-label': dockLabel,
          'data-manual-brake-dock': '',
        }, [
          h('div', { key: 'head', className: 'dsh-mb-head' }, [
            h('span', { key: 'icon', className: 'dsh-mb-head-icon', 'aria-hidden': 'true' }, h(IconStopFillRegular, { size: 16 })),
            h('span', { key: 'title', className: 'dsh-mb-title' }, dockTitle),
            calls.length === 0
              ? null
              : h('span', { key: 'count', className: 'dsh-mb-count' }, t('dock.count', { count: calls.length })),
          ]),
          allNodes.length === 0
            ? h('div', {
              key: 'idle',
              className: 'dsh-mb-empty',
              role: 'status',
              'data-manual-brake-idle': '',
            }, h('span', { key: 'text' }, t('dock.idle')))
            : h('div', { key: 'items', className: 'dsh-mb-items' }, allNodes),
          feedback === null
            ? null
            : h('div', {
              key: 'feedback',
              className: 'dsh-mb-feedback',
              role: feedbackTone === 'ok' ? 'status' : undefined,
              'aria-live': feedbackTone === 'ok' ? 'polite' : 'assertive',
              'data-manual-brake-feedback': feedbackTone,
            }, feedbackTone === 'ok'
              ? h(Tag, { key: 'text', tone: 'success' }, feedback)
              : h(FailureNotice, { key: 'text', message: feedback, role: 'alert' })),
        ]),
      ])
    }

    /* ---------------------------------------------------------------- apply */

    function apply(ctx) {
      ctx.effect(
        () => ctx.locale.register(NS, STRINGS),
        'manual-brake: dictionaries',
      )
      ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
        name: 'conversation.input.dock',
        id: 'manual-brake.active-calls',
        order: 40,
        locale: NS,
      }, ActiveCallsDock))
      if (typeof ctx.inject === 'function') {
        ctx.inject(['configForms'], child => {
          const configForms = child.configForms
          if (configForms === undefined || configForms === null
            || typeof configForms.get !== 'function'
            || typeof configForms.whileServed !== 'function') return
          const form = configForms.get(SETTINGS_NS)
          if (form === undefined || form === null) return
          child.effect(
            () => settingsStore.attach(form),
            'manual-brake: config forms',
          )
          child.effect(
            () => configForms.whileServed([SETTINGS_NS], () => child.slots.inject('plugins.bundle.config', () => child.slots.register({
              name: 'plugins.bundle.config',
              key: 'dsh-brake',
              locale: NS,
            }, ConfigPage))),
            'manual-brake: config page',
          )
        })
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply,
    }
  },
})
