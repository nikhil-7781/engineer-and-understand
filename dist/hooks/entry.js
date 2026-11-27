#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { appendLine, nowIso } from '../util/fs.js';
import { activeEntryForPath, dataRoot } from '../state/store.js';
import { postToolUse, preToolUse, sessionStart, stop, userPromptSubmit } from './handlers.js';
/**
 * Single hook entry point: `node dist/hooks/entry.js <event>` with the hook
 * JSON on stdin. Exits 0 with no output whenever no workflow is active, so
 * unrelated Claude Code work is never affected.
 */
const HANDLERS = {
    'pre-tool-use': preToolUse,
    'post-tool-use': postToolUse,
    'user-prompt-submit': userPromptSubmit,
    stop,
    'session-start': sessionStart,
};
function main() {
    const event = process.argv[2] ?? '';
    const handler = HANDLERS[event];
    if (!handler) {
        process.stderr.write(`engineer-and-understand: unknown hook event "${event}"\n`);
        return 0;
    }
    let input = {};
    try {
        const raw = fs.readFileSync(0, 'utf8');
        input = raw.trim() ? JSON.parse(raw) : {};
    }
    catch {
        return 0;
    }
    try {
        const out = handler(input);
        if (out)
            process.stdout.write(JSON.stringify(out));
        return 0;
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        try {
            appendLine(path.join(dataRoot(), 'hook-errors.log'), JSON.stringify({ at: nowIso(), event, error: msg, stack: err instanceof Error ? err.stack : undefined }));
        }
        catch {
            /* ignore */
        }
        // Fail safe: if a workflow is active, refuse edits rather than silently allowing them.
        const active = activeEntryForPath(input.cwd || process.cwd());
        if (active && event === 'pre-tool-use' && ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(input.tool_name ?? '')) {
            process.stdout.write(JSON.stringify({
                hookSpecificOutput: {
                    hookEventName: 'PreToolUse',
                    permissionDecision: 'deny',
                    permissionDecisionReason: `Engineer & Understand guard error (${msg}). Edits are paused for safety; run /engineer status, or the user can type /engineer cancel.`,
                },
            }));
        }
        else if (active) {
            process.stderr.write(`engineer-and-understand hook error: ${msg}\n`);
        }
        return 0;
    }
}
process.exitCode = main();
