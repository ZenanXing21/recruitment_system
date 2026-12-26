@echo off
cd /d "%~dp0"
set "RECRUITMENT_ROOT=%~dp0"
powershell.exe -NoProfile -Command "$line=netstat -ano | Select-String '127.0.0.1:8766\s+0.0.0.0:0\s+LISTENING'; if($line){try{$r=Invoke-RestMethod 'http://127.0.0.1:8766/api/runtime' -TimeoutSec 3; $p=[int]($line.ToString().Trim() -split '\s+')[-1]; $expected=[IO.Path]::GetFullPath($env:RECRUITMENT_ROOT).TrimEnd([char]92); if($r.service -ne 'recruitment-agent' -or $r.pid -ne $p -or $r.root -ne $expected -or (Get-Process -Id $p -ErrorAction Stop).ProcessName -ne 'node'){throw 'Port 8766 owner is not the verified recruitment service'}; Stop-Process -Id $p -ErrorAction Stop; Start-Sleep -Milliseconds 500}catch{Write-Error $_;exit 1}}"
if errorlevel 1 (
  echo Unable to safely restart the recruitment service. Please check port 8766.
  pause
  exit /b 1
)
node src/server.js --personal
pause
