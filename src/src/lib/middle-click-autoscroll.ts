/**
 * The browser's middle-click autoscroll, which a desktop window must not arm.
 *
 * Chromium turns on `MiddleClickAutoscroll` for every Windows build, so a press on the wheel
 * button starts a pan that keeps moving the pointer's way until the reader clicks again. That is
 * a web-page affordance: in this application the pointer is already over a transcript that follows
 * its own output, and an accidental wheel press made the conversation run on by itself — the
 * reader scrolled up and the pane kept going, which reads as an endless transcript.
 *
 * The feature has no setting and no runtime API; suppressing the `mousedown` default is the
 * documented way to refuse it (`button === 1` is the wheel button). The listener is capture-phase
 * and on `window`, because the press may land on a row, a popover or a scrollbar track rather than
 * on the scrollport itself.
 */

/** Whether this mousedown is the wheel button Chromium starts autoscroll from. */
export function isMiddleClickButton(button: number): boolean {
  return button === 1
}

/**
 * Refuse the browser's middle-click autoscroll for `target`'s subtree.
 *
 * Returns the release, so the owner of the listener can remove it with the same capture flag.
 */
export function suppressMiddleClickAutoscroll(target: EventTarget): () => void {
  const onMouseDown = (event: Event) => {
    if (!isMiddleClickButton((event as MouseEvent).button)) return
    event.preventDefault()
  }
  target.addEventListener('mousedown', onMouseDown, { capture: true })
  return () => target.removeEventListener('mousedown', onMouseDown, { capture: true })
}
