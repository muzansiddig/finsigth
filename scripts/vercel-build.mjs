import { execSync } from 'node:child_process';

const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(command) {
  console.log(`> ${command}`);
  execSync(command, { stdio: 'inherit' });
}

run(`${npmBin} --prefix apps/api run build`);
run(`${npmBin} --prefix apps/web run build`);

if (process.env.DATABASE_URL || process.env.POSTGRES_URL) {
  console.log('DATABASE_URL detected — applying PostgreSQL Drizzle migrations...');
  run(`${npmBin} --prefix apps/api run db:migrate`);
} else {
  console.log('No DATABASE_URL/POSTGRES_URL set during build — skipping automatic migrations.');
}
