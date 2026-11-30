import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isScrollbarPress } from './scrollbar-press.ts'

const scrollport = new EventTarget()
const child = new EventTarget()

test('only a primary press on the scrollport is a scrollbar drag', () => {
  assert.equal(isScrollbarPress({ button: 0, target: scrollport, currentTarget: scrollport }), true)
  // A press that began on a row or a control is that control's gesture, not the scrollbar's.
  assert.equal(isScrollbarPress({ button: 0, target: child, currentTarget: scrollport }), false)
  // The wheel and context buttons never drag the scrollbar, whatever they land on.
  assert.equal(isScrollbarPress({ button: 1, target: scrollport, currentTarget: scrollport }), false)
  assert.equal(isScrollbarPress({ button: 2, target: scrollport, currentTarget: scrollport }), false)
  // A target that has already left the document is not the scrollport either.
  assert.equal(isScrollbarPress({ button: 0, target: null, currentTarget: scrollport }), false)
})
