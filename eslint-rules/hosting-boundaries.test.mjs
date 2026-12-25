/**
 * Release E hosting boundaries (design 6.3, 6.6 boundary 5): the lint rule sees each shape, allows the
 * one file it names, and is wired for `src/` in eslint.config.mjs (a rule nobody loads reports green).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import rule from './hosting-boundaries.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ruleTester = new RuleTester({ languageOptions: { parser: tsParser, ecmaVersion: 'latest', sourceType: 'module' } });
const at = (rel) => path.join(ROOT, rel);

test('ALLOW the fixed site module and other env reads; REFUSE a site env read anywhere else, dot or bracket', () => {
  ruleTester.run('hosting-boundaries', rule, {
    valid: [
      { code: 'const id = process.env.SITE_ID;', filename: at('src/lib/hosting/fixedSite.ts') },
      { code: 'const key = process.env.API_KEY;', filename: at('src/lib/hosting/fixedSite.ts') },
      { code: 'const origin = process.env.NEXT_PUBLIC_SITE_URL;', filename: at('src/lib/hosting/fixedSite.ts') },
      { code: 'const api = process.env.NEXT_PUBLIC_CLIENT_API;', filename: at('src/lib/api/client.ts') },
      { code: 'const site = await currentSiteId();', filename: at('src/lib/api/client.ts') },
    ],
    invalid: [
      { code: 'const id = process.env.SITE_ID;', filename: at('src/lib/api/client.ts'), errors: [{ messageId: 'siteEnv' }] },
      { code: "const key = process.env['API_KEY'];", filename: at('src/app/api/contact/route.ts'), errors: [{ messageId: 'siteEnv' }] },
      { code: 'const k = process.env.INTERNAL_METER_KEY;', filename: at('src/lib/api/internalToken.ts'), errors: [{ messageId: 'siteEnv' }] },
      { code: 'const g = process.env.INTERNAL_METER_GROUP_ID;', filename: at('src/lib/hosting/fixedSiteHelper.ts'), errors: [{ messageId: 'siteEnv' }] },
      { code: 'const origin = process.env.NEXT_PUBLIC_SITE_URL;', filename: at('src/lib/og/siteOrigin.ts'), errors: [{ messageId: 'siteEnv' }] },
      { code: "const demo = process.env['SITE_LIFECYCLE'] === 'demo';", filename: at('src/lib/seo/demoSafety.ts'), errors: [{ messageId: 'siteEnv' }] },
    ],
  });
});

test('ALLOW page caching under /sr/ and /pk/; REFUSE revalidate or force-static on any other route', () => {
  ruleTester.run('hosting-boundaries', rule, {
    valid: [
      { code: 'export const revalidate = 300;', filename: at('src/app/sr/[site]/[v]/page.tsx') },
      { code: 'export const revalidate = 300;', filename: at('src/app/pk/[host]/page.tsx') },
      { code: "export const dynamic = 'force-dynamic';", filename: at('src/app/robots.txt/route.ts') },
      { code: 'const revalidate = 300;', filename: at('src/app/icon.tsx') },
      { code: 'export const revalidate = 300;', filename: at('src/lib/renderMode.ts') },
    ],
    invalid: [
      { code: 'export const revalidate = 300;', filename: at('src/app/icon.tsx'), errors: [{ messageId: 'pathCache' }] },
      { code: 'export const revalidate = 3600;', filename: at('src/app/feeds/schedule.ics/route.ts'), errors: [{ messageId: 'pathCache' }] },
      { code: "export const dynamic = 'force-static';", filename: at('src/app/robots.txt/route.ts'), errors: [{ messageId: 'pathCache' }] },
      { code: 'export const revalidate = 300;', filename: at('src/app/srx/page.tsx'), errors: [{ messageId: 'pathCache' }] },
    ],
  });
});

test('ALLOW the public-path hook and other navigation imports; REFUSE a bare usePathname anywhere else, aliased too', () => {
  ruleTester.run('hosting-boundaries', rule, {
    valid: [
      { code: "import { usePathname } from 'next/navigation';", filename: at('src/hooks/usePublicPathname.ts') },
      { code: "import { useRouter, notFound } from 'next/navigation';", filename: at('src/components/Navigation/NavbarChrome.tsx') },
      { code: "import { usePublicPathname } from '@/hooks/usePublicPathname';", filename: at('src/components/SiteBeacon/index.tsx') },
    ],
    invalid: [
      { code: "import { usePathname } from 'next/navigation';", filename: at('src/components/SiteBeacon/index.tsx'), errors: [{ messageId: 'barePathname' }] },
      { code: "import { usePathname as p } from 'next/navigation';", filename: at('src/components/NewThing.tsx'), errors: [{ messageId: 'barePathname' }] },
    ],
  });
});

test('TPL-FORCED-500 ALLOW the forced 500 module reading its file variable; REFUSE any other reader, dot or bracket, the fixed site module too', () => {
  ruleTester.run('hosting-boundaries', rule, {
    valid: [
      { code: 'const file = process.env.VIVREAL_TEST_FORCE_500_FILE;', filename: at('src/lib/hosting/forced500.ts') },
      { code: "const file = process.env['VIVREAL_TEST_FORCE_500_FILE'];", filename: at('src/lib/hosting/forced500.ts') },
      { code: 'const file = env.VIVREAL_TEST_FORCE_500_FILE;', filename: at('src/middleware.ts') },
    ],
    invalid: [
      { code: 'const file = process.env.VIVREAL_TEST_FORCE_500_FILE;', filename: at('src/middleware.ts'), errors: [{ messageId: 'forced500Env' }] },
      { code: "const file = process.env['VIVREAL_TEST_FORCE_500_FILE'];", filename: at('src/lib/hosting/gate.ts'), errors: [{ messageId: 'forced500Env' }] },
      { code: 'const file = process.env.VIVREAL_TEST_FORCE_500_FILE;', filename: at('src/lib/hosting/fixedSite.ts'), errors: [{ messageId: 'forced500Env' }] },
      { code: 'const file = process.env.VIVREAL_TEST_FORCE_500_FILE;', filename: at('src/lib/hosting/forced500Helper.ts'), errors: [{ messageId: 'forced500Env' }] },
    ],
  });
});

test('TPL-FORCED-500 REFUSE through the real config: a new reader of the forced 500 file variable under src/ fails lint; forced500.ts passes', async () => {
  const eslint = new ESLint({ cwd: ROOT });
  const [bad] = await eslint.lintText('export const file = process.env.VIVREAL_TEST_FORCE_500_FILE;\n', { filePath: at('src/app/api/newRoute/route.ts') });
  assert.ok(bad.messages.some((m) => m.ruleId === 'hosting/hosting-boundaries' && /forced500/.test(m.message)), 'the config reports the new reader');
  const [good] = await eslint.lintText('export const file = process.env.VIVREAL_TEST_FORCE_500_FILE;\n', { filePath: at('src/lib/hosting/forced500.ts') });
  assert.equal(good.messages.filter((m) => m.ruleId === 'hosting/hosting-boundaries').length, 0);
});

test('REFUSE through the real config: a new process.env.SITE_ID read under src/ fails lint; the fixed module passes', async () => {
  const eslint = new ESLint({ cwd: ROOT });
  const [bad] = await eslint.lintText('export const id = process.env.SITE_ID;\n', { filePath: at('src/lib/newReader.ts') });
  assert.ok(bad.messages.some((m) => m.ruleId === 'hosting/hosting-boundaries'), 'the config loads the rule for src/');
  const [good] = await eslint.lintText('export const id = process.env.SITE_ID;\n', { filePath: at('src/lib/hosting/fixedSite.ts') });
  assert.equal(good.messages.filter((m) => m.ruleId === 'hosting/hosting-boundaries').length, 0);
  const [icon] = await eslint.lintText('export const revalidate = 300;\n', { filePath: at('src/app/icon.tsx') });
  assert.ok(icon.messages.some((m) => m.ruleId === 'hosting/hosting-boundaries'), 'restoring revalidate on a root route fails lint');
});
