#include "../inc/compiler.h"
#include "../inc/env.h"
#include <filesystem>
#include <fstream>
#include <functional>

#ifndef _MSC_VER
void enumerate_compilers_msvc(environment const&, std::function<void(compiler&&)>) {}
#else
static void enumerate_compiler_msvc(std::filesystem::path msvc_path, std::function<void(compiler&&)> callback) {
	if (!std::filesystem::exists(msvc_path))
		return;

	for (auto const& dir : std::filesystem::directory_iterator(msvc_path)) {
		compiler comp;
		comp.name = "msvc";
		comp.name_and_version = "msvc_" + dir.path().filename().generic_string();
		comp.dir = dir;
		comp.executable = comp.dir / "bin" / "HostX64" / "x64" / "cl.exe";
		comp.linker = comp.dir / "bin" / "HostX64" / "x64" / "link.exe";
		comp.slib = comp.dir / "bin" / "HostX64" / "x64" / "lib.exe";
		comp.dlib = comp.linker;
		comp.std_module = comp.dir / "modules" / "std.ixx";

		comp.build_source = " {0:?} /Fo:{1:?} ";
		comp.build_module = " {0:?} /Fo:{1:?} ";
		comp.build_prefix = "call {0:?} @{1}/INCLUDE @{1}/SRC_INCLUDES /c /interface /TP /ifcOutput {1}/ ";
		comp.link_command = "call {0:?} /NOLOGO /DEBUG /OUT:{1}/{2} @{1}/LIBPATH";
		comp.slib_command = "call {0:?} /NOLOGO /OUT:{1}/{2} @{1}/LIBPATH";
		comp.dlib_command = "call {0:?} /NOLOGO /DEBUG /DLL /OUT:{1}/{2} @{1}/LIBPATH";
		comp.define = "/D";
		comp.include = "/I{0}";
		comp.module_path = " /ifcSearchDir {}";
		comp.windows_link_libraries = " ws2_32.lib winhttp.lib httpapi.lib";

		if (!std::filesystem::exists(comp.executable))
			continue;

		std::string const cmd = std::format(R"("{}" 1>nul 2>version)", comp.executable.generic_string());
		if (0 == std::system(cmd.c_str())) {
			std::string version;
			std::getline(std::ifstream("version"), version);

			std::string_view sv(version);
			sv.remove_prefix(sv.find_first_of("0123456789", 0));
			sv = sv.substr(0, sv.find_first_of(' '));

			extract_compiler_version(sv, comp.major, comp.minor, comp.patch);
			callback(std::move(comp));
			std::filesystem::remove("version");
		}
	}
}

void enumerate_compilers_msvc(environment const& env, std::function<void(compiler&&)> callback) {
	// Look for installations of Visual Studio
	std::string msvc_std_module{};
	if (0 == std::system("\">instpath.txt \"%ProgramFiles(x86)%/Microsoft Visual Studio/Installer/vswhere.exe\" -prerelease -property installationPath 2>nul\"")) {
		std::string line;
		std::ifstream file("instpath.txt");

		while (std::getline(file, line)) {
			std::filesystem::path const msvc_path(line);
			enumerate_compiler_msvc(msvc_path / "VC" / "Tools" / "MSVC", callback);
		}
		file.close();
		std::filesystem::remove("instpath.txt");
	}

	// Look for user installations of Microsoft Build Tools
	if (auto const prg_86 = env.get("ProgramFiles(x86)"); prg_86) {
		auto const build_tools_dir = std::filesystem::path(*prg_86) / "Microsoft Visual Studio" / "2022" / "BuildTools";
		if (std::filesystem::exists(build_tools_dir)) {
			// Find msvc compilers
			auto const msvc_path = build_tools_dir / "VC" / "Tools" / "MSVC";
			if (std::filesystem::exists(msvc_path)) {
				enumerate_compiler_msvc(msvc_path, callback);
			}
		}
	}
}
#endif
