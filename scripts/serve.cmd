@echo off
REM ============================================================
REM  启动 OFD 阅读器后端（前台运行，Ctrl+C 停止）
REM  默认 http://127.0.0.1:8099
REM  跑需要服务的测试前，先开一个窗口执行本脚本
REM ============================================================
cd /d "%~dp0.."
set PYTHONIOENCODING=utf-8
set PYTHONUTF8=1
python run.py
