/**
 * Dev orchestrator (no extra deps): runs the API server in watch mode and the Vite dev
 * server, plus the mock upstream with --mock. Vite (http://localhost:5173) proxies
 * /api, /auth and /healthz to the API server (127.0.0.1:8790), so the browser sees one origin.
 *
 *   npm run dev        # upstream = UPSTREAM_URL from .env (default the real read-only ingestor)
 *   npm run dev:mock   # upstream = mock on 127.0.0.1:8797
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { seedMockPlaces } from '../src/mock/places.ts';

// Load .env here so the defaults below never override values the developer set there.
if (existsSync('.env')) process.loadEnvFile('.env');

const mock = process.argv.includes('--mock');
const mockPort = process.env.MOCK_PORT ?? '8797';
const children: ChildProcess[] = [];

function run(name: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = {}): void {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  const prefix = (chunk: Buffer) =>
    chunk
      .toString()
      .split('\n')
      .filter(Boolean)
      .map((l) => `[${name}] ${l}\n`)
      .join('');
  child.stdout?.on('data', (c: Buffer) => process.stdout.write(prefix(c)));
  child.stderr?.on('data', (c: Buffer) => process.stderr.write(prefix(c)));
  child.on('exit', (code) => {
    process.stderr.write(`[${name}] exited with ${code}\n`);
    shutdown(code ?? 1);
  });
  children.push(child);
}

let stopping = false;
function shutdown(code: number): void {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const defaultDevGeonames =
  !process.env.GEONAMES_PATH && existsSync('data/geonames/cities500.sqlite.gz')
    ? { GEONAMES_PATH: './data/geonames/cities500.sqlite.gz' }
    : {};

const serverEnv: NodeJS.ProcessEnv = {
  ORIGIN: process.env.ORIGIN ?? 'http://localhost:5173',
  RP_ID: process.env.RP_ID ?? 'localhost',
  SERVE_STATIC: 'false',
  ...defaultDevGeonames,
  ...(mock ? { UPSTREAM_URL: `http://127.0.0.1:${mockPort}` } : {}),
};

if (mock) {
  const dataDir = process.env.DATA_DIR ?? './data';
  if (seedMockPlaces(dataDir)) {
    process.stdout.write(`[mock] seeded sample places in ${dataDir}\n`);
  }
  run('mock', process.execPath, ['--watch', 'src/mock/upstream.ts'], { MOCK_PORT: mockPort });
}
run('api', process.execPath, ['--watch', 'src/server/main.ts'], serverEnv);
run('web', process.execPath, ['node_modules/vite/bin/vite.js'], {});
