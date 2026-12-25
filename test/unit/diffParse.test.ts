/**
 * Reading git's output, including when it arrives a few bytes at a time.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ListingReader, PatchReader } from '../../src/model/diffParse.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const NONE = '0'.repeat(40);

const PATCH = `${'c'.repeat(40)}
diff --git a/src/app.ts b/src/app.ts
index ${A}..${B} 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -3 +3,2 @@ function name() {
-const a = 1;
+const a = 2;
+--- not a header
@@ -10,0 +12 @@
+inserted
@@ -20,2 +22,0 @@
-gone
--- also gone
diff --git a/a file.ts b/a file.ts
new file mode 100644
index ${NONE}..${B}
--- /dev/null
+++ b/a file.ts\t
@@ -0,0 +1 @@
+only
\\ No newline at end of file
${'d'.repeat(40)}
diff --git "a/tab\\there \\303\\274.ts" "b/tab\\there \\303\\274.ts"
deleted file mode 100644
index ${A}..${NONE}
@@ -1 +0,0 @@
-x
\\ No newline at end of file
diff --git a/old name.ts b/new.ts
similarity index 90%
rename from old name.ts
rename to new.ts
index ${A}..${B} 100644
@@ -1 +1 @@
-x
+y
diff --git a/logo.png b/logo.png
index ${A}..${B} 100644
Binary files a/logo.png and b/logo.png differ
diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`;

test('a patch comes out the same whatever pieces it arrives in', () => {
  const read = (size: number) => {
    const reader = new PatchReader();
    for (let i = 0; i < PATCH.length; i += size) reader.push(PATCH.slice(i, i + size));
    return reader.files;
  };
  const files = read(PATCH.length);
  for (const size of [1, 2, 7, 64]) assert.deepEqual(read(size), files);

  assert.deepEqual(files.map(({ from, path }) => [from, path]), [
    ['src/app.ts', 'src/app.ts'], ['a file.ts', 'a file.ts'], ['tab\there ü.ts', 'tab\there ü.ts'],
    ['old name.ts', 'new.ts'], ['logo.png', 'logo.png'], ['run.sh', 'run.sh']
  ]);
  assert.deepEqual(files[0].hunks, [
    { start: 2, end: 3, at: 2, to: 4, removed: ['const a = 1;'], added: ['const a = 2;', '--- not a header'] },
    { start: 10, end: 10, at: 11, to: 12, removed: [], added: ['inserted'] },
    { start: 19, end: 21, at: 22, to: 22, removed: ['gone', '-- also gone'], added: [] }
  ]);
  assert.deepEqual([files[1].oldId, files[1].newId, files[2].newId], ['', B, ''], 'no file is an empty id');
  assert.equal(files[1].hunks[0].unterminated, true);
  assert.equal(files[2].hunks[0].unterminated, undefined, 'about the line that was removed');
  assert.equal(files[4].hunks.length, 1, 'a changed image counts as one edit');
  assert.deepEqual(files[5].hunks, []);
});

test('a listing comes out the same whatever pieces it arrives in', () => {
  const entry = (status: string, ...paths: string[]) => `:100644 100644 ${A} ${B} ${status}\0${paths.join('\0')}\0`;
  const listing = `${A}\0${entry('M', 'a b.ts')}${entry('R087', 'old.ts', 'new.ts')}${B}\0:000000 100644 ${NONE} ${B} A\0ü.ts\0${entry('D', 'x')}`;
  for (const size of [1, 5, listing.length]) {
    const reader = new ListingReader();
    for (let i = 0; i < listing.length; i += size) reader.push(listing.slice(i, i + size));
    assert.deepEqual([...reader.changes.keys()], [A, B]);
    assert.deepEqual(reader.changes.get(A), [
      { from: 'a b.ts', path: 'a b.ts', status: 'modified', oldId: A, newId: B },
      { from: 'old.ts', path: 'new.ts', status: 'renamed', oldId: A, newId: B }
    ]);
    assert.deepEqual(reader.changes.get(B)?.map(({ path, status, oldId }) => [path, status, oldId]), [['ü.ts', 'added', ''], ['x', 'deleted', A]]);
  }
  const one = new ListingReader();
  one.push(entry('M', 'a.ts'));
  assert.equal(one.changes.get('')?.length, 1, 'a comparison with the working copy names no commit');
});
