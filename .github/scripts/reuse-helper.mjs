// Whether a release can take the helper's package from the last one, which saves a macOS runner:
//   node reuse-helper.mjs changed <tag>    prints true when the helper's version is not that of the tag's release, and
//                                          fails when only its code changed
//   node reuse-helper.mjs verify <package> fails unless our Developer ID signed the package
import { execFileSync } from 'node:child_process';
import { X509Certificate, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const TEAM = '3VZPQ7BZWC';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
const json = (ref, path) => JSON.parse(git('show', `${ref}:${path}`));

/** The files the package is made of. The texts are compared apart: the helper shows only a few of the catalogues'. */
const SOURCES = ['packages', 'installers', ':!*.md', ':!*/__tests__/*'];
const texts = ref =>
  ['en', 'zh_CN', 'zh_TW'].map(language =>
    Object.entries(json(ref, `extension/src/ui/locales/${language}.json`))
      .filter(([key]) => key === 'chatgpt.return' || key.startsWith('chatgpt.setup.'))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

function changed(tag) {
  const version = ref => json(ref, 'packages/package.json').version;
  if (version(tag) !== version('HEAD')) return true;
  const files = git('diff', '--name-only', tag, 'HEAD', '--', ...SOURCES).trim();
  const same = JSON.stringify(texts(tag)) === JSON.stringify(texts('HEAD'));
  if (!files && same) return false;
  throw new Error(
    `The helper changed since ${tag} and is still ${version(tag)}. Raise version in packages/package.json, and tag ` +
      `the next version.\n${files || 'Its texts in extension/src/ui/locales'}`,
  );
}

/** A macOS package is a xar archive: a header, a compressed table of contents, and the signature over that table. */
function verifyPackage(path) {
  const data = readFileSync(path);
  if (data.toString('latin1', 0, 4) !== 'xar!') throw new Error('Not a package');
  const start = data.readUInt16BE(4);
  const heap = start + Number(data.readBigUInt64BE(8));
  const table = data.subarray(start, heap);
  const xml = inflateSync(table).toString();
  const [, hash] = /<checksum style="(sha1|sha256)">/i.exec(xml) ?? [];
  const [, signature] = /<signature style="RSA">([\s\S]*?)<\/signature>/.exec(xml) ?? [];
  if (!hash || !signature) throw new Error('The package is not signed');
  const number = name => Number(new RegExp(`<${name}>(\\d+)</${name}>`).exec(signature)[1]);
  const signed = data.subarray(heap + number('offset'), heap + number('offset') + number('size'));
  const certificate = new X509Certificate(
    Buffer.from(/<X509Certificate>([\s\S]*?)<\/X509Certificate>/.exec(signature)[1], 'base64'),
  );
  if (!certificate.subject.includes('Developer ID Installer: ') || !certificate.subject.includes(`OU=${TEAM}`))
    throw new Error('Someone else signed the package');
  if (!verify(hash.toLowerCase(), table, certificate.publicKey, signed)) throw new Error('The signature is not valid');
}

const [command, argument] = process.argv.slice(2);
try {
  if (command === 'changed') console.log(changed(argument));
  else if (command === 'verify') verifyPackage(argument);
  else throw new Error('Usage: reuse-helper.mjs changed <tag> | verify <package>');
} catch (error) {
  console.error(`::error::${error.message.replaceAll('\n', '%0A')}`);
  process.exitCode = 1;
}
