import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openArchive, sealArchive } from './archive.mjs';

test('encrypted archives round-trip and reject wrong keys and modified bytes', async () => {
  const data = { entries: [{ password: 'example-secret-marker' }] };
  const password = 'sample-archive-password';
  const file = await sealArchive(data, password);
  const bytes = new Uint8Array(await file.arrayBuffer());
  assert.ok(!new TextDecoder().decode(bytes).includes('example-secret-marker'));
  assert.deepEqual(await openArchive(file, password), data);
  const second = await sealArchive(data, password);
  assert.notDeepEqual(bytes, new Uint8Array(await second.arrayBuffer()));
  await assert.rejects(openArchive(file, 'another-password'));
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(openArchive(new Blob([bytes]), password));
});
