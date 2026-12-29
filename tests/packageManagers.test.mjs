import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PACKAGE_MANAGERS,
  packageCommand,
} from '../src/utils/packageManagers.ts';

const commands = (...args) =>
  PACKAGE_MANAGERS.map((manager) => packageCommand(manager, ...args));

test('each package manager has its own command for each use', () => {
  assert.deepEqual(commands('dependency', 'a'), [
    'npm install a',
    'pnpm add a',
    'bun add a',
    'yarn add a',
  ]);
  assert.deepEqual(commands('devDependency', 'a'), [
    'npm install --save-dev a',
    'pnpm add --save-dev a',
    'bun add --dev a',
    'yarn add --dev a',
  ]);
  assert.deepEqual(commands('run', 'a', 'owner/name --open'), [
    'npx a owner/name --open',
    'pnpm dlx a owner/name --open',
    'bunx a owner/name --open',
    'yarn dlx a owner/name --open',
  ]);
});
