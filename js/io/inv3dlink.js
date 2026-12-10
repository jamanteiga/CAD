// Enlace con INV3D (CAD paramétrico 3D del mismo autor, publicado en el mismo sitio: …/INV3D/).
// Las dos aplicaciones comparten origen (jamanteiga.github.io), así que se hablan por un canal del navegador
// y comparten almacenamiento:
//   · canal «cad-inv3d» (BroadcastChannel): envío con acuse de recibo a la última pestaña usada de la otra aplicación;
//   · si no hay ninguna abierta, el envío se deja en IndexedDB «cad-inv3d» y se abre la otra aplicación con #link=<id>;
//   · usuarios de INV3D (tabla inv3d_users en Supabase): misma sesión (localStorage «inv3d.session»);
//   · carpeta de trabajo, proyecto y ajustes de INV3D (IndexedDB «inv3d», almacén «kv»).
// Envíos: { kind: 'sketch' } WebCAD → INV3D; { kind: 'drawing' } y { kind: 'model' } INV3D → WebCAD.
import * as E from '../core/entities.js';
import * as G from '../core/geom.js';
import { h } from '../ui/dom.js';
import { t } from '../core/i18n.js';

const CH = 'cad-inv3d', ME = 'CAD', OTHER = 'INV3D';
const TAB = Math.random().toString(36).slice(2);
export const otherUrl = () => new URL(`../${OTHER}/`, location.href).href;

// ---------- buzón en IndexedDB (para abrir la otra aplicación con el envío) ----------
function idb(name, store) {
  return new Promise((res) => {
    try {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(store)) r.result.createObjectStore(store); };
      r.onsuccess = () => res(r.result); r.onerror = () => res(null);
    } catch { res(null); }
  });
}
async function kv(name, store, op, key, val) {
  const d = await idb(name, store); if (!d) return undefined;
  return new Promise((res) => {
    try {
      const tx = d.transaction(store, op === 'get' ? 'readonly' : 'readwrite'), s = tx.objectStore(store);
      const q = op === 'get' ? s.get(key) : op === 'del' ? s.delete(key) : s.put(val, key);
      q.onsuccess = () => res(q.result); q.onerror = () => res(undefined);
    } catch { res(undefined); }
  });
}
const box = { get: (k) => kv(CH, 'box', 'get', k), put: (k, v) => kv(CH, 'box', 'put', k, v), del: (k) => kv(CH, 'box', 'del', k) };
export const inv3dKv = (key) => kv('inv3d', 'kv', 'get', key);

// ---------- envío ----------
let bc = null;
const acks = new Map();
export function send(payload, app) {
  const id = `${ME}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return new Promise((resolve) => {
    let done = false;
    const finish = async (how) => { if (done) return; done = true; acks.delete(id); if (how === 'open') { await box.put(id, payload); const w = window.open(`${otherUrl()}#link=${id}`, '_blank'); if (!w) app?.log?.(t('El navegador ha bloqueado la ventana de INV3D: permita las ventanas emergentes de este sitio.')); } resolve(how); };
    acks.set(id, () => finish('ack'));
    try { bc?.postMessage({ t: 'send', to: OTHER, id, payload }); } catch { finish('open'); return; }
    setTimeout(() => finish('open'), bc ? 900 : 0);
  });
}

// ---------- recepción ----------
export function startLink(app) {
  const mark = () => { try { localStorage.setItem(`cadlink.last.${ME}`, TAB); } catch { /* */ } };
  mark(); window.addEventListener('focus', mark); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') mark(); });
  const handle = (p) => receive(app, p).catch((e) => { console.error(e); app.log(`INV3D → WebCAD: ${e.message}`); });
  if ('BroadcastChannel' in window) {
    bc = new BroadcastChannel(CH);
    bc.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.t === 'ack' && acks.has(m.id)) { acks.get(m.id)(); return; }
      if (m.t === 'send' && m.to === ME) {
        let last = null; try { last = localStorage.getItem(`cadlink.last.${ME}`); } catch { /* */ }
        if (last && last !== TAB) return; // con varias pestañas, la última usada
        bc.postMessage({ t: 'ack', id: m.id });
        handle(m.payload);
      }
    };
  }
  const hm = location.hash.match(/#link=([\w-]+)/);
  if (hm) {
    history.replaceState(null, '', location.pathname + location.search);
    (async () => { const p = await box.get(hm[1]); await box.del(hm[1]); if (p) { app.ui.start?.hide?.(); handle(p); } else app.log('INV3D → WebCAD: el envío ya no está disponible.'); })();
  }
}

async function receive(app, p) {
  if (!p || typeof p !== 'object') throw new Error('envío vacío');
  window.focus?.();
  if (p.kind === 'drawing') {
    // plano de INV3D: se abre como dibujo nuevo, editable (capas, cajetín…)
    const name = `${(p.name || 'Plano').replace(/\.[^.]+$/, '')}.dxf`;
    await app.io.openFile(new File([p.dxf], name));
    app.ui.start?.hide?.();
    app.log(t('Plano de INV3D abierto: {0}. Guárdelo en DWG/DXF desde Archivo › Guardar como.', name));
    return;
  }
  if (p.kind === 'model') { insertModel(app, p); return; }
  throw new Error(`tipo de envío desconocido: ${p.kind}`);
}

// ---------- modelo 3D de INV3D como referencia en el espacio modelo ----------
export function insertModel(app, p) {
  const d = app.doc;
  if (d.active !== 'Model') app.setLayout?.('Model');
  const base = String(p.name || 'MODELO').replace(/\.[^.]+$/, '').toUpperCase().replace(/[^A-Z0-9_-]+/g, '_').slice(0, 40) || 'MODELO';
  const layer = `INV3D_${base}`;
  let tris = 0;
  d.begin('INV3D');
  d.touchTables();
  d.ensureLayer(layer, { color: 8 });
  const hids = [];
  for (const it of p.items || []) {
    const V = it.v || it.vertices, T = it.t || it.triangles; if (!V || !T || !T.length) continue;
    const P = (i) => [V[3 * i], V[3 * i + 1], V[3 * i + 2]];
    const polys = []; for (let k = 0; k + 2 < T.length; k += 3) polys.push([P(T[k]), P(T[k + 1]), P(T[k + 2])]);
    tris += polys.length;
    const e = d.add({ type: '3DSOLID', kind: 'mesh', surf: !!it.open, polys, layer, color: 256, wp: null, tc: it.color || undefined, inv3d: { model: p.name, item: it.name || '' } });
    hids.push(e.hid);
  }
  if (hids.length) {
    let g = layer, i = 1; while (d.groups[g]) g = `${layer}_${++i}`;
    d.groups[g] = { desc: `INV3D: ${p.name || ''}`, selectable: true, hids };
  }
  d.end();
  if (!d.ext.view3d) app.view.setCam?.({ az: -0.75 * Math.PI, el: Math.atan(1 / Math.SQRT2) });
  if (d.vars.VSCURRENT === '2dWireframe') d.vars.VSCURRENT = 'Realistic';
  app.view.zoomExtents();
  app.ui.start?.hide?.();
  app.log(t('Modelo de INV3D insertado: {0} ({1} componentes, {2} triángulos) en la capa {3}, agrupado.', p.name || '', hids.length, tris, layer));
}

// ---------- boceto: objetos 2D de WebCAD → entidades de boceto de INV3D ----------
const DEG = 180 / Math.PI, r6 = (x) => Math.round(x * 1e6) / 1e6, P2 = (p) => [r6(p.x), r6(p.y)];
export function sketchEnts(ents, doc) {
  const out = []; let skipped = 0;
  const arc = (c, r, a1, a2) => { let s = a1 * DEG, e = a2 * DEG; while (e <= s) e += 360; out.push({ t: 'arc', c: P2(c), r: r6(r), a0: r6(s), a1: r6(e) }); };
  const walk = (e, depth = 0) => {
    switch (e.type) {
      case 'LINE': out.push({ t: 'line', a: P2(e.p1), b: P2(e.p2) }); return;
      case 'CIRCLE': out.push({ t: 'circle', c: P2(e.c), r: r6(e.r) }); return;
      case 'ARC': arc(e.c, e.r, e.a1, e.a2); return;
      case 'POINT': out.push({ t: 'point', c: P2(e.p) }); return;
      case 'LWPOLYLINE': {
        const bul = e.pts.some((q) => Math.abs(q.b || 0) > 1e-9);
        if (!bul && e.pts.length >= 2) { out.push({ t: 'poly', pts: e.pts.map(P2), closed: !!e.closed }); return; }
        for (const s of E.polySegs(e)) { if (s.k === 'L') out.push({ t: 'line', a: P2(s.a), b: P2(s.b) }); else arc(s.c, s.r, s.a1, s.a2); }
        return;
      }
      case 'ELLIPSE': {
        const pts = E.ellipsePoints(e, 48);
        if (pts.full) out.push({ t: 'ellipse', c: P2(e.c), rx: r6(G.len(e.major)), ry: r6(G.len(e.major) * e.ratio), rot: r6(Math.atan2(e.major.y, e.major.x) * DEG) });
        else out.push({ t: 'spline', pts: pts.filter((_, i) => i % 3 === 0 || i === pts.length - 1).map(P2), closed: false });
        return;
      }
      case 'SPLINE': { const pts = e.fit?.length >= 2 ? e.fit : E.splineTess(e).filter((_, i, a) => i % 4 === 0 || i === a.length - 1); out.push({ t: 'spline', pts: pts.map(P2), closed: !!e.closed }); return; }
      case 'TEXT': case 'MTEXT': out.push({ t: 'text', p: P2(e.p), h: r6(e.h || 2.5), rot: r6((e.rot || 0) * DEG), text: e.type === 'MTEXT' ? E.mtextPlain(e.text) : e.text }); return;
      case 'INSERT': case 'DIMENSION': case 'MLINE': case 'REGION': case 'SOLID': case 'TRACE':
        if (depth < 6) { let parts = []; try { parts = E.explodeEnt(e, doc) || []; } catch { parts = []; } if (parts.length) { for (const x of parts) walk(x, depth + 1); return; } }
        skipped++; return;
      default: skipped++;
    }
  };
  for (const e of ents) walk(e);
  return { ents: out, skipped };
}

// ---------- usuarios comunes (los de INV3D) ----------
const TK = 'inv3d.session', CFG = 'inv3d.auth';
export const authCfg = () => { try { const c = JSON.parse(localStorage.getItem(CFG) || 'null'); return c?.url && c?.key ? c : null; } catch { return null; } };
const token = () => { try { return localStorage.getItem(TK); } catch { return null; } };
const setToken = (v) => { try { if (v) localStorage.setItem(TK, v); else localStorage.removeItem(TK); } catch { /* */ } };
async function rpc(fn, args) {
  const c = authCfg(); if (!c) throw Object.assign(new Error('sin configuración de acceso'), { code: 'nocfg' });
  let r; try { r = await fetch(`${c.url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: c.key, Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args) }); }
  catch { throw Object.assign(new Error('Sin conexión con el servidor de acceso'), { code: 'offline' }); }
  const txt = await r.text(); const j = txt ? JSON.parse(txt) : null;
  if (!r.ok) throw Object.assign(new Error(j?.message || `Error ${r.status}`), { code: j?.code || r.status });
  if (j && typeof j === 'object' && j.error) throw new Error(j.error);
  return j;
}
export const auth = { user: null, state: 'off' };
export async function initAuth(app) {
  if (!authCfg()) { auth.state = 'off'; return; }
  const tk = token();
  if (tk) {
    try { const me = await rpc('inv3d_me', { p_token: tk }); auth.user = me; auth.state = 'in'; onUser(app); return; }
    catch (e) { if (e.code === 'offline') { auth.state = 'offline'; app.log('Sin conexión con el servidor de usuarios de INV3D: se trabaja sin iniciar sesión.'); return; } setToken(null); }
  }
  auth.state = 'login';
  await loginDialog(app, true);
}
function onUser(app) {
  const u = auth.user; if (!u) return;
  app.settings.userName ||= u.username;
  app.ui?.status?.update?.(); app.ui?.setTitle?.();
  for (const d of app.docs || []) if (!d.props.author) d.props.author = u.username;
}
export async function loginDialog(app, required = false) {
  // pantalla de acceso con los usuarios de INV3D (los mismos en las dos aplicaciones)
  return new Promise((resolve) => {
    const user = h('input', { class: 'fld', type: 'text', autocomplete: 'username' });
    const pw = h('input', { class: 'fld', type: 'password', autocomplete: 'current-password' });
    const msg = h('p', { class: 'hint', text: t('Usuarios de INV3D: la misma cuenta sirve en las dos aplicaciones.') });
    const go = async () => {
      msg.textContent = t('Comprobando…');
      try { const r = await rpc('inv3d_login', { p_user: user.value.trim(), p_pw: pw.value }); setToken(r.token); auth.user = { username: r.username, role: r.role }; auth.state = 'in'; ov.remove(); onUser(app); app.log(t('Sesión iniciada: {0}.', r.username)); resolve(true); }
      catch (e) { msg.textContent = e.code === 'offline' ? t('Sin conexión con el servidor de acceso.') : `${t('No se pudo entrar')}: ${e.message}`; }
    };
    pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    user.addEventListener('keydown', (e) => { if (e.key === 'Enter') pw.focus(); });
    const ov = h('div', { class: 'inv3d-login' }, h('form', { class: 'box', onsubmit: (e) => { e.preventDefault(); go(); } },
      h('h2', { text: t('Iniciar sesión') }),
      h('label', { text: t('Usuario') }), user, h('label', { text: t('Contraseña') }), pw, msg,
      h('div', { class: 'row' }, h('button', { class: 'btn pri', type: 'submit', text: t('Entrar') }),
        required ? '' : h('button', { class: 'btn', type: 'button', text: t('Cancelar'), onclick: () => { ov.remove(); resolve(false); } }))));
    document.body.append(ov); setTimeout(() => user.focus(), 50);
  });
}
export async function logout(app) {
  const tk = token(); setToken(null); auth.user = null;
  if (tk) try { await rpc('inv3d_logout', { p_token: tk }); } catch { /* */ }
  app.log(t('Sesión cerrada.'));
  if (authCfg()) { auth.state = 'login'; await loginDialog(app, true); }
}

// ---------- proyecto y carpeta de trabajo de INV3D ----------
export async function inv3dProject() {
  const [settings, project, dir] = await Promise.all([inv3dKv('settings'), inv3dKv('project'), inv3dKv('dir')]);
  return { settings: settings || null, project: project || null, dir: dir || null };
}
export async function folderHandle(ask = true) {
  const dir = await inv3dKv('dir'); if (!dir) return null;
  try {
    let st = await dir.queryPermission({ mode: 'readwrite' });
    if (st !== 'granted' && ask) st = await dir.requestPermission({ mode: 'readwrite' });
    return st === 'granted' ? dir : null;
  } catch { return null; }
}
// subcarpeta de planos del proyecto activo de INV3D (rol «drawing»), o la raíz de la carpeta de trabajo
export async function drawingsSubdir() {
  const p = await inv3dKv('project');
  const sub = p?.subdirs?.find?.((s) => s.role === 'drawing')?.path || p?.p?.subdirs?.find?.((s) => s.role === 'drawing')?.path || '';
  return String(sub).replace(/^[\\/]+|[\\/]+$/g, '');
}
export async function walkDir(dir, path, create) {
  let d = dir; for (const part of String(path).split(/[\\/]/).filter(Boolean)) d = await d.getDirectoryHandle(part, { create });
  return d;
}
export async function listDrawings(dir, max = 3) {
  const out = [];
  const rec = async (d, prefix, depth) => {
    for await (const e of d.values()) {
      if (e.name.startsWith('.')) continue;
      if (e.kind === 'directory') { if (depth < max) await rec(await d.getDirectoryHandle(e.name), `${prefix}${e.name}/`, depth + 1); }
      else if (/\.(dwg|dxf|wcad)$/i.test(e.name)) out.push({ path: prefix + e.name, handle: await d.getFileHandle(e.name) });
      if (out.length > 1000) return;
    }
  };
  await rec(dir, '', 0);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
