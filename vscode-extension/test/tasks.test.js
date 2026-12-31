'use strict';

const assert = require('assert');
const Module = require('module');

function test(name, fn) {
    fn();
    console.log(`  ok - ${name}`);
}

console.log('tasks');

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
        return {
            TaskGroup: { Build: 'build' },
            Task: class {
                constructor(definition, scope, name, source, execution, problemMatchers) {
                    this.definition = definition;
                    this.scope = scope;
                    this.name = name;
                    this.source = source;
                    this.execution = execution;
                    this.problemMatchers = problemMatchers;
                }
            },
            ProcessExecution: class {},
            tasks: { registerTaskProvider: () => ({ dispose() {} }) },
            workspace: { getConfiguration: () => ({ get: () => undefined }) }
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

const tasks = require('../lib/tasks');
Module._load = originalLoad;

test('runs tests only after successful build/rebuild', () => {
    assert.strictEqual(tasks.shouldRunTestsAfterBuild({ type: 'gbs', command: 'build' }, 0, true), true);
    assert.strictEqual(tasks.shouldRunTestsAfterBuild({ type: 'gbs', command: 'rebuild' }, 0, true), true);
    assert.strictEqual(tasks.shouldRunTestsAfterBuild({ type: 'gbs', command: 'buildAndTest' }, 0, true), false);
    assert.strictEqual(tasks.shouldRunTestsAfterBuild({ type: 'gbs', command: 'clean' }, 0, true), false);
    assert.strictEqual(tasks.shouldRunTestsAfterBuild({ type: 'gbs', command: 'build' }, 1, true), false);
    assert.strictEqual(tasks.shouldRunTestsAfterBuild({ type: 'gbs', command: 'build' }, 0, false), false);
    assert.strictEqual(tasks.shouldRunTestsAfterBuild({ type: 'other', command: 'build' }, 0, true), false);
});

test('runs benchmarks only after successful build/rebuild', () => {
    assert.strictEqual(tasks.shouldRunBenchmarksAfterBuild({ type: 'gbs', command: 'build' }, 0, true), true);
    assert.strictEqual(tasks.shouldRunBenchmarksAfterBuild({ type: 'gbs', command: 'rebuild' }, 0, true), true);
    assert.strictEqual(tasks.shouldRunBenchmarksAfterBuild({ type: 'gbs', command: 'buildAndTest' }, 0, true), false);
    assert.strictEqual(tasks.shouldRunBenchmarksAfterBuild({ type: 'gbs', command: 'clean' }, 0, true), false);
    assert.strictEqual(tasks.shouldRunBenchmarksAfterBuild({ type: 'gbs', command: 'build' }, 1, true), false);
    assert.strictEqual(tasks.shouldRunBenchmarksAfterBuild({ type: 'gbs', command: 'build' }, 0, false), false);
    assert.strictEqual(tasks.shouldRunBenchmarksAfterBuild({ type: 'other', command: 'build' }, 0, true), false);
});
