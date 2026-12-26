import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitBlocks } from '../src/renderer/src/lib/smooth.ts'

test('splitBlocks splits at blank lines and joins back to the input', () => {
  const md = '# Title\n\nFirst para\nstill first.\n\n- a\n- b\n\nLast'
  const blocks = splitBlocks(md)
  assert.deepEqual(blocks, ['# Title\n\n', 'First para\nstill first.\n\n', '- a\n- b\n\n', 'Last'])
  assert.equal(blocks.join(''), md)
})

test('splitBlocks keeps code fences and indented continuations whole', () => {
  const md = 'Intro\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\n1. item\n\n   more of item\n\nEnd'
  const blocks = splitBlocks(md)
  assert.deepEqual(blocks, ['Intro\n\n', '```ts\nconst a = 1\n\nconst b = 2\n```\n\n', '1. item\n\n   more of item\n\n', 'End'])
  assert.equal(blocks.join(''), md)
})

test('splitBlocks handles an unclosed fence and empty text', () => {
  assert.deepEqual(splitBlocks('a\n\n```\nx\n\ny'), ['a\n\n', '```\nx\n\ny'])
  assert.deepEqual(splitBlocks(''), [''])
})
