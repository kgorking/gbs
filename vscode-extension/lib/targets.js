'use strict';

const fs = require('fs');
const path = require('path');
const {
    isArtifactName,
    looksLikeExecutable,
    parseCompilerDir,
    displayConfig,
    pathsEqual
} = require('./util');

const IGNORED_DIRS = new Set(['CMakeFiles', 'Testing', 'CMakeScripts', '.git']);

function listFilesRecursive(root, maxDepth = 5) {
    const files = [];
    const stack = [{ dir: root, depth: 0 }];

    while (stack.length > 0) {
        const current = stack.pop();
        let entries;
        try {
            entries = fs.readdirSync(current.dir, { withFileTypes: true });
        } catch {
            continue;
        }

        for (const entry of entries) {
            const fullPath = path.join(current.dir, entry.name);
            if (entry.isDirectory()) {
                if (current.depth < maxDepth && !IGNORED_DIRS.has(entry.name)) {
                    stack.push({ dir: fullPath, depth: current.depth + 1 });
                }
            } else if (entry.isFile()) {
                files.push({ file: fullPath, depth: current.depth + 1 });
            }
        }
    }

    return files;
}

const EXECUTABLE_MAGICS = new Set([
    0x7f454c46, // ELF
    0xfeedface, // Mach-O 32-bit
    0xcefaedfe, // Mach-O 32-bit (swapped)
    0xfeedfacf, // Mach-O 64-bit
    0xcffaedfe, // Mach-O 64-bit (swapped)
    0xcafebabe, // Mach-O universal binary
    0xbebafeca  // Mach-O universal binary (swapped)
]);

/** Only list real binaries, never response files or text output. */
function hasExecutableMagic(file) {
    let descriptor;
    try {
        descriptor = fs.openSync(file, 'r');
        const buffer = Buffer.alloc(4);
        const bytes = fs.readSync(descriptor, buffer, 0, 4, 0);
        if (bytes >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
            return true; // PE / COFF ("MZ")
        }
        return bytes === 4 && EXECUTABLE_MAGICS.has(buffer.readUInt32BE(0));
    } catch {
        return false;
    } finally {
        if (descriptor !== undefined) {
            fs.closeSync(descriptor);
        }
    }
}

function isExecutableFile(file) {
    const name = path.basename(file);
    if (!looksLikeExecutable(name) || isArtifactName(name)) {
        return false;
    }
    if (process.platform !== 'win32' && path.extname(name) === '') {
        try {
            if ((fs.statSync(file).mode & 0o111) === 0) {
                return false;
            }
        } catch {
            return false;
        }
    }
    return hasExecutableMagic(file);
}

/**
 * Discover linked executables under gbs.out. Test executables are named
 * `tests.<project>` by gbs; everything else is treated as a runnable target.
 */
function discoverTargets(folder) {
    if (!folder) {
        return [];
    }
    const outRoot = path.join(folder.uri ? folder.uri.fsPath : folder, 'gbs.out');
    if (!fs.existsSync(outRoot)) {
        return [];
    }

    const targets = [];
    for (const { file } of listFilesRecursive(outRoot)) {
        const relative = path.relative(outRoot, file);
        const parts = relative.split(path.sep);
        if (parts.length < 3 || !isExecutableFile(file)) {
            continue;
        }

        const compilerDir = parts[0];
        const configDir = parts[1];
        const compiler = parseCompilerDir(compilerDir);
        const fileName = path.basename(file);
        const name = fileName.replace(/\.exe$/i, '');

        targets.push({
            kind: name.startsWith('tests.') ? 'test' : 'executable',
            name,
            path: file,
            compilerDir,
            configDir,
            config: displayConfig(configDir),
            compilerName: compiler.name,
            compilerVersion: compiler.version,
            wslDistro: compiler.wslDistro
        });
    }

    return targets.sort((a, b) =>
        a.compilerDir.localeCompare(b.compilerDir) ||
        a.configDir.localeCompare(b.configDir) ||
        a.name.localeCompare(b.name));
}

function filterTargets(targets, kind) {
    return targets.filter((target) => target.kind === kind);
}

function findTargetByPath(targets, filePath) {
    if (!filePath) {
        return undefined;
    }
    return targets.find((target) => pathsEqual(target.path, filePath));
}

function describeTarget(target) {
    const parts = [target.compilerName || target.compilerDir, target.config].filter(Boolean);
    return parts.join(' · ');
}

module.exports = {
    discoverTargets,
    filterTargets,
    findTargetByPath,
    describeTarget
};
