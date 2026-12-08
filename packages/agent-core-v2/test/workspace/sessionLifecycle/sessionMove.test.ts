import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sessionMoveRelativePath } from '#/workspace/sessionLifecycle/sessionMove';

const root = process.platform === 'win32' ? 'C:\\nonexistent\\source' : '/nonexistent/source';

describe('session move cwd mapping', () => {
  it('keeps relative segments without consulting the absent source directory', () => {
    expect(sessionMoveRelativePath(root, join(root, 'packages', 'site'))).toBe(['packages', 'site'].join(sep));
    expect(sessionMoveRelativePath(root, root)).toBe('');
  });

  it('rejects siblings sharing a prefix and relative paths', () => {
    expect(sessionMoveRelativePath(root, `${root}-other${sep}child`)).toBeUndefined();
    expect(sessionMoveRelativePath(root, `..${sep}source`)).toBeUndefined();
  });

  it('respects the host path identity rules', () => {
    const variant = process.platform === 'win32' ? root.toUpperCase().split(sep).join('/') : root.toUpperCase();
    expect(sessionMoveRelativePath(root, `${variant}${sep}child`)).toBe(process.platform === 'win32' ? 'child' : undefined);
  });
});
