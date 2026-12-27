#!/usr/bin/env node
/**
 * Starts the game server and a public phone link together.
 *
 *   npm run share
 *
 * The host screen opens at http://localhost:3001 and the QR code uses the
 * public link. If the tunnel stops or its address changes, this script opens a
 * new tunnel, writes the new address to .public-url, and the host screen
 * refreshes its QR code automatically.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3001;
const URL_FILE = process.env.PUBLIC_URL_FILE || path.join(ROOT, '.public-url');
const PUBLIC_URL_PATTERN = /https:\/\/[a-z0-9.-]+\.runlocal\.eu/gi;
const TUNNEL_PACKAGE = process.env.SHARE_TUNNEL_PACKAGE || 'runlocal';

const isWindows = process.platform === 'win32';

let stopping = false;
let tunnel = null;
let restartTimer = null;
let currentUrl = '';

const log = (message) => console.log(`[share] ${message}`);

function clearUrlFile() {
  try {
    fs.writeFileSync(URL_FILE, '');
  } catch {
    // The server will simply keep showing the loading state.
  }
}

// The tunnel command starts a child process of its own. On Unix it runs in its
// own process group, so we can stop both when the share script exits.
function stopTunnel() {
  const child = tunnel;
  tunnel = null;
  if (!child) return;
  try {
    if (isWindows) child.kill('SIGTERM');
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    // Already stopped.
  }
}

function shutdown() {
  if (stopping) return;
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  clearUrlFile();
  stopTunnel();
  try {
    server.kill('SIGTERM');
  } catch {
    // Already stopped.
  }
  setTimeout(() => process.exit(0), 400);
}

clearUrlFile();

const server = spawn(process.execPath, ['server/index.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    PUBLIC_URL: '',
    PUBLIC_URL_FILE: URL_FILE,
  },
  stdio: 'inherit',
});

server.on('exit', (code) => {
  if (!stopping) {
    log(`Game server stopped with code ${code ?? 'unknown'}. Shutting down.`);
    shutdown();
  }
});

function startTunnel() {
  if (stopping) return;
  clearUrlFile();
  currentUrl = '';
  log('Opening a public phone link. This can take a few seconds…');

  tunnel = spawn(isWindows ? 'npx.cmd' : 'npx', ['--yes', TUNNEL_PACKAGE, String(PORT)], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !isWindows,
  });

  const handleOutput = (chunk) => {
    const text = chunk.toString();
    process.stdout.write(text);
    const matches = [...text.matchAll(PUBLIC_URL_PATTERN)];
    const latest = matches.at(-1)?.[0]?.replace(/\/+$/, '');
    if (latest && latest !== currentUrl) {
      currentUrl = latest;
      try {
        fs.writeFileSync(URL_FILE, `${latest}\n`);
      } catch {
        // Keep trying on the next address.
      }
      log(`Public phone link is ready: ${latest}`);
      log('The QR code on the host screen now points to this link.');
    }
  };

  tunnel.stdout.on('data', handleOutput);
  tunnel.stderr.on('data', handleOutput);

  const scheduleRestart = (reason) => {
    if (stopping) return;
    log(`Public phone link stopped (${reason}). Reopening it in 2 seconds…`);
    currentUrl = '';
    clearUrlFile();
    stopTunnel();
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(startTunnel, 2000);
  };

  tunnel.on('exit', (code, signal) => scheduleRestart(signal || `code ${code}`));
  tunnel.on('error', (error) => scheduleRestart(error.message));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

startTunnel();
