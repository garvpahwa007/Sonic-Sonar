// SonicSonar Vercel build bootstrap.
// Programmatic Vercel deployments carry only this bootstrap file inline; the full
// Next.js source archive (pinned by SHA-256) is fetched from Google Drive and
// extracted into the build working directory before `npm install` runs.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

const SRC_URL =
  process.env.SONICSONAR_SRC_URL ||
  'https://drive.google.com/uc?export=download&id=1vtn34IWCrEJ6ZbpWuIphxOu_yPf0Lrp7';
const SRC_SHA256 =
  '676facf1051853879fbbebb5141bb41247cda2ad9b080b1cb8ba9142e0e143bb';

function main() {
  if (
    existsSync('src/app/page.tsx') &&
    existsSync('src/lib/sonicsonar/audio-engine.ts')
  ) {
    console.log('[sonicsonar-bootstrap] Full source already present - skipping archive fetch.');
    return;
  }

  console.log('[sonicsonar-bootstrap] Fetching SonicSonar source archive...');
  execSync(
    'curl -LfsS --retry 4 --retry-delay 2 "' + SRC_URL + '" -o /tmp/sonicsonar-src.tar.gz',
    { stdio: 'inherit' }
  );

  const digest = createHash('sha256')
    .update(readFileSync('/tmp/sonicsonar-src.tar.gz'))
    .digest('hex');
  if (digest !== SRC_SHA256) {
    throw new Error('[sonicsonar-bootstrap] SHA-256 mismatch: got ' + digest);
  }

  execSync('tar -xzf /tmp/sonicsonar-src.tar.gz', { stdio: 'inherit' });
  console.log('[sonicsonar-bootstrap] Source extracted + verified:', digest.slice(0, 16));
}

main();
