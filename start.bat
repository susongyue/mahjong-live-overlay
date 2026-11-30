@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 日麻直播记谱系统

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [错误] 未检测到 Node.js，请先安装 Node.js 18 或更高版本。
  echo   下载地址: https://nodejs.org/
  echo.
  pause
  exit /b 1
)

echo.
echo   日麻直播记谱系统
echo   --------------------------------
echo   控制台:   http://localhost:7788/panel
echo   图文层:   http://localhost:7788/overlay
echo   OBS 浏览器源: 1920x1080, 勾选"关闭源时关闭页面"
echo.
echo   关闭此窗口即停止服务
echo.

if not "%ZHIBO_NO_OPEN%"=="1" (
  start "" /b cmd /c "timeout /t 2 >nul & start http://localhost:7788/panel"
)

node server.js

if errorlevel 1 (
  echo.
  echo   [提示] 服务已退出。若为端口占用，请关闭其它窗口，或改用其它端口启动。
  echo.
  pause
)
