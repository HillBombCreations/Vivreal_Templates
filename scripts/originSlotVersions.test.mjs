// The origin stack's slot versions (infra/vivreal-sites-origin.yaml), STOP-B6: equal blue and green code hashes
// share ONE version. Lambda publishes no second version of unchanged code (a second publish answers with the last
// version's number), and CloudFormation refuses a version resource whose number another resource in the stack holds
// ("function:vivreal-sites-server:1 already exists in stack"), which is how the first release failed.
//
// The template's own conditions, rules, version and alias expressions are read from the file and evaluated (no YAML
// dependency: a small reader for the flow forms the template uses), then run through a model of what a deploy does:
// the function takes the idle slot's zip, a new or changed version resource publishes the function's code as it
// stands (refused unless it equals the resource's CodeSha256), Lambda's dedupe, CloudFormation's "already exists in
// stack" refusal, removed and replaced versions retained, and each alias resolved. Every release transition the
// workflow makes is walked, and after each one every alias must serve its slot's code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = readFileSync(path.join(ROOT, 'infra', 'vivreal-sites-origin.yaml'), 'utf8');

/** The text under a top-level section, up to the next one. */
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

/** Every two-space entry of a section, by name, with its body (comments dropped). */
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

const field = (body, key) => {
  const m = new RegExp(`^\\s+-?\\s*${key}: (.+)$`, 'm').exec(body);
  return m ? m[1].trim() : null;
};

/** Parses one flow-form expression: `!Fn arg`, `[a, b]`, a bare word or a quoted string. */
function parse(text) {
  const tokens = [...text.matchAll(/!\w+|\[|\]|,|'[^']*'|[A-Za-z0-9_.:/=+-]+/g)].map((m) => m[0]);
  assert.equal(tokens.join(''), text.replace(/\s+/g, ''), `every character of "${text}" is read`);
  let i = 0;
  const expr = () => {
    const t = tokens[i++];
    if (t === '[') {
      const list = [];
      if (tokens[i] === ']') { i++; return { list }; }
      for (;;) {
        list.push(expr());
        const sep = tokens[i++];
        if (sep === ']') return { list };
        assert.equal(sep, ',', `a list separator in "${text}"`);
      }
    }
    if (t.startsWith('!')) return { fn: t.slice(1), arg: expr() };
    if (t.startsWith("'")) return { lit: t.slice(1, -1) };
    return { lit: t };
  };
  const e = expr();
  assert.equal(i, tokens.length, `"${text}" is one expression`);
  return e;
}

function evaluate(e, ctx) {
  if ('lit' in e) return e.lit;
  if ('list' in e) return e.list.map((x) => evaluate(x, ctx));
  switch (e.fn) {
    case 'Ref':
      assert.ok(e.arg.lit in ctx.params, `parameter ${e.arg.lit} has a value`);
      return ctx.params[e.arg.lit];
    case 'Condition': return ctx.cond(e.arg.lit);
    case 'Equals': { const [a, b] = e.arg.list.map((x) => evaluate(x, ctx)); return a === b; }
    case 'Not': return !evaluate(e.arg.list[0], ctx);
    case 'And': return e.arg.list.every((x) => evaluate(x, ctx));
    case 'If': { const [c, a, b] = e.arg.list; return evaluate(ctx.cond(c.lit) ? a : b, ctx); }
    case 'GetAtt': return { getAtt: e.arg.lit };
    default: throw new Error(`no evaluator for !${e.fn}`);
  }
}

/** What the template says about parameters, conditions, rules, the function, its versions and its aliases. */
function readModel(template) {
  const defaults = {};
  for (const [name, body] of entries(section(template, 'Parameters'))) {
    const d = field(body, 'Default');
    if (d !== null) defaults[name] = d.replace(/^'(.*)'$/, '$1');
  }
  const conditions = {};
  for (const line of section(template, 'Conditions').split('\n')) {
    const m = /^ {2}([A-Za-z0-9]+): (.+)$/.exec(line);
    if (m) conditions[m[1]] = parse(m[2]);
  }
  const rules = [...entries(section(template, 'Rules'))].map(([name, body]) => ({
    name,
    when: field(body, 'RuleCondition') ? parse(field(body, 'RuleCondition')) : null,
    asserts: [...body.matchAll(/- Assert: (.+)\n\s+AssertDescription: (.+)/g)].map((m) => ({ expr: parse(m[1]), description: m[2] })),
  }));
  const resources = entries(section(template, 'Resources'));
  const ofType = (type) => [...resources].filter(([, body]) => field(body, 'Type') === type);
  const fnBody = resources.get('ServerFunction');
  assert.ok(fnBody, 'the template has ServerFunction');
  return {
    defaults,
    conditions,
    rules,
    fn: { condition: field(fnBody, 'Condition'), s3Key: parse(field(fnBody, 'S3Key')) },
    versions: ofType('AWS::Lambda::Version').map(([name, body]) => ({
      name, condition: field(body, 'Condition'), codeSha: parse(field(body, 'CodeSha256')),
    })),
    aliases: ofType('AWS::Lambda::Alias').map(([name, body]) => ({
      name, condition: field(body, 'Condition'), alias: field(body, 'Name'), functionVersion: parse(field(body, 'FunctionVersion')),
    })),
  };
}

function context(model, params) {
  const memo = new Map();
  const ctx = {
    params,
    cond(name) {
      assert.ok(name in model.conditions, `condition ${name} is declared`);
      if (!memo.has(name)) memo.set(name, Boolean(evaluate(model.conditions[name], ctx)));
      return memo.get(name);
    },
  };
  return ctx;
}

const NAMES = {
  EdgeSecretId: 'invented-edge', FleetCredentialSecretId: 'invented-fleet', ParkedQueueName: 'invented-queue',
  LimiterTableName: 'invented-table', AlarmTopicArn: 'arn:aws:sns:us-east-1:000000000000:invented',
};
const key = (c) => `artifact/${c.repeat(40)}.zip`;
const sha = (c) => `${c.repeat(43)}=`;
/** Each zip in the artifact bucket and its code hash. */
const ZIPS = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((c) => [key(c), sha(c.toUpperCase())]));

function newWorld() {
  return { params: null, stack: new Map(), fnExists: false, fnCode: null, published: [], aliases: new Map() };
}

/**
 * One `aws cloudformation deploy` (or update-stack): every parameter not given keeps its previous value. Answers
 * { ok } and moves the world, or { refused } (a rule; nothing changes) or { failed } (rolled back; nothing changes).
 */
function deploy(world, model, overrides) {
  const params = { ...model.defaults, ...(world.params ?? {}), ...overrides };
  const ctx = context(model, params);
  for (const rule of model.rules) {
    if (rule.when && !evaluate(rule.when, ctx)) continue;
    for (const a of rule.asserts) if (!evaluate(a.expr, ctx)) return { refused: `${rule.name}: ${a.description}` };
  }
  const on = (r) => !r.condition || ctx.cond(r.condition);
  const stack = new Map(world.stack);
  const published = [...world.published];
  let { fnExists, fnCode } = world;
  if (on(model.fn)) {
    const zip = evaluate(model.fn.s3Key, ctx);
    assert.ok(zip in ZIPS, `the function's zip ${zip} is in the bucket`);
    if (!fnExists) { fnExists = true; published.length = 0; }
    fnCode = ZIPS[zip];
  }
  // Every version a resource of the stack holds, including resources this update removes or replaces: CloudFormation
  // deletes those only in its cleanup, after the new ones are made.
  const held = new Map([...world.stack].map(([name, r]) => [r.version, name]));
  for (const v of model.versions) {
    if (!on(v)) { stack.delete(v.name); continue; } // removed: Retain keeps the version in Lambda
    const want = evaluate(v.codeSha, ctx);
    const before = world.stack.get(v.name);
    if (before && before.sha === want) continue;
    if (fnCode !== want) return { failed: `${v.name}: its CodeSha256 is not the function's code` };
    if (published.at(-1) !== fnCode) published.push(fnCode); // Lambda publishes nothing for unchanged code
    const version = published.length;
    const holder = held.get(version);
    if (holder && holder !== v.name) return { failed: `${v.name}: version ${version} already exists in stack (${holder})` };
    held.set(version, v.name);
    stack.set(v.name, { version, sha: want });
  }
  const aliases = new Map();
  for (const a of model.aliases) {
    if (!on(a)) continue;
    const target = evaluate(a.functionVersion, ctx);
    const resource = stack.get(target.getAtt.replace(/\.Version$/, ''));
    if (!resource) return { failed: `${a.name}: ${target.getAtt} is not in the stack` };
    aliases.set(a.alias, resource.version);
  }
  Object.assign(world, { params, stack, fnExists, fnCode, published, aliases });
  return { ok: true };
}

/** Every alias serves its slot's code; the live alias serves the live slot's. */
function assertServes(world, step) {
  const p = world.params;
  const code = (alias) => world.published[world.aliases.get(alias) - 1];
  assert.equal(code('blue'), p.BlueCodeSha256, `${step}: the blue alias serves the blue slot's code`);
  assert.equal(code('green'), p.GreenCodeSha256, `${step}: the green alias serves the green slot's code`);
  const liveCode = p.LiveSlot === 'blue' ? p.BlueCodeSha256 : p.GreenCodeSha256;
  assert.equal(code('live'), liveCode, `${step}: the live alias serves the live slot's code`);
}

const blue = (c) => ({ BlueArtifactKey: key(c), BlueCodeSha256: sha(c.toUpperCase()) });
const green = (c) => ({ GreenArtifactKey: key(c), GreenCodeSha256: sha(c.toUpperCase()) });
const model = readModel(TEMPLATE);

/** The stack as the first release's create leaves it, and as STOP-B6's rollback left it: no server, blue live. */
function serverlessStack() {
  const world = newWorld();
  assert.deepEqual(deploy(world, model, { LiveSlot: 'blue', ...NAMES }), { ok: true });
  assert.equal(world.fnExists, false);
  return world;
}

test('STOP-B6 ALLOW: equal hashes (the first release) publish ONE version, and blue, green and live all use it', () => {
  const world = serverlessStack();
  const r = deploy(world, model, { ...blue('a'), ...green('a') });
  assert.deepEqual(r, { ok: true }, 'the first release\'s both-slot publish deploys');
  assert.deepEqual([...world.stack.keys()], ['BlueVersion'], 'one version resource');
  assert.equal(world.published.length, 1, 'one version published');
  assert.deepEqual([...world.aliases].sort(), [['blue', 1], ['green', 1], ['live', 1]]);
  assertServes(world, 'first release');
});

test('STOP-B6 REFUSE: different hashes keep two versions, and no alias points at the other slot\'s version', () => {
  const world = serverlessStack();
  assert.deepEqual(deploy(world, model, { ...blue('a'), ...green('a') }), { ok: true });
  assert.deepEqual(deploy(world, model, green('b')), { ok: true }, 'the next build into green');
  assert.deepEqual([...world.stack.keys()].sort(), ['BlueVersion', 'GreenVersion']);
  const [b, g] = [world.stack.get('BlueVersion').version, world.stack.get('GreenVersion').version];
  assert.notEqual(b, g, 'two versions');
  assert.equal(world.aliases.get('blue'), b);
  assert.equal(world.aliases.get('green'), g, 'green never stays on blue\'s version once its code differs');
  assert.equal(world.aliases.get('live'), b, 'the build moved nothing live');
  assert.deepEqual(deploy(world, model, { LiveSlot: 'green' }), { ok: true }, 'the flip');
  assert.equal(world.aliases.get('live'), g);
  assert.equal(world.aliases.get('blue'), b, 'the flip moves no slot alias');
  assertServes(world, 'after the flip');
});

test('STOP-B6 transitions: every release step from equal to different and back keeps each alias on its slot\'s code', () => {
  const world = serverlessStack();
  const steps = [
    ['first release, both slots a', { ...blue('a'), ...green('a') }],
    ['build green b (blue live)', green('b')],
    ['flip to green', { LiveSlot: 'green' }],
    ['flip back to blue', { LiveSlot: 'blue' }],
    ['flip to green again', { LiveSlot: 'green' }],
    ['build blue c (green live)', blue('c')],
    ['flip to blue', { LiveSlot: 'blue' }],
    ['build green d (blue live)', green('d')],
    // The workflow refuses this build (its code equals the live slot's); the template keeps it safe anyway.
    ['equal again, blue live: green rebuilt to blue\'s c', green('c')],
    ['build green e from equal', green('e')],
    ['flip to green', { LiveSlot: 'green' }],
  ];
  for (const [step, overrides] of steps) {
    assert.deepEqual(deploy(world, model, overrides), { ok: true }, step);
    assertServes(world, step);
    if (world.params.BlueCodeSha256 === world.params.GreenCodeSha256) {
      assert.deepEqual([...world.stack.keys()], ['BlueVersion'], `${step}: equal slots share BlueVersion`);
    }
  }
  assert.ok(new Set(world.published).size === world.published.length, 'no code was published twice');
});

test('STOP-B6 REFUSE: while the slots are equal, green can never become live (a flip, or a build into blue with green live)', () => {
  const first = serverlessStack();
  assert.deepEqual(deploy(first, model, { ...blue('a'), ...green('a') }), { ok: true });
  const before = structuredClone(first);
  const flip = deploy(first, model, { LiveSlot: 'green' });
  assert.match(flip.refused ?? '', /^EqualSlotsBlueLive: /, 'the flip of equal slots is refused by the rule');
  assert.deepEqual(first, before, 'nothing changed');

  const later = serverlessStack();
  for (const o of [{ ...blue('a'), ...green('a') }, green('b'), { LiveSlot: 'green' }]) assert.deepEqual(deploy(later, model, o), { ok: true });
  const rebuild = deploy(later, model, blue('b'));
  assert.match(rebuild.refused ?? '', /^EqualSlotsBlueLive: /, 'blue rebuilt to live green\'s code is refused');

  // Why the rule: without it, each of those leaves the stack unable to take the next build.
  const noRule = readModel(TEMPLATE.replace(/\n {2}EqualSlotsBlueLive:\n(?: {4}.*\n)+/, '\n'));
  assert.equal(noRule.rules.some((r) => r.name === 'EqualSlotsBlueLive'), false, 'the mutation removed the rule');
  const a = serverlessStack();
  for (const o of [{ ...blue('a'), ...green('a') }, { LiveSlot: 'green' }]) assert.deepEqual(deploy(a, noRule, o), { ok: true });
  assert.match(deploy(a, noRule, blue('b')).failed ?? '', /GreenVersion: its CodeSha256 is not the function's code/);
  const b = serverlessStack();
  for (const o of [{ ...blue('a'), ...green('a') }, green('b'), { LiveSlot: 'green' }]) assert.deepEqual(deploy(b, noRule, o), { ok: true });
  assert.match(deploy(b, noRule, blue('b')).failed ?? '', /BlueVersion: version \d+ already exists in stack \(GreenVersion\)/);
});

test('aliases: each has a fixed name (an update, never a replacement), and versions are retained when replaced or removed', () => {
  assert.deepEqual(model.aliases.map((a) => [a.name, a.alias]), [['BlueAlias', 'blue'], ['GreenAlias', 'green'], ['LiveAlias', 'live']]);
  const resources = entries(section(TEMPLATE, 'Resources'));
  for (const v of model.versions) {
    assert.equal(field(resources.get(v.name), 'DeletionPolicy'), 'Retain', v.name);
    assert.equal(field(resources.get(v.name), 'UpdateReplacePolicy'), 'Retain', v.name);
  }
});
