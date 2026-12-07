import 'server-only';
/**
 * The parked signup's wiring (R-SPIKE-SERVER T9): the spike limiter (one `UpdateItem`) and the
 * spike queue (one `SendMessage`) through the server's own role, their NAMES by environment (this
 * repository is public):
 *   VIVREAL_SPIKE_LIMITER_TABLE      design 2.5: vivreal-sites-spike-limiter (`pk` S, TTL `ttl`)
 *   VIVREAL_SPIKE_PARKED_QUEUE_URL   design 2.5: the queue vivreal-sites-spike-parked-signups
 * In fixture mode (T14) both are this process's own memory and no AWS call is made; the fixture
 * queue logs the message's KEYS, never a value. The logic is ./signupCore.ts.
 */
import { DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { isSpikeFixtureMode } from '../spike/fixtureMode.ts';
import { handleParkedSignup, type ParkedSignupDeps } from './signupCore.ts';

export const LIMITER_TABLE_ENV = 'VIVREAL_SPIKE_LIMITER_TABLE';
export const PARKED_QUEUE_ENV = 'VIVREAL_SPIKE_PARKED_QUEUE_URL';

let dynamo: DynamoDBClient | null = null;
let sqs: SQSClient | null = null;

const setting = (name: string): string | undefined => process.env[name]?.trim() || undefined;

function log(event: string, fields: Record<string, string | number>): void {
  console.error(JSON.stringify({ level: 'error', event, ...fields }));
}

function awsDeps(): ParkedSignupDeps {
  return {
    missing: () => ({ limiter: !setting(LIMITER_TABLE_ENV), queue: !setting(PARKED_QUEUE_ENV) }),
    countVisitor: async (bucketKey, ttlEpochSec) => {
      dynamo ??= new DynamoDBClient({});
      const out = await dynamo.send(
        new UpdateItemCommand({
          TableName: setting(LIMITER_TABLE_ENV),
          Key: { pk: { S: bucketKey } },
          // ADD is atomic, so concurrent instances cannot lose an increment; the TTL is written once.
          UpdateExpression: 'ADD #count :one SET #ttl = if_not_exists(#ttl, :ttl)',
          ExpressionAttributeNames: { '#count': 'count', '#ttl': 'ttl' },
          ExpressionAttributeValues: { ':one': { N: '1' }, ':ttl': { N: String(ttlEpochSec) } },
          ReturnValues: 'ALL_NEW',
        }),
      );
      return Number(out.Attributes?.count?.N ?? 0);
    },
    enqueue: async (messageBody) => {
      sqs ??= new SQSClient({});
      await sqs.send(new SendMessageCommand({ QueueUrl: setting(PARKED_QUEUE_ENV), MessageBody: messageBody }));
    },
    now: Date.now,
    log,
  };
}

/** Fixture mode's limiter counts and queued messages, in this process only. */
const fixtureCounts = new Map<string, number>();
const fixtureMessages: string[] = [];

function fixtureDeps(): ParkedSignupDeps {
  return {
    missing: () => ({ limiter: false, queue: false }),
    countVisitor: async (bucketKey) => {
      const next = (fixtureCounts.get(bucketKey) ?? 0) + 1;
      fixtureCounts.set(bucketKey, next);
      return next;
    },
    enqueue: async (messageBody) => {
      fixtureMessages.push(messageBody);
      // The keys only: the message holds a visitor's address.
      console.log(`[parkedSignup] fixture queue: message ${fixtureMessages.length} with keys ${Object.keys(JSON.parse(messageBody) as object).join(',')}`);
    },
    now: Date.now,
    log,
  };
}

/** Fixture mode's queued message bodies (a test reads the exact key set and domain). */
export function fixtureParkedMessages(): readonly string[] {
  return [...fixtureMessages];
}

/** The parked branch's answer to `request`, for the parked canonical host `domain`. */
export async function parkedSignupResponse(request: Request, domain: string): Promise<Response> {
  const answer = await handleParkedSignup(
    {
      domain,
      contentLength: request.headers.get('content-length'),
      body: await request.text(),
      origin: request.headers.get('origin'),
      viewerAddress: request.headers.get('cloudfront-viewer-address'),
    },
    isSpikeFixtureMode(process.env) ? fixtureDeps() : awsDeps(),
  );
  return Response.json(answer.body, { status: answer.status, headers: answer.headers });
}
