// Writes the licence texts of the packages bundled into the extension, for the release zip.
// Run in extension/ after pnpm install: pnpm licenses list --prod --json | node third-party-licenses.mjs > <file>
// It lists every production dependency, which may be a few more than the bundle holds.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Development dependencies whose own code or styles also end up in the build.
const BUNDLED_DEV = ['wxt', 'tailwindcss'];

const mit = holder => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const manifest = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));

function licenceText(dir) {
  const files = readdirSync(dir).filter(name => /^(licen[sc]e|copying|notice)([.-]|$)/i.test(name));
  if (files.length > 0) return files.map(name => readFileSync(join(dir, name), 'utf8').trim()).join('\n\n');
  // Some packages name their licence but leave the text out.
  const { name, license, author } = manifest(dir);
  if (license === 'Apache-2.0') return 'Licensed under the Apache License, Version 2.0. See the LICENSE file.';
  if (license === 'MIT') return mit((typeof author === 'string' ? author : author?.name) ?? `the ${name} authors`);
  throw new Error(`${name}: no licence text for ${license}`);
}

const listed = JSON.parse(readFileSync(0, 'utf8'));
const dirs = [
  ...Object.values(listed).flatMap(packages => packages.flatMap(p => p.paths)),
  ...BUNDLED_DEV.map(name => join('node_modules', name)),
];

const sections = new Map();
for (const dir of dirs) {
  // Optional packages for other platforms are listed but not installed.
  if (!existsSync(dir)) continue;
  const { name, version, license } = manifest(dir);
  sections.set(`${name} ${version}`, `${name} ${version} (${license})\n\n${licenceText(dir)}`);
}
if (sections.size <= BUNDLED_DEV.length) throw new Error('no production dependencies found; run pnpm install first');

const rule = `\n\n${'-'.repeat(80)}\n\n`;
const intro = 'TabSprite includes code from the packages below, under their own licences.';
const sorted = [...sections.keys()].sort().map(key => sections.get(key));
process.stdout.write([intro, ...sorted].join(rule) + '\n');
