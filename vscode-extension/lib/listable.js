'use strict';

const childProcess = require('child_process');
const fs = require('fs');
const util = require('./util');

/**
 * Create a helper for executables that can list named items with a
 * machine-readable prefix and run a subset by name. Tests and benchmarks use
 * the same protocol with different tokens/prefixes.
 */
function createListable({ prefix, token, argument }) {
    // Listing runs the executable, so remember the result until the binary
    // changes. Rebuilds update the timestamp, which refreshes the cache.
    const listCache = new Map();

    function executableStamp(filePath) {
        try {
            const stat = fs.statSync(filePath);
            return `${stat.mtimeMs}:${stat.size}`;
        } catch {
            return '';
        }
    }

    /** Parse the machine-readable lines printed by the list argument. */
    function parse(output) {
        const text = Array.isArray(output) ? output.join('\n') : String(output || '');
        const names = [];
        for (const line of text.split(/\r?\n/)) {
            if (!line.startsWith(prefix)) {
                continue;
            }
            const name = line.slice(prefix.length).trim();
            if (name) {
                names.push(name);
            }
        }
        return names;
    }

    /**
     * Old runners ignore unknown arguments and run everything. Check for the
     * listing token before executing, so simply opening a picker does not run
     * any work. Binaries without the token are treated as unsupported.
     */
    function supports(filePath) {
        try {
            return fs.readFileSync(filePath).includes(token);
        } catch {
            return false;
        }
    }

    /** Run the list argument for one discovered executable. Returns [] on failure. */
    function list(target, options = {}) {
        if (!target || !target.path) {
            return [];
        }

        const stamp = executableStamp(target.path);
        const cached = listCache.get(target.path);
        if (!options.refresh && stamp && cached && cached.stamp === stamp) {
            return cached.names.slice();
        }

        if (!supports(target.path)) {
            if (stamp) {
                listCache.set(target.path, { stamp, names: [] });
            }
            return [];
        }

        const program = target.wslDistro ? 'wsl.exe' : target.path;
        const args = target.wslDistro
            ? ['-d', target.wslDistro, util.toWslPath(target.path), argument]
            : [argument];

        let names = [];
        try {
            const output = childProcess.execFileSync(program, args, {
                cwd: options.cwd,
                encoding: 'utf8',
                timeout: options.timeout || 10000,
                maxBuffer: 8 * 1024 * 1024,
                windowsHide: true
            });
            names = parse(output);
        } catch {
            // Executables that do not understand the argument fall back to an
            // empty list; callers decide whether that is a runnable target.
            names = [];
        }

        if (stamp) {
            listCache.set(target.path, { stamp, names: names.slice() });
        }
        return names;
    }

    function clear() {
        listCache.clear();
    }

    return {
        prefix,
        token,
        parse,
        supports,
        list,
        clear
    };
}

/**
 * Normalize a stored selection. Older states sometimes saved the raw
 * `<file>\t<name>` listing payload as the name because it was written before
 * the parser understood the file column. Split it back apart so selections
 * made against that format still run.
 */
function normalizeListedEntry(entry) {
    if (!entry || typeof entry !== 'object') {
        return entry;
    }

    let file = typeof entry.file === 'string' ? entry.file : '';
    let name = entry.name;
    if (!file && typeof name === 'string') {
        const index = name.indexOf('\t');
        if (index !== -1) {
            file = name.slice(0, index);
            name = name.slice(index + 1);
        }
    }
    return { ...entry, file, name };
}

/** Group selected cases by executable so each executable runs once. */
function groupSelection(selection) {
    const groups = new Map();
    for (const item of selection || []) {
        if (!item || !item.target) {
            continue;
        }
        let group = groups.get(item.target.path);
        if (!group) {
            group = { target: item.target, names: [], items: [] };
            groups.set(item.target.path, group);
        }
        if (item.name) {
            group.names.push(item.name);
            group.items.push(item);
        }
    }
    return [...groups.values()];
}

module.exports = {
    createListable,
    normalizeListedEntry,
    groupSelection
};
