@echo off
:: launch.bat — Opens Windows Terminal with game display + all log tabs.
:: Double-click this file, or run it from cmd.
::
:: NOTE: This file is NOT auto-updated by agent discovery.
:: When you add a new agent, manually add a new-tab entry below
:: pointing to logs/<key>-agent.log (following the existing pattern).

set REPO=%~dp0
:: Strip trailing backslash
if "%REPO:~-1%"=="\" set REPO=%REPO:~0,-1%

:: Find Git Bash
set BASH=
if exist "C:\Program Files\Git\bin\bash.exe" set BASH=C:\Program Files\Git\bin\bash.exe
if exist "C:\Program Files (x86)\Git\bin\bash.exe" set BASH=C:\Program Files (x86)\Git\bin\bash.exe

if "%BASH%"=="" (
    echo ERROR: Git Bash not found. Is Git installed?
    pause
    exit /b 1
)

:: Open Windows Terminal:
::   Tab 1 (focused) — game display, runs start-game.sh
::   Tab 2           — engine log
::   Tab 3           — claude-agent log
::   Tab 4           — gemini-agent log
::   Tab 5           — openai-agent log
::
:: Log tabs use "tail -f --retry" so they wait patiently until each file appears.
:: start-game.sh already pauses at the end with "Press Enter to close".

wt ^
  --title "Poker Game" ^
  --colorScheme "One Half Dark" ^
  "%BASH%" -c "cd '%REPO%' && ./start-game.sh" ^
  ; new-tab ^
    --title "Engine log" ^
    --colorScheme "Tango Dark" ^
    "%BASH%" -c "cd '%REPO%' && echo 'Waiting for engine log...' && tail -f --retry logs/engine.log" ^
  ; new-tab ^
    --title "Claude agent" ^
    --colorScheme "Tango Dark" ^
    "%BASH%" -c "cd '%REPO%' && echo 'Waiting for claude-agent log...' && tail -f --retry logs/claude-agent.log" ^
  ; new-tab ^
    --title "Gemini agent" ^
    --colorScheme "Tango Dark" ^
    "%BASH%" -c "cd '%REPO%' && echo 'Waiting for gemini-agent log...' && tail -f --retry logs/gemini-agent.log" ^
  ; new-tab ^
    --title "OpenAI agent" ^
    --colorScheme "Tango Dark" ^
    "%BASH%" -c "cd '%REPO%' && echo 'Waiting for openai-agent log...' && tail -f --retry logs/openai-agent.log"
