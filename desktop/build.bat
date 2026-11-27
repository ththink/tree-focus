@echo off
REM Focus Tree 데스크톱 앱 빌드 (Windows, Python 3.10+ 필요)
cd /d %~dp0
python -m pip install -r requirements.txt
python -m PyInstaller --noconfirm --onefile --noconsole --name FocusTree app.py
echo.
echo 완료: dist\FocusTree.exe
pause
