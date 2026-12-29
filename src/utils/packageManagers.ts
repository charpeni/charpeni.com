/** The package managers to pick from, in the order of the picker. */
export const PACKAGE_MANAGERS = ['npm', 'pnpm', 'bun', 'yarn'] as const;

export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

/** What a package is for: to install in a project, or to run once. */
export type PackageUse = 'dependency' | 'devDependency' | 'run';

const COMMANDS: Record<PackageManager, Record<PackageUse, string>> = {
  npm: {
    dependency: 'npm install',
    devDependency: 'npm install --save-dev',
    run: 'npx',
  },
  pnpm: {
    dependency: 'pnpm add',
    devDependency: 'pnpm add --save-dev',
    run: 'pnpm dlx',
  },
  bun: {
    dependency: 'bun add',
    devDependency: 'bun add --dev',
    run: 'bunx',
  },
  // `dlx` needs Yarn 2 or later.
  yarn: {
    dependency: 'yarn add',
    devDependency: 'yarn add --dev',
    run: 'yarn dlx',
  },
};

export function packageCommand(
  manager: PackageManager,
  use: PackageUse,
  name: string,
  args?: string,
): string {
  return [COMMANDS[manager][use], name, args].filter(Boolean).join(' ');
}
