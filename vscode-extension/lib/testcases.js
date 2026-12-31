'use strict';

const util = require('./util');
const { createListable, groupSelection } = require('./listable');

const TEST_LIST_PREFIX = 'gbs-test: ';
const TEST_FIELD_SEPARATOR = '\t';

const testList = createListable({
    prefix: TEST_LIST_PREFIX,
    token: '--list-tests',
    argument: '--list-tests'
});

/**
 * Split a `<file>\t<name>` payload. Older listings only carried a name; keep
 * those usable with an empty file.
 */
function splitTest(payload) {
    const index = payload.indexOf(TEST_FIELD_SEPARATOR);
    if (index === -1) {
        return { file: '', name: payload };
    }
    return {
        file: payload.slice(0, index),
        name: payload.slice(index + TEST_FIELD_SEPARATOR.length)
    };
}

/** Parse the machine-readable lines printed by `--list-tests`. */
function parseTestList(output) {
    return testList.parse(output)
        .map(splitTest)
        .filter((entry) => entry.name);
}

/**
 * Old test runners ignore unknown arguments and run the whole suite. Check for
 * the `--list-tests` token before executing, so simply opening the picker does
 * not run tests. Binaries without the token fall back to executable selection.
 */
function supportsTestListing(filePath) {
    return testList.supports(filePath);
}

/** Run `--list-tests` for one discovered executable. Returns [] on failure. */
function listTestCases(target, options = {}) {
    return testList.list(target, options)
        .map(splitTest)
        .filter((entry) => entry.name);
}

/** Forget discovered test names (used when a clean removes test binaries). */
function clearTestCache() {
    testList.clear();
}

/**
 * Build args for exact test selection plus any user-supplied test args. An
 * entry may be a plain name or an object with `file`/`name`; the latter is sent
 * as `<file>:<name>` so duplicate names in different source files stay distinct.
 */
function testArguments(entries, extraArgs) {
    const args = [];
    const seen = new Set();
    for (const entry of entries || []) {
        if (!entry) {
            continue;
        }
        const name = typeof entry === 'string' ? entry : entry.name;
        const file = typeof entry === 'string' ? '' : (entry.file || '');
        if (!name) {
            continue;
        }
        const text = file ? `${file}:${name}` : String(name);
        if (seen.has(text)) {
            continue;
        }
        seen.add(text);
        args.push('--test', text);
    }
    return args.concat(util.parseArgs(extraArgs));
}

module.exports = {
    TEST_LIST_PREFIX,
    TEST_FIELD_SEPARATOR,
    parseTestList,
    supportsTestListing,
    listTestCases,
    clearTestCache,
    testArguments,
    groupSelection
};
