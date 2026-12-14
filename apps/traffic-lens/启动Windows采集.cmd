@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "TRAFFIC_NODE=node"
if exist "%~dp0runtime\node.exe" set "TRAFFIC_NODE=%~dp0runtime\node.exe"
if not exist "collector.config.json" (
  echo 请先登录流量账本，添加这台电脑，下载配置。
  echo 将配置保存到本文件旁边，文件名为 collector.config.json。
  pause
  exit /b 1
)
"%TRAFFIC_NODE%" --version >nul 2>nul
if errorlevel 1 (
  echo 请先从 https://nodejs.org/ 安装 Node.js 24 或更新版本。
  pause
  exit /b 1
)
"%TRAFFIC_NODE%" collector.mjs
pause
