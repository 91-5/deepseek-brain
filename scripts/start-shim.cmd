@echo off
rem ===========================================================================
rem  deepseek-brain shim launcher (idempotent) - unified four-brain launcher
rem
rem  Usage:  scripts\start-shim.cmd [grok|chatgpt|doubao]
rem          (no argument = deepseek, the default brain on port 8790)
rem
rem  Design notes:
rem   * Project root is derived from %~dp0\.. so the repo can live anywhere.
rem     No hardcoded absolute path.
rem   * Idempotent guard: if the site's port already LISTENS we exit 0 and never
rem     start a second instance. Two node processes sharing one Chrome profile
rem     directory cause a Chromium profile lock conflict, which is nastier than
rem     EADDRINUSE.
rem   * SITE mapping and default ports below MUST stay in sync with src/sites.ts.
rem   * PORT env var overrides the site default; config.ts reads the same var,
rem     so the guard and the server always agree on the port.
rem   * stdout/stderr are APPENDED to dated files under logs\ so history is
rem     never overwritten. deepseek keeps the legacy shim-<date>.log naming;
rem     the other sites get shim-<site>-<date>.log (webchat-brain convention).
rem   * Readiness is polled on /health for up to ~30s, then this script exits
rem     and leaves the detached node process running.
rem
rem  Comments are intentionally ASCII-only: a .cmd carrying UTF-8 or GBK text
rem  renders as mojibake unless the console codepage happens to match.
rem ===========================================================================
setlocal EnableExtensions

rem --- 1. site + default port (keep in sync with src/sites.ts) ---------------
rem  Empty/unknown first argument falls back to deepseek so the historical bare
rem  call "start-shim.cmd" (dp watchdog, HKCU Run key) keeps working unchanged.
set "SITE=%~1"
if /i "%SITE%"=="grok" (
    if not defined PORT set "PORT=8792"
) else if /i "%SITE%"=="chatgpt" (
    if not defined PORT set "PORT=8793"
) else if /i "%SITE%"=="doubao" (
    if not defined PORT set "PORT=8794"
) else (
    if defined SITE if /i not "%SITE%"=="deepseek" (
        echo [shim] WARNING: unknown site "%SITE%", falling back to deepseek.
    )
    set "SITE=deepseek"
    if not defined PORT set "PORT=8790"
)

rem --- 1b. generous timeouts (2026-12-08: deep thinking often runs > 4 min) --
if not defined TIMEOUT_MS set "TIMEOUT_MS=480000"
if not defined THINKING_TIMEOUT_MS set "THINKING_TIMEOUT_MS=600000"

rem --- 2. project root, derived from this script's own location --------------
for %%I in ("%~dp0..") do set "PROJROOT=%%~fI"

if not exist "%PROJROOT%\dist\cli.js" (
    echo [shim] FATAL: "%PROJROOT%\dist\cli.js" not found. Run "npm run build" first.
    endlocal & exit /b 1
)

rem --- 3. idempotent guard ---------------------------------------------------
rem  PORTSTATE stays empty if the probe itself could not run. We then refuse to
rem  start blind: a false "free" verdict risks a duplicate instance, and a false
rem  "listening" verdict would silently never start. Refusing loudly wins.
set "PORTSTATE="
for /f "usebackq delims=" %%S in (`powershell -NoProfile -Command "$c = @(Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue); if ($c.Count -gt 0) { 'LISTENING' } else { 'FREE' }"`) do set "PORTSTATE=%%S"

if /i "%PORTSTATE%"=="LISTENING" (
    echo [shim] port %PORT% is already listening - shim already running. Nothing to do.
    endlocal & exit /b 0
)
if not "%PORTSTATE%"=="FREE" (
    echo [shim] FATAL: could not probe port %PORT% ^(probe state="%PORTSTATE%"^). Refusing to start blind.
    endlocal & exit /b 1
)

rem --- 4. locate node -------------------------------------------------------
set "NODE="
for %%N in (node.exe) do if not defined NODE set "NODE=%%~$PATH:N"
if not defined NODE (
    echo [shim] FATAL: node.exe not found on PATH. Node ^>=20 is required.
    endlocal & exit /b 1
)

rem --- 5. locate curl.exe (in PATH, else the known System32 copy) -----------
set "CURL="
for %%C in (curl.exe) do if not defined CURL set "CURL=%%~$PATH:C"
if not defined CURL if exist "%SystemRoot%\System32\curl.exe" set "CURL=%SystemRoot%\System32\curl.exe"
if not defined CURL (
    echo [shim] FATAL: curl.exe not found. Needed for the /health readiness probe.
    endlocal & exit /b 1
)

rem --- 6. dated log files (append, keep history) ----------------------------
rem  deepseek keeps its legacy log name; other sites are tagged (matches the
rem  log naming webchat-brain used for these three sites).
set "STAMP="
for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd"`) do set "STAMP=%%D"
if not defined STAMP set "STAMP=unknown-date"
set "LOGNAME=shim"
if /i not "%SITE%"=="deepseek" set "LOGNAME=shim-%SITE%"

if not exist "%PROJROOT%\logs" mkdir "%PROJROOT%\logs" >nul 2>&1
set "LOG=%PROJROOT%\logs\%LOGNAME%-%STAMP%.log"
set "ERRLOG=%PROJROOT%\logs\%LOGNAME%-%STAMP%.err.log"

rem --- 7. launch detached so the shim outlives this script ------------------
rem  "start" (without /wait) hands node its own process; this script exits while
rem  node keeps running. PORT/SITE/TIMEOUT_* stay in the child environment, so
rem  config.ts and cli.ts pick them up via loadConfig(process.env).
echo [shim] starting: node dist\cli.js --site %SITE%  (port %PORT%, cwd "%PROJROOT%")
rem  NB: "cd ... || exit /b 1" would be wrong. cmd parses "a || b & c" as
rem  "(a || b) & c", so the trailing exit would fire even when cd succeeded.
cd /d "%PROJROOT%"
if errorlevel 1 (
    echo [shim] FATAL: could not cd to "%PROJROOT%".
    endlocal & exit /b 1
)
start "" /b "%NODE%" "%PROJROOT%\dist\cli.js" --site %SITE% 1>>"%LOG%" 2>>"%ERRLOG%"

rem --- 8. readiness probe: /health must answer 200 within ~30s ---------------
set "HEALTH=http://127.0.0.1:%PORT%/health"
set "TRIES=0"
:wait_ready
set /a TRIES+=1
"%CURL%" -s -f -o NUL "%HEALTH%" >nul 2>&1
if not errorlevel 1 goto :ready
if %TRIES% geq 30 goto :not_ready
ping -n 2 127.0.0.1 >nul 2>&1
goto :wait_ready

:not_ready
echo [shim] WARNING: %HEALTH% did not answer 200 within ~30s ^(tried %TRIES% times^).
echo [shim] The process WAS launched. On a first run it may still be waiting for
echo [shim] you to log in to the site in the Chrome window it opened.
echo [shim] stdout: %LOG%
echo [shim] stderr: %ERRLOG%
endlocal & exit /b 0

:ready
echo [shim] READY: %HEALTH% returned 200 after %TRIES% attempt^(s^).
echo [shim] stdout: %LOG%
echo [shim] stderr: %ERRLOG%
endlocal & exit /b 0
