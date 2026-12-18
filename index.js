// dsh-thread-rail — host half.
//
// Registers one session projection that lists the human turns of a session
// with a richer, but still bounded, prompt/answer pair than the built-in
// `turnOutline`. The client can therefore preview historical turns and
// search beyond the currently loaded window, without reading the transcript
// DOM for the whole session.

export const name = 'thread-rail'

const PROJECTION_KEY = 'threadRail'
const MAX_PROMPT_CHARS = 200
const MAX_ANSWER_CHARS = 420
const MAX_STORED_BLOCKS = 48

function normalizedPreview(content, limit) {
  if (!Array.isArray(content)) return ''
  let text = ''
  let unread = false
  for (const block of content) {
    if (block === null || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string') continue
    if (text.length >= limit * 2) {
      unread = true
      break
    }
    const clipped = block.text.length > limit * 2
    const chunk = clipped ? block.text.slice(0, limit * 2) : block.text
    text += text === '' ? chunk : ` ${chunk}`
    if (clipped) {
      unread = true
      break
    }
  }
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length > limit - 1) return `${normalized.slice(0, limit - 1).trimEnd()}…`
  return unread ? `${normalized}…` : normalized
}

function countImages(content) {
  if (!Array.isArray(content)) return 0
  let count = 0
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'image') count += 1
  }
  return count
}

function firstUserPrompt(content) {
  const text = normalizedPreview(content, MAX_PROMPT_CHARS)
  const images = countImages(content)
  return { text, images }
}

function assistantText(event) {
  const message = event?.data?.message
  if (message === null || typeof message !== 'object') return ''
  return normalizedPreview(message.content, MAX_ANSWER_CHARS)
}

function freshState() {
  return { turns: [], draft: '', draftSeq: null, answerSeqs: [] }
}

// DSH's whole-log transcript keeps append-origin rows after an ordinary
// surface replacement (compaction, for example). The rail still treats
// dsh-revert's `rewind-*` marker as a withdrawal: remove the turns anchored
// by its replace range/source events so a rewind cannot resurrect old ticks.
// Bump the projection version whenever this folded shape/behaviour changes
// (the earlier cache-handling version was 1).
function rewindHiddenSeqs(event) {
  if (event.type !== 'user/message') return null
  const id = event.data?.id
  if (typeof id !== 'string' || !id.startsWith('rewind-')) return null
  const op = event.surfaceOp
  if (op === null || typeof op !== 'object' || op.op !== 'replace') return null
  const hidden = new Set()
  if (
    Number.isSafeInteger(op.startSeq)
    && Number.isSafeInteger(op.endSeq)
    && op.endSeq >= op.startSeq
    && op.endSeq - op.startSeq < 100000
  ) {
    for (let seq = op.startSeq; seq <= op.endSeq; seq += 1) hidden.add(seq)
  }
  if (Array.isArray(event.sourceEventSeqs)) {
    for (const seq of event.sourceEventSeqs) {
      if (Number.isSafeInteger(seq) && seq >= 0) hidden.add(seq)
    }
  }
  return hidden.size > 0 ? hidden : null
}

function answerSeqList(state) {
  return Array.isArray(state.answerSeqs) && state.answerSeqs.length === state.turns.length
    ? state.answerSeqs
    : state.turns.map(() => null)
}

function pruneShadowedTurns(state, shadowed) {
  if (shadowed === null) return state
  const previousAnswerSeqs = answerSeqList(state)
  const turns = []
  const answerSeqs = []
  let rowsChanged = false
  let removedLast = false
  for (let index = 0; index < state.turns.length; index += 1) {
    const turn = state.turns[index]
    const hasPrompt = turn.prompt !== '' || turn.images !== 0
    if (hasPrompt && shadowed.has(turn.seq)) {
      rowsChanged = true
      if (index === state.turns.length - 1) removedLast = true
      continue
    }
    const answerSeq = previousAnswerSeqs[index] ?? null
    if (answerSeq !== null && shadowed.has(answerSeq)) {
      rowsChanged = true
      turns.push(turn.answer === '' ? turn : { ...turn, answer: '' })
      answerSeqs.push(null)
      continue
    }
    turns.push(turn)
    answerSeqs.push(answerSeq)
  }

  let draft = state.draft
  let draftSeq = state.draftSeq ?? null
  let changed = rowsChanged
  if (removedLast || (draftSeq !== null && shadowed.has(draftSeq))) {
    if (draft !== '' || draftSeq !== null) changed = true
    draft = ''
    draftSeq = null
  }
  if (!changed) return state
  return {
    turns: rowsChanged ? turns : state.turns,
    draft,
    draftSeq,
    answerSeqs: rowsChanged ? answerSeqs : previousAnswerSeqs,
  }
}

const projectionDefinition = {
  key: PROJECTION_KEY,
  stateSchema: { parse: (value) => value },
  init: freshState,
  apply(state, event) {
    if (event === null || typeof event !== 'object') return state
    const current = pruneShadowedTurns(state, rewindHiddenSeqs(event))
    switch (event.type) {
      case 'turn/start': {
        const turn = event.data?.turn
        if (!Number.isSafeInteger(turn) || turn < 0) return current
        const last = current.turns.at(-1)
        if (last !== undefined && turn <= last.turn) return current
        return {
          turns: [...current.turns, {
            turn,
            seq: event.seq,
            time: typeof event.time === 'number' ? event.time : null,
            prompt: '',
            answer: '',
            images: 0,
          }],
          draft: '',
          draftSeq: null,
          answerSeqs: [...answerSeqList(current), null],
        }
      }
      case 'user/message': {
        if (event.data?.source?.kind !== 'user') return current
        const last = current.turns.at(-1)
        if (last === undefined || last.prompt !== '' || last.images !== 0) return current
        const { text, images } = firstUserPrompt(event.data?.content)
        if (text === '' && images === 0) return current
        return {
          turns: [
            ...current.turns.slice(0, -1),
            {
              ...last,
              // The user-message event carries the seq that deep-history
              // loaders page to. turn/start sits just before this message and
              // would stop one event short on some transports.
              seq: typeof event.seq === 'number' ? event.seq : last.seq,
              prompt: text,
              images,
              time: typeof event.time === 'number' ? event.time : last.time,
            },
          ],
          draft: current.draft,
          draftSeq: current.draftSeq ?? null,
          answerSeqs: answerSeqList(current),
        }
      }
      case 'assistant/message': {
        const answer = assistantText(event)
        if (answer === '') return current
        const draftSeq = Number.isSafeInteger(event.seq) ? event.seq : current.draftSeq ?? null
        if (answer === current.draft && draftSeq === (current.draftSeq ?? null)) return current
        return { turns: current.turns, draft: answer, draftSeq, answerSeqs: answerSeqList(current) }
      }
      case 'turn/end': {
        if (current.draft === '') return current
        const last = current.turns.at(-1)
        const currentAnswerSeqs = answerSeqList(current)
        if (last === undefined) return { turns: current.turns, draft: '', draftSeq: null, answerSeqs: currentAnswerSeqs }
        if (last.answer === current.draft) {
          return { turns: current.turns, draft: '', draftSeq: null, answerSeqs: currentAnswerSeqs }
        }
        return {
          turns: [
            ...current.turns.slice(0, -1),
            { ...last, answer: current.draft },
          ],
          draft: '',
          draftSeq: null,
          answerSeqs: [
            ...currentAnswerSeqs.slice(0, -1),
            current.draftSeq ?? currentAnswerSeqs.at(-1) ?? null,
          ],
        }
      }
      default:
        return current
    }
  },
  wire: {
    viewSchema: { parse: (value) => value },
    view: (state) => state.turns,
    summary: false,
  },
  stateVersion: 2,
}

export function apply(ctx) {
  ctx.inject(['sessionProjections'], (scope) => {
    scope.sessionProjections.register(projectionDefinition)
  })
}

export const __test = {
  PROJECTION_KEY,
  projectionDefinition,
  normalizedPreview,
  countImages,
  firstUserPrompt,
  assistantText,
}
