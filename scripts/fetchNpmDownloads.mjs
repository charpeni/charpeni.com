/**
 * Regenerates src/data/npmDownloads.json: how many times the projects on the
 * desktop (src/data/projects.ts) were downloaded in the last 30 days. Run it
 * together with fetchGithubProfile.mjs, when the numbers feel stale:
 *
 *   node scripts/fetchNpmDownloads.mjs
 */
import { writeFileSync } from 'node:fs';

import { projects } from '../src/data/projects.ts';

const packages = projects.flatMap(({ npm }) =>
  npm?.showDownloads ? npm.name : [],
);
const monthly = Object.fromEntries(
  await Promise.all(
    packages.map(async (name) => {
      const response = await fetch(
        `https://api.npmjs.org/downloads/point/last-month/${name}`,
      );
      if (!response.ok) throw new Error(`${name} → ${response.status}`);
      const { downloads } = await response.json();
      if (!(downloads > 0)) throw new Error(`${name}: no downloads`);
      return [name, downloads];
    }),
  ),
);

const generatedAt = new Date().toISOString().slice(0, 10);
writeFileSync(
  new URL('../src/data/npmDownloads.json', import.meta.url),
  `${JSON.stringify({ generatedAt, monthly }, null, 2)}\n`,
);
console.log(monthly);
