import 'server-only';
/**
 * The spike floor's store (R-SPIKE-SERVER T8): the spike bucket through the server's own role
 * (`s3:PutObject` and `s3:GetObject` on `floor/*`), the bucket NAME from `VIVREAL_SPIKE_BUCKET`
 * (this repository is public); in fixture mode (T14) a map in this process, with no AWS call. No
 * bucket named: no floor (each read is answered as before, live or the caller's fallback). The
 * logic is ./floorCore.ts.
 */
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { isSpikeFixtureMode } from './fixtureMode.ts';
import type { FloorStore } from './floorCore.ts';

export const SPIKE_BUCKET_ENV = 'VIVREAL_SPIKE_BUCKET';

let s3: S3Client | null = null;
let store: FloorStore | null | undefined;

function s3Store(bucket: string): FloorStore {
  s3 ??= new S3Client({});
  const client = s3;
  return {
    put: async (key, body) => {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'application/json' }));
    },
    get: async (key) => {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return (await out.Body?.transformToString('utf-8')) ?? null;
      } catch (err) {
        // A key the floor does not hold is a miss, not a failure.
        if (err instanceof NoSuchKey) return null;
        throw err;
      }
    },
    log: (line) => console.log(line),
  };
}

function memoryStore(): FloorStore {
  const held = new Map<string, string>();
  return {
    put: async (key, body) => {
      held.set(key, body);
    },
    get: async (key) => held.get(key) ?? null,
    log: (line) => console.log(line),
  };
}

/** This process's floor store, or null when there is none. */
export function getSpikeFloorStore(): FloorStore | null {
  if (store === undefined) {
    const bucket = process.env[SPIKE_BUCKET_ENV];
    store = isSpikeFixtureMode(process.env) ? memoryStore() : bucket ? s3Store(bucket) : null;
    if (store === null) console.log(`[spikeFloor] ${SPIKE_BUCKET_ENV} is not set: no floor`);
  }
  return store;
}
