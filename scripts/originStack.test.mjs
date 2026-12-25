// The origin stack template (infra/vivreal-sites-origin.yaml), release E 9.2.9 B1: TPL-ORIGIN-AUTH, TPL-SIZING,
// LiveSlot, the floor and parked grants, F-TPL-1's parameters with no default, and alarms 9.3 row 3 and row 12 (A4).
// The template is read as text, one top-level block at a time (no YAML dependency): each check names the block it
// reads, and a block that is missing fails the check rather than passing it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE_PATH = path.join(ROOT, 'infra', 'vivreal-sites-origin.yaml');

/** The text under a top-level section (`Parameters:`, `Resources:` ...), up to the next one. */
function section(template, name) {
  const lines = template.split('\n');
  const start = lines.indexOf(`${name}:`);
  assert.ok(start >= 0, `the template has a ${name} section`);
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (/^[A-Za-z]/.test(line)) break;
    out.push(line);
  }
  return out.join('\n');
}

/** Every two-space entry of a section, by name, with its body. */
function entries(sectionText) {
  const map = new Map();
  let name = null;
  let body = [];
  for (const line of sectionText.split('\n')) {
    const m = /^ {2}([A-Za-z0-9]+):\s*$/.exec(line);
    if (m) {
      if (name) map.set(name, body.join('\n'));
      name = m[1];
      body = [];
    } else if (name && !/^\s*#/.test(line)) {
      body.push(line);
    }
  }
  if (name) map.set(name, body.join('\n'));
  return map;
}

const template = readFileSync(TEMPLATE_PATH, 'utf8');
const resources = entries(section(template, 'Resources'));
const parameters = entries(section(template, 'Parameters'));
const ofType = (type) => [...resources].filter(([, body]) => body.includes(`Type: ${type}\n`) || body.endsWith(`Type: ${type}`));
const field = (body, key) => {
  const m = new RegExp(`^\\s+${key}: (.+)$`, 'm').exec(body);
  return m ? m[1].trim() : null;
};

/** The default of the Number parameter a resource takes a property from. A literal there throws: it would need a release. */
function parameterDefault(text, resource, key, parameter) {
  const body = entries(section(text, 'Resources')).get(resource);
  if (!body) throw new Error(`${resource} is missing`);
  if (field(body, key) !== `!Ref ${parameter}`) throw new Error(`${resource}: ${key} reads ${field(body, key)}, not the parameter ${parameter}`);
  const declared = entries(section(text, 'Parameters')).get(parameter);
  if (!declared) throw new Error(`${parameter} is not a parameter`);
  if (field(declared, 'Type') !== 'Number') throw new Error(`${parameter} is not a Number`);
  return Number(field(declared, 'Default'));
}

/** The reserved concurrency the function takes on a stack that has set none, and its alarm's threshold. */
const reservedConcurrency = (text) => parameterDefault(text, 'ServerFunction', 'ReservedConcurrentExecutions', 'ServerReservedConcurrency');
const concurrencyAlarm = (text) => parameterDefault(text, 'ServerConcurrencyAlarm', 'Threshold', 'ServerConcurrencyAlarmThreshold');

/** TPL-SIZING's bound: above 10, the value S4 measured throttling one browser's cold load (6 answers 429). */
function assertSized(text) {
  const reserved = reservedConcurrency(text);
  if (reserved <= 10) throw new Error(`TPL-SIZING: reserved concurrency ${reserved} is 10 or less`);
  return reserved;
}

test('TPL-ORIGIN-AUTH ALLOW: three function URLs (live, blue, green), each auth type NONE, streamed', () => {
  const urls = ofType('AWS::Lambda::Url');
  assert.deepEqual(urls.map(([n]) => n).sort(), ['BlueUrl', 'GreenUrl', 'LiveUrl']);
  for (const [name, body] of urls) {
    assert.equal(field(body, 'AuthType'), 'NONE', name);
    assert.equal(field(body, 'InvokeMode'), 'RESPONSE_STREAM', name);
  }
  assert.equal(field(resources.get('LiveUrl'), 'Qualifier'), 'live');
});

test('TPL-ORIGIN-AUTH REFUSE: no origin access control, no AWS_IAM URL, no CloudFront-only permission', () => {
  assert.equal(ofType('AWS::CloudFront::OriginAccessControl').length, 0);
  assert.ok(!/AuthType: AWS_IAM/.test(template));
  const perms = ofType('AWS::Lambda::Permission');
  assert.equal(perms.length, 6, 'the public pair on each of the three aliases');
  for (const [name, body] of perms) {
    assert.equal(field(body, 'Principal'), "'*'", name);
    assert.ok(!/cloudfront\.amazonaws\.com/.test(body), name);
  }
});

// The reservation and alarm 12's threshold are stack parameters, so the rise to 400 and 320 (once the account limit is
// raised) is one parameter update on the running stack, with no template change, no build and no release.
const RESERVED_PARAMETER = '  ServerReservedConcurrency:\n    Type: Number\n    Default: 100\n    MinValue: 11\n';
const THRESHOLD_PARAMETER = '  ServerConcurrencyAlarmThreshold:\n    Type: Number\n    Default: 80\n    MinValue: 1\n';

test('TPL-SIZING ALLOW: the server reserves 100 and alarm 12 (A4) watches at 80% of it, 80, both stack parameters', () => {
  assert.ok(template.includes(RESERVED_PARAMETER), 'ServerReservedConcurrency: a Number, 100, never 10 or less');
  assert.ok(template.includes(THRESHOLD_PARAMETER), 'ServerConcurrencyAlarmThreshold: a Number, 80');
  const reserved = assertSized(template);
  assert.equal(reserved, 100);
  assert.equal(concurrencyAlarm(template), 80);
  assert.equal(concurrencyAlarm(template), reserved * 0.8);
  const alarm = resources.get('ServerConcurrencyAlarm');
  assert.equal(field(alarm, 'MetricName'), 'ConcurrentExecutions');
  assert.equal(field(alarm, 'Statistic'), 'Maximum');
});

test('TPL-SIZING REFUSE: a reserved concurrency of 10 or less fails the pin (S4: 10 throttled one browser); a literal fails too', () => {
  for (const low of [10, 5, 1]) {
    const mutated = template.replace(RESERVED_PARAMETER, RESERVED_PARAMETER.replace('Default: 100', `Default: ${low}`));
    assert.notEqual(mutated, template);
    assert.throws(() => assertSized(mutated), /TPL-SIZING: reserved concurrency \d+ is 10 or less/);
  }
  // Written into the resource, either number would need a build and a release to change.
  const literal = template.replace('ReservedConcurrentExecutions: !Ref ServerReservedConcurrency', 'ReservedConcurrentExecutions: 100');
  assert.notEqual(literal, template);
  assert.throws(() => reservedConcurrency(literal), /ReservedConcurrentExecutions reads 100, not the parameter ServerReservedConcurrency/);
  const alarm = template.replace('Threshold: !Ref ServerConcurrencyAlarmThreshold', 'Threshold: 80');
  assert.notEqual(alarm, template);
  assert.throws(() => concurrencyAlarm(alarm), /Threshold reads 80, not the parameter ServerConcurrencyAlarmThreshold/);
});

test('LiveSlot: blue or green, no default (every deploy passes UsePreviousValue), and the live alias follows it', () => {
  const live = parameters.get('LiveSlot');
  assert.ok(live, 'LiveSlot is a parameter');
  assert.equal(field(live, 'AllowedValues'), '[blue, green]');
  assert.equal(field(live, 'Default'), null);
  // Equal slots share BlueVersion (STOP-B6); scripts/originSlotVersions.test.mjs evaluates this across every transition.
  assert.equal(
    field(resources.get('LiveAlias'), 'FunctionVersion'),
    '!If [GreenOwnVersion, !If [LiveIsBlue, !GetAtt BlueVersion.Version, !GetAtt GreenVersion.Version], !GetAtt BlueVersion.Version]',
  );
});

test('slots: the function holds the IDLE slot\'s zip, so a build never republishes the live version; replaced versions are kept', () => {
  const fn = resources.get('ServerFunction');
  assert.equal(field(fn, 'S3Key'), '!If [LiveIsBlue, !Ref GreenArtifactKey, !Ref BlueArtifactKey]');
  for (const [name, sha] of [['BlueVersion', 'BlueCodeSha256'], ['GreenVersion', 'GreenCodeSha256']]) {
    const body = resources.get(name);
    assert.equal(field(body, 'CodeSha256'), `!Ref ${sha}`, name);
    assert.equal(field(body, 'DeletionPolicy'), 'Retain', name);
    assert.equal(field(body, 'UpdateReplacePolicy'), 'Retain', name);
  }
});

test('names: function and roles vivreal-sites-*, buckets vr-sites-*, nothing else named (9.1 prefixes)', () => {
  const named = [...template.matchAll(/^\s+(FunctionName|RoleName|BucketName|AlarmName): (?!!Ref)(.+)$/gm)].map((m) => [m[1], m[2].replace(/'/g, '')]);
  assert.ok(named.length >= 7);
  for (const [kind, value] of named) {
    if (kind === 'BucketName') assert.match(value, /^!Sub vr-sites-[a-z]+-\$\{AWS::AccountId\}$/, value);
    else assert.match(value, /^vivreal-sites-[a-z-]+$/, value);
  }
});

test('F-TPL-1 ALLOW: the two secret names and the parked resources come in as parameters with no default', () => {
  for (const name of ['EdgeSecretId', 'FleetCredentialSecretId', 'ParkedQueueName', 'LimiterTableName', 'AlarmTopicArn']) {
    const body = parameters.get(name);
    assert.ok(body, `${name} is a parameter`);
    assert.equal(field(body, 'Default'), null, `${name} has no default`);
  }
});

test('F-TPL-1 REFUSE: no secret, queue or table name and no account id is written in the template', () => {
  for (const literal of ['sites-edge-secret', 'sites-fleet-credential', 'vivreal-parked-signups', 'vivreal-public-limiter', 'vivreal/prod']) {
    assert.ok(!template.includes(literal), literal);
  }
  // The one 12-digit number is the Lambda Web Adapter's own publisher account (AWS's public layer).
  const ids = [...template.matchAll(/\b\d{12}\b/g)].map((m) => m[0]);
  assert.deepEqual([...new Set(ids)], ['753240598075']);
});

test('env: every name the server reads is set from the stack, matching the code\'s own constants', () => {
  const fn = resources.get('ServerFunction');
  const code = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
  const constant = (rel, name) => {
    const m = new RegExp(`export const ${name} = '([A-Z_]+)'`).exec(code(rel));
    assert.ok(m, `${rel} exports ${name}`);
    return m[1];
  };
  const names = [
    constant('src/lib/hosting/edgeSecret.ts', 'EDGE_SECRET_ENV'),
    constant('src/lib/hosting/floorStore.ts', 'FLOOR_BUCKET_ENV'),
    constant('src/lib/hosting/resolver.ts', 'FLEET_CREDENTIAL_SECRET_ENV'),
    constant('src/lib/parked/signup.ts', 'LIMITER_TABLE_ENV'),
    constant('src/lib/parked/signup.ts', 'PARKED_QUEUE_ENV'),
  ];
  for (const name of names) assert.match(fn, new RegExp(`^\\s+${name}: `, 'm'), name);
  assert.ok(!/VIVREAL_SITE_MODE/.test(fn), 'the shared server runs in its default (shared) mode');
});

// SITES-CONN-RESET: the web adapter keeps one connection to Next open between requests, and Next closed it after Node's
// 5 idle seconds, so a request sent as an environment woke could meet a closed connection. Next reads the value with
// parseInt and skips 0, and Node's timer holds at most 2^31 - 1 ms (a longer one fires at once).
const HOUR_MS = 3_600_000;
const NODE_TIMER_MAX_MS = 2 ** 31 - 1;

/** Throws unless the server's environment keeps an idle connection open for longer than an idle environment lives. */
function assertKeepAlive(text) {
  const fn = entries(section(text, 'Resources')).get('ServerFunction');
  const raw = /^\s+KEEP_ALIVE_TIMEOUT: '([^']*)'$/m.exec(fn)?.[1];
  assert.ok(raw !== undefined, 'SITES-CONN-RESET: KEEP_ALIVE_TIMEOUT is not set');
  assert.match(raw, /^[1-9][0-9]*$/, `SITES-CONN-RESET: ${raw} is not a whole number of milliseconds above 0`);
  assert.ok(Number(raw) >= 12 * HOUR_MS, `SITES-CONN-RESET: ${raw} ms can end while an idle environment still lives`);
  assert.ok(Number(raw) < NODE_TIMER_MAX_MS, `SITES-CONN-RESET: ${raw} ms is over Node's longest timer, which fires at once`);
}

test('SITES-CONN-RESET ALLOW: Next keeps an idle connection open for a day, and Next still reads the name', () => {
  assert.doesNotThrow(() => assertKeepAlive(template));
  const next = (rel) => readFileSync(path.join(ROOT, 'node_modules/next/dist', rel), 'utf8');
  assert.match(next('build/utils.js'), /parseInt\(process\.env\.KEEP_ALIVE_TIMEOUT, 10\)/, "the built server.js reads the name");
  assert.match(next('server/lib/start-server.js'), /if \(keepAliveTimeout\) \{\s+server\.keepAliveTimeout = keepAliveTimeout;/);
});

test('SITES-CONN-RESET REFUSE: unset, 0, Node\'s own 5 seconds, seconds for milliseconds, or over the longest timer', () => {
  const line = /^\s+KEEP_ALIVE_TIMEOUT: '[^']*'\n/m;
  assert.match(template, line, 'control: the line is in the template');
  assert.throws(() => assertKeepAlive(template.replace(line, '')), /is not set/);
  for (const [value, words] of [
    ['0', /not a whole number of milliseconds above 0/],
    ['5000', /can end while an idle environment still lives/],
    ['86400', /can end while an idle environment still lives/],
    ['2147483648', /over Node's longest timer/],
    ['24h', /not a whole number/],
  ]) {
    assert.throws(() => assertKeepAlive(template.replace(line, `          KEEP_ALIVE_TIMEOUT: '${value}'\n`)), words, value);
  }
});

test('grants ALLOW: each grant on its one resource (secrets, floor objects, the queue, the table, its log group)', () => {
  const role = resources.get('ServerRole');
  assert.match(role, /Action: secretsmanager:GetSecretValue\n\s+Resource:\n\s+- .*secret:\$\{EdgeSecretId\}-\?{6}'\n\s+- .*secret:\$\{FleetCredentialSecretId\}-\?{6}'/);
  assert.match(role, /- s3:GetObject\n\s+- s3:PutObject\n\s+Resource: !Sub '\$\{FloorBucket\.Arn\}\/\*'/);
  // TPL-234-NOTES N1: the list grant on the floor bucket itself, so a missing key answers NoSuchKey (a miss).
  assert.match(role, /Action: s3:ListBucket\n\s+Resource: !Sub '\$\{FloorBucket\.Arn\}'\n/);
  assert.match(role, /Action: sqs:SendMessage\n\s+Resource: .*:sqs:.*:\$\{ParkedQueueName\}'/);
  assert.match(role, /Action: dynamodb:UpdateItem\n\s+Resource: .*:table\/\$\{LimiterTableName\}'/);
});

test('grants REFUSE: no wildcard resource or action, no delete, no list but the floor bucket\'s, no grant on a front-door role', () => {
  const role = resources.get('ServerRole');
  assert.ok(!/Resource: '\*'/.test(role));
  assert.ok(!/Action: '?[a-z0-9]+:\*/.test(role));
  assert.ok(!/Delete|Scan|GetItem|ReceiveMessage/.test(role));
  // The one list grant (N1) is s3:ListBucket on the floor bucket's own ARN, never its objects or another bucket.
  const lists = [...role.matchAll(/List[A-Za-z]*/g)].map((m) => m[0]);
  assert.deepEqual(lists, ['ListBucket']);
  assert.ok(!/s3:ListBucket\n\s+Resource: !Sub '\$\{FloorBucket\.Arn\}\/\*'/.test(role));
  for (const name of ['FrontDoorMarketingRole', 'FrontDoorHelpRole']) {
    assert.ok(!/Policies:|ManagedPolicyArns:/.test(resources.get(name)), name);
  }
});

// TPL-234-NOTES N2: the floor bucket's copies expire 30 days after their last write; the bucket is not versioned, so
// a rewrite starts the count again. No other bucket expires (the artifact bucket holds the slots' zips for flip-back).
test('N2 ALLOW: the floor bucket expires a copy 30 days after its last write, the whole bucket, unversioned', () => {
  const floor = resources.get('FloorBucket');
  assert.match(floor, /\n {6}LifecycleConfiguration:\n {8}Rules:\n {10}- Id: expire-floor-copies-after-30-days\n {12}Status: Enabled\n {12}ExpirationInDays: 30\n/);
  assert.ok(!/Prefix|Filter|VersioningConfiguration/.test(floor), 'one rule over every key, no versions kept');
});

test('N2 REFUSE: no other bucket in the stack expires anything', () => {
  const others = [...resources].filter(([name, body]) => name !== 'FloorBucket' && /Type: AWS::S3::Bucket/.test(body));
  assert.ok(others.length >= 1, 'control: the stack has another bucket');
  for (const [name, body] of others) assert.ok(!/LifecycleConfiguration|Expiration/.test(body), name);
});

// TPL-234-NOTES N1: with the list grant S3 answers a missing key NoSuchKey, which the store reads as a miss.
test('N1: the floor store reads NoSuchKey as a miss (null) and rethrows anything else', () => {
  const store = readFileSync(path.join(ROOT, 'src/lib/hosting/floorStore.ts'), 'utf8');
  assert.match(store, /catch \(err\) \{\n[^\n]*\n\s+if \(err instanceof NoSuchKey\) return null;\n\s+throw err;\n/);
});

test('alarm row 3: vivreal-sites-unknown-host-spike counts the gate\'s line, actions OFF, missing data notBreaching', () => {
  const filter = resources.get('UnknownHostMetricFilter');
  const gate = readFileSync(path.join(ROOT, 'src/lib/hosting/gate.ts'), 'utf8');
  const event = /export const UNKNOWN_HOST_EVENT = '([a-z.]+)'/.exec(gate)?.[1];
  assert.ok(event);
  assert.ok(filter.includes(`FilterPattern: '{ $.event = "${event}" }'`));
  const alarm = resources.get('UnknownHostAlarm');
  assert.equal(field(alarm, 'AlarmName'), 'vivreal-sites-unknown-host-spike');
  assert.equal(field(alarm, 'TreatMissingData'), 'notBreaching');
});

// PR-E-21 (plan 9.3 row 3): the threshold and the actions are set from the 7-day read after the window, a flip.
// Both are parameters, so the flip is a parameter-only update and never a second deployment of the template.
test('alarm row 3 ALLOW: threshold and actions are parameters, defaults as created (1000, off), wired into the alarm', () => {
  const threshold = parameters.get('UnknownHostThreshold');
  assert.ok(threshold, 'UnknownHostThreshold is a parameter');
  assert.equal(field(threshold, 'Type'), 'Number');
  assert.equal(field(threshold, 'Default'), '1000');
  const actions = parameters.get('UnknownHostActions');
  assert.ok(actions, 'UnknownHostActions is a parameter');
  assert.equal(field(actions, 'Default'), "'false'");
  assert.equal(field(actions, 'AllowedValues'), "['true', 'false']");
  assert.match(section(template, 'Conditions'), /^ {2}UnknownHostActionsOn: !Equals \[!Ref UnknownHostActions, 'true'\]$/m);
  const alarm = resources.get('UnknownHostAlarm');
  assert.equal(field(alarm, 'Threshold'), '!Ref UnknownHostThreshold');
  assert.equal(field(alarm, 'ActionsEnabled'), '!If [UnknownHostActionsOn, true, false]');
});

test('alarm row 3 REFUSE: no literal threshold or on/off in the alarm, so turning it on needs no template change', () => {
  const alarm = resources.get('UnknownHostAlarm');
  assert.doesNotMatch(field(alarm, 'Threshold'), /^\d/);
  assert.doesNotMatch(field(alarm, 'ActionsEnabled'), /^(true|false)$/);
  assert.equal([...alarm.matchAll(/^\s+(Threshold|ActionsEnabled):/gm)].length, 2, 'each is set once');
});

test('alarm row 12 (A4): actions on, missing data notBreaching, so it cannot page at creation (L-C-27)', () => {
  const alarm = resources.get('ServerConcurrencyAlarm');
  assert.equal(field(alarm, 'ActionsEnabled'), 'true');
  assert.equal(field(alarm, 'TreatMissingData'), 'notBreaching');
  assert.equal(field(alarm, 'AlarmActions'), '[!Ref AlarmTopicArn]');
});

// Site-server-capacity T1, T2 and S24 (plan S1, S12, S24): the reservation, the two concurrency alarms and the
// first-request metric, checked together on any template text so each REFUSE below is the same check on a copy.
/** Throws with the row's name unless the template carries the plan's values. */
function assertCapacity(text) {
  const res = entries(section(text, 'Resources'));
  const need = (name) => {
    const body = res.get(name);
    if (!body) throw new Error(`${name} is missing`);
    return body;
  };
  const expect = (row, body, key, value) => {
    // A key may sit behind a list dash (`- MetricNamespace:`, `- Name:`), which `field` does not read.
    const got = new RegExp(`^\\s+(?:- )?${key}: (.+)$`, 'm').exec(body)?.[1].trim() ?? null;
    if (got !== value) throw new Error(`${row}: ${key} reads ${got}, not ${value}`);
  };
  if (reservedConcurrency(text) !== 100) throw new Error('T1: reserved concurrency is not 100');
  if (concurrencyAlarm(text) !== 80) throw new Error('T2 concurrency-high: the threshold is not 80');
  const throttles = need('ServerThrottlesAlarm');
  for (const [k, v] of [['Condition', 'ServerOn'], ['AlarmName', 'vivreal-sites-server-throttles'], ['Namespace', 'AWS/Lambda'],
    ['MetricName', 'Throttles'], ['Value', '!Ref ServerFunction'], ['Statistic', 'Sum'], ['Period', '60'], ['EvaluationPeriods', '1'],
    ['DatapointsToAlarm', '1'], ['Threshold', '1'], ['ComparisonOperator', 'GreaterThanOrEqualToThreshold'],
    ['TreatMissingData', 'notBreaching'], ['ActionsEnabled', 'true'], ['AlarmActions', '[!Ref AlarmTopicArn]']]) {
    expect('T2 throttles', throttles, k, v);
  }
  const filter = need('FirstRequestMetricFilter');
  for (const [k, v] of [['LogGroupName', '!Ref ServerLogGroup'], ['FilterPattern', `'{ $.event = "server.request" && $.ordinal = 1 }'`],
    ['MetricNamespace', 'Vivreal/Sites'], ['MetricName', 'FirstRequestMs'], ['MetricValue', '$.wallMs']]) {
    expect('S24 filter', filter, k, v);
  }
  const slow = need('FirstRequestSlowAlarm');
  for (const [k, v] of [['AlarmName', 'vivreal-sites-first-request-slow'], ['Namespace', 'Vivreal/Sites'], ['MetricName', 'FirstRequestMs'],
    ['Statistic', 'Average'], ['Period', '3600'], ['EvaluationPeriods', '3'], ['DatapointsToAlarm', '3'], ['Threshold', '6000'],
    ['ComparisonOperator', 'GreaterThanThreshold'], ['TreatMissingData', 'notBreaching'], ['ActionsEnabled', 'true'],
    ['AlarmActions', '[!Ref AlarmTopicArn]']]) {
    expect('S24 alarm', slow, k, v);
  }
}

test('T1, T2, S24 ALLOW: reserved 100, concurrency-high 80, the throttles and first-request alarms notBreaching, the filter as S24', () => {
  assert.doesNotThrow(() => assertCapacity(template));
});

test('T1, T2, S24 REFUSE: each changed value, a breaching alarm or a missing resource fails the same check', () => {
  const cases = [
    // 400 and 320 belong to a raised account limit, set on the stack; the release refuses them under a lower one
    // (scripts/releaseWorkflow.test.mjs), so the template never carries them as its defaults.
    [RESERVED_PARAMETER, RESERVED_PARAMETER.replace('100', '400'), /T1: reserved concurrency is not 100/],
    [THRESHOLD_PARAMETER, THRESHOLD_PARAMETER.replace('80', '320'), /T2 concurrency-high: the threshold is not 80/],
    ['AlarmName: vivreal-sites-server-throttles\n', 'AlarmName: vivreal-sites-server-throttled\n', /T2 throttles: AlarmName/],
    ['      MetricName: Throttles\n', '      MetricName: Errors\n', /T2 throttles: MetricName/],
    ['$.ordinal = 1 }', '$.ordinal = 2 }', /S24 filter: FilterPattern/],
    ['MetricValue: $.wallMs', 'MetricValue: $.ageMs', /S24 filter: MetricValue/],
    ['      Threshold: 6000\n', '      Threshold: 60000\n', /S24 alarm: Threshold/],
    ['      Period: 3600\n', '      Period: 300\n', /S24 alarm: Period/],
    ['  FirstRequestMetricFilter:\n', '  FirstRequestFilterGone:\n', /FirstRequestMetricFilter is missing/],
  ];
  for (const [from, to, words] of cases) {
    const mutated = template.replace(from, to);
    assert.notEqual(mutated, template, `control: ${from.trim()} is in the template`);
    assert.throws(() => assertCapacity(mutated), words, from.trim());
  }
  // Missing data must never page: either new alarm switched to breaching fails.
  for (const name of ['ServerThrottlesAlarm', 'FirstRequestSlowAlarm']) {
    const at = template.indexOf(`  ${name}:\n`);
    assert.ok(at >= 0, name);
    const end = template.indexOf('TreatMissingData: notBreaching', at);
    const mutated = `${template.slice(0, end)}TreatMissingData: breaching${template.slice(end + 'TreatMissingData: notBreaching'.length)}`;
    assert.throws(() => assertCapacity(mutated), /TreatMissingData reads breaching/, name);
  }
});
