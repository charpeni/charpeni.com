import FragmentMasking from '@/components/mdx/FragmentMasking.astro';
import FragmentRenders from '@/components/mdx/FragmentRenders.astro';
import LockfileInstall from '@/components/mdx/LockfileInstall.astro';
import LockfileVisibility from '@/components/mdx/LockfileVisibility.astro';
import MdxImage from '@/components/mdx/MdxImage.astro';
import Sandpack from '@/components/mdx/Sandpack.astro';

/**
 * Components available inside post MDX bodies — the Astro equivalent of
 * components/MDXComponents.tsx. `pre`/copy buttons are a delegated vanilla
 * script (Enhancer.astro), not a mapping; external-link target=_blank is
 * also handled there.
 */
export const mdxComponents = {
  FragmentMasking,
  FragmentRenders,
  Image: MdxImage,
  LockfileInstall,
  LockfileVisibility,
  Sandpack,
};
