@echo off
rem Startet Finsternis-Fusion im Browser (lokaler Server, noetig fuer RAW/CR3).
cd /d "%~dp0"
python scripts\serve.py
pause
