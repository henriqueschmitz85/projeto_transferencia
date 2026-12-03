@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist "%~dp0certs\extra-ca.pem" set "NODE_EXTRA_CA_CERTS=%~dp0certs\extra-ca.pem"
:loop
echo [%date% %time%] Servidor de Transferencia UP MAIS rodando em http://localhost:3045
node server.js
echo [%date% %time%] Servidor encerrado. Reiniciando em 3 segundos...
timeout /t 3 /nobreak >nul
goto loop
