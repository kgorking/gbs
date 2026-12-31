'use strict';

const path = require('path');

/**
 * Pure helpers shared by the extension. This module intentionally does not
 * require `vscode` so it can be unit tested with a plain Node executable.
 */

/** Split a command line into arguments, honouring single/double quotes. */
function parseArgs(input) {
    if (Array.isArray(input)) {
        return input.slice();
    }
    if (input === undefined || input === null) {
        return [];
    }

    const text = String(input);
    const result = [];
    let current = '';
    let quote = null;
    let started = false;

    for (let i = 0; i < text.length; ++i) {
        const ch = text[i];
        if (quote) {
            if (ch === quote) {
                quote = null;
                started = true;
            } else if (ch === '\\' && i + 1 < text.length &&
                (text[i + 1] === quote || text[i + 1] === '\\')) {
                current += text[++i];
            } else {
                current += ch;
            }
        } else if (ch === '"' || ch === "'") {
            quote = ch;
            started = true;
        } else if (/\s/.test(ch)) {
            if (started || current.length > 0) {
                result.push(current);
                current = '';
                started = false;
            }
        } else {
            current += ch;
            started = true;
        }
    }

    if (quote) {
        throw new Error('Unterminated quote in arguments.');
    }
    if (started || current.length > 0) {
        result.push(current);
    }
    return result;
}

/** Quote a single argument for cmd.exe/PowerShell/bash style terminals. */
function quoteForShell(value) {
    const text = String(value);
    if (/^[A-Za-z0-9_./:=,@%+-]+$/.test(text)) {
        return text;
    }
    return '"' + text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

/** Split a comma-separated setting into trimmed, non-empty parts. */
function splitCommaList(value) {
    if (value === undefined || value === null) {
        return [];
    }
    const values = Array.isArray(value) ? value : [value];
    return values
        .flatMap((item) => String(item).split(','))
        .map((item) => item.trim())
        .filter(Boolean);
}

/** Build a shell command line, with a PowerShell call operator when needed. */
function commandLine(program, args, options = {}) {
    const argv = (args || []).map(String);
    const rendered = [program, ...argv].map(quoteForShell).join(' ');
    return options.powerShell ? `& ${rendered}` : rendered;
}

/** Convert a Windows path (or a \\wsl.localhost path) into a WSL path. */
function toWslPath(input) {
    if (!input) {
        return input;
    }
    const text = String(input);

    const unc = /^\\\\wsl(?:\.localhost)?\\([^\\]+)\\(.*)$/i.exec(text);
    if (unc) {
        return '/' + unc[2].replace(/\\/g, '/');
    }

    const drive = /^([A-Za-z]:)[\\/](.*)$/.exec(text);
    if (drive) {
        return `/mnt/${drive[1][0].toLowerCase()}/${drive[2].replace(/\\/g, '/')}`;
    }

    return text.replace(/\\/g, '/');
}

/**
 * Parse an output folder name produced by gbs.
 * Examples: msvc_14.53.36930, clang_21.1.0, gcc_Ubuntu_16.2.0.
 */
function parseCompilerDir(dirName) {
    const name = String(dirName || '');
    const match = /^(msvc|clang|gcc)(?:_(.*))?$/.exec(name);
    if (!match) {
        return { name, version: '', wslDistro: undefined };
    }

    const rest = match[2] || '';
    const distroVersion = /^(.+?)_(\d+(?:\.\d+){0,2})$/.exec(rest);
    if (distroVersion) {
        return {
            name: match[1],
            version: distroVersion[2],
            wslDistro: distroVersion[1] || undefined
        };
    }
    return { name: match[1], version: rest, wslDistro: undefined };
}

/** Turn `debug_warnings` back into the `debug,warnings` configuration label. */
function displayConfig(configDir) {
    return String(configDir || '').replace(/_/g, ',');
}

function fileKey(filePath) {
    return process.platform === 'win32'
        ? String(filePath).toLowerCase()
        : String(filePath);
}

function pathsEqual(left, right) {
    if (!left || !right) {
        return false;
    }
    return fileKey(path.resolve(left)) === fileKey(path.resolve(right));
}

const ARTIFACT_EXTENSIONS = new Set([
    '.obj', '.o', '.pdb', '.ilk', '.lib', '.a', '.so', '.dll', '.dylib',
    '.pcm', '.ifc', '.txt', '.rsp', '.exp', '.idb', '.json', '.cmake'
]);

const ARTIFACT_NAMES = new Set([
    'liblist', 'modules', 'src_includes', 'include', 'libpath',
    'arch.txt', 'version', 'compiler_output.txt', 'wsl_distros.txt',
    'gcc_version.txt', 'clang_version.txt', 'gcc_versions.txt',
    'clang_versions.txt'
]);

/** Return false for response files, object lists, libraries, etc. */
function isArtifactName(fileName) {
    const name = String(fileName || '');
    const lower = name.toLowerCase();
    if (name.startsWith('.')) {
        return true;
    }
    if (ARTIFACT_NAMES.has(lower)) {
        return true;
    }
    if (lower.endsWith('_objlist')) {
        return true;
    }
    return ARTIFACT_EXTENSIONS.has(path.extname(lower));
}

/** Return true for something that gbs could have linked as an executable. */
function looksLikeExecutable(fileName) {
    const name = String(fileName || '');
    if (isArtifactName(name)) {
        return false;
    }
    return /\.exe$/i.test(name) || path.extname(name) === '';
}

module.exports = {
    parseArgs,
    splitCommaList,
    quoteForShell,
    commandLine,
    toWslPath,
    parseCompilerDir,
    displayConfig,
    pathsEqual,
    isArtifactName,
    looksLikeExecutable
};
