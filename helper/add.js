// Command line: node add.js <file> --title "..." --year 2024 [--date 2024-07-01] [--password x] [--embed]
import { parseArgs } from 'node:util';
import { openStore } from './lib/store.js';
import { addVideo } from './lib/add.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    title: { type: 'string' }, year: { type: 'string' }, date: { type: 'string' },
    password: { type: 'string' }, embed: { type: 'boolean' },
  },
});
const file = positionals[0];
if (!file || !values.title || !values.year) {
  console.error('Usage: node add.js <file> --title "Title" --year 2024 [--date YYYY-MM-DD] [--password x] [--embed]');
  process.exit(1);
}
const store = openStore();
let last = '';
const rec = await addVideo(store, { file, ...values }, ({ stage, fraction }) => {
  const line = `${stage} ${Math.round(fraction * 100)}%`;
  if (line !== last) { process.stderr.write(`\r${line}      `); last = line; }
});
console.error(`\nAdded "${rec.title}" (${rec.id}) to ${store.name}.`);
console.log(JSON.stringify(rec));
