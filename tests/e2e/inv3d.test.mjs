// Enlace con INV3D: boceto WebCAD → INV3D, plano y modelo INV3D → WebCAD (canal y buzón), usuarios comunes
import { ready, typer } from './helpers.mjs';
export default async (page, t) => {
  await ready(page);
  const type = typer(page);
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  const ev = (f, a) => page.evaluate(f, a);
  // «INV3D» simulado: otra pestaña del mismo origen escuchando el canal
  const inv = await page.context().newPage();
  await inv.goto(page.url().replace(/index\.html.*$/, 'img/icon-192.png'));
  await inv.evaluate(() => { window.got = []; window.acks = []; const bc = new BroadcastChannel('cad-inv3d'); window.bc = bc; bc.onmessage = (e) => { const m = e.data; if (m.t === 'send' && m.to === 'INV3D') { window.got.push(m.payload); bc.postMessage({ t: 'ack', id: m.id }); } if (m.t === 'ack') window.acks.push(m.id); }; });
  await page.bringToFront(); await ev(() => window.dispatchEvent(new Event('focus')));

  // 1) boceto: línea, polilínea con arco, círculo; punto base 10,10 y plano XZ
  await ev(() => { webcad.doc.model.length = 0; });
  await type('_LINE', '10,10', '110,10', '');
  await type('_PLINE', '10,30', '60,30', 'A', '60,80', '');
  await type('_CIRCLE', '200,50', '20');
  await ev(() => { webcad.cmd.sel = [...webcad.doc.model]; });
  await type('_INV3DSKETCH', '10,10', 'XZ');
  await page.waitForTimeout(300);
  const sk = await inv.evaluate(() => window.got.at(-1));
  t.eq([sk?.kind, sk?.plane, sk?.ents.map((e) => e.t)], ['sketch', 'XZ', ['line', 'line', 'arc', 'circle']], 'INV3DSKETCH: línea, polilínea (tramo recto + arco) y círculo');
  t.eq([sk.ents[0].a, sk.ents[0].b, sk.ents[3].c, sk.ents[3].r], [[0, 0], [100, 0], [190, 40], 20], 'coordenadas referidas al punto base');
  const a = sk.ents[2]; t.eq([a.c, a.r, a.a0, a.a1].flat().map((x) => Math.round(x)), [50, 45, 25, -90, 90], 'arco de la polilínea (centro, radio, ángulos en grados)');

  // 2) modelo de INV3D → referencia 3D agrupada
  const cube = { name: 'Bloque', color: '#cc6600', v: [0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0, 0, 0, 50, 100, 0, 50, 100, 100, 50, 0, 100, 50], t: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7] };
  await inv.evaluate((c) => { window.bc.postMessage({ t: 'send', to: 'CAD', id: 'm1', payload: { kind: 'model', name: 'Soporte.i3a', items: [c, { ...c, name: 'Bloque2', v: c.v.map((x, i) => (i % 3 === 0 ? x + 200 : x)) }] } }); }, cube);
  await page.waitForTimeout(400);
  const md = await ev(() => { const d = webcad.doc, s = d.model.filter((e) => e.type === '3DSOLID'); const g = Object.entries(d.groups).find(([k]) => k.startsWith('INV3D_')); return [s.length, s[0]?.polys.length, s[0]?.layer, s[0]?.tc, g?.[1].hids.length, !!d.ext.view3d, !!webcad.view.P]; });
  t.eq(md, [2, 12, 'INV3D_SOPORTE', '#cc6600', 2, true, true], 'modelo INV3D: 2 componentes de 12 triángulos, capa y grupo propios, vista 3D');
  t.ok((await inv.evaluate(() => window.acks)).includes('m1'), 'WebCAD acusa recibo del envío');

  // 3) plano de INV3D → dibujo nuevo
  const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', 'VISIBLES', '10', '0', '20', '0', '11', '297', '21', '0', '0', 'TEXT', '8', 'TEXTO', '10', '10', '20', '10', '40', '5', '1', 'PLANO 1', '0', 'ENDSEC', '0', 'EOF'].join('\n');
  await inv.evaluate((x) => window.bc.postMessage({ t: 'send', to: 'CAD', id: 'd1', payload: { kind: 'drawing', name: 'Soporte.i3d', dxf: x } }), dxf);
  await page.waitForTimeout(500);
  t.eq(await ev(() => [webcad.doc.name, webcad.doc.model.map((e) => e.type).join(','), Object.keys(webcad.doc.layers).includes('VISIBLES')]), ['Soporte.dwg', 'LINE,TEXT', true], 'plano de INV3D abierto como dibujo DXF editable');

  // 4) buzón: sin WebCAD escuchando, el envío queda en IndexedDB y se abre con #link=
  await inv.evaluate(async (x) => { const d = await new Promise((r) => { const q = indexedDB.open('cad-inv3d', 1); q.onupgradeneeded = () => q.result.createObjectStore('box'); q.onsuccess = () => r(q.result); }); await new Promise((r) => { const tx = d.transaction('box', 'readwrite'); tx.objectStore('box').put({ kind: 'drawing', name: 'Buzon', dxf: x }, 'X1'); tx.oncomplete = r; }); }, dxf);
  await ev(() => webcad.docs.forEach((d) => { d.modified = false; })); await page.goto(page.url().replace(/[?#].*$/, '') + '?r=1#link=X1'); await page.waitForFunction(() => window.webcad?.ui?.start); await page.waitForTimeout(800);
  t.eq(await ev(() => [webcad.doc.name, location.hash]), ['Buzon.dwg', ''], 'apertura desde el buzón (#link=)');

  // 5) usuarios comunes: misma configuración y sesión que INV3D
  await page.route('https://usuarios.test/rest/v1/rpc/**', async (route) => {
    const fn = route.request().url().split('/').pop(), body = JSON.parse(route.request().postData() || '{}');
    if (fn === 'inv3d_me') return route.fulfill({ status: body.p_token === 'tk-ok' ? 200 : 400, contentType: 'application/json', body: JSON.stringify(body.p_token === 'tk-ok' ? { username: 'jose', role: 'admin' } : { message: 'sesión caducada' }) });
    if (fn === 'inv3d_login') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body.p_user === 'jose' && body.p_pw === 'clave' ? { token: 'tk-ok', username: 'jose', role: 'admin' } : { error: 'Usuario o contraseña incorrectos' }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: 'null' });
  });
  await ev(() => { localStorage.setItem('inv3d.auth', JSON.stringify({ url: 'https://usuarios.test', key: 'anon' })); localStorage.setItem('inv3d.session', 'caducado'); webcad.docs.forEach((d) => { d.modified = false; }); });
  await page.reload(); await page.waitForFunction(() => window.webcad?.ui?.start);
  await page.waitForSelector('.inv3d-login input[type=password]');
  await page.fill('.inv3d-login input[type=text]', 'jose'); await page.fill('.inv3d-login input[type=password]', 'clave'); await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  t.eq(await ev(() => [!!document.querySelector('.inv3d-login'), localStorage.getItem('inv3d.session'), webcad.inv3d.auth.user?.username, document.getElementById('title').textContent.includes('jose')]), [false, 'tk-ok', 'jose', true], 'acceso con el usuario de INV3D (sesión compartida)');
  await ev(() => webcad.docs.forEach((d) => { d.modified = false; })); await page.reload(); await page.waitForFunction(() => window.webcad?.ui?.start); await page.waitForTimeout(500);
  t.eq(await ev(() => [!!document.querySelector('.inv3d-login'), webcad.inv3d.auth.user?.username]), [false, 'jose'], 'con sesión válida no vuelve a pedir acceso');
  await ev(() => { localStorage.removeItem('inv3d.auth'); localStorage.removeItem('inv3d.session'); });
  await inv.close();
  t.eq(errs, [], 'sin errores');
};
