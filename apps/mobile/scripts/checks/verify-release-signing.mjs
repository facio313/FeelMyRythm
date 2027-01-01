import { deepEqual, equal, notEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';

const work = mkdtempSync(join(tmpdir(), 'fmr-signing-'));
const scripts = resolve(import.meta.dirname, '..');
const password = randomBytes(24).toString('hex');
// Never use a developer or CI signing identity. Only the temporary key store is visible.
const env = {
  PATH: process.env.PATH,
  JAVA_HOME: process.env.JAVA_HOME,
  FMR_ANDROID_KEYSTORE_PATH: join(work, 'test.p12'),
  FMR_ANDROID_KEYSTORE_PASSWORD: password,
  FMR_ANDROID_KEY_PASSWORD: password,
  FMR_ANDROID_KEY_ALIAS: 'upload',
  FMR_IOS_DEVELOPMENT_TEAM: 'AABBCCDDEE',
  PORTFOLIO_BRANCH: 'dev',
};

function run(command, args, success = true, variables = env) {
  const result = spawnSync(command, args, { cwd: work, env: variables, timeout: 30_000 });
  if (result.error || result.signal || result.status === null)
    throw new Error('Could not run the signing test command ' + command);
  if (success) equal(result.status, 0, 'Expected approval for ' + command);
  else notEqual(result.status, 0, 'Expected rejection for ' + command);
  return result.stdout;
}

function certificate(alias) {
  const options = [
    '-alias',
    alias,
    '-keystore',
    env.FMR_ANDROID_KEYSTORE_PATH,
    '-storepass:env',
    'FMR_ANDROID_KEYSTORE_PASSWORD',
  ];
  run('keytool', [
    '-genkeypair',
    ...options,
    '-keyalg',
    'EC',
    '-groupname',
    'secp256r1',
    '-dname',
    'CN=Temporary local fixture',
    '-validity',
    '1',
  ]);
  return new X509Certificate(run('keytool', ['-exportcert', ...options])).fingerprint256;
}

try {
  const upload = certificate('upload');
  const installed = certificate('installed');
  notEqual(upload, installed);
  env.FMR_ANDROID_CERT_SHA256 = upload;
  env.FMR_ANDROID_APP_CERT_SHA256 = installed;

  const verifier = join(scripts, 'VerifyReleaseSignature.java');
  const wrapper = join(scripts, 'verify-android-signing.mjs');
  run('javac', ['--release', '17', '-d', work, verifier]);
  for (const [variables, success] of [
    [env, true],
    [{ ...env, FMR_ANDROID_CERT_SHA256: installed }, false],
    [{ ...env, FMR_ANDROID_CERT_SHA256: '' }, false],
    [{ ...env, FMR_ANDROID_KEY_PASSWORD: 'invalid' }, false],
  ]) {
    run('java', ['VerifyReleaseSignature', 'store'], success, variables);
    run(process.execPath, [wrapper], success, variables);
  }

  const payload = join(work, 'contents');
  const manifest = join(payload, 'base', 'manifest', 'AndroidManifest.xml');
  mkdirSync(join(payload, 'base', 'manifest'), { recursive: true });
  writeFileSync(manifest, 'test manifest');
  writeFileSync(join(payload, 'BundleConfig.pb'), 'test configuration');
  const bundle = join(work, 'sample.aab');
  const verify = ['VerifyReleaseSignature', 'bundle', bundle];
  run('jar', ['--create', '--file', bundle, '-C', payload, '.']);
  run('java', verify, false);
  run('jarsigner', [
    '-keystore',
    env.FMR_ANDROID_KEYSTORE_PATH,
    '-storepass:env',
    'FMR_ANDROID_KEYSTORE_PASSWORD',
    bundle,
    env.FMR_ANDROID_KEY_ALIAS,
  ]);
  run('java', verify);
  run('java', verify, false, { ...env, FMR_ANDROID_CERT_SHA256: installed });
  const signed = readFileSync(bundle);
  writeFileSync(join(payload, 'extra'), 'unsigned');
  run('jar', ['--update', '--file', bundle, '-C', payload, 'extra']);
  run('java', verify, false);
  writeFileSync(bundle, signed);
  writeFileSync(manifest, 'modified');
  run('jar', ['--update', '--file', bundle, '-C', payload, 'base/manifest/AndroidManifest.xml']);
  run('java', verify, false);

  const output = join(work, 'association');
  const generate = [join(scripts, 'association-files.mjs'), '--output-dir', output];
  run(process.execPath, generate, false, { ...env, FMR_ANDROID_APP_CERT_SHA256: '' });
  run(process.execPath, generate);
  const links = JSON.parse(readFileSync(join(output, 'assetlinks.json'), 'utf8'));
  deepEqual(links[0].target.sha256_cert_fingerprints, [installed]);
  equal(links[0].target.package_name, 'work.bonifacio.feelmyrythm.dev');
  process.stdout.write(
    'Verified temporary Android signing keys, bundle entries and independent app-link identity.\n',
  );
} finally {
  rmSync(work, { recursive: true });
}
