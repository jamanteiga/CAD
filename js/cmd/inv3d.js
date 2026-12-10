// Órdenes del enlace con INV3D: abrir INV3D, enviar un boceto, usuarios comunes y proyecto/carpeta de trabajo de INV3D.
import * as L from '../io/inv3dlink.js';
import { writeDXF2000 } from '../io/dxfw.js';
import { h } from '../ui/dom.js';
import { t } from '../core/i18n.js';

export function register(eng, app) {
  const R = (n, fn, o) => eng.register(n, fn, o);
  const doc = () => app.doc;
  app.inv3d = L;

  R('INV3D', async (c) => {
    const w = window.open(L.otherUrl(), 'inv3d');
    if (!w) c.print('The browser blocked the INV3D window: allow pop-ups for this site.');
  }, { alias: ['ABRIRINV3D', 'INV'] });

  // boceto: los objetos elegidos pasan a INV3D como boceto, con un punto base como origen
  R('INV3DSKETCH', async (c) => {
    const s = await c.select(); if (!s.length) return;
    const bp = await c.getPoint('Specify base point (sketch origin) <0,0>:', { def: { x: 0, y: 0 } });
    if (bp == null) return;
    const base = typeof bp === 'object' && bp.x != null ? bp : { x: 0, y: 0 };
    const pl = await c.getKw('Sketch plane in INV3D [XY/XZ/YZ] <XY>:', 'XY'); if (pl == null) return;
    const r = L.sketchEnts(s, doc());
    if (!r.ents.length) { c.print('Nothing to send: select lines, arcs, circles, polylines, ellipses, splines, points or texts.'); return; }
    const sh = (p) => [Math.round((p[0] - base.x) * 1e6) / 1e6, Math.round((p[1] - base.y) * 1e6) / 1e6];
    for (const e of r.ents) { for (const k of ['a', 'b', 'c', 'p']) if (e[k]) e[k] = sh(e[k]); if (e.pts) e.pts = e.pts.map(sh); }
    const name = doc().name.replace(/\.[^.]+$/, '');
    const how = await L.send({ kind: 'sketch', v: 1, from: 'CAD', name, plane: pl, units: 'mm', ents: r.ents }, app);
    c.print(`${r.ents.length} sketch entities sent to INV3D.`);
    if (how === 'open') c.print('Opening INV3D in a new tab.');
    if (r.skipped) c.print(`${r.skipped} objects could not be converted and were skipped.`);
  }, { alias: ['ENVIARBOCETO', 'BOCETOINV3D'] });

  // usuarios comunes
  R('INV3DUSER', async (c) => {
    if (!L.authCfg()) { c.print('No INV3D user server configured yet: open INV3D once on this computer (it shares its configuration).'); return; }
    if (L.auth.user) {
      c.print(`INV3D user: ${L.auth.user.username} (${L.auth.user.role})`);
      const k = await c.getKw('Enter an option [Logout/Keep] <Keep>:', 'Keep');
      if (k === 'Logout') await L.logout(app);
      return;
    }
    await L.loginDialog(app, false);
  }, { alias: ['USUARIO', 'USUARIOINV3D'] });

  // proyecto de INV3D: guardar en su carpeta de trabajo (subcarpeta de planos) y abrir desde ella
  const folder = async (c) => {
    const dir = await L.folderHandle(true);
    if (!dir) { c.print('No INV3D working folder: choose it in INV3D (File › Working folder), in Chrome or Edge, and allow access.'); return null; }
    return dir;
  };
  R('PROJSAVE', async (c) => {
    const dir = await folder(c); if (!dir) return;
    const sub = await L.drawingsSubdir();
    const d = doc(), def = d.name.replace(/\.[^.]+$/, '') + '.dxf';
    let name = await c.getString(`File name <${def}>:`, { def, spaces: true }); if (name == null) return;
    name = String(name || def).trim(); if (!/\.dxf$/i.test(name)) name = name.replace(/\.[^.]+$/, '') + '.dxf';
    const target = await L.walkDir(dir, sub, true);
    const fh = await target.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(new Blob([writeDXF2000(d)], { type: 'application/dxf' })); await w.close();
    d.modified = false; app.ui.setTitle?.();
    c.print(`Saved in the INV3D project folder: ${dir.name}/${sub ? sub + '/' : ''}${name}`);
  }, { alias: ['GUARDARPROYECTO', 'GUARDARINV3D'] });
  R('PROJOPEN', async (c) => {
    const dir = await folder(c); if (!dir) return;
    const list = await L.listDrawings(dir);
    if (!list.length) { c.print('There are no DWG/DXF drawings in the INV3D working folder.'); return; }
    let pick = null;
    const ul = h('div', { class: 'list', style: { minWidth: 'min(520px, 85vw)', maxHeight: '50vh' } }, list.map((x) => h('div', { class: 'li', onclick: (ev) => { pick = x; for (const n of ul.children) n.classList.remove('on'); ev.currentTarget.classList.add('on'); }, ondblclick: () => { pick = x; ok?.click(); } }, h('span', { text: x.path }))));
    let ok = null;
    const r = await app.ui.dlg.open({ title: t('Abrir del proyecto de INV3D'), init: (b) => { ok = b.querySelector('.btn.pri'); }, body: [h('p', { class: 'hint', text: `${dir.name}` }), ul], onOk: () => pick });
    if (!r) return;
    await app.io.openFile(await r.handle.getFile());
  }, { alias: ['ABRIRPROYECTO', 'ABRIRINV3D2'] });
  R('PROJINFO', async (c) => {
    const p = await L.inv3dProject();
    const sub = await L.drawingsSubdir();
    c.print(`INV3D user: ${L.auth.user ? `${L.auth.user.username} (${L.auth.user.role})` : '—'}`);
    c.print(`Working folder: ${p.dir?.name || '—'}${sub ? `/${sub}` : ''}`);
    c.print(`Project: ${p.project?.name || p.project?.p?.name || '—'}`);
    c.print(`Designer: ${p.settings?.userName || '—'} · Company: ${p.settings?.company || '—'} · Drawing standard: ${p.settings?.drawingStd || '—'}`);
    // datos del proyecto en las propiedades del dibujo (para el cajetín)
    const d = doc(); d.begin('PROJINFO'); d.touchTables();
    if (p.settings?.userName && !d.props.author) d.props.author = p.settings.userName;
    d.props.custom ||= {};
    if (p.settings?.company) d.props.custom.EMPRESA = p.settings.company;
    const pn = p.project?.name || p.project?.p?.name; if (pn && !d.props.custom.PROYECTO) d.props.custom.PROYECTO = pn;
    d.end(); app.refreshFields?.();
  }, { alias: ['PROYECTOINV3D', 'INFOPROYECTO'] });

  L.startLink(app);
  L.initAuth(app).catch(() => {});
}
