#!/usr/bin/env node
// Ricarica Furba – aggiornamento automatico dei prezzi pubblicati su
//   https://ecio95.github.io/ricarica-furba/tariffs.json
// Gira ogni giorno con GitHub Actions (.github/workflows/ricarica-furba-prezzi.yml);
// l'app Ricarica Furba scarica il file da sola ogni 12 ore.
//
// Regole:
// - legge solo pagine e documenti pubblici dei siti ufficiali degli operatori;
// - se una pagina cambia formato il lettore si ferma e il prezzo resta quello di prima:
//   non scrive mai valori dubbi (ogni prezzo passa un controllo di plausibilità);
// - "updated" (e il contatore "rev") cambiano solo quando cambia davvero un prezzo, così
//   l'app scarica il file solo quando serve;
// - status.json registra ogni giorno l'esito del controllo (così si vede che è girato, e il
//   repository resta attivo: GitHub sospende le attività pianificate dei repository fermi da 60 giorni).
//
// Prove senza rete: RF_TARIFFS=<file> RF_STATUS=<file> RF_ENEL_HTML=<pagina salvata> RF_ENEL_PDF=<pdf salvato>
//   RF_IONITY_HTML=<pagina salvata> node ricarica-furba-prezzi.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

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

const pageCache = new Map();
function getText(url, localEnv) {
  const k = url + '|' + (localEnv || '');
  if (!pageCache.has(k)) pageCache.set(k, fetchText(url, localEnv));
  return pageCache.get(k);
}

async function fetchText(url, localEnv) {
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

// ---------------------------------------------------------------- Enel On Your Way sulle colonnine di altri operatori
// La pagina tariffe di Enel rimanda a un PDF con la tabella "Tariffe Italia – Pay Per Use" per operatore
// (prezzo pagando con l'app Enel On Your Way alle colonnine di A2A, Plenitude, Free To X, Ionity…).
// Aggiorna le offerte con a = 'enel' di ogni operatore. Serve pdftotext (poppler-utils).
const MONTHS = { gennaio: 1, febbraio: 2, marzo: 3, aprile: 4, maggio: 5, giugno: 6, luglio: 7, agosto: 8, settembre: 9, ottobre: 10, novembre: 11, dicembre: 12 };
const ROAMING_ALIAS = { free2x: 'freetox' };
const normName = s => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

function findEnelPdf(html) {
  const links = [...String(html).matchAll(/href="([^"]*tariffe-abbonamenti\/[^"]*\.pdf)"/gi)]
    .map(m => m[1]).filter(u => /piani|tariff/i.test(u.split('/').pop()));
  return links.length ? new URL(links[0], 'https://www.enel.it').href : null;
}

async function getPdfText(url, localEnv) {
  let file = localEnv && process.env[localEnv];
  if (!file) {
    if (process.env.RF_ENEL_HTML) throw new Error('PDF non disponibile nella prova senza rete');
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error('PDF: HTTP ' + r.status);
    file = path.join(os.tmpdir(), 'rf-enel-' + process.pid + '.pdf');
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  return execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', maxBuffer: 50e6 });
}

function parseEnelRoaming(text) {
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9 .&'’-]{0,38}?)\s{2,}(\d,\d{2}) €\/kWh\s+(\d,\d{2}) €\/kWh\s+(\d,\d{2}) €\/kWh\s*$/.exec(line);
    if (!m) continue;
    const r = { name: m[1].trim(), ac: num(m[2]), dc: num(m[3]), hpc: num(m[4]) };
    if ([r.ac, r.dc, r.hpc].every(v => v > 0.2 && v < 2.5)) rows.push(r);
  }
  const d = /aggiornati al (\d{1,2}) ([a-zà]+) (\d{4})/i.exec(String(text));
  const mo = d && MONTHS[d[2].toLowerCase()];
  return { rows, date: mo ? d[3] + '-' + String(mo).padStart(2, '0') + '-' + d[1].padStart(2, '0') : null };
}

function applyEnelRoaming(t, rows) {
  let changed = false;
  const unknown = [];
  for (const r of rows) {
    const n = normName(r.name);
    const op = t.operators.find(o => o.key === (ROAMING_ALIAS[n] || n));
    if (!op) { unknown.push(r.name); continue; }
    if (op.key === 'enelx' || op.key === 'ewiva') continue; // rete Enel: prezzi dal lettore della pagina
    op.offers = op.offers || {};
    for (const kind of ['ac', 'dc', 'hpc']) {
      if (op[kind] == null) continue; // la rete non ha colonnine di questo tipo
      const list = op.offers[kind] = op.offers[kind] || [];
      const o = list.find(x => x.a === 'enel');
      if (o) { if (o.p !== r[kind]) { o.p = r[kind]; changed = true; } }
      else { list.push({ a: 'enel', p: r[kind] }); changed = true; }
    }
  }
  return { changed, unknown };
}

// ---------------------------------------------------------------- IONITY
// La home italiana di ionity.eu contiene, per ogni paese, una scheda con i prezzi scritti in
// attributi (<div go-kwh-price="parent">0.80 €/kWh</div>, ...): leggo quella dell'Italia.
const IONITY_URL = 'https://www.ionity.eu/it';

function parseIonity(html) {
  const s = String(html || '');
  let i = -1;
  for (const m of s.matchAll(/>\s*Italia\s*<\/div>/g)) {
    if (/="parent"/.test(s.slice(m.index, m.index + 400))) { i = m.index; break; }
  }
  if (i < 0) return null;
  const next = s.indexOf('w-dyn-item', i + 10);
  const block = s.slice(i, next > i ? next : i + 8000);
  const v = {};
  for (const m of block.matchAll(/<div\s+([a-z-]+)="parent"[^>]*>\s*([^<]*?)\s*<\/div>/g)) if (!(m[1] in v)) v[m[1]] = m[2];
  const kwh = k => { const m = /(\d+[.,]\d+)\s*€\s*\/\s*kWh/.exec(v[k] || ''); return m ? num(m[1]) : null; };
  const eur = k => { const m = /€\s*(\d+(?:[.,]\d+)?)/.exec(v[k] || ''); return m ? num(m[1]) : null; };
  const out = {
    go: kwh('go-kwh-price'),
    direct: kwh('direct-kwh-price'),
    power: ['power-kwh-price', 'power-annual-kwh-price', 'power-monthly-kwh-price'].map(kwh).filter(x => x > 0),
    motion: ['motion-kwh-price', 'motion-annual-kwh-price', 'motion-monthly-kwh-price'].map(kwh).filter(x => x > 0),
    powerMonth: eur('power-monthly-price'),
    powerYear: eur('power-annual-discount-price') || eur('power-annual-price'),
    motionMonth: eur('motion-monthly-price'),
    motionYear: eur('motion-annual-discount-price') || eur('motion-annual-price'),
    idle: plainText(v['blocking-fee-text'] || '').trim(),
  };
  const ok = x => x > 0.2 && x < 1.8;
  const fee = x => x > 0 && x < 300;
  if (!ok(out.go) || !ok(out.direct) || !out.power.length || !out.power.every(ok) || !out.motion.length || !out.motion.every(ok)) return null;
  if (![out.powerMonth, out.powerYear, out.motionMonth, out.motionYear].every(fee)) return null;
  // tariffa di sosta: "da 0,10 EUR/min dopo i primi 60 minuti ... tra le 6:00 e le 22:00; massimo 50 EUR"
  const per = /(\d+[.,]\d+)\s*(?:EUR|€)\s*\/\s*min/i.exec(out.idle), after = /dopo i primi\s+(\d+)\s+minuti/i.exec(out.idle);
  if (per && after) {
    const win = /tra le\s+(\d{1,2})[:.]\d{2}\s+e le\s+(\d{1,2})[:.]\d{2}/i.exec(out.idle), max = /massimo\s+(\d+(?:[.,]\d+)?)\s*(?:EUR|€)/i.exec(out.idle);
    out.idleFee = { perMin: num(per[1]), after: +after[1] };
    if (win) { out.idleFee.from = +win[1]; out.idleFee.to = +win[2]; }
    if (max) out.idleFee.max = num(max[1]);
    if (!(out.idleFee.perMin > 0 && out.idleFee.perMin < 2 && out.idleFee.after >= 0 && out.idleFee.after < 600)) delete out.idleFee;
  }
  return out;
}

function applyIonity(t, x) {
  const op = t.operators.find(o => o.key === 'ionity');
  if (!op) return false;
  let changed = false;
  // prezzo di riferimento: con l'app IONITY senza abbonamento (come per gli altri operatori)
  changed = put(op, 'hpc', x.go) || changed;
  changed = put(op, 'dc', x.go) || changed;
  changed = put(op, 'own', Object.assign({}, op.own, { hpc: [x.go, x.direct] })) || changed;
  const subs = 'IONITY senza abbonamento: ' + euro(x.go) + ' €/kWh con l\'app, ' + euro(x.direct) + ' €/kWh pagando con la carta alla colonnina. ' +
    'Abbonamenti: Power da ' + euro(Math.min(...x.power)) + ' €/kWh (' + euro(x.powerMonth) + ' €/mese o ' + euro(x.powerYear) + ' €/anno), ' +
    'Motion da ' + euro(Math.min(...x.motion)) + ' €/kWh (' + euro(x.motionMonth) + ' €/mese o ' + euro(x.motionYear) + ' €/anno).';
  changed = put(op, 'subs', subs) || changed;
  if (x.idleFee) changed = put(op, 'idleFee', x.idleFee) || changed;
  // abbonamenti nel confronto delle tariffe (prezzo al kWh più basso, canone mensile)
  for (const [key, list, fee] of [['ionity_power', x.power, x.powerMonth], ['ionity_motion', x.motion, x.motionMonth]]) {
    const plan = (t.plans || []).find(p => p.key === key);
    if (!plan || !list.length || !(fee > 0)) continue;
    const kwh = Math.min(...list);
    changed = put(plan, 'fee', fee) || changed;
    changed = put(plan, 'prices', Object.assign({}, plan.prices, { hpc: kwh })) || changed;
    changed = put(plan, 'name', 'IONITY – abbonamento ' + euro(fee) + ' €') || changed;
    changed = put(plan, 'desc', euro(kwh) + ' €/kWh sulle colonnine IONITY.') || changed;
  }
  if (Array.isArray(t.sources) && !t.sources.some(l => /ionity\.eu/i.test(l))) {
    t.sources.push('IONITY – prezzi per l\'Italia dal sito ionity.eu, controllati ogni giorno (app, pagamento con carta, abbonamenti e tariffa di sosta)');
    changed = true;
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
  {
    key: 'enel_altri',
    label: 'Enel On Your Way sulle colonnine di altri operatori (PDF)',
    async run(t) {
      const pdf = findEnelPdf(await getText(ENEL_URL, 'RF_ENEL_HTML'));
      if (!pdf) throw new Error('link al PDF delle tariffe non trovato nella pagina Enel');
      const { rows, date } = parseEnelRoaming(await getPdfText(pdf, 'RF_ENEL_PDF'));
      if (rows.length < 10) throw new Error('tabella degli operatori non trovata nel PDF');
      const { changed, unknown } = applyEnelRoaming(t, rows);
      console.log('  ' + rows.length + ' operatori nel PDF' + (date ? ' (dati del ' + date + ')' : '') + (unknown.length ? '; non presenti nel file: ' + unknown.join(', ') : ''));
      return { changed, date };
    },
  },
  {
    key: 'ionity',
    label: 'IONITY (prezzi per l\'Italia dal sito ionity.eu)',
    async run(t) {
      const x = parseIonity(await getText(IONITY_URL, 'RF_IONITY_HTML'));
      if (!x) throw new Error('formato della pagina cambiato, prezzi lasciati invariati');
      console.log('  app ' + euro(x.go) + ', carta ' + euro(x.direct) + ', Power da ' + euro(Math.min(...x.power)) + ', Motion da ' + euro(Math.min(...x.motion)) + ' €/kWh' + (x.idleFee ? '; sosta ' + euro(x.idleFee.perMin) + ' €/min dopo ' + x.idleFee.after + ' min' : ''));
      return applyIonity(t, x);
    },
  },
];

// ---------------------------------------------------------------- promozioni e codici sconto
// promos.json = promos-curated.json (scritte a mano, con fonte e scadenza) + codici letti dal sito Electra.
// Le scadute spariscono da sole; il file cambia (con "updated" e "rev") solo se cambia l'elenco.
const PROMOS = process.env.RF_PROMOS || path.join(path.dirname(FILE), 'promos.json');
const CURATED = process.env.RF_PROMOS_CURATED || path.join(path.dirname(FILE), 'promos-curated.json');
const ELECTRA_PROMO_URL = 'https://www.go-electra.com/it/promo-codes/';
const CODE_RX = /^[A-Z0-9]{3,16}$/;

/** testo della pagina riga per riga (ogni tag va a capo) */
function textLines(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '\n').replace(/<style[\s\S]*?<\/style>/gi, '\n')
    .replace(/<[^>]+>/g, '\n').replace(/&nbsp;|&#160;/g, ' ').replace(/&#x27;|&#39;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&')
    .split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** "fino al 31 dicembre" -> AAAA-MM-GG (anno in corso, o il prossimo se la data è passata da più di 2 mesi) */
function untilDate(txt, day) {
  const m = /fino al?l?'?\s*(\d{1,2})\s+([a-zà]+)(?:\s+(\d{4}))?/i.exec(txt || '');
  if (!m || !MONTHS[m[2].toLowerCase()]) return null;
  const md = '-' + String(MONTHS[m[2].toLowerCase()]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
  if (m[3]) return m[3] + md;
  // senza anno: la data più vicina a oggi (il 1° gennaio «fino al 31 dicembre» è ieri, non tra un anno;
  // a dicembre «fino al 15 gennaio» è il mese dopo); a pari distanza vince quella futura
  const y = Number(day.slice(0, 4)), t = Date.parse(day);
  let best = null;
  for (const yy of [y - 1, y, y + 1]) {
    const iso = yy + md, d = Date.parse(iso) - t;
    if (isNaN(d)) continue;
    if (!best || Math.abs(d) < Math.abs(best.d) || (Math.abs(d) === Math.abs(best.d) && d > 0)) best = { iso, d };
  }
  return best ? best.iso : null;
}

/** codici dalla pagina Electra: elenco "Codici promozionali attuali" e l'offerta in evidenza in cima */
function parseElectraPromos(html, day) {
  const L = textLines(html);
  const codes = [];
  const i0 = L.findIndex(l => /^Codici promozionali attuali$/i.test(l));
  if (i0 >= 0) {
    for (let i = i0 + 1; i < L.length - 1 && !/^Domande frequenti$/i.test(L[i]); i++) {
      if (CODE_RX.test(L[i]) && !CODE_RX.test(L[i + 1]) && L[i + 1].length >= 10 && L[i + 1].length <= 240) {
        codes.push({ code: L[i], desc: L[i + 1] });
        i++;
      }
    }
  }
  let banner = null;
  for (let i = 0; i < Math.min(L.length - 1, 40); i++) {
    if (/con il codice$/i.test(L[i]) && CODE_RX.test(L[i + 1])) {
      const tail = L[i + 2] || '';
      banner = { title: L[i].replace(/\s*con il codice$/i, ''), code: L[i + 1], to: /fino al/i.test(tail) ? untilDate(tail, day) : null };
      break;
    }
  }
  return { codes, banner };
}

function electraPromos(x) {
  const first = s => (String(s).match(/^[^.!?]+[.!?]?/) || [String(s)])[0].trim();
  const list = [];
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  if (x.banner) {
    list.push({ id: 'electra-' + x.banner.code.toLowerCase(), op: 'Electra', kind: 'codice', title: cap(x.banner.title), code: x.banner.code,
      text: "Si usa nell'app Electra (non con tessere o app di altri). L'abbonamento Electra+ fa pagare meno al kWh alle stazioni Electra.",
      to: x.banner.to || undefined, url: ELECTRA_PROMO_URL, src: 'sito Electra' });
  }
  for (const c of x.codes) {
    if (list.some(p => p.code === c.code)) continue;
    const t = first(c.desc);
    const rest = c.desc.slice(t.length).trim();
    list.push({ id: 'electra-' + c.code.toLowerCase(), op: 'Electra', kind: 'codice', title: t.replace(/[.!]$/, ''), code: c.code,
      text: (rest ? rest + ' ' : '') + (/app Electra/i.test(rest) ? 'Non vale con tessere o app di altri.' : "Solo nell'app Electra, non con tessere o app di altri."),
      url: ELECTRA_PROMO_URL, src: 'sito Electra, codici promozionali' });
  }
  return list;
}

function validatePromo(p) {
  if (!p.id || !p.title || p.title.length > 140) throw new Error('promozione senza titolo o troppo lunga: ' + (p.id || '?'));
  if (!/^https:\/\//.test(p.url || '')) throw new Error('promozione senza link: ' + p.id);
  if (p.code && !CODE_RX.test(p.code)) throw new Error('codice strano: ' + p.code);
  if (p.to && !/^\d{4}-\d{2}-\d{2}$/.test(p.to)) throw new Error('scadenza strana: ' + p.id);
  if (!['codice', 'offerta', 'incentivo'].includes(p.kind)) throw new Error('tipo strano: ' + p.id);
}

/** aggiorna promos.json; ritorna 'aggiornato' o 'ok' (se la pagina Electra non risponde tiene i codici di prima) */
async function updatePromos(day) {
  const old = fs.existsSync(PROMOS) ? JSON.parse(fs.readFileSync(PROMOS, 'utf8')) : { schema: 1, updated: '', rev: 0, promos: [] };
  const curated = fs.existsSync(CURATED) ? JSON.parse(fs.readFileSync(CURATED, 'utf8')) : [];
  let electra, err = null;
  try {
    const x = parseElectraPromos(await getText(ELECTRA_PROMO_URL, 'RF_ELECTRA_HTML'), day);
    if (!x.codes.length && !x.banner) throw new Error('codici non trovati nella pagina Electra (formato cambiato?)');
    electra = electraPromos(x);
    console.log('  Electra: ' + electra.map(p => p.code + (p.to ? ' fino al ' + p.to : '')).join(', '));
  } catch (e) {
    err = e;
    electra = (old.promos || []).filter(p => String(p.id).startsWith('electra-'));
  }
  const byId = new Map();
  for (const p of [...curated, ...electra]) if (!byId.has(p.id)) byId.set(p.id, Object.assign({}, p));
  const since = new Map((old.promos || []).map(p => [p.id, p.since]));
  const promos = [...byId.values()]
    .filter(p => !p.to || p.to >= day)
    .map(p => { p.since = p.since || since.get(p.id) || day; validatePromo(p); return p; })
    .sort((a, b) => (a.to || '9999').localeCompare(b.to || '9999') || a.id.localeCompare(b.id));
  const changed = !same(promos, old.promos || []);
  if (changed) {
    const rev = old.updated === day ? (old.rev || 0) + 1 : 1;
    fs.writeFileSync(PROMOS, JSON.stringify({ schema: 1, updated: day, rev, note: 'Promozioni, codici sconto e incentivi per la ricarica (Ricarica Furba). Solo da siti ufficiali o comunicati: controllare sempre le condizioni.', promos }, null, 1) + '\n');
  }
  if (err) throw new Error((err.message || String(err)) + (changed ? ' (elenco comunque aggiornato)' : ''));
  return changed ? 'aggiornato' : 'ok';
}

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
      if (op.idleFee && !(op.idleFee.perMin > 0 && op.idleFee.perMin < 2)) throw new Error('tariffa di sosta strana: ' + op.key);
      for (const o of (op.offers && op.offers[k]) || []) {
        if (!(typeof o.p === 'number' && o.p > 0.1 && o.p < 2.5)) throw new Error('offerta strana: ' + op.key + ' ' + k + ' ' + o.a + ' = ' + o.p);
      }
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
      const res = await r.run(t);
      const changed = res && typeof res === 'object' ? res.changed : !!res;
      sources[r.key] = changed ? 'aggiornato' : 'ok';
      if (changed) t.pricesFrom = Object.assign({}, t.pricesFrom, { [r.key]: (res && res.date) || day });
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

  try {
    sources.promozioni = await updatePromos(day);
  } catch (e) {
    sources.promozioni = 'errore: ' + (e && e.message ? e.message : String(e));
  }
  console.log('Promozioni e codici sconto: ' + sources.promozioni);

  // scritto ogni giorno: fa vedere che il controllo è girato e tiene attivo il repository
  fs.writeFileSync(STATUS, JSON.stringify({ checked: day, updated: t.updated, sources }, null, 1) + '\n');
  console.log(pricesChanged ? 'Prezzi cambiati: tariffs.json aggiornato al ' + day : 'Nessun prezzo cambiato');
}

main().catch(e => { console.error('Errore: ' + (e && e.message ? e.message : e)); process.exit(1); });
