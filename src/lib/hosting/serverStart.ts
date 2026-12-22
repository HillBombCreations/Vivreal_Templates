/**
 * The shared server's two secret reads at its start (site-server capacity T4b, plan 4.4), started
 * together rather than one after the other:
 *
 *  - The fleet credential (release E TPL-FLEET-CRED, `./resolver.ts`): a short, empty or unreadable one
 *    still stops the start, so no request carries it. The line names the error's class and reason only.
 *  - The edge secret (`./edgeSecret.ts`): read now so the first request finds it read or in flight. Its
 *    failure is NOT fatal here: the first checked request reads it again and answers 503 until a read
 *    succeeds, exactly as before this change.
 *
 * Plain module, the reads injected, so `node --test` drives it (`src/instrumentation.ts` wires it).
 */

export interface ServerStartDeps {
  readonly loadFleetCredential: () => Promise<unknown>;
  readonly loadEdgeSecret: () => Promise<unknown>;
  /** A monotonic clock in ms. */
  readonly now: () => number;
  readonly error: (line: string) => void;
  readonly exit: (code: number) => void;
}

const className = (err: unknown) => (err instanceof Error ? err.name : typeof err);

/** Reads both secrets at once; resolves with the time they took, or exits the start on a fleet credential failure. */
export async function readStartSecrets(deps: ServerStartDeps): Promise<number> {
  const started = deps.now();
  const fleet = deps.loadFleetCredential();
  const edge = deps.loadEdgeSecret().then(
    () => undefined,
    (err: unknown) => {
      deps.error(`[siteGate] edge secret unreadable at start (${className(err)}); the first checked request reads it again`);
    },
  );
  try {
    await Promise.all([fleet, edge]);
  } catch (err) {
    // Our own two errors carry a reason and never a value; anything else (an SDK error) by class only.
    const reason = err instanceof Error ? (err.name.startsWith('Fleet') ? `${err.name}: ${err.message}` : err.name) : typeof err;
    deps.error(`[siteServer] start refused: ${reason}`);
    deps.exit(1);
  }
  return deps.now() - started;
}
