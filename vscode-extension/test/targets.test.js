'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const targets = require('../lib/targets');

console.log('targets');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gbs-targets-'));
try {
    const outputDir = path.join(root, 'gbs.out', 'msvc_14.53.36930', 'debug_warnings');
    fs.mkdirSync(outputDir, { recursive: true });

    fs.writeFileSync(path.join(outputDir, 'gbs.exe'), Buffer.from('MZ\x90\0fake PE header'));
    fs.writeFileSync(path.join(outputDir, 'tests.gbs.exe'), Buffer.from('MZ\x90\0fake PE header'));
    const elf = path.join(outputDir, 'app');
    fs.writeFileSync(elf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]));
    fs.chmodSync(elf, 0o755);
    fs.writeFileSync(path.join(outputDir, 'INCLUDE'), '/I"C:\\include"');
    fs.writeFileSync(path.join(outputDir, 'LIBPATH'), '/LIBPATH:"C:\\lib"');
    fs.writeFileSync(path.join(outputDir, 'LIBLIST'), 's.lib1.lib ');
    fs.writeFileSync(path.join(outputDir, 'gbs.pdb'), 'not an executable');

    const discovered = targets.discoverTargets({ uri: { fsPath: root } });
    assert.deepStrictEqual(
        discovered.map((target) => target.name).sort(),
        ['app', 'gbs', 'tests.gbs'],
        'only real binaries should be listed as targets'
    );
    assert.strictEqual(discovered.find((target) => target.name === 'tests.gbs').kind, 'test');
    assert.strictEqual(discovered.find((target) => target.name === 'app').kind, 'executable');
    console.log('  ok - excludes INCLUDE/LIBPATH response files and other build artifacts');
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
