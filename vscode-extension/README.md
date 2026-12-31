# GBS extension for Visual Studio Code

A small, dependency-free VS Code extension for the [Gorking Build System](../README.md).
It replaces hand-maintained `tasks.json` / `launch.json` entries with dynamic tasks,
target discovery and keyboard shortcuts.

## Features

- **F7** runs a `gbs` build task with the selected compiler(s)/configuration(s)
  and the extension's own problem matchers (`$gbs-msvc`, `$gbs-gcc`,
  `$gbs-clang`). The task terminal is cleared before each build. Multiple
  compilers are passed as a single `cl=msvc,clang,...` argument, so gbs builds
  them concurrently. Enable `gbs.build.runTestsAfterBuild` and/or
  `gbs.build.runBenchmarksAfterBuild` to automatically run tests or benchmarks
  after a successful `build` or `rebuild`.
- **Ctrl+F7** cleans and rebuilds with the same selected compiler(s)/configuration(s).
- **F6** runs the selected test case(s); **F8** runs the selected benchmark(s).
- **Shift+F5** debugs the selected test case(s). If cases from several test
  executables are selected, it asks which one to debug.
- **F5** debugs the selected executable (or asks you to pick one). It creates a
  `cppvsdbg` configuration for MSVC and a `cppdbg` configuration for gcc/clang,
  including WSL pipe transport when the output came from a WSL compiler.
- **Select compiler(s)** supports multi-select; the current selection is shown
  in the status bar.
- **Select executable** discovers every linked executable under `gbs.out` and
  remembers your choice per workspace.
- **Select test(s)** discovers the individual named test cases inside each
  `tests.<project>` executable for the currently selected compiler/configuration
  and shows the source file next to each name, so duplicate names stay
  distinguishable. `GBS: Run selected test(s)` runs only those cases in a named
  terminal that is reused on later runs instead of opening a new tab each time,
  and clears it before each run. Older test binaries fall back to
  executable-level selection.
- **Select benchmark(s)** discovers the benchmarks registered with
  `gs::benchmarking` in those same test executables and shows the source file
  next to each name, so duplicate names stay distinguishable. `GBS: Run
  selected benchmark(s)` runs only the chosen benchmarks in its own reusable
  terminal. Executables built with an older `gstd` do not appear in the
  benchmark picker.
- **C/C++ IntelliSense** is generated from gbs's own response files and output
  directories. `.vscode/c_cpp_properties.json` gets the selected compiler path,
  includes, defines, C++ standard, gbs module search paths, and (for MSVC)
  `/ifcSearchDir` / `/stdIfcDir`. It is refreshed after builds and when the
  compiler/configuration changes.
- Commands for rebuild, clean, build & run all tests, test/benchmark selection,
  compiler/configuration selection, IntelliSense configuration and argument
  entry are available from the Command Palette and from the `gbs` status bar
  item.
- Contributes a `gbs` build task provider and a `gbs` debug configuration type,
  so you can still use Tasks / `launch.json` if you prefer.

> Test and benchmark discovery use the `gs::testing` API. A test executable
> built with the current `gstd` prints `gbs-test: <file>\t<name>` lines for
> `--list-tests` and `gbs-benchmark: <file>\t<name>` lines for
> `--list-benchmarks`; the extension runs selected tests with repeated
> `--test <file>:<name>` arguments and selected benchmarks with repeated
> `--benchmark <file>:<name>` arguments. Plain names still match every test or
> benchmark with that name. `gs::testing` also exposes `list_tests()`,
> `run_tests(names)`, and the matching `gs::benchmarking` functions for other
> tools. The simplest test main is `int main(int argc, char** argv) { return
> gs::testing::run_main(argc, argv); }`, which handles `--list-tests`,
> `--list-benchmarks`, `--test <name>`, `--benchmark [name]`, and running
> everything when no arguments are given. A name may be qualified as
> `<file>:<name>` for either `--test` or `--benchmark`. The extension checks for
> the `--list-tests` / `--list-benchmarks` tokens before running an executable,
> so older binaries (which ignore unknown arguments and would run everything)
> are not probed; tests fall back to a single executable-level entry and
> benchmarks are simply omitted.

## Install (development)

The extension has no npm dependencies and needs no build step. Copy or link this
folder into your VS Code extensions directory:

```powershell
$ext = "$env:USERPROFILE\.vscode\extensions\gbs-vscode"
New-Item -ItemType Directory -Force $ext | Out-Null
Copy-Item -Path .\vscode-extension\* -Destination $ext -Recurse -Force
```

Then reload VS Code (`Developer: Reload Window`).

To run it without installing, launch a development host:

```powershell
code --extensionDevelopmentPath=.\vscode-extension E:\source\repos\gbs
```

Debugging requires Microsoft's **C/C++** extension (`ms-vscode.cpptools`). The
extension offers to install it the first time you press F5.

## First use

1. Open the root of a gbs project (a folder containing `.gbs`, `gbs.out`, or a
   project folder with `src`).
2. If gbs cannot be found automatically, set `gbs.executable` in settings. It
   defaults to `out/build/x64-debug/gbs.exe`, then checks `GBS_BIN`, the
   workspace root and `PATH`.
3. Run `GBS: Select compiler` and `GBS: Select configurations`.
4. Press **F7** to build.
5. Run `GBS: Select executable`, then **F5** to debug it or
   `GBS: Run selected executable` to run it.
6. Run `GBS: Select test(s)`, pick individual named test cases, then press
   **F6** to run them or **Shift+F5** to debug them.
7. Run `GBS: Select benchmark(s)`, pick benchmarks, then press **F8** to run
   them.
8. Press **Ctrl+F7** to clean and rebuild.

The status bar item shows the active compiler and executable. Click it for the
full command menu.

## IntelliSense

Run `GBS: Configure C/C++ IntelliSense` (or let it run automatically after a
build) to update `.vscode/c_cpp_properties.json`. The generated configurations
are named `gbs: <compiler>`; any configurations you wrote yourself are left in
place.

Module files are copied from `gbs.out/...` into `.vscode/gbs/modules/<compiler>/<config>/<generation>/`
before the IntelliSense paths are written. cpptools then holds handles to the
copies instead of the build outputs, so `gbs clean` and rebuild no longer fail
with "the process cannot access the file". Each build uses a new generation
directory rather than overwriting a file cpptools might still have open; old
generations are pruned automatically and the cache is gitignored. If the first
rebuild after installing the extension still reports a locked file, reload the
window once so cpptools releases its old handles.

Each generated configuration uses:

- `compilerPath` from `gbs enum_cl`, with the matching `intelliSenseMode`.
- `includePath` and `defines` parsed from `.gbs/<compiler>/_shared`, the selected
  configuration response files, and the generated `SRC_INCLUDES` response file.
- The system includes saved by gbs in `gbs.out/<compiler>/<config>/INCLUDE`
  when cpptools cannot query the compiler itself (for example a WSL compiler).
- `/ifcSearchDir` and `/stdIfcDir` pointing at the gbs output directory for
  MSVC, so cpptools can find `std.ifc`, `gs.ifc`, and the other `.ifc` files.
- `-fprebuilt-module-path` and `-fmodule-file=...` for gcc/clang output.

C++20 module IntelliSense in cpptools is still unofficial. It works best with
`cl.exe` and `.ifc` files; gcc/clang `.pcm` files may still produce some false
squiggles. See [vscode-cpptools#6302](https://github.com/microsoft/vscode-cpptools/issues/6302).
If you use a WSL compiler, point cpptools at a Linux remote/WSL workspace for
the best results; the Windows host cannot query that compiler for system
headers.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `gbs.executable` | `""` | Path to gbs. Supports `${workspaceFolder}` / `${env:NAME}`. |
| `gbs.compiler` | `"msvc"` | Initial `cl=` descriptor(s); comma-separate for multiple compilers. |
| `gbs.configurations` | `["debug","warnings"]` | Initial `config=` response files. |
| `gbs.runArguments` | `""` | Arguments for the selected executable. |
| `gbs.testArguments` | `""` | Extra arguments appended after the selected test names. |
| `gbs.problemMatcher` | `""` | Override the build task problem matcher (`$gbs-msvc`, `$gbs-gcc`, `$gbs-clang`). Older `$msVC` / `$gcc` / `$clang` values are mapped automatically. |
| `gbs.build.runTestsAfterBuild` | `false` | Run tests after a successful `build` or `rebuild`. Uses selected test cases, or all `tests.*` executables matching the current compiler/configuration when none are selected. Does not duplicate `buildAndTest`. |
| `gbs.build.runBenchmarksAfterBuild` | `false` | Run benchmarks after a successful `build` or `rebuild`. Uses selected benchmarks, or all benchmarks discovered in matching `tests.*` executables when none are selected. Does not duplicate `buildAndTest`. |
| `gbs.intellisense.autoConfigure` | `true` | Regenerate the `gbs:` C/C++ configurations after builds and selection changes. |
| `gbs.terminal.reuse` | `true` | Reuse the named terminal for each executable/test/benchmark group. Set to `false` to open a new terminal every run. |
| `gbs.terminal.clear` | `true` | Clear the terminal with `Clear-Host` / `cls` / `clear` before each run, test, benchmark, and build task. |
| `gbs.keybindings.f5` | `true` | Set to `false` to restore VS Code's normal F5 behaviour. |
| `gbs.debug.miDebuggerPath` | `""` | gdb/lldb path for `cppdbg`. |
| `gbs.debug.mimode` | `""` | `gdb` or `lldb` for native `cppdbg`. |

## Tests for the extension itself

The extension's pure helpers are tested with plain Node (no npm install needed):

```powershell
& "C:\Program Files\Microsoft Visual Studio\18\Insiders\MSBuild\Microsoft\VisualStudio\NodeJs\node.exe" .\test\run-tests.js
```

Any Node 18+ executable works; the path above is just the one available in this
repository's environment.
