'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const vscode = require('vscode');
const { splitCommaList } = require('./util');
const { normalizeListedEntry } = require('./listable');

function stateKey(folder) {
    return `gbs:${folder ? folder.uri.fsPath : 'none'}`;
}

function defaultState() {
    return {
        compiler: '',
        configurations: [],
        executablePath: '',
        testPaths: [],
        testCases: [],
        benchmarkCases: [],
        runArgs: '',
        testArgs: ''
    };
}

function loadState(context, folder) {
    const saved = context.workspaceState.get(stateKey(folder), {});
    const config = getSettings(folder);
    const fromSettings = {
        compiler: config.get('compiler', 'msvc'),
        configurations: (config.get('configurations', ['debug', 'warnings']) || []).slice(),
        runArgs: config.get('runArguments', ''),
        testArgs: config.get('testArguments', '')
    };
    return Object.assign(defaultState(), fromSettings, saved);
}

function saveState(context, folder, state) {
    void context.workspaceState.update(stateKey(folder), state);
}

/** Drop selections whose files no longer exist (eg. after a clean build). */
function validateState(state, folder) {
    if (!folder) {
        return state;
    }
    const root = path.join(folder.uri.fsPath, 'gbs.out');
    const existsUnderOut = (file) => {
        if (!file) {
            return false;
        }
        const resolved = path.resolve(file);
        return resolved.startsWith(root) && fs.existsSync(resolved);
    };

    if (state.executablePath && !existsUnderOut(state.executablePath)) {
        state.executablePath = '';
    }
    state.testPaths = (state.testPaths || []).filter(existsUnderOut);
    state.testCases = (state.testCases || [])
        .map(normalizeListedEntry)
        .filter((entry) => entry && typeof entry.name === 'string' && existsUnderOut(entry.path));
    state.benchmarkCases = (state.benchmarkCases || [])
        .map(normalizeListedEntry)
        .filter((entry) => entry && typeof entry.name === 'string' && entry.name && existsUnderOut(entry.path));
    return state;
}

function getSettings(folder) {
    return vscode.workspace.getConfiguration('gbs', folder);
}

function expandVariables(value, folder) {
    if (!value) {
        return value;
    }
    const folderPath = folder ? folder.uri.fsPath : '';
    return String(value)
        .replace(/\$\{workspaceFolder\}/g, folderPath)
        .replace(/\$\{env:([^}]+)\}/g, (_, name) => process.env[name] || '');
}

function findOnPath(command) {
    const pathVar = process.env.PATH || process.env.Path || '';
    for (const dir of pathVar.split(path.delimiter).filter(Boolean)) {
        const candidate = path.join(dir, command);
        try {
            if (fs.existsSync(candidate)) {
                return candidate;
            }
        } catch {
            // Ignore inaccessible PATH entries.
        }
    }
    return undefined;
}

/** Locate the gbs binary. Returns an executable path or undefined. */
function resolveExecutable(folder) {
    if (!folder) {
        return undefined;
    }
    const root = folder.uri.fsPath;
    const configured = expandVariables(getSettings(folder).get('executable', ''), folder);
    // Prefer the workspace's freshly built gbs over GBS_BIN, which can point at
    // an old install and silently build with outdated behaviour.
    const candidates = [
        configured,
        path.join(root, 'out', 'build', 'x64-debug', 'gbs.exe'),
        path.join(root, 'out', 'build', 'x64-release', 'gbs.exe'),
        path.join(root, 'out', 'build', 'x64-debug', 'gbs'),
        process.env.GBS_BIN,
        path.join(root, 'gbs.exe'),
        path.join(root, 'gbs')
    ].filter(Boolean);

    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                return path.resolve(candidate);
            }
        } catch {
            // Keep looking.
        }
    }

    return findOnPath(process.platform === 'win32' ? 'gbs.exe' : 'gbs');
}

/** Run `gbs enum_cl` and turn its output into compiler descriptors. */
function enumerateCompilers(executable, folder) {
    if (!executable || !folder) {
        return [];
    }

    let output;
    try {
        const result = childProcess.spawnSync(executable, ['enum_cl'], {
            cwd: folder.uri.fsPath,
            encoding: 'utf8',
            timeout: 20000,
            windowsHide: true
        });
        output = `${result.stdout || ''}\n${result.stderr || ''}`;
    } catch {
        return [];
    }

    const compilers = [];
    const seen = new Set();
    let group = '';

    for (const rawLine of output.split(/\r?\n/)) {
        const line = rawLine.trimEnd();
        const groupMatch = /^<gbs>\s{2,}(.+?):\s*$/.exec(line);
        if (groupMatch) {
            group = groupMatch[1].trim();
            continue;
        }

        const versionMatch = /^<gbs>\s+(\d+(?:\.\d+){0,2})\s+-\s+(.+?)(?:\s+\[wsl:([^\]]+)\])?\s*$/.exec(line);
        if (!versionMatch || !group) {
            continue;
        }

        const version = versionMatch[1];
        const dir = versionMatch[2].trim();
        const wslDistro = versionMatch[3] || (group.includes('/') ? group.split('/').slice(1).join('/') : undefined);
        // msvc output folders use the toolset version, not the compiler
        // version printed by enum_cl, so let gbs pick the newest toolset.
        const descriptor = group === 'msvc' ? 'msvc' : (version ? `${group}:${version}` : group);
        if (seen.has(descriptor)) {
            continue;
        }
        seen.add(descriptor);

        compilers.push({
            label: `${group} ${version}${wslDistro ? ` [wsl:${wslDistro}]` : ''}`,
            descriptor,
            group,
            name: group.split('/')[0],
            version,
            dir,
            wslDistro
        });
    }

    return compilers.sort((a, b) => a.label.localeCompare(b.label));
}

/** Discover response files that can be passed to `config=`. */
function discoverConfigurations(folder, descriptor) {
    if (!folder) {
        return [];
    }
    const firstDescriptor = splitCommaList(descriptor)[0] || '';
    const compilerName = firstDescriptor.split(':')[0].split('/')[0];
    const responseDir = path.join(folder.uri.fsPath, '.gbs', compilerName);
    let entries;
    try {
        entries = fs.readdirSync(responseDir, { withFileTypes: true });
    } catch {
        return [];
    }

    const reserved = new Set(['_shared', 'liblist', 'modules', 'src_includes']);
    const builtinOrder = ['debug', 'release', 'analyze', 'warnings'];
    const configs = entries
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .filter((name) => !reserved.has(name.toLowerCase()))
        .filter((name) => !/_objlist$/i.test(name))
        .sort((a, b) => {
            const ai = builtinOrder.indexOf(a.toLowerCase());
            const bi = builtinOrder.indexOf(b.toLowerCase());
            if (ai !== -1 || bi !== -1) {
                return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
            }
            return a.localeCompare(b);
        });

    return configs;
}

/** Build the argument vector for a gbs invocation. */
function buildArguments(state, kind) {
    const args = [];
    const config = (state.configurations || []).filter(Boolean).join(',');

    if (kind === 'clean') {
        return ['clean'];
    }
    if (kind === 'rebuild') {
        args.push('clean');
    }
    if (state.compiler) {
        args.push(`cl=${state.compiler}`);
    }
    if (config) {
        args.push(`config=${config}`);
    }
    args.push('build');
    if (kind === 'buildAndTest' || kind === 'test') {
        args.push('unittest');
    }
    return args;
}

const MATCHER_ALIASES = {
    '$msvc': '$gbs-msvc',
    '$mscompile': '$gbs-msvc',
    'gbs-msvc': '$gbs-msvc',
    '$gcc': '$gbs-gcc',
    'gbs-gcc': '$gbs-gcc',
    '$clang': '$gbs-clang',
    'gbs-clang': '$gbs-clang'
};

function normalizeMatcher(name) {
    const text = String(name || '').trim();
    return MATCHER_ALIASES[text.toLowerCase()] || text;
}

/** Select the matchers contributed by this extension for the active compiler(s). */
function problemMatchersFor(compiler, override) {
    if (override) {
        return splitCommaList(override).map(normalizeMatcher);
    }

    const names = splitCommaList(compiler)
        .map((descriptor) => descriptor.split(':')[0].split('/')[0]);
    const matchers = names.map((name) => {
        if (name === 'clang') {
            return '$gbs-clang';
        }
        if (name === 'gcc') {
            return '$gbs-gcc';
        }
        return '$gbs-msvc';
    });
    const unique = [...new Set(matchers)];
    if (unique.length > 0) {
        return unique;
    }
    return [process.platform === 'win32' ? '$gbs-msvc' : '$gbs-gcc'];
}

function problemMatcherFor(compiler, override) {
    return problemMatchersFor(compiler, override)[0];
}

function looksLikeGbsWorkspace(folderPath) {
    try {
        if (fs.existsSync(path.join(folderPath, '.gbs')) ||
            fs.existsSync(path.join(folderPath, 'gbs.out'))) {
            return true;
        }
        for (const entry of fs.readdirSync(folderPath, { withFileTypes: true })) {
            if (entry.isDirectory() && fs.existsSync(path.join(folderPath, entry.name, 'src'))) {
                return true;
            }
        }
    } catch {
        // Unreadable folder; not a gbs workspace from our point of view.
    }
    return false;
}

function detectFolder(workspaceFolders) {
    const folders = workspaceFolders || [];
    for (const folder of folders) {
        if (looksLikeGbsWorkspace(folder.uri.fsPath)) {
            return folder;
        }
    }
    return folders[0];
}

module.exports = {
    loadState,
    saveState,
    validateState,
    getSettings,
    expandVariables,
    resolveExecutable,
    enumerateCompilers,
    discoverConfigurations,
    buildArguments,
    problemMatchersFor,
    problemMatcherFor,
    looksLikeGbsWorkspace,
    detectFolder
};
