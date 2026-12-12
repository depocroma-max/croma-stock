// Servidor SOLO de desarrollo de Croma Stock (no se publica: GitHub Pages sirve los estaticos).
// - Sirve la carpeta croma-stock en http://localhost:8791
// - /api/* -> proxy a la API real (https://stock-api.croma-app.com.ar), del lado del servidor,
//   asi no hace falta abrir CORS a localhost.
// - Si la API real todavia no tiene GET /stock/buscar (404), lo EMULA con los endpoints ya
//   publicados (/productos/buscar + /stock/producto/:codigo). La emulacion es aproximada
//   (tope 40 productos, sin filtro de subrubro) y existe solo para probar la pantalla.
// Uso: node dev/servidor-dev.js
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PUERTO = Number(process.env.PORT) || 8791;
const RAIZ = path.join(__dirname, '..');
const API_REAL = 'https://stock-api.croma-app.com.ar';
const OPERATIVAS = [
  { centro: '0001', nombre: '01 PASEO' }, { centro: '0005', nombre: '05 WAVE' },
  { centro: '0010', nombre: '10 PERITO MORENO' }, { centro: '0012', nombre: '12 CENTENARIO' },
  { centro: '0014', nombre: '14 ROCA' },
];
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };

const sinTildes = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

async function json(ruta) {
  const r = await fetch(API_REAL + ruta);
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

async function emularBuscar(params) {
  const texto = sinTildes(params.get('buscar') || '').replace(/\s+/g, ' ').trim();
  const palabras = texto ? [...new Set(texto.split(' '))] : [];
  const listas = {};
  for (const c of ['marca', 'rubro', 'subrubro']) {
    const v = params.get(c);
    listas[c] = v ? v.split(',').map(x => x.trim().toUpperCase()).filter(Boolean) : null;
  }
  if (!palabras.length && !listas.marca && !listas.rubro && !listas.subrubro) {
    return { status: 400, body: { ok: false, error: 'Escribí un código o nombre, o elegí algún filtro' } };
  }
  let candidatos = [];
  if (palabras.length) {
    const masLarga = palabras.slice().sort((a, b) => b.length - a.length)[0];
    const r = await json('/productos/buscar?q=' + encodeURIComponent(masLarga));
    candidatos = (r.body.data || []).filter(p =>
      p.codigo_producto.toUpperCase() === texto || palabras.every(w => sinTildes(p.descripcion).includes(w)));
  } else {
    const qs = new URLSearchParams();
    if (listas.marca) qs.set('marca', listas.marca[0]);
    if (listas.rubro) qs.set('rubro', listas.rubro[0]);
    const r = await json('/productos?' + qs.toString());
    const vistos = new Map();
    (r.body.data || []).forEach(p => { if (!vistos.has(p.codigo_producto)) vistos.set(p.codigo_producto, p); });
    candidatos = [...vistos.values()];
  }
  if (listas.marca) candidatos = candidatos.filter(p => listas.marca.includes(String(p.marca || '').toUpperCase()));
  if (listas.rubro) candidatos = candidatos.filter(p => listas.rubro.includes(String(p.rubro || '').toUpperCase()));
  const truncado = candidatos.length > 40;
  candidatos = candidatos.slice(0, 40);

  let actualizado = null;
  const data = [];
  for (let i = 0; i < candidatos.length; i += 8) {
    const lote = await Promise.all(candidatos.slice(i, i + 8).map(async p => {
      const s = await json('/stock/producto/' + encodeURIComponent(p.codigo_producto));
      const por = {};
      (s.body.data || []).filter(f => f.tipo === 'sucursal').forEach(f => {
        por[f.centro] = (por[f.centro] || 0) + (Number(f.cantidad_stock) || 0);
        if (f.ultima_fecha_actualizacion && (!actualizado || f.ultima_fecha_actualizacion > actualizado)) actualizado = f.ultima_fecha_actualizacion;
      });
      const sucursales = OPERATIVAS.map(o => ({ centro: o.centro, cantidad: Math.max(0, por[o.centro] || 0) }));
      return { codigo_producto: p.codigo_producto, descripcion: p.descripcion, marca: p.marca || '', rubro: p.rubro || '', subrubro: '',
        stock_total: sucursales.reduce((a, x) => a + x.cantidad, 0), sucursales };
    }));
    data.push(...lote);
  }
  let res = data;
  if (params.get('con_stock') === '1') res = res.filter(p => p.stock_total > 0);
  res.sort((a, b) => (b.stock_total > 0) - (a.stock_total > 0));
  return { status: 200, body: { ok: true, emulado: true, total: res.length, truncado, tope: 40, actualizado, sucursales: OPERATIVAS, data: res } };
}

async function proxy(req, res, rutaApi) {
  try {
    const url = new URL(rutaApi, 'http://x');
    let out;
    if (url.pathname === '/stock/buscar') {
      const real = await json(url.pathname + url.search);
      out = real.status === 404 ? await emularBuscar(url.searchParams) : real;
    } else {
      out = await json(url.pathname + url.search);
    }
    res.writeHead(out.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out.body));
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Proxy dev: ' + err.message }));
  }
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) return proxy(req, res, url.pathname.slice(4) + url.search);
  // Fotos de prueba del escaner (dev/pruebas, fuera de git): /__pruebas/<archivo>
  if (url.pathname.startsWith('/__pruebas/')) {
    const dir = path.join(__dirname, 'pruebas');
    const f = path.normalize(path.join(dir, decodeURIComponent(url.pathname.slice(11))));
    if (!f.startsWith(dir)) { res.writeHead(403); return res.end(); }
    return fs.readFile(f, (err, buf) => { if (err) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Cache-Control': 'no-store' }); res.end(buf); });
  }
  let ruta = decodeURIComponent(url.pathname);
  if (ruta === '/') ruta = '/index.html';
  const archivo = path.normalize(path.join(RAIZ, ruta));
  if (!archivo.startsWith(RAIZ) || archivo.includes(path.sep + 'dev' + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(archivo, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('No encontrado'); }
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(archivo)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(buf);
  });
}).listen(PUERTO, () => console.log('Croma Stock dev en http://localhost:' + PUERTO));
