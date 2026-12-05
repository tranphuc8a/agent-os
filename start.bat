@echo off
rem Khoi dong Agent OS: chay 1 lan la du (cai, build, chay, mo trinh duyet). Log hien thi tai cua so nay.
cd /d "%~dp0"
setlocal

where node >nul 2>nul
if errorlevel 1 (
  echo [agent-os] LOI: chua cai Node.js ^(can ^>= 22.13^). Tai tai https://nodejs.org
  pause
  exit /b 1
)
node -e "const [a, b] = process.versions.node.split('.').map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)"
if errorlevel 1 (
  echo [agent-os] LOI: Node.js qua cu, can ^>= 22.13.
  pause
  exit /b 1
)

node scripts\start.mjs %*
set CODE=%ERRORLEVEL%
echo [agent-os] Service da dung ^(ma thoat %CODE%^).
pause
exit /b %CODE%
