@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist "%~dp0certs\extra-ca.pem" set "NODE_EXTRA_CA_CERTS=%~dp0certs\extra-ca.pem"
echo Iniciando Sistema de Transferencia UP MAIS / Sankhya na porta 3045...
start "" "http://localhost:3045"
node server.js
pause
