// What goes out with a release: latest.json, which every installed app looks at to find a newer
// version (app/src/lib/update.ts), and the text of the release page. The points under "What's new"
// come from CHANGELOG.md, the version from app/app.json.
//
//   node scripts/release.mjs check
//       before a long build: is there something new to say, and is the version code higher than
//       the one that is out?
//   node scripts/release.mjs make <apk> <address of the apk> <folder>
//       writes latest.json and notes.md
//
// Both compare with the feed that is out (extra.updatesUrl in app.json); `--last <file>` takes a
// file instead, `--last none` nothing.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { expo } = JSON.parse(readFileSync(join(root, 'app/app.json'), 'utf8'));
const version = expo.version;
const code = expo.android.versionCode;

/** Android's oldest version that this app runs on (minSdkVersion of the build). */
const MIN_SDK = 24;

function stop(why) {
  console.error(why);
  process.exit(1);
}

/** The points of this version in CHANGELOG.md. */
function news() {
  const text = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const section = text.split(/^## /m).find((s) => s.split('\n')[0].trim() === version);
  const points = (section ?? '').split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim());
  if (!points.length) stop(`CHANGELOG.md says nothing about ${version}. Add "## ${version}" with a few points.`);
  if (points.length > 12) stop(`CHANGELOG.md has ${points.length} points for ${version}. The app shows 12.`);
  return points;
}

/** The feed that is out, or null before the first one. */
async function last(option) {
  if (option === 'none') return null;
  if (option) return JSON.parse(readFileSync(option, 'utf8'));
  const answer = await fetch(expo.extra.updatesUrl, { cache: 'no-store' });
  if (answer.status === 404) return null;
  if (!answer.ok) stop(`${expo.extra.updatesUrl} answers ${answer.status}`);
  return answer.json();
}

const args = process.argv.slice(2);
const at = args.indexOf('--last');
const out = await last(at < 0 ? undefined : args.splice(at, 2)[1]);
// A phone takes the higher code for the newer version, whatever the name says.
if (out && out.code >= code) stop(`Version code ${code} is not higher than ${out.code} (${out.version}), which is out. Raise android.versionCode in app/app.json.`);

const [what, apk, url, folder] = args;
if (what === 'check') {
  console.log(`${version} (${code}), ${news().length} points${out ? `, after ${out.version} (${out.code})` : ', the first with a feed'}`);
} else if (what === 'make' && folder) {
  const file = readFileSync(apk);
  const feed = { code, version, url, size: file.length, sha256: createHash('sha256').update(file).digest('hex'), min_sdk: MIN_SDK, news: news() };
  writeFileSync(join(folder, 'latest.json'), JSON.stringify(feed, null, 2) + '\n');
  writeFileSync(join(folder, 'notes.md'), `${notes(feed)}\n`);
  console.log(JSON.stringify({ ...feed, news: feed.news.length }));
} else {
  stop('Use: node scripts/release.mjs check | make <apk> <address of the apk> <folder>');
}

function notes(feed) {
  return `**[Download DeepWork ${feed.version}](${feed.url})** for Android 7 and newer.

1. Open the file on your phone. If Android asks, allow installs from this source.
2. An older DeepWork is replaced; you don't have to remove it.
3. Open DeepWork and go through Settings › Phone setup once, so that reminders and calls come on time.

From version 2 on, DeepWork finds the next version by itself.

### What's new

${feed.news.map((n) => `- ${n}`).join('\n')}

<sub>Version code ${feed.code}, SHA-256 \`${feed.sha256}\`</sub>`;
}
