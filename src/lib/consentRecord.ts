/**
 * DS-CONSENT Option B (release E, CONSENT-TPL; design ds-consent.md sha256 b0b1c319...): one consent record
 * across vivreal.io, vivreal.io/help and the app host, the latest choice wins.
 *
 * Pure: no window, no document, no storage. `lib/consent.ts` reads the jar and storage, hands them in, and
 * persists what `reconcileConsent` returns, on MOUNT and VISIBLE only (C-B3). Every other reader of the choice
 * calls the same function and writes nothing, so a reader whose effect runs before the mount gets the state the
 * mount is about to persist (I7). Only Vivreal's own sites call it: a customer site never reads or writes `vr_cc`
 * (I5), and Templates always passes `adoptsLegacy: false` (C-B2).
 *
 * The logic is the same in Vivreal_Portal_Mobile's `src/lib/consentRecord.ts`, and both repos pin the shared cases
 * fixture `tests/fixtures/consent-record-cases.json` byte for byte (9.2, C-T15). Change one only with the other.
 */

/** The record cookie (9.2). */
export const CONSENT_RECORD_COOKIE = 'vr_cc';
/** The words version: the `cookie_consent_v2` suffix. A new banner that needs a new accept bumps both. */
export const CONSENT_WORDS_VERSION = 'v2';
/** The record's life, 180 days. */
export const CONSENT_RECORD_MAX_AGE = 15_552_000;
/** Per origin, beside `cookie_consent_v2`: `<s>.<t>`, the state the local value reflects and its time. */
export const CONSENT_STAMP_KEY = 'cookie_consent_v2_at';
/** The rollback sentinel (Revision 2): the pre-change mounts remove this key, so its absence under a stamp means old code ran. */
export const CONSENT_SENTINEL_KEY = 'cookie_consent_v1';
export const CONSENT_SENTINEL = 'v2-sentinel';
/**
 * The trust floor (Revision 3, I13): the rollback's start in milliseconds, byte equal in both repos and both
 * fixtures. `0` at the first deploy; every roll forward after a rollback sets it. Times below it read as 0.
 */
export const CONSENT_TRUST_FLOOR = 0;

export type ConsentCode = 'a' | 'r' | 'u';
export interface ConsentMark {
  s: ConsentCode;
  t: number;
}

/** The effective state: N never decided here, X storage unreadable. */
export type EffectiveConsent = { kind: 'N' } | { kind: 'X' } | { kind: 'A' | 'R' | 'U'; t: number };

const T = '(0|[1-9][0-9]{0,14})';
const RECORD = new RegExp(`^${CONSENT_WORDS_VERSION}\\.([aru])\\.${T}$`);
const STAMP = new RegExp(`^([aru])\\.${T}$`);
/** Rank at equal t: `u` over `r` over `a` (I6, N2). */
const RANK: Readonly<Record<ConsentCode, number>> = { a: 0, r: 1, u: 2 };
const KIND: Readonly<Record<ConsentCode, 'A' | 'R' | 'U'>> = { a: 'A', r: 'R', u: 'U' };
const VALUE: Readonly<Record<ConsentCode, 'accepted' | 'rejected' | null>> = { a: 'accepted', r: 'rejected', u: null };

/** A strict parse of `vr_cc`: anything but `v2.<a|r|u>.<t>` is no record (C-T9). */
export function parseConsentRecord(value: string | null | undefined): ConsentMark | null {
  const m = typeof value === 'string' ? RECORD.exec(value) : null;
  return m ? { s: m[1] as ConsentCode, t: Number(m[2]) } : null; // CAST: the pattern admits only a, r or u.
}

export function formatConsentRecord(mark: ConsentMark): string {
  return `${CONSENT_WORDS_VERSION}.${mark.s}.${mark.t}`;
}

/** The local stamp `<s>.<t>`; anything else reads as no stamp. */
export function parseConsentStamp(value: string | null | undefined): ConsentMark | null {
  const m = typeof value === 'string' ? STAMP.exec(value) : null;
  return m ? { s: m[1] as ConsentCode, t: Number(m[2]) } : null; // CAST: the pattern admits only a, r or u.
}

export function formatConsentStamp(mark: ConsentMark): string {
  return `${mark.s}.${mark.t}`;
}

/** True when `a` outranks `b`: a later time, or the same time and a higher rank. */
export function outranks(a: ConsentMark, b: ConsentMark): boolean {
  return a.t > b.t || (a.t === b.t && RANK[a.s] > RANK[b.s]);
}

/** A press time (9.2): never at or below a time this origin has seen, never at or below the floor. */
export function consentPressTime(now: number, seen: readonly (number | undefined)[], floor = CONSENT_TRUST_FLOOR): number {
  const seenT = Math.max(0, ...seen.filter((t): t is number => typeof t === 'number' && Number.isFinite(t)));
  return Math.max(Math.floor(now), seenT + 1, floor + 1);
}

/** What one origin holds; `'unreadable'` when storage throws (X). */
export type ConsentStorage =
  | 'unreadable'
  | {
      /** `cookie_consent_v2`. */
      value: string | null;
      /** `cookie_consent_v2_at`. */
      stamp: string | null;
      /** `cookie_consent_v1`. */
      sentinel: string | null;
      /** `cookie_consent_withdrawn` (the app host's POR-VID-9 key). */
      withdrawn: string | null;
    };

export interface ReconcileInputs {
  storage: ConsentStorage;
  /** The raw `vr_cc` value from the jar, or null. */
  record: string | null;
  /** A wide `vr_consent=accepted` in the jar (the legacy mirror, read only when there is no `vr_cc`). */
  mirrorAccepted: boolean;
  /** True only on the app host (C-B2): an N origin there adopts a t = 0 record. */
  adoptsLegacy: boolean;
  floor?: number;
}

export interface ConsentWrites {
  /** Write the local value (null removes it), the stamp and the sentinel together. */
  local: { value: 'accepted' | 'rejected' | null; stamp: string } | null;
  /** Write `vr_cc` with this value. */
  publish: string | null;
}

export interface ReconcileResult {
  state: EffectiveConsent;
  writes: ConsentWrites;
}

const NO_WRITES: ConsentWrites = Object.freeze({ local: null, publish: null });

function stateOf(mark: ConsentMark): EffectiveConsent {
  return { kind: KIND[mark.s], t: mark.t };
}

function localWrite(mark: ConsentMark): ConsentWrites['local'] {
  return { value: VALUE[mark.s], stamp: formatConsentStamp(mark) };
}

/** Times below the floor read as 0 (I13). */
function floored(t: number, floor: number): number {
  return t < floor ? 0 : t;
}

/**
 * The one reconcile (7.2, 7.4): the effective state and the writes a MOUNT or VISIBLE makes. No reader but those two
 * persists the writes.
 */
export function reconcileConsent(inputs: ReconcileInputs): ReconcileResult {
  const floor = inputs.floor ?? CONSENT_TRUST_FLOOR;
  const storage = inputs.storage;
  // X: deny on this page, and write or delete nothing (N1, I8).
  if (storage === 'unreadable') return { state: { kind: 'X' }, writes: NO_WRITES };

  const parsed = parseConsentRecord(inputs.record);
  // 7.4: no `vr_cc` but the wide mirror reads as `a` at 0.
  const fromMirror = !parsed && inputs.mirrorAccepted;
  const rawRecord: ConsentMark | null = parsed ?? (fromMirror ? { s: 'a', t: 0 } : null);
  const record = rawRecord ? { s: rawRecord.s, t: floored(rawRecord.t, floor) } : null;
  const recordT = record?.t ?? 0;

  const value = storage.value === 'accepted' ? 'a' : storage.value === 'rejected' ? 'r' : null;
  const stamp = parseConsentStamp(storage.stamp);

  // The local mark, and whether reading it converts it (I11, I12, the withdrawn key): a conversion is written.
  let local: ConsentMark | null = null;
  let converted = false;
  if (stamp) {
    const stampState: ConsentCode | null = stamp.s === 'u' ? null : stamp.s;
    const trusted = stampState === value && storage.sentinel === CONSENT_SENTINEL;
    if (trusted) {
      local = { s: stamp.s, t: floored(stamp.t, floor) };
    } else if (value === 'a') {
      // I11: an accept made under old code counts as t = 0, so any record outranks it.
      local = { s: 'a', t: 0 };
      converted = true;
    } else {
      // I11: a refusal or a missing value made under old code outranks every time this origin has seen.
      local = { s: value ?? 'u', t: Math.max(recordT, floored(stamp.t, floor), floor) + 1 };
      converted = true;
    }
  } else if (value === 'r') {
    // I12: an unstamped refusal never yields to a record.
    local = { s: 'r', t: Math.max(recordT, floor) + 1 };
    converted = true;
  } else if (value === 'a') {
    // 7.4: an unstamped accept is that state at t = 0 (legacy, not a conversion).
    local = { s: 'a', t: 0 };
  } else if (inputs.adoptsLegacy && storage.withdrawn === '1') {
    // 7.4: the app host's withdrawal, while that host holds no stamp, is `u` above the record.
    local = { s: 'u', t: Math.max(recordT, floor) + 1 };
    converted = true;
  }

  if (!local) {
    // N: adopt an adoptable record (C-B2), else stay N.
    if (record && (record.t > 0 || inputs.adoptsLegacy)) {
      return {
        state: stateOf(record),
        writes: { local: localWrite(record), publish: fromMirror ? formatConsentRecord(record) : null },
      };
    }
    return { state: { kind: 'N' }, writes: NO_WRITES };
  }

  if (record && outranks(record, local)) {
    return { state: stateOf(record), writes: { local: localWrite(record), publish: fromMirror ? formatConsentRecord(record) : null } };
  }
  return {
    state: stateOf(local),
    writes: { local: converted ? localWrite(local) : null, publish: formatConsentRecord(local) },
  };
}

/** The choice the readers expose: `accepted` for A, `rejected` for R, null for U, N and X. */
export function choiceOf(state: EffectiveConsent): 'accepted' | 'rejected' | null {
  if (state.kind === 'A') return 'accepted';
  if (state.kind === 'R') return 'rejected';
  return null;
}
