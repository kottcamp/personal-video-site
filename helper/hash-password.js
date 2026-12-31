// Prints the scrambled form of a password, for the SITE_PASSWORD_HASH secret.
// Usage: node hash-password.js   (it asks for the password)
import readline from 'node:readline';
import { hashPassword } from './lib/password.js';

const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
rl.question('Password: ', (pw) => {
  rl.close();
  if (pw.length < 6) { console.error('Use at least 6 characters.'); process.exit(1); }
  console.log(hashPassword(pw));
});
