import type { PackageUse } from '@/utils/packageManagers';
import type { PixelArt } from '@/utils/pixelArt';

export type ProjectPackage = {
  name: string;
  use: PackageUse;
  /** What to pass to a package that runs once. */
  args?: string;
  /** For the packages with enough downloads to be worth it. The numbers are in
   * npmDownloads.json: run scripts/fetchNpmDownloads.mjs to refresh them. */
  showDownloads?: boolean;
};

/**
 * The projects with an icon on the desktop, in order. Keep it short: every
 * icon has to stay visible beside the archive on a laptop.
 */
export type Project = {
  /** Also the name under the icon, which wraps at the hyphens. */
  id: string;
  /** Where the icon leads without JavaScript, or in a new tab. */
  url: string;
  tagline: string;
  /** Its package. The one called react-anatomy is another project. */
  npm?: ProjectPackage;
  /** For a collection of bb plugins: the ones to pick from in its window. */
  plugins?: Array<{ id: string; name: string; text: string }>;
  /** Shown as a table in the project's window. */
  facts: Array<[label: string, value: string]>;
  body?: string;
  /** Besides the ones to its package. */
  links: Array<{ label: string; url: string }>;
  /** Slugs of the posts about it. */
  posts?: string[];
  /** The first day without a "new" badge on the icon, as YYYY-MM-DD. */
  newUntil?: string;
  /** The project's logo on 16x16 cells, or 24x24 for the finer ones. */
  icon: PixelArt;
};

export const projects: Project[] = [
  {
    id: 'react-native-url-polyfill',
    url: 'https://github.com/charpeni/react-native-url-polyfill',
    tagline: 'A lightweight and trustworthy URL polyfill for React Native.',
    npm: {
      name: 'react-native-url-polyfill',
      use: 'dependency',
      showDownloads: true,
    },
    facts: [
      ['role', 'author'],
      ['since', '2019'],
    ],
    body: 'Follows the WHATWG URL Standard and is tested against the official Web Platform Tests, without dependencies, for Hermes and Expo.',
    links: [
      {
        label: 'GitHub',
        url: 'https://github.com/charpeni/react-native-url-polyfill',
      },
    ],
    icon: {
      rows: [
        '..........bbbb..',
        '.........bbbbbb.',
        '........bbb..bbb',
        '.......bbb....bb',
        '......bbb.....bb',
        '.....bbb.....bbb',
        '....aabb....bbb.',
        '...aaabbaa.bbb..',
        '..aaa.bbaabbb...',
        '.aaa....aabb....',
        'aaa.....aaa.....',
        'aa.....aaa......',
        'aa....aaa.......',
        'aaa..aaa........',
        '.aaaaaa.........',
        '..aaaa..........',
      ],
      colors: { a: '#7c7e80', b: '#4a4f4f' },
    },
  },
  {
    id: 'bundlewatch',
    url: 'https://bundlewatch.io',
    tagline: 'Keep watch of your bundle size.',
    npm: { name: 'bundlewatch', use: 'devDependency', showDownloads: true },
    facts: [
      ['role', 'maintainer'],
      ['since', '2022'],
    ],
    body: 'Checks the size of JavaScript and CSS bundles in CI, compares each file with the target branch, and reports the result on the pull request.',
    links: [
      { label: 'bundlewatch.io', url: 'https://bundlewatch.io' },
      { label: 'GitHub', url: 'https://github.com/bundlewatch/bundlewatch' },
    ],
    icon: {
      rows: [
        '.......yy.......',
        '.....yyyyyy.....',
        '...yyyyyyyyyy...',
        '.yyyyyyyyyyyyyy.',
        '.yyyyyyooyyyyyy.',
        '.yyyyooooooyyyy.',
        '.yyooooooooooyy.',
        '.oooooooooooooo.',
        '.oooooonnoooooo.',
        '.oooonnnnnnoooo.',
        '.oonnnnnnnnnnoo.',
        '.nnnnnnnnnnnnnn.',
        '...nnnnnnnnnn...',
        '.....nnnnnn.....',
        '.......nn.......',
        '................',
      ],
      colors: { y: '#ffcd52', o: '#d54400', n: '#000051' },
    },
  },
  {
    id: 'react-anatomy',
    url: 'https://react-anatomy.com',
    tagline: 'Explore how a React page is composed, in 3D, inside DevTools.',
    facts: [
      ['role', 'author'],
      ['since', '2026'],
      ['runs in', 'Chrome, Edge, Brave and Firefox'],
    ],
    body: 'Pulls the rendered component tree apart into layers, and shows the live props of any component, on a page that is already running.',
    links: [
      { label: 'Try the demo', url: 'https://react-anatomy.com/#demo' },
      { label: 'GitHub', url: 'https://github.com/charpeni/react-anatomy' },
    ],
    newUntil: '2027-02-01',
    icon: {
      rows: [
        '....aa..........',
        '..aaaa..........',
        'aaaaaa..........',
        'aaaaaa..........',
        'aaaaaa...bb.....',
        'aaaaaa.bbbb.....',
        'aaaaaa.bbbb...cc',
        'aaaaaa.bbbb.cccc',
        'aaaaaa.bbbb.cccc',
        'aaaaaa.bbbb.cccc',
        'aaaaaa.bbbb.cccc',
        'aaaaaa.bbbb.cccc',
        'aaaaaa.bbbb.cc..',
        'aaaaaa.bb.......',
        'aaaa............',
        'aa..............',
      ],
      colors: { a: '#969ba0', b: '#666c71', c: '#1a73e8' },
    },
  },
  {
    id: 'bilan',
    url: 'https://bilan.dev',
    tagline: 'The pulse of a GitHub repository.',
    npm: { name: 'github-bilan', use: 'run', args: 'owner/name --open' },
    facts: [
      ['role', 'author'],
      ['since', '2026'],
      ['runs in', 'the browser, or the terminal'],
    ],
    body: 'Turns the history of pull requests into a picture of a repository: who is contributing, how reviews flow and who carries them, and where work gets stuck.',
    links: [
      { label: 'bilan.dev', url: 'https://bilan.dev' },
      { label: 'GitHub', url: 'https://github.com/charpeni/bilan' },
    ],
    posts: [
      'your-infrastructure-belongs-next-to-your-code-moving-bilan-to-alchemy',
      'domain-driven-design-with-alchemy-domain-and-effect',
    ],
    icon: {
      rows: [
        '................',
        '...aa...........',
        '...aa...........',
        '...aa...........',
        '...aaiiii.......',
        '...aaiiii.......',
        '...aa...........',
        '...aaiiiiiii....',
        '...aaiiiiiii....',
        '...aa...........',
        '...aaiiiiiii....',
        '...aaiiiiiii....',
        '...aa...........',
        '...aaiiii.......',
        '...aaiiii.......',
        '................',
      ],
      colors: { a: '#2b4fcf', i: '#111214' },
    },
  },
  {
    id: 'bb-plugins',
    url: 'https://github.com/charpeni/bb-plugins',
    tagline: 'Plugins for bb, an IDE for coding agents.',
    plugins: [
      {
        id: 'agent-traces',
        name: 'Agent Traces',
        text: "where an agent's time goes",
      },
      {
        id: 'agent-calendar',
        name: 'Agent Calendar',
        text: 'what agents did, and when',
      },
      {
        id: 'disk-usage',
        name: 'Disk Usage',
        text: 'what fills up the disk',
      },
      {
        id: 'gone-fishing',
        name: 'Gone Fishing',
        text: 'go fish while agents work',
      },
      {
        id: 'dependabot',
        name: 'Dependabot',
        text: 'alerts, fixed by agents',
      },
      {
        id: 'system-monitor',
        name: 'System Monitor',
        text: 'CPU, memory and load, live',
      },
      {
        id: 'skills-sh',
        name: 'Skills.sh',
        text: 'skills for every agent',
      },
    ],
    facts: [
      ['role', 'author'],
      ['since', '2026'],
    ],
    links: [{ label: 'GitHub', url: 'https://github.com/charpeni/bb-plugins' }],
    icon: {
      rows: [
        '........zzzz............',
        '.......zvvvvz...........',
        '.......zsvvsz...........',
        '........zvvz............',
        '.zzzzzzzvvvvzzzzzzz.....',
        'zvvvvvvvvvvvvvvvvvvz....',
        'zvvvvkkvvvvvvvvvvvvz....',
        'zvvvkkkvvvvkkvvvvvvz....',
        'zvvvkkkvvvkkkvvvvvvz....',
        'zvvvkkkvvvkkkvvvvvvz....',
        'zvvvkkkkkkkkvvvvvvvz.zz.',
        'zvvkkkkkkkkkkkkkvvvvzvvz',
        'zvvkkkkvvkkkkkkkkvvvvvvz',
        'zvvkkvvvvkkkvvvkkkvvsvvz',
        'zvkkkvvvvkkvvvvvkkvszssz',
        'zvkkkvvvkkkvvvvvkkvz.zz.',
        'zvkkkvvvkkkvvvvkkkvz....',
        'zvkkkkkkkkkkvvkkkvvz....',
        'zvvkkkkkkkkkkkkkvvvz....',
        'zvvvvvvvvvkkkkvvvvvz....',
        'zvvvvvssssssvvvvvvvz....',
        'zvvvvszzzzzzsvvvvvvz....',
        'zssssz......zssssssz....',
        '.zzzzzz....zzzzzzzz.....',
      ],
      colors: { k: '#1b1b1b', v: '#fffdf7', s: '#d4c9a8', z: '#7a7160' },
    },
  },
];
