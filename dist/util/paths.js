import * as fs from 'node:fs';
import * as path from 'node:path';
export function toPosix(p) {
    return p.replace(/\\/g, '/');
}
/**
 * Normalize a repository-relative path supplied by an agent or user.
 * Returns null for absolute paths, drive-letter paths, empty paths or any
 * path that escapes the repository via "..".
 */
export function normalizeRepoPath(input) {
    if (typeof input !== 'string')
        return null;
    let p = toPosix(input.trim());
    if (!p)
        return null;
    if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.startsWith('//'))
        return null;
    const parts = [];
    for (const seg of p.split('/')) {
        if (seg === '' || seg === '.')
            continue;
        if (seg === '..')
            return null;
        parts.push(seg);
    }
    p = parts.join('/');
    return p || null;
}
/** Compare keys case-insensitively on case-insensitive platforms. */
export function pathKey(p, platform = process.platform) {
    const posix = toPosix(p);
    return platform === 'win32' || platform === 'darwin' ? posix.toLowerCase() : posix;
}
/**
 * Express an absolute path relative to root using forward slashes. Returns
 * null when the path lies outside root. `mod` allows tests to exercise
 * Windows semantics on any OS.
 */
export function relativeToRoot(root, abs, mod = path) {
    const rel = mod.relative(root, abs);
    if (rel === '')
        return '';
    if (rel.startsWith('..') || mod.isAbsolute(rel))
        return null;
    return toPosix(rel);
}
/**
 * realpath that tolerates not-yet-existing files: resolves the nearest
 * existing ancestor and re-appends the remainder (macOS /tmp -> /private/tmp).
 */
export function realpathLoose(p) {
    const abs = path.resolve(p);
    let cur = abs;
    const rest = [];
    for (let i = 0; i < 4096; i++) {
        try {
            const real = fs.realpathSync.native(cur);
            return rest.length ? path.join(real, ...rest.reverse()) : real;
        }
        catch {
            const parent = path.dirname(cur);
            if (parent === cur)
                return abs;
            rest.push(path.basename(cur));
            cur = parent;
        }
    }
    return abs;
}
export function isInside(root, p) {
    return relativeToRoot(root, p) !== null;
}
/** Convert a simple glob (`**`, `*`, `?`) to an anchored RegExp over posix paths. */
export function globToRegExp(glob) {
    const g = toPosix(glob);
    let re = '';
    for (let i = 0; i < g.length; i++) {
        const c = g[i];
        if (c === '*') {
            if (g[i + 1] === '*') {
                // `**/` matches zero or more directories; trailing `**` matches anything
                if (g[i + 2] === '/') {
                    re += '(?:.*/)?';
                    i += 2;
                }
                else {
                    re += '.*';
                    i += 1;
                }
            }
            else {
                re += '[^/]*';
            }
        }
        else if (c === '?') {
            re += '[^/]';
        }
        else if ('\\^$+.()|{}[]'.includes(c)) {
            re += '\\' + c;
        }
        else {
            re += c;
        }
    }
    return new RegExp('^' + re + '$', process.platform === 'win32' ? 'i' : '');
}
/** True when relPath equals the pattern, is under a `dir/` pattern, or matches a glob. */
export function matchesPattern(relPath, pattern) {
    const p = toPosix(relPath);
    const pat = toPosix(pattern.trim());
    if (!pat)
        return false;
    if (pat.endsWith('/'))
        return pathKey(p).startsWith(pathKey(pat));
    if (/[*?]/.test(pat))
        return globToRegExp(pat).test(p);
    return pathKey(p) === pathKey(pat);
}
export function matchesAny(relPath, patterns) {
    for (const pat of patterns)
        if (matchesPattern(relPath, pat))
            return pat;
    return null;
}
