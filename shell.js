// Pirka Campo (app instalable): funciona sin señal y sincroniza directo con la base de Pirka en Google Drive.
// La pantalla de registro viene de la base (campo/app/index.html, la publica Pirka PC) y se guarda en el teléfono.
(function () {
  'use strict';
  const CFG = window.PIRKA_CFG || {};
  const $ = s => document.querySelector(s);
  const LS = { get(k) { try { return JSON.parse(localStorage.getItem('pk.' + k)); } catch (_) { return null; } }, set(k, v) { try { localStorage.setItem('pk.' + k, JSON.stringify(v)); } catch (_) { } }, del(k) { try { localStorage.removeItem('pk.' + k); } catch (_) { } } };
  // con servidor (config.js) se inicia sesión una sola vez y el celular no toca Google Drive; sin servidor, va directo a Drive como antes
  const SRV = String(CFG.servidor || '').replace(/\/a\/macros\/[^/]+\//, '/macros/');
  const SCOPE = 'https://www.googleapis.com/auth/drive email';
  const REDIR = location.origin + location.pathname.replace(/index\.html$/, '');
  const API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3';

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => { }); // pide al teléfono que no borre lo guardado

  // ---------- sesión de Google (flujo por redirección: funciona dentro de la app instalada en iPhone) ----------
  (function leerRetorno() {
    if (!location.hash || !/access_token=|error=/.test(location.hash)) return;
    const q = new URLSearchParams(location.hash.slice(1)), est = LS.get('estado');
    history.replaceState(null, '', location.pathname);
    if (q.get('error')) { if (q.get('error') !== 'access_denied') LS.set('errAuth', q.get('error')); return; }
    if (!est || q.get('state') !== est) return;
    LS.del('estado'); LS.del('correoOk'); // pudo entrar con otra cuenta: se vuelve a comprobar
    if (SRV) return;
    LS.set('tok', { t: q.get('access_token'), exp: Date.now() + (+q.get('expires_in') || 3600) * 1000 - 60000 });
  })();
  if (location.search.indexOf('error=') >= 0) { const e = new URLSearchParams(location.search).get('error'); history.replaceState(null, '', location.pathname); if (e !== 'access_denied') LS.set('errAuth', e); }
  const conSesion = () => SRV ? !!LS.get('ses') : !!token();
  const token = () => { const t = LS.get('tok'); return t && t.t && t.exp > Date.now() ? t.t : null; };
  function conectar() {
    if (!CFG.clientId) return mostrarError('Falta configurar el ID de cliente de Google (config.js).');
    const est = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join(''); LS.set('estado', est);
    const p = new URLSearchParams({ client_id: CFG.clientId, redirect_uri: REDIR, response_type: 'token', scope: SCOPE, state: est, include_granted_scopes: 'true' });
    const u = LS.get('correo'); if (u) p.set('login_hint', u); else if (CFG.dominio) p.set('hd', CFG.dominio);
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + p;
  }

  // ---------- servidor de Pirka Campo ----------
  async function srv(fn, a, ms) {
    const ses = LS.get('ses'); if (!ses && !/^entrar/.test(fn)) { pedirConexion(); throw new SinSesion(); }
    const ac = new AbortController(), reloj = setTimeout(() => ac.abort(), ms || 45000); let t;
    // texto simple: así el navegador no hace una consulta previa que Apps Script no responde
    try { const r = await fetch(SRV, { method: 'POST', body: JSON.stringify({ fn, a: a || {}, ses: ses ? ses.t : '' }), signal: ac.signal }); t = await r.text(); }
    catch (e) { throw Object.assign(new Error('Sin conexión'), { red: true }); } finally { clearTimeout(reloj); }
    let j; try { j = JSON.parse(t); } catch (_) { throw new Error('El servidor de Pirka no respondió bien. Inténtalo en un momento.'); }
    if (j.error) { if (j.cod === 'sesion') { const x = LS.get('ses'); if (x && ses && x.t === ses.t) LS.del('ses'); pedirConexion(); throw new SinSesion(); } throw Object.assign(new Error(j.error), { cod: j.cod }); }
    return j.r;
  }
  const guardado = async k => { try { const c = await (await caches.open(DATOS)).match(llave(k)); return c ? { mod: c.headers.get('x-mod'), txt: await c.text() } : null; } catch (_) { return null; } };
  const guardaTxt = async (k, mod, txt) => { try { await (await caches.open(DATOS)).put(llave(k), new Response(txt, { headers: { 'x-mod': mod } })); } catch (_) { } };
  // una sola consulta trae todos los proyectos; solo viaja lo que cambió
  const todo = ms => unaVez('todo', ms, async () => {
    const tiene = {}, mods = {}, tmods = {};
    for (const p of LS.get('conocidos') || []) { const [a, b] = await Promise.all([guardado('s-' + p), guardado('t-' + p)]); if (a) { tiene['s-' + p] = a; mods[p] = a.mod; } if (b) { tiene['t-' + p] = b; tmods[p] = b.mod; } }
    const r = await srv('todo', { mods, tmods }, 60000);
    for (const p of r.proyectos) {
      if (p.snap != null) await guardaTxt('s-' + p.id, p.mod, p.snap); else p.snap = tiene['s-' + p.id].txt;
      if (p.tmod) { if (p.tar != null) await guardaTxt('t-' + p.id, p.tmod, p.tar); else p.tar = tiene['t-' + p.id].txt; }
    }
    LS.set('conocidos', r.proyectos.map(p => p.id)); limpiarDatos(r.proyectos.flatMap(p => p.tmod ? ['s-' + p.id, 't-' + p.id] : ['s-' + p.id]));
    return r;
  });
  const uno = async id => { const r = await todo(10000), p = r.proyectos.find(x => x.id === id); if (!p) throw new Error('Este proyecto no está publicado para campo o no tienes permiso.'); return { r, p }; };

  // ---------- Google Drive ----------
  class SinSesion extends Error { constructor() { super('Conecta tu cuenta de Google para sincronizar.'); this.sinSesion = true; } }
  const espera = ms => new Promise(r => setTimeout(r, ms));
  async function g(url, op = {}) {
    const leer = !op.method || op.method === 'GET';
    for (let intento = 0; ; intento++) {
      const t = token(); if (!t) { pedirConexion(); throw new SinSesion(); }
      // con señal débil una petición puede quedar colgada: se corta para no dejar la app esperando
      const ac = new AbortController(), reloj = setTimeout(() => ac.abort(), op.ms || (leer ? 25000 : 40000));
      let r, cuerpo;
      try { r = await fetch(url, { ...op, signal: ac.signal, headers: { ...(op.headers || {}), Authorization: 'Bearer ' + t } }); cuerpo = await r.text(); }
      catch (e) { throw Object.assign(new Error('Sin conexión'), { red: true }); } finally { clearTimeout(reloj); }
      if (r.ok) return cuerpo;
      if (r.status === 401) { LS.del('tok'); pedirConexion(); throw new SinSesion(); }
      let m = '', razon = ''; try { const e = JSON.parse(cuerpo).error; m = e.message; razon = ((e.errors || [])[0] || {}).reason || ''; } catch (_) { }
      if (leer && intento < 2 && (r.status === 429 || r.status >= 500 || /rateLimit/i.test(razon))) { await espera(600 * 2 ** intento + Math.random() * 400); continue; }
      if (r.status === 404) { LS.del('baseId'); LS.del('ids'); for (const k in ids) delete ids[k]; } // la carpeta pudo cambiar: se vuelve a buscar la próxima vez
      throw new Error('Google Drive: ' + (m || r.status));
    }
  }
  // reparte las descargas de a 6 para no esperar una por una
  async function enParalelo(L, fn) { const out = new Array(L.length); let i = 0; await Promise.all([...Array(Math.min(6, L.length))].map(async () => { while (i < L.length) { const k = i++; out[k] = await fn(L[k], k); } })); return out; }
  const dq = { supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', corpora: 'allDrives' };
  async function listar(q, campos = 'files(id,name,createdTime,modifiedTime)') {
    let out = [], pt = '';
    do { const p = new URLSearchParams({ ...dq, q, fields: 'nextPageToken,' + campos, pageSize: '1000' }); if (pt) p.set('pageToken', pt); const j = JSON.parse(await g(API + '/files?' + p)); out = out.concat(j.files || []); pt = j.nextPageToken; } while (pt);
    return out;
  }
  const bajar = id => g(API + '/files/' + id + '?alt=media&supportsAllDrives=true');
  // copia local por archivo: solo se vuelve a descargar lo que cambió en Drive
  const DATOS = 'pirka-datos', mem = new Map(), llave = id => './_datos/' + id;
  async function texto(f) {
    if (!f.modifiedTime) return bajar(f.id);
    const m = mem.get(f.id); if (m && m.mod === f.modifiedTime) return m.txt;
    const txt = (async () => {
      try { const c = await (await caches.open(DATOS)).match(llave(f.id)); if (c && c.headers.get('x-mod') === f.modifiedTime) return await c.text(); } catch (_) { }
      const t = await bajar(f.id);
      try { await (await caches.open(DATOS)).put(llave(f.id), new Response(t, { headers: { 'x-mod': f.modifiedTime } })); } catch (_) { }
      return t;
    })();
    mem.set(f.id, { mod: f.modifiedTime, txt }); txt.catch(() => mem.delete(f.id)); return txt;
  }
  async function limpiarDatos(vigentes) { try { const c = await caches.open(DATOS), v = new Set(vigentes); for (const k of await c.keys()) { const id = k.url.split('/').pop(); if (!v.has(id)) { c.delete(k); mem.delete(id); } } } catch (_) { } }
  // misma consulta pedida varias veces a la vez (una por proyecto): se hace una sola
  const memo = new Map();
  function unaVez(k, ms, fn) { const m = memo.get(k); if (m && Date.now() - m.t < ms) return m.p; const p = fn(); memo.set(k, { t: Date.now(), p }); p.catch(() => { const x = memo.get(k); if (x && x.p === p) memo.delete(k); }); return p; }
  async function carpetaBase() {
    let b = LS.get('baseId'); if (b) return b;
    const j = JSON.parse(await unaVez('base', 10000, () => g(API + '/files/' + CFG.baseArchivo + '?supportsAllDrives=true&fields=parents')));
    b = j.parents && j.parents[0]; if (!b) throw new Error('No se encontró la base de Pirka en Drive.'); LS.set('baseId', b); return b;
  }
  const ids = LS.get('ids') || {};
  async function sub(padre, nombre) {
    const k = padre + '/' + nombre; if (ids[k]) return ids[k];
    const L = await unaVez('sub:' + k, 10000, () => listar(`'${padre}' in parents and name = '${nombre}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`, 'files(id)'));
    if (!L.length) throw new Error(`Todavía no existe la carpeta "${nombre}" en la base. Abre y guarda un proyecto en Pirka (PC).`);
    ids[k] = L[0].id; LS.set('ids', ids); return L[0].id;
  }
  async function archivo(padre, nombre) { const L = await listar(`'${padre}' in parents and name = '${nombre}' and trashed = false`); return L[0] || null; }
  async function json(padre, nombre) { const f = await archivo(padre, nombre); return f ? JSON.parse(await texto(f)) : null; }

  // ---------- usuario de Pirka vinculado al correo ----------
  const usuario = () => unaVez('usuario', 300000, leerUsuario);
  async function leerUsuario() {
    let correo = LS.get('correo');
    if (!correo || !LS.get('correoOk')) { const j = JSON.parse(await g('https://www.googleapis.com/oauth2/v3/userinfo')); correo = String(j.email || '').toLowerCase(); LS.set('correo', correo); LS.set('correoOk', 1); }
    const base = await carpetaBase(), U = (await json(base, 'usuarios.json')) || [];
    const u = U.find(x => x && x.activo !== false && String(x.correo || '').toLowerCase() === correo);
    if (!u) throw new Error(`Tu cuenta ${correo} no está vinculada a ningún usuario de Pirka. Pide al administrador que la registre en Pirka › Usuarios de la base › Correo.`);
    return { usuario: u.usuario, nombre: u.nombre || u.usuario, rol: u.rol, correo };
  }
  async function puede(u, id) {
    if (u.rol === 'admin') return true;
    const pr = await sub(await carpetaBase(), 'proyectos'), f = (await unaVez('metas', 20000, () => listar(`'${pr}' in parents and trashed = false`))).find(x => x.name === id + '.meta.json');
    const m = f ? JSON.parse(await texto(f)) : null;
    if (!m) return false; const p = m.permitidos; return !p || p.includes('*') || p.includes(u.usuario) || m.creadoPor === u.usuario;
  }

  // ---------- las mismas funciones que usa la pantalla (antes las hacía Google Apps Script) ----------
  const publicados = (c, ms) => unaVez('campo', ms, async () => (await listar(`'${c}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`)).filter(f => /\.json$/i.test(f.name)));
  async function permitido(id) { if (!/^[\w.-]+$/.test(id || '')) throw new Error('Proyecto no válido'); const u = await usuario(); if (!(await puede(u, id))) throw new Error('No tienes permiso para este proyecto en Pirka.'); return u; }
  function subir(carpeta, nombre, o, ms) {
    const bd = 'pk' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    const body = `--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: nombre, parents: [carpeta], mimeType: 'application/json' })}\r\n--${bd}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(o)}\r\n--${bd}--`;
    return g(UP + '/files?uploadType=multipart&supportsAllDrives=true&fields=id', { method: 'POST', ms, headers: { 'Content-Type': 'multipart/related; boundary=' + bd }, body });
  }
  const directo = {
    async listar() {
      const c = await sub(await carpetaBase(), 'campo'), [u, F] = await Promise.all([usuario(), publicados(c, 3000)]);
      // si se corta la señal a la mitad, da error en vez de una lista incompleta: la pantalla sigue con la copia guardada
      const out = (await enParalelo(F, async f => {
        const id = f.name.replace(/\.json$/i, '');
        try {
          if (!(await puede(u, id))) return null; // sin permiso no se descarga
          const j = JSON.parse(await texto(f)); if (!j || !j.id || !Array.isArray(j.etapas)) return null;
          if (j.id !== id && !(await puede(u, j.id))) return null;
          return { id: j.id, nombre: j.nombre || j.id, codigo: j.codigo || '', generado: j.generado, por: j.por || '', etapas: j.etapas.map(e => ({ id: e.id, nombre: e.nombre })) };
        } catch (e) { if (e.sinSesion || e.red) throw e; return null; }
      })).filter(Boolean);
      limpiarDatos(F.map(f => f.id).concat([...mem.keys()]));
      out.sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
      return { usuario: u.nombre, proyectos: out };
    },
    async leer(id) {
      if (!/^[\w.-]+$/.test(id || '')) throw new Error('Proyecto no válido');
      const u = await usuario(); if (!(await puede(u, id))) throw new Error('No tienes permiso para este proyecto en Pirka.');
      const c = await sub(await carpetaBase(), 'campo'), f = (await publicados(c, 5000)).find(x => x.name === id + '.json');
      if (!f) throw new Error('Este proyecto todavía no está publicado para campo. Ábrelo y guárdalo una vez en Pirka.');
      const [snap, reg] = await Promise.all([texto(f), sub(c, 'registros')]), J = JSON.parse(snap), gen = new Date(J.generado || 0).getTime();
      // Pirka PC 1.27 o superior dice qué registros ya cargó; con versiones anteriores se decide por la hora
      const ap = Array.isArray(J.aplicados) ? new Set(J.aplicados) : null, desde = J.aplicadosDesde || '';
      const falta = r => r.name.indexOf(id + '__') === 0 && /\.json$/i.test(r.name) && (ap ? !ap.has(r.name) && r.name >= desde : new Date(r.createdTime).getTime() >= gen - 60000);
      const L = (await listar(`'${reg}' in parents and name contains '${id}__' and trashed = false`)).filter(falta);
      const pend = (await enParalelo(L, async r => {
        let x; try { x = JSON.parse(await unaVez('reg:' + r.id, 864e5, () => bajar(r.id))); } catch (e) { if (e.sinSesion || e.red) throw e; return null; }
        return { nombre: r.name, etapa: x.etapa, por: x.por, creado: x.creado, avances: x.avances || [] };
      })).filter(Boolean);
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
      await subir(reg, nombre, cuerpo);
      return { nombre, creado: cuerpo.creado, por: u.nombre, n: limpio.length };
    },
    async tareo(id) {
      await permitido(id); const c = await sub(await carpetaBase(), 'campo');
      const f = await archivo(await sub(c, 'tareo'), id + '.json'); if (!f) return { tar: '', pend: [] };
      const reg = await sub(c, 'registros-tareo'), tope = new Date(Date.now() - 60 * 864e5).toISOString();
      const L = (await listar(`'${reg}' in parents and name contains '${id}__' and modifiedTime > '${tope}' and trashed = false`)).filter(x => x.name.indexOf(id + '__') === 0);
      const pend = (await enParalelo(L, async r => { try { const x = JSON.parse(await unaVez('reg:' + r.id, 864e5, () => bajar(r.id))); return { nombre: r.name, desde: x.desde, creado: x.creado, por: x.por, celdas: x.celdas || [], nuevas: x.nuevas || [] }; } catch (e) { if (e.sinSesion || e.red) throw e; return null; } })).filter(Boolean).sort((a, b) => a.nombre < b.nombre ? -1 : 1);
      return { tar: await texto(f), pend };
    },
    async guardarTareo(id, desde, celdas, nuevas) {
      const u = await permitido(id), creado = new Date().toISOString(), nombre = `${id}__${desde}__${creado.replace(/[-:]/g, '').slice(0, 15)}__${Math.random().toString(36).slice(2, 8)}.json`;
      await subir(await sub(await sub(await carpetaBase(), 'campo'), 'registros-tareo'), nombre, { v: 1, obra: id, desde, por: u.nombre, usuario: u.usuario, creado, celdas, nuevas });
      return { nombre, creado, por: u.nombre, n: celdas.length };
    },
    async guardarFoto(id, f) {
      const u = await permitido(id), d = await sub(await sub(await carpetaBase(), 'campo'), 'fotos'), nombre = `${id}__${f.fecha}__${f.id}.json`;
      if (!(await archivo(d, nombre))) await subir(d, nombre, { v: 1, obra: id, ...f, por: u.nombre, usuario: u.usuario, creado: new Date().toISOString() }, 120000);
      return { nombre };
    }
  };
  const escribe = fn => async (...a) => { const r = await fn(...a); memo.delete('todo'); return r; };
  const remoto = {
    async listar() { const r = await todo(3000); return { usuario: r.usuario, firma: r.firma, proyectos: r.proyectos.map(p => ({ id: p.id, nombre: p.nombre, codigo: p.codigo, generado: p.generado, por: p.por, etapas: p.etapas })) }; },
    async leer(id) { const { r, p } = await uno(id); return { usuario: r.usuario, snap: p.snap, pend: p.pend, apend: p.apend || [], cpend: p.cpend || [] }; },
    async tareo(id) { const { p } = await uno(id); return { tar: p.tar || '', pend: p.tpend || [] }; },
    guardar: escribe((id, etapa, avances) => srv('guardar', { id, etapa, avances })),
    guardarTareo: escribe((id, desde, celdas, nuevas) => srv('guardarTareo', { id, desde, celdas, nuevas })),
    guardarAlmacen: escribe((id, mov) => srv('guardarAlmacen', { id, mov })),
    guardarFoto: (id, foto) => srv('guardarFoto', { id, foto }, 120000),
    guardarAsiento: escribe((id, asiento) => srv('guardarAsiento', { id, asiento }, 120000)),
    informe: (id, inf, mod) => srv('informe', { id, inf, mod }, 120000),
    guardarInforme: (id, cambio) => srv('guardarInforme', { id, cambio }, 120000),
    cuenta: () => { const x = LS.get('ses') || {}; return { nombre: x.nombre || '', usuario: x.usuario || '' }; },
    async salir() { try { await srv('salir', {}, 10000); } catch (_) { } LS.del('ses'); LS.set('salio', 1); LS.del('conocidos'); LS.del('correo'); try { await caches.delete(DATOS); } catch (_) { } }
  };
  window.PirkaAPI = { v: 4, ...(SRV ? remoto : directo) };

  // ---------- interfaz del contenedor ----------
  function aviso(t, boton, fn) { $('#pk-con-t').textContent = t; $('#pk-con-b').textContent = boton; $('#pk-con-b').onclick = fn; $('#pk-con').classList.add('on'); }
  function pedirConexion(msg) { if (!navigator.onLine) return; aviso(typeof msg === 'string' ? msg : SRV ? 'Inicia sesión para sincronizar' : 'Conecta tu cuenta para sincronizar', SRV ? 'Entrar' : 'Conectar', SRV ? () => pantallaEntrar() : conectar); }
  function avisoNueva() { if (conSesion()) aviso('Hay una versión nueva', 'Actualizar', () => location.reload()); }
  function mostrarError(m) { $('#pk-err').textContent = m; }
  function pantallaInicio(msg, conBoton) {
    $('#pk-shell').classList.remove('oculto'); $('#pk-msg').textContent = msg;
    $('#pk-acc').innerHTML = conBoton ? `<button id="pk-login">Iniciar sesión con Google</button>` : '<div class="spin"></div>';
    if (conBoton) $('#pk-login').onclick = conectar;
  }

  // ---------- inicio de sesión con el servidor: una sola vez por celular ----------
  function pantallaEntrar(err) {
    $('#pk-con').classList.remove('on'); $('#pk-shell').classList.remove('oculto'); mostrarError(err || '');
    $('#pk-msg').textContent = 'Entra con el usuario y la contraseña que usas en Pirka de la PC. Solo se hace una vez.';
    $('#pk-acc').innerHTML = `<form id="pk-f"><input id="pk-u" placeholder="Usuario de Pirka" aria-label="Usuario de Pirka" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false"><input id="pk-c" type="password" placeholder="Contraseña" aria-label="Contraseña" autocomplete="current-password"><button>Entrar</button></form>${montada ? '<button id="pk-lue" class="lnk">Ahora no</button>' : ''}`;
    if (montada) $('#pk-lue').onclick = () => $('#pk-shell').classList.add('oculto');
    $('#pk-f').onsubmit = async e => {
      e.preventDefault(); const b = $('#pk-f button'); b.disabled = true; b.textContent = 'Comprobando…'; mostrarError('');
      try { await entro(await srv('entrarClave', { usuario: $('#pk-u').value, clave: $('#pk-c').value })); }
      catch (x) { b.disabled = false; b.textContent = 'Entrar'; mostrarError(x.red ? 'Sin conexión. Inténtalo cuando tengas señal.' : x.message); }
    };
  }
  async function entro(r) {
    LS.set('ses', { t: r.ses, usuario: r.usuario, nombre: r.nombre }); LS.del('tok'); LS.del('salio'); $('#pk-con').classList.remove('on'); memo.clear();
    if (montada) return location.reload();
    if (LS.get('app')) { montar(LS.get('app').html); setTimeout(() => traerPantalla().catch(() => { }), 1500); return; }
    await primera();
  }
  async function primera() {
    try { pantallaInicio('Descargando la pantalla de registro…', false); montar(await traerPantalla()); }
    catch (e) { if (e && e.sinSesion && SRV) return pantallaEntrar(e.message); pantallaInicio('No se pudo abrir Pirka Campo.', !!(e && e.sinSesion)); mostrarError(e.message || String(e)); if (!(e && e.sinSesion)) { $('#pk-acc').innerHTML = '<button id="pk-re">Reintentar</button>'; $('#pk-re').onclick = () => location.reload(); } }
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
    if (SRV) {
      const ant = LS.get('app') || {}, r = await srv('pantalla', { mod: ant.html ? ant.mod : '' }); if (r.html == null) return ant.html;
      LS.set('app', { html: r.html, mod: r.mod, t: Date.now() }); if (ant.html && ant.html !== r.html && montada) avisoNueva(); return r.html;
    }
    const app = await sub(await sub(await carpetaBase(), 'campo'), 'app'), f = await archivo(app, 'index.html');
    if (!f) throw new Error('La base todavía no tiene la pantalla de Pirka Campo. Abre y guarda un proyecto con Pirka 1.17.5 o superior.');
    const ant = LS.get('app'); if (ant && ant.html && ant.mod === f.modifiedTime) return ant.html; // no cambió: no se descarga
    const html = await bajar(f.id), v = (html.match(/<!-- pirka-campo ([\d.]+) -->/) || [])[1] || '', mod = f.modifiedTime; LS.set('app', { html, v, mod, t: Date.now() }); if (ant && ant.html !== html && montada) avisoNueva();
    return html;
  }

  window.addEventListener('online', () => { if (!conSesion()) pedirConexion(); });
  window.addEventListener('pk-conectado', () => { $('#pk-con').classList.remove('on'); window.dispatchEvent(new Event('online')); });

  (async function arrancar() {
    const err = LS.get('errAuth'); if (err) { LS.del('errAuth'); }
    const guardada = LS.get('app'), hay = !!(guardada && guardada.html);
    if (hay && (conSesion() || !LS.get('salio'))) {
      montar(guardada.html);
      if (navigator.onLine) { if (!conSesion()) pedirConexion(err ? 'No se pudo conectar. Inténtalo otra vez' : null); else setTimeout(() => traerPantalla().catch(() => { }), 1500); } // la versión nueva de la pantalla se usa al volver a abrir
      return;
    }
    if (!navigator.onLine) return pantallaInicio('La primera vez necesitas internet para iniciar sesión y descargar tus proyectos. Después funciona sin señal.', false);
    const eA = err ? 'No se pudo iniciar sesión (' + err + '). Inténtalo otra vez.' : '';
    if (!conSesion()) { if (SRV) return pantallaEntrar(eA); pantallaInicio('Inicia sesión con tu cuenta de ' + (CFG.empresa || 'la empresa') + ' para usar Pirka Campo. Después funciona sin señal.', true); if (eA) mostrarError(eA); return; }
    await primera();
  })();
})();
