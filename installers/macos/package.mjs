// Puts the built helper in an installer package. With the MACOS_* variables it is signed with a Developer ID and
// notarized; without them it opens only on the Mac that built it. Run it after `pnpm run macos`.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HELPER_ID } from '../../packages/bridge-protocol/index.ts';

const here = import.meta.dirname;
const packages = resolve(here, '../../packages');
const dist = join(packages, 'dist');
const { version } = JSON.parse(readFileSync(join(packages, 'package.json'), 'utf8'));
const run = (command, ...args) => execFileSync(command, args, { stdio: 'inherit' });

const names = [
  'MACOS_APPLICATION',
  'MACOS_INSTALLER',
  'MACOS_NOTARY_KEY',
  'MACOS_NOTARY_KEY_ID',
  'MACOS_NOTARY_ISSUER',
];
const [application, installer, key, keyId, issuer] = names.map(name => process.env[name]);
const signed = names.some(name => process.env[name]);
const missing = names.filter(name => !process.env[name]);
if (signed && missing.length) throw new Error('A signed package also needs ' + missing.join(', '));

const stage = join(dist, 'pkg');
// Also the key of its translations: a language without one shows this.
const title = `TabSprite Helper ${version}`;
const scripts = join(stage, 'scripts');
rmSync(stage, { recursive: true, force: true });
mkdirSync(scripts, { recursive: true });
const helper = join(scripts, 'tabsprite-helper');
copyFileSync(join(dist, 'tabsprite-helper'), helper);
copyFileSync(join(here, 'postinstall'), join(scripts, 'postinstall'));
const notices = [
  ['Node.js', join(dist, 'NODE_LICENSE')],
  ['zod', join(packages, 'node_modules/zod/LICENSE')],
  ['TabSprite', resolve(here, '../../LICENSE')],
  ['TabSprite notice', resolve(here, '../../NOTICE')],
];
writeFileSync(
  join(scripts, 'THIRD_PARTY_LICENSES.txt'),
  notices.map(([name, file]) => `===== ${name} =====\n\n${readFileSync(file, 'utf8').trim()}\n`).join('\n'),
);
if (signed) {
  const entitlements = join(here, 'entitlements.plist');
  run(
    '/usr/bin/codesign',
    ...['--force', '--timestamp', '--options', 'runtime', '--identifier', HELPER_ID],
    ...['--entitlements', entitlements, '--sign', application, helper],
  );
}
run('/usr/bin/codesign', '--verify', '--strict', helper);

// No payload: the helper's own installer puts it in place, with its checks. macOS keeps no receipt of it.
const component = join(stage, 'helper.pkg');
run(
  '/usr/bin/pkgbuild',
  ...['--nopayload', '--scripts', scripts, '--identifier', HELPER_ID, '--version', version, component],
);
writeFileSync(
  join(stage, 'distribution.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>${title}</title>
  <background file="logo.png" alignment="bottomleft" scaling="none" mime-type="image/png" />
  <background-darkAqua file="logo.png" alignment="bottomleft" scaling="none" mime-type="image/png" />
  <welcome file="welcome.html" />
  <conclusion file="conclusion.html" />
  <options customize="never" require-scripts="false" hostArchitectures="arm64" />
  <domains enable_anywhere="false" enable_currentUserHome="true" enable_localSystem="false" />
  <volume-check><allowed-os-versions><os-version min="13.5" /></allowed-os-versions></volume-check>
  <choices-outline><line choice="helper" /></choices-outline>
  <choice id="helper" title="TabSprite Helper"><pkg-ref id="${HELPER_ID}" /></choice>
  <pkg-ref id="${HELPER_ID}" version="${version}">helper.pkg</pkg-ref>
</installer-gui-script>
`,
);
const resources = join(stage, 'resources');
cpSync(join(here, 'resources'), resources, { recursive: true });
for (const [language, name] of [
  ['en', 'TabSprite Helper'],
  ['zh-Hans', 'TabSprite 助手'],
  ['zh-Hant', 'TabSprite 助手'],
]) {
  const strings = `"${title}" = "${name} ${version}";\n`;
  writeFileSync(join(resources, `${language}.lproj`, 'Localizable.strings'), strings);
  const welcome = join(resources, `${language}.lproj`, 'welcome.html');
  writeFileSync(welcome, readFileSync(welcome, 'utf8').replace('{{version}}', version));
}
const output = join(dist, 'TabSprite-Helper-macOS.pkg');
rmSync(output, { force: true });
run(
  '/usr/bin/productbuild',
  ...['--distribution', join(stage, 'distribution.xml'), '--package-path', stage, '--resources', resources],
  ...(signed ? ['--sign', installer, '--timestamp'] : []),
  output,
);
if (signed) {
  const credentials = ['--key', key, '--key-id', keyId, '--issuer', issuer];
  // notarytool exits 0 for a refused package too, so read the verdict.
  const args = [
    'notarytool',
    'submit',
    output,
    ...credentials,
    '--wait',
    '--timeout',
    '30m',
    '--output-format',
    'json',
  ];
  const verdict = JSON.parse(execFileSync('/usr/bin/xcrun', args, { encoding: 'utf8' }));
  if (verdict.status !== 'Accepted') {
    run('/usr/bin/xcrun', 'notarytool', 'log', verdict.id, ...credentials);
    throw new Error('Notarization: ' + verdict.status);
  }
  run('/usr/bin/xcrun', 'stapler', 'staple', output);
  run('/usr/sbin/spctl', '--assess', '--type', 'install', '--verbose=2', output);
}
rmSync(stage, { recursive: true });
console.log((signed ? 'Signed and notarized ' : 'UNSIGNED, for this Mac only: ') + output);
