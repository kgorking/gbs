'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

function test(name, fn) {
    fn();
    console.log(`  ok - ${name}`);
}

console.log('problem matchers');

const packageFile = path.join(__dirname, '..', 'package.json');
const manifest = JSON.parse(fs.readFileSync(packageFile, 'utf8'));

test('contributed matcher regexps compile', () => {
    const matchers = manifest.contributes.problemMatchers;
    assert.deepStrictEqual(
        matchers.map((matcher) => matcher.name),
        ['gbs-msvc', 'gbs-gcc', 'gbs-clang']
    );
    for (const matcher of matchers) {
        const patterns = Array.isArray(matcher.pattern) ? matcher.pattern : [matcher.pattern];
        for (const pattern of patterns) {
            assert.doesNotThrow(() => new RegExp(pattern.regexp));
        }
    }
});

test('MSVC pattern matches cl.exe diagnostics', () => {
    const matcher = manifest.contributes.problemMatchers.find((item) => item.name === 'gbs-msvc');
    const pattern = matcher.pattern[0];
    const match = new RegExp(pattern.regexp).exec('gbs\\src\\main.cpp(42,7): error C2065: x: undeclared identifier');
    assert.ok(match);
    assert.strictEqual(match[pattern.file], 'gbs\\src\\main.cpp');
    assert.strictEqual(match[pattern.line], '42');
    assert.strictEqual(match[pattern.severity], 'error');
});

test('GCC pattern matches gcc/clang diagnostics', () => {
    const matcher = manifest.contributes.problemMatchers.find((item) => item.name === 'gbs-gcc');
    const match = new RegExp(matcher.pattern.regexp).exec('src/main.cpp:42:7: error: x was not declared');
    assert.ok(match);
    assert.strictEqual(match[matcher.pattern.message], 'x was not declared');
});

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
        return { workspace: { getConfiguration: () => ({ get: () => undefined }) } };
    }
    return originalLoad.call(this, request, parent, isMain);
};
const gbs = require('../lib/gbs');
Module._load = originalLoad;

test('matcher selection uses contributed names and maps legacy aliases', () => {
    assert.deepStrictEqual(gbs.problemMatchersFor('msvc'), ['$gbs-msvc']);
    assert.deepStrictEqual(gbs.problemMatchersFor('clang:23,gcc:16'), ['$gbs-clang', '$gbs-gcc']);
    assert.deepStrictEqual(gbs.problemMatchersFor('msvc', '$msVC,$gcc'),
        ['$gbs-msvc', '$gbs-gcc']);
});
