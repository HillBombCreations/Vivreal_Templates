import 'server-only';
/**
 * The spike resolver's wiring (R-SPIKE-SERVER T11): one resolver per server process, reading the
 * host map from SSM and the credentials from Secrets Manager through the server's own role (the
 * function's execution role, or the Amplify app's compute role), or, in fixture mode (T14), from
 * ./fixtures.ts with no AWS call. The site version comes from VR_Client_API's `GET
 * /tenant/siteVersion` with the site's own key, through the one data client (`doClientFetch`), which
 * fixture mode also answers from the fixtures. The logic and its caches are ./resolverCore.ts.
 *
 * Every resource NAME arrives by environment (design 2.1: this repository is public), and no value
 * is ever logged:
 *   VIVREAL_SPIKE_HOST_MAP_PARAM          the SSM parameter name (design 2.5: /vivreal/spike/sites/hosts)
 *   VIVREAL_SPIKE_CREDENTIALS_SECRET_ID   the secret name (design 2.5: vivreal-sites-spike/site-credentials)
 */
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { doClientFetch } from '../api/clientFetchCore.ts';
import { siteVersionPath } from '../cacheInvalidation.ts';
import { isSpikeFixtureMode } from './fixtureMode.ts';
import { FIXTURE_CREDENTIALS, FIXTURE_HOST_MAP } from './fixtures.ts';
import { HostMapError } from './hostMap.ts';
import { createSpikeResolver, type SpikeResolver } from './resolverCore.ts';

export const HOST_MAP_PARAM_ENV = 'VIVREAL_SPIKE_HOST_MAP_PARAM';
export const CREDENTIALS_SECRET_ENV = 'VIVREAL_SPIKE_CREDENTIALS_SECRET_ID';

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

let ssm: SSMClient | null = null;
let secrets: SecretsManagerClient | null = null;

function requiredName(env: string): string {
  const name = process.env[env];
  // A HostMapError, so the resolver's log line can name the missing setting (it holds no value).
  if (!name) throw new HostMapError(`${env} is not set`);
  return name;
}

async function readHostMapFromSsm(): Promise<unknown> {
  ssm ??= new SSMClient({});
  const out = await ssm.send(new GetParameterCommand({ Name: requiredName(HOST_MAP_PARAM_ENV) }));
  return out.Parameter?.Value ?? null;
}

async function readCredentialsFromSecret(): Promise<unknown> {
  secrets ??= new SecretsManagerClient({});
  const out = await secrets.send(new GetSecretValueCommand({ SecretId: requiredName(CREDENTIALS_SECRET_ENV) }));
  return out.SecretString ?? null;
}

/** `updatedAt` from Client's version answer for `siteId`, read with that site's key; throws on an answer for another site. */
async function readSiteVersionFromClient(siteId: string, apiKey: string): Promise<string | null> {
  const baseUrl = process.env.NEXT_PUBLIC_CLIENT_API || 'https://client.vivreal.io';
  const data = await doClientFetch<unknown>({ baseUrl, apiKey }, siteVersionPath(siteId), null);
  if (typeof data !== 'object' || data === null) throw new Error('siteVersion answer is not an object');
  const { siteId: answered, updatedAt } = data as { siteId?: unknown; updatedAt?: unknown }; // both read as unknown and checked here
  if (answered !== siteId) throw new Error('siteVersion answered for another site');
  if (updatedAt === null || updatedAt === undefined) return null;
  if (typeof updatedAt !== 'string' || !ISO_INSTANT.test(updatedAt)) throw new Error('siteVersion updatedAt is not an instant');
  return updatedAt;
}

function createWiredResolver(): SpikeResolver {
  const fixtures = isSpikeFixtureMode(process.env);
  return createSpikeResolver({
    readHostMap: fixtures ? async () => FIXTURE_HOST_MAP : readHostMapFromSsm,
    readCredentials: fixtures ? async () => FIXTURE_CREDENTIALS : readCredentialsFromSecret,
    readSiteVersion: readSiteVersionFromClient,
    now: Date.now,
    log: (line) => console.log(line),
  });
}

/** The process-wide slot the one resolver lives in. */
const RESOLVER_SLOT = Symbol.for('vivreal.spike.resolver');

/**
 * This process's resolver, ONE per server process on `globalThis`, not in module scope (the
 * `siteVersionFence.ts` pattern): Next 16 gives the middleware and each page layer its own copy of
 * this module, so a module-scope resolver held two host maps read at different times, and for up to
 * 60 s the middleware routed a host as parked while the `/pk/[host]` render read it as promoted
 * (part B2's 500). Shared, the page reads the same map the middleware just routed on.
 */
export function getSpikeResolver(): SpikeResolver {
  const slot = globalThis as unknown as Record<symbol, SpikeResolver | undefined>; // a symbol-keyed slot on the process global
  return (slot[RESOLVER_SLOT] ??= createWiredResolver());
}
