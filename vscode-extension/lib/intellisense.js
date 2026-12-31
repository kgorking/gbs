'use strict';

const fs = require('fs');
const path = require('path');
const util = require('./util');

const GENERATED_PREFIX = 'gbs: ';
const MODULE_CACHE_ROOT = path.join('.vscode', 'gbs', 'modules');
const MODULE_MANIFEST = 'gbs-modules.json';
const MAX_MODULE_GENERATIONS = 2;
let stagingCounter = 0;

function folderPathOf(folder) {
    return folder && folder.uri ? folder.uri.fsPath : folder;
}

function slash(filePath) {
    return String(filePath).replace(/\\/g, '/');
}

function absolutePath(folderPath, value) {
    const text = String(value || '').trim();
    if (!text) {
        return '';
    }
    // Preserve WSL/POSIX paths. path.resolve() would turn /usr/include into
    // C:\usr\include on Windows hosts.
    if (text.startsWith('/') && !text.startsWith('//')) {
        return slash(text);
    }
    return slash(path.resolve(folderPath, text));
}

function unique(values) {
    return [...new Set(values.filter(Boolean))];
}

function readFile(file) {
    try {
        return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    } catch {
        return '';
    }
}

function readArguments(file) {
    const text = readFile(file);
    if (!text) {
        return [];
    }
    try {
        return util.parseArgs(text);
    } catch {
        return [];
    }
}

function compilerFamily(descriptor) {
    const first = util.splitCommaList(descriptor)[0] || '';
    return first.split(':')[0].split('/')[0].toLowerCase();
}

function compilerLabel(descriptor) {
    const family = compilerFamily(descriptor);
    const first = util.splitCommaList(descriptor)[0] || '';
    const parts = first.split(':');
    const distro = first.includes('/') ? first.split('/').slice(1)[0].split(':')[0] : '';
    return [family, distro, parts[1]].filter(Boolean).join(' ');
}

/** Read the response files gbs itself passes to the compiler. */
function responseArguments(folder, compilerName, configurations) {
    const folderPath = folderPathOf(folder);
    const responseDir = path.join(folderPath, '.gbs', compilerName);
    const files = ['_shared', ...(configurations || []).filter(Boolean)];
    const args = [];
    for (const name of files) {
        args.push(...readArguments(path.join(responseDir, name)));
    }
    return args;
}

function includePathsFromArgs(args, folderPath) {
    const paths = [];
    for (let i = 0; i < args.length; ++i) {
        const arg = String(args[i]);
        let value = '';
        if (/^\/I/i.test(arg) || /^-I/.test(arg)) {
            value = arg.slice(2);
        } else if (arg === '-isystem' || arg === '--sysroot' || arg === '-isysroot') {
            value = args[++i];
        }
        const resolved = absolutePath(folderPath, value);
        if (resolved) {
            paths.push(resolved);
        }
    }
    return unique(paths);
}

function definesFromArgs(args) {
    const defines = [];
    for (const arg of args) {
        const text = String(arg);
        if (/^\/D/i.test(text)) {
            defines.push(text.slice(2));
        } else if (/^-D/.test(text)) {
            defines.push(text.slice(2));
        }
    }
    return unique(defines);
}

const SAFE_ARG = new RegExp([
    '^/std:[^\\s]+$',
    '^/experimental:module$',
    '^/EHsc$',
    '^/utf-8$',
    '^/sdl$',
    '^/[Mm][DT][dD]?$',
    '^/[Zz][iI]7?$',
    '^-std=[^\\s]+$',
    '^-fmodules(?:-ts)?$',
    '^-stdlib=[^\\s]+$',
    '^-fPIC$',
    '^-fno-exceptions$',
    '^-fno-rtti$',
    '^-m(?:32|64)$'
].join('|'));

/** Keep flags that affect IntelliSense and are understood by cpptools. */
function safeCompilerArgs(args) {
    return unique(args
        .map(String)
        .filter((arg) => SAFE_ARG.test(arg)));
}

function resolveModulePath(folderPath, outputDir, value) {
    const candidates = [
        absolutePath(folderPath, value),
        slash(path.resolve(outputDir, String(value || ''))),
        slash(path.join(outputDir, path.basename(String(value || ''))))
    ];
    return candidates.find((candidate) => {
        if (!candidate) {
            return false;
        }
        try {
            return fs.existsSync(candidate);
        } catch {
            return false;
        }
    }) || candidates[0];
}

function moduleFileArgs(folderPath, outputDir, moduleDir) {
    if (!outputDir) {
        return [];
    }
    const text = readFile(path.join(outputDir, 'MODULES'));
    const args = [];
    for (const line of text.split(/\r?\n/)) {
        const parsed = util.parseArgs(line.trim());
        if (parsed.length === 0) {
            continue;
        }
        const match = /^-fmodule-file=([^=]+)=(.*)$/.exec(parsed[0]);
        if (!match) {
            continue;
        }
        const source = resolveModulePath(folderPath, outputDir, match[2]);
        const staged = moduleDir ? path.join(moduleDir, path.basename(source)) : '';
        const modulePath = staged && fs.existsSync(staged) ? staged : source;
        args.push(`-fmodule-file=${match[1]}=${slash(modulePath)}`);
    }
    return unique(args);
}

function versionParts(version) {
    return String(version || '').split('.').map((part) => Number(part) || 0);
}

function compareVersions(a, b) {
    const left = versionParts(a);
    const right = versionParts(b);
    for (let i = 0; i < Math.max(left.length, right.length); ++i) {
        const diff = (left[i] || 0) - (right[i] || 0);
        if (diff !== 0) {
            return diff;
        }
    }
    return 0;
}

function matchesCompiler(dirName, descriptor) {
    const info = util.parseCompilerDir(dirName);
    const family = compilerFamily(descriptor);
    if (info.name !== family) {
        return false;
    }

    const first = util.splitCommaList(descriptor)[0] || '';
    const wantedVersion = first.includes(':') ? first.split(':')[1] : '';
    const wantedDistro = first.includes('/') ? first.split('/').slice(1)[0].split(':')[0] : '';
    if (wantedVersion && info.version && info.version !== wantedVersion) {
        return false;
    }
    if (wantedDistro && info.wslDistro !== wantedDistro) {
        return false;
    }
    return true;
}

function listDirectories(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
    } catch {
        return [];
    }
}

/** Locate gbs.out/<compiler>/<config> for the current selection. */
function findOutputDirectory(folder, descriptor, configurations) {
    const folderPath = folderPathOf(folder);
    const outRoot = path.join(folderPath, 'gbs.out');
    const compilerDirs = listDirectories(outRoot)
        .filter((name) => matchesCompiler(name, descriptor))
        .sort((a, b) => {
            const av = util.parseCompilerDir(a).version;
            const bv = util.parseCompilerDir(b).version;
            return compareVersions(bv, av) || a.localeCompare(b);
        });

    for (const compilerDir of compilerDirs) {
        const configDir = (configurations || []).filter(Boolean).join('_');
        if (configDir) {
            const candidate = path.join(outRoot, compilerDir, configDir);
            if (fs.existsSync(candidate)) {
                return candidate;
            }
        }
        const fallback = listDirectories(path.join(outRoot, compilerDir))
            .sort((a, b) => {
                if (a === 'debug_warnings') { return -1; }
                if (b === 'debug_warnings') { return 1; }
                return a.localeCompare(b);
            })[0];
        if (fallback) {
            return path.join(outRoot, compilerDir, fallback);
        }
    }
    return '';
}

function safeSegment(value) {
    const text = String(value || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
    return text || 'default';
}

function moduleCacheParent(folder, descriptor, configurations) {
    const label = compilerLabel(descriptor) || compilerFamily(descriptor) || 'default';
    const config = (configurations || []).filter(Boolean).join('_') || 'default';
    return path.join(folderPathOf(folder), MODULE_CACHE_ROOT,
        safeSegment(label), safeSegment(config));
}

function listModuleFiles(outputDir) {
    try {
        return fs.readdirSync(outputDir, { withFileTypes: true })
            .filter((entry) => entry.isFile() && /\.(ifc|pcm)$/i.test(entry.name))
            .map((entry) => entry.name);
    } catch {
        return [];
    }
}

function pruneModuleCache(parent, keepName) {
    const keep = path.basename(keepName);
    const generations = listDirectories(parent)
        .filter((name) => name !== keep && fs.existsSync(path.join(parent, name, MODULE_MANIFEST)))
        .sort()
        .reverse();
    for (const old of generations.slice(MAX_MODULE_GENERATIONS - 1)) {
        // cpptools may still have one of these files open; pruning is best effort.
        try {
            fs.rmSync(path.join(parent, old), { recursive: true, force: true });
        } catch {
            // Keep the old generation until a later build can remove it.
        }
    }
}

/**
 * Copy compiled module files out of gbs.out so cpptools never holds handles to
 * files that `gbs clean` needs to delete. Each build gets a new generation, so
 * locked files from the previous generation are never overwritten.
 */
function stageModules(folder, descriptor, configurations) {
    const outputDir = findOutputDirectory(folder, descriptor, configurations);
    if (!outputDir) {
        return '';
    }
    const files = listModuleFiles(outputDir);
    if (files.length === 0) {
        return '';
    }

    const root = path.join(folderPathOf(folder), MODULE_CACHE_ROOT);
    const parent = moduleCacheParent(folder, descriptor, configurations);
    fs.mkdirSync(parent, { recursive: true });
    fs.writeFileSync(path.join(root, '.gitignore'), '*\n!.gitignore\n', 'utf8');

    const generation = `${String(Date.now()).padStart(13, '0')}-${process.pid}-${++stagingCounter}`;
    const target = path.join(parent, generation);
    fs.mkdirSync(target, { recursive: true });

    const copied = {};
    let incomplete = false;
    for (const name of files) {
        try {
            fs.copyFileSync(path.join(outputDir, name), path.join(target, name));
            copied[name] = path.join(outputDir, name);
        } catch {
            // A partial module set can cause worse IntelliSense errors than
            // keeping the previous generation, so discard this attempt.
            incomplete = true;
        }
    }
    if (incomplete || Object.keys(copied).length === 0) {
        try {
            fs.rmSync(target, { recursive: true, force: true });
        } catch {
            // Leave it for a later cleanup if cpptools has it open.
        }
        return '';
    }

    fs.writeFileSync(path.join(target, MODULE_MANIFEST), JSON.stringify({
        sourceOutputDir: outputDir,
        copied,
        createdAt: new Date().toISOString()
    }, null, 2) + '\n', 'utf8');
    pruneModuleCache(parent, generation);
    return target;
}

/** Return the newest staged generation for this compiler/configuration. */
function findModuleCache(folder, descriptor, configurations) {
    const parent = moduleCacheParent(folder, descriptor, configurations);
    const names = listDirectories(parent)
        .filter((name) => fs.existsSync(path.join(parent, name, MODULE_MANIFEST)))
        .sort()
        .reverse();
    return names.length > 0 ? path.join(parent, names[0]) : '';
}

function compilerExecutable(compilers, descriptor) {
    const first = util.splitCommaList(descriptor)[0] || '';
    const family = compilerFamily(descriptor);
    const wantedVersion = first.includes(':') ? first.split(':')[1] : '';
    const wantedDistro = first.includes('/') ? first.split('/').slice(1)[0].split(':')[0] : '';
    const info = (compilers || [])
        .filter((compiler) => compiler.name === family)
        .filter((compiler) => !wantedVersion || compiler.version === wantedVersion)
        .filter((compiler) => !wantedDistro || compiler.wslDistro === wantedDistro)
        // gbs output folders use the newest toolset when no version is given.
        .sort((a, b) => compareVersions(b.version, a.version) || a.label.localeCompare(b.label))[0];
    if (!info || !info.dir || info.wslDistro) {
        return ''; // WSL compilers cannot be queried by the Windows host cpptools.
    }

    const candidates = [];
    if (family === 'msvc') {
        candidates.push(
            path.join(info.dir, 'bin', 'HostX64', 'x64', 'cl.exe'),
            path.join(info.dir, 'bin', 'Hostx64', 'x64', 'cl.exe')
        );
    } else if (family === 'clang') {
        candidates.push(
            path.join(info.dir, 'clang++.exe'),
            path.join(info.dir, 'clang.exe'),
            path.join(info.dir, 'clang++'),
            path.join(info.dir, 'bin', 'clang++.exe'),
            path.join(info.dir, 'bin', 'clang++')
        );
    } else {
        candidates.push(
            path.join(info.dir, 'g++.exe'),
            path.join(info.dir, 'g++'),
            path.join(info.dir, 'mingw64', 'bin', 'g++.exe'),
            path.join(info.dir, 'bin', 'g++.exe'),
            path.join(info.dir, 'bin', 'g++')
        );
    }

    return candidates.find((candidate) => {
        try {
            return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
        } catch {
            return false;
        }
    }) || '';
}

function intelliSenseMode(family, info) {
    const isLinux = info && info.wslDistro
        || (!info && process.platform !== 'win32')
        || process.platform !== 'win32' && family !== 'msvc';
    if (family === 'msvc') {
        return 'windows-msvc-x64';
    }
    if (family === 'clang') {
        return isLinux ? 'linux-clang-x64' : 'windows-clang-x64';
    }
    return isLinux ? 'linux-gcc-x64' : 'windows-gcc-x64';
}

/** Build one c_cpp_properties.json configuration for a gbs compiler. */
function createConfiguration(folder, state, descriptor, compilers, options = {}) {
    const folderPath = folderPathOf(folder);
    const family = compilerFamily(descriptor);
    const configurations = util.splitCommaList((state.configurations || []).join(','));
    const args = responseArguments(folder, family, configurations);
    const outputDir = findOutputDirectory(folder, descriptor, configurations);
    const moduleDir = options.moduleDir || '';
    const compilerPath = compilerExecutable(compilers || [], descriptor);

    const includePath = includePathsFromArgs(args, folderPath);
    if (outputDir) {
        // Every compiler gets project include directories from this response
        // file, which gbs creates from the project's include libraries.
        includePath.push(...includePathsFromArgs(
            readArguments(path.join(outputDir, 'SRC_INCLUDES')), folderPath
        ));
    }
    if (!compilerPath && outputDir) {
        // Without compilerPath cpptools cannot query system includes; gbs has
        // already saved them in the INCLUDE response file for MSVC.
        includePath.push(...includePathsFromArgs(readArguments(path.join(outputDir, 'INCLUDE')), folderPath));
    }
    includePath.push('${workspaceFolder}/**');

    const compilerArgs = safeCompilerArgs(args);
    if (family === 'msvc') {
        if (!compilerArgs.includes('/experimental:module')) {
            compilerArgs.push('/experimental:module');
        }
        if (moduleDir || outputDir) {
            // cpptools parses these in compilerArgs (unofficial module support).
            // Point at the staged copies, not gbs.out: cpptools keeps .ifc
            // handles open, which would make `gbs clean` fail during rebuild.
            const searchDir = slash(moduleDir || outputDir);
            compilerArgs.push('/ifcSearchDir', searchDir);
            compilerArgs.push('/stdIfcDir', searchDir);
        }
    } else {
        if (!compilerArgs.some((arg) => arg.startsWith('-fmodules'))) {
            compilerArgs.push('-fmodules');
        }
        if (moduleDir || outputDir) {
            compilerArgs.push(`-fprebuilt-module-path=${slash(moduleDir || outputDir)}`);
        }
        compilerArgs.push(...moduleFileArgs(folderPath, outputDir, moduleDir));
    }

    const info = compilers && compilers.find((compiler) => compiler.descriptor === descriptor);
    return {
        name: `${GENERATED_PREFIX}${compilerLabel(descriptor) || family || 'default'}`,
        compilerPath,
        // Do not re-deduplicate here: module flags such as /ifcSearchDir are
        // followed by the same output directory as /stdIfcDir, and removing
        // that duplicate value would break the flag/value pair.
        compilerArgs,
        includePath: unique(includePath),
        defines: definesFromArgs(args),
        cStandard: 'c17',
        cppStandard: 'c++23',
        intelliSenseMode: intelliSenseMode(family, info),
        browse: {
            path: ['${workspaceFolder}'],
            limitSymbolsToIncludedHeaders: false
        }
    };
}

// c_cpp_properties.json is JSONC, so tolerate comments and trailing commas.
function parseJsonc(text) {
    let result = '';
    let inString = false;
    let escaped = false;
    let lineComment = false;
    let blockComment = false;

    for (let i = 0; i < text.length; ++i) {
        const ch = text[i];
        const next = text[i + 1];
        if (lineComment) {
            if (ch === '\n' || ch === '\r') {
                lineComment = false;
                result += ch;
            } else {
                result += ' ';
            }
            continue;
        }
        if (blockComment) {
            if (ch === '*' && next === '/') {
                result += '  ';
                ++i;
                blockComment = false;
            } else {
                result += ch === '\n' || ch === '\r' ? ch : ' ';
            }
            continue;
        }
        if (inString) {
            result += ch;
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            result += ch;
        } else if (ch === '/' && next === '/') {
            lineComment = true;
            result += '  ';
            ++i;
        } else if (ch === '/' && next === '*') {
            blockComment = true;
            result += '  ';
            ++i;
        } else {
            result += ch;
        }
    }

    return JSON.parse(result.replace(/,(\s*[}\]])/g, '$1'));
}

/** Generate/merge .vscode/c_cpp_properties.json. */
function writeConfiguration(folder, state, compilers, moduleDirs = {}) {
    const folderPath = folderPathOf(folder);
    const descriptors = unique(util.splitCommaList(state.compiler));
    const list = descriptors.length > 0 ? descriptors : ['msvc'];
    const generated = list.map((descriptor) =>
        createConfiguration(folder, state, descriptor, compilers, {
            moduleDir: moduleDirs[descriptor] || ''
        }));

    const vscodeDir = path.join(folderPath, '.vscode');
    const target = path.join(vscodeDir, 'c_cpp_properties.json');
    let existing = {};
    if (fs.existsSync(target)) {
        existing = parseJsonc(readFile(target));
    }

    const existingConfigurations = Array.isArray(existing.configurations)
        ? existing.configurations.filter((config) =>
            !String(config.name || '').startsWith(GENERATED_PREFIX))
        : [];

    const merged = Object.assign({}, existing, {
        version: existing.version || 4,
        configurations: [...generated, ...existingConfigurations]
    });

    fs.mkdirSync(vscodeDir, { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    return { file: target, configurations: generated };
}

module.exports = {
    compilerFamily,
    compilerLabel,
    responseArguments,
    includePathsFromArgs,
    definesFromArgs,
    safeCompilerArgs,
    moduleFileArgs,
    findOutputDirectory,
    stageModules,
    findModuleCache,
    compilerExecutable,
    createConfiguration,
    writeConfiguration,
    parseJsonc
};
