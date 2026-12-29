import {
  SandpackCodeEditor,
  SandpackLayout,
  SandpackPreview,
  SandpackProvider,
} from '@codesandbox/sandpack-react';

import type { ComponentPropsWithoutRef } from 'react';

export type SandpackEditorProps = Pick<
  ComponentPropsWithoutRef<typeof SandpackProvider>,
  'files' | 'template' | 'options' | 'customSetup'
> & {
  showPreview?: boolean;
  showLineNumbers?: boolean;
  height?: number | string;
};

/**
 * Theme: the system's on a page that has a dark version, which is only reader
 * mode. The terminal is always light.
 *
 * Split out of SandpackReact so the CodeMirror bundle lands in its own chunk
 * that only loads once the embed is near the viewport — see SandpackReact.
 */
export default function SandpackEditor({
  files,
  template = 'vanilla-ts',
  showPreview = true,
  showLineNumbers = true,
  height = 400,
  options,
  customSetup,
}: SandpackEditorProps) {
  const { colorScheme } = getComputedStyle(document.documentElement);

  return (
    <SandpackProvider
      template={template}
      files={files}
      customSetup={customSetup}
      theme={colorScheme.includes('dark') ? 'auto' : 'light'}
      options={options}
    >
      <SandpackLayout>
        <SandpackCodeEditor
          style={{ flex: 2, height }}
          initMode="immediate"
          showLineNumbers={showLineNumbers}
          showInlineErrors
        />
        {showPreview ? <SandpackPreview style={{ height }} /> : null}
      </SandpackLayout>
    </SandpackProvider>
  );
}
