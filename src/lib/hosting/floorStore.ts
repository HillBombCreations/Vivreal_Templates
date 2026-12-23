import 'server-only';
/**
 * The floor store (release E, design 6.3): the floor bucket through the origin function's own role
 * (`s3:PutObject`, and `s3:GetObject`, which covers the HEAD too), its NAME from
 * `VIVREAL_FLOOR_BUCKET` (this repository is public, so no bucket name is written here). No bucket
 * named, or a `next build`: no floor, and each read is answered as before, live or the caller's
 * fallback. The two front-door builds name none. The logic is `../api/floor/siteFloor.ts`.
 */
import { GetObjectCommand, HeadObjectCommand, NoSuchKey, NotFound, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { FloorStore } from '../api/floor/siteFloor.ts';

export const FLOOR_BUCKET_ENV = 'VIVREAL_FLOOR_BUCKET';

let store: FloorStore | null | undefined;

function s3Store(bucket: string): FloorStore {
  const client = new S3Client({});
  return {
    put: async (key, body) => {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'application/json' }));
    },
    storedAt: async (key, signal) => {
      try {
        const out = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal });
        return out.LastModified?.getTime() ?? null;
      } catch (err) {
        // A HEAD's 404 has no body to name NoSuchKey in, so the SDK raises NotFound: no copy, not a failure.
        if (err instanceof NotFound) return null;
        throw err;
      }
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
  };
}

/** This process's floor store, or null when there is none. */
export function getFloorStore(): FloorStore | null {
  if (process.env.NEXT_PHASE === 'phase-production-build') return null;
  if (store === undefined) {
    const bucket = process.env[FLOOR_BUCKET_ENV];
    store = bucket ? s3Store(bucket) : null;
    if (store === null) console.log(JSON.stringify({ event: 'site.floor.none', reason: `${FLOOR_BUCKET_ENV} is not set` }));
  }
  return store;
}
