// Croma Stock — consulta de stock para los locales (stock.croma-app.com.ar), sin login.
// Fusion de dos piezas existentes:
//   - buscador + filtros de Croma Analisis (palabras en cualquier orden, marca/rubro/subrubro
//     con auto-seleccion al escribir, mismo criterio que rtFiltroBorradorAutoSeleccion);
//   - presentacion del Stock de croma-panel (tarjeta desplegable por sucursal con su color).
// Solo sucursales OPERATIVAS (sin DEPO ni CIPO cerrada): las define croma-api en
// /stock/buscar (CENTROS_OPERATIVOS); SUCURSALES_RESPALDO es solo el valor inicial.
// Seguridad: todo texto que viene de la API se pone con textContent (nunca innerHTML).
(function () {
  'use strict';

  var API = /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
    ? '/api' // dev: dev/servidor-dev.js hace de proxy a la API real
    : 'https://stock-api.croma-app.com.ar';

  var SUCURSALES_RESPALDO = [
    { centro: '0001', nombre: '01 PASEO' },
    { centro: '0005', nombre: '05 WAVE' },
    { centro: '0010', nombre: '10 PERITO MORENO' },
    { centro: '0012', nombre: '12 CENTENARIO' },
    { centro: '0014', nombre: '14 ROCA' },
  ];
  var CAMPOS = [
    { id: 'marca', titulo: 'Marca' },
    { id: 'rubro', titulo: 'Rubro' },
    { id: 'subrubro', titulo: 'Subrubro' },
  ];
  var MAX_OPCIONES_VISIBLES = 250;
  var DEBOUNCE_MS = 350;
  var CLAVE_VISTOS = 'cromaStock.vistos.v1';

  var estado = {
    q: '',
    filtros: { marca: [], rubro: [], subrubro: [] },
    conStock: false,
    resultados: null,       // respuesta de /stock/buscar
    sucursales: SUCURSALES_RESPALDO,
    catalogo: null,
    cargandoCatalogo: null,
    vistaDetalle: 'local',  // 'local' | 'color'
    colorDetalle: null,
    detalle: null,          // { codigo, prod, filas, actualizado, escaneo }
    escaneo: null,          // { codigo, color, raw }: etiqueta recien escaneada, se aplica al abrir su detalle
  };
  var abortBusqueda = null;
  var abortDetalle = null;
  var timerBusqueda = null;
  var scrollLista = 0;
  var detalleDesdeLista = false; // el detalle se abrio desde esta app (Volver = history.back)

  // ── Helpers DOM ──────────────────────────────────────────────────────────────
  function el(tag, opts, hijos) {
    var e = document.createElement(tag);
    if (opts) {
      if (opts.cls) e.className = opts.cls;
      if (opts.text != null) e.textContent = opts.text;
      if (opts.svg) e.innerHTML = opts.svg; // solo SVG estatico de este archivo
      if (opts.attrs) Object.keys(opts.attrs).forEach(function (k) { e.setAttribute(k, opts.attrs[k]); });
      if (opts.style) Object.keys(opts.style).forEach(function (k) { e.style.setProperty(k, opts.style[k]); });
      if (opts.on) Object.keys(opts.on).forEach(function (k) { e.addEventListener(k, opts.on[k]); });
    }
    (hijos || []).forEach(function (h) { if (h) e.appendChild(typeof h === 'string' ? document.createTextNode(h) : h); });
    return e;
  }
  var $ = function (id) { return document.getElementById(id); };
  var SVG = {
    chev: '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
    info: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.5"/></svg>',
    filtro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M3 6h18M6 12h12M10 18h4"/></svg>',
    check: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  };

  var fmtPrecio = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
  var DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

  // "2026-12-11T00:00:00.000Z" -> fecha local sin corrimiento de zona (convencion Croma).
  function fechaDeISO(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  }
  function textoActualizado(iso) {
    var f = fechaDeISO(iso);
    if (!f) return null;
    var dd = String(f.getDate()).padStart(2, '0');
    var mm = String(f.getMonth() + 1).padStart(2, '0');
    return DIAS[f.getDay()] + ' ' + dd + '/' + mm;
  }
  function sinTildes(s) { return String(s).normalize('NFD').replace(/[̀-ͯ]/g, ''); }
  function colorSucursal(centro) { return { '--c': 'var(--suc-' + centro + ', var(--g400))', '--cl': 'var(--suc-' + centro + '-l, var(--g100))' }; }
  function partesSucursal(nombre) {
    var m = /^(\d{2})\s+(.*)$/.exec(nombre || '');
    return m ? { num: m[1], nombre: m[2] } : { num: '', nombre: nombre || '' };
  }

  // Muestra de color aproximada por nombre (maestro de Sysneo): solo orientativa.
  var COLOR_HEX = {
    NEGRO: '#111', BLACK: '#111', BLANCO: '#fff', WHITE: '#fff', ROJO: '#d0261b', RED: '#d0261b', NARANJA: '#ee7a1a',
    VERDE: '#2f8a3b', GREEN: '#2f8a3b', AMARILLO: '#f2c614', AZUL: '#1f3a8a', BLUE: '#1f3a8a', NAVY: '#1b2a4e',
    VIOLETA: '#6d3fb3', ROSA: '#f29bbd', PINK: '#f29bbd', FUCSIA: '#d12b8a', CELESTE: '#79b8e6', GRIS: '#8a8a8a', GREY: '#8a8a8a', GRAY: '#8a8a8a',
    MARRON: '#6b4226', BROWN: '#6b4226', BORDO: '#6d1a2a', BEIGE: '#d9c6a5', BONE: '#e8dfcc', CAMO: '#6b6b3a', KHAKI: '#b5a26b', CREMA: '#efe6cf',
  };
  function hexColor(nombre) {
    var n = sinTildes(nombre || '').toUpperCase();
    var primero = n.split(/[\/\s-]+/)[0];
    return COLOR_HEX[primero] || COLOR_HEX[n] || null;
  }
  function muestra(nombre) {
    var hex = hexColor(nombre);
    return el('i', { cls: 'sw', style: hex ? { background: hex } : { background: 'repeating-linear-gradient(45deg,#ddd 0 3px,#fff 3px 6px)' } });
  }
  function titulo(s) { var t = String(s || '').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); }

  var ORDEN_TALLES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
  function compararTalle(a, b) {
    var ia = ORDEN_TALLES.indexOf(a), ib = ORDEN_TALLES.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    var na = Number(a), nb = Number(b);
    if (!isNaN(na) && !isNaN(nb)) return na - nb;
    return String(a).localeCompare(String(b), 'es', { numeric: true });
  }

  // ── API ──────────────────────────────────────────────────────────────────────
  function pedir(ruta, signal) {
    return fetch(API + ruta, { signal: signal }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok || body.ok === false) {
          var err = new Error(body.error || ('Error ' + r.status));
          err.status = r.status;
          throw err;
        }
        return body;
      });
    });
  }
  function cargarCatalogo() {
    if (estado.catalogo) return Promise.resolve(estado.catalogo);
    if (estado.cargandoCatalogo) return estado.cargandoCatalogo;
    estado.cargandoCatalogo = pedir('/analisis/catalogo').then(function (c) {
      estado.catalogo = c;
      return c;
    }).finally(function () { estado.cargandoCatalogo = null; });
    return estado.cargandoCatalogo;
  }

  // ── Vistos recién (solo en este celular) ─────────────────────────────────────
  function leerVistos() {
    try { var v = JSON.parse(localStorage.getItem(CLAVE_VISTOS) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function guardarVisto(codigo, descripcion) {
    try {
      var v = leerVistos().filter(function (x) { return x && x.c !== codigo; });
      v.unshift({ c: codigo, d: descripcion || '' });
      localStorage.setItem(CLAVE_VISTOS, JSON.stringify(v.slice(0, 8)));
    } catch (e) { /* sin almacenamiento: no pasa nada */ }
  }

  // ── Busqueda ─────────────────────────────────────────────────────────────────
  function hayFiltros() { return CAMPOS.some(function (c) { return estado.filtros[c.id].length; }); }
  function hayConsulta() { return estado.q.trim().length >= 2 || hayFiltros(); }

  function programarBusqueda(inmediata) {
    clearTimeout(timerBusqueda);
    if (inmediata) buscar(); else timerBusqueda = setTimeout(buscar, DEBOUNCE_MS);
  }

  function buscar() {
    if (abortBusqueda) abortBusqueda.abort();
    if (!hayConsulta()) {
      estado.resultados = null;
      if (!estado.detalle) renderInicio();
      return;
    }
    var params = new URLSearchParams();
    if (estado.q.trim()) params.set('buscar', estado.q.trim());
    CAMPOS.forEach(function (c) { if (estado.filtros[c.id].length) params.set(c.id, estado.filtros[c.id].join(',')); });
    if (estado.conStock) params.set('con_stock', '1');
    var ctrl = abortBusqueda = new AbortController();
    if (!enDetalle()) renderCargando('Buscando…');
    pedir('/stock/buscar?' + params.toString(), ctrl.signal).then(function (r) {
      if (ctrl !== abortBusqueda) return;
      estado.resultados = r;
      if (r.sucursales && r.sucursales.length) estado.sucursales = r.sucursales;
      // Codigo exacto con un unico resultado: directo al detalle.
      var q = estado.q.trim().toUpperCase();
      if (!enDetalle() && r.data.length === 1 && r.data[0].codigo_producto.toUpperCase() === q && !hayFiltros()) {
        irADetalle(r.data[0].codigo_producto);
        return;
      }
      if (!enDetalle()) renderResultados();
    }).catch(function (err) {
      if (err.name === 'AbortError') return;
      if (!enDetalle()) renderError(err.status === 400 ? err.message : 'No se pudo consultar el stock. Revisá la conexión.', true);
    });
  }

  // ── Router (#/ y #/p/CODIGO) ─────────────────────────────────────────────────
  function enDetalle() { return /^#\/p\//.test(location.hash); }
  function irADetalle(codigo) {
    scrollLista = window.scrollY;
    detalleDesdeLista = true;
    history.pushState(null, '', '#/p/' + encodeURIComponent(codigo));
    rutear();
  }
  function rutear() {
    var m = /^#\/p\/(.+)$/.exec(location.hash);
    document.body.classList.toggle('en-detalle', !!m);
    $('btnVolver').hidden = !m;
    if (m) {
      abrirDetalle(decodeURIComponent(m[1]));
    } else {
      estado.detalle = null;
      detalleDesdeLista = false;
      if (abortDetalle) abortDetalle.abort();
      if (estado.resultados && hayConsulta()) {
        renderResultados();
        window.scrollTo(0, scrollLista);
      } else if (hayConsulta()) {
        programarBusqueda(true);
      } else {
        renderInicio();
      }
    }
  }

  // ── Render: chips ────────────────────────────────────────────────────────────
  function renderChips() {
    var cont = $('chips');
    cont.replaceChildren();
    var inner = el('div', { cls: 'chips-inner' });
    var total = CAMPOS.reduce(function (a, c) { return a + estado.filtros[c.id].length; }, 0);
    inner.appendChild(el('button', { cls: 'chip' + (total ? ' on' : ''), attrs: { type: 'button' }, on: { click: function () { abrirSheet('marca'); } } },
      [el('span', { svg: SVG.filtro, attrs: { 'aria-hidden': 'true' }, style: { display: 'inline-flex' } }), 'Filtros', total ? el('span', { cls: 'n', text: String(total) }) : null]));
    CAMPOS.forEach(function (c) {
      var n = estado.filtros[c.id].length;
      inner.appendChild(el('button', { cls: 'chip' + (n ? ' on' : ''), attrs: { type: 'button' }, on: { click: function () { abrirSheet(c.id); } } },
        [c.titulo, n ? el('span', { cls: 'n', text: String(n) }) : null]));
    });
    inner.appendChild(el('button', { cls: 'chip' + (estado.conStock ? ' on' : ''), attrs: { type: 'button', 'aria-pressed': String(estado.conStock) },
      on: { click: function () { estado.conStock = !estado.conStock; renderChips(); programarBusqueda(true); } } }, ['Con stock']));
    cont.appendChild(inner);
  }

  // ── Render: vistas de la lista ───────────────────────────────────────────────
  function vista() { return $('vista'); }
  function renderCargando(texto) {
    vista().replaceChildren(el('div', { cls: 'estado' }, [el('div', { cls: 'spinner' }), el('p', { text: texto })]));
  }
  function renderError(msg, conReintento) {
    var box = el('div', { cls: 'estado' }, [el('h2', { text: 'UPS' }), el('p', { text: msg })]);
    if (conReintento) box.appendChild(el('button', { cls: 'btn', text: 'Reintentar', attrs: { type: 'button' }, on: { click: function () { programarBusqueda(true); } } }));
    vista().replaceChildren(box);
  }
  function renderInicio() {
    var v = vista();
    v.replaceChildren();
    v.appendChild(el('div', { cls: 'estado' }, [
      el('h2', { text: '¿QUÉ BUSCÁS?' }),
      el('p', { text: 'Escribí el código o parte del nombre, en cualquier orden. También podés filtrar por marca, rubro o subrubro.' }),
      el('div', { cls: 'ejemplos' }, ['vans old skool', 'bille croma', 'beanie'].map(function (ej) {
        return el('button', { cls: 'tag', text: ej, attrs: { type: 'button' }, on: { click: function () { ponerBusqueda(ej); } } });
      })),
    ]));
    var vistos = leerVistos();
    if (vistos.length) {
      v.appendChild(el('div', { cls: 'sec' }, [el('span', { text: 'Vistos recién' })]));
      v.appendChild(el('div', { cls: 'recent' }, vistos.map(function (x) {
        return el('button', { cls: 'tag', attrs: { type: 'button', title: x.d }, on: { click: function () { irADetalle(x.c); } } },
          [el('b', { text: x.c }), x.d]);
      })));
    }
  }
  function puntos(p) {
    return el('div', { cls: 'dots', attrs: { 'aria-hidden': 'true' } }, p.sucursales.map(function (s) {
      return el('i', { style: s.cantidad > 0 ? { background: 'var(--suc-' + s.centro + ', var(--g400))' } : null });
    }));
  }
  function renderResultados() {
    var r = estado.resultados;
    var v = vista();
    v.replaceChildren();
    if (!r || !r.data.length) {
      v.appendChild(el('div', { cls: 'estado' }, [
        el('h2', { text: 'NADA POR ACÁ' }),
        el('p', { text: estado.conStock ? 'No hay productos con stock en los locales para esa búsqueda. Probá sacando "Con stock".' : 'No encontramos productos con esa búsqueda. Probá con menos palabras o revisá los filtros.' }),
      ]));
      return;
    }
    var n = r.data.length;
    v.appendChild(el('div', { cls: 'sec' }, [
      el('span', { text: (r.truncado ? 'Primeros ' : '') + n + (n === 1 ? ' producto' : ' productos') }),
      el('span', { text: 'Stock en locales' }),
    ]));
    var lista = el('div', { cls: 'list' });
    r.data.forEach(function (p) {
      var cero = p.stock_total <= 0;
      var nombresSuc = p.sucursales.filter(function (s) { return s.cantidad > 0; }).length;
      lista.appendChild(el('button', {
        cls: 'res' + (cero ? ' cero' : ''),
        attrs: { type: 'button', 'aria-label': p.descripcion + ', código ' + p.codigo_producto + ', ' + (cero ? 'sin stock' : p.stock_total + ' unidades en ' + nombresSuc + ' locales') },
        on: { click: function () { irADetalle(p.codigo_producto); } },
      }, [
        el('div', { cls: 'res-main' }, [
          el('div', { cls: 'res-name', text: p.descripcion }),
          el('div', { cls: 'res-meta' }, [el('span', { cls: 'cod', text: p.codigo_producto }), [p.marca, p.rubro].filter(Boolean).join(' · ')]),
        ]),
        el('div', { cls: 'res-stock' }, [el('b', { text: String(Math.max(0, p.stock_total)) }), cero ? el('small', { text: 'sin stock' }) : puntos(p)]),
      ]));
    });
    v.appendChild(lista);
    if (r.truncado) v.appendChild(el('p', { cls: 'aviso-lista', text: 'Hay más de ' + r.tope + ' productos. Sumá una palabra o un filtro para afinar.' }));
    var act = textoActualizado(r.actualizado);
    if (act) v.appendChild(el('p', { cls: 'aviso-lista', text: 'Stock de los locales al cierre del ' + act + '.' }));
  }

  function ponerBusqueda(texto) {
    $('q').value = texto;
    estado.q = texto;
    $('btnLimpiar').hidden = !texto;
    if (enDetalle()) history.pushState(null, '', '#/');
    document.body.classList.remove('en-detalle');
    $('btnVolver').hidden = true;
    programarBusqueda(true);
  }

  // ── Detalle ──────────────────────────────────────────────────────────────────
  function abrirDetalle(codigo) {
    if (abortDetalle) abortDetalle.abort();
    var ctrl = abortDetalle = new AbortController();
    estado.vistaDetalle = 'local';
    estado.colorDetalle = null;
    renderCargando('Cargando ' + codigo + '…');
    window.scrollTo(0, 0);
    Promise.all([
      pedir('/productos/' + encodeURIComponent(codigo), ctrl.signal),
      pedir('/stock/producto/' + encodeURIComponent(codigo), ctrl.signal),
    ]).then(function (res) {
      if (ctrl !== abortDetalle) return;
      var prod = res[0], stock = res[1];
      var centros = estado.sucursales.map(function (s) { return s.centro; });
      var filas = (stock.data || []).filter(function (f) { return f.tipo === 'sucursal' && centros.indexOf(f.centro) >= 0; });
      var actualizado = filas.reduce(function (a, f) { return f.ultima_fecha_actualizacion && f.ultima_fecha_actualizacion > (a || '') ? f.ultima_fecha_actualizacion : a; }, null);
      var v0 = (prod.variantes && prod.variantes[0]) || {};
      estado.detalle = { codigo: codigo, precio: prod.precio, descripcion: v0.descripcion || codigo, marca: v0.marca || '', rubro: v0.rubro || '', filas: filas, actualizado: actualizado };
      guardarVisto(codigo, estado.detalle.descripcion);
      aplicarEscaneo(codigo, filas);
      renderDetalle();
    }).catch(function (err) {
      if (err.name === 'AbortError') return;
      if (err.status === 404) renderError('No encontramos el producto ' + codigo + '.', false);
      else {
        var box = el('div', { cls: 'estado' }, [el('h2', { text: 'UPS' }), el('p', { text: 'No se pudo cargar el stock. Revisá la conexión.' }),
          el('button', { cls: 'btn', text: 'Reintentar', attrs: { type: 'button' }, on: { click: function () { abrirDetalle(codigo); } } })]);
        vista().replaceChildren(box);
      }
    });
  }

  // Variantes con stock (color+talle) y cantidad por centro.
  function armarVariantes(filas) {
    var mapa = new Map();
    filas.forEach(function (f) {
      var cant = Math.max(0, Number(f.cantidad_stock) || 0);
      var clave = (f.color || '') + '|' + (f.talle || '');
      if (!mapa.has(clave)) mapa.set(clave, { color: f.color, nombreColor: f.nombre_color || f.color || '', talle: f.talle || '', por: {}, total: 0 });
      var v = mapa.get(clave);
      v.por[f.centro] = (v.por[f.centro] || 0) + cant;
      v.total += cant;
    });
    var vars = Array.from(mapa.values());
    vars.sort(function (a, b) { return a.nombreColor.localeCompare(b.nombreColor, 'es') || compararTalle(a.talle, b.talle); });
    return vars;
  }

  function etiquetaVariante(v, unicoColor, unicoTalle) {
    var partes = [];
    if (!unicoColor || unicoTalle) partes.push(titulo(v.nombreColor) || 'Sin color');
    if (!unicoTalle) partes.push('Talle ' + v.talle);
    return partes.join(' · ');
  }

  function renderDetalle() {
    var d = estado.detalle;
    var v = vista();
    v.replaceChildren();
    var todas = armarVariantes(d.filas);
    var conStock = todas.filter(function (x) { return x.total > 0; });
    var colores = Array.from(new Set(todas.map(function (x) { return x.nombreColor; })));
    var talles = Array.from(new Set(todas.map(function (x) { return x.talle; })));
    var unicoColor = colores.length <= 1, unicoTalle = talles.length <= 1;
    var totalPorCentro = {};
    estado.sucursales.forEach(function (s) { totalPorCentro[s.centro] = 0; });
    conStock.forEach(function (x) { Object.keys(x.por).forEach(function (c) { totalPorCentro[c] += x.por[c]; }); });
    var total = Object.keys(totalPorCentro).reduce(function (a, c) { return a + totalPorCentro[c]; }, 0);
    var localesCon = Object.keys(totalPorCentro).filter(function (c) { return totalPorCentro[c] > 0; }).length;

    v.appendChild(el('section', { cls: 'det-top' }, [
      el('h1', { cls: 'det-name', text: d.descripcion }),
      el('div', { cls: 'det-meta' }, [el('span', { cls: 'cod', text: d.codigo }), [d.marca, d.rubro].filter(Boolean).join(' · ')]),
      el('div', { cls: 'det-row' }, [
        el('div', { cls: 'precio' }, [d.precio != null ? fmtPrecio.format(d.precio).replace(/\s/g, ' ') : 'Sin precio', el('small', { text: 'precio de lista' })]),
        el('div', { cls: 'total' }, [el('b', { text: String(total) }), el('small', { text: total ? ('en ' + localesCon + (localesCon === 1 ? ' local' : ' locales')) : 'sin stock en locales' })]),
      ]),
    ]));

    var act = textoActualizado(d.actualizado);
    v.appendChild(el('div', { cls: 'aviso', attrs: { role: 'note' } }, [
      el('span', { svg: SVG.info, style: { display: 'inline-flex' } }),
      el('span', null, act
        ? ['Stock de los locales al ', el('b', { text: 'cierre del ' + act }), '. Lo que se vendió después todavía no se descontó.']
        : ['El stock de los locales se actualiza una vez por día, al cierre de caja.']),
    ]));

    if (d.escaneo) {
      var e = d.escaneo;
      v.appendChild(el('div', { cls: 'aviso escaneo', attrs: { role: 'status' } }, [
        el('span', { svg: SVG.check, style: { display: 'inline-flex' } }),
        el('span', null, !e.nombreColor
          ? ['Etiqueta escaneada: ', el('b', { text: e.raw })]
          : e.exacta
            ? (e.exacta.length
              ? ['Etiqueta: ', el('b', { text: titulo(e.nombreColor) + ' · talle ' + e.talle }), '. Hay en ', el('b', { text: e.exacta.map(function (x) { return x.nombre.toLowerCase().replace(/(^|\s)\S/g, function (m) { return m.toUpperCase(); }) + ' (' + x.n + ')'; }).join(', ') }), '.']
              : ['Etiqueta: ', el('b', { text: titulo(e.nombreColor) + ' · talle ' + e.talle }), '. De esa combinación no hay en los locales.'])
            : (e.conStock
              ? ['Etiqueta escaneada: color ', el('b', { text: titulo(e.nombreColor) }), '. Abajo, dónde hay de ese color.']
              : ['Etiqueta escaneada: color ', el('b', { text: titulo(e.nombreColor) }), '. De ese color no hay stock en los locales; abajo, los otros colores.'])),
      ]));
    }

    if (!total) {
      v.appendChild(el('div', { cls: 'estado' }, [el('p', { text: 'Este producto no tiene stock en ninguno de los locales.' })]));
      return;
    }

    var seg = el('div', { cls: 'seg', attrs: { role: 'group', 'aria-label': 'Cómo ver el stock' } });
    [['local', 'Por local'], ['color', unicoTalle ? 'Por color' : (unicoColor ? 'Por talle' : 'Por color / talle')]].forEach(function (o) {
      seg.appendChild(el('button', { text: o[1], attrs: { type: 'button', 'aria-pressed': String(estado.vistaDetalle === o[0]) },
        on: { click: function () { estado.vistaDetalle = o[0]; renderDetalle(); } } }));
    });
    v.appendChild(seg);

    if (estado.vistaDetalle === 'local') {
      var cont = el('div', { cls: 'sucs' });
      var orden = estado.sucursales.slice().sort(function (a, b) { return (totalPorCentro[b.centro] > 0) - (totalPorCentro[a.centro] > 0); });
      var primeroAbierto = false;
      orden.forEach(function (s) {
        var cant = totalPorCentro[s.centro] || 0;
        var ps = partesSucursal(s.nombre);
        var det = el('details', { cls: 'suc' + (cant ? '' : ' cero'), style: colorSucursal(s.centro) });
        if (cant && !primeroAbierto && localesCon === 1) { det.open = true; primeroAbierto = true; }
        var sum = el('summary', { attrs: cant ? null : { tabindex: '-1', 'aria-disabled': 'true' } }, [
          el('span', { cls: 'suc-tag', text: ps.num || '·' }),
          el('span', { cls: 'suc-name', text: ps.nombre }),
          el('span', { cls: 'suc-cant', text: String(cant) }),
          el('span', { svg: SVG.chev, style: { display: 'inline-flex' } }),
        ]);
        if (!cant) sum.addEventListener('click', function (e) { e.preventDefault(); });
        det.appendChild(sum);
        if (cant) {
          var vars = el('div', { cls: 'vars' });
          conStock.filter(function (x) { return x.por[s.centro] > 0; }).forEach(function (x) {
            vars.appendChild(el('div', { cls: 'var' }, [
              el('span', null, [muestra(x.nombreColor), etiquetaVariante(x, unicoColor, unicoTalle)]),
              el('b', { text: String(x.por[s.centro]) }),
            ]));
          });
          det.appendChild(vars);
        }
        cont.appendChild(det);
      });
      v.appendChild(cont);
    } else {
      var coloresConStock = Array.from(new Set(conStock.map(function (x) { return x.nombreColor; })));
      if (coloresConStock.length > 1) {
        var cc = el('div', { cls: 'colorchips' });
        [null].concat(coloresConStock).forEach(function (c) {
          cc.appendChild(el('button', { cls: 'chip' + (estado.colorDetalle === c ? ' on' : ''), text: c ? titulo(c) : 'Todos', attrs: { type: 'button' },
            on: { click: function () { estado.colorDetalle = c; renderDetalle(); } } }));
        });
        v.appendChild(cc);
      }
      var filasMat = conStock.filter(function (x) { return !estado.colorDetalle || x.nombreColor === estado.colorDetalle; });
      var thead = el('tr', null, [el('th', { text: unicoTalle ? 'Color' : (unicoColor ? 'Talle' : 'Color · talle') })]);
      estado.sucursales.forEach(function (s) {
        thead.appendChild(el('th', { attrs: { title: s.nombre } }, [el('i', { cls: 'hd', style: { background: 'var(--suc-' + s.centro + ', var(--g400))' } }), el('br'), partesSucursal(s.nombre).num || s.nombre]));
      });
      var tbody = el('tbody');
      var tot = {};
      filasMat.forEach(function (x) {
        var esc = d.escaneo;
        var marcada = esc && esc.talle && esc.nombreColor === x.nombreColor && String(x.talle).trim().toUpperCase() === esc.talle;
        var tr = el('tr', { cls: marcada ? 'marcada' : '' }, [el('td', null, [el('span', { cls: 'c' }, [muestra(x.nombreColor), etiquetaVariante(x, unicoColor, unicoTalle)])])]);
        estado.sucursales.forEach(function (s) {
          var n = x.por[s.centro] || 0;
          tot[s.centro] = (tot[s.centro] || 0) + n;
          tr.appendChild(el('td', { cls: n ? '' : 'z', text: n ? String(n) : '–' }));
        });
        tbody.appendChild(tr);
      });
      var tfoot = el('tr', null, [el('td', { text: 'Total' })]);
      estado.sucursales.forEach(function (s) { tfoot.appendChild(el('td', { text: String(tot[s.centro] || 0) })); });
      v.appendChild(el('div', { cls: 'mat' }, [el('table', null, [el('thead', null, [thead]), tbody, el('tfoot', null, [tfoot])])]));
      v.appendChild(el('p', { cls: 'pie', text: 'Solo se muestran las combinaciones con stock en algún local.' }));
    }
  }

  // ── Bottom sheet de filtros ──────────────────────────────────────────────────
  var sheet = { campo: 'marca', borrador: null, busqueda: { marca: '', rubro: '', subrubro: '' } };

  function opcionesCampo(campo) {
    var c = estado.catalogo;
    if (!c) return [];
    if (campo === 'marca') return c.marcas || [];
    if (campo === 'rubro') return c.rubros || [];
    var rubros = sheet.borrador.rubro;
    if (rubros.size && c.subrubros_por_rubro) {
      var set = new Set();
      rubros.forEach(function (r) { (c.subrubros_por_rubro[r] || []).forEach(function (s) { set.add(s); }); });
      return Array.from(set).sort(function (a, b) { return a.localeCompare(b, 'es'); });
    }
    return c.subrubros || [];
  }
  function coincidencias(opciones, texto) {
    if (!texto) return [];
    var q = sinTildes(texto).toLowerCase();
    return opciones.filter(function (o) { return sinTildes(o).toLowerCase().indexOf(q) >= 0; });
  }
  function podarSubrubros() {
    var ok = new Set(opcionesCampo('subrubro'));
    Array.from(sheet.borrador.subrubro).forEach(function (s) { if (!ok.has(s)) sheet.borrador.subrubro.delete(s); });
  }

  function abrirSheet(campo) {
    sheet.campo = campo;
    sheet.borrador = { marca: new Set(estado.filtros.marca), rubro: new Set(estado.filtros.rubro), subrubro: new Set(estado.filtros.subrubro) };
    sheet.busqueda = { marca: '', rubro: '', subrubro: '' };
    $('sheet').hidden = false;
    document.body.classList.add('sheet-abierta');
    renderSheet();
    if (!estado.catalogo) {
      $('sheetOpts').replaceChildren(el('div', { cls: 'estado' }, [el('div', { cls: 'spinner' }), el('p', { text: 'Cargando listas…' })]));
      cargarCatalogo().then(renderSheet).catch(function () {
        $('sheetOpts').replaceChildren(el('div', { cls: 'estado' }, [el('p', { text: 'No se pudieron cargar las listas. Probá de nuevo.' })]));
      });
    }
  }
  function cerrarSheet() {
    $('sheet').hidden = true;
    document.body.classList.remove('sheet-abierta');
  }

  function renderSheet() {
    var tabs = $('sheetTabs');
    tabs.replaceChildren();
    CAMPOS.forEach(function (c) {
      var n = sheet.borrador[c.id].size;
      tabs.appendChild(el('button', { cls: 'tab', attrs: { type: 'button', role: 'tab', 'aria-selected': String(sheet.campo === c.id) },
        on: { click: function () { sheet.campo = c.id; renderSheet(); } } }, [c.titulo, n ? el('span', { cls: 'n', text: String(n) }) : null]));
    });
    var input = $('sheetBuscar');
    var campoTitulo = CAMPOS.filter(function (c) { return c.id === sheet.campo; })[0].titulo.toLowerCase();
    input.placeholder = 'Buscar ' + campoTitulo + '…';
    if (input.value !== sheet.busqueda[sheet.campo]) input.value = sheet.busqueda[sheet.campo];
    renderOpciones();
  }

  function renderOpciones() {
    var campo = sheet.campo;
    var cont = $('sheetOpts');
    if (!estado.catalogo) return;
    var opciones = opcionesCampo(campo);
    var texto = sheet.busqueda[campo];
    var sel = sheet.borrador[campo];
    var auto = $('sheetAuto');
    var coinc = coincidencias(opciones, texto);
    if (texto && coinc.length) {
      auto.hidden = false;
      auto.textContent = coinc.length === 1
        ? 'Se tildó sola la opción que contiene "' + texto + '". Destildala si no la querés.'
        : 'Se tildaron solas las ' + coinc.length + ' opciones que contienen "' + texto + '". Destildá las que no quieras.';
    } else if (texto) {
      auto.hidden = false;
      auto.textContent = 'Ninguna opción contiene "' + texto + '".';
    } else {
      auto.hidden = true;
    }
    cont.replaceChildren();
    if (campo === 'subrubro' && sheet.borrador.rubro.size) {
      cont.appendChild(el('div', { cls: 'opts-sep', text: 'Subrubros de los rubros elegidos' }));
    }
    // Orden: coincidencias de la busqueda, despues las tildadas, despues el resto.
    var coincSet = new Set(coinc);
    var resto = opciones.filter(function (o) { return !coincSet.has(o); });
    var tildadasResto = resto.filter(function (o) { return sel.has(o); });
    var otras = resto.filter(function (o) { return !sel.has(o); });
    function fila(o) {
      var marcado = sel.has(o);
      var span = el('span');
      var q = texto ? sinTildes(texto).toLowerCase() : '';
      var idx = q ? sinTildes(o).toLowerCase().indexOf(q) : -1;
      if (idx >= 0) {
        span.appendChild(document.createTextNode(o.slice(0, idx)));
        span.appendChild(el('mark', { text: o.slice(idx, idx + texto.length) }));
        span.appendChild(document.createTextNode(o.slice(idx + texto.length)));
      } else span.textContent = o;
      return el('button', { cls: 'opt', attrs: { type: 'button', role: 'checkbox', 'aria-checked': String(marcado) },
        on: { click: function () {
          if (sel.has(o)) sel.delete(o); else sel.add(o);
          if (campo === 'rubro') podarSubrubros();
          renderSheet();
        } } }, [el('span', { cls: 'box', svg: marcado ? SVG.check : '' }), span]);
    }
    coinc.forEach(function (o) { cont.appendChild(fila(o)); });
    tildadasResto.forEach(function (o) { cont.appendChild(fila(o)); });
    if (otras.length) {
      if (coinc.length || tildadasResto.length) cont.appendChild(el('div', { cls: 'opts-sep', text: texto ? 'Sin coincidencia' : 'Todas' }));
      otras.slice(0, MAX_OPCIONES_VISIBLES).forEach(function (o) { cont.appendChild(fila(o)); });
      if (otras.length > MAX_OPCIONES_VISIBLES) cont.appendChild(el('div', { cls: 'opts-mas', text: 'Y ' + (otras.length - MAX_OPCIONES_VISIBLES) + ' más: escribí arriba para encontrarlas.' }));
    }
    if (!opciones.length) cont.appendChild(el('div', { cls: 'opts-mas', text: 'No hay opciones.' }));
  }

  // Auto-seleccion al escribir (mismo criterio que Croma Analisis): se tildan todas las que
  // coinciden; al afinar el texto se destildan las que coincidian antes y ya no; lo tildado
  // a mano que nunca coincidio no se toca; con el texto vacio se conserva la seleccion.
  function alEscribirEnSheet(nuevo) {
    var campo = sheet.campo;
    var previo = sheet.busqueda[campo];
    sheet.busqueda[campo] = nuevo;
    if (nuevo) {
      var opciones = opcionesCampo(campo);
      var nuevas = coincidencias(opciones, nuevo);
      var nuevasSet = new Set(nuevas);
      coincidencias(opciones, previo).forEach(function (o) { if (!nuevasSet.has(o)) sheet.borrador[campo].delete(o); });
      nuevas.forEach(function (o) { sheet.borrador[campo].add(o); });
      if (campo === 'rubro') podarSubrubros();
    }
    renderSheet();
  }

  function aplicarSheet() {
    CAMPOS.forEach(function (c) { estado.filtros[c.id] = Array.from(sheet.borrador[c.id]); });
    cerrarSheet();
    renderChips();
    if (enDetalle()) history.pushState(null, '', '#/');
    document.body.classList.remove('en-detalle');
    $('btnVolver').hidden = true;
    programarBusqueda(true);
  }

  // ── Escáner de etiquetas ─────────────────────────────────────────────────────
  // Etiqueta de Croma (Sysneo), Code 93 de ancho fijo: PRODUCTO(5) + TALLE(3) + COLOR(2),
  // relleno con espacios. Verificado 2026-12-12 con una etiqueta real: el codigo trae
  // "03334S  02" = producto 03334, talle S, color 02 (NEGRO); el texto impreso abajo
  // ("033348 02") muestra la S como un 8, no hay que confiar en el texto impreso.
  // Si la lectura no tiene 10 caracteres se prueba por partes (producto de 5 y de 4
  // caracteres, color = ultimos 2). Un EAN/UPC de fabrica (12-14 digitos) no es nuestro
  // codigo: se avisa en vez de adivinar.
  // Lectura: BarcodeDetector nativo si existe (Chrome Android); si no (Safari iPhone), el
  // ponyfill MIT de vendor/ con ZXing en WebAssembly, servido desde esta misma app.
  var FORMATOS = ['code_128', 'code_39', 'code_93', 'codabar', 'ean_13', 'ean_8', 'itf', 'upc_a', 'upc_e', 'qr_code'];
  var scan = { stream: null, detector: null, detectorP: null, timer: null, ultimo: null, repeticiones: 0, ocupado: false, activo: false };

  function cargarScript(src) {
    return new Promise(function (ok, mal) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = ok;
      s.onerror = function () { mal(new Error('No se pudo cargar ' + src)); };
      document.head.appendChild(s);
    });
  }
  function obtenerDetector() {
    if (scan.detector) return Promise.resolve(scan.detector);
    if (scan.detectorP) return scan.detectorP;
    var nativo = (window.BarcodeDetector && typeof window.BarcodeDetector.getSupportedFormats === 'function')
      ? window.BarcodeDetector.getSupportedFormats().then(function (fs) {
          return fs.indexOf('code_128') >= 0 ? new window.BarcodeDetector({ formats: FORMATOS.filter(function (f) { return fs.indexOf(f) >= 0; }) }) : null;
        }).catch(function () { return null; })
      : Promise.resolve(null);
    scan.detectorP = nativo.then(function (d) {
      if (d) return d;
      return cargarScript('vendor/barcode-detector-ponyfill-3.2.6.js?v=20261212').then(function () {
        var api = window.BarcodeDetectionAPI;
        var wasm = new URL('vendor/zxing_reader-3.1.9.wasm', location.href).href;
        api.prepareZXingModule({ overrides: { locateFile: function (path, prefix) { return /\.wasm$/.test(path) ? wasm : prefix + path; } } });
        return new api.BarcodeDetector({ formats: FORMATOS });
      });
    }).then(function (d) { scan.detector = d; return d; }, function (err) { scan.detectorP = null; throw err; });
    return scan.detectorP;
  }

  function scanMensaje(texto, conReintento) {
    $('scanEstado').textContent = texto;
    $('scanAcciones').hidden = !conReintento;
  }

  // Android con varias camaras traseras (ej. Samsung A55): pedir "la trasera" a veces entrega
  // el gran angular o el macro, que no enfocan una etiqueta de cerca. Se elige la principal
  // (la de numero mas bajo, "camera2 0, facing back"), se pide enfoque continuo y algo de
  // zoom (para leer desde ~20 cm, donde la camara principal si enfoca), se puede tocar la
  // pantalla para enfocar y cambiar de camara a mano (queda guardada en el telefono).
  var CLAVE_CAMARA = 'cromaStock.camara.v1';
  function leerCamaraGuardada() { try { return localStorage.getItem(CLAVE_CAMARA); } catch (e) { return null; } }
  function guardarCamara(id) { try { if (id) localStorage.setItem(CLAVE_CAMARA, id); else localStorage.removeItem(CLAVE_CAMARA); } catch (e) {} }
  function pedirCamara(deviceId) {
    var video = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } };
    video.width = { ideal: 1920 };
    video.height = { ideal: 1080 };
    return navigator.mediaDevices.getUserMedia({ video: video, audio: false });
  }
  function numeroCamara(d) { var m = /camera2?\s*(\d+)/i.exec(d.label || ''); return m ? Number(m[1]) : 99; }
  function camarasTraseras() {
    if (!navigator.mediaDevices.enumerateDevices) return Promise.resolve([]);
    return navigator.mediaDevices.enumerateDevices().then(function (ds) {
      var vids = ds.filter(function (d) { return d.kind === 'videoinput'; });
      var tras = vids.filter(function (d) { return /back|rear|trasera|posterior|environment/i.test(d.label); });
      if (!tras.length) tras = vids.filter(function (d) { return !/front|frontal|delantera|user/i.test(d.label); });
      return tras.map(function (d, i) { return { d: d, i: i }; })
        .sort(function (a, b) { return (numeroCamara(a.d) - numeroCamara(b.d)) || (a.i - b.i); })
        .map(function (x) { return x.d; });
    }).catch(function () { return []; });
  }
  function idDeStream(stream) {
    var t = stream.getVideoTracks()[0];
    return (t && t.getSettings && t.getSettings().deviceId) || null;
  }
  function pararStream(stream) { stream.getTracks().forEach(function (t) { t.stop(); }); }
  function ajustarCamara(stream) {
    var t = stream.getVideoTracks()[0];
    scan.track = t || null;
    scan.cap = (t && t.getCapabilities) ? (t.getCapabilities() || {}) : {};
    var sets = [];
    if (scan.cap.focusMode && scan.cap.focusMode.indexOf('continuous') >= 0) sets.push({ focusMode: 'continuous' });
    if (scan.cap.zoom && scan.cap.zoom.max >= 1.5) sets.push({ zoom: Math.min(scan.cap.zoom.max, Math.max(scan.cap.zoom.min || 1, 1.6)) });
    if (t && sets.length) t.applyConstraints({ advanced: sets }).catch(function () {});
  }
  function mostrarBotonCamara() {
    var lista = scan.camaras || [], b = $('btnCambiarCamara');
    b.hidden = lista.length < 2;
    if (lista.length < 2) return;
    var actual = scan.stream ? idDeStream(scan.stream) : null;
    var i = lista.findIndex(function (d) { return d.deviceId === actual; });
    $('camaraNombre').textContent = 'Cámara ' + (i >= 0 ? i + 1 : 1) + ' de ' + lista.length;
  }
  function cambiarCamara() {
    var lista = scan.camaras || [];
    if (lista.length < 2) return;
    var actual = scan.stream ? idDeStream(scan.stream) : null;
    var i = lista.findIndex(function (d) { return d.deviceId === actual; });
    guardarCamara(lista[(i + 1) % lista.length].deviceId);
    detenerCamara();
    abrirEscaner();
  }
  function enfocarEn(e) {
    if (!scan.track || (e.target.closest && e.target.closest('button,label,input'))) return;
    var anillo = document.createElement('div');
    anillo.className = 'scan-foco';
    anillo.style.left = e.clientX + 'px';
    anillo.style.top = e.clientY + 'px';
    $('scan').appendChild(anillo);
    setTimeout(function () { anillo.remove(); }, 800);
    var cap = scan.cap || {}, modos = cap.focusMode || [], sets = [];
    if (cap.pointsOfInterest) {
      var r = $('scanVideo').getBoundingClientRect();
      sets.push({ pointsOfInterest: [{ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }] });
    }
    if (modos.indexOf('single-shot') >= 0) sets.push({ focusMode: 'single-shot' });
    else if (modos.indexOf('continuous') >= 0) sets.push({ focusMode: 'continuous' });
    if (!sets.length) return;
    var track = scan.track;
    track.applyConstraints({ advanced: sets }).catch(function () {});
    if (modos.indexOf('single-shot') >= 0 && modos.indexOf('continuous') >= 0) {
      setTimeout(function () { if (scan.track === track) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(function () {}); }, 2500);
    }
  }

  function abrirEscaner() {
    $('scan').hidden = false;
    $('scan').classList.remove('leyendo');
    document.body.classList.add('sheet-abierta');
    scan.activo = true;
    scan.ultimo = null;
    scan.repeticiones = 0;
    scanMensaje('Preparando la cámara…');
    var detP = obtenerDetector();
    detP.catch(function () {});
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      scanMensaje('La cámara solo funciona entrando por https://stock.croma-app.com.ar. Mientras, podés usar una foto.', false);
      return;
    }
    var guardada = leerCamaraGuardada();
    pedirCamara(guardada)
      .catch(function (err) {
        // La camara guardada ya no existe (otro telefono, permisos reseteados): volver a la automatica.
        if (guardada && err && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError' || err.name === 'NotReadableError')) {
          guardarCamara(null); guardada = null;
          return pedirCamara(null);
        }
        throw err;
      })
      .then(function (stream) {
        if (!scan.activo) { pararStream(stream); return null; }
        // Con el permiso dado ya se ven los nombres de las camaras: elegir la principal.
        return camarasTraseras().then(function (lista) {
          scan.camaras = lista;
          var principal = lista[0], actual = idDeStream(stream);
          if (!guardada && principal && numeroCamara(principal) < 99 && actual && principal.deviceId !== actual) {
            pararStream(stream);
            return pedirCamara(principal.deviceId).catch(function () { return pedirCamara(null); });
          }
          return stream;
        });
      })
      .then(function (stream) {
        if (!stream) return null;
        if (!scan.activo) { pararStream(stream); return null; }
        scan.stream = stream;
        ajustarCamara(stream);
        mostrarBotonCamara();
        var v = $('scanVideo');
        v.srcObject = stream;
        return Promise.resolve(v.play()).catch(function () {}).then(function () { return detP; });
      })
      .then(function () {
        if (scan.activo && scan.stream) { scanMensaje('Apuntá al código de barras de la etiqueta. Si se ve borroso, alejá un poco el celular o tocá la pantalla.'); bucleEscaneo(); }
      })
      .catch(function (err) {
        var n = err && err.name;
        scanMensaje(n === 'NotAllowedError'
          ? 'No hay permiso para usar la cámara. Habilitalo en la configuración del navegador, o usá una foto.'
          : n === 'NotFoundError'
            ? 'No encontramos una cámara en este dispositivo. Podés usar una foto.'
            : 'No se pudo abrir la cámara. Probá de nuevo o usá una foto.', true);
      });
  }
  function detenerCamara() {
    clearTimeout(scan.timer);
    if (scan.stream) scan.stream.getTracks().forEach(function (t) { t.stop(); });
    scan.stream = null;
    scan.track = null;
    $('scanVideo').srcObject = null;
  }
  function cerrarEscaner() {
    scan.activo = false;
    detenerCamara();
    $('scan').hidden = true;
    document.body.classList.remove('sheet-abierta');
  }

  function elegirCodigo(codigos) {
    var c = (codigos || []).filter(function (x) { return x && x.rawValue && x.rawValue.trim(); });
    if (!c.length) return null;
    c.sort(function (a, b) { return (b.format !== 'qr_code') - (a.format !== 'qr_code'); });
    return c[0].rawValue;
  }

  // Lectura continua; se acepta un codigo cuando sale igual en 2 cuadros seguidos (evita lecturas falsas).
  function bucleEscaneo() {
    if (!scan.activo || !scan.stream) return;
    var v = $('scanVideo');
    if (scan.ocupado || v.readyState < 2 || !scan.detector) { scan.timer = setTimeout(bucleEscaneo, 150); return; }
    scan.ocupado = true;
    scan.detector.detect(v).then(function (codigos) {
      scan.ocupado = false;
      var raw = elegirCodigo(codigos);
      if (raw) {
        if (raw === scan.ultimo) scan.repeticiones++; else { scan.ultimo = raw; scan.repeticiones = 1; }
        if (scan.repeticiones >= 2) { codigoLeido(raw); return; }
      }
      scan.timer = setTimeout(bucleEscaneo, 120);
    }).catch(function () { scan.ocupado = false; scan.timer = setTimeout(bucleEscaneo, 300); });
  }

  function interpretarEtiqueta(raw) {
    var s = String(raw || '').replace(/[\r\n\t]/g, '').toUpperCase();
    var compacto = s.replace(/\s+/g, '');
    if (/^\d{12,14}$/.test(compacto)) return { fabricante: true, compacto: compacto, candidatos: [], color: null };
    var candidatos = [];
    var talle = null, color = compacto.length >= 7 ? compacto.slice(-2) : null;
    if (s.length === 10) { // formato fijo de la etiqueta de Croma
      candidatos.push(s.slice(0, 5).trim());
      talle = s.slice(5, 8).trim() || null;
      color = s.slice(8, 10).trim() || null;
    }
    [s.trim().slice(0, 5).trim(), compacto.slice(0, 5), compacto.slice(0, 4)].forEach(function (c) {
      if (c && c.length >= 4 && candidatos.indexOf(c) < 0) candidatos.push(c);
    });
    return { fabricante: false, compacto: compacto, candidatos: candidatos, talle: talle, color: color };
  }

  function procesarCodigo(raw) {
    var it = interpretarEtiqueta(raw);
    if (it.fabricante) {
      return Promise.resolve({ ok: false, msg: 'El código ' + it.compacto + ' es del fabricante. Escaneá la etiqueta de Croma, la que tiene el precio.' });
    }
    var i = 0;
    function probar() {
      if (i >= it.candidatos.length) return { ok: false, msg: 'No encontramos un producto de Croma con el código ' + String(raw).trim() + '.' };
      var c = it.candidatos[i++];
      return pedir('/productos/' + encodeURIComponent(c)).then(function (p) {
        if (!p.variantes || !p.variantes.length) return probar();
        var norm = function (x) { return String(x || '').trim().toUpperCase(); };
        var colorOk = it.color && p.variantes.some(function (v) { return norm(v.color) === it.color; });
        var talleOk = it.talle && p.variantes.some(function (v) { return norm(v.talle) === it.talle; });
        return { ok: true, codigo: c, color: colorOk ? it.color : null, talle: talleOk ? it.talle : null, raw: String(raw).trim() };
      }).catch(function (err) {
        if (err.status === 404) return probar();
        return { ok: false, msg: 'No se pudo consultar el producto. Revisá la conexión.' };
      });
    }
    return Promise.resolve().then(probar);
  }

  function codigoLeido(raw) {
    detenerCamara();
    $('scan').classList.add('leyendo');
    if (navigator.vibrate) navigator.vibrate(60);
    scanMensaje('Leído: ' + String(raw).trim() + '. Buscando…');
    procesarCodigo(raw).then(function (r) {
      if (!scan.activo) return;
      if (!r.ok) { $('scan').classList.remove('leyendo'); scanMensaje(r.msg, true); return; }
      cerrarEscaner();
      estado.escaneo = { codigo: r.codigo, color: r.color, talle: r.talle, raw: r.raw };
      $('q').value = r.codigo;
      estado.q = r.codigo;
      $('btnLimpiar').hidden = false;
      estado.resultados = null;
      irADetalle(r.codigo);
    });
  }

  function leerFoto(archivo) {
    if (!archivo) return;
    scan.activo = true;
    detenerCamara();
    scanMensaje('Leyendo la foto…');
    obtenerDetector().then(function (d) {
      return createImageBitmap(archivo).then(function (bmp) { return d.detect(bmp); });
    }).then(function (codigos) {
      var raw = elegirCodigo(codigos);
      if (raw) codigoLeido(raw);
      else scanMensaje('No encontramos un código de barras en la foto. Probá más cerca, derecho y con buena luz.', true);
    }).catch(function () {
      scanMensaje('No se pudo leer la foto. Probá de nuevo.', true);
    });
  }

  // Al abrir el detalle de lo escaneado: si la etiqueta trae un color del producto, se abre la
  // vista por color con ese color marcado (o se avisa que de ese color no hay en los locales).
  function nombreColorCatalogo(codigo) {
    var cs = (estado.catalogo && estado.catalogo.colores) || [];
    for (var i = 0; i < cs.length; i++) if (cs[i].codigo === codigo) return cs[i].nombre;
    return null;
  }
  function aplicarEscaneo(codigo, filas) {
    var e = estado.escaneo;
    estado.escaneo = null;
    if (!e || e.codigo !== codigo) return;
    var norm = function (x) { return String(x || '').trim().toUpperCase(); };
    var info = { raw: e.raw, nombreColor: null, talle: e.talle || null, conStock: false, exacta: null };
    if (e.color) {
      var delColor = filas.filter(function (f) { return norm(f.color) === e.color; });
      info.nombreColor = (delColor[0] && (delColor[0].nombre_color || delColor[0].color)) || nombreColorCatalogo(e.color) || e.color;
      info.conStock = delColor.some(function (f) { return Number(f.cantidad_stock) > 0; });
      if (info.conStock) { estado.vistaDetalle = 'color'; estado.colorDetalle = delColor[0].nombre_color || delColor[0].color; }
      if (e.talle) {
        // Stock de la variante exacta de la etiqueta (color + talle) en cada local.
        info.exacta = [];
        estado.sucursales.forEach(function (s) {
          var n = delColor.filter(function (f) { return f.centro === s.centro && norm(f.talle) === e.talle; })
            .reduce(function (a, f) { return a + Math.max(0, Number(f.cantidad_stock) || 0); }, 0);
          if (n > 0) info.exacta.push({ nombre: partesSucursal(s.nombre).nombre, n: n });
        });
      }
    }
    estado.detalle.escaneo = info;
  }

  // ── Eventos ──────────────────────────────────────────────────────────────────
  function iniciar() {
    var q = $('q');
    q.addEventListener('input', function () {
      estado.q = q.value;
      $('btnLimpiar').hidden = !q.value;
      programarBusqueda(false);
    });
    $('formBuscar').addEventListener('submit', function (e) {
      e.preventDefault();
      estado.q = q.value;
      q.blur();
      programarBusqueda(true);
    });
    $('btnLimpiar').addEventListener('click', function () { ponerBusqueda(''); q.focus(); });
    $('btnVolver').addEventListener('click', function () {
      if (detalleDesdeLista) { detalleDesdeLista = false; history.back(); } else { history.pushState(null, '', '#/'); rutear(); }
    });
    $('brand').addEventListener('click', function (e) {
      e.preventDefault();
      CAMPOS.forEach(function (c) { estado.filtros[c.id] = []; });
      estado.conStock = false;
      renderChips();
      history.pushState(null, '', '#/');
      ponerBusqueda('');
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-cerrar-sheet]'), function (b) { b.addEventListener('click', cerrarSheet); });
    $('btnAplicar').addEventListener('click', aplicarSheet);
    $('btnLimpiarFiltros').addEventListener('click', function () {
      CAMPOS.forEach(function (c) { sheet.borrador[c.id].clear(); });
      sheet.busqueda = { marca: '', rubro: '', subrubro: '' };
      renderSheet();
    });
    $('sheetBuscar').addEventListener('input', function (e) { alEscribirEnSheet(e.target.value.trim()); });
    $('btnEscanear').addEventListener('click', abrirEscaner);
    $('btnCerrarScan').addEventListener('click', cerrarEscaner);
    $('btnReintentarScan').addEventListener('click', abrirEscaner);
    $('btnCambiarCamara').addEventListener('click', cambiarCamara);
    $('scan').addEventListener('click', enfocarEn);
    $('scanFoto').addEventListener('change', function (e) { leerFoto(e.target.files && e.target.files[0]); e.target.value = ''; });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!$('scan').hidden) cerrarEscaner(); else if (!$('sheet').hidden) cerrarSheet();
    });
    if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
      // Solo desarrollo: probar la interpretacion y la lectura sin camara.
      window.cromaStockDev = {
        interpretarEtiqueta: interpretarEtiqueta,
        procesarCodigo: procesarCodigo,
        codigoLeido: function (raw) { scan.activo = true; $('scan').hidden = false; codigoLeido(raw); },
        leerImagen: function (url) {
          return obtenerDetector().then(function (d) {
            return fetch(url).then(function (r) { return r.blob(); }).then(createImageBitmap).then(function (b) { return d.detect(b); });
          });
        },
      };
    }
    window.addEventListener('popstate', rutear);
    window.addEventListener('hashchange', rutear);

    renderChips();
    rutear();
    cargarCatalogo().catch(function () { /* se reintenta al abrir los filtros */ });

    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
  }

  iniciar();
})();
