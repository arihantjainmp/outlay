#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const local = args.includes('--local');
const emailArg = args.find((arg) => !arg.startsWith('--'));

if (!emailArg) {
  console.error('Usage: pnpm admin:grant <email> [--local]');
  console.error('Without --local, the command updates the remote D1 database.');
  process.exit(1);
}

const email = emailArg.trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error(`Invalid email address: ${emailArg}`);
  process.exit(1);
}

const escaped = email.replaceAll("'", "''");
const now = Date.now();
const sql = `
UPDATE users
SET role = 'super_admin', updated_at = ${now}
WHERE email = '${escaped}';
SELECT id, email, role, disabled_at
FROM users
WHERE email = '${escaped}';
`;

const wranglerArgs = [
  'exec',
  'wrangler',
  'd1',
  'execute',
  'DB',
  local ? '--local' : '--remote',
  '--command',
  sql,
];

const result = spawnSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', wranglerArgs, {
  stdio: 'inherit',
});

if (result.status !== 0) process.exit(result.status ?? 1);

console.log(`\nIf the account exists, ${email} now has the super_admin role.`);
console.log('Sign out and sign back in if the account was already signed in.');
