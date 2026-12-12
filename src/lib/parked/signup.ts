import { DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { handleParkedSignup, type ParkedSignupDeps } from './signupCore.ts';

/**
 * The parked signup's wiring (release E PARK-TPL-3, R-PARK 3.4): one `UpdateItem` per cap on the
 * public limiter and one `SendMessage` on the parked signups queue, through the shared server's own
 * role. Their NAMES reach the server by environment, set by Templates' origin stack from the
 * existing fleet parameters (this repo is public, so no name is written here):
 *   VIVREAL_PARKED_LIMITER_TABLE   the public limiter table (`pk` S, TTL `ttl`)
 *   VIVREAL_PARKED_QUEUE_URL       the parked signups queue
 * Neither is a secret. A missing one answers 503 (fail closed, `./signupCore.ts`).
 */
export const LIMITER_TABLE_ENV = 'VIVREAL_PARKED_LIMITER_TABLE';
export const PARKED_QUEUE_ENV = 'VIVREAL_PARKED_QUEUE_URL';

let dynamo: DynamoDBClient | null = null;
let sqs: SQSClient | null = null;

const setting = (name: string): string | undefined => process.env[name]?.trim() || undefined;

function log(event: string, fields: Record<string, string | number>): void {
  console.error(JSON.stringify({ level: 'error', event, ...fields }));
}

function awsDeps(): ParkedSignupDeps {
  return {
    missing: () => ({ limiter: !setting(LIMITER_TABLE_ENV), queue: !setting(PARKED_QUEUE_ENV) }),
    count: async (bucketKey, ttlEpochSec) => {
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

/**
 * The one seam the route's test reaches the limiter and the queue through (node:test mocks
 * `parkedSignupWiring.deps`); production always runs `awsDeps`.
 */
export const parkedSignupWiring = { deps: awsDeps };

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
    parkedSignupWiring.deps(),
  );
  return Response.json(answer.body, { status: answer.status, headers: answer.headers });
}
