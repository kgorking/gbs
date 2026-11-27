'use strict';

const vscode = require('vscode');
const path = require('path');
const util = require('./lib/util');
const gbs = require('./lib/gbs');
const targetsLib = require('./lib/targets');
const tasksLib = require('./lib/tasks');
const debugLib = require('./lib/debug');
const intellisenseLib = require('./lib/intellisense');

let extensionContext;
let activeFolder;
let state;
let statusBarItem;

function requireFolder() {
    if (!activeFolder) {
        throw new Error('Open a folder containing a gbs project first.');
    }
    return activeFolder;
}

function settings() {
    return gbs.getSettings(activeFolder);
}

function persist() {
    gbs.saveState(extensionContext, activeFolder, state);
    refreshStatus();
}

async function safe(handler) {
    try {
        return await handler();
    } catch (error) {
        const message = error && error.message ? error.message : String(error);
        vscode.window.showErrorMessage(`GBS: ${message}`);
        return undefined;
    }
}

function registerCommand(name, handler) {
    extensionContext.subscriptions.push(
        vscode.commands.registerCommand(name, (...args) => safe(() => handler(...args)))
    );
}

async function updateContexts() {
    const active = !!activeFolder && gbs.looksLikeGbsWorkspace(activeFolder.uri.fsPath);
    const f5Enabled = settings().get('keybindings.f5', true);
    await vscode.commands.executeCommand('setContext', 'gbs.active', active);
    await vscode.commands.executeCommand('setContext', 'gbs.f5Enabled', !!f5Enabled);
    refreshStatus();
}

function refreshStatus() {
    if (!statusBarItem) {
        return;
    }
    const active = !!activeFolder && gbs.looksLikeGbsWorkspace(activeFolder.uri.fsPath);
    if (!active) {
        statusBarItem.hide();
        return;
    }

    const compilerNames = util.splitCommaList(state.compiler)
        .map((descriptor) => descriptor.split(':')[0].split('/')[0]);
    const compiler = compilerNames.length > 0 ? compilerNames.join('+') : 'default cl';
    const config = (state.configurations || []).join(',') || 'default config';
    const target = state.executablePath ? path.basename(state.executablePath) : 'no target';
    statusBarItem.text = `$(tools) gbs: ${compiler} · ${target}`;
    statusBarItem.tooltip = [
        `Compiler: ${state.compiler || '(gbs default)'}`,
        `Configuration: ${config}`,
        `Executable: ${state.executablePath || '(none selected)'}`,
        `Tests: ${(state.testPaths || []).length}`,
        '',
        'Click to open the gbs menu.'
    ].join('\n');
    statusBarItem.show();
}

async function runGbsTask(kind) {
    const folder = requireFolder();
    const task = tasksLib.createTask(folder, state, kind);
    await vscode.tasks.executeTask(task);
}

async function configureIntellisense(notify = true, options = {}) {
    const folder = requireFolder();
    const executable = gbs.resolveExecutable(folder);
    const compilers = executable ? gbs.enumerateCompilers(executable, folder) : [];
    const configurations = util.splitCommaList((state.configurations || []).join(','));
    const descriptors = util.splitCommaList(state.compiler);
    const list = descriptors.length > 0 ? descriptors : ['msvc'];
    const moduleDirs = {};

    for (const descriptor of list) {
        // Copy modules out of gbs.out so cpptools never locks files that
        // `gbs clean` needs to delete. Use a new generation each time rather
        // than overwriting files cpptools may still have open.
        let moduleDir = options.copyModules
            ? intellisenseLib.stageModules(folder, descriptor, configurations)
            : '';
        if (!moduleDir) {
            moduleDir = intellisenseLib.findModuleCache(folder, descriptor, configurations);
        }
        if (moduleDir) {
            moduleDirs[descriptor] = moduleDir;
        }
    }

    const result = intellisenseLib.writeConfiguration(folder, state, compilers, moduleDirs);
    if (notify) {
        const names = result.configurations.map((config) => config.name).join(', ');
        vscode.window.showInformationMessage(
            `GBS: Updated C/C++ IntelliSense configuration (${names}).`
        );
    }
    return result;
}

function refreshIntellisense(options = {}) {
    if (settings().get('intellisense.autoConfigure', true)) {
        void safe(() => configureIntellisense(false, options));
    }
}

async function pickTarget(kind) {
    const folder = requireFolder();
    const available = targetsLib.filterTargets(targetsLib.discoverTargets(folder), kind);
    if (available.length === 0) {
        const label = kind === 'test' ? 'test executables' : 'executables';
        vscode.window.showWarningMessage(
            `GBS: No ${label} found under gbs.out. Build the project first.`
        );
        return undefined;
    }

    const currentPath = kind === 'test'
        ? (state.testPaths || [])[0]
        : state.executablePath;
    const items = available.map((target) => ({
        label: `$(target) ${target.name}`,
        description: targetsLib.describeTarget(target),
        detail: target.path,
        target,
        picked: util.pathsEqual(target.path, currentPath)
    }));
    items.sort((a, b) => Number(b.picked) - Number(a.picked));

    const picked = await vscode.window.showQuickPick(items, {
        placeHolder: kind === 'test' ? 'Select a test executable' : 'Select an executable',
        matchOnDescription: true,
        matchOnDetail: true
    });
    return picked ? picked.target : undefined;
}

async function pickTests() {
    const folder = requireFolder();
    const available = targetsLib.filterTargets(targetsLib.discoverTargets(folder), 'test');
    if (available.length === 0) {
        vscode.window.showWarningMessage('GBS: No test executables found under gbs.out. Build the project first.');
        return undefined;
    }

    const items = available.map((target) => ({
        label: `$(beaker) ${target.name}`,
        description: targetsLib.describeTarget(target),
        detail: target.path,
        target,
        picked: (state.testPaths || []).some((p) => util.pathsEqual(p, target.path))
    }));
    const picked = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        placeHolder: 'Select test executable(s)',
        matchOnDescription: true,
        matchOnDetail: true
    });
    if (!picked) {
        return undefined;
    }
    return picked.map((item) => item.target);
}

function isPowerShell() {
    return /pwsh|powershell/i.test(path.basename(vscode.env.shell || ''));
}

function terminalCommand(target, args) {
    const argv = util.parseArgs(args);
    if (target.wslDistro) {
        return util.commandLine(
            'wsl.exe',
            ['-d', target.wslDistro, util.toWslPath(target.path), ...argv],
            { powerShell: isPowerShell() }
        );
    }
    return util.commandLine(target.path, argv, { powerShell: isPowerShell() });
}

function runCommandsInTerminal(commands, name) {
    const terminal = vscode.window.createTerminal({
        name,
        cwd: requireFolder().uri.fsPath
    });
    terminal.show();
    const separator = isPowerShell()
        ? '; if ($LASTEXITCODE -ne 0) { throw "Command failed with exit code $LASTEXITCODE" }'
        : ' && ';
    terminal.sendText(commands.join(separator));
}

async function promptArgs(kind) {
    const key = kind === 'test' ? 'testArgs' : 'runArgs';
    const value = await vscode.window.showInputBox({
        prompt: kind === 'test' ? 'Arguments for the selected test(s)' : 'Arguments for the executable',
        placeHolder: '--filter name "quoted value"',
        value: state[key] || ''
    });
    if (value === undefined) {
        return false;
    }
    state[key] = value;
    persist();
    return true;
}

async function selectCompiler() {
    const folder = requireFolder();
    const executable = gbs.resolveExecutable(folder);
    const current = new Set(util.splitCommaList(state.compiler));
    const compilerItems = executable
        ? gbs.enumerateCompilers(executable, folder)
            .map((compiler) => Object.assign({}, compiler, {
                picked: current.has(compiler.descriptor)
            }))
        : [];

    const manual = {
        label: '$(edit) Enter compiler descriptor(s)...',
        description: 'Comma-separated, eg. msvc,clang:21.1.0',
        manual: true
    };
    const picked = await vscode.window.showQuickPick([...compilerItems, manual], {
        canPickMany: true,
        placeHolder: compilerItems.length
            ? 'Select gbs compiler(s) (multiple allowed)'
            : 'Could not run gbs enum_cl; enter compiler descriptor(s)'
    });
    if (!picked) {
        return;
    }

    let descriptors;
    if (picked.some((item) => item.manual)) {
        const text = await vscode.window.showInputBox({
            prompt: 'Compiler descriptors (cl=<descriptor>, ...)',
            placeHolder: 'msvc,clang:21.1.0',
            value: state.compiler || 'msvc'
        });
        if (text === undefined) {
            return;
        }
        descriptors = util.splitCommaList(text);
    } else {
        // An empty selection clears the override and lets gbs pick its default.
        descriptors = picked.map((item) => item.descriptor);
    }

    state.compiler = descriptors.join(',');
    persist();
    refreshIntellisense({ copyModules: true });
}

async function selectConfigurations() {
    const folder = requireFolder();
    const available = gbs.discoverConfigurations(folder, state.compiler);
    const items = available.map((name) => ({
        label: name,
        picked: (state.configurations || []).includes(name)
    }));
    const manual = {
        label: '$(edit) Type configurations...',
        description: 'Comma-separated, eg. debug,warnings',
        manual: true
    };

    const picked = await vscode.window.showQuickPick([...items, manual], {
        canPickMany: true,
        placeHolder: 'Select build configurations'
    });
    if (!picked) {
        return;
    }

    const manualPick = picked.find((item) => item.manual);
    if (manualPick) {
        const text = await vscode.window.showInputBox({
            prompt: 'Build configurations (comma-separated)',
            value: (state.configurations || []).join(',') || 'debug,warnings'
        });
        if (text === undefined) {
            return;
        }
        state.configurations = text.split(',').map((part) => part.trim()).filter(Boolean);
    } else {
        state.configurations = picked.map((item) => item.label);
    }
    persist();
    refreshIntellisense({ copyModules: true });
}

async function selectExecutable() {
    const target = await pickTarget('executable');
    if (!target) {
        return;
    }
    state.executablePath = target.path;
    persist();
}

async function selectTests() {
    const selected = await pickTests();
    if (!selected) {
        return;
    }
    state.testPaths = selected.map((target) => target.path);
    persist();
}

async function currentExecutable() {
    const all = targetsLib.discoverTargets(activeFolder);
    let target = targetsLib.findTargetByPath(all, state.executablePath);
    if (!target) {
        target = await pickTarget('executable');
        if (!target) {
            return undefined;
        }
        state.executablePath = target.path;
        persist();
    }
    return target;
}

async function currentTests() {
    const all = targetsLib.discoverTargets(activeFolder);
    const selected = (state.testPaths || [])
        .map((filePath) => targetsLib.findTargetByPath(all, filePath))
        .filter(Boolean);
    if (selected.length > 0) {
        return selected;
    }
    const picked = await pickTests();
    if (!picked || picked.length === 0) {
        return undefined;
    }
    state.testPaths = picked.map((target) => target.path);
    persist();
    return picked;
}

async function runExecutable(prompt) {
    const target = await currentExecutable();
    if (!target) {
        return;
    }
    if (prompt && !(await promptArgs('run'))) {
        return;
    }
    runCommandsInTerminal([terminalCommand(target, state.runArgs)], `gbs: ${target.name}`);
}

async function runTests(prompt) {
    const selected = await currentTests();
    if (!selected) {
        return;
    }
    if (prompt && !(await promptArgs('test'))) {
        return;
    }
    const commands = selected.map((target) => terminalCommand(target, state.testArgs));
    runCommandsInTerminal(commands, 'gbs: tests');
}

async function debugExecutable(kind, prompt) {
    if (!(await debugLib.ensureCpptools())) {
        return;
    }

    let target;
    if (kind === 'test') {
        target = await pickTarget('test');
        if (!target) {
            return;
        }
        if (!(state.testPaths || []).some((filePath) => util.pathsEqual(filePath, target.path))) {
            state.testPaths = [target.path];
            persist();
        }
    } else {
        target = await currentExecutable();
        if (!target) {
            return;
        }
    }

    if (prompt && !(await promptArgs(kind === 'test' ? 'test' : 'run'))) {
        return;
    }
    const debugArgs = kind === 'test' ? state.testArgs : state.runArgs;
    const configuration = debugLib.createDebugConfiguration(
        activeFolder,
        target,
        debugArgs,
        settings()
    );
    await vscode.debug.startDebugging(activeFolder, configuration);
}

async function showMenu() {
    const commands = [
        ['$(gear) Build (F7)', 'gbs.build'],
        ['$(sync) Rebuild', 'gbs.rebuild'],
        ['$(trash) Clean', 'gbs.clean'],
        ['$(beaker) Build & run all tests', 'gbs.buildAndTest'],
        ['$(server) Select compiler...', 'gbs.selectCompiler'],
        ['$(settings-gear) Select configurations...', 'gbs.selectConfigurations'],
        ['$(symbol-color) Configure C/C++ IntelliSense', 'gbs.configureIntellisense'],
        ['$(target) Select executable...', 'gbs.selectExecutable'],
        ['$(play) Run selected executable', 'gbs.runExecutable'],
        ['$(edit) Run executable with arguments...', 'gbs.runExecutableWithArgs'],
        ['$(debug) Debug executable (F5)', 'gbs.debug'],
        ['$(debug) Debug executable with arguments...', 'gbs.debugWithArgs'],
        ['$(checklist) Select test(s)...', 'gbs.selectTests'],
        ['$(run-all) Run selected test(s)', 'gbs.runTests'],
        ['$(edit) Run test(s) with arguments...', 'gbs.runTestsWithArgs'],
        ['$(debug) Debug a test...', 'gbs.debugTests']
    ];
    const picked = await vscode.window.showQuickPick(
        commands.map(([label, command]) => ({ label, command })),
        { placeHolder: 'gbs commands' }
    );
    if (picked) {
        await vscode.commands.executeCommand(picked.command);
    }
}

async function activate(context) {
    extensionContext = context;
    activeFolder = gbs.detectFolder(vscode.workspace.workspaceFolders);
    state = gbs.validateState(gbs.loadState(context, activeFolder), activeFolder);

    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    statusBarItem.command = 'gbs.showMenu';
    context.subscriptions.push(statusBarItem);

    registerCommand('gbs.build', () => runGbsTask('build'));
    registerCommand('gbs.rebuild', () => runGbsTask('rebuild'));
    registerCommand('gbs.clean', () => runGbsTask('clean'));
    registerCommand('gbs.buildAndTest', () => runGbsTask('buildAndTest'));
    registerCommand('gbs.selectCompiler', selectCompiler);
    registerCommand('gbs.selectConfigurations', selectConfigurations);
    registerCommand('gbs.configureIntellisense',
        () => configureIntellisense(true, { copyModules: true }));
    registerCommand('gbs.selectExecutable', selectExecutable);
    registerCommand('gbs.runExecutable', () => runExecutable(false));
    registerCommand('gbs.runExecutableWithArgs', () => runExecutable(true));
    registerCommand('gbs.debug', () => debugExecutable('executable', false));
    registerCommand('gbs.debugWithArgs', () => debugExecutable('executable', true));
    registerCommand('gbs.selectTests', selectTests);
    registerCommand('gbs.runTests', () => runTests(false));
    registerCommand('gbs.runTestsWithArgs', () => runTests(true));
    registerCommand('gbs.debugTests', () => debugExecutable('test', false));
    registerCommand('gbs.showMenu', showMenu);
    registerCommand('gbs.pickExecutable', async () => {
        const target = await pickTarget('executable');
        return target ? target.path : undefined;
    });

    tasksLib.registerTaskProvider(context, () => activeFolder, () => state);
    debugLib.registerDebugProvider(context, {
        getFolder: () => activeFolder,
        getState: () => state,
        discoverTargets: (folder) => targetsLib.discoverTargets(folder),
        pickTarget
    });

    context.subscriptions.push(vscode.tasks.onDidEndTask((event) => {
        const definition = event.execution.task.definition;
        if (definition && definition.type === 'gbs') {
            refreshStatus();
            // Module files change every build; stage fresh copies and point
            // cpptools at them so it never holds gbs.out files open.
            const kind = definition.command || 'build';
            if (['build', 'rebuild', 'buildAndTest'].includes(kind)) {
                refreshIntellisense({ copyModules: true });
            }
        }
    }));
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('gbs')) {
            void updateContexts();
        }
    }));
    context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => {
        activeFolder = gbs.detectFolder(vscode.workspace.workspaceFolders);
        state = gbs.validateState(gbs.loadState(extensionContext, activeFolder), activeFolder);
        void updateContexts();
    }));

    await updateContexts();
    if (activeFolder) {
        refreshIntellisense({ copyModules: true });
    }
}

function deactivate() {
    // All disposables are registered with the extension context.
}

module.exports = { activate, deactivate };
