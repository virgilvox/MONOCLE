/**
 * The camera aspect for a canvas host. A host with no height yet (hidden under
 * v-show, or not laid out) reads as square instead of dividing by zero.
 */
export function aspectOf(el: { clientWidth: number; clientHeight: number }): number {
  return el.clientHeight > 0 ? el.clientWidth / el.clientHeight : 1
}
