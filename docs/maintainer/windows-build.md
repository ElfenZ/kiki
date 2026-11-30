# Build the Windows installer locally

Use [`scripts/build-win-installer.cmd`](../../scripts/build-win-installer.cmd) to build the Windows x64 NSIS installer from a checkout that contains the script. Run it from the repository root after installing the workspace dependencies with `pnpm install`.

## Choose a build

- **Full build:** Run the script without arguments. It builds workspace packages, builds the standalone CLI used as the desktop sidecar, and then builds the desktop app and installer.
- **Reuse packages and sidecar:** Pass `gui` only when the package and sidecar builds are already up to date for this checkout. This still runs the desktop build and produces an installer.

In Command Prompt:

```bat
scripts\build-win-installer.cmd
```

In Git Bash, redirect the output to a file to keep the build's exit status:

```bash
cmd //c "$(cygpath -w scripts/build-win-installer.cmd)" > build.log 2>&1
```

Check `$?` immediately after the command. Without `set -o pipefail`, a pipeline such as `… | tee build.log` reports `tee`'s status, so it can return `0` even if the build failed. For live output, enable `pipefail` in the same Bash shell before running the pipeline.

After the command succeeds, verify that it produced a fresh `Kiki_<version>_x64-setup.exe` for the expected version in `apps/kiki-gui/src-tauri/target/release/bundle/nsis/`. The directory can contain installers from earlier builds.

## Troubleshoot the MSVC environment

The script calls `vcvars64.bat` from the default Visual Studio 2022 Build Tools installation and checks that `cl.exe` is on `PATH` before running `pnpm`. Exit code `2` means the script did not find `vcvars64.bat` at its configured path. Exit code `3` means `cl.exe` was not found after the environment setup.

If Cargo reports `failed to find tool "cl.exe"` during a manual build, run the build from an x64 Visual Studio Developer Command Prompt, or load `vcvars64.bat` in the same `cmd.exe` session that will run the build. Use `where cl.exe` and `where link.exe` there to confirm that the MSVC compiler and linker resolve first. Git for Windows also ships a `link.exe`; it must not take precedence over the MSVC linker.
