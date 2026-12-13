const { readFileSync } = require('node:fs');
const readSnapshotEnvelope = require('../page/snapshot.js');

try {
  const source = readSnapshotEnvelope(JSON.parse(readFileSync(0, 'utf8')));
  if (source?.kind !== 'magpie') process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
