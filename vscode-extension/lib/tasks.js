'use strict';

const vscode = require('vscode');
const gbs = require('./gbs');

const TASK_KINDS = [
    { kind: 'build', label: 'gbs: build', group: vscode.TaskGroup.Build, isDefault: true },
    { kind: 'rebuild', label: 'gbs: rebuild', group: vscode.TaskGroup.Build },
    { kind: 'buildAndTest', label: 'gbs: build & test', group: vscode.TaskGroup.Build },
    { kind: 'clean', label: 'gbs: clean' },
    { kind: 'test', label: 'gbs: test (all, via gbs)' }
];

// buildAndTest already runs `gbs ... build unittest`, so it must not trigger
// the post-build test or benchmark runs a second time.
const AUTO_RUN_TASK_KINDS = new Set(['build', 'rebuild']);

function taskInfo(kind) {
    return TASK_KINDS.find((item) => item.kind === kind) || TASK_KINDS[0];
}

function createTask(folder, state, kind = 'build') {
    const executable = gbs.resolveExecutable(folder);
    if (!executable) {
        throw new Error('gbs executable not found. Set "gbs.executable" or put gbs on PATH.');
    }

    const info = taskInfo(kind);
    const definition = { type: 'gbs', command: kind };
    const execution = new vscode.ProcessExecution(
        executable,
        gbs.buildArguments(state || {}, kind),
        { cwd: folder.uri.fsPath }
    );

    const config = gbs.getSettings(folder);
    const matcherOverride = config.get('problemMatcher', '');
    const matchers = gbs.problemMatchersFor(state && state.compiler, matcherOverride);
    const task = new vscode.Task(
        definition,
        folder,
        info.label,
        'gbs',
        execution,
        matchers
    );
    task.detail = `gbs ${gbs.buildArguments(state || {}, kind).join(' ')}`;
    if (config.get('terminal.clear', true)) {
        // VS Code clears the task terminal before starting the process, so
        // repeated builds do not pile up old compiler output.
        task.presentationOptions = Object.assign({}, task.presentationOptions, { clear: true });
    }
    if (info.group) {
        task.group = info.isDefault
            ? { kind: info.group, isDefault: true }
            : info.group;
    }
    return task;
}

function registerTaskProvider(context, getFolder, getState) {
    const provider = {
        provideTasks() {
            const folder = getFolder();
            if (!folder) {
                return [];
            }
            const state = getState() || {};
            const tasks = [];
            for (const info of TASK_KINDS) {
                try {
                    tasks.push(createTask(folder, state, info.kind));
                } catch {
                    // A missing gbs binary shouldn't break the Tasks menu.
                }
            }
            return tasks;
        },
        resolveTask(task) {
            try {
                const resolved = createTask(getFolder(), getState(), task.definition.command || 'build');
                resolved.definition = task.definition;
                return resolved;
            } catch {
                return undefined;
            }
        }
    };

    const disposable = vscode.tasks.registerTaskProvider('gbs', provider);
    context.subscriptions.push(disposable);
    return disposable;
}

/** Decide whether a finished gbs process should trigger automatic tests. */
function shouldRunTestsAfterBuild(definition, exitCode, enabled) {
    if (!enabled || exitCode !== 0 || !definition || definition.type !== 'gbs') {
        return false;
    }
    return AUTO_RUN_TASK_KINDS.has(definition.command || 'build');
}

/** Decide whether a finished gbs process should trigger automatic benchmarks. */
function shouldRunBenchmarksAfterBuild(definition, exitCode, enabled) {
    if (!enabled || exitCode !== 0 || !definition || definition.type !== 'gbs') {
        return false;
    }
    return AUTO_RUN_TASK_KINDS.has(definition.command || 'build');
}

module.exports = {
    createTask,
    registerTaskProvider,
    shouldRunTestsAfterBuild,
    shouldRunBenchmarksAfterBuild,
    TASK_KINDS
};
