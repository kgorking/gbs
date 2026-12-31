'use strict';

const path = require('path');
const vscode = require('vscode');
const util = require('./util');
const gbs = require('./gbs');
const targets = require('./targets');

function folderPathOf(folder) {
    return folder && folder.uri ? folder.uri.fsPath : folder;
}

/** Build a target description from a program path in a launch configuration. */
function inferTarget(folder, program) {
    const folderPath = folderPathOf(folder);
    const absolute = path.isAbsolute(program)
        ? program
        : path.resolve(folderPath, program);
    const relative = path.relative(path.join(folderPath, 'gbs.out'), absolute);
    const parts = relative.startsWith('..') ? [] : relative.split(path.sep);
    const compilerDir = parts.length >= 2 ? parts[0] : '';
    const configDir = parts.length >= 2 ? parts[1] : '';
    const compiler = util.parseCompilerDir(compilerDir);
    const name = path.basename(absolute).replace(/\.exe$/i, '');

    return {
        kind: name.startsWith('tests.') ? 'test' : 'executable',
        name,
        path: absolute,
        compilerDir,
        configDir,
        config: util.displayConfig(configDir),
        compilerName: compiler.name,
        compilerVersion: compiler.version,
        wslDistro: compiler.wslDistro
    };
}

/** Translate a discovered gbs target into a C/C++ debug configuration. */
function createDebugConfiguration(folder, target, args, settings) {
    const folderPath = folderPathOf(folder);
    const config = settings || gbs.getSettings(folder);
    const debugArgs = util.parseArgs(args === undefined || args === null ? '' : args);
    const common = {
        name: `gbs: ${target.name}`,
        request: 'launch',
        args: debugArgs,
        cwd: target.wslDistro ? util.toWslPath(folderPath) : folderPath,
        console: 'integratedTerminal',
        stopAtEntry: false,
        internalConsoleOptions: 'neverOpen'
    };

    if (target.wslDistro) {
        return Object.assign(common, {
            type: 'cppdbg',
            program: util.toWslPath(target.path),
            MIMode: 'gdb',
            miDebuggerPath: '/usr/bin/gdb',
            pipeTransport: {
                pipeCwd: folderPath,
                pipeProgram: 'wsl.exe',
                pipeArgs: ['-d', target.wslDistro],
                debuggerPath: '/usr/bin/gdb',
                pipeEnv: {},
                quoteArgs: false
            },
            sourceFileMap: {
                [util.toWslPath(folderPath)]: folderPath
            }
        });
    }

    if (target.compilerName === 'msvc' && process.platform === 'win32') {
        return Object.assign(common, {
            type: 'cppvsdbg',
            program: target.path
        });
    }

    const miMode = config.get('debug.mimode', '') || 'gdb';
    const miDebuggerPath = config.get('debug.miDebuggerPath', '') ||
        (process.platform === 'win32' ? 'gdb.exe' : '/usr/bin/gdb');

    return Object.assign(common, {
        type: 'cppdbg',
        program: target.path,
        MIMode: miMode,
        miDebuggerPath,
        setupCommands: [{
            text: '-enable-pretty-printing',
            description: 'Enable pretty-printing for gdb',
            ignoreFailures: true
        }]
    });
}

async function ensureCpptools() {
    if (vscode.extensions.getExtension('ms-vscode.cpptools')) {
        return true;
    }
    const answer = await vscode.window.showErrorMessage(
        'GBS debugging requires the C/C++ extension (ms-vscode.cpptools).',
        'Install',
        'Cancel'
    );
    if (answer !== 'Install') {
        return false;
    }
    await vscode.commands.executeCommand('workbench.extensions.installExtension', 'ms-vscode.cpptools');
    return true;
}

/** Contribute `type: "gbs"` launch configurations and resolve them. */
function registerDebugProvider(context, callbacks) {
    const provider = {
        provideDebugConfigurations(folder) {
            const activeFolder = folder || callbacks.getFolder();
            if (!activeFolder) {
                return [];
            }
            const all = callbacks.discoverTargets(activeFolder);
            if (all.length === 0) {
                return [{
                    type: 'gbs',
                    request: 'launch',
                    name: 'gbs: build first, then debug',
                    program: ''
                }];
            }
            const state = callbacks.getState() || {};
            const config = gbs.getSettings(activeFolder);
            return all.map((target) => createDebugConfiguration(
                activeFolder,
                target,
                target.kind === 'test' ? state.testArgs : state.runArgs,
                config
            ));
        },
        async resolveDebugConfiguration(folder, debugConfiguration) {
            if (!debugConfiguration || debugConfiguration.type !== 'gbs') {
                return debugConfiguration;
            }

            const activeFolder = folder || callbacks.getFolder();
            if (!activeFolder) {
                return undefined;
            }

            let target;
            if (debugConfiguration.program) {
                const all = callbacks.discoverTargets(activeFolder);
                target = targets.findTargetByPath(all, debugConfiguration.program) ||
                    inferTarget(activeFolder, debugConfiguration.program);
            } else {
                target = await callbacks.pickTarget(debugConfiguration.kind || 'executable');
            }
            if (!target) {
                return undefined;
            }

            const state = callbacks.getState() || {};
            const args = debugConfiguration.args !== undefined
                ? debugConfiguration.args
                : (target.kind === 'test' ? state.testArgs : state.runArgs);
            const resolved = createDebugConfiguration(
                activeFolder,
                target,
                args,
                gbs.getSettings(activeFolder)
            );
            if (debugConfiguration.name && debugConfiguration.name !== 'gbs') {
                resolved.name = debugConfiguration.name;
            }
            return resolved;
        }
    };

    const disposable = vscode.debug.registerDebugConfigurationProvider('gbs', provider);
    context.subscriptions.push(disposable);
    return disposable;
}

module.exports = {
    createDebugConfiguration,
    ensureCpptools,
    inferTarget,
    registerDebugProvider
};
