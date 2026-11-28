@echo off
REM Focus Tree 데스크톱 앱 빌드 (Windows 10/11, Python 3.10+)
cd /d %~dp0
python -m pip install -r requirements.txt || goto :err
REM 나무 그리기 코드·스타일은 크롬 확장과 공유
copy /y ..\extension\lib\tree.js web\tree.js >nul || goto :err
copy /y ..\extension\ui.css web\ui.css >nul || goto :err
python -m PyInstaller --noconfirm --onefile --noconsole --name FocusTree --add-data "web;web" app.py || goto :err
echo.
echo 완료: dist\FocusTree.exe
pause
exit /b 0
:err
echo 빌드 실패
pause
exit /b 1
