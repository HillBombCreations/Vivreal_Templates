// Child process for `../serverEngineCalls.test.ts` (D-W2-15), started with
// `--conditions=react-server` and `./rscBoundaryLoader.mjs` registered, so the
// engine's entry loads as Next's server bundle loads it. It imports the engine
// entry the item route imports, then reports, for each engine name the route
// CALLS on the server, whether that name is a client reference, and evaluates
// the route's own look check expression for two shells. Prints one JSON line.
import { register } from 'node:module';

register(new URL('./rscBoundaryLoader.mjs', import.meta.url).href);

const { calls, look } = JSON.parse(process.argv[2]);
const engine = await import('@hillbombcreations/site-renderer');
const CLIENT_REFERENCE = Symbol.for('react.client.reference');

const names = calls.map((name) => {
  const value = engine[name];
  return { name, present: value !== undefined, clientReference: value?.$$typeof === CLIENT_REFERENCE };
});

function evaluateLook(shell) {
  try {
    const answer = engine[look.fn](shell);
    return { value: look.nullCheck ? answer !== null : answer };
  } catch (error) {
    return { threw: String(error?.message ?? error) };
  }
}

process.stdout.write(`${JSON.stringify({ names, looks: { look: evaluateLook(look.shell), standard: evaluateLook('not-a-look') } })}\n`);
