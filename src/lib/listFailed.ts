/**
 * Counts the renders that showed a failed list, for the origin's handler wrapper (`LIST_FAILED` in
 * `scripts/origin-serve.cjs`, TPL-ISR-LIST-500), which reads whether the count moved while it was making an answer. A
 * global because the wrapper is plain CommonJS outside the bundle; where no wrapper runs nothing reads it.
 */
const LIST_FAILED = Symbol.for('vivreal.origin.listFailed');

export function countFailedList(target: { [LIST_FAILED]?: number } = globalThis as { [LIST_FAILED]?: number }): void {
  target[LIST_FAILED] = (target[LIST_FAILED] ?? 0) + 1;
}
