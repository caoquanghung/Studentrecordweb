import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function transpile(path) {
  return ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

function load(path, context = {}, dependencies = {}) {
  const exported = { exports: {} };
  vm.runInNewContext(transpile(path), {
    module: exported,
    exports: exported.exports,
    URLSearchParams,
    Error,
    Number,
    Set,
    Math,
    TextEncoder,
    Date,
    ...context,
    require(name) {
      if (name in dependencies) return dependencies[name];
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  return exported.exports;
}

const loadConfig = (environment) => load('../../src/lib/study/config.ts', { process: { env: environment } }, { 'server-only': {} });

const devHost = 'ep-dev-branch-123.ap-southeast-1.aws.neon.tech';
const devUrl = `postgresql://user:secret@${devHost}/neondb?sslmode=require`;

test('dev mode is off unless explicitly enabled', () => {
  const config = loadConfig({ NODE_ENV: 'development' }).getStudyConfig();
  assert.equal(config.devMode, false);
  assert.deepEqual(JSON.parse(JSON.stringify(loadConfig({ NODE_ENV: 'development' }).devPolicyFields(config, 'admin'))), {});
});

test('dev mode fails closed in production builds and Vercel Production', () => {
  for (const environment of [
    { NODE_ENV: 'production', STUDY_ASSIGNMENT_MODE: 'configured', STUDENTWEB_DEV_MODE: 'true' },
    { NODE_ENV: 'development', VERCEL_ENV: 'production', STUDENTWEB_DEV_MODE: 'true' },
  ]) {
    assert.throws(() => loadConfig(environment).getStudyConfig(), /must not be enabled in production/);
  }
});

test('dev mode with a database requires the isolated branch host to be confirmed', () => {
  const base = { NODE_ENV: 'development', STUDENTWEB_DEV_MODE: 'true', DATABASE_URL: devUrl };
  assert.throws(() => loadConfig(base).getStudyConfig(), /STUDENTWEB_DEV_DATABASE_HOST/);
  assert.throws(
    () => loadConfig({ ...base, STUDENTWEB_DEV_DATABASE_HOST: 'ep-production.neon.tech' }).getStudyConfig(),
    /STUDENTWEB_DEV_DATABASE_HOST/,
  );
  const configModule = loadConfig({ ...base, STUDENTWEB_DEV_DATABASE_HOST: devHost.toUpperCase() });
  const config = configModule.getStudyConfig();
  assert.equal(config.devMode, true);
  const fields = configModule.devPolicyFields(config, 'student');
  assert.equal(fields.devMode, true);
  assert.equal(fields.minimumPlaybackRatio, config.minimumPlaybackRatio);
});

test('dev mode without a database (demo store) needs no host confirmation', () => {
  assert.equal(loadConfig({ NODE_ENV: 'development', STUDENTWEB_DEV_MODE: 'true' }).getStudyConfig().devMode, true);
});

test('reads the host of common connection strings', () => {
  const { databaseHost } = loadConfig({});
  assert.equal(databaseHost(devUrl), devHost);
  assert.equal(databaseHost('postgres://localhost:5432/db'), 'localhost');
  assert.equal(databaseHost('not a url'), null);
});

const devMode = load('../../src/lib/study/dev-mode.ts');

test('parses bypass lists and ignores unknown rules', () => {
  assert.equal(devMode.parseDevBypass(null), null);
  assert.equal(devMode.parseDevBypass('all').size, devMode.DEV_RULES.length);
  assert.equal(devMode.parseDevBypass('none').size, 0);
  assert.deepEqual([...devMode.parseDevBypass('window-blurred, bogus,page-hidden')], ['window-blurred', 'page-hidden']);
});

test('server-safe rate respects both the playback ratio and the coverage gap', () => {
  assert.equal(devMode.maxServerSafeRate(0.9, 5), 1 / 0.9);
  assert.equal(devMode.maxServerSafeRate(0.05, 5), 20);
  assert.equal(devMode.maxServerSafeRate(0.01, 2), 8);
  assert.equal(devMode.maxServerSafeRate(undefined, undefined), 1);
});

class StudyError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const validation = load('../../src/lib/study/validation.ts', {}, {
  '@/lib/study/errors': {
    StudyError,
    requireObject: (value) => value,
    requireUuid: (value) => value,
  },
  '@/lib/study/invitation-links': { isWellFormedInvitationToken: () => true },
  '@/lib/study/counterbalance': { MIN_DESIGN_VIDEOS: 2, MAX_DESIGN_VIDEOS: 5, MAX_EXPECTED_PARTICIPANTS: 100_000 },
  '@/lib/study/media-source': { isDriveFileId: () => true },
});

test('sample answers pass the server form validation', () => {
  assert.equal(validation.preStudyAnswers({ ...devMode.DEV_PRE_STUDY_ANSWERS }).age, 21);
  assert.equal(validation.postStudyAnswers({ ...devMode.DEV_POST_STUDY_ANSWERS }).pace, 'about-right');
  assert.equal(devMode.devTiming({ openedAtMs: 1 }).devAutofill, true);
});

test('seek to end leaves the last second to play and never seeks backwards', () => {
  assert.equal(devMode.devSeekEndTarget(10, 600), 599);
  assert.equal(devMode.devSeekEndTarget(599.5, 600), null);
  assert.equal(devMode.devSeekEndTarget(0, 0.5), null);
  assert.equal(devMode.devSeekEndTarget(0, Number.NaN), null);
});

test('a skip passes coverage only within the configured gap', () => {
  assert.equal(devMode.seekPassesCoverage(0, 4, 5), true);
  assert.equal(devMode.seekPassesCoverage(10, 599, 5), false);
  assert.equal(devMode.seekPassesCoverage(10, 599, 100000), true);
  assert.equal(devMode.seekPassesCoverage(0, 6), false);
});

test('admin dev mode reaches admins only and is allowed in production', () => {
  const production = { NODE_ENV: 'production', STUDY_ASSIGNMENT_MODE: 'configured', VERCEL_ENV: 'production' };
  const on = loadConfig({ ...production, STUDENTWEB_ADMIN_DEV_MODE: 'true' });
  const config = on.getStudyConfig();
  assert.equal(config.devMode, false);
  assert.equal(config.adminDevMode, true);
  assert.equal(on.devModeFor(config, 'admin'), true);
  assert.equal(on.devModeFor(config, 'student'), false);
  assert.equal(on.devPolicyFields(config, 'admin').devMode, true);
  assert.deepEqual(JSON.parse(JSON.stringify(on.devPolicyFields(config, 'student'))), {});

  const off = loadConfig(production);
  assert.equal(off.devModeFor(off.getStudyConfig(), 'admin'), false);
  // The everyone-mode flag still fails closed in production, even with the admin flag set.
  assert.throws(
    () => loadConfig({ ...production, STUDENTWEB_ADMIN_DEV_MODE: 'true', STUDENTWEB_DEV_MODE: 'true' }).getStudyConfig(),
    /must not be enabled in production/,
  );
});

test('debug-mode flags tolerate dashboard formatting but nothing else', () => {
  const production = { NODE_ENV: 'production', STUDY_ASSIGNMENT_MODE: 'configured', VERCEL_ENV: 'production' };
  for (const value of ['true', ' true ', 'TRUE', '"true"', "'True'", '1', 'true\n']) {
    assert.equal(loadConfig({ ...production, STUDENTWEB_ADMIN_DEV_MODE: value }).getStudyConfig().adminDevMode, true, JSON.stringify(value));
  }
  for (const value of ['', 'false', '0', 'yes', 'on', 'tru']) {
    assert.equal(loadConfig({ ...production, STUDENTWEB_ADMIN_DEV_MODE: value }).getStudyConfig().adminDevMode, false, JSON.stringify(value));
  }
  // The everyone-mode flag is parsed the same way, so a formatted value is still refused in production.
  assert.throws(() => loadConfig({ ...production, STUDENTWEB_DEV_MODE: ' TRUE ' }).getStudyConfig(), /must not be enabled in production/);
});

test('only dev-mode users choose a perspective; the participant perspective never bypasses', () => {
  assert.equal(devMode.resolvePerspective(false, 'developer'), null, 'a participant asking for developer is ignored');
  assert.equal(devMode.resolvePerspective(true, 'developer'), 'developer');
  assert.equal(devMode.resolvePerspective(true, 'participant'), 'participant');
  assert.equal(devMode.resolvePerspective(true, null), 'participant', 'no choice means the real rules');

  const all = devMode.parseDevBypass('all');
  assert.equal(devMode.bypassAllowed('participant', all, 'window-blurred'), false);
  assert.equal(devMode.bypassAllowed(null, all, 'window-blurred'), false);
  assert.equal(devMode.bypassAllowed('developer', all, 'window-blurred'), true);
  assert.equal(devMode.bypassAllowed('developer', devMode.parseDevBypass('page-hidden'), 'window-blurred'), false);
  assert.equal(devMode.isDevPerspective('developer'), true);
  assert.equal(devMode.isDevPerspective('admin'), false);
});

test('the Start request validates the perspective field', () => {
  assert.equal(validation.testPerspective(undefined), null);
  assert.equal(validation.testPerspective('developer'), 'developer');
  assert.throws(() => validation.testPerspective('god-mode'), (cause) => cause.code === 'INVALID_TEST_PERSPECTIVE');
});
