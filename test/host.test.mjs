import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, name, __test } from '../index.js'

const {
  PROJECTION_KEY,
  projectionDefinition,
  normalizedPreview,
  countImages,
  firstUserPrompt,
  assistantText,
} = __test

function fold(events) {
  let state = projectionDefinition.init()
  for (const event of events) state = projectionDefinition.apply(state, event)
  return state
}

const userMessage = (text, seq, time, extra = []) => ({
  type: 'user/message',
  seq,
  time,
  data: {
    source: { kind: 'user' },
    content: [{ type: 'text', text }, ...extra],
  },
})

const assistantMessage = (text, seq) => ({
  type: 'assistant/message',
  ...(Number.isSafeInteger(seq) ? { seq } : {}),
  data: { message: { content: [{ type: 'text', text }] } },
})

const replacement = (seq, shadowed, { rewind = true } = {}) => ({
  type: 'user/message',
  seq,
  time: 9000 + seq,
  surfaceOp: {
    op: 'replace',
    startSeq: Math.min(...shadowed),
    endSeq: Math.max(...shadowed),
  },
  sourceEventSeqs: shadowed,
  data: {
    ...(rewind ? { id: `rewind-test-${seq}` } : {}),
    source: { kind: 'user' },
    content: [],
  },
})

test('host module exposes a thread-rail plugin', () => {
  assert.equal(name, 'thread-rail')
  assert.equal(PROJECTION_KEY, 'threadRail')
  assert.equal(projectionDefinition.key, 'threadRail')
  assert.equal(projectionDefinition.stateVersion, 2)
})

test('normalizedPreview flattens text blocks and bounds output', () => {
  assert.equal(normalizedPreview([
    { type: 'text', text: '  hello\n\t world ' },
    { type: 'image', src: 'ignored' },
    { type: 'text', text: 'again' },
  ], 80), 'hello world again')
  assert.equal(normalizedPreview(undefined, 80), '')
  assert.equal(normalizedPreview([{ type: 'text', text: '   ' }], 80), '')

  const long = normalizedPreview([{ type: 'text', text: 'a'.repeat(300) }], 40)
  assert.ok(long.endsWith('…'))
  assert.ok(long.length <= 40)
})

test('countImages and firstUserPrompt read image blocks', () => {
  const content = [
    { type: 'text', text: 'look at this' },
    { type: 'image', mediaType: 'image/png' },
    { type: 'image', mediaType: 'image/jpeg' },
  ]
  assert.equal(countImages(content), 2)
  assert.equal(countImages([{ type: 'text', text: 'none' }]), 0)
  assert.deepEqual(firstUserPrompt(content), { text: 'look at this', images: 2 })
})

test('assistantText reads message content and ignores invalid payloads', () => {
  assert.equal(assistantText(assistantMessage('  answer  ')), 'answer')
  assert.equal(assistantText({ data: {} }), '')
  assert.equal(assistantText({ data: { message: { content: [{ type: 'image' }] } } }), '')
  assert.equal(assistantText(null), '')
})

test('projection folds a complete turn with the user-message seq', () => {
  const state = fold([
    { type: 'turn/start', seq: 10, time: 1000, data: { turn: 1 } },
    userMessage('Hello there', 11, 1001, [{ type: 'image', mediaType: 'image/png' }]),
    assistantMessage('First draft'),
    assistantMessage('Final answer'),
    { type: 'turn/end', seq: 14, time: 1002, data: { turn: 1 } },
  ])

  assert.equal(state.draft, '')
  assert.equal(state.turns.length, 1)
  assert.deepEqual(state.turns[0], {
    turn: 1,
    seq: 11,
    time: 1001,
    prompt: 'Hello there',
    answer: 'Final answer',
    images: 1,
  })
})

test('projection keeps multiple turns ordered and uses per-turn drafts', () => {
  const state = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    userMessage('one', 11, 1001),
    assistantMessage('answer one', 12),
    { type: 'turn/end', data: { turn: 1 } },
    { type: 'turn/start', seq: 30, data: { turn: 2 } },
    userMessage('two', 31, 2001),
    assistantMessage('answer two', 32),
    { type: 'turn/end', data: { turn: 2 } },
  ])

  assert.deepEqual(state.turns.map((turn) => [turn.turn, turn.seq, turn.prompt, turn.answer, turn.images]), [
    [1, 11, 'one', 'answer one', 0],
    [2, 31, 'two', 'answer two', 0],
  ])
  assert.deepEqual(state.answerSeqs, [12, 32])
})

test('projection ignores non-user messages, duplicate turns, and repeat user messages', () => {
  const state = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    userMessage('first', 11, 1001),
    userMessage('steering follow-up', 12, 1002),
    { type: 'user/message', seq: 13, time: 1003, data: { source: { kind: 'tool' }, content: [{ type: 'text', text: 'not a prompt' }] } },
    { type: 'turn/start', seq: 20, data: { turn: 1 } },
    assistantMessage('answer'),
    { type: 'turn/end', data: { turn: 1 } },
  ])

  assert.equal(state.turns.length, 1)
  assert.equal(state.turns[0].prompt, 'first')
  assert.equal(state.turns[0].seq, 11)
  assert.equal(state.turns[0].answer, 'answer')
})

test('projection ignores turn/end without a draft and keeps the wire view as turns', () => {
  const state = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    { type: 'turn/end', data: { turn: 1 } },
  ])
  assert.equal(state.turns.length, 1)
  assert.equal(state.turns[0].answer, '')
  assert.deepEqual(projectionDefinition.wire.view(state), state.turns)
  assert.equal(projectionDefinition.wire.summary, false)
})

test('projection bounds prompts and answers, including image-only prompts', () => {
  const state = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    userMessage('x'.repeat(500), 11, 1001, [{ type: 'image' }]),
    assistantMessage('y'.repeat(900)),
    { type: 'turn/end', data: { turn: 1 } },
  ])

  assert.equal(state.turns[0].prompt.length, 200)
  assert.ok(state.turns[0].prompt.endsWith('…'))
  assert.equal(state.turns[0].answer.length, 420)
  assert.ok(state.turns[0].answer.endsWith('…'))
  assert.equal(state.turns[0].images, 1)

  const imageOnly = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    userMessage('', 11, 1001, [{ type: 'image' }]),
    { type: 'turn/end', data: { turn: 1 } },
  ])
  assert.equal(imageOnly.turns[0].prompt, '')
  assert.equal(imageOnly.turns[0].images, 1)
})

test('a surface replacement hides the anchored turn and its answer', () => {
  const state = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    userMessage('one', 11, 1001),
    assistantMessage('answer one', 12),
    { type: 'turn/end', seq: 13, data: { turn: 1 } },
    { type: 'turn/start', seq: 20, data: { turn: 2 } },
    userMessage('two', 21, 2001),
    assistantMessage('answer two', 22),
    { type: 'turn/end', seq: 23, data: { turn: 2 } },
    { type: 'turn/start', seq: 30, data: { turn: 3 } },
    userMessage('three', 31, 3001),
    assistantMessage('answer three', 32),
    { type: 'turn/end', seq: 33, data: { turn: 3 } },
    replacement(40, [21, 22]),
  ])

  assert.deepEqual(state.turns.map((turn) => turn.turn), [1, 3])
  assert.deepEqual(state.turns.map((turn) => turn.prompt), ['one', 'three'])
  assert.deepEqual(state.answerSeqs, [12, 32])
  assert.equal(state.draft, '')
})

test('a replacement that shadows the active prompt clears its draft', () => {
  const state = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    userMessage('one', 11, 1001),
    assistantMessage('answer one', 12),
    { type: 'turn/end', seq: 13, data: { turn: 1 } },
    { type: 'turn/start', seq: 20, data: { turn: 2 } },
    userMessage('two', 21, 2001),
    { type: 'assistant/message', seq: 22, data: { message: { content: [{ type: 'text', text: 'partial' }] } } },
    replacement(30, [21, 22]),
  ])

  assert.deepEqual(state.turns.map((turn) => turn.turn), [1])
  assert.equal(state.draft, '')
  assert.equal(state.draftSeq, null)
})

test('a replacement that shadows only the answer clears that answer and keeps the turn', () => {
  const state = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    userMessage('one', 11, 1001),
    assistantMessage('answer one', 12),
    { type: 'turn/end', seq: 13, data: { turn: 1 } },
    replacement(14, [12]),
  ])

  assert.deepEqual(state.turns.map((turn) => turn.turn), [1])
  assert.equal(state.turns[0].answer, '')
  assert.equal(state.answerSeqs[0], null)
})

test('a replacement of unrelated surface events leaves the projection untouched', () => {
  const before = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    userMessage('one', 11, 1001),
    assistantMessage('answer one', 12),
    { type: 'turn/end', seq: 13, data: { turn: 1 } },
  ])
  const after = projectionDefinition.apply(before, replacement(14, [7, 8, 9]))
  assert.equal(after, before)
})

test('ordinary surface replacements keep the whole-log turns', () => {
  const state = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    userMessage('one', 11, 1001),
    assistantMessage('answer one', 12),
    { type: 'turn/end', seq: 13, data: { turn: 1 } },
    { type: 'turn/start', seq: 20, data: { turn: 2 } },
    userMessage('two', 21, 2001),
    assistantMessage('answer two', 22),
    { type: 'turn/end', seq: 23, data: { turn: 2 } },
    replacement(30, [11, 12, 21, 22], { rewind: false }),
  ])

  assert.deepEqual(state.turns.map((turn) => turn.turn), [1, 2])
})

test('the wire view does not expose internal answer-sequence tracking', () => {
  const state = fold([
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    userMessage('one', 11, 1001),
    assistantMessage('answer one', 12),
    { type: 'turn/end', seq: 13, data: { turn: 1 } },
  ])
  assert.deepEqual(Object.keys(projectionDefinition.wire.view(state)[0]).sort(), [
    'answer', 'images', 'prompt', 'seq', 'time', 'turn',
  ])
})

test('apply injects the projection service and registers exactly one projection', () => {
  let registered = null
  let injected = null
  const ctx = {
    inject(names, callback) {
      injected = names
      callback({ sessionProjections: { register(definition) { registered = definition; return () => {} } } })
    },
  }
  apply(ctx)
  assert.deepEqual(injected, ['sessionProjections'])
  assert.equal(registered, projectionDefinition)
})
