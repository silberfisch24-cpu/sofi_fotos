@echo off
rem Testvarianten fuer die Regressionspruefung (Windows)
rem Aufruf: testvarianten.bat <Basis-JSON> <Ordner mit den RAWs> [weitere Optionen, z. B. --einfrieren]
rem Beispiel: testvarianten.bat einstellungen\2026-12-12_christian_v2.18.json "C:\Users\...\SoFi_raw" --einfrieren
setlocal
rem Ordner dieser Datei merken: "shift" verschiebt auch %0, danach zeigte %~dp0 auf das aktuelle Verzeichnis
set "HIER=%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo Python wurde nicht gefunden. Bitte Python 3.11 oder neuer von https://www.python.org installieren
  echo ^(Haken bei "Add python.exe to PATH" setzen^) und dann einmal ausfuehren:
  echo     python -m pip install -r "%HIER%requirements.txt"
  pause
  exit /b 1
)
if "%~2"=="" (
  echo Aufruf: testvarianten.bat ^<Basis-JSON^> ^<Ordner mit den RAWs^> [Optionen]
  pause
  exit /b 1
)
python -c "import numpy, numba, rawpy, tifffile, scipy" 2>nul
if errorlevel 1 (
  echo Es fehlen Python-Pakete. Installiere sie jetzt ...
  python -m pip install -r "%HIER%requirements.txt" || (pause & exit /b 1)
)
set "PARAM=%~1"
set "ORDNER=%~2"
shift
shift
set "REST="
:loop
if "%~1"=="" goto run
set "REST=%REST% %1"
shift
goto loop
:run
python "%HIER%testvarianten.py" "%PARAM%" --ordner "%ORDNER%" %REST%
pause
