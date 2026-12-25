import 'server-only';
/**
 * The site resolver's wiring (release E, hosting design 6.2; plan 7.2): ONE resolver per server
 * process (TPL-ONE-RESOLVER), reading `GET /fleet/site?host=` with the fleet credential, and each
 * site's version from `GET /tenant/siteVersion` with that site's own key. The logic and its caches
 * are ./resolverCore.ts.
 *
 * The fleet credential is the whole SecretString of the secret named by
 * `VIVREAL_FLEET_CREDENTIAL_SECRET_ID` (this repository is public, so the name arrives by environment
 * from the origin stack), read once per process through the function's own role and never logged
 * (TPL-FLEET-CRED). `src/instrumentation.ts` loads it at the server's start: a short, empty or
 * unreadable secret stops the start, so no request carries it.
 *
 * The resolver read goes over `node:https`, not `fetch`: a page render (the parked page's
 * `peekParked`, a cold `credentialsFor`) may need it, and Next tracks a no-store `fetch` inside an
 * ISR render as dynamic usage (the part B2 500). An https read is invisible to that tracking.
 */
import https from 'node:https';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { doClientFetch } from '../api/clientFetchCore.ts';
import { readSiteVersion, siteVersionPath } from '../cacheInvalidation.ts';
import { fleetAuthorization, fleetCredentialFrom } from './fleetCredential.ts';
import { meterConfigFor, serverCallToken } from '../api/internalTokenCore.ts';
import { createSiteResolver, FLEET_READ_COLD_MS, type FleetRead, type SiteCredentials, type SiteResolver } from './resolverCore.ts';

export const FLEET_CREDENTIAL_SECRET_ENV = 'VIVREAL_FLEET_CREDENTIAL_SECRET_ID';
const MAX_ANSWER_BYTES = 64 * 1024;

const clientApiUrl = (): string => process.env.NEXT_PUBLIC_CLIENT_API || 'https://client.vivreal.io';

class FleetReadError extends Error {
  constructor(reason: string) {
    super(`resolver read failed: ${reason}`);
    this.name = 'FleetReadError';
  }
}

const CREDENTIAL_SLOT = Symbol.for('vivreal.hosting.fleetCredential');
const RESOLVER_SLOT = Symbol.for('vivreal.hosting.resolver');
type Slots = Record<symbol, Promise<string> | SiteResolver | undefined>;
const slots = globalThis as unknown as Slots; // symbol-keyed slots on the process global, shared by every bundled copy

async function readFleetCredential(): Promise<string> {
  const name = process.env[FLEET_CREDENTIAL_SECRET_ENV];
  if (!name) throw new FleetReadError(`${FLEET_CREDENTIAL_SECRET_ENV} is not set`);
  const out = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: name }));
  return fleetCredentialFrom(out.SecretString);
}

/**
 * The fleet credential, read once per process. A failed read is not kept (the next call reads again),
 * but `instrumentation.ts` stops the start on the first failure, so a running server always holds one.
 */
export function loadFleetCredential(): Promise<string> {
  const held = slots[CREDENTIAL_SLOT] as Promise<string> | undefined; // the slot holds only this promise
  if (held) return held;
  const pending = readFleetCredential();
  slots[CREDENTIAL_SLOT] = pending;
  pending.catch(() => {
    if (slots[CREDENTIAL_SLOT] === pending) slots[CREDENTIAL_SLOT] = undefined;
  });
  return pending;
}

/**
 * One `GET /fleet/site` over https: 200 found, 404 unknown, anything else throws (no value quoted).
 * The deadline is the core's (T7: `FLEET_READ_HELD_MS` or `FLEET_READ_COLD_MS`, raced and aborting
 * `signal`); the socket's own idle timeout is the cold one, a backstop only.
 */
async function readFleetSite(host: string, signal?: AbortSignal): Promise<FleetRead> {
  const credential = await loadFleetCredential();
  const url = new URL('/fleet/site', clientApiUrl());
  url.searchParams.set('host', host);
  const { status, body } = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = https.get(url, { headers: { authorization: fleetAuthorization(credential), accept: 'application/json' }, timeout: FLEET_READ_COLD_MS, signal }, (res) => {
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_ANSWER_BYTES) req.destroy(new FleetReadError('answer too large'));
        else chunks.push(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new FleetReadError('timed out')));
    req.on('error', reject);
  });
  if (status === 404) return { status: 'unknown' };
  if (status !== 200) throw new FleetReadError(`status ${status}`);
  let envelope: unknown;
  try {
    envelope = JSON.parse(body);
  } catch {
    throw new FleetReadError('answer is not JSON');
  }
  const data = typeof envelope === 'object' && envelope !== null ? (envelope as { data?: unknown }).data : undefined; // the envelope is read as unknown and its one field checked by the parser
  return { status: 'found', data };
}

/** The site's version from the Client API's version route, read with the site's own keys (TPL-F416-4: the server token too). */
async function readVersion(siteId: string, credentials: SiteCredentials, signal?: AbortSignal): Promise<string | null> {
  const token = await serverCallToken(meterConfigFor(credentials), Date.now());
  // T7: the core's SITE_VERSION_READ_MS aborts `signal`; before it this read had no deadline at all.
  const data = await doClientFetch<unknown>({ baseUrl: clientApiUrl(), apiKey: credentials.apiKey }, siteVersionPath(siteId), null, signal ? { signal } : undefined, token);
  return readSiteVersion(data, siteId);
}

/** This process's resolver: one per server process, on the process global, so the middleware and every page share it. */
export function getSiteResolver(): SiteResolver {
  const held = slots[RESOLVER_SLOT] as SiteResolver | undefined; // the slot holds only the resolver
  if (held) return held;
  const resolver = createSiteResolver({
    readFleetSite,
    readSiteVersion: readVersion,
    now: Date.now,
    log: (line) => console.log(line),
  });
  slots[RESOLVER_SLOT] = resolver;
  return resolver;
}
