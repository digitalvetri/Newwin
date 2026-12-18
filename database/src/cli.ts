import { parseArgs } from 'node:util';
import pg from 'pg';
import { loadDemo } from '../demo/demo.js';
import { seed } from '../seeds/seed.js';
import { appEnv, ownerConfig, readSecret } from './connection.js';
import { createAdmin } from './create-admin.js';
import { migrate, setAppRolePassword, setBackupRolePassword } from './migrate.js';
import { loadTemplates } from './templates.js';

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const client = new pg.Client(ownerConfig());
  await client.connect();
  try {
    switch (command) {
      case 'migrate': {
        await migrate(client);
        const pwFile = process.env.APP_DB_PASSWORD_FILE;
        if (pwFile) {
          await setAppRolePassword(client, readSecret(pwFile));
          console.log('newwin_app password set from secret');
        } else {
          console.log('APP_DB_PASSWORD_FILE not set: newwin_app password unchanged');
        }
        const backupPwFile = process.env.BACKUP_DB_PASSWORD_FILE;
        if (backupPwFile) {
          await setBackupRolePassword(client, readSecret(backupPwFile));
          console.log('newwin_backup password set from secret');
        } else {
          console.log('BACKUP_DB_PASSWORD_FILE not set: newwin_backup password unchanged');
        }
        await seed(client);
        break;
      }
      case 'seed':
        await seed(client);
        break;
      case 'demo':
        await loadDemo(client, appEnv());
        break;
      case 'templates':
        await loadTemplates(client, appEnv());
        break;
      case 'create-admin': {
        const { values } = parseArgs({
          args: rest,
          options: { name: { type: 'string' }, phone: { type: 'string' }, email: { type: 'string' } },
        });
        if (!values.name || !values.phone) throw new Error('Usage: create-admin --name "Full Name" --phone 9XXXXXXXXX [--email x]');
        const r = await createAdmin(client, { fullName: values.name, phone: values.phone, email: values.email });
        console.log(`Admin ${r.userId} created as invited.`);
        console.log('One-time invite token (shown once, valid 72 hours). Open /reset-password and paste it:');
        console.log(r.inviteToken);
        break;
      }
      default:
        throw new Error(`Unknown command ${JSON.stringify(command)}. Use migrate, seed, demo, templates or create-admin.`);
    }
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
