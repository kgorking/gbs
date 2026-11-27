'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const intellisense = require('../lib/intellisense');

function test(name, fn) {
    fn();
    console.log(`  ok - ${name}`);
}

function slash(value) {
    return String(value).replace(/\\/g, '/');
}

console.log('intellisense');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gbs-intellisense-'));
try {
    const responseDir = path.join(root, '.gbs', 'msvc');
    const outputDir = path.join(root, 'gbs.out', 'msvc_14.53.36930', 'debug_warnings');
    const compilerDir = path.join(root, 'msvc');
    const oldCompilerDir = path.join(root, 'msvc-old');
    fs.mkdirSync(responseDir, { recursive: true });
    fs.mkdirSync(outputDir, { recursive: true });
    fs.mkdirSync(path.join(compilerDir, 'bin', 'HostX64', 'x64'), { recursive: true });
    fs.mkdirSync(path.join(oldCompilerDir, 'bin', 'HostX64', 'x64'), { recursive: true });
    fs.mkdirSync(path.join(root, '.vscode'), { recursive: true });

    fs.writeFileSync(path.join(compilerDir, 'bin', 'HostX64', 'x64', 'cl.exe'), '');
    fs.writeFileSync(path.join(oldCompilerDir, 'bin', 'HostX64', 'x64', 'cl.exe'), '');
    fs.writeFileSync(path.join(responseDir, '_shared'),
        '/nologo /EHsc /std:c++23 /D_MSVC_STL_HARDENING=1\n');
    fs.writeFileSync(path.join(responseDir, 'debug'), '/Z7 /Od /MT\n');
    fs.writeFileSync(path.join(responseDir, 'warnings'), '/W4 /WX\n');
    fs.writeFileSync(path.join(outputDir, 'std.ifc'), '');
    fs.writeFileSync(path.join(outputDir, 'gs.ifc'), '');
    fs.writeFileSync(path.join(outputDir, 'SRC_INCLUDES'), '/Igbs/inc /Ilib/s.lib1/inc\n');
    fs.writeFileSync(path.join(outputDir, 'INCLUDE'), '/I"C:\\sdk\\include"\n');

    const folder = { uri: { fsPath: root } };
    const state = { compiler: 'msvc', configurations: ['debug', 'warnings'] };
    const compilers = [
        {
            descriptor: 'msvc',
            name: 'msvc',
            version: '19.44.35230',
            dir: oldCompilerDir,
            wslDistro: undefined
        },
        {
            descriptor: 'msvc',
            name: 'msvc',
            version: '19.53.36930',
            dir: compilerDir,
            wslDistro: undefined
        }
    ];

    const config = intellisense.createConfiguration(folder, state, 'msvc', compilers);

    test('uses gbs compiler, includes and defines', () => {
        assert.strictEqual(config.name, 'gbs: msvc');
        assert.strictEqual(slash(config.compilerPath),
            slash(path.join(compilerDir, 'bin', 'HostX64', 'x64', 'cl.exe')));
        assert.strictEqual(config.intelliSenseMode, 'windows-msvc-x64');
        assert.strictEqual(config.cppStandard, 'c++23');
        assert.ok(config.includePath.includes(slash(path.join(root, 'gbs', 'inc'))));
        assert.ok(config.includePath.includes(slash(path.join(root, 'lib', 's.lib1', 'inc'))));
        assert.ok(config.includePath.includes('${workspaceFolder}/**'));
        assert.ok(config.defines.includes('_MSVC_STL_HARDENING=1'));
    });

    test('points cpptools at gbs .ifc files', () => {
        assert.ok(config.compilerArgs.includes('/std:c++23'));
        assert.ok(config.compilerArgs.includes('/experimental:module'));
        assert.ok(config.compilerArgs.includes('/ifcSearchDir'));
        assert.ok(config.compilerArgs.includes('/stdIfcDir'));
        const index = config.compilerArgs.indexOf('/ifcSearchDir');
        assert.strictEqual(slash(config.compilerArgs[index + 1]), slash(outputDir));
        assert.strictEqual(slash(config.compilerArgs[config.compilerArgs.indexOf('/stdIfcDir') + 1]),
            slash(outputDir));
    });

    test('stages module copies outside gbs.out', () => {
        const staged = intellisense.stageModules(folder, 'msvc', ['debug', 'warnings']);
        assert.ok(staged, 'a module cache directory should be created');
        assert.notStrictEqual(slash(staged), slash(outputDir));
        assert.ok(fs.existsSync(path.join(staged, 'std.ifc')));
        assert.ok(fs.existsSync(path.join(staged, 'gs.ifc')));
        assert.ok(fs.existsSync(path.join(staged, 'gbs-modules.json')));
        assert.ok(fs.existsSync(path.join(root, '.vscode', 'gbs', 'modules', '.gitignore')));
        assert.strictEqual(
            slash(intellisense.findModuleCache(folder, 'msvc', ['debug', 'warnings'])),
            slash(staged)
        );

        const stagedConfig = intellisense.createConfiguration(
            folder, state, 'msvc', compilers, { moduleDir: staged }
        );
        const index = stagedConfig.compilerArgs.indexOf('/ifcSearchDir');
        assert.strictEqual(slash(stagedConfig.compilerArgs[index + 1]), slash(staged));
    });

    test('finds the newest matching output directory', () => {
        assert.strictEqual(
            slash(intellisense.findOutputDirectory(folder, 'msvc', ['debug', 'warnings'])),
            slash(outputDir)
        );
        // Fall back to an existing config when the selected one was not built.
        assert.strictEqual(
            slash(intellisense.findOutputDirectory(folder, 'msvc', ['release'])),
            slash(outputDir)
        );
    });

    test('moduleFileArgs handles WSL and relative .pcm paths', () => {
        fs.writeFileSync(path.join(outputDir, 'MODULES'), [
            '-fmodule-file=std="/usr/lib/std.pcm"',
            '-fmodule-file=gs:lines="gbs.out/other/lib.pcm"'
        ].join('\n'));
        const args = intellisense.moduleFileArgs(root, outputDir);
        assert.ok(args.includes('-fmodule-file=std=/usr/lib/std.pcm'));
        assert.ok(args.includes(`-fmodule-file=gs:lines=${slash(path.join(root, 'gbs.out/other/lib.pcm'))}`));
    });

    test('writeConfiguration preserves user configurations', () => {
        const target = path.join(root, '.vscode', 'c_cpp_properties.json');
        fs.writeFileSync(target, JSON.stringify({
            version: 4,
            configurations: [
                { name: 'gbs: old' },
                { name: 'My config', compilerPath: '/usr/bin/g++' }
            ]
        }, null, 2));

        const result = intellisense.writeConfiguration(folder, state, compilers);
        const written = JSON.parse(fs.readFileSync(target, 'utf8'));
        assert.strictEqual(result.file, target);
        assert.deepStrictEqual(written.configurations.map((item) => item.name),
            ['gbs: msvc', 'My config']);
        assert.strictEqual(written.configurations[1].compilerPath, '/usr/bin/g++');
    });

    test('parseJsonc tolerates comments and trailing commas', () => {
        assert.deepStrictEqual(intellisense.parseJsonc(`{
            // a comment
            "version": 4,
            "configurations": [
                { "name": "x", }, /* another */
            ],
        }`), {
            version: 4,
            configurations: [{ name: 'x' }]
        });
    });
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
