import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isMiddleClickButton, suppressMiddleClickAutoscroll } from './middle-click-autoscroll.ts'

/** A cancelable mousedown carrying the button Chromium reads. */
function press(button: number): Event {
  return Object.assign(new Event('mousedown', { cancelable: true }), { button })
}

/** Registers the guard, dispatches one press, and reports whether its default was refused. */
function refused(button: number): boolean {
  const target = new EventTarget()
  const release = suppressMiddleClickAutoscroll(target)
  let prevented = false
  target.addEventListener('mousedown', (event) => {
    prevented = event.defaultPrevented
  })
  target.dispatchEvent(press(button))
  release()
  return prevented
}

test('only the wheel button starts autoscroll', () => {
  assert.equal(isMiddleClickButton(1), true)
  assert.equal(isMiddleClickButton(0), false)
  assert.equal(isMiddleClickButton(2), false)
})

test('the wheel button default is refused, so Chromium cannot arm autoscroll', () => {
  assert.equal(refused(1), true)
  // A primary click still reaches the page untouched: selection, buttons and popovers depend on it.
  assert.equal(refused(0), false)
  assert.equal(refused(2), false)
})

/** The capture flag a listener was registered or removed with. */
function captureOf(options: boolean | AddEventListenerOptions | undefined): boolean {
  return typeof options === 'boolean' ? options : options?.capture === true
}

test('the guard listens in the capture phase and releases that same listener', () => {
  const calls: Array<{ op: 'add' | 'remove'; capture: boolean }> = []
  const target = {
    addEventListener(
      _type: string,
      _listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      calls.push({ op: 'add', capture: captureOf(options) })
    },
    removeEventListener(
      _type: string,
      _listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      calls.push({ op: 'remove', capture: captureOf(options) })
    },
  } as unknown as EventTarget
  const release = suppressMiddleClickAutoscroll(target)
  release()
  // Both sides name capture: a bubble-phase listener would still see the press after it was acted
  // on, and a release without the flag would leave the guard installed.
  assert.deepEqual(calls, [
    { op: 'add', capture: true },
    { op: 'remove', capture: true },
  ])
})

test('the release removes the listener it added', () => {
  const target = new EventTarget()
  suppressMiddleClickAutoscroll(target)()
  let prevented = false
  target.addEventListener('mousedown', (event) => {
    prevented = event.defaultPrevented
  })
  target.dispatchEvent(press(1))
  assert.equal(prevented, false)
})
