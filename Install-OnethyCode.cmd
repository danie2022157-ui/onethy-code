@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"
echo %CMDCMDLINE% | find /I "/c" >nul
if not errorlevel 1 (
  echo.
  if "%EXIT_CODE%"=="0" (
    echo [OnethyCode] Instalacao concluida! Pressione qualquer tecla para fechar...
  ) else (
    echo [OnethyCode] Instalacao falhou com codigo %EXIT_CODE%. Pressione qualquer tecla para fechar...
  )
  pause >nul
)
exit /b %EXIT_CODE%
