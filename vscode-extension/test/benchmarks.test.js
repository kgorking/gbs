'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const benchmarks = require('../lib/benchmarks');
const { normalizeListedEntry } = require('../lib/listable');

function test(name, fn) {
    fn();
    console.log(`  ok - ${name}`);
}

console.log('benchmarks');

test('parses file and benchmark name from prefixed lines', () => {
    const output = [
        'some unrelated startup output',
        'gbs-benchmark: day01.cpp\tPart 1',
        'gbs-benchmark: day02.cpp\tPart 2',
        ''
    ].join('\r\n');
    assert.deepStrictEqual(benchmarks.parseBenchmarkList(output), [
        { file: 'day01.cpp', name: 'Part 1' },
        { file: 'day02.cpp', name: 'Part 2' }
    ]);
});

test('accepts legacy listings without a file', () => {
    assert.deepStrictEqual(
        benchmarks.parseBenchmarkList('gbs-benchmark: Part 1\n'),
        [{ file: '', name: 'Part 1' }]
    );
});

test('ignores output from old executables without the prefix', () => {
    assert.deepStrictEqual(benchmarks.parseBenchmarkList('Total: 1 passed, 0 failed\n'), []);
});

test('detects whether a binary supports --list-benchmarks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbs-benchmarks-'));
    const newer = path.join(dir, 'new.exe');
    const older = path.join(dir, 'old.exe');
    try {
        fs.writeFileSync(newer, 'main\0--list-benchmarks\0--benchmark\0');
        fs.writeFileSync(older, 'main\0--list-tests\0--test\0');
        assert.strictEqual(benchmarks.supportsBenchmarkListing(newer), true);
        assert.strictEqual(benchmarks.supportsBenchmarkListing(older), false);
        assert.deepStrictEqual(benchmarks.listBenchmarks({ path: older }), []);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('builds repeated --benchmark arguments and appends user arguments', () => {
    assert.deepStrictEqual(
        benchmarks.benchmarkArguments(['integer sum', 'day 01'], '--quick'),
        ['--benchmark', 'integer sum', '--benchmark', 'day 01', '--quick']
    );
});

test('qualifies benchmark names with their source file', () => {
    assert.deepStrictEqual(
        benchmarks.benchmarkArguments([
            { file: 'day01.cpp', name: 'Part 1' },
            { file: 'day02.cpp', name: 'Part 1' }
        ], ''),
        ['--benchmark', 'day01.cpp:Part 1', '--benchmark', 'day02.cpp:Part 1']
    );
});

test('repairs legacy saved names that embedded the file with a tab', () => {
    const migrated = normalizeListedEntry({ path: 'tests.exe', name: 'day03.cpp\tPart 1' });
    assert.deepStrictEqual(migrated, {
        path: 'tests.exe',
        file: 'day03.cpp',
        name: 'Part 1'
    });
    assert.deepStrictEqual(
        benchmarks.benchmarkArguments([migrated], ''),
        ['--benchmark', 'day03.cpp:Part 1']
    );
});

test('does not repeat duplicate benchmark selections', () => {
    assert.deepStrictEqual(
        benchmarks.benchmarkArguments([
            { file: 'day01.cpp', name: 'Part 1' },
            { file: 'day01.cpp', name: 'Part 1' },
            'plain'
        ], ''),
        ['--benchmark', 'day01.cpp:Part 1', '--benchmark', 'plain']
    );
});

test('groups selected benchmarks by executable', () => {
    const first = { path: 'tests.one.exe' };
    const second = { path: 'tests.two.exe' };
    const groups = benchmarks.groupSelection([
        { target: first, file: 'a.cpp', name: 'a' },
        { target: first, file: 'b.cpp', name: 'b' },
        { target: second, file: 'c.cpp', name: 'c' }
    ]);
    assert.strictEqual(groups.length, 2);
    assert.deepStrictEqual(groups[0].names, ['a', 'b']);
    assert.deepStrictEqual(groups[0].items.map((item) => item.file), ['a.cpp', 'b.cpp']);
    assert.deepStrictEqual(groups[1].names, ['c']);
});
