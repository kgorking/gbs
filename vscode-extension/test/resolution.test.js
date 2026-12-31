'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

function test(name, fn) {
    fn();
    console.log(`  ok - ${name}`);
}

console.log('resolution');

const originalLoad = Module._load;
let configured = '';
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
        return {
            workspace: { getConfiguration: () => ({ get: () => configured }) }
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

const gbsModule = require.resolve('../lib/gbs');
delete require.cache[gbsModule];
const gbs = require('../lib/gbs');
Module._load = originalLoad;

function withTempDir(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbs-resolution-'));
    try {
        return fn(dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function withGbsBin(value, fn) {
    const previous = process.env.GBS_BIN;
    if (value === undefined) {
        delete process.env.GBS_BIN;
    } else {
        process.env.GBS_BIN = value;
    }
    try {
        return fn();
    } finally {
        if (previous === undefined) {
            delete process.env.GBS_BIN;
        } else {
            process.env.GBS_BIN = previous;
        }
    }
}

test('prefers the workspace build over GBS_BIN', () => {
    withTempDir((dir) => {
        const built = path.join(dir, 'out', 'build', 'x64-debug', 'gbs.exe');
        const stale = path.join(dir, 'stale', 'gbs.exe');
        fs.mkdirSync(path.dirname(built), { recursive: true });
        fs.mkdirSync(path.dirname(stale), { recursive: true });
        fs.writeFileSync(built, '');
        fs.writeFileSync(stale, '');

        withGbsBin(stale, () => {
            const folder = { uri: { fsPath: dir } };
            assert.strictEqual(gbs.resolveExecutable(folder), path.resolve(built));
        });
    });
});

test('uses GBS_BIN when the workspace has no build', () => {
    withTempDir((dir) => {
        const workspace = path.join(dir, 'workspace');
        const fallback = path.join(dir, 'tool', 'gbs.exe');
        fs.mkdirSync(workspace, { recursive: true });
        fs.mkdirSync(path.dirname(fallback), { recursive: true });
        fs.writeFileSync(fallback, '');

        withGbsBin(fallback, () => {
            const folder = { uri: { fsPath: workspace } };
            assert.strictEqual(gbs.resolveExecutable(folder), path.resolve(fallback));
        });
    });
});

test('explicit gbs.executable wins over workspace and GBS_BIN', () => {
    withTempDir((dir) => {
        const built = path.join(dir, 'out', 'build', 'x64-debug', 'gbs.exe');
        const stale = path.join(dir, 'stale', 'gbs.exe');
        const explicit = path.join(dir, 'explicit', 'gbs.exe');
        for (const file of [built, stale, explicit]) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, '');
        }

        withGbsBin(stale, () => {
            configured = explicit;
            try {
                const folder = { uri: { fsPath: dir } };
                assert.strictEqual(gbs.resolveExecutable(folder), path.resolve(explicit));
            } finally {
                configured = '';
            }
        });
    });
});
