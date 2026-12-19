import * as assert from 'node:assert/strict';
import { normalizeFsPath, platformOf, toWorkspaceRelative } from '../../src/core/paths';

describe('core/paths', () => {
  describe('normalizeFsPath', () => {
    it('converts backslashes and lower-cases the drive letter', () => {
      assert.equal(normalizeFsPath('C:\\Users\\me\\proj\\app.py'), 'c:/Users/me/proj/app.py');
    });
    it('collapses repeated slashes and drops a trailing slash', () => {
      assert.equal(normalizeFsPath('/home//me///proj/'), '/home/me/proj');
    });
    it('keeps roots and UNC prefixes intact', () => {
      assert.equal(normalizeFsPath('/'), '/');
      assert.equal(normalizeFsPath('D:\\'), 'd:/');
      assert.equal(normalizeFsPath('\\\\server\\share\\x'), '//server/share/x');
    });
  });

  describe('toWorkspaceRelative', () => {
    it('returns a POSIX relative path inside the root', () => {
      assert.equal(
        toWorkspaceRelative('/home/me/proj', '/home/me/proj/src/app.py', 'posix'),
        'src/app.py',
      );
    });
    it('returns an empty string for the root itself', () => {
      assert.equal(toWorkspaceRelative('/home/me/proj/', '/home/me/proj', 'posix'), '');
    });
    it('returns undefined outside the root, including sibling prefixes', () => {
      assert.equal(
        toWorkspaceRelative('/home/me/proj', '/usr/lib/python3/os.py', 'posix'),
        undefined,
      );
      assert.equal(
        toWorkspaceRelative('/home/me/proj', '/home/me/project2/a.py', 'posix'),
        undefined,
      );
    });
    it('is case-insensitive on Windows only', () => {
      assert.equal(toWorkspaceRelative('C:\\Proj', 'c:\\proj\\Src\\App.ts', 'win32'), 'Src/App.ts');
      assert.equal(toWorkspaceRelative('/Proj', '/proj/a.ts', 'posix'), undefined);
    });
  });

  it('platformOf maps Node platforms', () => {
    assert.equal(platformOf('win32'), 'win32');
    assert.equal(platformOf('linux'), 'posix');
    assert.equal(platformOf('darwin'), 'posix');
  });
});
