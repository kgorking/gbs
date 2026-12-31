'use strict';

const util = require('./util');
const { createListable, groupSelection } = require('./listable');

const BENCHMARK_LIST_PREFIX = 'gbs-benchmark: ';
const BENCHMARK_FIELD_SEPARATOR = '\t';

const benchmarkList = createListable({
    prefix: BENCHMARK_LIST_PREFIX,
    token: '--list-benchmarks',
    argument: '--list-benchmarks'
});

/**
 * Split a `<file>\t<name>` payload. Older listings only carried a name; keep
 * those usable with an empty file.
 */
function splitBenchmark(payload) {
    const index = payload.indexOf(BENCHMARK_FIELD_SEPARATOR);
    if (index === -1) {
        return { file: '', name: payload };
    }
    return {
        file: payload.slice(0, index),
        name: payload.slice(index + BENCHMARK_FIELD_SEPARATOR.length)
    };
}

/** Parse the machine-readable lines printed by `--list-benchmarks`. */
function parseBenchmarkList(output) {
    return benchmarkList.parse(output)
        .map(splitBenchmark)
        .filter((entry) => entry.name);
}

/**
 * Only executables built with the current `gs::testing::run_main` understand
 * `--list-benchmarks`. Do not invoke older binaries, which would run something
 * else (or nothing) when given an unknown argument.
 */
function supportsBenchmarkListing(filePath) {
    return benchmarkList.supports(filePath);
}

/** Run `--list-benchmarks` for one discovered executable. Returns [] on failure. */
function listBenchmarks(target, options = {}) {
    return benchmarkList.list(target, options)
        .map(splitBenchmark)
        .filter((entry) => entry.name);
}

/** Forget discovered benchmark names (used when a clean removes binaries). */
function clearBenchmarkCache() {
    benchmarkList.clear();
}

/**
 * Build args for exact benchmark selection. An entry may be a plain name or an
 * object with `file`/`name`; the latter is sent as `<file>:<name>` so duplicate
 * benchmark names in different source files stay distinct. Plain strings are
 * kept for backwards compatibility.
 */
function benchmarkArguments(entries, extraArgs) {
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
        args.push('--benchmark', text);
    }
    return args.concat(util.parseArgs(extraArgs));
}

module.exports = {
    BENCHMARK_LIST_PREFIX,
    BENCHMARK_FIELD_SEPARATOR,
    parseBenchmarkList,
    supportsBenchmarkListing,
    listBenchmarks,
    clearBenchmarkCache,
    benchmarkArguments,
    groupSelection
};
