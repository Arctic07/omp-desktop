/**
 * Whether a press on the transcript starts a scrollbar drag.
 *
 * The scroller reads a primary press that lands on the scrollport itself as the scrollbar or its
 * empty track: there is no wheel or key to name the direction, so the intent is "unknown" until the
 * pointer moves. Any other button is not a drag — a middle press must not latch that reading, and a
 * right press belongs to a context menu — so the predicate is kept here where `node --test` can pin
 * it without mounting the scroller.
 */

/** The three event fields the predicate reads. */
export interface ScrollbarPress {
  readonly button: number
  readonly target: EventTarget | null
  readonly currentTarget: EventTarget | null
}

/** True for the primary button pressed on the scrollport itself. */
export function isScrollbarPress(press: ScrollbarPress): boolean {
  return press.button === 0 && press.target === press.currentTarget
}
