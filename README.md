# Pirka Campo

App instalable (PWA) para registrar el avance real del cronograma valorizado de Pirka desde el celular, con o sin señal.
Sincroniza directo con la base de Pirka en Google Drive (carpeta `campo/`). La pantalla de registro la publica Pirka PC en la base.

Con `servidor` en `config.js` (Google Apps Script en la cuenta de la empresa) cada persona inicia sesión una sola vez con su usuario y contraseña de Pirka, sin correo.

Configuración por empresa: `config.js` (servidor, ID de cliente OAuth de Google y archivo pirka-base.json de la base).
