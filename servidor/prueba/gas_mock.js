'use strict';
/* Simula lo mínimo de Google Apps Script para ejecutar servidor/Code.gs sin Google (pruebas). */
const vm = require('vm'), fs = require('fs'), path = require('path'), crypto = require('crypto');

function crear() {
  const estado = { desfase: 0, logs: [], violaciones: [], ids: 0, libros: {} };
  const ahoraMs = () => Date.now() + estado.desfase * 1000;

  class Rango {
    constructor(h, r, c, nr, nc) { Object.assign(this, { h, r, c, nr, nc }); }
    getValues() { const o = []; for (let i = 0; i < this.nr; i++) { const f = []; for (let j = 0; j < this.nc; j++) f.push(this.h.celda(this.r + i, this.c + j)); o.push(f); } return o; }
    setValues(v) { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.h.poner(this.r + i, this.c + j, v[i][j]); return this; }
    setValue(x) { this.h.poner(this.r, this.c, x); return this; }
    setNumberFormat(f) { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.h.fmt[(this.r + i) + ',' + (this.c + j)] = f; return this; }
  }
  class Hoja {
    constructor(libro, nombre) { this.libro = libro; this.nombre = nombre; this.filas = []; this.oculta = false; this.fmt = {}; }
    getName() { return this.nombre; }
    celda(r, c) { const f = this.filas[r - 1]; const v = f ? f[c - 1] : undefined; return v === undefined ? '' : v; }
    poner(r, c, x) {
      while (this.filas.length < r) this.filas.push([]);
      const f = this.filas[r - 1]; while (f.length < c) f.push('');
      if (typeof x === 'string' && /^[=+\-@]/.test(x) && this.fmt[r + ',' + c] !== '@' && this.nombre !== 'Hoja 1') estado.violaciones.push(this.libro.nombre + '/' + this.nombre + '!' + r + ',' + c + ' ' + x);
      f[c - 1] = x;
    }
    getRange(r, c, nr, nc) { return new Rango(this, r, c, nr || 1, nc || 1); }
    getDataRange() { const nc = Math.max(1, ...this.filas.map((f) => f.length)); return new Rango(this, 1, 1, Math.max(1, this.filas.length), nc); }
    getLastRow() { return this.filas.length; }
    appendRow(v) { this.filas.push(v.slice()); return this; }
    deleteRow(n) { this.filas.splice(n - 1, 1); }
    setFrozenRows() {}
    protect() { const o = { setDescription() { return o; }, setWarningOnly() { return o; } }; return o; }
    isSheetHidden() { return this.oculta; }
    hideSheet() { if (this.libro.hojas.filter((h) => !h.oculta).length <= 1) throw new Error('No se puede ocultar la última hoja'); this.oculta = true; }
    showSheet() { this.oculta = false; }
  }
  class Libro {
    constructor(nombre) { this.nombre = nombre; this.id = 'ID' + (++estado.ids); this.hojas = [new Hoja(this, 'Hoja 1')]; estado.libros[this.id] = this; }
    getId() { return this.id; }
    getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id; }
    getSheetByName(n) { return this.hojas.find((h) => h.nombre === n) || null; }
    getSheets() { return this.hojas.slice(); }
    insertSheet(n) { const h = new Hoja(this, n); this.hojas.push(h); return h; }
    deleteSheet(h) { this.hojas = this.hojas.filter((x) => x !== h); }
  }
  const baseLibro = new Libro('Base');
  const cache = new Map(); const props = {};
  const sandbox = {
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => baseLibro, create: (n) => new Libro(n), openById: (id) => { if (!estado.libros[id]) throw new Error('no existe'); return estado.libros[id]; } },
    CacheService: { getScriptCache: () => ({
      get: (k) => { const e = cache.get(k); if (!e) return null; if (e.exp < ahoraMs()) { cache.delete(k); return null; } return e.v; },
      put: (k, v, s) => cache.set(k, { v: String(v), exp: ahoraMs() + (s || 600) * 1000 }),
      remove: (k) => cache.delete(k) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ s, setMimeType() { return this; } }) },
    DriveApp: { getFileById: () => ({ getParents: () => ({ hasNext: () => false }), moveTo() {} }) },
    Logger: { log: (m) => estado.logs.push(String(m)) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(String(s)).digest()).map((b) => (b > 127 ? b - 256 : b)),
      getUuid: () => crypto.randomUUID(),
      formatDate: (d, tz, f) => { const p = new Date(d.getTime() + estado.desfase * 1000).toLocaleString('sv-SE', { timeZone: tz }); return f === 'yyyy-MM-dd' ? p.slice(0, 10) : p; },
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });
  const call = (o) => JSON.parse(vm.runInContext('doPost', ctx)({ postData: { contents: typeof o === 'string' ? o : JSON.stringify(o) } }).s);
  const run = (cod) => vm.runInContext(cod, ctx);
  return { call, run, estado, base: baseLibro, avanzar: (s) => { estado.desfase += s; } };
}
module.exports = { crear };
