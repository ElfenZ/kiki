import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { pluginPreviewPath } from '../src/routes/pluginPreviewPath';

it('resolves only existing workspace files, including Unicode and spaces', async () => {
  const root = await mkdtemp(join(tmpdir(), 'plugin-preview-'));
  try {
    const name = "中文 space's [file].md";
    await writeFile(join(root, name), '# Preview');
    expect(await pluginPreviewPath(root, name)).toBe(await realpath(join(root, name)));
    await mkdir(join(root, 'folder'));
    for (const input of ['', '../outside', 'folder/../../outside', '/etc/passwd', 'C:\\outside.md', '\\\\server\\share', 'https://example.test', 'file:///tmp/test', 'folder', 'missing.md', 'bad\0path']) {
      await expect(pluginPreviewPath(root, input)).rejects.toThrow();
    }
    await expect(pluginPreviewPath('ssh://example.test/work', name)).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects symlink or junction escapes after canonicalization', async () => {
  const root = await mkdtemp(join(tmpdir(), 'plugin-preview-'));
  const outside = await mkdtemp(join(tmpdir(), 'plugin-outside-'));
  try {
    await writeFile(join(outside, 'secret.md'), 'outside');
    await symlink(outside, join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(pluginPreviewPath(root, 'link/secret.md')).rejects.toThrow('outside');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
