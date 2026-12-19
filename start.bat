@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
echo ==========================================
echo    TuftLab Desktop - запуск приложения
echo ==========================================
echo.
where npm >nul 2>nul
if errorlevel 1 (
  echo [ОШИБКА] npm не найден. Установите Node.js: https://nodejs.org
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo Установка зависимостей: npm install...
  call npm install
  if errorlevel 1 (
    echo [ОШИБКА] Не удалось установить зависимости.
    pause
    exit /b 1
  )
  echo.
)
set NEED_BUILD=0
if not exist "dist\index.html" set NEED_BUILD=1
if not exist "dist-electron\electron\main.js" set NEED_BUILD=1
if /i "%~1"=="rebuild" set NEED_BUILD=1
if "%NEED_BUILD%"=="1" (
  echo Сборка приложения: npm run build...
  call npm run build
  if errorlevel 1 (
    echo [ОШИБКА] Сборка не удалась - смотрите сообщения выше.
    pause
    exit /b 1
  )
  echo.
) else (
  echo Сборка уже есть - запускаем без пересборки.
  echo Для принудительной пересборки: start.bat rebuild
  echo.
)
echo Запуск TuftLab...
call npm start
if errorlevel 1 (
  echo.
  echo [ОШИБКА] Приложение завершилось с ошибкой.
  pause
)
