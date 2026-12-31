'use strict';

const assert = require('assert');
const util = require('../lib/util');

function test(name, fn) {
    fn();
    console.log(`  ok - ${name}`);
}

console.log('util');

test('parseArgs splits plain arguments', () => {
    assert.deepStrictEqual(util.parseArgs('build cl=msvc config=debug,warnings'),
        ['build', 'cl=msvc', 'config=debug,warnings']);
});

test('parseArgs handles quotes and empty arguments', () => {
    assert.deepStrictEqual(util.parseArgs('--name "hello world" --empty ""'),
        ['--name', 'hello world', '--empty', '']);
});

test('parseArgs accepts arrays unchanged', () => {
    assert.deepStrictEqual(util.parseArgs(['a', 'b c']), ['a', 'b c']);
});

test('parseArgs rejects unterminated quotes', () => {
    assert.throws(() => util.parseArgs('"oops'), /Unterminated quote/);
});

test('splitCommaList parses single and multiple compiler descriptors', () => {
    assert.deepStrictEqual(
        util.splitCommaList('msvc, clang:21.1.0, , gcc/Ubuntu:16.2.0'),
        ['msvc', 'clang:21.1.0', 'gcc/Ubuntu:16.2.0']
    );
    assert.deepStrictEqual(util.splitCommaList(''), []);
    assert.deepStrictEqual(util.splitCommaList(['msvc', 'clang']), ['msvc', 'clang']);
});

test('quoteForShell quotes paths with spaces', () => {
    assert.strictEqual(util.quoteForShell('C:\\Program Files\\gbs.exe'),
        '"C:\\Program Files\\gbs.exe"');
    assert.strictEqual(util.quoteForShell('debug,warnings'), 'debug,warnings');
});

test('commandLine adds the PowerShell call operator when requested', () => {
    assert.strictEqual(
        util.commandLine('gbs.exe', ['config=debug,warnings'], { powerShell: true }),
        '& gbs.exe config=debug,warnings'
    );
});

test('toWslPath maps a drive path', () => {
    assert.strictEqual(
        util.toWslPath('E:\\source\\repos\\gbs\\gbs.out\\gbs'),
        '/mnt/e/source/repos/gbs/gbs.out/gbs'
    );
});

test('toWslPath maps a wsl.localhost UNC path', () => {
    assert.strictEqual(
        util.toWslPath('\\\\wsl.localhost\\Ubuntu\\home\\user\\app'),
        '/home/user/app'
    );
});

test('parseCompilerDir understands msvc, clang, gcc and WSL folders', () => {
    assert.deepStrictEqual(util.parseCompilerDir('msvc_14.53.36930'),
        { name: 'msvc', version: '14.53.36930', wslDistro: undefined });
    assert.deepStrictEqual(util.parseCompilerDir('clang_21.1.0'),
        { name: 'clang', version: '21.1.0', wslDistro: undefined });
    assert.deepStrictEqual(util.parseCompilerDir('gcc_Ubuntu_16.2.0'),
        { name: 'gcc', version: '16.2.0', wslDistro: 'Ubuntu' });
});

test('displayConfig expands response file names', () => {
    assert.strictEqual(util.displayConfig('debug_warnings'), 'debug,warnings');
});

test('artifact detection keeps executables, rejects build files', () => {
    assert.strictEqual(util.looksLikeExecutable('gbs.exe'), true);
    assert.strictEqual(util.looksLikeExecutable('tests.gbs.exe'), true);
    assert.strictEqual(util.looksLikeExecutable('gbs'), true);
    assert.strictEqual(util.looksLikeExecutable('gbs.pdb'), false);
    assert.strictEqual(util.isArtifactName('gbs_OBJLIST'), true);
    assert.strictEqual(util.isArtifactName('LIBLIST'), true);
    assert.strictEqual(util.isArtifactName('INCLUDE'), true);
    assert.strictEqual(util.isArtifactName('LIBPATH'), true);
});
