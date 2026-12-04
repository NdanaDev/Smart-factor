// Starts the backend inside the container: migrate and seed the database
// (waiting for PostgreSQL), then run the three mocks and the API side by side.
// Each line of output is prefixed with the service's name. If any service
// stops, the others are stopped too, so Docker shows the container as down.
import { spawn } from 'node:child_process';

const env = process.env;

const SERVICES = [
  { name: 'vsdc', cwd: 'mock-services/vsdc', args: ['src/server.js'], env: { PORT: '4001' } },
  { name: 'lender', cwd: 'mock-services/lender', args: ['src/server.js'], env: { PORT: '4002' } },
  {
    name: 'zamtel', cwd: 'mock-services/zamtel', args: ['src/server.js'],
    env: { PORT: '4003', ZAMTEL_CALLBACK_URL: 'http://localhost:4000/api/v1/callbacks/zamtel' },
  },
  { name: 'api', cwd: 'api', args: ['src/server.js'], env: { PORT: '4000' } },
];

function run(name, cwd, args, extraEnv = {}) {
  const child = spawn(process.execPath, args, { cwd, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = (stream, out) => {
    let rest = '';
    stream.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) out.write(`[${name}] ${line}\n`);
    });
  };
  prefix(child.stdout, process.stdout);
  prefix(child.stderr, process.stderr);
  return child;
}

const finished = (child) => new Promise((resolve) => child.on('exit', (code) => resolve(code ?? 1)));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 1. Migrations, retried while PostgreSQL is still starting.
for (let attempt = 1; ; attempt += 1) {
  const code = await finished(run('migrate', 'database', ['src/migrate.js']));
  if (code === 0) break;
  if (attempt === 30) {
    console.error('[start] the database did not come up; giving up');
    process.exit(1);
  }
  console.log(`[start] waiting for the database (attempt ${attempt})`);
  await sleep(2000);
}

// 2. Demo data (safe to run every start).
if ((await finished(run('seed', 'database', ['src/seed.js']))) !== 0) process.exit(1);

// 3. Mocks first, then the API.
const children = SERVICES.map((s) => run(s.name, s.cwd, s.args, s.env));

const stopAll = (signal) => {
  for (const child of children) if (child.exitCode === null) child.kill(signal);
};
process.on('SIGTERM', () => stopAll('SIGTERM'));
process.on('SIGINT', () => stopAll('SIGINT'));

const code = await Promise.race(children.map(finished));
console.error(`[start] a service stopped (exit ${code}); stopping the rest`);
stopAll('SIGTERM');
process.exit(code || 1);
