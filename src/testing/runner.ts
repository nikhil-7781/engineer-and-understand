import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ensureDir } from '../util/fs.js';

export interface CommandResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  outputTail: string;
}

const LOG_CAP = 5 * 1024 * 1024;

/**
 * Execute a validation command in the repository root and capture real
 * evidence (exit code, duration, output). The controller records this result;
 * agents cannot write test outcomes directly.
 */
export function runCommand(root: string, command: string, timeoutSec: number, logFile: string): CommandResult {
  const started = Date.now();
  const r = spawnSync(command, {
    cwd: root,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutSec * 1000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, CI: process.env.CI ?? '1', FORCE_COLOR: '0' },
  });
  const durationMs = Date.now() - started;
  const timedOut = Boolean(r.error && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT');
  let output = `$ ${command}\n${r.stdout ?? ''}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`;
  if (r.error && !timedOut) output += `\n[spawn error] ${r.error.message}`;
  if (timedOut) output += `\n[timeout] command exceeded ${timeoutSec}s and was terminated`;
  ensureDir(path.dirname(logFile));
  fs.writeFileSync(logFile, output.length > LOG_CAP ? output.slice(-LOG_CAP) : output, 'utf8');
  const lines = output.split('\n');
  return {
    exitCode: r.status,
    signal: r.signal ?? null,
    timedOut,
    durationMs,
    outputTail: lines.slice(-60).join('\n'),
  };
}
