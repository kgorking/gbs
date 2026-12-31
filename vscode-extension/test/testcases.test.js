'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const testcases = require('../lib/testcases');
const { normalizeListedEntry } = require('../lib/listable');

function test(name, fn) {
    fn();
    console.log(`  ok - ${name}`);
}

console.log('test cases');

test('parses file and test name from prefixed lines', () => {
    const output = [
        'some unrelated startup output',
        'gbs-test: test.can_use_src.cpp\tcan use src',
        'gbs-test: test.named_test.cpp\tnamed test has spaces',
        ''
    ].join('\r\n');
    assert.deepStrictEqual(testcases.parseTestList(output), [
        { file: 'test.can_use_src.cpp', name: 'can use src' },
        { file: 'test.named_test.cpp', name: 'named test has spaces' }
    ]);
});

test('accepts legacy listings without a file', () => {
    assert.deepStrictEqual(
        testcases.parseTestList('gbs-test: can use src\n'),
        [{ file: '', name: 'can use src' }]
    );
});

test('ignores output from old executables without the prefix', () => {
    assert.deepStrictEqual(testcases.parseTestList('Total: 12 passed, 0 failed\n'), []);
});

test('detects whether a binary supports --list-tests', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbs-testcases-'));
    const newer = path.join(dir, 'new.exe');
    const older = path.join(dir, 'old.exe');
    try {
        fs.writeFileSync(newer, 'main\0--list-tests\0--test\0');
        fs.writeFileSync(older, 'main\0Total: 1 passed, 0 failed\0');
        assert.strictEqual(testcases.supportsTestListing(newer), true);
        assert.strictEqual(testcases.supportsTestListing(older), false);
        assert.deepStrictEqual(testcases.listTestCases({ path: older }), []);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('builds repeated --test arguments and appends user arguments', () => {
    assert.deepStrictEqual(
        testcases.testArguments(['a b', 'c'], '--filter slow'),
        ['--test', 'a b', '--test', 'c', '--filter', 'slow']
    );
});

test('qualifies test names with their source file', () => {
    assert.deepStrictEqual(
        testcases.testArguments([
            { file: 'first.cpp', name: 'Part 1' },
            { file: 'second.cpp', name: 'Part 1' }
        ], ''),
        ['--test', 'first.cpp:Part 1', '--test', 'second.cpp:Part 1']
    );
});

test('repairs legacy saved names that embedded the file with a tab', () => {
    const migrated = normalizeListedEntry({ path: 'tests.exe', name: 'day03.cpp\tActual' });
    assert.deepStrictEqual(migrated, {
        path: 'tests.exe',
        file: 'day03.cpp',
        name: 'Actual'
    });
    assert.deepStrictEqual(
        testcases.testArguments([migrated], ''),
        ['--test', 'day03.cpp:Actual']
    );
    assert.deepStrictEqual(
        normalizeListedEntry({ path: 'tests.exe', file: 'day03.cpp', name: 'Actual' }),
        { path: 'tests.exe', file: 'day03.cpp', name: 'Actual' }
    );
});

test('does not repeat duplicate test selections', () => {
    assert.deepStrictEqual(
        testcases.testArguments([
            { file: 'first.cpp', name: 'same' },
            { file: 'first.cpp', name: 'same' },
            'plain'
        ], ''),
        ['--test', 'first.cpp:same', '--test', 'plain']
    );
});

test('groups selected cases by executable', () => {
    const first = { path: 'tests.one.exe' };
    const second = { path: 'tests.two.exe' };
    const groups = testcases.groupSelection([
        { target: first, file: 'a.cpp', name: 'a' },
        { target: first, file: 'b.cpp', name: 'b' },
        { target: second, file: '', name: '' }
    ]);
    assert.strictEqual(groups.length, 2);
    assert.deepStrictEqual(groups[0].names, ['a', 'b']);
    assert.deepStrictEqual(groups[0].items.map((item) => item.file), ['a.cpp', 'b.cpp']);
    assert.deepStrictEqual(groups[1].names, []);
});
