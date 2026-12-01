// No dependencies: fail before npm ci, and again for manual electron-builder runs.
const REQUIRED = ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];

function validateMacCredentials(env = process.env, platform = process.platform) {
  if (platform !== 'darwin') throw new Error('Trusted Mac installers require a native macOS host.');
  const missing = REQUIRED.filter(key => !env[key]?.trim());
  if (missing.length) throw new Error(
    `Mac release blocked: missing ${missing.join(', ')}. Configure GitHub Actions repository secrets: ` +
    'a Developer ID Application certificate WITH its private key (.p12), its export password, ' +
    'and Apple notarisation credentials. Never send credentials in chat. No unsigned fallback is permitted.',
  );
  if (env.CSC_IDENTITY_AUTO_DISCOVERY === 'false' || env.CSC_NAME === '-') {
    throw new Error('Mac release blocked: signing discovery is disabled or ad-hoc signing was requested.');
  }
  if (!/^[A-Z0-9]{10}$/.test(env.APPLE_TEAM_ID)) {
    throw new Error('Mac release blocked: APPLE_TEAM_ID must be the ten-character Apple Developer team ID.');
  }
}

module.exports = async context => {
  if (context.electronPlatformName === 'darwin') validateMacCredentials();
};
module.exports.validateMacCredentials = validateMacCredentials;
if (require.main === module) {
  try {
    validateMacCredentials();
    const { version } = require('../package.json');
    if (process.env.GITHUB_REF?.startsWith('refs/tags/') &&
        process.env.GITHUB_REF !== `refs/tags/v${version}`) {
      throw new Error('Mac release blocked: tag and package version differ; create a fresh version, never replace a tag.');
    }
    console.log('Mac signing prerequisites present; native certificate and notarisation validation still required.');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
