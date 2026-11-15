import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

export async function pluginPreviewPath(root: string, input: string): Promise<string> {
  if (!isAbsolute(root) || !input || input.length > 4096 || /[\u0000-\u001F]/.test(input) || /^[a-z][a-z0-9+.-]*:/i.test(input) || /^[\\/]/.test(input) || input.split(/[\\/]/).some((part) => part === '..')) {
    throw new Error('Preview requires a workspace-relative file path');
  }
  const canonicalRoot = await realpath(root);
  const file = await realpath(resolve(canonicalRoot, input));
  const rel = relative(canonicalRoot, file);
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) throw new Error('Preview path is outside the workspace');
  if (!(await stat(file)).isFile()) throw new Error('Preview path is not a file');
  return file;
}
