import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
export function sha256(data) {
    return createHash('sha256').update(data).digest('hex');
}
export function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}
/** Synchronous sleep without busy-waiting (used only for short lock/rename retries). */
export function sleepMs(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
/**
 * Atomic file replacement: write to a unique temp file in the same directory,
 * fsync, then rename over the destination. Rename is atomic on POSIX and
 * replaces atomically on Windows (MoveFileEx); transient Windows sharing
 * violations are retried.
 */
export function atomicWrite(file, content) {
    ensureDir(path.dirname(file));
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try {
        fs.writeSync(fd, typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
        fs.fsyncSync(fd);
    }
    finally {
        fs.closeSync(fd);
    }
    for (let attempt = 0;; attempt++) {
        try {
            fs.renameSync(tmp, file);
            return;
        }
        catch (err) {
            const code = err.code;
            if ((code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') && attempt < 10) {
                sleepMs(20 * (attempt + 1));
                continue;
            }
            try {
                fs.unlinkSync(tmp);
            }
            catch {
                /* ignore */
            }
            throw err;
        }
    }
}
export function atomicWriteJson(file, value) {
    atomicWrite(file, JSON.stringify(value, null, 2) + '\n');
}
export function readJson(file) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return { ok: false, reason: 'missing' };
        return { ok: false, reason: 'malformed', error: String(err) };
    }
    try {
        return { ok: true, value: JSON.parse(text) };
    }
    catch (err) {
        return { ok: false, reason: 'malformed', error: err.message };
    }
}
export function appendLine(file, line) {
    ensureDir(path.dirname(file));
    fs.appendFileSync(file, line + '\n', 'utf8');
}
export function readLines(file) {
    try {
        return fs
            .readFileSync(file, 'utf8')
            .split('\n')
            .filter((l) => l.trim().length > 0);
    }
    catch {
        return [];
    }
}
export function readJsonLines(file) {
    const out = [];
    for (const line of readLines(file)) {
        try {
            out.push(JSON.parse(line));
        }
        catch {
            /* skip torn/malformed line */
        }
    }
    return out;
}
export function isFile(p) {
    try {
        return fs.statSync(p).isFile();
    }
    catch {
        return false;
    }
}
export function nowIso() {
    return new Date().toISOString();
}
export function shortId() {
    const t = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    return `${t}-${randomBytes(3).toString('hex')}`;
}
