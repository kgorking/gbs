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

    const matcherOverride = gbs.getSettings(folder).get('problemMatcher', '');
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

module.exports = { createTask, registerTaskProvider, TASK_KINDS };
