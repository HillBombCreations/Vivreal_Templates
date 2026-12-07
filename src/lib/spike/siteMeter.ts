/**
 * The internal-meter config a site's render reads mint with (R-SPIKE-SERVER T7, design 1.3 T7): the
 * resolved site's derived key from the credentials (`internalMeterKey`, `groupID`), never a process
 * value. A site with no key, or credentials that cannot be read, mints nothing: the read is metered
 * as today, which must never cost the page its data. Pure apart from the injected resolver, so
 * `node --test` drives it.
 *
 * T12: a site whose test switch `meterKeyOf` names another site mints with THAT site's key (design
 * 6.2's REFUSE: the Client must not count it as this group's internal read). The switch acts only
 * where the resolver gives it (`testSwitchesFor`: every host of the site a `spike-*` host).
 */
import { meterConfigFor, type InternalMeterConfig } from '../api/internalTokenCore.ts';
import type { SpikeResolver } from './resolverCore.ts';

export async function meterConfigForSite(
  resolver: Pick<SpikeResolver, 'credentialsFor' | 'testSwitchesFor'>,
  siteId: string,
): Promise<InternalMeterConfig | null> {
  if (!siteId) return null;
  try {
    const { meterKeyOf } = await resolver.testSwitchesFor(siteId);
    return meterConfigFor(await resolver.credentialsFor(meterKeyOf ?? siteId));
  } catch (err) {
    // The class name only: nothing about the credentials reaches a log line.
    console.error(`[siteMeter] credentials unreadable for site ${siteId} (${err instanceof Error ? err.name : typeof err}); the read is metered`);
    return null;
  }
}
