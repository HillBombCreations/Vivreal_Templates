/**
 * TPL-FLEET-CRED (release E plan 7.2 delta 5, "Fleet credential shape"; Client's F-R1-2): the fleet
 * credential the shared server sends to VR_Client_API's resolver as `Authorization: Fleet <key>`.
 * The key is the WHOLE SecretString of the fleet credential secret, exactly as stored (no trim: the
 * Client API compares against the same whole string), at least 16 characters, the floor the Client
 * API's verifier refuses below. A shorter or empty value stops the server's start with this named
 * error, so no request ever carries it. The message never quotes the value. Pure, for `node --test`;
 * ./resolver.ts reads the secret.
 */

export const FLEET_CREDENTIAL_MIN_LENGTH = 16;
export const FLEET_SCHEME = 'Fleet';

export class FleetCredentialError extends Error {
  constructor(reason: string) {
    super(`fleet credential refused: ${reason}`);
    this.name = 'FleetCredentialError';
  }
}

/** The key the server sends, from the secret's SecretString; throws `FleetCredentialError` on anything else. */
export function fleetCredentialFrom(secretString: unknown): string {
  if (typeof secretString !== 'string' || secretString.length === 0) throw new FleetCredentialError('the secret is empty');
  if (secretString.length < FLEET_CREDENTIAL_MIN_LENGTH) {
    throw new FleetCredentialError(`shorter than ${FLEET_CREDENTIAL_MIN_LENGTH} characters`);
  }
  return secretString;
}

/** The `Authorization` value for a resolver read. */
export function fleetAuthorization(credential: string): string {
  return `${FLEET_SCHEME} ${credential}`;
}
