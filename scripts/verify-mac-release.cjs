// Run ONLY after electron-builder --publish never on a native Mac.
// Validates the actual DMG and ZIP, not merely the unpacked build directory.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { validateMacCredentials } = require('./mac-release-preflight.cjs');

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 1_800_000 });
  // Never include command arguments: notarytool receives credentials.
  if (result.error || result.status !== 0) throw new Error(`Mac validation failed: ${command} rejected the artifact. See the native validation step; no Mac assets were published.`);
  return `${result.stdout || ''}${result.stderr || ''}`;
}
function assertTrustedSignature(detail, team) {
  if (!detail.includes('Authority=Developer ID Application:') ||
      !detail.includes(`TeamIdentifier=${team}\n`) ||
      !/flags=.*\bruntime\b/.test(detail) || /Signature=adhoc/.test(detail)) {
    throw new Error('Mac validation failed: expected a hardened Developer ID Application signature from the configured Apple team.');
  }
}
function digest(file, algorithm = 'sha512', encoding = 'base64') {
  return createHash(algorithm).update(fs.readFileSync(file)).digest(encoding);
}
function verifyUpdateMetadata(metadata, version, dir) {
  if (metadata.version !== version || !Array.isArray(metadata.files) || metadata.files.length !== 2) {
    throw new Error('Mac validation failed: missing or mismatched updater metadata.');
  }
  for (const ext of ['dmg', 'zip']) {
    const entry = metadata.files.find(f => f.url === `Editing-Machine-Sync-${version}-arm64.${ext}`);
    if (!entry || entry.size !== fs.statSync(path.join(dir, entry.url)).size ||
        entry.sha512 !== digest(path.join(dir, entry.url))) {
      throw new Error(`Mac validation failed: ${ext} checksum, size or architecture does not match updater metadata.`);
    }
  }
}
function notarizeDiskImage(dmg, env, execute = run) {
  const submitted = JSON.parse(execute('xcrun', ['notarytool', 'submit', dmg, '--wait',
    '--apple-id', env.APPLE_ID, '--password', env.APPLE_APP_SPECIFIC_PASSWORD,
    '--team-id', env.APPLE_TEAM_ID, '--output-format', 'json']));
  if (submitted.status !== 'Accepted' || !submitted.id) {
    throw new Error('Mac validation failed: Apple did not accept the disk image for notarisation.');
  }
  execute('xcrun', ['stapler', 'staple', dmg]);
  execute('xcrun', ['stapler', 'validate', dmg]);
  execute('hdiutil', ['verify', dmg]);
  execute('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=4', dmg]);
  return submitted.id;
}
function verifyApp(app, version, team) {
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  assertTrustedSignature(run('codesign', ['--display', '--verbose=4', app]), team);
  run('xcrun', ['stapler', 'validate', app]);
  run('spctl', ['--assess', '--type', 'execute', '--verbose=4', app]);
  const plist = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents/Info.plist')]));
  if (plist.CFBundleIdentifier !== 'com.editingmachine.desktop' || plist.CFBundleShortVersionString !== version) {
    throw new Error('Mac validation failed: app bundle identity/version mismatch.');
  }
  const architectures = run('lipo', ['-archs', path.join(app, 'Contents/MacOS', plist.CFBundleExecutable)]).trim();
  if (architectures !== 'arm64') throw new Error('Mac validation failed: expected Apple Silicon arm64 executable.');
  const resources = path.join(app, 'Contents/Resources');
  const asar = require('@electron/asar');
  const archive = path.join(resources, 'app.asar');
  // Check actual shipped source and renderer bytes, including runtime helpers.
  // electron-builder intentionally strips devDependencies/scripts from this
  // manifest, so compare runtime identity rather than its original JSON bytes.
  const manifest = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'));
  if (manifest.version !== version || manifest.main !== 'src/main/index.js') {
    throw new Error('Mac validation failed: packaged runtime manifest mismatch.');
  }
  for (const file of ['src/main/index.js', 'src/daemon/sync-engine.js',
    'src/preload/index.js', 'src/renderer/dist/index.html']) {
    const packed = asar.extractFile(archive, file);
    if (!packed.equals(fs.readFileSync(file))) throw new Error(`Mac validation failed: packaged ${file} differs from built source.`);
  }
  const names = asar.listPackage(archive);
  if (!names.some(name => name.startsWith('/src/shared/'))) throw new Error('Mac validation failed: shared runtime helpers missing.');
  for (const file of fs.readdirSync('assets').filter(name => /\.(png|ico|icns)$/.test(name))) {
    if (!fs.readFileSync(path.join(resources, 'assets', file)).equals(fs.readFileSync(path.join('assets', file)))) {
      throw new Error(`Mac validation failed: runtime asset ${file} differs.`);
    }
  }
  return digest(archive);
}
function main() {
  validateMacCredentials();
  const yaml = require('js-yaml');
  const { version } = require('../package.json');
  const dir = path.resolve('build');
  const metadataPath = path.join(dir, 'latest-mac.yml');
  const metadata = yaml.load(fs.readFileSync(metadataPath, 'utf8'));
  verifyUpdateMetadata(metadata, version, dir);
  const dmg = path.join(dir, `Editing-Machine-Sync-${version}-arm64.dmg`);
  const zip = path.join(dir, `Editing-Machine-Sync-${version}-arm64.zip`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'em-mac-validation-'));
  const mount = path.join(temp, 'volume');
  let mounted = false;
  try {
    const extracted = path.join(temp, 'zip');
    run('ditto', ['-x', '-k', zip, extracted]);
    const appName = 'Editing Machine Sync.app';
    const zipHash = verifyApp(path.join(extracted, appName), version, process.env.APPLE_TEAM_ID);
    run('hdiutil', ['verify', dmg]);
    // electron-builder notarises/staples the app. The outer DMG needs its OWN
    // ticket for offline distribution; ZIP cannot be stapled (its app is).
    const notarisationId = notarizeDiskImage(dmg, process.env);
    fs.mkdirSync(mount);
    run('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, dmg]);
    mounted = true;
    if (verifyApp(path.join(mount, appName), version, process.env.APPLE_TEAM_ID) !== zipHash) {
      throw new Error('Mac validation failed: ZIP and DMG ship different runtimes.');
    }
    // Stapling changes DMG bytes. Refresh only its checksum; ZIP remains exactly
    // as produced by the builder. Discard its now-stale optional blockmap.
    const entry = metadata.files.find(f => f.url.endsWith('.dmg'));
    entry.sha512 = digest(dmg);
    entry.size = fs.statSync(dmg).size;
    delete entry.blockMapSize;
    fs.rmSync(`${dmg}.blockmap`, { force: true });
    const primary = metadata.files.find(f => f.url === metadata.path);
    if (!primary) throw new Error('Mac validation failed: updater primary asset missing.');
    metadata.sha512 = primary.sha512;
    fs.writeFileSync(metadataPath, yaml.dump(metadata));
    verifyUpdateMetadata(metadata, version, dir);
    const artifacts = [dmg, zip, `${zip}.blockmap`, metadataPath];
    for (const file of artifacts) {
      if (!fs.statSync(file).size) throw new Error('Mac validation failed: empty release artifact.');
    }
    fs.writeFileSync(path.join(dir, 'SHA256SUMS-mac.txt'), artifacts.map(file =>
      `${digest(file, 'sha256', 'hex')}  ${path.basename(file)}\n`).join(''));
    fs.writeFileSync(path.join(dir, 'mac-release-validation.json'), JSON.stringify({
      version, architecture: 'arm64', developerIdSignature: true, hardenedRuntime: true,
      appTicket: true, dmgTicket: true, gatekeeper: true, packagedRuntimeParity: true,
      notarisationId, cleanMacInstallVerified: false,
    }, null, 2) + '\n');
    console.log('Mac DMG/ZIP signatures, tickets, Gatekeeper, runtime and checksums verified. Clean-Mac installation remains a separate check.');
  } finally {
    // A detach failure must fail the job rather than leaving a misleading pass.
    if (mounted) run('hdiutil', ['detach', mount]);
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
module.exports = { assertTrustedSignature, verifyUpdateMetadata, verifyApp, notarizeDiskImage };
if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
