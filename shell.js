// Pirka Campo (app instalable): funciona sin señal y sincroniza directo con la base de Pirka en Google Drive.
// La pantalla de registro viene de la base (campo/app/index.html, la publica Pirka PC) y se guarda en el teléfono.
(function () {
  'use strict';
  const CFG = window.PIRKA_CFG || {};
  const $ = s => document.querySelector(s);
  const LS = { get(k) { try { return JSON.parse(localStorage.getItem('pk.' + k)); } catch (_) { return null; } }, set(k, v) { try { localStorage.setItem('pk.' + k, JSON.stringify(v)); } catch (_) { } }, del(k) { try { localStorage.removeItem('pk.' + k); } catch (_) { } } };
  const SCOPE = 'https://www.googleapis.com/auth/drive email';
  const REDIR = location.origin + location.pathname.replace(/index\.html$/, '');
  const API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3';

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });

  // ---------- sesión de Google (flujo por redirección: funciona dentro de la app instalada en iPhone) ----------
  (function leerRetorno() {
    if (!location.hash || location.hash.indexOf('access_token=') < 0) return;
    const q = new URLSearchParams(location.hash.slice(1)), est = LS.get('estado');
    history.replaceState(null, '', location.pathname);
    if (!est || q.get('state') !== est) return;
    LS.del('estado');
    LS.set('tok', { t: q.get('access_token'), exp: Date.now() + (+q.get('expires_in') || 3600) * 1000 - 60000 });
  })();
  if (location.search.indexOf('error=') >= 0) { const e = new URLSearchParams(location.search).get('error'); history.replaceState(null, '', location.pathname); if (e !== 'access_denied') LS.set('errAuth', e); }
  const token = () => { const t = LS.get('tok'); return t && t.t && t.exp > Date.now() ? t.t : null; };
  function conectar() {
    if (!CFG.clientId) return mostrarError('Falta configurar el ID de cliente de Google (config.js).');
    const est = Math.random().toString(36).slice(2) + Date.now().toString(36); LS.set('estado', est);
    const p = new URLSearchParams({ client_id: CFG.clientId, redirect_uri: REDIR, response_type: 'token', scope: SCOPE, state: est, include_granted_scopes: 'true' });
    const u = LS.get('correo'); if (u) p.set('login_hint', u); else if (CFG.dominio) p.set('hd', CFG.dominio);
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + p;
  }

  // ---------- Google Drive ----------
  class SinSesion extends Error { constructor() { super('Conecta tu cuenta de Google para sincronizar.'); this.sinSesion = true; } }
  async function g(url, op = {}) {
    const t = token(); if (!t) { pedirConexion(); throw new SinSesion(); }
    let r; try { r = await fetch(url, { ...op, headers: { ...(op.headers || {}), Authorization: 'Bearer ' + t } }); } catch (e) { throw new Error('Sin conexión'); }
    if (r.status === 401) { LS.del('tok'); pedirConexion(); throw new SinSesion(); }
    if (!r.ok) { let m = ''; try { m = (await r.json()).error.message; } catch (_) { } throw new Error('Google Drive: ' + (m || r.status)); }
    return r;
  }
  const dq = { supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', corpora: 'allDrives' };
  async function listar(q, campos = 'files(id,name,createdTime,modifiedTime)') {
    let out = [], pt = '';
    do { const p = new URLSearchParams({ ...dq, q, fields: 'nextPageToken,' + campos, pageSize: '1000' }); if (pt) p.set('pageToken', pt); const j = await (await g(API + '/files?' + p)).json(); out = out.concat(j.files || []); pt = j.nextPageToken; } while (pt);
    return out;
  }
  const texto = async id => (await g(API + '/files/' + id + '?alt=media&supportsAllDrives=true')).text();
  async function carpetaBase() {
    let b = LS.get('baseId'); if (b) return b;
    const j = await (await g(API + '/files/' + CFG.baseArchivo + '?supportsAllDrives=true&fields=parents')).json();
    b = j.parents && j.parents[0]; if (!b) throw new Error('No se encontró la base de Pirka en Drive.'); LS.set('baseId', b); return b;
  }
  const ids = LS.get('ids') || {};
  async function sub(padre, nombre) {
    const k = padre + '/' + nombre; if (ids[k]) return ids[k];
    const L = await listar(`'${padre}' in parents and name = '${nombre}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`, 'files(id)');
    if (!L.length) throw new Error(`Todavía no existe la carpeta "${nombre}" en la base. Abre y guarda un proyecto en Pirka (PC).`);
    ids[k] = L[0].id; LS.set('ids', ids); return L[0].id;
  }
  async function archivo(padre, nombre) { const L = await listar(`'${padre}' in parents and name = '${nombre}' and trashed = false`); return L[0] || null; }
  async function json(padre, nombre) { const f = await archivo(padre, nombre); return f ? JSON.parse(await texto(f.id)) : null; }

  // ---------- usuario de Pirka vinculado al correo ----------
  async function usuario() {
    let correo = LS.get('correo');
    if (!correo || !LS.get('correoOk')) { const j = await (await g('https://www.googleapis.com/oauth2/v3/userinfo')).json(); correo = String(j.email || '').toLowerCase(); LS.set('correo', correo); LS.set('correoOk', 1); }
    const base = await carpetaBase(), U = (await json(base, 'usuarios.json')) || [];
    const u = U.find(x => x && x.activo !== false && String(x.correo || '').toLowerCase() === correo);
    if (!u) throw new Error(`Tu cuenta ${correo} no está vinculada a ningún usuario de Pirka. Pide al administrador que la registre en Pirka › Usuarios de la base › Correo.`);
    return { usuario: u.usuario, nombre: u.nombre || u.usuario, rol: u.rol, correo };
  }
  async function puede(u, id) {
    if (u.rol === 'admin') return true;
    let m = null; try { m = await json(await sub(await carpetaBase(), 'proyectos'), id + '.meta.json'); } catch (_) { }
    if (!m) return false; const p = m.permitidos; return !p || p.includes('*') || p.includes(u.usuario) || m.creadoPor === u.usuario;
  }

  // ---------- las mismas funciones que usa la pantalla (antes las hacía Google Apps Script) ----------
  window.PirkaAPI = {
    async listar() {
      const u = await usuario(), c = await sub(await carpetaBase(), 'campo');
      const F = (await listar(`'${c}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`)).filter(f => /\.json$/i.test(f.name));
      const out = [];
      for (const f of F) { try { const j = JSON.parse(await texto(f.id)); if (!j || !j.id || !Array.isArray(j.etapas) || !(await puede(u, j.id))) continue; out.push({ id: j.id, nombre: j.nombre || j.id, codigo: j.codigo || '', generado: j.generado, por: j.por || '', etapas: j.etapas.map(e => ({ id: e.id, nombre: e.nombre })) }); } catch (_) { } }
      out.sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
      return { usuario: u.nombre, proyectos: out };
    },
    async leer(id) {
      if (!/^[\w.-]+$/.test(id || '')) throw new Error('Proyecto no válido');
      const u = await usuario(); if (!(await puede(u, id))) throw new Error('No tienes permiso para este proyecto en Pirka.');
      const c = await sub(await carpetaBase(), 'campo'), f = await archivo(c, id + '.json');
      if (!f) throw new Error('Este proyecto todavía no está publicado para campo. Ábrelo y guárdalo una vez en Pirka.');
      const snap = await texto(f.id), gen = new Date(JSON.parse(snap).generado || 0).getTime();
      const reg = await sub(c, 'registros'), pend = [];
      for (const r of await listar(`'${reg}' in parents and name contains '${id}__' and trashed = false`)) {
        if (r.name.indexOf(id + '__') !== 0 || new Date(r.createdTime).getTime() < gen - 60000) continue;
        try { const x = JSON.parse(await texto(r.id)); pend.push({ nombre: r.name, etapa: x.etapa, por: x.por, creado: x.creado, avances: x.avances || [] }); } catch (_) { }
      }
      pend.sort((a, b) => a.nombre < b.nombre ? -1 : 1);
      return { usuario: u.nombre, snap, pend };
    },
    async guardar(id, etapa, avances) {
      if (!/^[\w.-]+$/.test(id || '')) throw new Error('Proyecto no válido');
      const u = await usuario(); if (!(await puede(u, id))) throw new Error('No tienes permiso para este proyecto en Pirka.');
      const limpio = (avances || []).filter(a => a && a.id && /^\d{4}-\d{2}-\d{2}$/.test(a.fecha) && isFinite(+a.met) && +a.met >= 0).map(a => ({ id: String(a.id), fecha: a.fecha, met: Math.round(+a.met * 10000) / 10000 }));
      if (!limpio.length) throw new Error('No hay avance válido para guardar');
      const reg = await sub(await sub(await carpetaBase(), 'campo'), 'registros');
      const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15), nombre = `${id}__${ts}__${Math.random().toString(36).slice(2, 8)}.json`;
      const cuerpo = { v: 1, obra: id, etapa: etapa || null, por: u.nombre, usuario: u.usuario, correo: u.correo, creado: new Date().toISOString(), avances: limpio, desde: 'pirka-campo-app' };
      const bd = 'pk' + Math.random().toString(36).slice(2);
      const body = `--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: nombre, parents: [reg], mimeType: 'application/json' })}\r\n--${bd}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(cuerpo)}\r\n--${bd}--`;
      await g(UP + '/files?uploadType=multipart&supportsAllDrives=true&fields=id', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + bd }, body });
      return { nombre, creado: cuerpo.creado, por: u.nombre, n: limpio.length };
    }
  };

  // ---------- interfaz del contenedor ----------
  function pedirConexion() { if (!navigator.onLine) return; $('#pk-con').classList.add('on'); }
  $('#pk-con-b').onclick = conectar;
  function mostrarError(m) { $('#pk-err').textContent = m; }
  function pantallaInicio(msg, conBoton) {
    $('#pk-shell').classList.remove('oculto'); $('#pk-msg').textContent = msg;
    $('#pk-acc').innerHTML = conBoton ? `<button id="pk-login">Iniciar sesión con Google</button>` : '<div class="spin"></div>';
    if (conBoton) $('#pk-login').onclick = conectar;
  }

  // la pantalla de registro (misma que publica Pirka PC en la base) se monta aquí y se guarda para abrir sin señal
  let montada = false;
  function montar(html) {
    const d = new DOMParser().parseFromString(html, 'text/html');
    d.querySelectorAll('head style').forEach(s => document.head.appendChild(s));
    const scripts = [...d.body.querySelectorAll('script')].map(s => s.textContent); d.body.querySelectorAll('script').forEach(s => s.remove());
    [...d.body.children].forEach(n => document.body.appendChild(n));
    const fix = document.createElement('style'); // ajustes de presentación propios de la app instalada
    fix.textContent = '.hero{padding-bottom:30px!important}.lista{margin-top:16px!important}' +
      '.bar{visibility:hidden;transform:translateY(calc(100% + env(safe-area-inset-bottom) + 60px))!important}' +
      '.bar.on{visibility:visible;transform:none!important}' +
      '#offl{visibility:hidden;transform:translate(-50%,calc(-100% - env(safe-area-inset-top) - 30px))!important}' +
      '#offl.on{visibility:visible;transform:translate(-50%,0)!important}' +
      '.toast:not(.on){visibility:hidden}';
    document.head.appendChild(fix);
    $('#pk-shell').classList.add('oculto'); montada = true;
    for (const code of scripts) { try { (0, eval)(code); } catch (e) { console.error(e); } }
  }
  async function traerPantalla() {
    const app = await sub(await sub(await carpetaBase(), 'campo'), 'app'), f = await archivo(app, 'index.html');
    if (!f) throw new Error('La base todavía no tiene la pantalla de Pirka Campo. Abre y guarda un proyecto con Pirka 1.17.5 o superior.');
    const html = await texto(f.id); const v = (html.match(/<!-- pirka-campo ([\d.]+) -->/) || [])[1] || '';
    const ant = LS.get('app'); if (!ant || ant.html !== html) LS.set('app', { html, v, t: Date.now() });
    return html;
  }

  window.addEventListener('online', () => { if (!token()) pedirConexion(); });
  window.addEventListener('pk-conectado', () => { $('#pk-con').classList.remove('on'); window.dispatchEvent(new Event('online')); });

  (async function arrancar() {
    const err = LS.get('errAuth'); if (err) { LS.del('errAuth'); }
    const guardada = LS.get('app');
    if (guardada && guardada.html) {
      montar(guardada.html);
      if (navigator.onLine) { if (!token()) pedirConexion(); else traerPantalla().catch(() => { }); } // la versión nueva de la pantalla se usa al volver a abrir
      return;
    }
    if (!navigator.onLine) return pantallaInicio('La primera vez necesitas internet para iniciar sesión y descargar tus proyectos. Después funciona sin señal.', false);
    if (!token()) { pantallaInicio('Inicia sesión con tu cuenta de ' + (CFG.empresa || 'la empresa') + ' para usar Pirka Campo. Después funciona sin señal.', true); if (err) mostrarError('No se pudo iniciar sesión (' + err + '). Inténtalo otra vez.'); return; }
    try { pantallaInicio('Descargando la pantalla de registro…', false); montar(await traerPantalla()); }
    catch (e) { pantallaInicio('No se pudo abrir Pirka Campo.', !!(e && e.sinSesion)); mostrarError(e.message || String(e)); }
  })();
})();
