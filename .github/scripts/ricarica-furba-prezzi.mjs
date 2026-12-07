#!/usr/bin/env node
// Ricarica Furba – aggiornamento automatico dei prezzi pubblicati su
//   https://ecio95.github.io/ricarica-furba/tariffs.json
// Gira ogni giorno con GitHub Actions (.github/workflows/ricarica-furba-prezzi.yml);
// l'app Ricarica Furba scarica il file da sola ogni 12 ore.
//
// Regole:
// - legge solo pagine pubbliche dei siti ufficiali degli operatori;
// - se una pagina cambia formato il lettore si ferma e il prezzo resta quello di prima:
//   non scrive mai valori dubbi (ogni prezzo passa un controllo di plausibilità);
// - "updated" (e il contatore "rev") cambiano solo quando cambia davvero un prezzo, così
//   l'app scarica il file solo quando serve;
// - status.json registra l'esito di ogni controllo (riscritto quando cambia qualcosa
//   o almeno una volta a settimana, così il repository resta attivo e GitHub non
//   sospende l'attività pianificata).
//
// Prove senza rete: RF_TARIFFS=<file> RF_STATUS=<file> RF_ENEL_HTML=<pagina salvata> node ricarica-furba-prezzi.mjs

import fs from 'node:fs';
import path from 'node:path';

const FILE = process.env.RF_TARIFFS || path.join(process.cwd(), 'ricarica-furba', 'tariffs.json');
const STATUS = process.env.RF_STATUS || path.join(path.dirname(FILE), 'status.json');
const UA = 'Mozilla/5.0 (Linux; Android 15) RicaricaFurba-prezzi/1.0 (+https://ecio95.github.io/ricarica-furba/)';

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(new Date());
const num = s => parseFloat(String(s).replace(',', '.'));
const euro = (v, dec) => (dec === 0 && Number.isInteger(v) ? String(v) : v.toFixed(dec || 2)).replace('.', ',');
// confronto che non dipende dall'ordine delle chiavi
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
  : (v && typeof v === 'object') ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'
  : JSON.stringify(v);
const same = (a, b) => canon(a) === canon(b);

async function getText(url, localEnv) {
  if (localEnv && process.env[localEnv]) return fs.readFileSync(process.env[localEnv], 'utf8');
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept': 'text/html', 'Accept-Language': 'it-IT,it;q=0.9' },
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

function plainText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&gt;/g, '>').replace(/&lt;/g, '<')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
}

/** assegna solo se diverso; ritorna true se ha cambiato qualcosa */
function put(obj, key, val) {
  if (same(obj[key], val)) return false;
  obj[key] = val;
  return true;
}

// ---------------------------------------------------------------- Enel On Your Way
// Stessi prezzi sulle colonnine Enel X Way ed Ewiva. Stessa logica di RF.prices.parseEnel nell'app.
const ENEL_URL = 'https://www.enel.it/it-it/mobilita-elettrica/tariffe-abbonamenti';

function parseEnel(html) {
  const t = plainText(html);
  const block = /Ricarica quick[\s\S]{0,160}?(\d,\d{2}) (\d,\d{2}) €\/kWh[\s\S]{0,60}?Ricarica fast[\s\S]{0,160}?(\d,\d{2}) (\d,\d{2}) €\/kWh[\s\S]{0,60}?Ricarica ultra fast[\s\S]{0,160}?(\d,\d{2}) (\d,\d{2}) €\/kWh/g;
  const titles = [['explorer', /PlugAndGo Explorer/g], ['super', /PlugAndGo Super/g], ['basic', /Pay Per Use Basic/g]];
  const out = {};
  let m;
  while ((m = block.exec(t))) {
    const before = t.slice(Math.max(0, m.index - 700), m.index);
    let best = null, bestAt = -1;
    for (const [key, re] of titles) {
      re.lastIndex = 0;
      let x;
      while ((x = re.exec(before))) {
        const pre = before.slice(Math.max(0, x.index - 12), x.index);
        if (/della\s*$|tariffa\s*$/i.test(pre)) continue; // citato nella descrizione di un altro piano
        if (x.index > bestAt) { bestAt = x.index; best = key; }
      }
    }
    const v = m.slice(1).map(num);
    if (best && !out[best]) {
      const fee = /(\d+(?:,\d{1,2})?) €\/mese/.exec(before.slice(bestAt));
      out[best] = { ac: [v[0], v[1]], dc: [v[2], v[3]], hpc: [v[4], v[5]], fee: fee ? num(fee[1]) : null };
    }
  }
  const ok = p => p && ['ac', 'dc', 'hpc'].every(k => p[k].every(x => x > 0.2 && x < 1.8));
  if (!ok(out.basic)) return null;
  for (const k of ['super', 'explorer']) if (out[k] && !ok(out[k])) delete out[k];
  return out;
}

function applyEnel(t, e) {
  const b = e.basic;
  let changed = false;
  for (const op of t.operators) {
    if (op.key !== 'enelx' && op.key !== 'ewiva') continue;
    changed = put(op, 'ac', b.ac[0]) || changed;
    changed = put(op, 'dc', b.dc[0]) || changed;
    changed = put(op, 'hpc', b.hpc[0]) || changed;
    changed = put(op, 'own', Object.assign({}, op.own, { ac: [b.ac[0]], dc: [b.dc[0]], hpc: [b.hpc[0]] })) || changed;
    const night = Object.assign({}, op.night || { label: '20:00–06:59', from: 20, to: 7 }, { ac: b.ac[1], dc: b.dc[1], hpc: b.hpc[1] });
    changed = put(op, 'night', night) || changed;
  }
  for (const pl of t.plans || []) {
    const src = pl.key === 'enel_super' ? e.super : pl.key === 'enel_explorer' ? e.explorer : null;
    if (!src) continue;
    const discount = Math.round((b.ac[0] - src.ac[0]) * 100) / 100;
    if (discount > 0 && discount < 0.5) changed = put(pl, 'discount', discount) || changed;
    if (src.fee > 0 && src.fee < 60) changed = put(pl, 'fee', src.fee) || changed;
    const desc = euro(pl.fee, 0) + ' €/mese: −' + euro(pl.discount, 2) + ' €/kWh sulle colonnine Enel ed Ewiva e prenotazioni illimitate.';
    changed = put(pl, 'desc', desc) || changed;
  }
  return changed;
}

// ---------------------------------------------------------------- elenco dei lettori
// Per aggiungere un operatore: un oggetto { key, label, run(t) } che legge una pagina
// pubblica, controlla che i valori siano plausibili e ritorna true se ha cambiato prezzi.
// key è anche la voce di pricesFrom (data dell'ultimo cambio) mostrata dall'app.
const READERS = [
  {
    key: 'enel',
    label: 'Enel On Your Way (Enel X Way, Ewiva)',
    async run(t) {
      const e = parseEnel(await getText(ENEL_URL, 'RF_ENEL_HTML'));
      if (!e) throw new Error('formato della pagina cambiato, prezzi lasciati invariati');
      return applyEnel(t, e);
    },
  },
];

// ---------------------------------------------------------------- controlli finali
function validate(t) {
  if (t.schema !== 2) throw new Error('schema diverso da 2');
  if (!Array.isArray(t.operators) || t.operators.length <= 5) throw new Error('troppi pochi operatori');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t.updated || '')) throw new Error('data "updated" non valida');
  if (!t.apps) throw new Error('manca l\'elenco delle app');
  for (const op of t.operators) {
    for (const k of ['ac', 'dc', 'hpc']) {
      const v = op[k];
      if (v != null && !(typeof v === 'number' && v > 0.1 && v < 2)) throw new Error('prezzo strano: ' + op.key + ' ' + k + ' = ' + v);
    }
  }
}

async function main() {
  const raw = fs.readFileSync(FILE, 'utf8');
  const t = JSON.parse(raw);
  const before = JSON.stringify(t);
  const day = today();
  const sources = {};
  for (const r of READERS) {
    try {
      const changed = await r.run(t);
      sources[r.key] = changed ? 'aggiornato' : 'ok';
      if (changed) t.pricesFrom = Object.assign({}, t.pricesFrom, { [r.key]: day });
      console.log(r.label + ': ' + sources[r.key]);
    } catch (e) {
      sources[r.key] = 'errore: ' + (e && e.message ? e.message : String(e));
      console.log(r.label + ': ' + sources[r.key]);
    }
  }
  const pricesChanged = !same(t, JSON.parse(before));
  // rev distingue due aggiornamenti fatti nello stesso giorno (l'app 1.0.6+ lo confronta a parità di data)
  if (pricesChanged) { t.updated = day; t.rev = (t.rev || 0) + 1; }
  validate(t);
  if (pricesChanged) fs.writeFileSync(FILE, JSON.stringify(t, null, 1) + '\n');

  let old = null;
  try { old = JSON.parse(fs.readFileSync(STATUS, 'utf8')); } catch (e) { /* primo giro */ }
  const status = { checked: day, updated: t.updated, sources };
  const stale = !old || !old.checked || (Date.parse(day) - Date.parse(old.checked)) >= 7 * 864e5;
  if (pricesChanged || stale || !same(old.sources, sources) || old.updated !== t.updated) {
    fs.writeFileSync(STATUS, JSON.stringify(status, null, 1) + '\n');
  }
  console.log(pricesChanged ? 'Prezzi cambiati: tariffs.json aggiornato al ' + day : 'Nessun prezzo cambiato');
}

main().catch(e => { console.error('Errore: ' + (e && e.message ? e.message : e)); process.exit(1); });
