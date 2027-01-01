import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';

const verifier = fileURLToPath(new URL('./VerifyReleaseSignature.java', import.meta.url));
const check = spawnSync('java', [verifier, 'store'], { stdio: 'inherit' });
if (check.error || check.status !== 0)
  throw new Error('Could not verify the Android release signing identity.');
