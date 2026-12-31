'use strict';

const vscode = require('vscode');
const path = require('path');
const util = require('./lib/util');
const gbs = require('./lib/gbs');
const targetsLib = require('./lib/targets');
const tasksLib = require('./lib/tasks');
const debugLib = require('./lib/debug');
const intellisenseLib = require('./lib/intellisense');
const testcasesLib = require('./lib/testcases');
const benchmarksLib = require('./lib/benchmarks');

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
    const testCount = (state.testCases && state.testCases.length) ||
        (state.testPaths || []).length;
    const benchmarkCount = (state.benchmarkCases && state.benchmarkCases.length) || 0;
    statusBarItem.text = `$(tools) gbs: ${compiler} · ${target}`;
    statusBarItem.tooltip = [
        `Compiler: ${state.compiler || '(gbs default)'}`,
        `Configuration: ${config}`,
        `Executable: ${state.executablePath || '(none selected)'}`,
        `Tests: ${testCount}`,
        `Benchmarks: ${benchmarkCount}`,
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

function matchesCompilerTarget(target, descriptor) {
    const first = String(descriptor || '').trim();
    const family = first.split(/[:/]/)[0];
    if (family && target.compilerName !== family) {
        return false;
    }
    const wantedVersion = first.includes(':') ? first.split(':')[1] : '';
    const wantedDistro = first.includes('/')
        ? first.split('/').slice(1).join('/').split(':')[0]
        : '';
    if (wantedVersion && target.compilerVersion && target.compilerVersion !== wantedVersion) {
        return false;
    }
    if (wantedDistro && target.wslDistro !== wantedDistro) {
        return false;
    }
    return true;
}

function matchesCurrentSelection(target) {
    const configs = (state.configurations || []).filter(Boolean);
    if (configs.length > 0 && target.configDir !== configs.join('_')) {
        return false;
    }
    const descriptors = util.splitCommaList(state.compiler);
    if (descriptors.length === 0) {
        return true;
    }
    return descriptors.some((descriptor) => matchesCompilerTarget(target, descriptor));
}

function discoverSelectedTargets(folder, kind) {
    return targetsLib
        .filterTargets(targetsLib.discoverTargets(folder), kind)
        .filter(matchesCurrentSelection);
}

async function pickTarget(kind) {
    const folder = requireFolder();
    const available = discoverSelectedTargets(folder, kind);
    if (available.length === 0) {
        const label = kind === 'test' ? 'test executables' : 'executables';
        vscode.window.showWarningMessage(
            `GBS: No ${label} found for the selected compiler/configuration under gbs.out. Build the project first.`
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

function discoverTestCases(folder) {
    const available = discoverSelectedTargets(folder, 'test');
    const cases = [];
    for (const target of available) {
        const names = testcasesLib.listTestCases(target, { cwd: folder.uri.fsPath });
        if (names.length === 0) {
            // Older test binaries do not support --list-tests. Treat the whole
            // executable as one selectable entry.
            cases.push({ target, file: '', name: '' });
        } else {
            for (const entry of names) {
                cases.push({ target, file: entry.file, name: entry.name });
            }
        }
    }
    return cases;
}

function testSelectionSaved(item) {
    const cases = state.testCases || [];
    const pathMatches = (entry) => util.pathsEqual(entry.path, item.target.path);
    if (item.name) {
        return cases.some((entry) =>
            pathMatches(entry) &&
            entry.name === item.name &&
            (entry.file || '') === (item.file || ''));
    }
    return cases.some((entry) => pathMatches(entry) && !entry.name) ||
        (state.testPaths || []).some((filePath) =>
            util.pathsEqual(filePath, item.target.path));
}

function saveTestSelection(selection) {
    state.testCases = selection.map((item) => ({
        path: item.target.path,
        file: item.file || '',
        name: item.name || ''
    }));
    state.testPaths = [...new Set(selection.map((item) => item.target.path))];
    persist();
}

function storedTestSelection(all) {
    const savedCases = (state.testCases || [])
        .map((entry) => {
            const target = targetsLib.findTargetByPath(all, entry.path);
            return target
                ? { target, file: entry.file || '', name: entry.name || '' }
                : undefined;
        })
        .filter(Boolean);
    if (savedCases.length > 0) {
        return savedCases;
    }
    return (state.testPaths || [])
        .map((filePath) => targetsLib.findTargetByPath(all, filePath))
        .filter(Boolean)
        .map((target) => ({ target, file: '', name: '' }));
}

async function pickTests() {
    const folder = requireFolder();
    const available = discoverTestCases(folder);
    if (available.length === 0) {
        vscode.window.showWarningMessage('GBS: No test executables found for the selected compiler/configuration under gbs.out. Build the project first.');
        return undefined;
    }

    const items = available.map((item) => ({
        label: item.name
            ? item.file
                ? `$(beaker) ${item.file}: ${item.name}`
                : `$(beaker) ${item.name}`
            : `$(beaker) ${item.target.name} (all tests)`,
        description: item.name
            ? `${item.target.name} · ${targetsLib.describeTarget(item.target)}`
            : targetsLib.describeTarget(item.target),
        detail: item.target.path,
        target: item.target,
        file: item.file,
        name: item.name,
        picked: testSelectionSaved(item)
    }));
    items.sort((a, b) =>
        Number(b.picked) - Number(a.picked) ||
        (a.file || '').localeCompare(b.file || '') ||
        (a.name || a.target.name).localeCompare(b.name || b.target.name));

    const picked = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        placeHolder: 'Select test case(s)',
        matchOnDescription: true,
        matchOnDetail: true
    });
    if (!picked) {
        return undefined;
    }
    return picked.map((item) => ({ target: item.target, file: item.file, name: item.name }));
}

function discoverBenchmarkCases(folder) {
    const available = discoverSelectedTargets(folder, 'test');
    const cases = [];
    for (const target of available) {
        for (const entry of benchmarksLib.listBenchmarks(target, { cwd: folder.uri.fsPath })) {
            cases.push({ target, file: entry.file, name: entry.name });
        }
    }
    return cases;
}

function benchmarkSelectionSaved(item) {
    return (state.benchmarkCases || []).some((entry) =>
        entry.name === item.name &&
        (entry.file || '') === (item.file || '') &&
        util.pathsEqual(entry.path, item.target.path));
}

function saveBenchmarkSelection(selection) {
    state.benchmarkCases = selection.map((item) => ({
        path: item.target.path,
        file: item.file || '',
        name: item.name
    }));
    persist();
}

function storedBenchmarkSelection(all) {
    return (state.benchmarkCases || [])
        .map((entry) => {
            const target = targetsLib.findTargetByPath(all, entry.path);
            return target && entry.name
                ? { target, file: entry.file || '', name: entry.name }
                : undefined;
        })
        .filter(Boolean);
}

async function pickBenchmarks() {
    const folder = requireFolder();
    const available = discoverBenchmarkCases(folder);
    if (available.length === 0) {
        vscode.window.showWarningMessage('GBS: No benchmarks found for the selected compiler/configuration. Build the project with the current gstd first.');
        return undefined;
    }

    const items = available.map((item) => ({
        label: item.file
            ? `$(dashboard) ${item.file}: ${item.name}`
            : `$(dashboard) ${item.name}`,
        description: `${item.target.name} · ${targetsLib.describeTarget(item.target)}`,
        detail: item.target.path,
        target: item.target,
        file: item.file,
        name: item.name,
        picked: benchmarkSelectionSaved(item)
    }));
    items.sort((a, b) =>
        Number(b.picked) - Number(a.picked) ||
        (a.file || '').localeCompare(b.file || '') ||
        a.name.localeCompare(b.name));

    const picked = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        placeHolder: 'Select benchmark(s)',
        matchOnDescription: true,
        matchOnDetail: true
    });
    if (!picked) {
        return undefined;
    }
    return picked.map((item) => ({ target: item.target, file: item.file, name: item.name }));
}

function shellKind() {
    const shell = path.basename(vscode.env.shell || '').toLowerCase();
    if (/pwsh|powershell/.test(shell)) {
        return 'powershell';
    }
    if (/^cmd(\.exe)?$/.test(shell)) {
        return 'cmd';
    }
    return 'posix';
}

function isPowerShell() {
    return shellKind() === 'powershell';
}

function clearCommand() {
    switch (shellKind()) {
        case 'powershell': return 'Clear-Host';
        case 'cmd': return 'cls';
        default: return 'clear';
    }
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

function terminalName(label) {
    const folder = path.basename(requireFolder().uri.fsPath);
    return `gbs: ${folder} ${label}`;
}

function runCommandsInTerminal(commands, name) {
    const reuse = settings().get('terminal.reuse', true);
    let terminal = reuse
        ? vscode.window.terminals.find((item) =>
            item.name === name && item.exitStatus === undefined)
        : undefined;
    if (!terminal) {
        terminal = vscode.window.createTerminal({
            name,
            cwd: requireFolder().uri.fsPath
        });
    }
    terminal.show();
    if (settings().get('terminal.clear', true)) {
        terminal.sendText(clearCommand());
    }
    const separator = isPowerShell()
        ? '; if ($LASTEXITCODE -ne 0) { throw "Command failed with exit code $LASTEXITCODE" }; '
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
    saveTestSelection(selected);
}

async function selectBenchmarks() {
    const selected = await pickBenchmarks();
    if (!selected) {
        return;
    }
    saveBenchmarkSelection(selected);
}

async function currentExecutable() {
    const all = discoverSelectedTargets(activeFolder, 'executable');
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
    const all = discoverSelectedTargets(activeFolder, 'test');
    const saved = storedTestSelection(all);
    if (saved.length > 0) {
        return saved;
    }
    const picked = await pickTests();
    if (!picked || picked.length === 0) {
        return undefined;
    }
    saveTestSelection(picked);
    return picked;
}

function testCommands(selection) {
    return testcasesLib.groupSelection(selection).map(({ target, items }) =>
        terminalCommand(target, testcasesLib.testArguments(items, state.testArgs)));
}

async function currentBenchmarks() {
    const all = discoverSelectedTargets(activeFolder, 'test');
    const saved = storedBenchmarkSelection(all);
    if (saved.length > 0) {
        return saved;
    }
    const picked = await pickBenchmarks();
    if (!picked || picked.length === 0) {
        return undefined;
    }
    saveBenchmarkSelection(picked);
    return picked;
}

function benchmarkCommands(selection) {
    return benchmarksLib.groupSelection(selection).map(({ target, items }) =>
        terminalCommand(target, benchmarksLib.benchmarkArguments(items)));
}

async function runExecutable(prompt) {
    const target = await currentExecutable();
    if (!target) {
        return;
    }
    if (prompt && !(await promptArgs('run'))) {
        return;
    }
    runCommandsInTerminal([terminalCommand(target, state.runArgs)], terminalName(target.name));
}

async function runTests(prompt) {
    const selected = await currentTests();
    if (!selected) {
        return;
    }
    if (prompt && !(await promptArgs('test'))) {
        return;
    }
    runCommandsInTerminal(testCommands(selected), terminalName('tests'));
}

function runTestsAfterBuild() {
    if (!activeFolder) {
        return;
    }

    const all = discoverSelectedTargets(activeFolder, 'test');
    const saved = storedTestSelection(all);
    const selection = saved.length > 0
        ? saved
        : all.map((target) => ({ target, file: '', name: '' }));
    if (selection.length === 0) {
        return;
    }

    // No prompt here: automatic runs must stay unattended and reuse the same
    // named terminal as the manual test command.
    runCommandsInTerminal(testCommands(selection), terminalName('tests'));
}

async function runBenchmarks() {
    const selected = await currentBenchmarks();
    if (!selected) {
        return;
    }
    runCommandsInTerminal(benchmarkCommands(selected), terminalName('benchmarks'));
}

function runBenchmarksAfterBuild() {
    if (!activeFolder) {
        return;
    }

    const all = discoverSelectedTargets(activeFolder, 'test');
    const saved = storedBenchmarkSelection(all);
    const selection = saved.length > 0 ? saved : discoverBenchmarkCases(activeFolder);
    if (selection.length === 0) {
        return;
    }

    runCommandsInTerminal(benchmarkCommands(selection), terminalName('benchmarks'));
}

async function debugExecutable(prompt) {
    if (!(await debugLib.ensureCpptools())) {
        return;
    }

    const target = await currentExecutable();
    if (!target) {
        return;
    }

    if (prompt && !(await promptArgs('run'))) {
        return;
    }
    const configuration = debugLib.createDebugConfiguration(
        activeFolder,
        target,
        state.runArgs,
        settings()
    );
    await vscode.debug.startDebugging(activeFolder, configuration);
}

async function debugSelectedTests(prompt) {
    if (!(await debugLib.ensureCpptools())) {
        return;
    }

    const selected = await currentTests();
    if (!selected) {
        return;
    }

    const groups = testcasesLib.groupSelection(selected);
    let group = groups[0];
    if (groups.length > 1) {
        const picked = await vscode.window.showQuickPick(
            groups.map((item) => ({
                label: `$(target) ${item.target.name}`,
                description: `${targetsLib.describeTarget(item.target)} · ${item.names.length} test(s)`,
                detail: item.target.path,
                group: item
            })),
            { placeHolder: 'Which test executable do you want to debug?' }
        );
        if (!picked) {
            return;
        }
        group = picked.group;
    }

    if (prompt && !(await promptArgs('test'))) {
        return;
    }
    const configuration = debugLib.createDebugConfiguration(
        activeFolder,
        group.target,
        testcasesLib.testArguments(group.items, state.testArgs),
        settings()
    );
    await vscode.debug.startDebugging(activeFolder, configuration);
}

async function toggleBooleanSetting(key, label) {
    const config = settings();
    const enabled = config.get(key, false);
    const target = vscode.workspace.workspaceFolders &&
        vscode.workspace.workspaceFolders.length > 1
        ? vscode.ConfigurationTarget.WorkspaceFolder
        : vscode.ConfigurationTarget.Workspace;
    try {
        await config.update(key, !enabled, target);
    } catch {
        // Fallback for single-folder windows where workspace settings may not
        // be writable in the expected scope.
        await config.update(key, !enabled, vscode.ConfigurationTarget.Global);
    }
    vscode.window.showInformationMessage(
        `GBS: ${label} ${!enabled ? 'enabled' : 'disabled'}.`
    );
}

async function toggleRunTestsAfterBuild() {
    return toggleBooleanSetting('build.runTestsAfterBuild', 'Run tests after build');
}

async function toggleRunBenchmarksAfterBuild() {
    return toggleBooleanSetting('build.runBenchmarksAfterBuild', 'Run benchmarks after build');
}

async function showMenu() {
    const autoTest = settings().get('build.runTestsAfterBuild', false);
    const autoBenchmark = settings().get('build.runBenchmarksAfterBuild', false);
    const commands = [
        ['$(gear) Build (F7)', 'gbs.build'],
        ['$(sync) Rebuild (Ctrl+F7)', 'gbs.rebuild'],
        ['$(trash) Clean', 'gbs.clean'],
        ['$(beaker) Build & run all tests', 'gbs.buildAndTest'],
        [`${autoTest ? '$(check)' : '$(chrome-minimize)'} Run tests after build`, 'gbs.toggleRunTestsAfterBuild', autoTest ? 'Enabled' : 'Disabled'],
        [`${autoBenchmark ? '$(check)' : '$(chrome-minimize)'} Run benchmarks after build`, 'gbs.toggleRunBenchmarksAfterBuild', autoBenchmark ? 'Enabled' : 'Disabled'],
        ['$(server) Select compiler...', 'gbs.selectCompiler'],
        ['$(settings-gear) Select configurations...', 'gbs.selectConfigurations'],
        ['$(symbol-color) Configure C/C++ IntelliSense', 'gbs.configureIntellisense'],
        ['$(target) Select executable...', 'gbs.selectExecutable'],
        ['$(play) Run selected executable', 'gbs.runExecutable'],
        ['$(edit) Run executable with arguments...', 'gbs.runExecutableWithArgs'],
        ['$(debug) Debug executable (F5)', 'gbs.debug'],
        ['$(debug) Debug executable with arguments...', 'gbs.debugWithArgs'],
        ['$(checklist) Select test(s)...', 'gbs.selectTests'],
        ['$(run-all) Run selected test(s) (F6)', 'gbs.runTests'],
        ['$(edit) Run test(s) with arguments...', 'gbs.runTestsWithArgs'],
        ['$(debug) Debug selected test(s) (Shift+F5)', 'gbs.debugTests'],
        ['$(dashboard) Select benchmark(s)...', 'gbs.selectBenchmarks'],
        ['$(dashboard) Run selected benchmark(s) (F8)', 'gbs.runBenchmarks']
    ];
    const picked = await vscode.window.showQuickPick(
        commands.map(([label, command, description]) => ({ label, command, description })),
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
    registerCommand('gbs.debug', () => debugExecutable(false));
    registerCommand('gbs.debugWithArgs', () => debugExecutable(true));
    registerCommand('gbs.selectTests', selectTests);
    registerCommand('gbs.runTests', () => runTests(false));
    registerCommand('gbs.runTestsWithArgs', () => runTests(true));
    registerCommand('gbs.debugTests', () => debugSelectedTests(false));
    registerCommand('gbs.selectBenchmarks', selectBenchmarks);
    registerCommand('gbs.runBenchmarks', runBenchmarks);
    registerCommand('gbs.toggleRunTestsAfterBuild', toggleRunTestsAfterBuild);
    registerCommand('gbs.toggleRunBenchmarksAfterBuild', toggleRunBenchmarksAfterBuild);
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
            if (kind === 'clean') {
                testcasesLib.clearTestCache();
                benchmarksLib.clearBenchmarkCache();
            }
            if (['build', 'rebuild', 'buildAndTest'].includes(kind)) {
                refreshIntellisense({ copyModules: true });
            }
        }
    }));
    context.subscriptions.push(vscode.tasks.onDidEndTaskProcess((event) => {
        const execution = event.execution || {};
        const task = execution.task || {};
        const autoTests = settings().get('build.runTestsAfterBuild', false);
        if (tasksLib.shouldRunTestsAfterBuild(task.definition, event.exitCode, autoTests)) {
            void safe(() => runTestsAfterBuild());
        }
        const autoBenchmarks = settings().get('build.runBenchmarksAfterBuild', false);
        if (tasksLib.shouldRunBenchmarksAfterBuild(task.definition, event.exitCode, autoBenchmarks)) {
            void safe(() => runBenchmarksAfterBuild());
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
