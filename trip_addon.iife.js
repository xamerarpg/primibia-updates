/* Primibia - pestaña Viaje (experimental). Generado por build_addon.cjs: no editar. */
(function(window){
'use strict';
const defs = {
"./core.cjs": function(module, exports, require) {
'use strict';
// Pure planning rules for the depot trip. No game I/O here.
class TripPlanner {
  constructor(config = {}) {
    this.configure(config);
    this.reset();
  }
  configure(config = {}) {
    const num = (v, min, fallback) => Number.isFinite(Number(v)) ? Math.max(min, Number(v)) : fallback;
    this.auto = config.auto === true;
    this.goldThreshold = num(config.autoOro, 0, 0);
    this.capacityThreshold = num(config.autoCap, 0, 0);
    this.capHoldMs = num(config.capHoldMs, 0, 20000);
    this.cooldownMs = num(config.cooldownMs, 0, 120000);
    this.calmSamplesRequired = Math.max(1, Math.trunc(num(config.calmSamplesRequired, 1, 3)));
    this.sampleMs = num(config.sampleMs, 1, 2000);
  }
  reset() {
    this.lowSince = null;
    this.calm = 0;
    this.lastCompleted = null;
    this.lastSample = null;
  }
  complete(now) { this.lastCompleted = now; this.lowSince = null; this.lastSample = null; this.calm = 0; }
  // Returns {action:'none'|'start', reason, ...}. now is milliseconds.
  sample({ now, gold, capacity, hostiles = 0, dropPending = false, busy = false, routesReady = true }) {
    if (!Number.isFinite(now) || now < 0) throw new TypeError('now inválido');
    if (busy || !this.auto || !routesReady) { this.lowSince = null; this.calm = 0; return { action: 'none', reason: busy ? 'busy' : !this.auto ? 'disabled' : 'routes-missing' }; }
    if (this.lastCompleted !== null && now - this.lastCompleted < this.cooldownMs) { this.calm = 0; return { action: 'none', reason: 'cooldown', waitMs: this.cooldownMs - (now - this.lastCompleted) }; }
    const g = Number.isFinite(Number(gold)) ? Number(gold) : 0;
    const c = capacity == null || !Number.isFinite(Number(capacity)) ? null : Number(capacity);
    const byGold = this.goldThreshold > 0 && g >= this.goldThreshold;
    let capLow = this.capacityThreshold > 0 && c !== null && c <= this.capacityThreshold;
    if (capLow) { if (this.lowSince === null) this.lowSince = now; } else { this.lowSince = null; }
    // Loot/drop puede hacer bajar la capacidad momentáneamente. No cuenta.
    if (capLow && dropPending) this.lowSince = now;
    const held = capLow && !dropPending && this.lowSince !== null && now - this.lowSince >= this.capHoldMs;
    if (!byGold && !held) { this.calm = 0; return { action: 'none', reason: capLow ? (dropPending ? 'drop-pending' : 'cap-confirming') : 'threshold-not-met', heldCapMs: this.lowSince === null ? 0 : now - this.lowSince }; }
    if (hostiles > 0) { this.calm = 0; return { action: 'none', reason: 'hostiles', hostiles }; }
    if (this.lastSample !== null && now - this.lastSample < this.sampleMs) return { action: 'none', reason: 'sample-rate' };
    this.lastSample = now;
    this.calm++;
    if (this.calm < this.calmSamplesRequired) return { action: 'none', reason: 'calm-confirming', calm: this.calm, required: this.calmSamplesRequired };
    this.calm = 0;
    return { action: 'start', reason: byGold ? 'gold' : 'capacity', gold: g, capacity: c };
  }
}
module.exports = { TripPlanner };

},
"./routes.cjs": function(module, exports, require) {
'use strict';
// Rutas propias de Viaje: una lista ORDENADA de pasos. No usa scripts del Cavebot.
//  {k:'m', p:[x,y,z]}                         caminar hasta p
//  {k:'f', p:[x,y,z], via, t:[x,y,z]|null, words?}  cambio de piso/teleport; se llega a p
//       via: step (pisar t) | use (usar t) | rope | shovel | spell | teleport | levitate (mirar a t y decir words) | auto
//       loose: importado; p es el siguiente punto, no la llegada exacta
//  {k:'m', p, r}                              punto suelto importado: basta con llegar a r casillas
//  {k:'u', t:[x,y,z], door}                   usar una casilla sin cambiar de piso (puerta, palanca)
//  {k:'wait', ms}                             espera
//  {k:'h', type, name, words, d:[dx,dy]|null} hotkey de la barra del juego
//  {k:'sell', items:[...]}                    parada opcional de venta
//  {k:'talk', lines, waitMove, p, t?, npc?, who?}  hablar; waitMove = barco. npc: barco|venta; who: nombre del NPC
//  {k:'bank'}                                 banco antes del final (opcional; si no hay, va al final)
const WHICH = ['ida', 'vuelta', 'escape'];
const VIAS = ['step', 'use', 'rope', 'shovel', 'spell', 'teleport', 'levitate', 'auto'];
const TYPES = ['text', 'spell', 'object', 'action'];
const SCHEMA = 2;
const NPCS = ['barco', 'venta'];
const cleanName = v => String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, 40);
const npcOf = o => { const r = {}, who = cleanName(o && o.who); if (o && NPCS.includes(o.npc)) r.npc = o.npc; if (who) r.who = who; return r; };
const isTile = p => Array.isArray(p) && p.length === 3 && p.every(Number.isInteger);
const same = (a, b) => !!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const dist = (a, b) => a[2] !== b[2] ? Infinity : Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
function parseSaleList(text) {
  const out = [];
  for (const raw of String(text || '').split(/[\n,;]+/)) {
    const name = raw.trim().replace(/\s+/g, ' ').toLowerCase();
    if (name && name.length <= 80 && !out.includes(name)) out.push(name);
  }
  return out.slice(0, 100);
}
function pack(s) {
  if (s.k === 'm') return Number.isInteger(s.r) ? ['w', ...s.p, s.r] : s.p;
  if (s.k === 'u') return ['u', ...s.t, s.door === true];
  if (s.k === 'wait') return ['wait', s.ms];
  if (s.k === 'f') return ['f', ...s.p, s.via, s.t, s.words || null, ...(s.loose ? [true] : [])];
  if (s.k === 'h') return ['h', s.type, s.name, s.words || null, s.d || null];
  if (s.k === 'sell') return ['sell', s.items];
  if (s.k === 'talk') return ['talk', s.lines, s.waitMove === true, s.p || null, ...(s.t || s.npc || s.who ? [s.t || null] : []), ...(s.npc || s.who ? [npcOf(s)] : [])];
  return ['bank'];
}
function unpack(a) {
  if (isTile(a)) return { k: 'm', p: a.slice() };
  if (Array.isArray(a)) {
    if (a[0] === 'f' && isTile(a.slice(1, 4)) && VIAS.includes(a[4]) && (a[5] === null || isTile(a[5]))) {
      const s = { k: 'f', p: a.slice(1, 4), via: a[4], t: a[5] }; if (a[6]) s.words = String(a[6]); if (a[7] === true) s.loose = true; return s;
    }
    if (a[0] === 'h' && TYPES.includes(a[1])) return { k: 'h', type: a[1], name: String(a[2] || ''), words: a[3] ? String(a[3]) : null, d: Array.isArray(a[4]) && a[4].length === 2 && a[4].every(Number.isInteger) ? a[4] : null };
    if (a[0] === 'sell' && Array.isArray(a[1])) return { k: 'sell', items: parseSaleList(a[1].join('\n')) };
    if (a[0] === 'w' && isTile(a.slice(1, 4)) && Number.isInteger(a[4])) return { k: 'm', p: a.slice(1, 4), r: Math.min(5, Math.max(0, a[4])) };
    if (a[0] === 'u' && isTile(a.slice(1, 4))) return { k: 'u', t: a.slice(1, 4), door: a[4] === true };
    if (a[0] === 'wait' && Number.isInteger(a[1])) return { k: 'wait', ms: Math.min(600000, Math.max(0, a[1])) };
    if (a[0] === 'bank') return { k: 'bank' };
    if (a[0] === 'talk' && Array.isArray(a[1])) return { k: 'talk', lines: a[1].map(x => String(x || '').trim().slice(0, 120)).filter(Boolean).slice(0, 12), waitMove: a[2] === true, p: isTile(a[3]) ? a[3].slice() : null, ...(isTile(a[4]) ? { t: a[4].slice() } : {}), ...npcOf(a[5]) };
  }
  throw new Error('paso de ruta inválido');
}
class TripRoutes {
  constructor() { for (const w of WHICH) this[w] = []; this.book = []; } // book: frases de cada capitán, para no perderlas al limpiar o regrabar
  static check(which) { if (!WHICH.includes(which)) throw new TypeError('ruta inválida: ' + which); return which; }
  get(which) { return this[TripRoutes.check(which)]; }
  set(which, steps) { this[TripRoutes.check(which)] = steps; }
  serialize() { const o = { schema: SCHEMA }; for (const w of WHICH) o[w] = this[w].map(pack); if (this.book.length) o.book = this.book; return o; }
  // Apunta lo que se le dice a cada capitán de esa ruta.
  remember(which) {
    for (const b of boats(this.get(which))) if (b.sure && b.from && b.to && !onlyGreeting(b)) {
      this.book = [...this.book.filter(x => !sameTrip(x, b)), { from: b.from.slice(), to: b.to.slice(), lines: b.lines.slice(), ...(b.who ? { who: b.who } : {}) }].slice(-40);
    }
  }
  known(b) { const x = b.from && b.to && this.book.find(x => sameTrip(x, b)); return x ? x.lines.slice() : null; }
  // Barcos recién grabados que solo tienen el saludo: recupera las frases ya conocidas. Devuelve cuáles.
  recall(steps) {
    const found = [];
    for (let n = 0; n < boats(steps).length; n++) {
      const b = boats(steps)[n], known = b.lines.length && onlyGreeting(b) && b.from && b.to && this.book.find(x => sameTrip(x, b)); if (!known) continue;
      steps = withBoat(steps, b, known.lines, b.who || known.who); found.push(n + 1);
    }
    return { steps, found };
  }
  static parse(o) {
    if (!o || o.schema !== SCHEMA) throw new Error('versión de ruta no soportada');
    const r = new TripRoutes(); for (const w of WHICH) r[w] = (o[w] || []).map(unpack);
    r.book = (Array.isArray(o.book) ? o.book : []).filter(x => x && isTile(x.from) && isTile(x.to) && Array.isArray(x.lines)).map(x => ({ from: x.from.slice(), to: x.to.slice(), lines: cleanLines(x.lines), ...(cleanName(x.who) ? { who: cleanName(x.who) } : {}) })).filter(x => x.lines.length).slice(-40); return r;
  }
}
const positions = steps => steps.filter(s => s.p);
const startOf = steps => { const s = positions(steps)[0]; return s ? s.p : null; };
const endOf = steps => { const l = positions(steps); return l.length ? l[l.length - 1].p : null; };
function summary(steps) {
  const n = k => steps.filter(s => s.k === k).length;
  const via = v => steps.filter(s => s.k === 'f' && s.via === v).length;
  return { steps: steps.length, moves: n('m'), floors: n('f'), rope: via('rope'), shovel: via('shovel'), hotkeys: n('h') + via('spell') + via('levitate'), sells: n('sell'), bank: n('bank'), talks: n('talk'), boats: steps.filter(s => s.k === 'talk' && s.waitMove).length, start: startOf(steps), end: endOf(steps) };
}
// Barcos de una ruta: diálogo que espera el viaje, o un salto en el mismo piso con lo que se dijo justo antes.
//  {at, n, lines, to, from, sure}  at/n = pasos que ocupa; sure=false: puede ser un teleport de pisar
const spoken = s => !!s && ((s.k === 'talk' && !s.waitMove) || (s.k === 'h' && s.type === 'text' && !s.d));
const linesOf = s => s.k === 'talk' ? s.lines : [s.words || s.name];
function boats(steps) {
  const out = []; let from = null;
  steps.forEach((s, i) => {
    const boat = s.k === 'talk' && s.waitMove, jump = s.k === 'f' && !s.loose && (s.via === 'teleport' || s.via === 'auto') && !!from && from[2] === s.p[2];
    if (boat || jump) {
      // El saludo puede quedar unos pasos antes: se da "hi", se camina una casilla y luego se viaja.
      let at = i, moves = 0;
      for (let j = i - 1; j >= 0; j--) { if (spoken(steps[j])) at = j; else if (from && steps[j].k === 'm' && dist(steps[j].p, from) <= 3 && ++moves <= 4) continue; else break; }
      const lines = []; for (let j = at; j <= i; j++) if (steps[j].k === 'talk' || steps[j].k === 'h') lines.push(...linesOf(steps[j]));
      out.push({ at, n: i - at + 1, lines, to: s.p, from, sure: boat, t: s.t || null, who: s.who || '' });
    }
    if (s.p) from = s.p;
  });
  return out;
}
const cleanLines = v => (Array.isArray(v) ? v : String(v || '').split(/\r?\n/)).map(x => String(x).trim().slice(0, 120)).filter(Boolean).slice(0, 12);
// Copia de la ruta con las frases nuevas en ese barco. No toca la original.
// Los pasos dados entre el saludo y el viaje se conservan. Sin frases vuelve a ser un teleport que se pisa.
function withBoat(steps, boat, lines, who = boat.who) {
  const walked = steps.slice(boat.at, boat.at + boat.n).filter(s => s.k === 'm'), said = cleanLines(lines), t = boat.t ? boat.t.slice() : null, p = boat.to ? boat.to.slice() : null;
  const trip = said.length ? { k: 'talk', lines: said, waitMove: true, p, ...(t ? { t } : {}), ...npcOf({ who }) } : { k: 'f', p, via: 'teleport', t };
  return [...steps.slice(0, boat.at), ...walked, trip, ...steps.slice(boat.at + boat.n)];
}
const sameTrip = (a, b) => dist(a.to, b.to) <= 3 && dist(a.from, b.from) <= 10;
// "deposit all" es del banquero: ningún capitán lleva a nadie con eso.
const bankTalk = b => b.lines.some(l => /^(deposit|withdraw|balance)\b/i.test(l.trim()));
// Con solo el saludo el capitán no lleva a ninguna parte.
const onlyGreeting = b => b.lines.length ? b.lines.every(l => /^(hi|hello|hola)$/i.test(l.trim())) : b.sure;
module.exports = { cleanName, NPCS, bankTalk, boats, withBoat, cleanLines, onlyGreeting, TripRoutes, WHICH, SCHEMA, isTile, same, dist, parseSaleList, startOf, endOf, summary };

},
"./observation.cjs": function(module, exports, require) {
'use strict';
// Converts the documented shape of engineDebug.world() into TripPlanner inputs.
const GOLD = new Map([[3031, 1], [3035, 100], [3043, 10000]]);
const EXCLUDE = /depot|locker|dead|corpse|body|remains|slain|chest/i;
function countOf(data) {
  if (Number.isFinite(data)) return Math.max(1, Math.trunc(data));
  if (data && Number.isFinite(data.count)) return Math.max(1, Math.trunc(data.count));
  return null; // unknown encoding: never guess a coin amount
}
function goldFromEntries(entries, offset = 1) {
  let total = 0, unknown = 0;
  for (const it of entries || []) {
    if (!Array.isArray(it) || it.length <= offset + 1) continue;
    const mult = GOLD.get(Number(it[offset])); if (!mult) continue;
    const n = countOf(it[offset + 1]); if (n === null) { unknown++; continue; }
    total += n * mult;
  }
  return { total, unknown };
}
function goldInWorld(world) {
  let total = 0, unknown = 0;
  // El inventario/equipo no incluye mochilas cerradas; containers son bolsas abiertas.
  const inv = goldFromEntries(world?.inventory || []); total += inv.total; unknown += inv.unknown;
  for (const c of world?.containers || []) {
    if (!c || EXCLUDE.test(String(c.name || ''))) continue;
    const got = goldFromEntries(c.items || [], 0); total += got.total; unknown += got.unknown;
  }
  return { total, unknown };
}
function observe(engine, now = Date.now()) {
  const status = engine.status(), world = engine.world();
  if (!world || !world.me) return null;
  const me = world.me;
  const g = goldInWorld(world);
  const visible = Array.isArray(status.visible) ? status.visible : [];
  const monsters = visible.filter(c => c && c.kind === 'monster' && c.hp > 0 && c.dist <= 8);
  const pk = visible.filter(c => c && c.kind === 'player' && Number(c.skull) > 0 && c.dist <= 8);
  return {
    now, gold: g.total, unknownGoldStacks: g.unknown,
    capacity: Number.isFinite(me.cap) ? me.cap : null,
    position: [me.x, me.y, me.z],
    hostiles: monsters.length, // monstruos vivos a <= 8 casillas, segun status().visible
    closeHostiles: monsters.filter(c => c.dist <= 3).length,
    monsters: monsters.map(c => ({ id: c.id, hp: c.hp, dist: c.dist })),
    pkThreats: pk.map(c => ({ id: c.id, name: c.name, dist: c.dist, skull: c.skull })),
    openContainers: (world.containers || []).map(c => c.cid),
    bags: (world.containers || []).filter(c => c && !EXCLUDE.test(String(c.name || ''))).length, // donde se cuenta el oro
    inGame: status.inGame === true
  };
}
module.exports = { countOf, goldFromEntries, goldInWorld, observe, GOLD, EXCLUDE };

},
"./engine_io.cjs": function(module, exports, require) {
'use strict';
// Único punto de contacto con el motor. Las acciones van por engineHost.act, igual que las del
// propio motor: el panel vive en otra página y no puede tocar el chat del juego.
const { observe } = require('./observation.cjs');
const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0], [1, -1], [1, 1], [-1, 1], [-1, -1]]; // orden de "step" del motor
// El cliente recibió el pedido y lo negó: repetirlo por teclado/ratón no corresponde.
const REFUSED = new Set(['hidden', 'cursor', 'bad-args', 'empty', 'not-auto', 'not-multi-use', 'far', 'no-target', 'crosshair', 'none', 'refused', 'rate', 'locked', 'page-gone']);
const failure = r => !r ? 'sin respuesta' : r.error ? String(r.error) : r.ok === false ? String(r.reason || 'failed') : null;
const norm = v => String(v || '').trim().toLowerCase().replace(/^say\s+/, '').replace(/^["'“]+|["'”]+$/g, '').trim();
const SKULLS = { yellow: 1, green: 2, white: 3, red: 4, black: 5 }, PARTY = [3, 4];
const usable = s => !!s && !s.disabled && (Number.isInteger(s.slot) || !!s.key);

function createEngineIo(window, diagnostics = null) {
  const debug = window.engineDebug, host = window.engineHost, runtime = window.__primibiaRuntime || null;
  let slots = [];
  const config = () => debug.status().config || {};
  async function act(request) {
    const started = Date.now(); let r; try { r = await host.act(request); } catch (e) { r = { error: String(e && e.message || e).slice(0, 120) }; if (diagnostics) diagnostics.fault('acci\u00f3n ' + (request.call || request.kind), e); }
    const why = failure(r); if (diagnostics) { if (why) diagnostics.deny(request, why); if (diagnostics.observeBridge) diagnostics.observeBridge(request, r, Date.now() - started, why); } return r;
  }
  async function client(call, payload, fallback) {
    let r = await act({ kind: 'client', call, ...payload }), why = failure(r);
    if (why && !REFUSED.has(why) && fallback) { r = await act(fallback); why = failure(r); }
    return why ? { ok: false, error: why } : { ok: true };
  }
  const io = {
    now: () => Date.now(), sleep: ms => new Promise(r => setTimeout(r, ms)),
    snapshot() {
      const s = observe(debug, io.now()); if (!s) return null;
      const st = debug.status(), c = st.config || {};
      s.character = st.character || null; s.dead = st.activity === 'dead'; s.lost = st.lost === true;
      s.presence = st.activity === 'presence' || (!!st.presence && st.presence.kind === 'ask');
      s.fighting = !!(c.target && c.target.on) || !!(c.attack && c.attack.on);
      s.botOn = c.on !== false;
      return s;
    },
    cavebotOn: () => !!(config().cavebot && config().cavebot.on),
    getConfig: () => JSON.parse(JSON.stringify(config())),
    manaState() {
      let p = null; try { p = runtime && runtime.session && runtime.session.state && runtime.session.state.player; } catch (_) {}
      if (!p || !Number.isFinite(p.mana) || !(p.maxMana > 0)) return null;
      return { mana: p.mana, maxMana: p.maxMana, pct: p.mana / p.maxMana * 100 };
    },
    // Vida, maná y quién hay alrededor, para la caja negra. Solo lectura.
    vitals() {
      let p = null; try { p = runtime && runtime.session && runtime.session.state && runtime.session.state.player; } catch (_) {}
      if (!p) return null; const st = debug.status(), own = String(st.character || '').toLowerCase(), vis = Array.isArray(st.visible) ? st.visible : [], num = x => Number.isFinite(x) ? x : null;
      const near = vis.filter(m => m && m.kind === 'monster' && m.hp > 0 && m.dist <= 8).sort((a, b) => a.dist - b.dist);
      return { hp: num(p.hp), maxHp: num(p.maxHp), mana: num(p.mana), maxMana: num(p.maxMana), close: near.filter(m => m.dist <= 1).length, near: near.slice(0, 8).map(m => String(m.name || 'monstruo') + ' ' + m.hp + '% a ' + m.dist), names: near.map(m => String(m.name || '')).filter(Boolean), players: vis.filter(q => q && q.kind === 'player' && String(q.name || '').toLowerCase() !== own).length };
    },
    // Inventario para Auto Drop: solo el estado real del servidor, nunca deducido por píxeles.
    dropRows() {
      const w = debug.world(); if (!w || !Array.isArray(w.containers)) return [];
      const things = runtime && runtime.session && runtime.session.things, out = [];
      for (const c of w.containers) {
        if (!c || !Number.isInteger(c.cid) || !Array.isArray(c.items)) continue;
        const container = String(c.name || '');
        c.items.forEach((it, slot) => { if (Array.isArray(it) && Number.isInteger(it[0]) && it[0] > 0) { const d = things && typeof things.get === 'function' ? things.get(it[0]) : null; out.push({ cid: c.cid, slot, id: it[0], name: String(d && d.name || 'objeto ' + it[0]), container }); } });
      }
      return out;
    },
    async dropFromContainer(row) {
      if (!row || !Number.isInteger(row.cid) || !Number.isInteger(row.slot) || !Number.isInteger(row.id) || [3031, 3035, 3043].includes(row.id)) return { ok: false, error: 'objeto no permitido' };
      return client('drop', { cid: row.cid, slot: row.slot, type: row.id, dx: 0, dy: 0 }, { kind: 'drag-drop', from: { cid: row.cid, slot: row.slot }, to: { dx: 0, dy: 0 } });
    },
    // setConfig REEMPLAZA toda la configuración: hay que devolverla completa y cambiar solo lo pedido.
    changeConfig(change) {
      const full = io.getConfig();
      if (!full.cavebot || !full.healing || !full.attack) throw new Error('no se pudo leer la configuración completa; no se toca nada');
      change(full); debug.setConfig(full, 'trip');
    },
    // La misma regla que la alarma "PK en pantalla" del motor: calaveras, distancia, grupo y zona protegida.
    replaceConfig(next) {
      if (!next || typeof next !== 'object' || !next.cavebot || !next.healing || !next.attack) throw new Error('el perfil no contiene una configuración completa del motor');
      debug.setConfig(JSON.parse(JSON.stringify(next)), 'trip');
    },
    async readStore(name) { const r = await host.config({ op: 'load', name }); if (!r || !r.ok) throw new Error('no se pudo leer el almacén del motor'); return r.config || null; },
    async writeStore(name, value) { const r = await host.config({ op: 'save', name, config: value }); if (!r || !r.ok) throw new Error('no se pudo guardar en el almacén del motor'); },
    pkAlarm() {
      const st = debug.status(), c = st.config || {}, a = c.alarms || {}, r = a.pkOnScreen || {}, me = st.center || {}, own = String(st.character || '').toLowerCase();
      const zone = st.player && st.player.zone, pz = Number.isInteger(zone) && (zone & 2) !== 0, enabled = a.on === true && r.enabled === true;
      const skulls = (Array.isArray(r.skulls) ? r.skulls : ['white', 'red']).map(k => SKULLS[k]), max = Math.max(1, Number(r.distance) || 7);
      const seen = !enabled || st.inGame !== true || (r.ignoreInPz && pz) ? [] : (Array.isArray(st.visible) ? st.visible : []).filter(p => p && p.kind === 'player' && String(p.name || '').toLowerCase() !== own && skulls.includes(p.skull) && !PARTY.includes(p.shield) && p.z === me.z && Math.hypot(p.x - me.x, p.y - me.y) <= max);
      return { enabled, safe: !!r.ignoreInPz && pz, inGame: st.inGame === true, character: st.character || null, botOn: c.on !== false, position: [me.x, me.y, me.z], distance: max, skulls: Array.isArray(r.skulls) ? r.skulls : ['white', 'red'], threats: seen.map(p => String(p.name || 'jugador')), white: seen.filter(p => p.skull === SKULLS.white).map(p => String(p.name || 'jugador')) };
    },
    // Jugadores a la vista que no son de tu grupo, con o sin calavera.
    strangers() { const st = debug.status(), own = String(st.character || '').toLowerCase(); return (Array.isArray(st.visible) ? st.visible : []).filter(p => p && p.kind === 'player' && p.name && String(p.name).toLowerCase() !== own && !PARTY.includes(p.shield)).map(p => String(p.name)); },
    enablePkAlarm() { io.changeConfig(c => { c.alarms = c.alarms || {}; c.alarms.on = true; const r = c.alarms.pkOnScreen = c.alarms.pkOnScreen || {}; if (!r.enabled) { r.enabled = true; r.responses = { ...(r.responses || {}), sound: true }; } }); },
    setCavebot(on) {
      io.changeConfig(c => { c.cavebot.on = !!on; });
      if (io.cavebotOn() !== !!on) throw new Error('el motor no aceptó ' + (on ? 'encender' : 'apagar') + ' el Cavebot');
    },
    // Lo necesario para "Esperar al combate": monstruos vivos de este piso que Target tiene permitido atacar.
    // Id del monstruo que se está atacando, o null.
    targetId() { const a = debug.status().attack, id = a && typeof a === 'object' ? (a.id ?? null) : (a || null); return id || (diagnostics && diagnostics.decodedTarget && diagnostics.decodedTarget.id) || null; },
    position() { const c = debug.status().center || {}; return Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z) ? [c.x, c.y, c.z] : null; },
    // Monstruos en pantalla a los que no hay camino (detrás de una pared). Otras criaturas no cuentan como pared:
    // al matarlas se pasa. Sin datos suficientes no se afirma nada: devuelve un conjunto vacío.
    walledOff(ids) {
      const out = new Set(), ses = runtime && runtime.session, st = ses && ses.state, things = ses && ses.things, w = debug.world(); if (!ids.length || !st || !st.tiles || !things || !w || !w.me) return out;
      const open = new Set(), at = new Map(), z = w.me.z, k = (x, y) => x + ',' + y;
      for (let y = w.me.y - 6; y <= w.me.y + 7; y++) for (let x = w.me.x - 8; x <= w.me.x + 9; x++) {
        const items = st.tiles.get([x, y, z].join()); if (!Array.isArray(items)) continue; let ground = false, solid = false;
        for (const it of items) { if (typeof it === 'number') { at.set(it, [x, y]); continue; } const d = it && typeof it === 'object' && things.get(it.id); if (!d) continue; if (d.isGround) ground = true; if (d.isUnpassable) solid = true; }
        if (ground && !solid) open.add(k(x, y));
      }
      if (!open.has(k(w.me.x, w.me.y))) return out;
      const seen = new Set([k(w.me.x, w.me.y)]), queue = [[w.me.x, w.me.y]];
      for (const [x, y] of queue) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const n = k(x + dx, y + dy); if (open.has(n) && !seen.has(n)) { seen.add(n); queue.push([x + dx, y + dy]); } }
      const vis = debug.status().visible || [];
      for (const id of ids) { const m = vis.find(v => v && v.id === id), p = at.get(id) || (m && Number.isFinite(m.x) && Number.isFinite(m.y) ? [m.x, m.y] : null); if (!p) continue; let near = false; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (seen.has(k(p[0] + dx, p[1] + dy))) near = true; if (!near) out.add(id); }
      return out;
    },
    combat() {
      const st = debug.status(), c = st.config || {}, t = c.target || {}, list = Array.isArray(t.list) ? t.list : [], nameOf = x => String(typeof x === 'string' ? x : x && x.name || '').toLowerCase();
      const allowed = n => { if (!list.length) return true; const e = list.find(x => nameOf(x) === n) || list.find(x => nameOf(x) === '*'); return !!e && e.stance !== 'ignore'; };
      return { inGame: st.inGame === true, lost: st.lost === true, dead: st.activity === 'dead', presence: st.activity === 'presence' || (!!st.presence && st.presence.kind === 'ask'), character: st.character || null,
        botOn: c.on !== false && c.hunt !== false, targetOn: t.on === true, cavebotOn: !!(c.cavebot && c.cavebot.on),
        monsters: (() => { const vis = Array.isArray(st.visible) ? st.visible : [], others = vis.filter(p => p && p.kind === 'player' && !PARTY.includes(p.shield) && Number.isFinite(p.x) && Number.isFinite(p.y)); return vis.filter(m => m && m.kind === 'monster' && m.hp > 0 && allowed(String(m.name || '').toLowerCase())).filter(m => !(t.noKs === true && Number.isFinite(m.x) && Number.isFinite(m.y) && others.some(p => (!Number.isFinite(p.z) || !Number.isFinite(m.z) || p.z === m.z) && Math.max(Math.abs(p.x - m.x), Math.abs(p.y - m.y)) <= 1))).map(m => ({ id: m.id, hp: m.hp, dist: m.dist })); })() };
    },
    // Lo que mira el vigilante de compatibilidad.
    compat() {
      const c = io.combat(), st = debug.status(), a = st.attack, t = runtime && runtime.session && runtime.session.things;
      return { ...c, activity: st.activity || null, attack: !!(a && (typeof a === 'object' ? a.id : a)) || !!(diagnostics && diagnostics.decodedTarget), errors: Number(st.stats && st.stats.errors) || 0, wrappedAttacks: diagnostics ? (diagnostics.wrappedAttacks || 0) : 0, cancelled: diagnostics ? diagnostics.cancelled : 0, data: t && Number.isInteger(t.signature) && t.signature ? String(t.signature) : null };
    },
    // Cómo está cazando el motor: qué módulos hay encendidos, a quién ataca y qué monstruos tiene cerca.
    hunt() {
      const st = debug.status(), c = st.config || {}, a = st.attack; let id = a && typeof a === 'object' ? (a.id ?? a.targetId ?? a.target ?? null) : (a || null); if (!id && diagnostics && diagnostics.decodedTarget) id = diagnostics.decodedTarget.id;
      const on = {}; for (const m of ['target', 'attack', 'cavebot', 'loot', 'healing', 'equipment', 'runemaker']) on[m] = !!(c[m] && c[m].on);
      const near = (Array.isArray(st.visible) ? st.visible : []).filter(m => m && m.kind === 'monster' && m.hp > 0 && m.dist <= 8).sort((x, y) => x.dist - y.dist), hit = near.find(m => id !== null && m.id === id);
      return { bot: c.on !== false, hunt: c.hunt !== false, on, activity: st.activity || null, target: hit ? hit.name + ' ' + hit.hp + '% a ' + hit.dist : id ? 'sí, no visible' : 'ninguno', monsters: near.map(m => m.dist) };
    },
    // Qué decidió el Cavebot en su última vuelta y por qué. Solo lectura.
    cavebotState() {
      const b = debug.cavebot || (runtime && runtime.cavebot); if (!b) return null;
      const st = debug.status(), a = st.attack; let id = a && typeof a === 'object' ? (a.id ?? null) : (a || null); if (!id && diagnostics && diagnostics.decodedTarget) id = diagnostics.decodedTarget.id; const t = b.trace || {}, sg = b.signals || {}, l = t.timing && t.timing.lure, c = st.center || {}, ev = b.lastEvent;
      const near = (Array.isArray(st.visible) ? st.visible : []).filter(m => m && m.kind === 'monster' && m.hp > 0), hit = id === null ? null : near.find(m => m.id === id) || null, ignored = sg.ignoredTargetIds || [];
      return { on: io.cavebotOn(), activity: st.activity || null, reason: t.reason || null, status: b.status, index: Number.isInteger(b.index) ? b.index + 1 : null, waypoint: t.waypoint || null, pos: [c.x, c.y, c.z],
        lure: l ? { step: l.gate + 1, active: !!l.active, lured: l.lured } : null, target: hit && { id: hit.id, name: hit.name, hp: hit.hp, dist: hit.dist }, ignored: !!hit && ignored.includes(hit.id),
        near: near.filter(m => m.dist <= 8).map(m => m.dist).sort((x, y) => x - y), event: ev ? (typeof ev === 'string' ? ev : JSON.stringify(ev).slice(0, 120)) : null };
    },
    // Resumen del script en uso: cuántos pasos de cada tipo y dónde empieza y termina cada Lure.
    // Puntos del script cargado, para acercarse a ESCAPE. Solo lectura.
    huntPoints() { const b = debug.cavebot || (runtime && runtime.cavebot); return b && b.script && b.script.waypoints || null; },
    scriptName() { const b = debug.cavebot || (runtime && runtime.cavebot); return b && b.script && String(b.script.name || '') || ''; },
    scriptInfo() {
      const b = debug.cavebot || (runtime && runtime.cavebot), s = b && b.script; if (!b) return 'este motor no deja leer el Cavebot'; if (!s) return 'ninguno cargado';
      const w = s.waypoints || [], n = {}, lure = []; w.forEach((p, i) => { n[p.type] = (n[p.type] || 0) + 1; if (p.type === 'lureStart') lure.push('empieza en el paso ' + (i + 1) + ' (cantidad ' + p.count + ')'); if (p.type === 'lureEnd') lure.push('termina en el paso ' + (i + 1)); });
      return s.name + ' ' + JSON.stringify(n) + ' | Lure: ' + (lure.join(', ') || 'no tiene');
    },
    huntSettings() {
      const c = config(), t = c.target || {}, a = c.attack || {}, k = c.cavebot || {};
      return 'Target ' + JSON.stringify({ on: t.on, lista: (t.list || []).map(m => typeof m === 'string' ? m : m && m.name), stance: t.stance, distance: t.distance, maxDistance: t.maxDistance, clearPath: t.clearPath, noKs: t.noKs, fight: t.fight }) + ' | Attack ' + JSON.stringify({ on: a.on, reglas: (a.rules || []).length }) + ' | Cavebot ' + JSON.stringify({ on: k.on, script: k.script, lureAlone: k.lureAlone, rest: k.rest });
    },
    tileIds(t) { const ses = runtime && runtime.session, st = ses && ses.state, items = st && st.tiles && st.tiles.get(t.join()); return items ? items.filter(x => x && typeof x === 'object' && Number.isInteger(x.id)).map(x => x.id) : null; },
    stats() { const s = debug.status().stats; return s ? JSON.stringify(s, (k, v) => typeof v === 'string' ? v.slice(0, 60) : v).slice(0, 1500) : 'sin datos'; },
    tileKind(t) {
      const ses = runtime && runtime.session, st = ses && ses.state, items = st && st.tiles && st.tiles.get(t.join());
      if (!items || !ses.things) return null;
      let kind = 'none';
      for (const it of items) {
        const d = it && typeof it === 'object' && ses.things.get(it.id); if (!d) continue;
        if (d.isRopeSpot) return 'rope';
        if (d.isFloorChange) { if (d.isFloorUse) return 'use'; kind = 'step'; } else if (d.isDigSpot && kind === 'none') kind = 'dig';
      }
      return kind;
    },
    async refreshHotbar() { const r = await act({ kind: 'hotbar' }); if (r && Array.isArray(r.slots)) slots = r.slots; return slots; },
    // Perseguir o quedarse quieto: el mismo botón de combate del juego. null = no se sabe.
    async chaseMode() { const r = await act({ kind: 'stance' }); return r && (r.chase === 'chase' || r.chase === 'stand') ? r.chase : null; },
    setChase(on) { return client('stance', { fight: 0, chase: on ? 1 : 0 }, { kind: 'set-stance', chase: on ? 'chase' : 'stand' }); },
    // Criaturas a la vista que no son jugadores ni monstruos, de cerca a lejos.
    npcs() { const st = debug.status(), me = st.center || {}; return (Array.isArray(st.visible) ? st.visible : []).filter(n => n && n.name && n.kind !== 'player' && n.kind !== 'monster' && Number.isFinite(n.x) && Number.isFinite(n.y) && (!Number.isFinite(n.z) || n.z === me.z)).map(n => ({ name: String(n.name), p: [n.x, n.y, me.z], dist: Math.max(Math.abs(n.x - me.x), Math.abs(n.y - me.y)) })).sort((a, b) => a.dist - b.dist); },
    // Por nombre: primero igual, luego que lo contenga. Nunca un jugador.
    npc(name) {
      const st = debug.status(), me = st.center || {}, want = String(name || '').trim().toLowerCase(); if (!want) return null;
      const all = (Array.isArray(st.visible) ? st.visible : []).filter(n => n && n.name && n.kind !== 'player' && Number.isFinite(n.x) && Number.isFinite(n.y) && (!Number.isFinite(n.z) || n.z === me.z)), low = n => String(n.name).toLowerCase();
      const n = all.find(x => low(x) === want) || all.find(x => x.kind !== 'monster' && low(x).includes(want)); return n ? { name: String(n.name), p: [n.x, n.y, me.z] } : null;
    },
    // Casilla alcanzable más cercana a t, a pocos pasos de aquí. null = no se sabe.
    closest(t, max = 10) {
      const g = io.ground([]); if (!g) return null; const far = p => Math.max(Math.abs(p[0] - t[0]), Math.abs(p[1] - t[1])), seen = new Set([g.position.join()]), queue = [{ t: g.position, steps: 0 }]; let best = null;
      for (const q of queue) {
        const d = far(q.t); if (d > 0 && (!best || d < best.d)) best = { t: q.t, d, steps: q.steps }; if (q.steps >= max) continue;
        for (const [dx, dy] of DIRS) { const n = [q.t[0] + dx, q.t[1] + dy, q.t[2]], k = n.join(), c = g.cells.get(k); if (!c || !c.walk || seen.has(k)) continue; seen.add(k); queue.push({ t: n, steps: q.steps + 1 }); }
      }
      return best;
    },
    async chat(text) { const msg = String(text == null ? '' : text).trim().slice(0,120); if(!msg) return {ok:false,error:'mensaje vacío'}; let why = null; for(const channel of [1,0]) { let r = await client('chat', {channel,text:msg}); why = failure(r); if(!why) return {ok:true,channel}; } return {ok:false,error:why||'chat falló'}; },
    async pm(to, text) { try { const r = await host.act({ kind: 'pm', to: String(to), text: String(text || '').slice(0,120) }); return r || { ok: true }; } catch (e) { return { ok: false, error: e && e.message || String(e) }; } },
    hotbar: () => slots,
    findText: text => slots.find(s => s.type === 'text' && norm(s.name) === norm(text) && s.auto !== false && usable(s)) || null,
    findSpoken: text => io.findText(text) || slots.find(s => s.type === 'spell' && norm(s.words) === norm(text) && usable(s)) || null,
    textSlot: n => slots.find(s => s.slot === n && s.type === 'text' && s.auto !== false && usable(s)) || null,
    findTool: tool => slots.find(s => s.type === 'object' && new RegExp('\\b' + tool + '\\b', 'i').test(s.name || '') && s.mode === 'crosshair' && usable(s)) || null,
    findHotkey: h => h.type === 'text' ? io.findText(h.name) : slots.find(s => s.type === h.type && norm(s.name) === norm(h.name) && usable(s)) || null,
    walk(p, from) {
      const dx = p[0] - from[0], dy = p[1] - from[1];
      return client('walk', { x: p[0], y: p[1], z: p[2] }, Math.abs(dx) <= 7 && Math.abs(dy) <= 5 ? { kind: 'tile', dx, dy, button: 'left' } : null);
    },
    step(dx, dy) { const dir = DIRS.findIndex(d => d[0] === dx && d[1] === dy); return dir < 0 ? Promise.resolve({ ok: false, error: 'dirección inválida' }) : client('step', { dir }, { kind: 'step', dir }); },
    turn(dir) { return client('turn', { dir }, null); }, // 0 norte, 1 este, 2 sur, 3 oeste
    // true/false si se ve la casilla; null si no se sabe. Para puertas.
    tileBlocked(t) { const ses = runtime && runtime.session, st = ses && ses.state, items = st && st.tiles && st.tiles.get(t.join()); if (!items || !ses.things) return null; return items.some(it => { const d = it && typeof it === 'object' && ses.things.get(it.id); return !!d && d.isUnpassable === true; }); },
    // Lo que se ve en pantalla: por dónde se puede pisar y dónde hay objetos de `ids` en el suelo.
    ground(ids) {
      const ses = runtime && runtime.session, st = ses && ses.state, things = ses && ses.things, w = debug.world(); if (!st || !st.tiles || !things || !w || !w.me) return null;
      const position = [w.me.x, w.me.y, w.me.z], cells = new Map(), spears = [], inv = st.inventory || {};
      for (let dy = -5; dy <= 5; dy++) for (let dx = -7; dx <= 7; dx++) {
        const t = [position[0] + dx, position[1] + dy, position[2]], items = st.tiles.get(t.join()); if (!Array.isArray(items)) continue;
        let floor = false, walk = true, creature = false, stuck = false, found = false; const cover = [];
        for (const it of items) {
          if (typeof it === 'number') { if (dx || dy) { walk = false; creature = true; } continue; } if (!it || typeof it !== 'object') continue;
          const d = things.get(it.id) || {}, fixed = d.isGround || d.isClip || d.isBottom || d.isTop; if (d.isGround) floor = true;
          if (d.isUnpassable || d.isFloorChange || d.isRopeSpot || (it.id >= 2118 && it.id <= 2140 && !d.isGround && d.blocksSight)) walk = false;
          if (ids.includes(it.id) && !found) { found = true; spears.push({ t, id: it.id, count: Number(it.data) > 0 ? Number(it.data) : 1, cover: cover.map(c => c.id), creature: false, stuck: cover.length > 2 || cover.some(c => c.fixed) }); } else if (!fixed && !found) cover.push({ id: it.id, fixed: !!d.isUnmovable });
        }
        if (found) spears[spears.length - 1].creature = creature; cells.set(t.join(), { walk: walk && floor });
      }
      const st2 = debug.status(), own = String(st2.character || '').toLowerCase();
      return { position, cells, spears, hands: [5, 6].map(i => inv[i] && inv[i].id > 0 ? { id: inv[i].id, count: Number(inv[i].data) > 0 ? Number(inv[i].data) : 1 } : null),
        players: (Array.isArray(st2.visible) ? st2.visible : []).filter(p => p && p.kind === 'player' && String(p.name || '').toLowerCase() !== own && Number.isFinite(p.x) && Number.isFinite(p.y) && (!Number.isFinite(p.z) || p.z === position[2])).map(p => [p.x, p.y, position[2]]) };
    },
    async pickup(type, dx, dy, inv) { const r = await act({ kind: 'client', call: 'pickup', type }), why = failure(r); if (!why) return { ok: true }; if (why === 'no-room' || REFUSED.has(why)) return { ok: false, error: why }; const f = failure(await act({ kind: 'drag-pickup', from: { dx, dy }, inv })); return f ? { ok: false, error: f } : { ok: true }; },
    pickupBag(type) { return client('pickupBag', { type }, null); },
    clearTop(dx, dy, type) { return client('clear', { dx, dy, type }, { kind: 'drag-tile', from: { dx, dy }, to: { dx: 0, dy: 0 } }); },
    async useTile(dx, dy) { const why = failure(await act({ kind: 'tile', dx, dy, button: 'right' })); return why ? { ok: false, error: why } : { ok: true }; },
    press(slot) {
      const key = slot.key ? { kind: 'key', key: slot.key, mods: slot.mods || [] } : null;
      return Number.isInteger(slot.slot) ? client('hotbar', { slot: slot.slot }, key) : act(key).then(r => failure(r) ? { ok: false, error: failure(r) } : { ok: true });
    },
    useAt(slot, dx, dy) {
      const key = slot.key ? { kind: 'use-with', from: { key: slot.key, mods: slot.mods || [] }, to: { dx, dy } } : null;
      return Number.isInteger(slot.slot) ? client('hotbarAt', { slot: slot.slot, dx, dy }, key) : act(key).then(r => failure(r) ? { ok: false, error: failure(r) } : { ok: true });
    },
    alert(text) {
      try { host.act({ kind: 'alarm', tone: 'triple', volume: 90, voice: false, text, lang: 'es' }); } catch (_) {} // Android: aviso local, no se contabiliza como acción rechazada del juego
      try {
        const A = window.AudioContext || window.webkitAudioContext; if (!A) return;
        const a = new A(); [0, 0.35, 0.7, 1.4, 1.75, 2.1].forEach(t => { const o = a.createOscillator(), g = a.createGain(); o.frequency.value = 880; g.gain.value = 0.25; o.connect(g); g.connect(a.destination); o.start(a.currentTime + t); o.stop(a.currentTime + t + 0.22); });
        setTimeout(() => a.close(), 4000);
      } catch (_) { }
    },
    // Mira (sin cambiar nada) si la orden de atacar sale del juego y si el motor la registra. De lo demás solo cuenta tipo y tamaño.
    watchAttacks() {
      const ses = runtime && runtime.session; if (!diagnostics || !ses || typeof ses.frames !== 'function') return false;
      try {
        // Target/Bot leen session.attack; el parser original solo lo llena con opcode plano.
        // Si el motor no lo registro, devolvemos el objetivo decodificado del ataque envuelto.
        const desc = Object.getOwnPropertyDescriptor(ses, 'attack');
        if (desc && typeof desc.get === 'function' && desc.configurable && !desc.get.__tripDecoded) {
          const realGet = desc.get;
          const getAttack = function () { const real = realGet.call(this); if (real) return real; const t = diagnostics.decodedTarget; return t ? { id: t.id, at: t.at } : null; };
          getAttack.__tripDecoded = true;
          Object.defineProperty(ses, 'attack', { ...desc, get: getAttack });
        }
      } catch (e) { try { diagnostics.fault('estado de ataque', e); } catch (_) {} }
      const original = ses.frames;
      try {
        ses.frames = function (list) {
          const result = original.apply(this, arguments);
          try {
            for (const f of list || []) {
              if (!f || f.dir === 'in' || f.op !== 2 || typeof f.d !== 'string') continue;
              const bin = window.atob(f.d); if (diagnostics.observeFrame) diagnostics.observeFrame(f, bin); const s = bin.slice(0, 8), op = s.charCodeAt(0), size = bin.length; diagnostics.sentPacket(op, size);
              if (size === 11 && bin.charCodeAt(4) === 0x40) { let hx = ''; for (let i = 0; i < bin.length; i++) hx += bin.charCodeAt(i).toString(16).padStart(2, '0'); if (diagnostics.noteWrappedAttack) diagnostics.noteWrappedAttack(hx, (bin.charCodeAt(1) | bin.charCodeAt(2) << 8 | bin.charCodeAt(3) << 16 | bin.charCodeAt(4) << 24) >>> 0); continue; }
              if (op !== 161 || size < 5) continue;
              const id = (s.charCodeAt(1) | s.charCodeAt(2) << 8 | s.charCodeAt(3) << 16 | s.charCodeAt(4) << 24) >>> 0, a = ses.attack, st = ses.state;
              if (!id) diagnostics.attackEvent('el juego envió dejar de atacar');
              else diagnostics.attackEvent('el juego envió atacar (' + size + ' bytes), criatura ' + (st && st.creatures && st.creatures.has(id) ? 'conocida' : 'DESCONOCIDA') + ', el motor ' + (a && a.id === id ? 'lo registró' : 'NO lo registró'));
            }
          } catch (e) { diagnostics.fault('paquetes enviados', e); }
          return result;
        };
      } catch (_) { return false; }
      return ses.frames !== original;
    },
    // Avisa de cada tanda de mensajes del servidor y de lo que dice el propio personaje.
    listen({ onTick, onSpoke, onText = () => {} }) {
      const runner = runtime && runtime.runner; if (!runner || typeof runner.onMessages !== 'function') return false;
      const original = runner.onMessages;
      runner.onMessages = function (messages) {
        const out = original.apply(this, arguments);
        try {
          onTick(); const me = runtime.session.character;
          if (diagnostics) for (const m of messages || []) if (m && m.name === 'cancelTarget') { diagnostics.attackEvent('el servidor quitó el objetivo'); diagnostics.decodedTarget = null; diagnostics.lastTarget = null; }
          for (const m of messages || []) if (m && m.name === 'textMessage' && typeof m.text === 'string') onText(m.text, m);
          for (const m of messages || []) if (m && m.name === 'talk' && me && m.author === me && m.mode >= 1 && m.mode <= 3) onSpoke(String(m.text || ''));
        } catch (e) { if (diagnostics) diagnostics.fault('mensajes del juego', e); else if (window.console) window.console.error('Viaje', e); }
        return out;
      };
      return true;
    },
    // Android no tiene localStorage: se usa el almacén por personaje del motor, con un nombre propio.
    async load(character) {
      const r = await host.config({ op: 'load', name: storeName(character) });
      if (!r || !r.ok) throw new Error('no se pudieron leer las rutas guardadas');
      return r.config && r.config.trip ? r.config.trip : null;
    },
    // Deja el reporte en el almacén del motor; "Vigilar reportes.cmd" lo recoge de ahí en Windows.
    async saveReport(report) {
      const r = await host.config({ op: 'save', name: 'viaje-reporte', config: report });
      if (!r || !r.ok) throw new Error('no se pudo dejar el reporte');
    },
    async save(character, trip) {
      const r = await host.config({ op: 'save', name: storeName(character), config: { trip } });
      if (!r || !r.ok) throw new Error('no se pudo guardar (ruta demasiado larga o disco no disponible)');
    }
  };
  return io;
}
const storeName = character => ('viaje#' + character).slice(0, 40);
module.exports = { createEngineIo, DIRS, norm };

},
"./native_waypoints.cjs": function(module, exports, require) {
'use strict';
// Semántica de waypoints del Cavebot nativo, para Viaje. Funciones puras: no tocan el motor ni su script.
const { isTile, same, dist } = require('./routes.cjs');
const OPENED_MS = 60000, SPELL_MS = 3000, STILL_MS = 800;
const key = t => t.join(), adj = (a, b) => dist(a, b) <= 1;
// La cuerda deja al personaje al sur de la casilla usada; un agujero lo deja justo debajo.
const ropeTile = (from, to) => [to[0], to[1] - 1, from[2]], holeTile = (from, to) => [to[0], to[1], from[2]];
const cardinal = (from, t) => Math.abs(t[0] - from[0]) + Math.abs(t[1] - from[1]) === 1;

// Cómo se pasó de `from` a `to`. around: [{t,kind}] vistas junto a from; opened: abiertas hace menos de OPENED_MS.
// against(t,dz): se sabe que esa casilla lleva al piso contrario. still: ms parado antes del cambio.
function classify({ from, to, around = [], opened = [], dir = null, spell = null, still = 0, against = () => false }) {
  const f = { k: 'f', p: to.slice(), via: 'auto', t: null }, dz = to[2] - from[2];
  const ahead = dir && (dir[0] || dir[1]) ? [from[0] + dir[0], from[1] + dir[1], from[2]] : null;
  const near = around.filter(x => adj(x.t, from)), seen = t => near.find(x => same(x.t, t));
  const pick = l => l.find(x => same(x.t, ahead)) || l.slice().sort((a, b) => dist(a.t, from) - dist(b.t, from))[0];
  if (spell) {
    const front = [to[0], to[1], from[2]], hur = /^exani hur (up|down)\b/.exec(spell);
    if (hur && dz === (hur[1] === 'up' ? -1 : 1) && cardinal(from, front)) return { ...f, via: 'levitate', words: spell, t: front };
    return { ...f, via: 'spell', words: spell };
  }
  if (!dz) return { ...f, via: ahead ? 'teleport' : 'auto', t: ahead };
  const under = ropeTile(from, to), hole = holeTile(from, to);
  if (dz === -1) { const spots = near.filter(x => x.kind === 'rope'); if (spots.length) return { ...f, via: 'rope', t: (spots.find(x => same(x.t, under)) || pick(spots)).t }; }
  if (dz === 1) {
    const dug = near.filter(x => opened.some(o => same(o, x.t)) || (x.kind === 'dig' && same(x.t, hole)));
    if (dug.length) return { ...f, via: 'shovel', t: (dug.find(x => same(x.t, hole)) || pick(dug)).t };
  }
  // Escaleras: primero las vecinas; la propia casilla de pisar solo si no hay otra (igual que el nativo).
  const all = near.filter(x => (x.kind === 'step' || x.kind === 'use') && !against(x.t, dz));
  const others = all.filter(x => x.kind === 'use' || !same(x.t, from)), doors = others.length ? others : all;
  // Herramienta sobre un suelo que el juego no distingue (arena que se cava, punto de cuerda sin marca).
  const spot = dz === -1 ? under : dz === 1 ? hole : null, ground = spot && adj(spot, from) ? seen(spot) : null;
  const tool = ground && ground.kind === 'none' ? { ...f, via: dz < 0 ? 'rope' : 'shovel', t: spot } : null;
  if (doors.length) {
    const d = pick(doors);
    // A una escalera se entra caminando hacia ella; quien estaba parado y no la tenía delante usó una herramienta.
    if (tool && d.kind === 'step' && !same(d.t, ahead) && !same(d.t, from) && still >= STILL_MS) return tool;
    return { ...f, via: d.kind, t: d.t };
  }
  return tool || { ...f, t: ahead };
}

// Corrige una grabación según lo que dice la persona ("fue con cuerda").
function forced(via, from, to, dir) {
  const dz = to[2] - from[2], bad = (via === 'rope' && dz !== -1) || (via === 'shovel' && dz !== 1); if (bad) return null;
  const t = via === 'rope' ? ropeTile(from, to) : via === 'shovel' ? holeTile(from, to) : dir ? [from[0] + dir[0], from[1] + dir[1], from[2]] : from.slice();
  return { via, t: adj(t, from) ? t : from.slice() };
}

// Votos sobre adónde lleva cada casilla: -1 sube, +1 baja.
//  - lo que dice cada ruta (1);
//  - la otra punta de la misma escalera (2): si T sube, la casilla de encima de T baja, y al revés;
//  - su vecina este/oeste (1): las escaleras suelen tener varias casillas de ancho;
//  - lo comprobado en el juego al pisarla (100).
function knownFloors(routes, learned = null) {
  const m = new Map(), vote = (t, dz, n) => { const k = key(t), v = m.get(k) || { up: 0, down: 0 }; v[dz < 0 ? 'up' : 'down'] += n; m.set(k, v); };
  for (const steps of routes) for (const s of steps) if (s.k === 'f' && s.t && (s.via === 'step' || s.via === 'use')) {
    const dz = Math.sign(s.p[2] - s.t[2]); if (!dz) continue; vote(s.t, dz, 1);
    const other = [s.t[0], s.t[1], s.t[2] + dz]; vote(other, -dz, 2); for (const dx of [-1, 1]) vote([other[0] + dx, other[1], other[2]], -dz, 1);
  }
  if (learned) for (const [k, dz] of learned) vote(k.split(',').map(Number), dz, 100);
  return m;
}
// > 0: lo sabido dice que esa casilla lleva al lado contrario; 0: empate; < 0: coincide.
const doubt = (known, t, dz) => { const v = known.get(key(t)); return v ? (dz < 0 ? v.down - v.up : v.up - v.down) : -1; };
const against = known => (t, dz) => doubt(known, t, dz) > 0;
// Devuelve copia con los cambios de piso mal grabados corregidos. Mismo número de pasos; no guarda nada.
function repair(steps, known) {
  let from = null; const fixed = [];
  const out = steps.map((s, i) => {
    const at = from; if (s.p) from = s.p; if (s.k !== 'f' || !at || s.loose) return s;
    const dz = s.p[2] - at[2]; if (Math.abs(dz) !== 1) return s;
    // Una misma casilla no puede subir y bajar. En empate, la bajada normal de escalera (cae al sur) se respeta.
    const d = s.t && (s.via === 'step' || s.via === 'use') ? doubt(known, s.t, dz) : -1;
    const clash = d > 0 || (d === 0 && !(dz > 0 && s.p[0] === s.t[0] && s.p[1] === s.t[1] + 1));
    if (s.via !== 'auto' && !clash) return s;
    const t = dz < 0 ? ropeTile(at, s.p) : holeTile(at, s.p); if (!adj(t, at) || (clash && same(t, s.t))) return s;
    fixed.push(i); return { ...s, via: dz < 0 ? 'rope' : 'shovel', t };
  });
  return { steps: out, fixed };
}

// Script nativo -> pasos de Viaje. from/to empiezan en 1; si from > to da la vuelta por el final, como el Cavebot.
function importScript(waypoints, { from = 1, to = null } = {}) {
  const w = Array.isArray(waypoints) ? waypoints : [], n = w.length, last = to || n;
  if (!n) return { ok: false, error: 'el Cavebot no tiene ningún script cargado' };
  if (![from, last].every(x => Number.isInteger(x) && x >= 1 && x <= n)) return { ok: false, error: 'los pasos van del 1 al ' + n };
  const order = []; for (let i = from - 1; ; i = (i + 1) % n) { order.push(i); if (i === last - 1 || order.length > n) break; }
  const pos = p => p && isTile([p.x, p.y, p.z]) ? [p.x, p.y, p.z] : null, steps = [], skipped = {}, notes = [], bad = (i, m) => ({ ok: false, error: 'waypoint ' + (i + 1) + ' (' + w[i].type + '): ' + m });
  // Adónde se llega: el siguiente punto con posición, aunque esté justo fuera del tramo elegido.
  const nextOf = k => { for (let j = k + 1; j < order.length; j++) { const p = pos(w[order[j]]); if (p) return p; } for (let j = order[order.length - 1] + 1; j < n; j++) { const p = pos(w[j]); if (p) return p; } return null; };
  let at = null; const stand = p => { if (!steps.length || !same(at, p)) steps.push({ k: 'm', p, r: 0 }); at = p; };
  for (let k = 0; k < order.length; k++) {
    const i = order[k], q = w[i] || {}, p = pos(q), type = q.type, next = nextOf(k);
    if (type === 'delay') { steps.push({ k: 'wait', ms: Math.min(600000, Math.max(0, Math.trunc(Number(q.ms) || 0))) }); continue; }
    if (!p) { skipped[type] = (skipped[type] || 0) + 1; continue; }
    if (at && at[2] !== p[2]) {
      const fx = type === 'walk' ? repair([{ k: 'm', p: at }, { k: 'f', p, via: 'auto', t: null }], new Map()).steps[1] : null;
      if (!fx || fx.via === 'auto') return bad(i, 'está en el piso ' + p[2] + ' y el anterior en el ' + at[2] + ', sin un cambio de piso entre los dos');
      notes.push('waypoint ' + (i + 1) + ': el script no dice cómo se cambia de piso; se usará ' + (fx.via === 'rope' ? 'cuerda' : 'pala')); steps.push({ ...fx, loose: true });
    }
    if (type === 'walk') { steps.push({ k: 'm', p, r: Math.min(5, Math.max(0, Math.trunc(Number(q.precision) || 0))) }); at = p; continue; }
    const other = next && next[2] !== p[2];
    if (type === 'use' && !other) { steps.push({ k: 'u', t: p, door: q.door === true }); at = at || p; continue; }
    const via = { use: 'use', floorChange: 'step', rope: 'rope', shovel: 'shovel', teleport: 'teleport', magicRope: 'spell', levitate: 'levitate' }[type];
    if (!via) { skipped[type] = (skipped[type] || 0) + 1; continue; }
    if (!next) return bad(i, 'es el último y no se sabe adónde llega; añade un waypoint después');
    if (via !== 'teleport' && !other) return bad(i, 'el siguiente waypoint sigue en el mismo piso');
    const f = { k: 'f', p: next, via, t: p, loose: true };
    if (type === 'magicRope') { stand(p); f.t = null; f.words = 'exani tera'; }
    if (type === 'levitate') {
      const d = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] }[String(q.facing || '').charAt(0).toUpperCase()]; if (!d) return bad(i, 'dirección desconocida');
      stand(p); f.t = [p[0] + d[0], p[1] + d[1], p[2]]; f.words = 'exani hur ' + (q.way === 'down' ? 'down' : 'up');
    }
    if (!steps.length) steps.push({ k: 'm', p, r: 1 }); // para poder entrar a la ruta desde aquí
    steps.push(f); at = next;
  }
  if (steps.filter(s => s.p).length < 2) return { ok: false, error: 'ese tramo no tiene recorrido suficiente' };
  const flow = ['if', 'gotoLabel'].filter(t => skipped[t]); if (flow.length) notes.push('los saltos y condiciones del script no se siguen: la ruta va en orden');
  return { ok: true, steps, skipped, notes, used: order.length };
}
const labels = w => (Array.isArray(w) ? w : []).map((p, i) => p && p.type === 'label' ? { name: String(p.name || ''), at: i + 1 } : null).filter(Boolean);
module.exports = { classify, forced, knownFloors, against, repair, importScript, labels, OPENED_MS, SPELL_MS };

},
"./recorder.cjs": function(module, exports, require) {
'use strict';
// Grabador propio de IDA/VUELTA. Observa la posición y el entorno; no lee ni edita el Cavebot.
const { TripRoutes, same, dist } = require('./routes.cjs');
const { classify, forced, knownFloors, against, OPENED_MS, SPELL_MS } = require('./native_waypoints.cjs');
const JUMP = 6;
// Quita del final de IDA el diálogo con el banquero si la persona lo dijo a mano mientras grababa.
function trimManualDeposit(steps, phrases) {
  const said = i => steps[i] && steps[i].k === 'h' && steps[i].type === 'text' ? steps[i].words : null, from = steps.length - phrases.length;
  if (phrases.length && from > 0 && phrases.every((p, n) => said(from + n) === p.toLowerCase())) steps.length = from;
}
class TripRecorder {
  // tileKind([x,y,z]) -> 'step'|'use'|'rope'|'dig'|'none'|null (null = no se sabe)
  constructor(routes, { tileKind = () => null, onChange = () => {}, now = () => Date.now(), bankPhrases = () => [], learned = null } = {}) {
    Object.assign(this, { routes, tileKind, onChange, now, bankPhrases, learned }); this.recording = null; this.backup = null; this.resetMemory();
  }
  resetMemory() { this.sending = null; this.prev = null; this.dir = null; this.around = new Map(); this.opened = new Map(); this.spell = null; this.lastFloor = null; this.movedAt = 0; }
  // Nunca pisa una ruta existente sin overwrite:true (lo decide la persona en el panel).
  start(which, { overwrite = false } = {}) {
    TripRoutes.check(which);
    if (this.recording) return { ok: false, error: 'ya se está grabando ' + this.recording };
    const old = this.routes.get(which);
    if (old.length && !overwrite) return { ok: false, needsConfirm: true, steps: old.length };
    // La ruta anterior solo se reemplaza al Detener con pasos: una grabación vacía no la pierde.
    this.routes.remember(which); this.backup = old; this.steps = []; this.recording = which; this.resetMemory(); this.onChange();
    return { ok: true, recording: which };
  }
  look(pos) {
    const at = this.now(), next = new Map();
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const t = [pos[0] + dx, pos[1] + dy, pos[2]], key = t.join(), kind = this.tileKind(t), before = this.around.get(key);
      // Un agujero que aparece al lado mientras miramos: lo abrió la pala.
      if (before && before.kind !== null && before.kind !== 'step' && kind === 'step') this.opened.set(key, { t, at });
      next.set(key, { t, kind });
    }
    this.around = next;
  }
  sample(pos) {
    if (!this.recording) return false;
    if (!this.prev) { this.steps.push({ k: 'm', p: pos.slice() }); this.prev = pos.slice(); this.movedAt = this.now(); this.look(pos); this.onChange(); return true; }
    if (same(this.prev, pos)) { this.look(pos); return false; }
    const from = this.prev, jump = dist(from, pos);
    // Texto agregado con el botón y todavía saliendo: si viaja, es un barco aunque se haya movido un poco.
    const at0 = this.sending ? this.steps.indexOf(this.sending) : -1; if (at0 >= 0 && from[2] === pos[2] && jump > JUMP && !this.sending.waitMove && this.steps.slice(at0 + 1).every(x => x.k === 'm')) { this.steps.length = at0 + 1; this.sending._at = this.now(); }
    const lastTalk = this.steps[this.steps.length - 1];
    if (from[2] === pos[2] && jump > JUMP && lastTalk && lastTalk.k === 'talk' && !lastTalk.waitMove && this.now() - (lastTalk._at || 0) <= (lastTalk.manual ? 30000 : 10000)) { lastTalk.waitMove = true; lastTalk.p = pos.slice(); }
    else if (from[2] !== pos[2] || jump > JUMP) this.steps.push(this.classify(from, pos));
    else {
      this.steps.push({ k: 'm', p: pos.slice() });
      this.dir = [Math.sign(pos[0] - from[0]), Math.sign(pos[1] - from[1])];
    }
    if (from[2] !== pos[2]) { this.around = new Map(); this.lastFloor = { step: this.steps[this.steps.length - 1], at: this.now(), from: from.slice(), dir: this.dir }; this.dir = null; /* la dirección del otro piso no dice nada de este */ }
    this.prev = pos.slice(); this.movedAt = this.now(); this.look(pos); this.onChange(); return true;
  }
  classify(from, to) {
    const at = this.now(); let words = null;
    if (this.spell && at - this.spell.at <= SPELL_MS) {
      words = this.spell.words; this.spell = null;
      // La hotkey se grabó como paso suelto: se une al cambio de piso para poder comprobarlo.
      const last = this.steps[this.steps.length - 1]; if (last && last.k === 'h' && last.words === words) this.steps.pop();
    }
    const opened = [...this.opened].filter(([, o]) => at - o.at <= OPENED_MS).map(([, o]) => o.t);
    const known = knownFloors([...['ida', 'vuelta', 'escape'].filter(w => w !== this.recording).map(w => this.routes.get(w)), this.steps], this.learned);
    return classify({ from, to, around: [...this.around.values()], opened, dir: this.dir, spell: words, still: at - this.movedAt, against: against(known) });
  }
  // La persona corrige el último cambio de piso de la grabación.
  fixFloor(via) {
    const l = this.lastFloor; if (!this.recording || !l) return { ok: false, error: 'todavía no hay ningún cambio de piso en esta grabación' };
    const c = forced(via, l.from, l.step.p, l.dir); if (!c) return { ok: false, error: via === 'rope' ? 'la cuerda solo sube un piso' : 'la pala solo baja un piso' };
    delete l.step.words; Object.assign(l.step, c); this.onChange(); return { ok: true };
  }
  // Texto dicho por el propio personaje. slot = hotkey de la barra que lo contiene, si existe.
  spoke(text, slot) {
    if (!this.recording || !this.prev || this.sending) return false; // lo que dice el botón ya está en su paso
    const words = String(text || '').trim().toLowerCase(), travel = words.startsWith('exani');
    // Curación y ataque los maneja el bot durante el viaje: no son parte de la ruta.
    if (/^(exura|exori|exevo)\b/.test(words)) return false;
    if (!slot && !travel) {
      if (!words) return false; const at = this.now(), last = this.steps[this.steps.length - 1];
      if (last && last.k === 'talk' && !last.waitMove && at - (last._at || 0) <= 10000) last.lines.push(words);
      else this.steps.push({ k: 'talk', lines: [words], waitMove: false, p: null, _at: at });
      const tt = this.steps[this.steps.length - 1]; if (tt && tt.k === 'talk') tt._at = at; this.onChange(); return true;
    }
    if (travel && this.lastFloor && ['auto', 'rope', 'shovel'].includes(this.lastFloor.step.via) && this.now() - this.lastFloor.at <= SPELL_MS) {
      Object.assign(this.lastFloor.step, { t: null }, classify({ from: this.lastFloor.from, to: this.lastFloor.step.p, spell: words })); this.lastFloor = null; this.onChange(); return true;
    }
    if (travel) this.spell = { words, at: this.now() };
    this.steps.push({ k: 'h', type: slot ? slot.type : 'spell', name: slot ? slot.name : words, words, d: null }); this.onChange(); return true;
  }
  add(step) { if (!this.recording || !this.prev) return { ok: false, error: 'primero pulsa Grabar' }; this.steps.push(step); this.onChange(); return { ok: true }; }
  addHotkey(slot, d = null) { return this.add({ k: 'h', type: slot.type, name: slot.name, words: slot.words || null, d }); }
  addSell(items) { return items.length ? this.add({ k: 'sell', items }) : { ok: false, error: 'escribe al menos un ítem' }; }
  addBank() { return this.recording === 'ida' ? this.add({ k: 'bank' }) : { ok: false, error: 'el banco va dentro de IDA' }; }
  stop() {
    if (!this.recording) return { ok: false, error: 'no se está grabando' };
    const which = this.recording, steps = this.steps;
    // Si la persona depositó a mano al terminar IDA, el banco automático ya lo hace.
    if (which === 'ida') trimManualDeposit(steps, this.bankPhrases());
    this.recording = null; this.steps = null; this.resetMemory();
    if (steps.length < 2) { this.onChange(); return { ok: false, error: 'no se grabó ningún movimiento; se conserva la ruta anterior' }; }
    const r = this.routes.recall(steps); this.routes.set(which, r.steps); this.onChange(true); return { ok: true, which, steps: r.steps.length, recalled: r.found };
  }
  clear(which) {
    TripRoutes.check(which);
    if (this.recording) return { ok: false, error: 'detén la grabación antes de limpiar' };
    this.routes.remember(which); this.routes.set(which, []); this.onChange(true); return { ok: true };
  }
}
module.exports = { TripRecorder };

},
"./player.cjs": function(module, exports, require) {
'use strict';
// Reproductor propio: recorre los pasos en orden comprobando la posición real en cada uno.
const { same, dist } = require('./routes.cjs');
const fail = (code, message) => Object.assign(new Error(message), { code });
const HEAR = 3; // a más casillas un NPC no suele atender
const DEFAULTS = { tickMs: 200, lookahead: 5, resendMs: 1500, stuckMs: 30000, combatMaxMs: 60000, actionMs: 1500, settleMs: 400, talkMs: 2000, joinDist: 7, offlineMs: 10 * 60 * 1000, lostMs: 30000, maxMs: 30 * 60 * 1000 };
class TripPlayer {
  constructor(io, { onStep = () => {}, onNote = () => {}, onLearn = () => {}, onBoat = () => null, ...opts } = {}) { this.io = io; this.onStep = onStep; this.onNote = onNote; this.onLearn = onLearn; this.onBoat = onBoat; this.o = { ...DEFAULTS, ...opts }; this.stopped = false; this.idle = 0; this.reconnects = 0; }
  abort() { this.stopped = true; }
  // Lee el juego. Mientras haya control de presencia no actúa: espera a que la persona responda.
  // Un corte de conexión tampoco cancela el viaje: espera a que el personaje vuelva y sigue donde estaba.
  async look() {
    let cut = null;
    for (;;) {
      if (this.stopped) throw fail('aborted', 'detenido por la persona');
      const s = this.io.snapshot();
      const off = !s || !s.inGame;
      if (!off && s.dead) throw fail('dead', 'el personaje murió');
      if (off || s.lost) {
        const now = this.io.now(); if (!cut) cut = { at: now, off: false };
        if (off && !cut.off) { cut.off = true; this.onNote('Se cortó la conexión: el viaje espera a que el personaje vuelva a entrar.'); this.io.alert('Se cortó la conexión en pleno viaje'); }
        if (now - cut.at >= (cut.off ? this.o.offlineMs : this.o.lostMs)) throw cut.off ? fail('offline', 'el personaje no está en el juego') : fail('lost', 'el motor perdió la lectura del juego');
        await this.io.sleep(500); this.idle += this.io.now() - now; continue;
      }
      if (cut) { // de vuelta: un momento para que cargue el mapa
        const was = cut, now = this.io.now(); cut = null; if (was.off) { this.reconnects++; this.onNote('Conexión recuperada: el viaje sigue.'); await this.io.sleep(3000); }
        this.lastProgress = this.io.now(); this.idle += this.io.now() - now; if (was.off) continue;
      }
      if (!s.presence) return s;
      if (!this.warned) { this.warned = true; this.onNote('Control de presencia: respóndelo en el juego. El viaje espera.'); this.io.alert('Control de presencia'); }
      this.idle += 1000; await this.io.sleep(1000); this.lastProgress = this.io.now();
    }
  }
  async wait(ms) { const end = this.io.now() + ms; while (this.io.now() < end) { await this.look(); await this.io.sleep(Math.min(this.o.tickMs, Math.max(1, end - this.io.now()))); } }
  // Pausa mientras el bot pelea cerca; no eternamente, por si es algo que no ataca.
  // stuck: no avanza. En el camino (pass) solo se para a pelear si lo que hay pegado cierra el paso.
  async combat(s, stuck = false) {
    if (this.o.pass) return this.clearWay(s, stuck);
    const near = x => x.fighting && x.closeHostiles > 0; if (this.o.flee || !near(s) || (this.o.hurry && this.o.hurry())) return s; // huyendo no se para a pelear
    const began = this.io.now(); if (began < this.ignoreCombatUntil) return s;
    this.onNote('Peleando: el viaje espera.');
    while (near(s) && !(this.o.hurry && this.o.hurry())) { // si te ataca un jugador no te quedas quieto
      if (this.io.now() - began > this.o.combatMaxMs) { this.ignoreCombatUntil = this.io.now() + this.o.combatMaxMs; this.onNote('La pelea no termina: sigo caminando.'); break; }
      await this.io.sleep(this.o.tickMs); s = await this.look();
    }
    this.idle += this.io.now() - began; this.lastProgress = this.io.now(); return s;
  }
  // Pelea a ratos cortos: si se abre paso o lo mueven, sigue. Pasado combatMaxMs en el mismo sitio deja de contar como pelea.
  async clearWay(s, stuck) {
    const touching = x => x.fighting && (x.monsters || []).some(m => m.dist <= 1), hurry = () => !!(this.o.hurry && this.o.hurry()); if (!stuck || this.o.flee || !touching(s) || hurry()) return s;
    const at = s.position, began = this.io.now(); if (!this.jam || !same(this.jam.at, at)) this.jam = { at, since: began, told: false };
    if (began - this.jam.since > this.o.combatMaxMs) return s;
    if (!this.jam.told) { this.jam.told = true; this.onNote('Monstruos cerrando el paso: los ataco sin perseguir.'); }
    while (touching(s) && same(s.position, at) && this.io.now() - began < 3000 && !hurry()) { await this.io.sleep(this.o.tickMs); s = await this.look(); }
    this.idle += this.io.now() - began; this.lastProgress = this.io.now(); return s;
  }
  // Se pone lo más cerca que se pueda del NPC y lo sigue si camina. Devuelve la distancia final; null = no se le ve; -1 = ya viajó.
  // Detrás de un mostrador no se llega al lado: se queda en la casilla alcanzable más cercana y espera a que se acerque.
  async nearNpc(who, { gone = () => false, ms = 12000 } = {}) {
    const began = this.io.now(), idle0 = this.idle; let last = null, stillAt = began, sentAt = -Infinity, d = null, seen = false;
    for (;;) {
      const s = await this.look(), at = s.position, now = this.io.now(), spent = now - began - (this.idle - idle0); if (gone(at)) return -1;
      if (!last || !same(last, at)) { last = at; stillAt = now; }
      const n = this.io.npc(who); d = n ? dist(n.p, at) : null;
      if (n) {
        seen = true; if (d <= 1) return d; const c = this.io.closest(n.p), better = c && c.d < d;
        if (!better && d <= HEAR && now - stillAt >= 600) return d;
        if (better && now - sentAt > this.o.resendMs / 2) { await this.io.walk(c.t, at); sentAt = this.io.now(); }
      } else if (!seen && spent >= 2000) return null;
      if (spent >= ms) return d; await this.io.sleep(this.o.tickMs);
    }
  }
  // Paso por el que se puede entrar a la ruta desde pos, sin saltarse ventas ni banco.
  // late: entre dos igual de cerca, el más avanzado (al huir conviene el que queda más cerca del final).
  static entry(steps, pos, max, late = false) {
    let best = null;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]; if (s.k === 'sell' || s.k === 'bank' || (s.k === 'talk' && best)) break; if (!s.p) continue; // no se salta un diálogo si ya hay por dónde entrar antes
      const d = dist(s.p, pos); if (d <= max && (!best || d < best.d || (late && d === best.d))) best = { i, d };
    }
    return best ? best.i : -1;
  }
  async run(steps, { onBank = null } = {}) {
    this.idle = 0; this.ignoreCombatUntil = 0; this.warned = false; this.began = this.lastProgress = this.io.now();
    let s = await this.look(), i = this.o.fromStart ? 0 : TripPlayer.entry(steps, s.position, this.o.joinDist, this.o.flee);
    if (i < 0) { const p = steps.find(x => x.p); throw fail('far', 'el personaje está lejos del inicio de la ruta' + (p ? ' (empieza en ' + p.p.join(',') + ')' : '')); }
    if (steps[i].k === 'f' || steps[i].k === 'talk') i++; // ya está en la llegada de ese cambio de piso o barco
    if (i < steps.length && steps[i].k === 'm' && same(steps[i].p, s.position)) i++;
    while (i < steps.length) {
      if (this.io.now() - this.began - this.idle > this.o.maxMs) throw fail('timeout', 'el viaje tardó demasiado');
      const step = steps[i]; this.onStep(i, steps.length, step);
      if (step.k === 'm') i = await this.walk(steps, i);
      else if (step.k === 'u') { await this.useStep(step); i++; }
      else if (step.k === 'wait') { await this.wait(step.ms); i++; }
      else if (step.k === 'talk') { await this.talkStep(step); i++; }
      else if (step.k === 'f') { await this.floor(step, steps.slice(Math.max(0, i - 2), i).filter(x => x.k === 'm').map(x => x.p)); i++; }
      else if (step.k === 'h') { await this.hotkey(step); i++; }
      else if (step.k === 'sell') { await this.sell(step.items); i++; }
      else { if (onBank) await onBank(); i++; }
      this.lastProgress = this.io.now();
    }
  }
  // Camina por el tramo seguido de pasos 'm'. Devuelve el índice que sigue.
  async walk(steps, i) {
    let end = i; while (end + 1 < steps.length && steps[end + 1].k === 'm') end++;
    let sent = null, sentAt = 0, last = null, movedAt = this.lastProgress = this.io.now(), nearest = Infinity, pushAt = 0, pushFlip = 0;
    for (;;) {
      let s = await this.combat(await this.look(), this.io.now() - movedAt > 1500); const pos = s.position, now = this.io.now();
      const loose = k => Number.isInteger(steps[k].r); // punto importado, separado varias casillas del siguiente
      if (loose(i)) {
        const d = dist(steps[i].p, pos), after = steps[i + 1], exact = after && after.k === 'f' && (after.via === 'spell' || after.via === 'levitate');
        if (d <= (exact ? 0 : steps[i].r) || (d <= 2 && !exact && now - movedAt > 4000)) { i++; nearest = Infinity; this.lastProgress = now; this.onStep(i - 1, steps.length, steps[i - 1]); if (i <= end) continue; }
        else if (d < nearest) { nearest = d; this.lastProgress = now; }
      } else for (let j = Math.min(end, i + this.o.lookahead + 2); j >= i; j--) if (!loose(j) && same(steps[j].p, pos)) { i = j + 1; this.lastProgress = now; this.onStep(j, steps.length, steps[j]); break; }
      if (i > end) return i;
      // El salto que sigue ya lo transportó antes de verlo en la última casilla: continúa desde el otro lado.
      const hop = steps[end + 1]; if (hop && hop.k === 'f' && !hop.loose && (hop.via === 'teleport' || hop.via === 'auto') && end - i <= this.o.lookahead + 2 && hop.p[2] === pos[2] && dist(hop.p, pos) <= 2 && dist(hop.p, steps[end].p) > 15) return end + 1;
      if (!last || !same(last, pos)) { last = pos; movedAt = now; }
      if (steps[i].p[2] !== pos[2]) throw fail('off-route', 'cambió de piso fuera de la ruta');
      if (now - this.lastProgress > this.o.stuckMs) throw fail('stuck', 'atascado en ' + pos.join(',') + ' sin poder llegar a ' + steps[i].p.join(','));
      let j = i; while (!loose(i) && j < end && !loose(j + 1) && j < i + this.o.lookahead && dist(steps[j + 1].p, pos) <= 5) j++;
      const target = steps[j].p, stalled = now - movedAt > this.o.resendMs && now - sentAt > this.o.resendMs;
      if (!sent || stalled || (!same(sent, target) && dist(sent, pos) <= 2)) { await this.io.walk(target, pos); sent = target; sentAt = this.io.now(); }
      // Viaje normal: el clic al mapa no lo movió en 5 s. Un paso con tecla a la casilla grabada, si está pegada.
      if (!this.o.flee && stalled && now - movedAt >= 5000 && now - pushAt >= 2000 && dist(steps[i].p, pos) === 1) { pushAt = now; await this.io.step(steps[i].p[0] - pos[0], steps[i].p[1] - pos[1]); }
      // El clic al mapa rodea parcels/cajas y puede quedarse atascado. Al huir, un paso cardinal hacia el objetivo
      // (tecla de dirección del juego) empuja el obstáculo pequeño si hay sitio y capacidad. Sólo se intenta tras
      // estar realmente detenido; nunca se usa en viajes normales.
      if (this.o.flee && this.o.pushObstacles !== false && stalled && now - movedAt >= 1200 && now - pushAt >= 700) {
        const dx = Math.sign(target[0] - pos[0]), dy = Math.sign(target[1] - pos[1]);
        const dirs = []; if (dx) dirs.push([dx, 0]); if (dy) dirs.push([0, dy]);
        if (dirs.length) { const d = dirs[pushFlip++ % dirs.length]; await this.io.step(d[0], d[1]); pushAt = this.io.now(); }
      }
      await this.io.sleep(this.o.tickMs);
    }
  }
  // Se acerca a una casilla de lado hasta quedar pegado y quieto. Los scripts importados no graban ese paso.
  async approach(t, done = () => false) {
    let sentAt = -Infinity, last = null, stillAt = 0, n = 0; const began = this.io.now(), idle0 = this.idle;
    for (;;) {
      const s = await this.combat(await this.look(), !!last && this.io.now() - stillAt > 1500), at = s.position, now = this.io.now(); if (done(s)) return s;
      if (!last || !same(last, at)) { last = at; stillAt = now; }
      if (dist(t, at) > 12) throw fail('off-route', 'la casilla ' + t.join(',') + ' no está cerca (real ' + at.join(',') + ')');
      if (dist(t, at) <= 1) { if (n === 0 || now - stillAt >= 300) return s; }
      else if (now - began - (this.idle - idle0) > this.o.stuckMs) throw fail('stuck', 'atascado en ' + at.join(',') + ' sin poder llegar junto a ' + t.join(','));
      else if (now - sentAt > this.o.resendMs && now - stillAt >= 300 || !n) { const side = [t[0] - Math.sign(t[0] - at[0]), t[1] - Math.sign(t[1] - at[1]), t[2]]; await this.io.walk(n++ % 2 ? t : side, at); sentAt = this.io.now(); }
      await this.io.sleep(this.o.tickMs);
    }
  }
  // Puerta o palanca. La puerta se da por hecha cuando se puede pasar.
  async useStep(u) {
    for (let n = 0; n < 5; n++) {
      const s = await this.approach(u.t), open = this.io.tileBlocked ? this.io.tileBlocked(u.t) === false : false; if (u.door && open) return;
      const r = await this.io.useTile(u.t[0] - s.position[0], u.t[1] - s.position[1]); if (!r.ok) this.onNote('Reintento de usar: ' + r.error);
      await this.wait(this.o.actionMs); if (r.ok && (!u.door || !this.io.tileBlocked || this.io.tileBlocked(u.t) !== true)) return;
    }
    throw fail('use', 'no se pudo ' + (u.door ? 'abrir la puerta' : 'usar la casilla') + ' en ' + u.t.join(','));
  }
  // Si la casilla grabada ya no es un cambio de piso, el nativo toma la que tenga pegada.
  liveFloor(f) {
    if (!f.t || (f.via !== 'step' && f.via !== 'use') || this.io.tileKind(f.t) !== 'none') return f;
    const c = []; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const t = [f.t[0] + dx, f.t[1] + dy, f.t[2]], k = this.io.tileKind(t); if (k === 'step' || k === 'use') c.push({ t, k, d: Math.max(Math.abs(t[0] - f.p[0]), Math.abs(t[1] - f.p[1])) }); }
    c.sort((a, b) => (a.k === 'step' ? 0 : 1) - (b.k === 'step' ? 0 : 1) || a.d - b.d);
    return c.length ? { ...f, via: c[0].k, t: c[0].t } : f;
  }
  async floor(f, before2 = []) {
    let from = null;
    const arrived = s => !f.loose ? s.position[2] === f.p[2] && dist(s.position, f.p) <= 2
      : f.via === 'teleport' ? !!from && dist(from, s.position) > 3 : s.position[2] === f.p[2];
    let s = await this.combat(await this.look());
    // Si el teleport/entrada ya dejó al personaje en el destino, no enviar ninguna tecla más.
    if (arrived(s)) { await this.wait(this.o.settleMs); return; }
    f = this.liveFloor(f); if (f.t && f.t[2] === s.position[2] && dist(f.t, s.position) > 1) { s = await this.approach(f.t, arrived); if (arrived(s)) { await this.wait(this.o.settleMs); return; } }
    if (!f.loose && f.p[2] === s.position[2] && (f.via === 'teleport' || f.via === 'auto')) return this.jump(f, arrived, before2);
    from = s.position; const before = f.via === 'shovel' && this.io.tileIds ? String(this.io.tileIds(f.t)) : null;
    if (f.t && dist(f.t, from) > 1) throw fail('off-route', 'el cambio de piso no está al lado');
    for (let n = 0; n < 10; n++) {
      s = await this.look(); const at = s.position;
      if (arrived(s)) { await this.wait(this.o.settleMs); s = await this.look(); if (arrived(s)) return; throw fail('off-route', 'el piso cambió durante el asentamiento; esperado ' + f.p.join(',') + ' real ' + s.position.join(',')); }
      if (at[2] !== from[2]) throw fail('off-route', 'llegó a un piso distinto del grabado (esperado ' + f.p.join(',') + ', real ' + at.join(',') + ', intento ' + (n + 1) + ')');
      if (f.t && dist(f.t, s.position) > 1) throw fail('off-route', 'se alejó del cambio de piso: esperado ' + f.p.join(',') + ', real ' + at.join(','));
      const d = f.t ? [f.t[0] - at[0], f.t[1] - at[1]] : [0, 0]; let r;
      const tool = async name => { const slot = this.io.findTool(name); if (!slot) throw fail('no-hotkey', 'falta la hotkey de ' + (name === 'rope' ? 'cuerda' : 'pala') + ' (modo crosshair)'); return this.io.useAt(slot, d[0], d[1]); };
      const step = () => d[0] || d[1] ? this.io.step(d[0], d[1]) : this.io.useTile(0, 0);
      const kind = f.t ? this.io.tileKind(f.t) : null, use = (f.via === 'use' && kind !== 'step') || (f.via === 'step' && kind === 'use');
      // Se grabó con el agujero abierto y ahora está tapado: primero la pala.
      const buried = f.via === 'step' && kind === 'dig' && f.p[2] > at[2];
      if (f.via === 'spell') r = await this.say(f.words);
      else if (buried) r = await tool('shovel');
      else if (f.via === 'levitate') {
        const dir = [[0, -1], [1, 0], [0, 1], [-1, 0]].findIndex(x => x[0] === d[0] && x[1] === d[1]); if (dir < 0) throw fail('off-route', 'no está en la casilla del levitate');
        r = await this.io.turn(dir); if (r.ok) { await this.wait(300); r = await this.say(f.words); }
      } else if (use) r = await this.io.useTile(d[0], d[1]);
      else if (f.via === 'rope') r = await tool('rope');
      else if (f.via === 'shovel') {
        // Agujero abierto: entrar. Si el suelo cambió tras cavar pero el juego no lo marca, también se entra.
        const open = kind === 'step' || (n > 0 && this.io.tileIds && String(this.io.tileIds(f.t)) !== before) || (kind === null && n % 2 === 1) || n % 3 === 2;
        r = open ? await step() : await tool('shovel');
      }
      else if (f.via === 'auto' && n % 2) r = await this.io.useTile(d[0], d[1]);
      else r = await step();
      if (!r.ok) this.onNote('Reintento de cambio de piso: ' + r.error);
      // Un solo input por intento: se espera todo el timeout sin reenviar teclas mientras el servidor procesa la transición.
      const until = this.io.now() + this.o.actionMs;
      while (this.io.now() < until) {
        await this.io.sleep(Math.min(this.o.tickMs, Math.max(1, until - this.io.now()))); s = await this.look();
        if (arrived(s)) { await this.wait(this.o.settleMs); s = await this.look(); if (arrived(s)) return; throw fail('off-route', 'el piso cambió durante el asentamiento; esperado ' + f.p.join(',') + ' real ' + s.position.join(',')); }
        if (s.position[2] !== at[2] && f.t && (f.via === 'step' || f.via === 'use') && Math.sign(s.position[2] - at[2]) === -Math.sign(f.p[2] - at[2])) this.onLearn(f.t, Math.sign(s.position[2] - at[2]));
        if (s.position[2] !== at[2]) throw fail('off-route', 'llegó a un piso distinto del grabado (esperado ' + f.p.join(',') + ', real ' + s.position.join(',') + ', intento ' + (n + 1) + ')');
      }
      s = await this.combat(s, true);
      if (!same(s.position, from) && f.via !== 'step' && f.via !== 'teleport') { await this.io.walk(from, s.position); await this.wait(this.o.actionMs); s = await this.look(); }
      if (f.t && dist(f.t, s.position) > 1) throw fail('off-route', 'se alejó del cambio de piso: esperado ' + f.p.join(',') + ', real ' + s.position.join(','));
    }
    throw fail('floor', 'no se logró el cambio de piso (' + f.via + ') en ' + from.join(',') + (f.via === 'teleport' && f.p[2] === from[2] ? '. Si ahí te lleva un capitán, escribe sus frases en BARCOS' : ''));
  }
  // Salto en el mismo piso: se cruza pisando la casilla. Si pisándola no pasa nada, ahí lleva un capitán.
  // Nunca "usa" la casilla propia: eso era un clic derecho sobre el personaje.
  // La casilla grabada del salto es una suposición (la siguiente en la dirección en que se caminaba): la que transporta
  // suele ser la última pisada. Si no cruza, sale de ella y la vuelve a pisar.
  async jump(f, arrived, before2 = []) {
    const home = before2.length ? before2[before2.length - 1] : null, back = home && f.t && home[2] === f.t[2] && dist(home, f.t) <= 1 && !same(home, f.t) ? home : null;
    let again = false;
    let stood = !f.t;
    const seen = async ms => { for (const until = this.io.now() + ms; ;) { const s = await this.look(); if (arrived(s)) { await this.wait(this.o.settleMs); return true; } if (f.t && same(s.position, f.t)) stood = true; if (this.io.now() >= until) return false; await this.io.sleep(this.o.tickMs); } };
    for (let n = 0; f.t && n < 3; n++) {
      if (n && back && await this.restep(back, before2[before2.length - 2], f.t, seen, () => { again = true; })) return;
      let s = await this.combat(await this.look(), n > 0), at = s.position; if (arrived(s)) return;
      if (same(at, f.t)) { // ya está encima: sale y vuelve a entrar
        const side = [[-1, 0], [1, 0], [0, -1], [0, 1]].find(d => !this.io.tileBlocked || this.io.tileBlocked([at[0] + d[0], at[1] + d[1], at[2]]) === false) || [-1, 0];
        await this.io.step(side[0], side[1]); if (await seen(1000)) return; at = (await this.look()).position;
      }
      if (dist(f.t, at) > 1) { s = await this.approach(f.t, arrived); if (arrived(s)) return; at = s.position; }
      if (!same(at, f.t)) await this.io.step(f.t[0] - at[0], f.t[1] - at[1]);
      if (await seen(2500)) return;
    }
    if (back && await this.restep(back, before2[before2.length - 2], f.t, seen, () => { again = true; })) return;
    const where = (f.t || (await this.look()).position).join(',');
    if (!stood) throw fail('floor', 'no se pudo pisar la casilla del salto en ' + where + (again ? '; también volví a pisar ' + back.join(',') + ' y no cruzó' : ''));
    const lines = this.onBoat(f);
    if (lines && lines.length) { this.onNote('Pisando no se cruza: hablo con el capitán.'); return this.talkStep({ k: 'talk', lines, waitMove: true, p: f.p }); }
    throw fail('boat', 'en ' + where + ' no se cruza pisando: ahí te lleva un capitán. Escribe sus frases en BARCOS y pulsa Guardar');
  }
  // Sale de la casilla (por donde vino, o por otra libre que no sea un cambio de piso) y vuelve a entrar. true = cruzó.
  async restep(home, came, avoid, seen, done) {
    const go = async to => {
      const s = await this.combat(await this.look(), true), at = s.position; if (same(at, to)) return true; if (at[2] !== to[2] || dist(at, to) > 6) return false;
      if (dist(at, to) === 1) await this.io.step(to[0] - at[0], to[1] - at[1]); else await this.io.walk(to, at);
      for (const until = this.io.now() + 2000; this.io.now() < until;) { const p = (await this.look()).position; if (same(p, to)) return true; if (p[2] !== to[2] || dist(p, to) > 6) return false; await this.io.sleep(this.o.tickMs); }
      return false;
    };
    if (await seen(0)) return true;
    if (same((await this.look()).position, home)) {
      const free = t => !same(t, avoid) && (!this.io.tileBlocked || this.io.tileBlocked(t) === false) && ['none', null].includes(this.io.tileKind(t));
      const near = [[0, 1], [-1, 0], [1, 0], [0, -1], [-1, 1], [1, 1], [-1, -1], [1, -1]].map(d => [home[0] + d[0], home[1] + d[1], home[2]]);
      const sides = [...(came && came[2] === home[2] && dist(came, home) === 1 ? [came] : []), ...near].filter(free); let out = false;
      for (const t of sides.slice(0, 3)) { if (await go(t)) { out = true; break; } if (await seen(0)) return true; }
      if (!out) return false;
    }
    this.onNote('El salto no cruzó: vuelvo a pisar ' + home.join(',') + '.');
    if (await go(home)) done(); return seen(2500);
  }
  async say(text) { return await this.io.chat(text); }
  // Diálogo de NPC grabado (hi / carlin / yes…). Si waitMove=true es un barco: espera el teletransporte.
  async talkStep(step) {
    const home = (await this.look()).position;
    // Alejarse unas casillas no es viajar: Target en "follow" puede arrastrarlo mientras habla.
    const away = at => step.p ? dist(at, step.p) <= 3 && dist(at, step.p) < dist(at, home) || at[2] !== home[2] || dist(at, home) > 15 : at[2] !== home[2] || dist(at, home) > 6;
    const travelled = async ms => {
      for (const until = this.io.now() + ms; ;) { if (away((await this.look()).position)) { await this.wait(this.o.settleMs); return true; } if (this.io.now() >= until) return false; await this.io.sleep(this.o.tickMs); }
    };
    // Termina la pelea y vuelve junto al NPC. true = ya viajó.
    const back = async () => {
      for (let sentAt = -Infinity, until = this.io.now() + 15000; ;) {
        const idle = this.idle, s = await this.combat(await this.look()), at = s.position, now = this.io.now(); until += this.idle - idle;
        if (step.waitMove && away(at)) return true; if (same(at, home) || now >= until) return false;
        if (now - sentAt > this.o.resendMs) { await this.io.walk(home, at); sentAt = now; } await this.io.sleep(this.o.tickMs);
      }
    };
    // Con el nombre del NPC se camina hasta él; si no se le ve, se habla desde el lugar grabado.
    const boat = step.waitMove === true, who = step.who || '', gone = at => boat && away(at); let far = '';
    const ready = async () => {
      if (!who) return back(); const d = await this.nearNpc(who, { gone }); if (d === -1) return true;
      if (d === null) { far = '; no se ve a ' + who; this.onNote('No veo a ' + who + ': hablo desde el lugar grabado.'); return back(); }
      far = d > 1 ? '; ' + who + ' estaba a ' + d + ' casillas' : ''; if (d > HEAR) this.onNote(who + ' está a ' + d + ' casillas y no puedo acercarme más.'); return false;
    };
    const landed = async () => {
      const at = (await this.look()).position; if (step.p && dist(at, step.p) > 15) throw fail('boat', 'el barco llevó a otro lugar: esperado ' + step.p.join(',') + ', real ' + at.join(',') + '. Revisa las frases'); if (boat) this.onNote('Barco confirmado: ahora en ' + at.join(',') + '.');
    };
    for (let n = 0; n < (boat ? who ? 3 : 2 : 1); n++) {
      if (await ready()) return landed();
      if (n) this.onNote('El barco no salió: repito las frases junto al capitán.');
      for (const line of step.lines) {
        const at = (await this.look()).position; if (gone(at)) break;
        const npc = who && this.io.npc(who); if (npc && dist(npc.p, at) > HEAR && await this.nearNpc(who, { gone, ms: 5000 }) === -1) break; // se alejó caminando
        await this.talk(line); await this.io.sleep(500);
      }
      if (!boat) return; if (await travelled(step.t || who ? 10000 : 20000)) return landed();
      if (n || !step.t) continue; // se grabó como salto: puede ser un teleport que se cruza pisando
      if (await back()) return landed(); const at = (await this.look()).position, d = [step.t[0] - at[0], step.t[1] - at[1]];
      if ((d[0] || d[1]) && dist(step.t, at) === 1) { await this.io.step(d[0], d[1]); if (await travelled(3000)) { this.onNote('Ahí no hay capitán: se cruza pisando. Borra las frases de ese barco para no perder tiempo.'); return; } }
    }
    throw fail('boat', 'el barco no cambió de zona después de: ' + step.lines.join(' / ') + far);
  }
  async talk(text) { // con reintento corto: el juego puede estar ocupado un instante
    let r; for (let n = 0; n < 3; n++) { await this.look(); r = await this.say(text); if (r.ok) { await this.wait(this.o.talkMs); return; } await this.wait(this.o.talkMs); }
    throw fail('talk', 'no se pudo decir "' + text + '": ' + r.error);
  }
  // Una sola hotkey que contiene todo el diálogo; se da tiempo para cada línea.
  async talkAll(n, lines) {
    const slot = this.io.textSlot(n); if (!slot) throw fail('no-hotkey', 'la hotkey del banquero ya no está en la barra');
    await this.look(); const r = await this.io.press(slot); if (!r.ok) throw fail('talk', 'falló la hotkey del banquero: ' + r.error);
    await this.wait(this.o.talkMs * Math.max(1, lines));
  }
  async hotkey(h) {
    const slot = this.io.findHotkey(h); if (!slot) throw fail('no-hotkey', 'falta la hotkey "' + h.name + '"');
    await this.combat(await this.look());
    const r = h.d ? await this.io.useAt(slot, h.d[0], h.d[1]) : await this.io.press(slot);
    if (!r.ok) throw fail('hotkey', 'falló la hotkey "' + h.name + '": ' + r.error);
    await this.wait(this.o.talkMs);
  }
  async sell(items) { await this.talk('hi'); for (const it of items) { await this.talk('sell all ' + it); await this.talk('yes'); } }
}
module.exports = { TripPlayer, fail, HEAR };

},
"./escape_approach.cjs": function(module, exports, require) {
'use strict';
// Acercamiento al inicio de ESCAPE usando los puntos del script de Cavebot como camino conocido.
// Módulo puro: lee posiciones y devuelve posiciones. No ejecuta, copia ni modifica el script.
const { isTile, dist } = require('./routes.cjs');
const { TripPlayer } = require('./player.cjs');
const JOIN = 30, NEAR = 7, LINE = 3, SHORTCUT = 5, GUESS = 1.5, UNPROVEN = 4, CROSS = 20, MAX_POINTS = 1000;
const PASSIVE = new Set(['label', 'delay', 'if', 'lureStart', 'lureEnd']);
const MESSAGES = {
  'already-near': 'ya se puede entrar a ESCAPE desde aquí', 'bad-position': 'no se conoce la posición del personaje',
  'no-escape': 'la ruta ESCAPE está vacía o no tiene posiciones', 'no-script': 'no hay script de Cavebot con posiciones',
  'off-path': 'el personaje está lejos del recorrido de Cavebot o en otro piso', 'no-connection': 'el recorrido de Cavebot no llega a la ruta ESCAPE'
};
const valid = p => isTile(p) && p[0] >= 0 && p[0] <= 65535 && p[1] >= 0 && p[1] <= 65535 && p[2] >= 0 && p[2] <= 15;
const failed = reason => ({ ok: false, mode: null, path: [], entryIndex: -1, entryPoint: null, length: 0, remaining: null, crossings: [], reason, message: MESSAGES[reason] });
function tileOf(w) {
  const p = Array.isArray(w) ? w : w && typeof w === 'object' ? (Array.isArray(w.p) ? w.p : [w.x, w.y, w.z]) : null;
  return valid(p) ? p.slice() : null;
}
// Puntos donde se puede estar de pie y tramos conocidos entre ellos. Las casillas de escalera, cuerda, pala,
// teleport o "usar" nunca son puntos: pisarlas huyendo podría cambiar de piso.
function readScript(input, loop) {
  const list = Array.isArray(input) ? input : input && Array.isArray(input.waypoints) ? input.waypoints : [];
  const points = [], links = [], labels = new Map(), gotos = []; let prev = -1, special = null, pending = [], broken = false;
  for (const w of list.slice(0, MAX_POINTS)) {
    const type = w && !Array.isArray(w) && typeof w === 'object' && typeof w.type === 'string' ? w.type : 'walk';
    if (type === 'label') pending.push(String(w.name).toLowerCase());
    if (PASSIVE.has(type)) continue;
    // Después de un salto a una etiqueta, el punto siguiente de la lista no viene del anterior.
    if (type === 'gotoLabel') { if (prev >= 0) gotos.push([prev, String(w.name).toLowerCase(), special]); prev = -1; special = null; broken = true; continue; }
    const p = tileOf(w); if (!p) { prev = -1; special = null; broken = true; continue; }
    if (type !== 'walk') { if (!(type === 'use' && w.door === true)) special = p; continue; }
    const i = points.push(p) - 1; for (const l of pending) if (!labels.has(l)) labels.set(l, i); pending = [];
    if (prev >= 0) links.push({ a: prev, b: i, special, dir: 1, factor: 1 }); else if (i === 0) broken = broken || special !== null;
    prev = i; special = null;
  }
  for (const [a, name, s] of gotos) if (labels.has(name) && labels.get(name) !== a) links.push({ a, b: labels.get(name), special: s, dir: 0, factor: 1 });
  // El Cavebot vuelve del último punto al primero. Ese tramo no está grabado: si es largo pesa más, y a más de 30 no se usa.
  const last = points.length - 1;
  if (loop && last > 1 && prev === last && !special && !broken && dist(points[last], points[0]) <= JOIN) links.push({ a: last, b: 0, special: null, dir: 1, closing: true, factor: dist(points[last], points[0]) <= SHORTCUT ? 1 : UNPROVEN });
  return { points, links };
}
// ¿Está pos junto a la línea recta entre a y b?
function onSegment(pos, a, b) {
  const n = dist(a, b); if (pos[2] !== a[2] || n === Infinity) return false;
  for (let k = 0; k <= n; k++) if (dist(pos, [Math.round(a[0] + (b[0] - a[0]) * k / (n || 1)), Math.round(a[1] + (b[1] - a[1]) * k / (n || 1)), a[2]]) <= LINE) return true;
  return false;
}
function planApproach(options) {
  const o = options && typeof options === 'object' ? options : {}, current = o.current, floors = o.floors !== false;
  const max = Number.isFinite(o.joinDist) && o.joinDist >= 0 ? o.joinDist : JOIN;
  if (!valid(current)) return failed('bad-position');
  // Mismos índices que recibió; lo inválido queda como paso sin posición.
  const steps = (Array.isArray(o.escapeSteps) ? o.escapeSteps : []).map(s => s && typeof s === 'object' && (s.k === 'sell' || s.k === 'bank' || isTile(s.p)) ? s : {});
  if (!steps.some(s => s.p)) return failed('no-escape');
  const entry = p => TripPlayer.entry(steps, p, max, true); // la misma regla que usa ESCAPE
  const direct = entry(current);
  if (direct >= 0) return { ok: true, mode: 'direct', path: [], entryIndex: direct, entryPoint: steps[direct].p.slice(), length: 0, remaining: dist(steps[direct].p, current), crossings: [], reason: 'already-near', message: MESSAGES['already-near'] };
  const { points, links } = readScript(o.huntPoints, o.loop !== false);
  if (!points.length) return failed('no-script');
  // true = se puede, false = no se puede, null = sin opinión (también si falla).
  const ask = (a, b) => { if (typeof o.canTraverse !== 'function') return null; try { const r = o.canTraverse(a.slice(), b.slice()); return typeof r === 'boolean' ? r : null; } catch { return null; } };
  const edges = points.map(() => []), known = new Set();
  for (const l of links) {
    const a = points[l.a], b = points[l.b], crossing = l.special !== null || a[2] !== b[2]; known.add(l.a + ',' + l.b).add(l.b + ',' + l.a);
    if (crossing) {
      if (!floors) continue;
      const cost = CROSS + Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
      edges[l.a].push({ to: l.b, cost, dir: l.dir, tile: l.special, crossing });
      // Al revés no se da por hecho: por un hoyo se baja, pero no se sube sin cuerda.
      edges[l.b].push({ to: l.a, cost, dir: -l.dir, tile: l.special, crossing, strict: true });
    } else { const cost = dist(a, b) * l.factor; edges[l.a].push({ to: l.b, cost, dir: l.dir }); edges[l.b].push({ to: l.a, cost, dir: -l.dir }); }
  }
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
    const d = dist(points[i], points[j]); if (d > SHORTCUT || known.has(i + ',' + j)) continue;
    edges[i].push({ to: j, cost: d * GUESS, dir: 0 }); edges[j].push({ to: i, cost: d * GUESS, dir: 0 });
  }
  // Primer tramo: puntos cercanos y los dos extremos del tramo que se estaba recorriendo.
  const cost = points.map(() => Infinity), from = points.map(() => null), done = points.map(() => false);
  const start = (i, factor) => { const d = dist(points[i], current); if (d <= JOIN && ask(current, points[i]) !== false) cost[i] = Math.min(cost[i], d * factor); };
  points.forEach((p, i) => { if (dist(p, current) <= NEAR) start(i, GUESS); });
  for (const l of links) if (!l.special && !l.closing && onSegment(current, points[l.a], points[l.b])) { start(l.a, 1); start(l.b, 1); }
  if (!cost.some(c => c < Infinity)) for (const [i] of points.map((p, i) => [i, dist(p, current)]).filter(x => x[1] <= JOIN).sort((x, y) => x[1] - y[1])) { start(i, GUESS); if (cost[i] < Infinity) break; }
  if (!cost.some(c => c < Infinity)) return failed('off-path');
  // Camino más corto. El último trecho hasta ESCAPE va en línea recta sin comprobar: por eso pesa más.
  let best = null;
  for (;;) {
    let i = -1; for (let k = 0; k < points.length; k++) if (!done[k] && cost[k] < Infinity && (i < 0 || cost[k] < cost[i])) i = k;
    if (i < 0 || (best && cost[i] >= best.total)) break; done[i] = true;
    const e = entry(points[i]); if (e >= 0) { const total = cost[i] + dist(steps[e].p, points[i]) * GUESS; if (!best || total < best.total) best = { i, e, total }; }
    for (const g of edges[i]) {
      if (done[g.to] || cost[i] + g.cost >= cost[g.to]) continue;
      const may = ask(points[i], points[g.to]); if (may === false || (g.strict && may !== true)) continue;
      cost[g.to] = cost[i] + g.cost; from[g.to] = { i, g };
    }
  }
  if (!best) return failed('no-connection');
  const order = [], used = []; for (let i = best.i; ; i = from[i].i) { order.unshift(i); if (!from[i]) break; used.unshift(from[i].g); }
  const path = [], crossings = []; let length = 0, at = current;
  order.forEach((i, n) => {
    const p = points[i], g = n ? used[n - 1] : null;
    if (g && g.crossing) crossings.push({ index: path.length, from: at.slice(), to: p.slice(), tile: g.tile ? g.tile.slice() : null }); else length += dist(at, p);
    if (path.length && dist(at, p) === 0) return; path.push(p.slice()); at = p;
  });
  const ahead = used.some(g => g.dir > 0), back = used.some(g => g.dir < 0);
  return { ok: true, mode: ahead && back ? 'mixed' : ahead ? 'forward' : back ? 'backward' : 'near', path, entryIndex: best.e, entryPoint: steps[best.e].p.slice(), length, remaining: dist(steps[best.e].p, at), crossings, reason: 'approach', message: 'acercamiento por el recorrido de Cavebot: ' + path.length + ' puntos, ' + length + ' casillas' };
}
module.exports = { planApproach };

},
"./bank.cjs": function(module, exports, require) {
'use strict';
const { fail } = require('./player.cjs');
const PHRASES = ['hi', 'deposit all', 'yes'];
// Una frase por línea; cada una se envía por separado y en ese orden. Las líneas vacías no cuentan.
const parsePhrases = v => (Array.isArray(v) ? v : String(v == null ? '' : v).split(/\r?\n/)).map(x => String(x).trim().replace(/\s+/g, ' ')).filter(x => x && x.length <= 120).slice(0, 20);
// Deposita y comprueba que el oro bajó de verdad. Si no puede comprobarlo, falla: no se sigue el viaje.
async function depositAll(io, player, { phrases = PHRASES, slot = null, expectGold = false, verifyMs = 6000, who = '', tries = who ? 3 : 2 } = {}) {
  let far = ''; // antes de cada intento, lo más cerca posible del banquero
  const near = async () => { if (!who) return; const d = await player.nearNpc(who); far = d === null ? '; no se ve a ' + who : d > 1 ? '; ' + who + ' estaba a ' + d + ' casillas' : ''; if (d === null) player.onNote('No veo a ' + who + ': hablo desde aquí.'); };
  const before = await player.look();
  if (before.unknownGoldStacks > 0) throw fail('bank', 'hay oro con cantidad ilegible; no puedo comprobar el depósito');
  // Tras reconectar las mochilas pueden estar cerradas y el oro no se ve: se deposita igual, sin poder comprobarlo.
  const blind = { ok: true, deposited: null, blind: true };
  if (before.gold === 0) {
    if (player.reconnects > 0) { await near(); for (const text of phrases) await player.talk(text); return blind; }
    if (expectGold) throw fail('bank', 'ya no veo el oro que inició el viaje; ¿se cerró una mochila?');
    return { ok: true, deposited: 0, skipped: true };
  }
  const cuts = player.reconnects;
  for (let n = 0; n < tries; n++) {
    await near(); for (const text of phrases) await player.talk(text); // siempre chat directo, nunca hotkey
    const until = io.now() + verifyMs;
    do {
      const s = await player.look();
      // Una mochila cerrada también "baja" el oro visible: eso no cuenta como depósito.
      const bagsOpen = before.openContainers.every(c => s.openContainers.includes(c));
      if (bagsOpen && s.unknownGoldStacks === 0 && s.gold < before.gold) return { ok: true, deposited: before.gold - s.gold };
      await io.sleep(250);
    } while (io.now() < until);
  }
  if (player.reconnects > cuts && !before.openContainers.every(c => io.snapshot().openContainers.includes(c))) return blind;
  throw fail('bank', 'el oro no bajó después de decir: ' + phrases.join(' / ') + far);
}
module.exports = { depositAll, PHRASES, parsePhrases };

},
"./escape.cjs": function(module, exports, require) {
'use strict';
// Escapatoria de PK: misma condición que la alarma "PK en pantalla" -> apaga Cavebot y combate, pone la
// curación propia de escape en el Healing del motor, recorre la ruta ESCAPE y al final devuelve lo de la persona.
const { TripPlayer } = require('./player.cjs');
const { dist, endOf } = require('./routes.cjs');
const { planApproach } = require('./escape_approach.cjs');
// Todo lo que camina, gasta mana o compite por usar cosas: huir va primero.
const OTHERS = ['target', 'attack', 'loot', 'runemaker', 'healfriends', 'general'], SUPPORT = ['paralyze', 'shield', 'haste', 'invisible', 'poison'];
const HIT = /^You lose \d+ (?:hitpoints?|mana) due to an attack by (.+?)\.?$/i, HIT_MS = 10000, GRUDGE_MS = 300000, SEEN_MS = 30000;
const CLEAR_MS = 15000, RETRY_MS = 3000, TAKEOVER_MS = 2000, MAX_FAILS = 5, JOIN = 30, FATAL = new Set(['aborted', 'dead', 'offline']);
// Hasta qué distancia se deja el Cavebot para entrar a la ruta en línea recta. Primero lo más pegado posible:
// los waypoints son camino comprobado; la línea recta puede tener paredes.
const HOPS = [3, 7, 15, JOIN];
const clone = v => JSON.parse(JSON.stringify(v));
const int = (v, lo, hi, def) => { const n = Math.trunc(Number(v)); return v === '' || v === null || !Number.isFinite(n) ? def : Math.min(hi, Math.max(lo, n)); };
const str = v => String(v == null ? '' : v).trim().slice(0, 60);
// Misma forma que "healing" en la configuración del motor.
function cleanHealing(h) {
  const o = h && typeof h === 'object' ? h : {}, list = v => (Array.isArray(v) ? v : []).filter(x => x && typeof x === 'object').slice(0, 12), support = {};
  for (const k of SUPPORT) { const s = o.support && o.support[k] || {}; support[k] = { on: s.on === true, words: str(s.words), every: int(s.every, 0, 600, 0) }; if (k === 'shield') support[k].hp = int(s.hp, 1, 100, 100); }
  return {
    heals: list(o.heals).map(x => ({ on: x.on !== false, words: str(x.words), hp: int(x.hp, 1, 99, 70) })).filter(x => x.words),
    items: list(o.items).map(x => ({ on: x.on !== false, name: str(x.name), when: ['hp', 'mp', 'poison'].includes(x.when) ? x.when : 'hp', below: int(x.below, 1, 99, 50) })).filter(x => x.name),
    support
  };
}
const cleanSettings = v => ({ on: !!v && v.on === true, healing: cleanHealing(v && v.healing) });
class Escape {
  constructor(service) { this.service = service; this.io = service.io; this.load(null, null); }
  // backup = lo que había antes de huir. Se guarda en disco: si el programa se cierra a medias, se recupera.
  load(settings, backup) { this.settings = cleanSettings(settings); this.backup = backup && backup.healing ? backup : null; this.active = false; this.clearSince = null; this.retryAt = null; this.hits = new Map(); this.met = new Map(); this.lastHit = -Infinity; this.noted = -Infinity; }
  configure(patch) { this.settings = cleanSettings({ ...this.settings, ...patch }); this.service.save(); this.service.onChange(); }
  guarded() { return this.active || this.backup !== null; }
  hasHealing() { const h = this.settings.healing; return h.heals.some(x => x.on) || h.items.some(x => x.on); }
  healingReady() { if (!this.hasHealing()) return false; const h = this.settings.healing, bar = this.io.hotbar(); if (!bar.length) return true; for (const x of h.heals) if (x.on && !this.io.findSpoken(x.words)) return false; for (const x of h.items) if (x.on && !bar.some(s => s.type === 'object' && str(s.name).toLowerCase() === x.name.toLowerCase())) return false; return true; }
  copyHealing() { this.configure({ healing: this.io.getConfig().healing }); }
  // blocking: impide huir. notes: conviene arreglarlo, pero huye igual.
  problems() {
    const pk = this.io.pkAlarm(), blocking = this.service.problems(['escape']), notes = [], bar = this.io.hotbar(), h = this.settings.healing;
    if (!pk.enabled) blocking.push('enciende la alarma "PK en pantalla"');
    if (!this.reaches()) notes.push('el recorrido de Cavebot no pasa a ' + JOIN + ' casillas de ESCAPE en el mismo piso: desde lejos no podrá llegar');
    if (!this.hasHealing()) notes.push('sin curación de escape: se usará tu Healing normal');
    else if (!this.healingReady()) notes.push('curación de escape no disponible en la barra: se conservará tu Healing normal');
    if (bar.length) {
      for (const x of h.heals) if (x.on && !this.io.findSpoken(x.words)) notes.push('"' + x.words + '" no está en la barra del juego');
      for (const x of h.items) if (x.on && !bar.some(s => s.type === 'object' && str(s.name).toLowerCase() === x.name.toLowerCase())) notes.push('"' + x.name + '" no está en la barra del juego');
    }
    return { blocking, notes };
  }
  // ¿El script cargado conecta con ESCAPE? Se recuerda hasta que cambie uno de los dos.
  reaches() {
    const pts = this.io.huntPoints(), steps = this.service.routes.escape, c = this.checked; if (!pts || !pts.length || steps.length < 2) return true;
    if (c && c.pts === pts && c.n === pts.length && c.steps === steps && c.m === steps.length) return c.ok;
    const w = pts.find(p => p && p.type === 'walk'), r = w ? planApproach({ huntPoints: pts, current: [w.x, w.y, w.z], escapeSteps: steps, joinDist: JOIN, floors: false }) : null;
    this.checked = { pts, n: pts.length, steps, m: steps.length, ok: !r || r.reason !== 'no-connection' }; return this.checked.ok;
  }
  // Lejos de ESCAPE: camina por los puntos del script cargado hasta poder entrar. Devuelve el plan.
  async approach(steps, avoid, player, flee = true) {
    const v = this.service, here = this.io.pkAlarm().position, key = (a, b) => a.join() + '>' + b.join();
    const make = () => { let r = null; for (const joinDist of HOPS) { r = planApproach({ huntPoints: this.io.huntPoints(), current: here, escapeSteps: steps, joinDist, floors: false, canTraverse: (a, b) => avoid.has(key(a, b)) ? false : null }); if (r.ok) break; } return r; };
    let plan = make(); if (!plan.ok && avoid.size) { avoid.clear(); plan = make(); }
    if (!plan.ok || !plan.path.length) return plan;
    v.say('Acercándose a ' + (flee ? 'ESCAPE' : 'la ruta') + ' por los waypoints del Cavebot: ' + plan.path.length + ' puntos, ' + plan.length + ' casillas; el último queda a ' + plan.remaining + '.');
    // Los puntos del script están separados: va uno por uno y con más margen de tiempo.
    const walker = v.player = new TripPlayer(this.io, { ...v.playerOptions, flee, pass: !flee, fromStart: true, stuckMs: 20000, lookahead: 0, onStep: (i, n) => { v.progress = [i + 1, n]; v.onChange(); }, onNote: t => v.say(t), onLearn: (t, dz) => v.learn(t, dz) });
    try { await walker.run(plan.path.map(p => ({ k: 'm', p, r: 1 }))); } catch (e) {
      // Atascado: el siguiente intento evita ese tramo si hay otro camino.
      if (e.code === 'stuck') { const now = this.io.pkAlarm().position; let i = 0; plan.path.forEach((p, n) => { if (dist(p, now) < dist(plan.path[i], now)) i = n; }); for (const n of [i, i + 1]) if (plan.path[n]) avoid.add(key(n ? plan.path[n - 1] : here, plan.path[n])); }
      throw e;
    } finally { if (v.player === walker) v.player = player; }
    if (flee && this.cancelled) throw Object.assign(new Error('detenido por la persona'), { code: 'aborted' });
    return plan;
  }
  protect() {
    const own = this.healingReady(), first = this.backup === null, old = this.io.getConfig(), saved = { healing: old.healing, on: {}, pause: [] };
    this.io.changeConfig(c => {
      c.cavebot.on = false;
      if (own) c.healing = { ...clone(this.settings.healing), on: true, training: { ...(c.healing.training || {}), on: false } };
      for (const m of OTHERS) if (c[m] && c[m].on) { c[m].on = false; saved.on[m] = true; }
      // "Pausar todo" de una alarma también pararía la curación de escape.
      for (const [k, a] of Object.entries(c.alarms || {})) if (a && a.responses && a.responses.pauseAll) { a.responses.pauseAll = false; saved.pause.push(k); }
    });
    if (first) this.backup = saved; else { Object.assign(this.backup.on, saved.on); this.backup.pause = [...new Set([...this.backup.pause, ...saved.pause])]; }
    this.service.save();
  }
  // Devuelve Healing, combate y alarmas. El Cavebot nunca se enciende solo después de huir.
  restore() {
    const b = this.backup; if (!b) return;
    this.io.changeConfig(c => { c.healing = clone(b.healing); for (const m of Object.keys(b.on || {})) if (c[m]) c[m].on = true; for (const k of b.pause || []) if (c.alarms[k] && c.alarms[k].responses) c.alarms[k].responses.pauseAll = true; });
    this.backup = null; this.clearSince = null; this.retryAt = null; this.service.save();
  }
  // Mensaje de daño del juego: solo cuenta si quien golpea es un jugador visto hace poco, no un monstruo.
  heard(text) {
    const m = HIT.exec(String(text || '').trim()); if (!m) return; const who = m[1].toLowerCase(), now = this.io.now(); this.look(now); if (!this.met.has(who)) return;
    this.hits.set(who, now); this.lastHit = now;
  }
  look(now) { for (const n of this.io.strangers()) this.met.set(n.toLowerCase(), now); for (const [n, at] of this.met) if (now - at > SEEN_MS) this.met.delete(n); for (const [n, at] of this.hits) if (now - at > GRUDGE_MS) this.hits.delete(n); }
  attacked() { return this.io.now() - this.lastHit < HIT_MS; }
  // Peligro = calavera blanca a la vista, o alguien que te golpeó: recién, o en los últimos 5 minutos y sigue a la vista.
  // Una calavera roja o negra que no te ataca no es motivo para huir.
  danger(pk) {
    const now = this.io.now(); this.look(now); const near = this.io.strangers().filter(n => this.hits.has(n.toLowerCase()));
    if (near.length || this.attacked()) return { who: near.length ? near : [...this.hits.keys()].slice(-1), hit: true };
    return pk.white.length ? { who: pk.white, hit: false } : null;
  }
  // Se llama varias veces por segundo, también en medio de un viaje.
  watch() {
    const v = this.service; if (!v.character || v.loading) return;
    // Nada puede volver a encender el Cavebot mientras huye.
    if (this.active) { if (this.io.cavebotOn()) this.io.setCavebot(false); return; }
    const pk = this.io.pkAlarm(); if (!pk.inGame || pk.character !== v.character) { this.clearSince = null; return; }
    const life = this.io.snapshot(); if (!life || !life.inGame || life.dead) { this.clearSince = null; return; }
    const bad = pk.enabled && !pk.safe ? this.danger(pk) : null;
    if (this.backup) {
      if (bad) this.clearSince = null;
      else if (this.clearSince === null) this.clearSince = this.io.now();
      else if (this.io.now() - this.clearSince >= CLEAR_MS) { this.restore(); v.say('Sin PK a la vista: vuelve tu Healing normal. El Cavebot sigue apagado; enciéndelo tú en la cueva.'); }
    }
    // Actúa si el bot está a cargo (Cavebot, viaje, EJECUTAR) o si un escape falló y el PK sigue ahí. Jugando a mano, no.
    const again = this.retryAt !== null && this.io.now() >= this.retryAt;
    if (!this.settings.on || !bad || !pk.botOn || !(this.io.cavebotOn() || v.combat.holding || v.busy() || v.settings.auto || again)) return;
    if (this.retryAt !== null && !again) return;
    // En IDA, VUELTA o su prueba se está en otro lugar: ESCAPE no sirve ahí y el viaje sigue.
    if (v.busy()) { if (this.io.now() - this.noted > 60000) { this.noted = this.io.now(); v.trace((bad.hit ? 'Te ataca un jugador' : 'PK en pantalla') + ' en pleno viaje: no se usa ESCAPE, el viaje sigue.'); if (bad.hit) this.io.alert('Te ataca un jugador en el viaje'); } return; }
    const steps = v.routes.escape; if (steps.length < 2 || dist(endOf(steps), pk.position) <= 3) return;
    // Parado en otro lugar (por ejemplo tras un viaje fallido) y sin forma de llegar a ESCAPE: no se toca nada.
    if (!this.io.cavebotOn() && !v.combat.holding && !planApproach({ huntPoints: this.io.huntPoints(), current: pk.position, escapeSteps: steps, joinDist: JOIN, floors: false }).ok) return;
    return this.run((bad.hit ? 'Te atacó un jugador: ' : 'PK en pantalla: ') + bad.who.join(', '));
  }
  async run(reason) {
    const v = this.service;
    if (this.active) return { ok: false, error: 'ya está huyendo' };
    if (!v.character) return { ok: false, error: 'entra con el personaje' };
    const life = this.io.snapshot(); if (!life || !life.inGame) return { ok: false, error: 'el personaje no está en el juego' };
    if (life.dead) return { ok: false, code: 'dead', error: 'el personaje murió' };
    if (v.routes.escape.length < 2) return { ok: false, error: 'falta grabar ESCAPE' };
    // Una grabación a medias se descarta; la ruta guardada no se pierde.
    if (v.recorder.recording) { v.recorder.recording = null; v.recorder.steps = null; v.recorder.resetMemory(); }
    this.active = true; if (v.cavebotControl) v.cavebotControl.userOff('escape'); v.combat.drop(); this.clearSince = null; this.retryAt = null; let player = null; this.cancelled = false;
    try {
      try { this.protect(); } catch (e) { v.say('No se pudo cambiar la configuración: ' + e.message + '. Huye igual.'); }
      v.say('ESCAPE. ' + reason + '.'); this.io.refreshHotbar();
      // Corta el viaje. Si no suelta el control en 2 segundos, lo toma igual.
      const limit = this.io.now() + TAKEOVER_MS; v.abort(); while ((v.busy() || v.starting) && this.io.now() < limit) { v.abort(); await this.io.sleep(50); }
      if (this.cancelled) return { ok: false, code: 'aborted' };
      player = v.player = new TripPlayer(this.io, { ...v.playerOptions, flee: true, joinDist: JOIN, stuckMs: 8000, onStep: (i, n) => { v.progress = [i + 1, n]; v.onChange(); }, onNote: t => v.say(t), onLearn: (t, dz) => v.learn(t, dz) });
      v.state = 'huyendo'; let steps = v.fixed('escape').filter(s => s.k !== 'sell' && s.k !== 'bank'); let fails = 0, last = null; const avoid = new Set();
      for (;;) {
        let plan = null;
        try { plan = await this.approach(steps, avoid, player); await player.run(steps); break; } catch (e) {
          if (e.code === 'far' && plan && !plan.ok) e.message += ' y no puede acercarse: ' + plan.message;
          const at = String(this.io.pkAlarm().position); fails = at === last ? fails + 1 : 1; last = at;
          if (FATAL.has(e.code) || fails >= MAX_FAILS) throw e;
          v.say('Reintento de escape: ' + e.message); steps = v.fixed('escape').filter(s => s.k !== 'sell' && s.k !== 'bank'); await this.io.sleep(300);
        }
      }
      v.state = 'idle'; v.say('ESCAPE terminado: llegaste al final de la ruta. El Cavebot queda apagado.'); this.io.alert('Escape terminado'); return { ok: true };
    } catch (e) {
      const stop = e.code === 'aborted'; v.noteFailure('escape', e, v.fixed('escape').filter(s => s.k !== 'sell' && s.k !== 'bank')); v.state = stop ? 'aborted' : 'failed';
      if (!stop) { if (!FATAL.has(e.code)) this.retryAt = this.io.now() + RETRY_MS; v.say('ESCAPE FALLIDO: ' + e.message + '. Toma el control. La curación de escape sigue activa y lo reintenta mientras el PK esté cerca.'); this.io.alert('Escape fallido'); }
      return { ok: false, code: e.code || 'error', error: e.message };
    } finally {
      if (player && v.player === player) v.player = null; v.progress = null; this.active = false;
      if (this.cancelled) this.restore(); v.onChange();
    }
  }
  // PARAR: corta la huida y devuelve enseguida lo que había, con el Cavebot apagado.
  cancel() {
    if (!this.guarded()) return false;
    if (this.active) { this.cancelled = true; this.service.abort(); } else this.restore();
    this.service.say('Escape detenido: vuelve tu Healing normal. El Cavebot sigue apagado.'); return true;
  }
}
module.exports = { Escape, SUPPORT, cleanHealing, cleanSettings };

},
"./combate.cjs": function(module, exports, require) {
'use strict';
// "Esperar al combate": pausa el Cavebot mientras haya monstruos cerca y lo reanuda al terminar. Solo cambia
// encendido/apagado, y solo lo reanuda si lo pausó él. Viajes y escapatoria siempre mandan más.
const CLEAR_MS = 2000, STALL_MS = 20000, IGNORE_MS = 60000, IDLE_MS = 5000;
class Combat {
  constructor(service) { this.service = service; this.io = service.io; this.reset(); }
  reset() { this.holding = false; this.character = null; this.clearSince = null; this.progressAt = null; this.seen = new Map(); this.ignored = new Map(); this.override = false; this.pauses = 0; this.stalls = 0; this.idles = 0; this.walled = 0; this.sawTarget = false; this.idleSince = null; this.met = new Map(); }
  // Suelta el control SIN encender el Cavebot: viaje, escape, muerte, cambio de personaje o decisión de la persona.
  drop() { const was = this.holding; this.holding = false; this.clearSince = null; this.seen.clear(); if (was && this.service.cavebotControl) this.service.cavebotControl.release('combat'); }
  resume(text) { this.drop(); if (text) this.service.say(text); this.service.onChange(); }
  // La persona desactiva la opción: el Cavebot vuelve a como lo tenía.
  disable() { if (!this.holding) return; const v = this.service, c = this.io.combat(); if (!v.busy() && !v.escape.guarded() && c && c.inGame && !c.dead && c.character === this.character) this.resume('Cavebot reanudado.'); else this.drop(); }
  keepOff() { if (this.holding && this.service.cavebotControl) this.service.cavebotControl.userOff('Dejar apagado'); this.holding = false; this.clearSince = null; this.seen.clear(); this.service.say('El Cavebot queda apagado y no se reanudará automáticamente.'); this.service.onChange(); }
  watch() {
    const v = this.service, set = v.settings; if (v.cavebotControl) v.cavebotControl.reconcile(); if (this.holding && v.cavebotControl && !v.cavebotControl.holds.has('combat')) { if (this.io.cavebotOn()) { this.holding = false; this.clearSince = null; this.seen.clear(); this.override = true; v.trace('Encendiste el Cavebot durante el combate: Viaje no lo pausa otra vez hasta que no queden monstruos cerca.'); } else { this.holding = false; this.clearSince = null; this.seen.clear(); } } if (!this.holding && !set.esperar) return;
    if (v.loading || v.busy() || v.starting || v.escape.guarded() || v.recorder.recording) { if (this.holding) this.drop(); return; }
    const c = this.io.combat(), now = this.io.now(); if (!c) return;
    if (this.holding && (c.dead || (c.character && c.character !== this.character))) { this.drop(); return; }
    // Sin lectura fiable, en control de presencia o con el bot en pausa no se toca nada.
    if (!c.inGame || c.lost || c.presence || c.dead || !c.botOn || !c.character || c.character !== v.character) return;
    if (this.holding && c.cavebotOn) { this.drop(); this.override = true; v.trace('Encendiste el Cavebot durante el combate: Viaje no lo pausa otra vez hasta que no queden monstruos cerca.'); }
    const target = this.io.targetId(); if (target) this.sawTarget = true;
    const ourNow = v.diagnostics && v.diagnostics.decodedTarget;
    for (const [id, x] of this.ignored) { const m = c.monsters.find(k => k.id === id); const ourDamage = m && m.hp < x.hp && ourNow && ourNow.id === id && now - (ourNow.at || 0) <= 4000 || (x.idle && m && target === id); if (now >= x.until || ourDamage) this.ignored.delete(id); }
    let near = c.monsters.filter(m => m.dist <= set.esperarDist && !this.ignored.has(m.id));
    // Detrás de una pared, y sin que Target lo esté atacando: no es un combate.
    const wall = this.io.walledOff(near.map(m => m.id)); if (target) wall.delete(target); this.walled = wall.size; near = near.filter(m => !wall.has(m.id));
    if (!near.length) this.override = false;
    if (!this.holding) {
      if (!near.length || this.override || !c.targetOn) return;
      if (!c.cavebotOn && !v.cavebotControl.intent) return;
      if (!v.cavebotControl.pause('combat')) return; this.holding = true; this.character = c.character; this.clearSince = null; this.progressAt = now; this.idleSince = null; this.met = new Map(); this.seen = new Map(near.map(m => [m.id, m.hp])); this.pauses++; v.onChange(); return;
    }
    if (!near.length) { if (this.clearSince === null) this.clearSince = now; else if (now - this.clearSince >= CLEAR_MS) this.resume(); return; }
    this.clearSince = null;
    // Avanza solo si alguno pierde vida o muere; que lleguen o se alejen no cuenta. Si no pasa nada en 20 s (no se puede alcanzar), sigue el camino.
    const ids = new Set(near.map(m => m.id)), dec = v.diagnostics && v.diagnostics.decodedTarget;
    let ourProgress = false;
    if (dec && dec.id && now - (dec.at || 0) <= 4000) ourProgress = near.some(m => m.id === dec.id && Number.isFinite(this.seen.get(m.id)) && m.hp < this.seen.get(m.id));
    else if (!dec) ourProgress = near.some(m => m.hp < this.seen.get(m.id)); // compatibilidad con diagnóstico ausente
    // Murió: ya no se ve y estaba herido. Si solo se alejó, no es avance.
    const died = [...this.seen].some(([id, hp]) => hp < 100 && !ids.has(id) && !c.monsters.some(m => m.id === id));
    if (ourProgress || died) { this.progressAt = now; this.met.clear(); } for (const m of near) this.met.set(m.id, m.hp); // también las que luego se alejan
    this.seen = new Map(near.map(m => [m.id, m.hp]));
    // Target sabe atacar aquí (ya lo hizo) y lleva 5 s sin elegir a ninguno: no los va a atacar, no se espera.
    if (!this.sawTarget || target || ourProgress || died) this.idleSince = null; else if (this.idleSince === null) this.idleSince = now;
    else if (now - this.idleSince >= IDLE_MS) { for (const [id, hp] of this.met) this.ignored.set(id, { hp, until: now + IGNORE_MS, idle: true }); this.idles++; this.resume(); v.trace('Target no ataca a los monstruos cercanos: el Cavebot sigue.'); return; }
    if (now - this.progressAt >= STALL_MS) { for (const [id, hp] of this.met) this.ignored.set(id, { hp, until: now + IGNORE_MS }); this.stalls++; this.resume('20 segundos sin daño a los monstruos cercanos: el Cavebot sigue.'); }
  }
}
module.exports = { Combat };

},
"./compat.cjs": function(module, exports, require) {
'use strict';
// Vigilante de compatibilidad: nota cuándo el motor deja de entender al juego, protege y lo reporta. No descifra ni
// cambia mensajes: solo compara lo que se pidió con lo que pasó.
const MIN_REQUESTS = 5, LOST_MS = 5000, ERRORS_MIN = 5, ERRORS_MS = 60000;
class Compat {
  constructor(service) { this.service = service; this.io = service.io; this.reset(); }
  // Los avisos de la sesión se conservan al cambiar de personaje: el juego es el mismo.
  reset() { this.requests = 0; this.activity = null; this.known = false; this.hurt = false; this.last = new Map(); this.attacks = 'sin comprobar'; this.protectedOnce = false; this.lostSince = null; this.lostTold = false; this.errors = null; this.badReads = false; this.data = null; this.dataNote = ''; this.wrappedBase = Number(this.service.diagnostics && this.service.diagnostics.wrappedAttacks) || 0; this.wrappedOK = false; }
  problems() { const p = []; if (this.attacks === 'NO reconoce') p.push('el motor no reconoce tus ataques'); if (this.lostTold) p.push('se perdió la lectura del juego'); if (this.badReads) p.push('el motor no entiende parte de lo que llega del juego'); return p; }
  tell(text) { this.service.say(text); this.service.diagnostics.fault('compatibilidad', text); this.service.onChange(); }
  watch() {
    const v = this.service, c = this.io.compat(); if (!c || !v.settings.vigilante || !v.character || c.character !== v.character || !c.inGame) { this.lostSince = null; return; }
    const now = this.io.now(); this.reading(c, now); if (c.lost || c.presence || c.dead) return;
    this.checkData(c); this.checkAttacks(c);
  }
  // Target pide atacar, hay daño o el servidor responde, y aun así el motor nunca sabe a quién se ataca.
  checkAttacks(c) {
    const v = this.service;
    const wrapped = Number(c.wrappedAttacks) || 0, freshWrapped = wrapped > this.wrappedBase; if (freshWrapped) this.wrappedBase = wrapped;
    if (c.attack || freshWrapped) { if (this.attacks === 'NO reconoce') v.say('El motor vuelve a reconocer tus ataques.'); this.attacks = 'sí reconoce'; this.requests = 0; this.hurt = false; } if (freshWrapped) this.wrappedOK = true;
    if (!this.wrappedOK && c.targetOn && c.activity === 'targeting' && this.activity !== 'targeting') this.requests++;
    this.activity = c.activity;
    for (const m of c.monsters) if (this.last.has(m.id) && m.hp < this.last.get(m.id)) this.hurt = true;
    this.last = new Map(c.monsters.map(m => [m.id, m.hp]));
    if (this.wrappedOK || this.attacks === 'NO reconoce' || this.requests < MIN_REQUESTS || !(this.hurt || c.cancelled > this.cancelBase(c))) return;
    this.attacks = 'NO reconoce';
    // Una sola vez por sesión: si la persona lo apaga después, se respeta.
    const turnOn = !v.settings.esperar && !this.protectedOnce; this.protectedOnce = true; if (turnOn) v.configure({ esperar: true });
    this.tell('El motor no reconoce tus ataques: el juego pudo cambiar. ' + (turnOn ? 'Encendí "Esperar al combate" para que no juntes monstruos.' : v.settings.esperar ? '"Esperar al combate" ya te protege.' : ''));
  }
  cancelBase(c) { if (this.base === undefined) this.base = c.cancelled; return this.base; }
  reading(c, now) {
    const v = this.service;
    if (c.lost) {
      if (this.lostSince === null) this.lostSince = now;
      if (!this.lostTold && now - this.lostSince >= LOST_MS) {
        this.lostTold = true; const held = v.combat.holding; v.combat.drop(); let off = held;
        // Durante un viaje o un escape mandan ellos.
        if (!v.busy() && !v.escape.guarded()) { if (v.cavebotControl) v.cavebotControl.userOff('lectura perdida'); else if (c.cavebotOn) this.io.setCavebot(false); off = off || c.cavebotOn; }
        this.tell('Se perdió la lectura del juego.' + (off ? ' El Cavebot queda apagado; enciéndelo tú cuando vuelva.' : '')); this.io.alert('Se perdió la lectura del juego');
      }
    } else { this.lostSince = null; if (this.lostTold) { this.lostTold = false; v.say('Volvió la lectura del juego.'); } }
    if (!this.errors || now - this.errors.at > ERRORS_MS || c.errors < this.errors.n) this.errors = { at: now, n: c.errors };
    else if (!this.badReads && c.errors - this.errors.n >= ERRORS_MIN) { this.badReads = true; this.tell('El motor no entiende parte de lo que llega del juego: el juego pudo cambiar.'); }
  }
  // Los datos del juego (Tibia.dat) traen una firma. Se compara con la de la última vez que se jugó.
  checkData(c) {
    if (!c.data || this.data === c.data) return; this.data = c.data; const v = this.service, old = v.settings.datosJuego;
    if (old === c.data) { this.dataNote = 'iguales a la última vez'; return; }
    if (old) { this.dataNote = 'CAMBIARON (antes ' + old + ')'; this.tell('Los datos del juego cambiaron desde la última vez. Vigila los primeros minutos.'); } else this.dataNote = 'primera vez que se anotan';
    v.configure({ datosJuego: c.data });
  }
  text() { const p = this.problems(); return (this.service.settings.vigilante ? p.length ? 'PROBLEMA: ' + p.join('; ') : 'sin problemas' : 'vigilante apagado') + ' | ataques: ' + this.attacks + ' (pedidos sin reconocer: ' + this.requests + ', hubo daño: ' + (this.hurt ? 'sí' : 'no') + ') | datos del juego: ' + (this.data || 'no se leen') + (this.dataNote ? ', ' + this.dataNote : ''); }
}
module.exports = { Compat };

},
"./autodrop.cjs": function(module, exports, require) {
'use strict';
// Auto Drop portado de OMLO: tira objetos elegidos de mochilas abiertas a tu casilla.
// Adaptado al estado real del motor (itemId/cid/slot) y a Viaje.
const PROTECTED = new Set([3031, 3035, 3043]); // gold, platinum, crystal coins
const BAD_BAG = /corpse|dead|body|remains|slain|depot|locker|chest/i;
const STILL_MS = 900, THROTTLE_MS = 1500, RETRY_MS = 8000, MAX_DROPS = 40, WINDOW_MS = 120000;
const key = r => r.cid + ':' + r.slot + ':' + r.id;
class AutoDrop {
  constructor(service) { this.service = service; this.io = service.io; this.reset(); }
  reset() { this.busy = false; this.holding = false; this.character = null; this.stillKey = ''; this.stillSince = null; this.lastTry = 0; this.times = []; this.dropped = 0; this.note = 'apagado'; this.bad = new Map(); this.fail = new Map(); }
  ids() { const s = this.service.settings || {}; return [...new Set((Array.isArray(s.autoDropIds) ? s.autoDropIds : []).map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 80); }
  rows() { try { return this.io.dropRows(); } catch (_) { return []; } }
  release(resume, note) { const was = this.holding; this.holding = false; this.stillKey = ''; this.stillSince = null; if (note) this.note = note; if (was && this.service.cavebotControl) { this.service.cavebotControl.release('autodrop', !!resume && !this.service.escape.guarded()); } }
  off() { if (this.holding) this.release(true, 'apagado'); else { this.holding = false; this.note = 'apagado'; } this.stillKey = ''; this.stillSince = null; }
  tickNow() { return this.io.now(); }
  candidates() { const ids = new Set(this.ids()), now = this.tickNow(); return this.rows().filter(r => ids.has(r.id) && !PROTECTED.has(r.id) && !BAD_BAG.test(r.container || '') && !((this.bad.get(key(r)) || 0) > now)); }
  async tick() {
    const v = this.service, s = this.io.snapshot(), set = v.settings || {};
    if (!set.autoDrop) { if (this.holding) this.off(); else this.note = 'apagado'; return; }
    if (!v.character || !s || !s.inGame || s.dead || s.lost || s.presence || v.loading || v.escape.guarded() || v.busy() || v.starting || v.recorder.recording) {
      if (this.holding && !v.escape.guarded() && s && s.inGame && !s.dead && !s.lost && !s.presence) this.release(true, 'autodrop en espera');
      else if (this.holding && v.escape.guarded()) { this.release(false, 'escape'); }
      return;
    }
    if (this.busy) return;
    // Si la persona volvió a encender Cavebot, no lo peleamos: soltamos el control.
    if (v.cavebotControl) v.cavebotControl.sync();
    if (this.holding && v.cavebotControl && !v.cavebotControl.holds.has('autodrop')) this.holding = false;
    if (this.holding && this.io.cavebotOn()) this.holding = false;
    const cands = this.candidates();
    if (!cands.length) { this.note = 'nada para tirar'; if (this.holding) this.release(true, 'autodrop terminado'); return; }
    if (s.hostiles > 0 || (s.pkThreats && s.pkThreats.length)) { if (this.holding) { this.release(true, 'autodrop: cede prioridad a combate'); try { v.combat.watch(); } catch (_) {} } else this.note = 'espera: hay monstruos o PK'; this.stillKey = ''; this.stillSince = null; return; }
    if (v.combat.holding) { if (this.holding) this.release(false, 'autodrop: cede prioridad a combate'); else this.note = 'espera: combate en pausa'; return; }
    if (!this.holding && (this.io.cavebotOn() || v.cavebotControl.intent)) {
      try { if (!v.cavebotControl.pause('autodrop')) return; this.holding = true; this.character = s.character || null; this.note = 'Cavebot pausado para tirar'; this.stillKey = ''; this.stillSince = null; return; }
      catch (e) { this.note = 'no se pudo pausar el Cavebot'; return; }
    }
    const now = this.io.now(), pos = s.position.join(',');
    if (pos !== this.stillKey) { this.stillKey = pos; this.stillSince = now; this.note = 'esperando a que te detengas'; return; }
    if (this.stillSince === null) this.stillSince = now;
    if (now - this.stillSince < STILL_MS || now - this.lastTry < THROTTLE_MS) return;
    await this.dropOne(cands[0]);
  }
  async dropOne(row) {
    const v = this.service, now = this.io.now(); this.times = this.times.filter(t => now - t < WINDOW_MS);
    if (this.times.length >= MAX_DROPS) { this.note = 'LÍMITE DE SEGURIDAD: 40 tiradas en 2 min; autodrop apagado'; this.release(false); v.settings.autoDrop = false; v.save(); v.onChange(); return; }
    this.busy = true; this.lastTry = now; const k = key(row);
    try {
      const before = this.rows();
      if (!before.some(r => key(r) === k)) return;
      const r = await this.io.dropFromContainer(row);
      if (!r || r.ok !== true) throw new Error((r && r.error) || 'el juego rechazó la tirada');
      await this.io.sleep(800);
      const after = this.rows(), still = after.some(x => key(x) === k);
      const n0 = before.filter(x => x.id === row.id).length, n1 = after.filter(x => x.id === row.id).length;
      // Si de golpe desaparecieron varias pilas, probablemente se cerró/cambió la mochila: no es una tirada válida.
      if (before.length >= 3 && after.length < before.length - 2) { this.note = 'la mochila cambió de vista: espero'; return; }
      if (still || n1 >= n0) { this.fail.set(k, (this.fail.get(k) || 0) + 1); if (this.fail.get(k) >= 3) { this.bad.set(k, this.io.now() + RETRY_MS); this.fail.delete(k); } this.note = 'no se pudo tirar id ' + row.id + ': reintento'; return; }
      this.fail.delete(k); this.times.push(now); this.dropped++; this.note = 'tirado id ' + row.id;
    } catch (e) { this.note = 'error al tirar id ' + row.id + ': ' + String(e && e.message || e).slice(0, 100); }
    finally { this.busy = false; if (v.settings.autoDrop && !this.candidates().length && this.holding) this.release(true, 'autodrop terminado'); }
  }
  report() { return (this.service.settings.autoDrop ? 'activado' : 'apagado') + ' | IDs: ' + (this.ids().join(', ') || 'ninguno') + ' | tirados: ' + this.dropped + ' | ' + this.note + (this.holding ? ' | CAVEBOT EN PAUSA' : ''); }
}
module.exports = { AutoDrop, PROTECTED };

},
"./manarest.cjs": function(module, exports, require) {
'use strict';
// Esperar maná: reserva de pausa independiente. Coexiste con otras pausas; sólo libera la suya.
const clamp = (v, lo, hi, d) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
class ManaRest {
  constructor(service) { this.service = service; this.io = service.io; this.holding = false; this.note = 'apagado'; this.character = null; this.pauses = 0; }
  reset() { this.holding = false; this.note = 'apagado'; this.character = null; }
  watch() {
    const v = this.service, set = v.settings || {}, s = this.io.snapshot(), ctl = v.cavebotControl; ctl.sync();
    if (!set.waitMana) { if (this.holding) { this.holding = false; ctl.release('mana'); } this.note = 'apagado'; return; }
    if (!s || !s.inGame || s.dead || s.lost || s.presence || v.loading || v.busy() || v.starting || v.recorder.recording || v.escape.guarded()) {
      if (this.holding) { this.holding = false; ctl.release('mana', false); }
      return;
    }
    // sync() pudo ver que la persona encendió Cavebot: eso retira todas las reservas.
    if (this.holding && !ctl.holds.has('mana')) { this.holding = false; this.note = 'Cavebot encendido por la persona'; return; }
    const m = this.io.manaState(); if (!m) return;
    const high = clamp(set.manaFull, 1, 100, 100), low = clamp(set.manaPause, 0, 99, 30);
    if (!this.holding) {
      if (!ctl.intent) { this.note = 'Cavebot apagado por ti'; return; }
      if (m.pct > low) { this.note = 'maná suficiente (' + Math.floor(m.pct) + '%)'; return; }
      if (ctl.pause('mana')) { this.holding = true; this.character = s.character || null; this.pauses++; this.note = 'esperando maná ' + m.mana + '/' + m.maxMana + ' (' + Math.floor(m.pct) + '%)'; }
      return;
    }
    if (m.pct >= high) {
      this.holding = false; ctl.release('mana');
      this.note = 'maná cargado' + (this.io.cavebotOn() ? ': Cavebot reanudado' : ': Cavebot sigue apagado');
    } else this.note = 'esperando maná ' + m.mana + '/' + m.maxMana + ' (' + Math.floor(m.pct) + '%)';
  }
  report() { return (this.service.settings.waitMana ? 'activado' : 'apagado') + ' | pausar <= ' + clamp(this.service.settings.manaPause, 0, 99, 30) + '% | reanudar >= ' + clamp(this.service.settings.manaFull, 1, 100, 100) + '% | pausas: ' + this.pauses + ' | ' + this.note + (this.holding ? ' | CAVEBOT EN PAUSA' : ''); }
}
module.exports = { ManaRest };

},
"./recoger.cjs": function(module, exports, require) {
'use strict';
// Recoger spears: el Cavebot no sigue mientras queden spears alcanzables en pantalla y haya capacidad.
// Peleando recoge las que están pegadas; solo camina por otras si quedan pocas en la mano.
// Reserva propia ('spears') en CavebotControl: convive con combate y maná y solo libera la suya.
const { dist } = require('./routes.cjs');
const SPEARS = [3277, 3347], WEIGHT = 20, GAP_MS = 600, WALK_MS = 900, LINGER_MS = 800, MAX_TRIES = 4, IGNORE_MS = 60000, STALL_MS = 45000, FIGHT_RANGE = 4;
const key = t => t.join();
// Camino corto dentro de lo que se ve hasta quedar pegado a `goal`. Devuelve {t, steps} o null.
function route(cells, from, goal) {
  const cost = new Map([[key(from), 0]]), open = [{ t: from, c: 0, n: 0 }], done = new Set();
  while (open.length) {
    let b = 0; for (let i = 1; i < open.length; i++) if (open[i].c < open[b].c) b = i;
    const cur = open.splice(b, 1)[0], k = key(cur.t); if (done.has(k)) continue; done.add(k);
    if (dist(cur.t, goal) === 1) return { t: cur.t, steps: cur.n };
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue; const t = [cur.t[0] + dx, cur.t[1] + dy, cur.t[2]], kk = key(t), cell = cells.get(kk); if (!cell || !cell.walk || done.has(kk)) continue;
      const c = cur.c + (dx && dy ? 3 : 1); if (c < (cost.has(kk) ? cost.get(kk) : Infinity)) { cost.set(kk, c); open.push({ t, c, n: cur.n + 1 }); }
    }
  }
  return null;
}
class SpearPick {
  constructor(service) { this.service = service; this.io = service.io; this.picked = 0; this.pauses = 0; this.reset(); }
  reset() { this.holding = false; this.acting = false; this.note = ''; this.tries = new Map(); this.ignored = new Map(); this.walks = new Map(); this.lastAct = this.lastWalk = -Infinity; this.emptySince = null; this.progressAt = 0; this.heavy = null; this.last = null; }
  release(note) { if (note) this.note = note; if (!this.holding) return; this.holding = false; this.emptySince = null; this.service.cavebotControl.release('spears'); this.service.onChange(); }
  skip(t, ms = IGNORE_MS) { const k = key(t); this.ignored.set(k, this.io.now() + ms); this.tries.delete(k); this.walks.delete(k); }
  // El servidor dijo que pesa demasiado: no se insiste hasta tener más capacidad que ahora.
  tooHeavy() { if (this.io.now() - this.lastAct > 2000) return; const s = this.io.snapshot(); this.heavy = s && s.capacity !== null ? s.capacity : 0; }
  async watch() {
    const v = this.service, set = v.settings, ctl = v.cavebotControl; if (this.acting) return;
    if (set.spears === false) { this.release(); this.note = ''; return; }
    const s = this.io.snapshot();
    if (!s || !s.inGame || s.dead || s.lost || s.presence || !s.botOn || !v.character || v.loading || v.busy() || v.starting || v.recorder.recording || v.escape.guarded() || v.autoDrop.busy) { this.release('en espera'); return; }
    ctl.sync(); const now = this.io.now();
    if (this.holding && !ctl.holds.has('spears')) { // la persona tocó el Cavebot: se respeta y no se insiste con las que hay ahora
      this.holding = false; const g = this.io.ground(SPEARS); if (g) for (const x of g.spears) this.skip(x.t); this.note = 'decidiste tú: se dejan estas'; return;
    }
    if (!ctl.intent) { this.note = 'Cavebot apagado por ti'; return; }
    const g = this.io.ground(SPEARS); if (!g) return;
    for (const [k, until] of this.ignored) if (now >= until) this.ignored.delete(k);
    this.measure(g, now);
    if (this.heavy !== null && s.capacity > this.heavy + WEIGHT - 1) this.heavy = null;
    const cap = s.capacity, fits = x => this.heavy === null && (cap === null || cap >= WEIGHT * x.count), seen = g.spears.filter(x => !this.ignored.has(key(x.t)) && !g.players.some(p => dist(p, x.t) <= 1)), list = seen.filter(fits);
    if (!list.length) {
      if (seen.length) return this.release('sin capacidad: se dejan ' + seen.reduce((n, x) => n + x.count, 0) + ' en el suelo');
      if (!this.holding) { this.note = 'nada en el suelo'; return; }
      if (this.emptySince === null) this.emptySince = now; else if (now - this.emptySince >= LINGER_MS) this.release('todas recogidas'); return;
    }
    this.emptySince = null;
    if (!this.holding) { if (!ctl.pause('spears')) return; this.holding = true; this.pauses++; this.progressAt = now; v.onChange(); }
    if (now - this.progressAt > STALL_MS) { for (const x of list) this.skip(x.t); return this.release('no se pudieron recoger: el Cavebot sigue'); }
    const c = this.io.combat(), near = set.esperar ? set.esperarDist : 3, close = c ? c.monsters.filter(m => m.dist <= near && !v.combat.ignored.has(m.id)) : [], wall = this.io.walledOff(close.map(m => m.id)), fight = close.some(m => !wall.has(m.id));
    const total = list.reduce((n, x) => n + x.count, 0), hand = g.hands.reduce((n, h) => n + (h && SPEARS.includes(h.id) ? h.count : 0), 0); this.note = total + ' en el suelo, ' + hand + ' en la mano';
    if (now - this.lastAct < GAP_MS) return;
    const at = g.position, ready = list.filter(x => dist(x.t, at) === 1 && !x.creature && (!x.cover.length || (!fight && !x.stuck)));
    this.acting = true;
    try {
      if (ready.length) return await this.pick(ready.find(x => !x.cover.length) || ready[0], g, at, now);
      if (fight && hand > set.spearsLow) return;
      await this.go(list.filter(x => dist(x.t, at) !== 1 || x.creature).filter(x => !fight || dist(x.t, at) <= FIGHT_RANGE), list, g, at, now);
    } catch (e) { this.note = 'error: ' + String(e && e.message || e).slice(0, 100); v.trace('Recoger spears: ' + this.note); } finally { this.acting = false; }
  }
  // Cuenta lo recogido por lo que de verdad falta del suelo, no por la orden enviada.
  measure(g, now) {
    const l = this.last; if (!l) return; const x = g.spears.find(y => key(y.t) === key(l.t) && y.id === l.id), left = x ? x.count : 0;
    if (left < l.count) { this.picked += l.count - left; this.tries.delete(key(l.t)); this.progressAt = now; this.last = null; } else if (left > l.count || now - l.at > 3000) this.last = null;
  }
  async pick(x, g, at, now) {
    const k = key(x.t), n = (this.tries.get(k) || 0) + 1; if (n > MAX_TRIES) { this.skip(x.t); return; }
    this.tries.set(k, n); this.lastAct = now; const dx = x.t[0] - at[0], dy = x.t[1] - at[1];
    if (x.cover.length) { await this.io.clearTop(dx, dy, x.cover[0]); return; }
    this.last = { t: x.t, id: x.id, count: x.count, at: now };
    let inv = [5, 6].find((_, i) => g.hands[i] && g.hands[i].id === x.id && x.id === SPEARS[0] && g.hands[i].count < 100); if (!inv) inv = [5, 6].find((_, i) => !g.hands[i]);
    let r = inv ? await this.io.pickup(x.id, dx, dy, inv) : { ok: false, error: 'no-room' }; if (!r.ok && r.error === 'no-room') r = await this.io.pickupBag(x.id);
    if (!r.ok) this.note = 'reintento: ' + r.error;
  }
  async go(far, all, g, at, now) {
    // Una pegada pero con algo encima que no se puede mover, o con una criatura: se espera o se deja.
    for (const x of all) if (dist(x.t, at) === 1 && x.stuck) this.skip(x.t);
    if (now - this.lastWalk < WALK_MS) return;
    let best = null; for (const x of far) { if (dist(x.t, at) === 1) continue; const r = dist(x.t, at) === 0 ? this.stepOff(g, at) : route(g.cells, at, x.t); if (!r) { this.skip(x.t, 15000); continue; } if (!best || r.steps < best.r.steps) best = { x, r }; }
    if (!best) return; const k = key(best.x.t); if (!this.walks.has(k)) this.walks.set(k, now + 5000 + 600 * best.r.steps); if (now > this.walks.get(k)) { this.skip(best.x.t); return; }
    this.lastWalk = now; await this.io.walk(best.r.t, at);
  }
  stepOff(g, at) { for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) { const t = [at[0] + dx, at[1] + dy, at[2]], c = g.cells.get(key(t)); if (c && c.walk) return { t, steps: 1 }; } return null; }
  report() { return (this.service.settings.spears === false ? 'apagado' : 'activado') + ' | recogidas: ' + this.picked + ' | pausas: ' + this.pauses + (this.note ? ' | ' + this.note : '') + (this.holding ? ' | CAVEBOT EN PAUSA' : ''); }
}
module.exports = { SpearPick, route, SPEARS };

},
"./vida.cjs": function(module, exports, require) {
'use strict';
// Caja negra: el último minuto de vida (vida, maná, golpes, quién los dio, curaciones). Solo mira; no manda ninguna orden.
// Se congela al morir o si el juego se corta en plena pelea, y se guarda en disco para que sobreviva a cerrar el juego.
const KEEP_MS = 60000, MAX_ROWS = 70, MAX_RECORDS = 3, BEAT_MS = 5000, FIGHT_MS = 15000, AFTER_MS = 60000, SETTLE_MS = 2000, RETURN_MS = 1800000, FAR = 60, STORE = 'viaje-vida';
const LOSE = /^You lose (\d+) (hitpoints?|mana)(?: due to an attack by (.+?))?\.?$/i, DEAD = /^You are dead\b/i, HEAL = /^(exura|exana|utana|utamo)\b/i;
const hour = t => new Date(t).toISOString().slice(11, 19), far = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
const frac = (v, m) => Number.isFinite(v) ? v + (m > 0 ? '/' + m : '') : '?';
class Vida {
  constructor(service) { this.service = service; this.io = service.io; this.records = []; this.saving = Promise.resolve(); this.reset(); }
  reset() { this.rows = []; this.hits = []; this.last = null; this.row = null; this.backAt = null; }
  async load(character) {
    this.reset(); this.records = []; let list = null; try { const d = await this.io.readStore(STORE); list = d && d.list; } catch (_) { }
    this.others = (Array.isArray(list) ? list : []).filter(r => r && r.character !== character).slice(-6);
    this.records = (Array.isArray(list) ? list : []).filter(r => r && r.character === character && Array.isArray(r.rows) && Array.isArray(r.who) && Array.isArray(r.pos)).slice(-MAX_RECORDS);
  }
  save() { const list = JSON.parse(JSON.stringify([...(this.others || []), ...this.records])); this.saving = this.saving.then(() => this.io.writeStore(STORE, { v: 1, list })).catch(e => this.service.trace('No se pudo guardar el registro de vida: ' + (e.message || e))); }
  open() { const r = this.records[this.records.length - 1]; return r && r.open ? r : null; }
  push(text) {
    const at = this.io.now(), line = hour(at) + ' ' + text; this.rows.push({ at, line }); while (this.rows.length > MAX_ROWS || (this.rows.length && at - this.rows[0].at > KEEP_MS)) this.rows.shift();
    const o = this.open(); if (o && at - o.t <= AFTER_MS && o.rows.length < MAX_ROWS * 2) { o.rows.push(line); this.dirty = true; }
  }
  heard(text) {
    const s = String(text || '').trim(), m = LOSE.exec(s);
    if (m) {
      const raw = m[3] || '', beast = /^(an?|the)\s/i.test(raw), name = raw.replace(/^(an?|the)\s+/i, ''), life = /^hit/i.test(m[2]), known = beast || !raw || (this.names && this.names.has(name.toLowerCase()));
      const h = { at: this.io.now(), n: Number(m[1]), life, name: name || 'sin atacante (veneno, fuego…)', player: !known }; this.hits.push(h); while (this.hits.length > 400 || h.at - this.hits[0].at > KEEP_MS) this.hits.shift();
      this.push('−' + h.n + (life ? ' vida' : ' maná') + ' por ' + (h.player ? '«' + h.name + '»' : h.name)); const o = this.open(); if (o && h.at - o.t <= AFTER_MS) o.who = this.tally(o.who, [h]);
      return;
    }
    if (DEAD.test(s)) this.freeze('muerte');
  }
  spoke(text) { const w = String(text || '').trim(); if (HEAL.test(w)) this.push('dices "' + w.slice(0, 30) + '"'); }
  tally(base, hits) {
    const m = new Map((base || []).map(x => [x.name, { ...x }]));
    for (const h of hits) if (h.life) { const x = m.get(h.name) || { name: h.name, player: h.player, damage: 0, hits: 0 }; x.damage += h.n; x.hits++; m.set(h.name, x); }
    return [...m.values()].sort((a, b) => b.damage - a.damage);
  }
  freeze(kind) {
    const v = this.service, now = this.io.now(), o = this.open(), l = this.last;
    if (o && now - o.t <= RETURN_MS) { if (kind === 'muerte' && o.kind !== 'muerte') { o.kind = kind; o.rows.push(hour(now) + ' MUERTE'); this.save(); v.reportSoon(); v.say('Moriste. ' + this.brief(o)); } return; }
    if (!l) return; const hits = this.hits.filter(h => now - h.at <= KEEP_MS), from = this.rows.filter(r => now - r.at <= KEEP_MS).map(r => r.line);
    const r = { t: now, at: new Date(now).toISOString(), character: v.character, kind, open: true, pos: l.pos, hp: l.hp, maxHp: l.maxHp, mana: l.mana, maxMana: l.maxMana, close: l.close, near: l.near, players: l.players, who: this.tally([], hits), healing: this.healing(), doing: v.busy() ? 'viaje: ' + v.state : v.escape.active ? 'escape' : v.combat.holding ? 'peleando' : this.io.cavebotOn() ? 'cazando con el Cavebot' : 'Cavebot apagado', rows: [...from, hour(now) + (kind === 'muerte' ? ' MUERTE' : ' SE CORTÓ EL JUEGO')], after: '' };
    this.records.push(r); while (this.records.length > MAX_RECORDS) this.records.shift(); this.save(); v.reportSoon(); v.say((kind === 'muerte' ? 'Moriste. ' : 'Se cortó el juego en plena pelea. ') + this.brief(r));
  }
  healing() { let h = null; try { h = this.io.getConfig(); } catch (_) { } if (!h || !h.healing) return 'desconocida'; const x = h.healing; return (h.on === false ? 'BOT EN PAUSA, ' : '') + (x.on ? 'encendida' : 'APAGADA') + [...(x.heals || []).filter(q => q && q.on !== false).map(q => ' ' + (q.words || '?') + (q.hp ? ' ≤' + q.hp + '%' : '')), ...(x.items || []).filter(q => q && q.on !== false).map(q => ' ' + (q.name || '?') + (q.below ? ' ' + (q.when === 'mp' ? 'maná' : q.when === 'poison' ? 'veneno' : 'vida') + ' ≤' + q.below + '%' : ''))].join(','); }
  // Se llama 4 veces por segundo.
  watch() {
    const v = this.service, now = this.io.now(); if (!v.character || v.loading) return; const s = this.io.snapshot(), d = s && this.io.vitals(), o = this.open();
    if (this.dirty && now - (this.savedAt || 0) > 3000) { this.dirty = false; this.savedAt = now; this.save(); }
    if (o && !this.back(o, s, d, now)) o.open = false;
    if (!s || !s.inGame) { this.backAt = null; const l = this.last; if (l && !l.done) { l.done = true; if (this.fighting(l, now)) this.freeze(l.hp === 0 ? 'muerte' : 'corte'); } return; }
    if (s.lost || s.presence || (s.character && s.character !== v.character)) return;
    if (s.dead || (d && d.hp === 0 && this.last && !this.last.done && this.last.hp > 0)) { if (this.last && !this.last.dead) { this.last.dead = this.last.done = true; this.freeze('muerte'); } return; }
    if (!d || !Number.isFinite(d.hp) || d.hp <= 0) return;
    const p = this.last && !this.last.done ? this.last : null; this.names = new Set([...(this.names || [])].slice(-40).concat(d.names.map(n => n.toLowerCase())));
    const l = this.last = { at: now, pos: s.position, hp: d.hp, maxHp: d.maxHp, mana: d.mana, maxMana: d.maxMana, close: d.close, near: d.near, players: d.players };
    const step = Math.max(1, (d.maxMana || 0) * 0.1), r = this.row;
    if (!p || !r || r.hp !== l.hp || r.close !== l.close || Math.abs((r.mana || 0) - (l.mana || 0)) >= step || (l.near.length && now - r.at >= BEAT_MS)) {
      this.row = l; const diff = p && r ? l.hp - r.hp : 0;
      this.push('vida ' + frac(l.hp, l.maxHp) + (diff ? ' (' + (diff > 0 ? '+' : '−') + Math.abs(diff) + ')' : '') + ' maná ' + frac(l.mana, l.maxMana) + ' | pegados ' + l.close + ' | ' + (l.near.join(', ') || 'sin monstruos') + (l.players ? ' | otros jugadores: ' + l.players : ''));
    }
  }
  fighting(l, now) { return l.hp === 0 || l.close > 0 || (l.maxHp > 0 && l.hp < l.maxHp / 2) || this.hits.some(h => h.life && now - h.at <= FIGHT_MS); }
  // Al volver a entrar se compara el sitio: aparecer lejos de donde se cortó es haber muerto desconectado.
  back(o, s, d, now) {
    if (now - o.t > RETURN_MS) { o.after = 'No volviste a entrar en 30 minutos con Viaje abierto: no se sabe cómo terminó.'; this.save(); return false; }
    if (!s || !s.inGame || s.dead || s.lost || s.presence || (s.character && s.character !== this.service.character) || !d || !(d.hp > 0)) { this.backAt = null; return true; }
    if (this.backAt === null) this.backAt = now; if (now - this.backAt < SETTLE_MS) return true;
    const n = far(s.position, o.pos), away = n > FAR; if (o.kind === 'corte' && away) o.kind = 'muerte probable';
    o.after = 'Volviste ' + Math.round((now - o.t) / 1000) + ' s después ' + (away ? 'a ' + n + ' casillas de ahí' + (o.kind === 'muerte probable' ? ': lo más probable es que murieras desconectado' : '') : o.kind === 'muerte' ? 'cerca de ahí' : 'en el mismo sitio, vivo') + ', con vida ' + frac(d.hp, d.maxHp) + '.';
    o.open = false; this.backAt = null; this.save(); this.service.reportSoon(); this.service.say(o.after); return true;
  }
  brief(r, hide = false) { const w = r.who.slice(0, 4).map(x => (x.player ? (hide ? '(un jugador o jefe)' : '«' + x.name + '»') : x.name) + ' ' + x.damage + ' en ' + x.hits + (x.hits === 1 ? ' golpe' : ' golpes')); return w.length ? 'Último minuto, daño de: ' + w.join('; ') + '.' : 'No se registró daño en el último minuto.'; }
  // hide: para el reporte, sin nombres de jugadores.
  lines(r, hide = false) {
    const clean = t => hide ? t.replace(/«[^»]*»/g, '(un jugador o jefe)') : t;
    return [r.kind.toUpperCase() + ' ' + hour(r.t) + ' en ' + r.pos.join(',') + ' | ' + r.doing + ' | última vida leída ' + frac(r.hp, r.maxHp) + ', maná ' + frac(r.mana, r.maxMana) + ' | pegados ' + r.close, this.brief(r, hide), 'Curación normal: ' + r.healing, ...(r.after ? [r.after] : []), ...r.rows.map(x => '  ' + clean(x))];
  }
  now() { const d = this.io.vitals(); return d ? 'vida ' + frac(d.hp, d.maxHp) + ' | maná ' + frac(d.mana, d.maxMana) + ' | curación normal: ' + this.healing() : 'sin lectura'; }
  report() { return ['MUERTES Y CORTES EN PELEA: ' + (this.records.length || 'ninguno')].concat(...this.records.slice().reverse().map(r => this.lines(r, true))); }
  text() { const r = this.records[this.records.length - 1]; return r ? this.lines(r).join('\n') : 'Ninguna registrada.'; }
}
module.exports = { Vida };

},
"./camino.cjs": function(module, exports, require) {
'use strict';
// En IDA y VUELTA se pelea sin perseguir: Target se queda quieto y solo ataca lo que está pegado, para abrir paso.
// Al terminar el viaje (o al volver a entrar, si se cerró a medias) devuelve lo que había. No toca nada más de Target.
const MOVING = ['', 'follow', 'chaseFace', 'keepDistance', 'circle', 'avoidWave'], REACH = 1;
const nameOf = x => String(typeof x === 'string' ? x : x && x.name || '').toLowerCase();
class Road {
  constructor(service) { this.service = service; this.io = service.io; this.backup = null; }
  load(b) { this.backup = b && typeof b === 'object' && !Array.isArray(b) ? b : null; }
  async start() {
    if (this.backup) return; const v = this.service;
    try {
      const t = this.io.getConfig().target; if (!t || !t.on) return;
      const b = { list: [] }; if (MOVING.includes(t.stance)) b.stance = t.stance; if (Number.isFinite(t.maxDistance) && t.maxDistance > REACH) b.maxDistance = t.maxDistance;
      for (const x of Array.isArray(t.list) ? t.list : []) if (x && typeof x === 'object' && x.stance && MOVING.includes(x.stance)) b.list.push([nameOf(x), x.stance]);
      b.chase = await this.io.chaseMode(); this.backup = b; await v.save(); // primero se guarda: si el juego se cierra, se puede devolver
      this.io.changeConfig(c => { if ('stance' in b) c.target.stance = 'stand'; if ('maxDistance' in b) c.target.maxDistance = REACH; for (const x of c.target.list || []) if (x && typeof x === 'object' && b.list.some(l => l[0] === nameOf(x) && l[1] === x.stance)) x.stance = 'stand'; });
      if (b.chase !== 'stand') await this.io.setChase(false);
      v.trace('Camino: Target ataca sin perseguir y solo lo que está pegado.');
    } catch (e) { v.trace('No se pudo poner Target en modo camino: ' + e.message + '. El viaje sigue igual.'); }
  }
  // Solo se devuelve lo que sigue como lo dejó Viaje: un cambio hecho por la persona durante el viaje se respeta.
  async end() {
    const b = this.backup, v = this.service; if (!b) return;
    try {
      this.io.changeConfig(c => { const t = c.target; if (!t) return; if ('stance' in b && t.stance === 'stand') t.stance = b.stance; if ('maxDistance' in b && t.maxDistance === REACH) t.maxDistance = b.maxDistance; for (const [n, st] of b.list || []) { const x = (t.list || []).find(y => y && typeof y === 'object' && nameOf(y) === n && y.stance === 'stand'); if (x) x.stance = st; } });
      this.backup = null; v.save(); if (b.chase === 'chase') await this.io.setChase(true); v.trace('Camino: Target vuelve a como estaba.');
    } catch (e) { v.trace('Target sigue en modo camino, lo reintento: ' + e.message); }
  }
  report() { return this.backup ? 'EN MODO CAMINO: quieto, ataca a ' + REACH + ' casilla' : 'normal'; }
}
module.exports = { Road };

},
"./antilure.cjs": function(module, exports, require) {
'use strict';
// Anti-lure al rematar: permite perseguir al objetivo herido solo un radio corto desde que empezo la huida.
// Si no cae rapido, lo excluye temporalmente con una regla nativa de Target y deja que elija otro cercano.
const LOW_HP = 30, MAX_SQM = 2, MAX_MS = 2500, IGNORE_MS = 10000;
const clone = x => JSON.parse(JSON.stringify(x));
class AntiLure {
  constructor(service) { this.service = service; this.io = service.io; this.reset(); this.bans = 0; this.lastReason = null; }
  reset() { this.id = null; this.anchor = null; this.start = 0; this.ban = null; }
  // Solo caza normal. Viaje/escape/pruebas de camino tienen prioridad y no deben tocarse.
  stop() { this.restore(); this.id = null; this.anchor = null; this.start = 0; }
  restore() {
    const b = this.ban; if (!b) return; this.ban = null;
    try {
      const full = this.io.getConfig();
      if (!full || !full.target || !Array.isArray(full.target.list)) return;
      if (JSON.stringify(full.target.list) === b.expected) { this.io.changeConfig(c => { c.target.list = clone(b.original); }); return; }
      // La persona cambio la lista mientras tanto: quitar solo nuestra regla inyectada, no sus cambios.
      const filtered = full.target.list.filter((e, i) => !(e && e.name === b.name && e.stance === 'ignore' && !b.original.some((o, j) => JSON.stringify(o) === JSON.stringify(e) && j === i)));
      if (JSON.stringify(filtered) !== JSON.stringify(full.target.list)) this.io.changeConfig(c => { c.target.list = filtered; });
    } catch (_) { }
  }
  ignore(name, now, reason) {
    try {
      this.restore();
      const full = this.io.getConfig(); if (!full || !full.target || !name) return;
      const original = clone(Array.isArray(full.target.list) ? full.target.list : []);
      const list = clone(original);
      if (!list.length) list.push({ name: '*', stance: full.target.stance || 'follow' });
      list.push({ name, stance: 'ignore' });
      this.ban = { name, original, until: now + IGNORE_MS, expected: JSON.stringify(list) };
      this.io.changeConfig(c => { c.target.list = clone(list); });
      this.bans++; this.lastReason = reason;
      this.service.say('Anti-lure: ' + name + ' huyo con poca vida. Lo dejo ' + IGNORE_MS / 1000 + ' s y Target buscara otro.');
      if (this.service.onChange) this.service.onChange();
    } catch (e) { this.ban = null; this.service.trace('Anti-lure no pudo aplicar la pausa: ' + (e && e.message || e)); }
  }
  watch() {
    const v = this.service, io = this.io, now = io.now();
    if (this.ban) { if (now < this.ban.until) return; this.restore(); this.id = null; this.anchor = null; this.start = 0; }
    if (v.busy() || v.starting || v.escape.guarded() || v.recorder.recording) { this.id = null; this.anchor = null; this.start = 0; return; }
    const c = io.combat && io.combat(); if (!c || !c.inGame || c.lost || c.presence || c.dead || !c.botOn || !c.targetOn) { this.id = null; this.anchor = null; this.start = 0; return; }
    const id = io.targetId(); if (!id) { this.id = null; this.anchor = null; this.start = 0; return; }
    const m = (c.monsters || []).find(k => k.id === id); if (!m) return;
    if (this.id !== id) { this.id = id; this.anchor = null; this.start = 0; }
    if (m.hp > LOW_HP) { this.anchor = null; this.start = 0; return; }
    const pos = io.position && io.position(); if (!pos) return;
    if (this.anchor === null) { this.anchor = pos.slice(); this.start = now; return; }
    const moved = Math.max(Math.abs(pos[0] - this.anchor[0]), Math.abs(pos[1] - this.anchor[1]));
    const timedOut = now - this.start >= MAX_MS, tooFar = moved > MAX_SQM;
    if (!timedOut && !tooFar) return;
    const name = String(m.name || ''); const reason = tooFar ? 'radio ' + MAX_SQM + ' sqm' : 'tiempo ' + MAX_MS / 1000 + ' s';
    this.id = null; this.anchor = null; this.start = 0;
    this.ignore(name, now, reason);
  }
}
module.exports = { AntiLure, LOW_HP, MAX_SQM, MAX_MS, IGNORE_MS };

},
"./autoreply.cjs": function(module, exports, require) {
'use strict';
const BUILT = ['bot', 'b0t', 'botter', 'botr', 'btr', 'afk'];
const DEFAULT_RESP = ['-.-', 'no', '...', 'lol', 'looser?', 'que dices', 'no soy bot', 'estoy jugando', 'jajaja'];
const AFK_RESP = ['vuelvo', 'estoy aqui', 'ya estoy'];
const COOLDOWN_MS = 20000, GLOBAL_MS = 2500;
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
function terms(raw) { return String(raw || '').split(/[\n,;]+/).map(norm).filter(Boolean); }
function matches(text, customs) {
  const tokens = norm(text).split(/\s+/).filter(Boolean); if (!tokens.length) return null;
  const all = BUILT.concat(terms(customs)); let afk = false, bot = false;
  for (const t of tokens) { if (!all.includes(t)) continue; if (t === 'afk') afk = true; else bot = true; }
  return bot ? 'bot' : afk ? 'afk' : null;
}
class AutoReply {
  constructor(service) { this.v = service; this.io = service.io; this.reset(); }
  reset() { this.people = new Map(); this.lastGlobal = -Infinity; this.sent = 0; }
  heard(text, msg) {
    const v = this.v, io = this.io, s = v.settings || {}; if (s.autoResp === false || v.busy() || v.starting || v.escape.guarded()) return null;
    const m = msg && typeof msg === 'object' ? msg : {}, author = String(m.author || '').trim(); if (!author) return null;
    if (v.character && author.toLowerCase() === String(v.character).toLowerCase()) return null; if (m.isSelf === true || m.own === true) return null;
    const kind = matches(m.text || text, s.autoRespPalabras || ''); if (!kind) return null;
    const now = io.now(), key = author.toLowerCase(), p = this.people.get(key) || { i: 0, last: -Infinity, lastReply: '' };
    if (now - p.last < (Number(s.autoRespCooldown) || COOLDOWN_MS) || now - this.lastGlobal < GLOBAL_MS) return null;
    const custom = terms(s.autoRespRespuestas || ''); let pool = custom.length ? custom : kind === 'afk' ? AFK_RESP : DEFAULT_RESP;
    let reply = pool[p.i % pool.length]; if (reply === p.lastReply && pool.length > 1) reply = pool[(p.i + 1) % pool.length];
    p.i = pool.indexOf(reply) + 1; p.last = now; p.lastReply = reply; this.lastGlobal = now; this.people.set(key, p);
    const priv = m.mode === 4 || m.private === true || m.kind === 'pm';
    Promise.resolve(priv && typeof io.pm === 'function' ? io.pm(author, reply) : io.chat(reply)).catch(() => {});
    this.sent++; s.autoRespLast = reply; if (typeof v.onChange === 'function') v.onChange();
    return { reply, kind, author, channel: priv ? 'private' : 'public' };
  }
}
module.exports = { AutoReply, matches, DEFAULT_RESP, AFK_RESP, BUILT };

},
"./alarma.cjs": function(module, exports, require) {
'use strict';
// Alarma al teléfono: el juego se cortó, el personaje dejó de avanzar, control de presencia o viaje fallido.
// Solo avisa a la persona; no responde nada ni manda órdenes al juego. "Alarma al telefono.cmd" lee lo que se deja en STORE y lo envía.
const STORE = 'viaje-alarma', CUT_MS = 5000, FRESH_MS = 5000, AGAIN_MS = 120000, TIMES = 3, LIMIT = [20, 600, 60];
class PhoneAlarm {
  constructor(service) { this.service = service; this.io = service.io; this.sent = 0; this.lastText = ''; this.n = 0; this.reset(); }
  reset() { this.workedAt = null; this.sign = null; this.still = null; this.open = {}; }
  seconds() { return this.service.settings.alarmaSeg; }
  // Manda la alarma. El archivo se escribe aunque el juego esté cortado.
  async fire(kind, text) {
    this.io.alert(text); if (!this.service.settings.alarmaTel && kind !== 'prueba') return false;
    const at = this.io.now(); this.sent++; this.lastText = new Date(at).toISOString().slice(11, 19) + ' ' + text;
    try { await this.io.writeStore(STORE, { id: new Date(at).toISOString() + '-' + (++this.n), at, kind, text: String(text).slice(0, 200) }); return true; }
    catch (e) { this.service.say('No se pudo dejar la alarma para el teléfono: ' + (e.message || e)); return false; }
  }
  // Mientras dure el problema se repite, como mucho TIMES veces.
  hold(kind, on, text) {
    if (!on) { delete this.open[kind]; return; }
    const now = this.io.now(), o = this.open[kind] = this.open[kind] || { n: 0, next: now }; if (o.n >= TIMES || now < o.next) return;
    const t = text(); if (!o.n) { this.service.say('ALARMA: ' + t); if (kind !== 'presencia') this.service.reportSoon(); }
    o.n++; o.next = now + AGAIN_MS; this.fire(kind, t);
  }
  // Se llama una vez por segundo.
  watch() {
    const v = this.service, now = this.io.now(), s = this.io.snapshot(); if (!v.settings.alarmaTel || !v.character || v.loading) { this.reset(); return; }
    const inside = !!s && s.inGame && !(s.character && s.character !== v.character), hunting = v.cavebotControl.status().intent;
    if (!inside) {
      this.still = null; this.hold('parado', false); this.hold('presencia', false); if (s && s.inGame) { this.workedAt = null; this.outAt = null; this.hold('corte', false); return; }
      if (this.outAt == null) this.outAt = now;
      this.hold('corte', this.workedAt !== null && this.outAt - this.workedAt <= FRESH_MS && now - this.outAt >= CUT_MS, () => 'Se cortó el juego mientras el bot trabajaba. Entra a revisar.');
      return;
    }
    if (this.open.corte) v.trace('Alarma: el personaje volvió a entrar.'); this.outAt = null; this.hold('corte', false);
    this.workedAt = !s.dead && (hunting || v.busy() || v.escape.guarded()) ? now : null;
    this.hold('presencia', s.presence === true && !s.dead, () => 'Control de presencia: respóndelo en el juego.');
    const holds = [...v.cavebotControl.holds], idle = !hunting || s.dead || s.lost || s.presence || !s.botOn || v.busy() || v.starting || v.recorder.recording || v.escape.guarded() || v.autoDrop.busy || holds.some(h => h === 'mana' || h === 'autodrop' || h === 'trip');
    if (idle) { this.still = null; this.hold('parado', false); return; }
    // Avanzar es caminar o hacerle daño a algo cercano. Pelear mucho rato quieto no es estar parado.
    const place = String(s.position), hp = new Map((s.monsters || []).filter(m => m.dist <= 3).map(m => [m.id, m.hp])), old = this.still;
    const moved = !old || old.place !== place || [...old.hp].some(([id, h]) => hp.has(id) && hp.get(id) < h);
    this.still = { place, hp, at: moved ? now : old.at };
    this.hold('parado', now - this.still.at >= this.seconds() * 1000, () => 'El personaje lleva ' + Math.round((now - this.still.at) / 1000) + ' segundos sin avanzar. Entra a revisar.');
  }
  report() { return (this.service.settings.alarmaTel ? 'encendida' : 'apagada') + ' | parado: ' + this.seconds() + ' s | enviadas: ' + this.sent + (this.lastText ? ' | última ' + this.lastText : ''); }
}
module.exports = { PhoneAlarm, ALARM_LIMIT: LIMIT };

},
"./cavebot_control.cjs": function(module, exports, require) {
'use strict';
// Único dueño de las transiciones automáticas de Cavebot.
// intención de la persona != estado efectivo. Las pausas son reservas independientes por prioridad.
class CavebotControl {
  constructor(service) { this.service = service; this.io = service.io; this.intent = this.io.cavebotOn(); this.applied = this.io.cavebotOn(); this.holds = new Set(); this.reason = 'manual'; }
  reload() { this.why = ''; this.holds.clear(); this.intent = this.io.cavebotOn(); this.applied = this.intent; this.reason = 'perfil cargado'; }
  sync() {
    const actual = this.io.cavebotOn();
    if (actual !== this.applied) {
      this.applied = actual; this.intent = actual; this.holds.clear();
      this.reason = actual ? 'manual-on' : 'manual-off'; this.why = '';
    }
  }
  safe() {
    const v = this.service, s = this.io.snapshot();
    return !!s && s.inGame && !s.dead && !s.lost && !s.presence && !v.loading && !v.escape.guarded() && !(v.recorder && v.recorder.recording);
  }
  apply() {
    this.sync();
    const want = this.intent && this.holds.size === 0, actual = this.io.cavebotOn();
    if (want && !this.safe()) return actual; // abstenerse de encender, nunca apagar por un estado transitorio
    const desired = want;
    if (desired !== actual) {
      try { this.io.setCavebot(desired); this.applied = this.io.cavebotOn(); } catch (_) { return false; }
    }
    return this.io.cavebotOn() === desired;
  }
  reconcile() { this.apply(); }
  pause(owner) { this.sync(); if (!this.intent) return false; this.holds.add(owner); this.apply(); return true; }
  release(owner, allowResume = true, why = '') {
    this.sync(); this.holds.delete(owner);
    if (!allowResume) { if (this.intent) this.why = why; this.intent = false; this.applied = this.io.cavebotOn(); }
    this.apply();
  }
  // Acción explícita de la persona (botón Dejar apagado): apaga y congela su intención en OFF.
  userOff(reason) { this.sync(); this.why = ''; this.intent = false; this.holds.clear(); this.reason = reason || 'apagado por la persona'; if (this.io.cavebotOn()) { try { this.io.setCavebot(false); } catch (_) {} } this.applied = this.io.cavebotOn(); }
  status() { this.sync(); return { intent: this.intent, effective: this.io.cavebotOn(), holds: [...this.holds], reason: this.reason }; }
  report() {
    const st = this.status(); return (st.effective ? 'ENCENDIDO' : 'APAGADO') + ' | intención: ' + (st.intent ? 'encendido' : this.why ? 'apagado porque ' + this.why : 'apagado por ti') + ' | pausas: ' + (st.holds.join(' > ') || 'ninguna');
  }
}
module.exports = { CavebotControl };

},
"./profiles.cjs": function(module, exports, require) {
'use strict';
// Perfiles completos: configuración de TODOS los módulos del motor + datos de Viaje de este personaje.
const { TripRoutes } = require('./routes.cjs');
const INDEX = 'viaje-perfiles:v1', KEY = id => 'viaje-perfil:' + id, MAX = 30;
const CLEAN='Respaldo automático antes de limpiar';
const DEFAULTS={auto:false,autoOro:0,cooldownMin:2,frases:['hi','deposit all','yes'],hotkeyBanco:null,autoReporte:true,esperar:false,esperarDist:3,vigilante:true,datosJuego:'',autoDrop:false,autoDropIds:[],waitMana:false,manaPause:30,manaFull:100,pushParcels:true,banquero:'',alarmaTel:true,alarmaSeg:60};
const clone = v => v === undefined || v === null ? null : JSON.parse(JSON.stringify(v));
const bad = message => Object.assign(new Error(message), { code: 'validation', expected: true });
class Profiles {
  constructor(service) { this.service = service; this.io = service.io; this.list = []; this.msg = 'Sin perfiles todavía.'; }
  async refresh() { const idx = await this.io.readStore(INDEX); this.list = idx && Array.isArray(idx.profiles) ? idx.profiles.slice(0, MAX) : []; return this.list; }
  checkSafe(action) {
    const v = this.service;
    // Guardar no necesita detener la caza: sólo exige que no haya una escritura/operación a medias.
    if (v.busy() || v.starting || v.recorder.recording || v.escape.guarded() || v.autoDrop.busy) throw bad('para ' + action + ' un perfil espera a que terminen viaje, grabación, escape o la tirada actual de AutoDrop');
    // Importar o limpiar cambian toda la configuración en caliente: sí requieren estado estable, sin pausas activas.
    if (action !== 'guardar' && (v.combat.holding || v.autoDrop.holding || v.manaRest.holding || (v.cavebotControl && v.cavebotControl.holds.size))) throw bad('para ' + action + ' un perfil espera a que terminen los combates y las pausas de combate/maná/AutoDrop');
  }
  snapshot() {
    const v = this.service, c = v.io.getConfig();
    if (!c || typeof c !== 'object' || !c.cavebot || !c.healing || !c.attack) throw bad('no se pudo leer la configuración completa del motor');
    const engine = clone(c); if (v.cavebotControl) engine.cavebot.on = v.cavebotControl.intent === true; // guardar la intención, no el OFF temporal de una pausa
    return { version: 1, engine, trip: { routes: v.routes.serialize(), settings: clone(v.settings), escape: clone(v.escape.settings), escapeBackup: clone(v.escape.backup) } };
  }
  async save(rawName) {
    const v = this.service, name = String(rawName == null ? '' : rawName).trim().replace(/\s+/g, ' ').slice(0, 50); if (!name) throw bad('escribe un nombre para el perfil');
    await v.saving; this.checkSafe('guardar'); const snap = this.snapshot(); let idx; try { idx = await this.refresh(); } catch (_) { idx = this.list; }
    const old = idx.find(p => p.name.toLowerCase() === name.toLowerCase()), at = new Date().toISOString(), id = old ? old.id : 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    snap.name = name; snap.character = v.character || null; snap.createdAt = old ? old.createdAt : at; snap.updatedAt = at;
    await this.io.writeStore(KEY(id), snap);
    const meta = { id, name, character: snap.character, updatedAt: at, createdAt: snap.createdAt, summary: this.summary(snap) };
    const profiles = old ? idx.map(p => p.id === id ? meta : p) : [...idx, meta].slice(-MAX);
    await this.io.writeStore(INDEX, { v: 1, profiles }); this.list = profiles; this.msg = (old ? 'Perfil actualizado: ' : 'Perfil guardado: ') + name + ' — ' + snap.character; v.onChange(); return meta;
  }
  summary(snap) { const c = snap.engine || {}, on = Object.keys(c).filter(k => c[k] && typeof c[k] === 'object' && c[k].on === true); const r = snap.trip.routes || {}; return { modules: on, routes: { ida: (r.ida || []).length, vuelta: (r.vuelta || []).length, escape: (r.escape || []).length }, autoDrop: !!(snap.trip.settings || {}).autoDrop, waitMana: !!(snap.trip.settings || {}).waitMana }; }
  async load(id) {
    const v = this.service; await v.saving; this.checkSafe('importar');
    const meta = this.list.find(p => p.id === id); if (!meta) throw bad('elige un perfil guardado'); const snap = await this.io.readStore(KEY(id));
    if (!snap || snap.version !== 1 || !snap.engine || !snap.trip || !snap.trip.routes || !snap.trip.settings) throw bad('el perfil está incompleto o dañado');
    TripRoutes.parse(snap.trip.routes); // valida antes de tocar nada
    v.io.replaceConfig(snap.engine);
    v.combat.reset(); v.autoDrop.reset(); v.manaRest.reset(); if (v.cavebotControl && v.cavebotControl.reload) v.cavebotControl.reload();
    v.setRoutes(TripRoutes.parse(snap.trip.routes)); v.configure(clone(snap.trip.settings)); v.escape.load(snap.trip.escape || null, snap.trip.escapeBackup || null); await v.save();
    this.msg = 'Perfil importado: ' + snap.name + ' — todos los sistemas del motor y Viaje restaurados.'; v.onChange(); return meta;
  }
  async clearCurrent() {
    const v = this.service; await v.saving; this.checkSafe('limpiar');
    // Red de seguridad: nunca se pierde la configuración que se está limpiando.
    const backup = await this.save(CLEAN);
    const clean = clone(v.io.getConfig());
    for (const [k, val] of Object.entries(clean)) if (!['v', 'on', 'hunt', 'direct'].includes(k) && val && typeof val === 'object' && typeof val.on === 'boolean') val.on = false;
    for (const [k, val] of Object.entries(clean)) {
      if (!val || typeof val !== 'object' || Array.isArray(val) || k === 'v' || k === 'on' || k === 'hunt' || k === 'direct') continue;
      for (const list of ['list', 'rules', 'heals', 'items']) if (Array.isArray(val[list])) val[list] = [];
    }
    v.io.replaceConfig(clean); v.combat.reset(); v.autoDrop.reset(); v.manaRest.reset(); if (v.cavebotControl && v.cavebotControl.reload) v.cavebotControl.reload();
    v.setRoutes(new TripRoutes()); v.escape.load(null, null); v.configure(clone(DEFAULTS)); await v.save();
    this.msg = 'Configuración actual limpia: módulos apagados, rutas/diálogos y ajustes de Viaje vaciados. Respaldo guardado como "' + CLEAN + '". Tus demás perfiles no se tocaron.'; v.onChange(); return backup;
  }
  async remove(id) {
    const meta = this.list.find(p => p.id === id); if (!meta) throw bad('elige un perfil guardado');
    const profiles = this.list.filter(p => p.id !== id); await this.io.writeStore(INDEX, { v: 1, profiles }); try { await this.io.writeStore(KEY(id), null); } catch (_) {}
    this.list = profiles; this.msg = 'Perfil eliminado: ' + meta.name; this.service.onChange(); return meta;
  }
}
module.exports = { Profiles };

},
"./diagnostico.cjs": function(module, exports, require) {
'use strict';
// Recoge TODO lo que falla mientras se juega: errores de la página, acciones que el juego negó, cortes de lectura y
// el estado de los últimos minutos. Solo guarda en memoria. No copia el chat ni el tráfico del juego.
const MAX_FAULTS = 30, MAX_SAMPLES = 75, NOISE = /ResizeObserver loop/i;
const MAX_HUNT = 120, STOPPED = { 'targeting-monster': 'parado, peleando', 'waiting-for-attack': 'parado, espera a que Target ataque', 'player-target': 'parado, atacas a un jugador', 'lure-leash': 'parado, espera al que lurea', resting: 'parado, recupera vida o maná', delay: 'parado, Delay', 'no-path': 'sin camino', 'no-script': 'sin script', 'waiting-player': 'parado, espera a un jugador' };
const short = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').slice(0, n);
class Diagnostics {
  constructor(now = () => Date.now()) { this.now = now; this.faults = []; this.samples = []; this.denied = new Map(); this.total = 0; this.onFault = null; this.reading = null; this.hunt = []; this.phase = null; this.mixed = 0; this.attacks = []; this.sent = new Map(); this.wire = null; this.cancelled = 0; this.bridgeTrace = []; this.frameTrace = []; this.bridgeSeq = 0; this.frameSeq = 0; this.bridgeDropped = 0; this.frameDropped = 0; this.frameSkipped = 0; this.prefixTotals = new Map(); this.wrappedAttacks = 0; this.lastTarget = null; this.lastNear = []; this.decodedTarget = null; }
  fault(where, e, extra = '') {
    const message = short(e && e.message || e, 300); if (!message || NOISE.test(message)) return;
    const known = this.faults.find(f => f.where === where && f.message === message); this.total++;
    if (known) { known.times++; known.last = this.now(); return; } // repetido: se cuenta, no se vuelve a avisar
    this.faults.push({ at: this.now(), last: this.now(), where, message, extra: short(extra, 120), stack: e && e.stack ? short(String(e.stack).split('\n').slice(1, 5).join(' < '), 400) : '', times: 1 });
    if (this.faults.length > MAX_FAULTS) this.faults.shift();
    if (this.onFault) this.onFault();
  }
  // Acciones que el juego o el motor rechazaron, contadas por tipo y motivo.
  deny(request, why) {
    const key = (request.call || request.kind) + ': ' + short(why, 80), d = this.denied.get(key) || { times: 0 };
    d.times++; d.last = this.now(); this.denied.set(key, d); if (this.denied.size > 40) this.denied.delete(this.denied.keys().next().value);
  }
  install(window) {
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('error', ev => this.fault('página', ev.error || ev.message, (ev.filename ? short(ev.filename, 300).slice(-60) + ':' : '') + (ev.lineno || '') + (ev.colno ? ':' + ev.colno : '')));
      window.addEventListener('unhandledrejection', ev => this.fault('promesa', ev.reason || 'rechazo sin motivo'));
    }
    const c = window.console, original = c && c.error; if (typeof original !== 'function') return;
    c.error = (...a) => { try { const e = a.find(x => x instanceof Error); this.fault('consola', e || a.map(x => typeof x === 'string' ? x : '').join(' ')); } catch (_) { } return original.apply(c, a); };
  }
  sentPacket(op, size) { const k = op + ':' + (size > 9 ? '10+' : size); if (this.sent.has(k) || this.sent.size < 60) this.sent.set(k, (this.sent.get(k) || 0) + 1); }
  observeBridge(request, response, ms, why) {
    const MAX = 24;
    try {
      const uint8 = s => Array.from(new TextEncoder().encode(String(s == null ? '' : s)));
      const hex = (a, n) => a.slice(0, n).map(x => x.toString(16).padStart(2, '0')).join('');
      let req = '', res = ''; try { req = JSON.stringify(request); } catch (_) { req = '[solicitud no serializable]'; } try { res = JSON.stringify(response); } catch (_) { res = '[respuesta no serializable]'; }
      const rb = uint8(req), sb = uint8(res);
      this.bridgeTrace.push({ n: ++this.bridgeSeq, at: this.now(), ok: !why, error: String(why || ''), ms: ms, reqBytes: rb.length, reqHex: hex(rb, 160), resBytes: sb.length, resHex: hex(sb, 96) });
      if (this.bridgeTrace.length > MAX) { this.bridgeTrace.shift(); this.bridgeDropped++; }
    } catch (_) { this.bridgeDropped++; }
  }
  observeFrame(frame, bytes) {
    if (this.reading !== 'normal') { this.frameSkipped++; return; }
    const MAX = 100, PER_PREFIX = 20, SIZE = 160;
    try {
      const a = bytes || ''; let h = ''; for (let i = 0; i < Math.min(a.length, SIZE); i++) h += a.charCodeAt(i).toString(16).padStart(2, '0');
      const seq = ++this.frameSeq, entry = { n: seq, at: this.now(), dir: String(frame.dir || 'out'), layer: String(frame.op), bytes: a.length, first: h };
      const prefix = h.slice(0, 4); this.prefixTotals.set(prefix, (this.prefixTotals.get(prefix) || 0) + 1);
      // Cupo por prefijo: rafagas periodicas (a701 en una sesion, 5e01 en otra) no llenan el buffer.
      this.frameTrace.push(entry);
      let same = 0; for (const e of this.frameTrace) if (e.first.slice(0, 4) === prefix) same++;
      if (same > PER_PREFIX) { const i = this.frameTrace.findIndex(e => e.first.slice(0, 4) === prefix); this.frameTrace.splice(i, 1); this.frameDropped++; }
      if (this.frameTrace.length > MAX) { this.frameTrace.shift(); this.frameDropped++; }
    } catch (_) { this.frameDropped++; }
  }
  bytesText() {
    if (!this.bridgeTrace.length && !this.frameTrace.length) return 'BYTES OBSERVADOS: todavia no hay acciones capturadas.';
    const hour = t => new Date(t).toISOString().slice(11, 19), out = [];
    out.push('BYTES OBSERVADOS - CAPA ADDON: engineHost.act (JSON UTF-8 del puente, NO es el paquete real del juego). max 160 bytes pedido / 96 respuesta:');
    for (const e of this.bridgeTrace) out.push('#' + e.n + ' ' + hour(e.at) + (e.ok ? ' OK ' : ' RECHAZADO[' + e.error + '] ') + e.ms + 'ms reqBytes=' + e.reqBytes + ' reqHex=' + e.reqHex + ' resBytes=' + e.resBytes + ' resHex=' + e.resHex);
    out.push('Acciones de puente registradas=' + this.bridgeSeq + ' omitidas por limite=' + this.bridgeDropped);
    out.push('BYTES OBSERVADOS - CAPA RUNTIME: runtime.session.frames salientes (base64 decodificado; primeros 160 bytes). Puede ser una capa ya modificada, no necesariamente el paquete real:');
    for (const e of this.frameTrace) out.push('#' + e.n + ' ' + hour(e.at) + ' ' + e.dir + ' op=' + e.layer + ' bytes=' + e.bytes + ' hex=' + e.first);
    const pref = [...this.prefixTotals].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, n]) => (k || '?') + ':' + n).join(' ');
    out.push('Frames registrados=' + this.frameSeq + ' acciones-no-periodicas-en-buffer=' + this.frameTrace.length + ' omitidas-fuera-de-juego=' + this.frameSkipped + ' omitidas-por-limite=' + this.frameDropped);
    out.push('Prefijos observados (primeros 2 bytes en hex:total): ' + (pref || 'ninguno') + ' | cupo 20 por prefijo, max 100 frames');
    return out.join('\n');
  }
  noteWrappedAttack(hex, targetId) { this.wrappedAttacks++; const id = Number(targetId) >>> 0, near = this.lastNear.find(m => m.id === id), nr = this.lastNear.map(m => m.id + '@' + m.dist + '(hp' + m.hp + ')').join(',') || 'ninguno'; this.decodedTarget = { id, hp: near ? near.hp : null, dist: near ? near.dist : null, at: this.now() }; if (near) this.lastTarget = { id, hp: near.hp, dist: near.dist, at: this.now() }; this.attackEvent('el juego envió ataque ENVUELTO (firma 11 bytes 0140): ' + hex + ' | objetivoBytes id=' + id + (near ? ' hp=' + near.hp + ' dist=' + near.dist + ' (coincide con monstruo cercano)' : ' (sin datos actuales de hp/dist)') + ' | monstruos cercanos: ' + nr); }
  attackEvent(text) {
    if (text === 'el servidor quitó el objetivo') this.cancelled++;
    const last = this.attacks[this.attacks.length - 1], now = this.now(); if (last && last.text === text) { last.times++; last.last = now; return; }
    this.attacks.push({ at: now, last: now, text, times: 1 }); if (this.attacks.length > 60) this.attacks.shift();
  }
  attackText() {
    const hour = t => new Date(t).toISOString().slice(11, 19);
    return ['ÓRDENES DE ATAQUE: ' + (this.wire === false ? 'no se pueden leer en este motor' : this.attacks.length ? '' : 'ninguna'), ...this.attacks.map(a => hour(a.at) + ' ' + a.text + (a.times > 1 ? ' x' + a.times + ', último ' + hour(a.last) : '')), 'Paquetes enviados (tipo:bytes=veces): ' + ([...this.sent].map(([k, n]) => k + '=' + n).join(' ') || 'ninguno')];
  }
  // Línea de tiempo de caza: una fila cada vez que cambia lo que hace el Cavebot o a quién se ataca.
  watch(io, service = null) {
    let c; try { c = io.cavebotState(); } catch (e) { this.fault('lectura del Cavebot', e); return; }
    if (!c) return;
    if (c.activity === 'targeting' && this.lastActivity !== 'targeting') this.attackEvent('Target pidió atacar'); this.lastActivity = c.activity; if (c.target) this.lastTarget = { id: c.target.id, hp: c.target.hp, dist: c.target.dist, at: this.now() };
    const now = this.now(), doing = !c.on ? (service && service.combat.holding ? 'EN PAUSA POR COMBATE (Viaje)' : 'apagado') : !c.reason ? 'sin datos' : STOPPED[c.reason] || 'camina', both = doing === 'camina' && !!c.target;
    const why = !both ? '' : c.lure && c.lure.active ? 'Lure activo desde el paso ' + c.lure.step : c.ignored ? 'el motor ignora a ese monstruo (8 s sin daño o sin poder llegar)' : c.event && String(c.event).includes('attack-wait-expired') ? 'Target dejó de esperar el ataque (attack-wait-expired)' : 'motivo no identificado';
    const key = [doing, c.target ? c.target.id : '', why].join('|'); let p = this.phase;
    if (!p || p.key !== key) {
      p = this.phase = { key, at: now, last: now, doing, both, why, steps: 0, pos: c.pos, index: c.index, target: c.target, hp: c.target ? c.target.hp : null, reasons: new Set(), near: c.near, lure: c.lure, event: c.event, told: false };
      this.hunt.push(p); if (this.hunt.length > MAX_HUNT) this.hunt.shift();
    }
    const moved = Math.max(Math.abs(c.pos[0] - p.pos[0]), Math.abs(c.pos[1] - p.pos[1])) || (c.pos[2] !== p.pos[2] ? 1 : 0); if (moved) { p.steps += moved; p.pos = c.pos; }
    p.last = now; if (c.target) p.hp = c.target.hp; if (c.reason && p.reasons.size < 4) p.reasons.add(c.reason); if (c.near.length > p.near.length) p.near = c.near; p.event = c.event || p.event;
    if (p.both && p.steps >= 3 && !p.told) { p.told = true; this.mixed++; if (!(c.lure && c.lure.active)) this.fault('caza', 'el Cavebot camina mientras ataca: ' + why); }
  }
  huntText() {
    const row = p => new Date(p.at).toISOString().slice(11, 19) + ' ' + ((p.last - p.at) / 1000).toFixed(1) + 's | ' + (p.told ? 'ATACA Y CAMINA: ' + p.why : p.doing) + ' | paso ' + (p.index ?? '?') + ' | se movió ' + p.steps + ' | ' + (p.target ? 'ataca a ' + p.target.name + ' ' + p.target.hp + '%→' + p.hp + '% a ' + p.target.dist : 'sin objetivo') + ' | monstruos a [' + p.near.join(',') + ']' + (p.lure ? ' | Lure paso ' + p.lure.step + (p.lure.active ? ' activo' : ' en pausa') + ', junta ' + p.lure.lured : '') + ' | motor: ' + [...p.reasons].join(',') + (p.event ? ' / ' + p.event : '');
    return ['CAZA PASO A PASO: ' + (this.hunt.length ? 'atacó caminando ' + this.mixed + ' veces' : 'sin datos'), ...this.hunt.map(row)];
  }
  sample(io, service) {
    let s; try { s = io.snapshot(); } catch (e) { this.fault('lectura del juego', e); return; }
    const reading = !s ? 'sin lectura' : !s.inGame ? 'fuera del juego' : s.lost ? 'lectura perdida' : s.dead ? 'muerto' : s.presence ? 'control de presencia' : 'normal'; if (s && reading === 'normal' && Array.isArray(s.monsters)) this.lastNear = s.monsters.map(m => ({ id: m.id, hp: m.hp, dist: m.dist }));
    if (this.reading !== null && reading !== this.reading) { service.trace('Juego: ' + reading); if (reading === 'lectura perdida' || (reading === 'sin lectura' && this.reading === 'normal')) this.fault('motor', reading); }
    this.reading = reading;
    let h = null; try { h = io.hunt(); } catch (_) { }
    if (h && reading === 'normal') { const mods = { Bot: h.bot, Caza: h.hunt, Target: h.on.target, Attack: h.on.attack, Cavebot: h.on.cavebot || service.combat.holding }; if (this.mods) for (const k of Object.keys(mods)) if (mods[k] !== this.mods[k]) service.trace(k + ' pasó a ' + (mods[k] ? 'encendido' : 'apagado')); this.mods = mods; }
    this.samples.push([new Date(this.now()).toISOString().slice(11, 19), s && s.position ? s.position.join(',') : '-', service.state, reading, 'oro ' + (s ? s.gold : '?'), 'cavebot ' + (io.cavebotOn() ? 'sí' : 'no'), 'target ' + (h && h.on.target ? 'sí' : 'no'), 'ataca a ' + (h ? h.target : '?'), 'monstruos a [' + (h ? h.monsters.join(',') : '?') + ']', 'motor ' + (h ? h.activity : '?')].join(' | '));
    if (this.samples.length > MAX_SAMPLES) this.samples.shift();
  }
  text() {
    const hour = t => new Date(t).toISOString().slice(11, 19), out = [];
    out.push('ERRORES CAPTADOS: ' + this.total); for (const f of this.faults) out.push(hour(f.at) + ' [' + f.where + '] ' + f.message + (f.extra ? ' (' + f.extra + ')' : '') + (f.times > 1 ? ' x' + f.times + ', último ' + hour(f.last) : '') + (f.stack ? '\n    ' + f.stack : ''));
    out.push('', 'ACCIONES RECHAZADAS: ' + (this.denied.size ? '' : 'ninguna')); for (const [k, d] of this.denied) out.push(k + ' x' + d.times + ', última ' + hour(d.last));
    out.push('', ...this.huntText(), '', ...this.attackText(), '', 'ÚLTIMOS MINUTOS', ...this.samples); return out;
  }
}
// Casillas alrededor: ids y qué son para el módulo (r cuerda, d pala, u usar, s cambio de piso).
function tileMap(io, center, radius = 5) {
  const MARK = { rope: 'r', dig: 'd', use: 'u', step: 's', none: '' }, rows = [];
  for (let dy = -radius; dy <= radius; dy++) { const row = []; for (let dx = -radius; dx <= radius; dx++) { const t = [center[0] + dx, center[1] + dy, center[2]], ids = io.tileIds(t); row.push((dx || dy ? '' : '@') + (ids ? ids.join('+') + (MARK[io.tileKind(t)] || '') : '.')); } rows.push(row.join(' ')); }
  return rows;
}
module.exports = { Diagnostics, tileMap };

},
"./report.cjs": function(module, exports, require) {
'use strict';
// Reporte para diagnosticar fallos. No envía nada: el envío lo hace aparte "Enviar reporte.cmd".
const { summary } = require('./routes.cjs');
const VERSION = 'v57', LOG_LINES = 80, MAX_CHARS = 76000;
// Sin nombres: ni el del personaje ni los de otros jugadores hacen falta para reparar.
function redact(text, character) {
  let t = String(text).replace(/(PK en pantalla: )[^\n]*/g, (_, p) => p + '(jugador).');
  t = t.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '(correo)').replace(/\b(github_pat_\w+|gh[pousr]_\w+|[A-Za-z0-9_-]{40,})\b/g, '(oculto)');
  t = t.replace(/«[^»\n]*»/g, '(un jugador o jefe)');
  if (character) t = t.split(character).join('(personaje)');
  return t;
}
function routeInfo(service, w) {
  if (service.recorder.recording === w) return 'grabando: ' + service.recorder.steps.length + ' pasos';
  const s = summary(service.fixed(w)), rep = service.repaired(w), fx = rep.fixed.length; if (!s.steps) return 'sin grabar';
  return `${s.steps} pasos, ${s.floors} cambios de piso (${s.rope} cuerda, ${s.shovel} pala), ${s.hotkeys} hotkeys, ${s.sells} ventas${fx ? ', ' + fx + ' corregidos al reproducir' : ''}${rep.cut ? ' | ' + rep.cut + ' grabados de más en la cueva, no se caminan' : ''}`;
}
function buildReport(service, io) {
  const info = w => routeInfo(service, w);
  const part = (title, fn) => { try { return title + ': ' + fn(); } catch (e) { return title + ': no disponible (' + e.message + ')'; } }, c = service.settings, esc = service.escape;
  const out = ['VIAJE ' + VERSION + ' | ' + service.state + (service.blocked ? ' | detenido por un fallo' : ''),
    part('Fecha', () => { const off = -new Date(io.now()).getTimezoneOffset() / 60; return new Date(io.now()).toISOString() + ' | las horas de este reporte son UTC; hora de la PC = UTC' + (off < 0 ? '−' : '+') + Math.abs(off); }),
    part('Personaje', () => service.vida.now()),
    part('Oro visto', () => service.goldText()),
    part('Viaja al llegar a', () => c.autoOro + ' de oro | Cavebot: ' + (io.cavebotOn() ? 'sí' : 'no') + ' | automático: ' + (c.auto ? 'sí' : 'no') + ' | espera: ' + c.cooldownMin + ' min'),
    part('Frases', () => c.frases.join(' / ') + ' | banquero: ' + (c.banquero || 'sin nombre')),
    part('Barra', () => io.hotbar().map(h => (h.label ? h.label + '=' : '') + h.name + (h.mode ? '(' + h.mode + ')' : '')).join(', ') || 'vacía'),
    part('IDA', () => info('ida')), part('VUELTA', () => info('vuelta')),
    part('ESCAPE', () => { const p = esc.problems(); return info('escape') + ' | ' + (esc.settings.on ? 'activado' : 'apagado') + ' | ' + ([...p.blocking, ...p.notes].join('; ') || 'listo'); }),
    part('Curación de escape', () => JSON.stringify(esc.settings.healing)),
    part('Alarma PK', () => { const p = io.pkAlarm(); return (p.enabled ? 'encendida' : 'apagada') + ' | PK a la vista: ' + p.threats.length + ' | te atacaron hace 5 min: ' + service.escape.hits.size; }),
    part('Alarma al teléfono', () => service.phone.report()),
    part('Motor', () => io.stats()),
    part('Caza', () => io.huntSettings()), part('Target en el camino', () => service.road.report()),
    part('NPC a la vista', () => io.npcs().slice(0, 6).map(n => n.name + ' a ' + n.dist).join(', ') || 'ninguno'),
    part('Compatibilidad', () => service.compat.text()),
    part('Esperar al combate', () => (c.esperar ? 'sí, a ' + c.esperarDist + ' casillas' : 'no') + ' | pausas ' + service.combat.pauses + ' | sin daño 20 s ' + service.combat.stalls + ' | Target no ataca ' + service.combat.idles + ' | tras pared ahora ' + service.combat.walled + (service.combat.holding ? ' | EN PAUSA AHORA' : '')),
    part('Auto Drop', () => service.autoDrop ? service.autoDrop.report() : 'no disponible'),
    part('Barcos', () => ['ida', 'vuelta'].flatMap(w => service.boats(w).map((b, i) => w.toUpperCase() + ' ' + (i + 1) + ' (' + (b.sure ? 'barco' : 'salto') + ' a ' + b.to + '): ' + (b.lines.join(' / ') || 'sin frases') + (b.who ? ' (a ' + b.who + ')' : '') + (b.likely ? ' (parece barco)' : ''))).join(' | ') || 'ninguno'),
    part('Recoger spears', () => service.spears ? service.spears.report() : 'no disponible'),
    part('Cavebot', () => service.cavebotControl ? service.cavebotControl.report() : 'sin controlador'),
    part('Esperar maná', () => service.manaRest ? service.manaRest.report() : 'no disponible'),
    part('Script', () => io.scriptInfo()),
    part('Falta', () => service.problems().join('; ') || 'nada')];
  try { out.push('', ...service.vida.report()); } catch (e) { out.push('', 'MUERTES Y CORTES: no disponible (' + e.message + ')'); }
  for (const f of service.failures) {
    out.push('', 'FALLO ' + f.at.slice(11, 19) + ' en "' + f.where + '": ' + f.error + ' [' + f.code + ']' + (f.times > 1 ? ' x' + f.times : ''), '  posición ' + f.position + (f.step ? ' | paso ' + f.step.join(' de ') : ''));
    for (const s of f.near) out.push('  ' + s); if (f.map.length) out.push('  casillas (@ = personaje)', ...f.map.map(m => '  ' + m)); if (f.stack) out.push('  ' + f.stack);
  }
  out.push('', ...service.diagnostics.text());
  out.push('', 'REGISTRO', ...service.log.slice(-LOG_LINES).map(l => l.slice(11, 19) + ' ' + l.slice(25)));
  const t = redact(out.join('\n'), service.character);
  let bytes = ''; try { if (service.diagnostics && typeof service.diagnostics.bytesText === 'function') bytes = service.diagnostics.bytesText(); } catch (_) { bytes = 'BYTES OBSERVADOS: no disponible'; }
  if (bytes.length > 25000) bytes = '[... bytes antiguos recortados ...]\n' + bytes.slice(-24500);
  const room = Math.max(1000, MAX_CHARS - bytes.length - 2);
  const base = t.length > room ? t.slice(0, room - 9000) + '\n[... recortado ...]\n' + t.slice(-8900) : t;
  return base + '\n\n' + bytes;
}
module.exports = { buildReport, routeInfo, redact, VERSION };

},
"./service.cjs": function(module, exports, require) {
'use strict';
// Ciclo completo: vigilar oro -> apagar SOLO el Cavebot -> IDA -> banco -> VUELTA -> Cavebot -> cooldown.
const { TripPlanner } = require('./core.cjs');
const { cleanName, bankTalk, boats, withBoat, cleanLines, onlyGreeting, TripRoutes, startOf, endOf, dist, parseSaleList } = require('./routes.cjs');
const { repair, knownFloors, importScript, labels } = require('./native_waypoints.cjs');
const { TripRecorder } = require('./recorder.cjs');
const { AntiLure } = require('./antilure.cjs');
const { AutoReply } = require('./autoreply.cjs');
const { TripPlayer, fail, HEAR } = require('./player.cjs');
const { depositAll, PHRASES, parsePhrases } = require('./bank.cjs');
const { Escape } = require('./escape.cjs');
const { Combat } = require('./combate.cjs');
const { Compat } = require('./compat.cjs');
const { AutoDrop } = require('./autodrop.cjs');
const { ManaRest } = require('./manarest.cjs');
const { Vida } = require('./vida.cjs');
const { Road } = require('./camino.cjs');
const { PhoneAlarm, ALARM_LIMIT } = require('./alarma.cjs');
const { SpearPick } = require('./recoger.cjs');
const { CavebotControl } = require('./cavebot_control.cjs');
const { Profiles } = require('./profiles.cjs');
const { buildReport } = require('./report.cjs');
const { Diagnostics, tileMap } = require('./diagnostico.cjs');
const BAGS_MS = 60000, SEEN_MS = 2000; // mochilas cerradas: margen antes de avisar; refresco del oro visto
const DEPART_DIST = 3, REPORT_DELAY_MS = 4000, REPORT_EVERY_MS = 300000;
// VUELTA termina donde empieza IDA: ahí el Cavebot ya conoce el camino. Lo grabado después (una grabación
// que quedó abierta mientras se cazaba) no se camina. Devuelve cuántos pasos usar.
function arrivalCut(steps, home) {
  if (!home || steps.length < 2 || dist(steps[0].p || home, home) <= 7) return steps.length;
  let from = 0; steps.forEach((s, i) => { if (s.k !== 'm') from = i + (s.k === 'f' ? 0 : 1); });
  let i = from; while (i < steps.length && !(steps[i].p && dist(steps[i].p, home) <= DEPART_DIST)) i++;
  if (i >= steps.length) return steps.length;
  while (i + 1 < steps.length && steps[i + 1].k === 'm' && dist(steps[i + 1].p, home) < dist(steps[i].p, home)) i++;
  return i + 1;
}
class TripService {
  constructor(io, { onChange = () => {}, playerOptions = {}, diagnostics = null } = {}) {
    this.diagnostics = diagnostics || new Diagnostics(() => io.now()); this.diagnostics.onFault = () => { this.reportSoon(); this.onChange(); };
    this.io = io; this.onChange = onChange; this.playerOptions = playerOptions;
    this.settings = { auto: false, autoOro: 0, cooldownMin: 2, frases: PHRASES.slice(), hotkeyBanco: null, autoReporte: true, esperar: false, esperarDist: 3, vigilante: true, datosJuego: '', autoDrop: false, autoDropIds: [], waitMana: false, manaPause: 30, manaFull: 100, pushParcels: true, spears: true, spearsLow: 3, banquero: '', alarmaTel: true, alarmaSeg: 60, autoResp: true, autoRespPalabras: '', autoRespRespuestas: '', autoRespEstado: '' }; this.planner = new TripPlanner(this.settings); this.playerOptions = { ...playerOptions, pushObstacles: true }; this.cavebotControl = new CavebotControl(this);
    this.state = 'idle'; this.message = ''; this.blocked = false; this.pending = false; this.player = null; this.character = null; this.progress = null; this.log = []; this.failures = []; this.reportAt = null; this.lastReport = null;
    this.saving = Promise.resolve(); this.setRoutes(new TripRoutes()); this.escape = new Escape(this); this.combat = new Combat(this); this.compat = new Compat(this); this.autoDrop = new AutoDrop(this); this.manaRest = new ManaRest(this); this.spears = new SpearPick(this); this.profiles = new Profiles(this); this.vida = new Vida(this); this.road = new Road(this); this.phone = new PhoneAlarm(this); this.antiLure = new AntiLure(this); this.autoReply = new AutoReply(this);
  }
  setRoutes(routes) { this.learned = new Map(); this.routes = routes; this.recorder = new TripRecorder(routes, { tileKind: t => this.io.tileKind(t), now: () => this.io.now(), bankPhrases: () => this.settings.frases, learned: this.learned, onChange: save => { if (save) this.save(); this.onChange(); } }); }
  // Ruta lista para reproducir: con los cambios de piso mal grabados corregidos. Lo guardado no se toca.
  fixed(which) { return this.repaired(which).steps; }
  repaired(which) {
    const r = this.repairedAll(which); if (which !== 'vuelta') return r;
    const ida = this.routes.get('ida'), n = arrivalCut(r.steps, ida.length > 1 ? startOf(ida) : null), cut = r.steps.length - n;
    return cut ? { ...r, steps: r.steps.slice(0, n), fixed: r.fixed.filter(i => i < n), cut } : r;
  }
  // ¿Ya está en la zona de caza? Junto al inicio de IDA o, en ese mismo piso, junto a un punto del Cavebot.
  inHunt(pos) {
    const home = this.routes.ida.length > 1 ? startOf(this.routes.ida) : null; if (!home || pos[2] !== home[2]) return false;
    if (dist(pos, home) <= 7) return true;
    return (this.io.huntPoints() || []).some(w => w && (w.type || 'walk') === 'walk' && w.z === pos[2] && dist([w.x, w.y, w.z], pos) <= 5);
  }
  repairedAll(which) { const all = ['ida', 'vuelta', 'escape'].map(w => this.routes.get(w)); try { return repair(this.routes.get(which), knownFloors(all, this.learned)); } catch (_) { return { steps: this.routes.get(which), fixed: [] }; } }
  // Lo comprobado al pisar una escalera que llevó al piso contrario: el siguiente intento ya no la pisa.
  learn(t, dz) { this.learned.set(t.join(), dz); this.trace('La casilla ' + t.join(',') + ' ' + (dz < 0 ? 'sube' : 'baja') + ': no era ese el cambio de piso.'); }
  nativeInfo() { const w = this.io.huntPoints(); return w && w.length ? { count: w.length, name: this.io.scriptName(), labels: labels(w) } : null; }
  // Copia un tramo del script cargado en el Cavebot. Solo lee el script; nunca lo cambia.
  importNative(which, { from = 1, to = null, overwrite = false } = {}) {
    TripRoutes.check(which);
    if (this.busy() || this.starting) return { ok: false, error: 'hay un viaje en curso' };
    if (this.recorder.recording) return { ok: false, error: 'detén la grabación primero' };
    if (this.escape.guarded()) return { ok: false, error: 'hay un escape en curso' };
    if (!this.character) return { ok: false, error: 'entra con el personaje' };
    const r = importScript(this.io.huntPoints(), { from, to }); if (!r.ok) return { ok: false, error: 'No se importó: ' + r.error + '.' };
    const old = this.routes.get(which); if (old.length && !overwrite) return { ok: false, needsConfirm: true, steps: old.length };
    this.routes.set(which, r.steps); this.save();
    const names = { label: 'etiquetas', gotoLabel: 'saltos', if: 'condiciones', lureStart: 'inicio de lure', lureEnd: 'fin de lure' }, skip = Object.keys(r.skipped).map(k => r.skipped[k] + ' ' + (names[k] || k));
    this.say(which.toUpperCase() + ' importada: ' + r.used + ' waypoints, ' + r.steps.length + ' pasos.' + (skip.length ? ' Sin copiar: ' + skip.join(', ') + '.' : '') + (r.notes.length ? '\nRevisa: ' + r.notes.join('; ') + '.' : '')); return { ok: true, steps: r.steps.length, notes: r.notes };
  }
  // likely: se grabó como salto, pero llega justo donde sale un barco de la otra ruta (el regreso de ese barco).
  boats(which) {
    const other = which === 'ida' ? 'vuelta' : which === 'vuelta' ? 'ida' : null, back = other ? boats(this.routes.get(other)).filter(b => b.from && (b.sure || b.lines.length)) : [];
    return boats(this.routes.get(which)).map(b => ({ ...b, likely: !b.sure && !b.lines.length && back.some(o => dist(o.from, b.to) <= 5) }));
  }
  // Se pisó un salto y no cruzó: queda apuntado como barco, para pedir sus frases antes de salir la próxima vez.
  foundBoat(f) {
    let known = null;
    for (const w of ['ida', 'vuelta', 'escape']) {
      const steps = this.routes.get(w), i = steps.findIndex(s => s.k === 'f' && s.via === f.via && String(s.p) === String(f.p) && String(s.t) === String(f.t)); if (i < 0) continue;
      const b = boats(steps).find(x => x.at + x.n - 1 === i); known = (b && !onlyGreeting(b) && b.lines.length ? b.lines : b && this.routes.known(b)) || known;
      const at = b ? b.at : i, walked = steps.slice(at, i).filter(s => s.k === 'm');
      this.routes.set(w, [...steps.slice(0, at), ...walked, { k: 'talk', lines: known || [], waitMove: true, p: f.p.slice(), ...(f.t ? { t: f.t.slice() } : {}) }, ...steps.slice(i + 1)]);
    }
    this.save(); return known;
  }
  // Cambia lo que se le dice al capitán sin regrabar. n = número de barco dentro de la ruta (desde 0).
  saveBoat(which, n, text, npcName) {
    TripRoutes.check(which); const lines = cleanLines(text), b = this.boats(which)[n], who = npcName === undefined ? b && b.who : cleanName(npcName);
    if (this.busy() || this.starting) return { ok: false, error: 'hay un viaje en curso' };
    if (this.recorder.recording) return { ok: false, error: 'detén la grabación primero' };
    if (this.escape.guarded()) return { ok: false, error: 'hay un escape en curso' };
    if (!b) return { ok: false, error: 'ese barco ya no está en ' + which.toUpperCase() };
    const name = 'Barco ' + (n + 1) + ' de ' + which.toUpperCase();
    if (!lines.length) {
      if (!b.t || !(b.lines.length || b.sure)) return { ok: false, error: 'escribe al menos una frase' };
      this.routes.set(which, withBoat(this.routes.get(which), b, [])); this.save(); this.say(name + ': sin frases, se cruza pisando la casilla.'); return { ok: true, lines };
    }
    if (bankTalk({ lines })) return { ok: false, error: 'esas frases son del banquero, que va al final de IDA; aquí van las del capitán' };
    this.routes.set(which, withBoat(this.routes.get(which), b, lines, who)); this.routes.remember(which); this.save();
    this.say('Barco ' + (n + 1) + ' de ' + which.toUpperCase() + ' guardado: ' + lines.join(' / ') + (who ? ' (a ' + who + ')' : '') + '.' + (onlyGreeting({ lines, sure: true }) ? ' Falta decirle el destino.' : '')); return { ok: true, lines };
  }
  say(text) { this.message = text; this.trace(text); this.onChange(); }
  trace(text) { this.log.push(new Date(this.io.now()).toISOString() + ' ' + text); if (this.log.length > 200) this.log.shift(); }
  // Guarda dónde y en qué paso falló, para el reporte. Las 8 últimas; un error repetido solo se cuenta.
  noteFailure(where, e, steps = null) {
    if (e && e.code === 'aborted') return;
    const error = String(e && e.message || e), last = this.failures.find(f => f.where === where && f.error === error); if (last) { last.times++; last.last = new Date(this.io.now()).toISOString(); this.reportSoon(); return; }
    let position = 'desconocida', map = []; try { const p = this.io.snapshot().position; position = String(p); map = tileMap(this.io, p); } catch (_) { }
    const i = this.progress ? this.progress[0] - 1 : -1, near = steps && i >= 0 ? steps.map((s, n) => (n === i ? '> ' : '  ') + (n + 1) + ' ' + JSON.stringify(s)).slice(Math.max(0, i - 3), i + 4) : [];
    this.failures.push({ at: new Date(this.io.now()).toISOString(), where, error, code: e && e.code || 'error', position, step: this.progress, near, map, stack: e && !e.code && e.stack ? String(e.stack).split('\n').slice(1, 4).map(l => l.trim()).join(' < ') : '', times: 1 });
    if (this.failures.length > 8) this.failures.shift();
    this.reportSoon();
  }
  reportSoon() {
    // Unos segundos después, para que el registro cuente cómo terminó; como mucho uno cada 5 minutos.
    if (this.settings.autoReporte && this.reportAt === null) this.reportAt = Math.max(this.io.now() + REPORT_DELAY_MS, this.lastReport === null ? 0 : this.lastReport + REPORT_EVERY_MS);
  }
  async publishReport(reason) {
    this.reportAt = null; const at = this.io.now(); if (reason === 'auto') this.lastReport = at;
    await this.io.saveReport({ id: new Date(at).toISOString(), reason, text: buildReport(this, this.io) });
  }
  reportTick() { if (this.reportAt === null || this.io.now() < this.reportAt) return; return this.publishReport('auto').catch(e => this.say('No se pudo dejar el reporte: ' + e.message)); }
  configure(patch) {
    const n = v => Math.max(0, Math.trunc(Number(v) || 0)), s = { ...this.settings, ...patch };
    this.settings = { auto: s.auto === true, autoOro: n(s.autoOro), cooldownMin: n(s.cooldownMin), frases: parsePhrases(s.frases), hotkeyBanco: Number.isInteger(s.hotkeyBanco) ? s.hotkeyBanco : null, autoReporte: s.autoReporte !== false, esperar: s.esperar === true, esperarDist: Math.min(7, Math.max(1, n(s.esperarDist) || 3)), vigilante: s.vigilante !== false, datosJuego: String(s.datosJuego || '').slice(0, 20), autoDrop: s.autoDrop === true, autoDropIds: [...new Set((Array.isArray(s.autoDropIds) ? s.autoDropIds : String(s.autoDropIds || '').split(/[^0-9]+/)).map(Number).filter(x => Number.isInteger(x) && x > 0))].slice(0, 80), waitMana: s.waitMana === true, manaPause: Math.min(99, Math.max(0, n(s.manaPause ?? 30))), manaFull: Math.min(100, Math.max(1, n(s.manaFull ?? 100))), pushParcels: s.pushParcels !== false, spears: s.spears !== false, spearsLow: Math.min(50, n(s.spearsLow ?? 3)), banquero: cleanName(s.banquero), alarmaTel: s.alarmaTel !== false, alarmaSeg: Math.min(ALARM_LIMIT[1], Math.max(ALARM_LIMIT[0], n(s.alarmaSeg) || ALARM_LIMIT[2])) };
    this.playerOptions.pushObstacles = this.settings.pushParcels;
    if (patch.esperar === false) this.combat.disable();
    if (patch.autoDrop === false && this.autoDrop && this.autoDrop.holding) this.autoDrop.release(true, 'apagado');
    if (patch.auto === true) this.blocked = false; if (!this.settings.auto) this.pending = false;
    this.planner.configure({ ...this.settings, cooldownMs: this.settings.cooldownMin * 60000 }); this.save(); this.onChange();
  }
  save() {
    if (!this.character) { this.say('Entra con el personaje para poder guardar.'); return this.saving; }
    const who = this.character, data = { routes: this.routes.serialize(), settings: this.settings, escape: this.escape.settings, escapeBackup: this.escape.backup, roadBackup: this.road.backup };
    this.saving = this.saving.then(() => this.io.save(who, data)).catch(e => this.say('NO SE GUARDÓ: ' + e.message)); return this.saving;
  }
  // Las rutas son de cada personaje. Un guardado que no se pudo leer no se pisa.
  async useCharacter(name) {
    if (!name || name === this.character || this.loading) return;
    this.loading = true;
    try {
      this.combat.reset(); this.phone.reset();
      if (this.busy()) this.abort(); const data = await this.io.load(name);
      if (this.recorder.recording) this.recorder.recording = null;
      this.setRoutes(data && data.routes ? TripRoutes.parse(data.routes) : new TripRoutes());
      this.settings = { auto: false, autoOro: 0, cooldownMin: 2, frases: PHRASES.slice(), hotkeyBanco: null, autoReporte: true, esperar: false, esperarDist: 3, vigilante: true, datosJuego: '', autoDrop: false, autoDropIds: [], waitMana: false, manaPause: 30, manaFull: 100, pushParcels: true, spears: true, spearsLow: 3, banquero: '', alarmaTel: true, alarmaSeg: 60, ...(data && data.settings || {}) }; if (this.autoDrop) this.autoDrop.reset(); if (this.manaRest) this.manaRest.reset(); if (this.spears) this.spears.reset(); if (!Array.isArray(this.settings.autoDropIds)) this.settings.autoDropIds = []; this.settings.autoDrop = this.settings.autoDrop === true; this.settings.waitMana = this.settings.waitMana === true; this.playerOptions.pushObstacles = this.settings.pushParcels !== false;
      this.planner.configure({ ...this.settings, cooldownMs: this.settings.cooldownMin * 60000 }); this.planner.reset(); this.pending = false; this.blocked = false; this.character = name;
      this.escape.load(data && data.escape, data && data.escapeBackup);
      this.road.load(data && data.roadBackup); await this.vida.load(name);
      this.say('Rutas de ' + name + ' cargadas.');
    } catch (e) { this.retryLoadAt = this.io.now() + 5000; this.say('ERROR al cargar rutas: ' + e.message); }
    finally { this.loading = false; }
  }
  blindBank() { this.say('Frases del banco dichas. Tras la reconexión no veo tu oro: no puedo comprobar el depósito. Abre tus mochilas para que vuelva a contarlo.'); this.io.alert('Abre tus mochilas: no veo el oro'); }
  busy() { return this.player !== null; }
  // Todo lo que tiene que estar listo ANTES de salir de la cueva.
  problems(parts = ['ida', 'bank', 'vuelta']) {
    const out = [], need = new Set(), tools = new Set(), { ida, vuelta } = this.routes;
    for (const w of ['ida', 'vuelta', 'escape']) if (parts.includes(w)) {
      if (this.routes.get(w).length < 2) { out.push('falta grabar ' + w.toUpperCase()); continue; }
      boats(this.fixed(w)).forEach((b, i) => { const id = 'barco ' + (i + 1) + ' de ' + w.toUpperCase(); if (onlyGreeting(b)) out.push('escribe las frases del ' + id); else if (b.sure && bankTalk(b)) out.push('el ' + id + ' tiene las frases del banquero, no las del capitán'); });
      for (const s of this.fixed(w)) {
        if (s.k === 'f' && (s.via === 'rope' || s.via === 'shovel')) tools.add(s.via);
        if (s.k === 'f' && (s.via === 'spell' || s.via === 'levitate') && this.io.findSpoken && !this.io.findSpoken(s.words)) out.push('falta la hotkey "' + s.words + '"');
        if (s.k === 'h' && !this.io.findHotkey(s)) out.push('falta la hotkey "' + s.name + '"');
        if (s.k === 'sell') { need.add('hi').add('yes'); s.items.forEach(i => need.add('sell all ' + i)); }
      }
    }
    if (parts.includes('bank') && !this.settings.frases.length) out.push('escribe las frases para el banquero');
    for (const t of tools) if (!this.io.findTool(t)) out.push('falta la hotkey de ' + (t === 'rope' ? 'cuerda' : 'pala') + ' en modo crosshair');
    if (parts.includes('ida') && parts.includes('vuelta') && ida.length > 1 && vuelta.length > 1 && dist(endOf(ida), startOf(vuelta)) > 7) out.push('VUELTA no empieza donde termina IDA');
    return [...new Set(out)];
  }
  // Botón "Agregar texto aquí" mientras se graba: dice las frases ahora y las deja como un paso en esta posición.
  // tipo: barco | banco | venta | '' (se deduce). nombre: el del NPC; vacío = el más cercano, si se le reconoce.
  async recordText(text, { tipo = '', nombre = '' } = {}) {
    const rec = this.recorder, lines = cleanLines(text), no = error => ({ ok: false, error });
    if (!rec.recording || !rec.prev) return no('primero pulsa Grabar'); if (rec.sending) return no('espera a que termine de decir el texto anterior');
    if (!lines.length) return no('escribe al menos una frase');
    if (tipo === 'banco' && rec.recording !== 'ida') return no('el banco va dentro de IDA'); if (tipo === 'barco' && bankTalk({ lines })) return no('esas frases son del banquero: elige Banco');
    let who = cleanName(nombre), auto = false; if (!who && tipo) { const near = this.io.npcs()[0]; if (near && near.dist <= 5) { who = cleanName(near.name); auto = true; } }
    const seen = who ? this.io.npc(who) : null, gap = seen ? dist(seen.p, rec.prev) : null; if (gap > HEAR) return no(who + ' está a ' + gap + ' casillas y no te oiría: acércate a 3 o menos y repite');
    if (seen && !auto) who = cleanName(seen.name); const tail = who ? ' (a ' + who + (seen ? '' : '; ahora no lo veo, revisa el nombre') + ')' : tipo ? ' (sin nombre de NPC: hablará desde este lugar)' : '';
    // En IDA, "deposit all" es el banco: se guarda como parada de banco, que además comprueba que el oro bajó.
    const steps = rec.steps, bank = tipo === 'banco' || (!tipo && rec.recording === 'ida' && bankTalk({ lines })), step = bank ? { k: 'bank' } : { k: 'talk', lines, waitMove: false, p: null, ...(tipo ? { npc: tipo } : {}), ...(who ? { who } : {}), manual: true, _at: this.io.now() };
    if (bank && steps.some(s => s.k === 'bank')) return no('el banco ya está en esta grabación');
    steps.push(step); rec.sending = step; this.say('Diciendo: ' + lines.join(' / ') + '. Quédate quieto…');
    const live = () => rec.steps === steps && rec.sending === step, wait = async ms => { for (const end = this.io.now() + ms; live() && !step.waitMove && this.io.now() < end;) await this.io.sleep(200); };
    try {
      for (let i = 0; i < lines.length && live() && !step.waitMove; i++) {
        let r = null; for (let n = 0; n < 3 && live(); n++) { r = await this.io.chat(lines[i]); if (r.ok) break; await wait(1000); }
        if (r && !r.ok) { const at = steps.indexOf(step); if (live() && at >= 0) steps.splice(at, 1); return no('no se pudo decir "' + lines[i] + '": ' + r.error + '. No se grabó ese texto'); }
        await wait(i < lines.length - 1 ? 2500 : tipo === 'barco' ? 12000 : 4000);
      }
      if (rec.steps !== steps) return no('la grabación terminó mientras hablaba');
      if (tipo === 'barco' && !step.waitMove) { const at = steps.indexOf(step); if (at >= 0) steps.splice(at, 1); return no('el barco no salió, así que no se grabó. Acércate al capitán, revisa las frases y repite'); }
      step._at = this.io.now(); if (bank) this.configure({ frases: lines, ...(who || tipo ? { banquero: who } : {}) });
      this.say(bank ? 'Banco grabado aquí' + tail + '. Sigue caminando o pulsa Detener.' : step.waitMove ? 'Barco grabado y viaje confirmado: ' + lines.join(' / ') + tail + '. Sigue caminando.' : 'Texto grabado aquí: ' + lines.join(' / ') + tail + '. Sigue caminando.'); return { ok: true, bank, boat: step.waitMove === true, who };
    } finally { if (rec.sending === step) rec.sending = null; this.onChange(); }
  }
  startRecording(which, options) {
    if (this.busy()) return { ok: false, error: 'hay un viaje en curso' };
    if (!this.character) return { ok: false, error: 'entra con el personaje' };
    if (this.escape.guarded()) return { ok: false, error: 'hay un escape en curso' };
    if (!this.combat.holding && this.cavebotControl.holds.size) return { ok: false, error: 'el Cavebot está en pausa y volverá solo: pulsa APAGAR CAVEBOT para grabar' };
    if (this.io.cavebotOn() || this.combat.holding) return { ok: false, error: this.combat.holding ? 'el Cavebot está en pausa por combate: pulsa "Dejar apagado" para grabar' : 'apaga el Cavebot para grabar caminando tú' };
    const r = this.recorder.start(which, options); if (r.ok) { this.pending = false; this.sample(); } return r;
  }
  // Con el Cavebot encendido camina el bot, no la persona: se cierra la grabación olvidada con lo caminado hasta ahí.
  closeRecording() {
    const w = this.recorder.recording.toUpperCase(), r = this.recorder.stop();
    this.say(r.ok ? 'Encendiste el Cavebot con la grabación abierta: ' + w + ' guardada con ' + r.steps + ' pasos. Pruébala antes de usarla.' : 'Grabación de ' + w + ' cancelada al encender el Cavebot: ' + r.error + '.');
  }
  block() { this.blocked = true; this.sawOff = false; }
  // Tras un fallo: si la persona apagó o encontró apagado el Cavebot y lo enciende ella en la cueva, Viaje vuelve a vigilar el oro.
  // Un Cavebot en pausa por combate o maná sigue contando como encendido; PARAR (auto apagado) nunca se reactiva solo.
  rearm(s) {
    if (!this.blocked || !this.settings.auto || this.busy() || this.starting) return;
    const on = this.cavebotControl.status().intent; if (!on) { this.sawOff = true; return; }
    if (this.sawOff && !s.dead && !s.lost && !s.presence && !this.recorder.recording && !this.escape.guarded() && this.inHunt(s.position)) {
      this.blocked = false; this.sawOff = false; this.pending = false; this.state = 'idle'; this.planner.reset();
      return this.say('Viaje reactivado: el Cavebot está encendido en la cueva. Oro visto: ' + this.goldText() + '.');
    }
    // Sigue detenido y ya hay oro: se dice, en vez de cazar horas sin ir al banco.
    if (this.settings.autoOro > 0 && s.gold >= this.settings.autoOro && this.io.now() >= (this.warnedAt ?? -Infinity) + 300000) {
      this.warnedAt = this.io.now(); const text = 'Hay ' + s.gold + ' de oro, pero Viaje está detenido por un fallo anterior. Pulsa EJECUTAR en la cueva.'; this.say(text); this.io.alert(text);
    }
  }
  // Solo cuenta el oro de las mochilas abiertas: es lo único que el juego enseña.
  goldText(s = this.io.snapshot()) {
    if (!s || !s.inGame) return 'sin datos (fuera del juego)';
    const goal = this.settings.autoOro; return s.gold + (goal > 0 ? ' de ' + goal : ' (sin cantidad configurada)') + ' | mochilas abiertas: ' + s.bags + (s.bags ? '' : ' (ábrelas: cerradas no se cuenta el oro)') + (s.unknownGoldStacks ? ' | pilas sin leer: ' + s.unknownGoldStacks : '');
  }
  watchGold(s) {
    const now = this.io.now(), text = this.goldText(s);
    if (text !== this.goldSeen && now >= (this.goldSeenAt ?? -Infinity) + SEEN_MS) { this.goldSeen = text; this.goldSeenAt = now; this.onChange(); }
    if (s.bags || s.lost || s.dead || s.presence || !this.settings.auto || this.busy() || this.escape.guarded()) { this.bagsAt = null; if (s.bags) this.bagsTold = false; return; }
    if (this.bagsAt == null) this.bagsAt = now;
    if (!this.bagsTold && now - this.bagsAt >= BAGS_MS) { this.bagsTold = true; const t = 'No hay mochilas abiertas: Viaje no puede contar el oro y no saldrá al banco. Ábrelas.'; this.say(t); this.io.alert(t); }
  }
  // Hay oro para viajar pero algo lo impide: se dice en vez de quedarse callado. Cada 5 minutos como mucho.
  warnGold(gold) {
    if (!(this.settings.autoOro > 0) || !(gold >= this.settings.autoOro) || this.io.now() < (this.warnedAt ?? -Infinity) + 300000) return;
    this.warnedAt = this.io.now(); const text = 'Hay ' + gold + ' de oro y no puedo ir al banco: ' + this.problems().join('; ') + '.'; this.say(text); this.io.alert(text);
  }
  heard(text, msg) { this.vida.heard(text); this.escape.heard(text); if (this.autoReply) this.autoReply.heard(text, msg); if (/too heavy|not enough cap|demasiado pesad/i.test(text)) this.spears.tooHeavy(); }
  sample() { if (!this.recorder.recording) return; if (this.io.cavebotOn()) return this.closeRecording(); const s = this.io.snapshot(); if (s && s.inGame) this.recorder.sample(s.position); }
  spoke(text) { this.vida.spoke(text); if (this.recorder.recording && !this.busy()) this.recorder.spoke(text, this.io.findSpoken(text)); }
  // Prueba de una sola ruta: no habla con el banco ni cambia el Cavebot.
  // IDA y ESCAPE salen de la zona de caza: si se está lejos, primero va por los waypoints del Cavebot, sin encenderlo.
  test(which) {
    return this.launch('probando ' + which.toUpperCase(), [which], async () => {
      const own = this.player, steps = this.fixed(which);
      if (which !== 'vuelta') {
        const goal = which === 'ida' ? steps.filter(s => s.p).slice(0, 1) : steps.filter(s => s.k !== 'sell' && s.k !== 'bank'), avoid = new Set();
        for (let n = 1; ; n++) try { await this.escape.approach(goal, avoid, own, false); break; } catch (e) { if (e.code !== 'stuck' || n >= 3) throw e; this.say('Reintento de acercarse: ' + e.message); }
      }
      // IDA termina en el banco: la prueba también deposita. Sin oro dice las frases igual, para ver que el banquero responde.
      const bank = async () => {
        this.say('Banco: ' + this.settings.frases.join(' / ') + '.');
        const d = await depositAll(this.io, own, { phrases: this.settings.frases, who: this.settings.banquero }); if (d.blind) return void this.blindBank(); if (!d.skipped) return void this.say('Depositado: ' + d.deposited + ' de oro.');
        if (this.settings.banquero) await own.nearNpc(this.settings.banquero); for (const t of this.settings.frases) await own.talk(t); this.say('Frases del banco dichas. No llevabas oro a la vista, así que no se puede comprobar el depósito.');
      };
      await own.run(steps, { onBank: which === 'ida' ? bank : null }); if (which === 'ida' && !steps.some(s => s.k === 'bank')) await bank();
    });
  }
  async launch(label, parts, body) {
    if (this.busy() || this.starting) return { ok: false, error: 'hay un viaje en curso' };
    if (this.recorder.recording) return { ok: false, error: 'detén la grabación primero' };
    if (this.escape.guarded()) { this.say('Hay un escape en curso: pulsa PARAR o espera a que termine.'); return { ok: false, error: 'hay un escape en curso' }; }
    this.starting = true;
    try {
      await this.io.refreshHotbar(); if (this.escape.guarded()) return { ok: false, error: 'hay un escape en curso' }; const bad = this.problems(parts);
      if (parts.length === 1 && (this.io.cavebotOn() || this.combat.holding)) bad.push('apaga el Cavebot para probar la ruta');
      if (bad.length) { this.say('No se puede empezar: ' + bad.join('; ') + '.'); return { ok: false, error: bad.join('; ') }; }
      this.player = new TripPlayer(this.io, { ...this.playerOptions, pass: true, hurry: () => this.escape.attacked(), onStep: (i, n) => { this.progress = [i + 1, n]; this.onChange(); }, onNote: t => this.say(t), onLearn: (t, dz) => this.learn(t, dz), onBoat: f => this.foundBoat(f) });
    } finally { this.starting = false; }
    for (const w of parts) if (w !== 'bank') { const f = this.repaired(w).fixed; if (f.length) this.trace(w.toUpperCase() + ': cambios de piso corregidos al reproducir, pasos ' + f.map(i => i + 1).join(', ')); }
    const own = this.player; this.state = label; this.say('Empieza: ' + label + '.');
    try { await this.road.start(); await body(); this.state = 'idle'; this.say('Terminado: ' + label + '.'); return { ok: true }; }
    catch (e) { const w = ['ida', 'vuelta', 'escape'].find(x => x === (parts.length === 1 ? parts[0] : this.state)); this.noteFailure(label === 'viaje' ? 'viaje: ' + this.state : label, e, w ? this.fixed(w) : null); if (this.player === own) this.state = e.code === 'aborted' ? 'aborted' : 'failed'; return { ok: false, code: e.code || 'error', error: e.message, step: this.progress }; }
    finally { await this.road.end(); if (this.player === own) { this.player = null; this.progress = null; } this.onChange(); }
  }
  async trip({ byGold = false } = {}) {
    const wasOn = this.io.cavebotOn() || this.combat.holding; let left = false;
    const r = await this.launch('viaje', ['ida', 'bank', 'vuelta'], async () => {
      const ida = this.fixed('ida'), vuelta = this.fixed('vuelta'); let banked = false;
      if (TripPlayer.entry(ida, (await this.player.look()).position, 7) < 0) throw fail('far', 'el personaje está lejos del inicio de IDA');
      const bank = async () => { this.state = 'banco'; const d = await depositAll(this.io, this.player, { phrases: this.settings.frases, who: this.settings.banquero, slot: this.settings.hotkeyBanco, expectGold: byGold && !banked }); banked = true; if (d.blind) return void this.blindBank(); this.say(d.skipped ? 'Sin oro para depositar.' : 'Depositado: ' + d.deposited + ' de oro.'); };
      if (wasOn) { this.cavebotControl.pause('trip'); left = true; }
      this.state = 'ida'; await this.player.run(ida, { onBank: bank });
      if (!ida.some(s => s.k === 'bank')) await bank();
      this.state = 'vuelta'; const cut = this.repaired('vuelta').cut; if (cut) this.trace('VUELTA: termina al llegar a la cueva; no se caminan ' + cut + ' pasos grabados de más.');
      try { await this.player.run(vuelta); } catch (e) {
        // Se trabó pero ya está en la cueva: que siga el Cavebot en vez de quedarse parado.
        const at = this.io.snapshot(); if (!wasOn || !['stuck', 'off-route', 'timeout'].includes(e.code) || !at || !at.inGame || !this.inHunt(at.position)) throw e;
        this.noteFailure('viaje: vuelta (ya en la cueva, siguió el Cavebot)', e, vuelta); this.say('VUELTA se trabó, pero ya está en la cueva: sigue el Cavebot.');
      }
      if (wasOn) this.cavebotControl.release('trip');
    });
    if (!r.ok && left && this.cavebotControl) this.cavebotControl.release('trip', false, r.code === 'aborted' ? 'detuviste el viaje' : 'falló el viaje');
    this.pending = false;
    if (r.ok) { this.planner.complete(this.io.now()); if (this.settings.auto) this.say('Viaje completo. Cavebot encendido; esperando otra vez ' + this.settings.autoOro + ' de oro.'); }
    else if (r.code) {
      // A mitad de camino el Cavebot andaría en un lugar equivocado: queda apagado hasta que la persona decida.
      this.block();
      this.say((r.code === 'aborted' ? 'VIAJE DETENIDO' : 'VIAJE FALLIDO: ' + r.error) + '.' + (left ? ' El Cavebot queda apagado; curación, ataque y alarmas siguen igual.' : '') + (this.settings.auto ? ' Para seguir, vuelve a la cueva y enciende el Cavebot: Viaje se reactiva solo.' : ' Para seguir, vuelve a la cueva, enciende el Cavebot y pulsa EJECUTAR.'));
      if (r.code !== 'aborted') this.phone.fire('viaje', 'Viaje fallido: ' + r.error);
    } else this.block(); // faltaba algo antes de salir: no reintentar en bucle
    return r;
  }
  abort() { if (this.player) this.player.abort(); }
  // EJECUTAR: revisa todo y queda vigilando el oro hasta que se pulse PARAR.
  async start(patch) {
    if (this.busy()) return { ok: false, error: 'hay un viaje en curso' };
    if (this.recorder.recording) return { ok: false, error: 'detén la grabación primero' };
    if (!this.character) return { ok: false, error: 'entra con el personaje' };
    if (this.escape.guarded()) return { ok: false, error: 'hay un escape en curso' };
    this.configure(patch); await this.io.refreshHotbar(); const bad = this.problems();
    if (!this.settings.autoOro) bad.push('escribe la cantidad de oro');
    if (!this.io.cavebotOn() && !this.combat.holding) bad.push('enciende el Cavebot en la cueva');
    if (bad.length) return { ok: false, error: 'No se puede ejecutar: ' + bad.join('; ') + '.' };
    this.planner.reset(); this.pending = false; this.configure({ auto: true }); this.say('En marcha: esperando ' + this.settings.autoOro + ' de oro.'); return { ok: true };
  }
  stop() { const esc = this.escape.guarded(), busy = this.busy(); this.configure({ auto: false }); if (esc) return void this.escape.cancel(); if (busy) this.abort(); else this.say('Detenido. El Cavebot sigue como estaba.'); }
  // Se llama cada medio segundo.
  async tick() {
    await this.autoDrop.tick();
    const s = this.io.snapshot(); if (!s || !s.inGame) return;
    if (s.character && s.character !== this.character && !(this.io.now() < this.retryLoadAt)) await this.useCharacter(s.character);
    if (this.road.backup && !this.busy() && !this.starting) await this.road.end(); // quedó de un viaje cortado
    this.watchGold(s); this.rearm(s);
    if (this.escape.guarded() || this.busy() || this.starting || this.recorder.recording || this.blocked || !this.settings.auto || !this.character || s.presence || !s.botOn || !this.io.cavebotOn()) return;
    if (!this.pending) {
      const ready = this.routes.ida.length > 1 && this.routes.vuelta.length > 1;
      // Las pilas ilegibles no se adivinan, y el combate no anula el aviso: el reproductor ya espera a que termine.
      const d = this.planner.sample({ now: this.io.now(), gold: s.gold, capacity: null, routesReady: ready });
      if (!ready) this.warnGold(s.gold);
      if (d.action !== 'start') return;
      this.pending = true; this.say('Oro alcanzado (' + s.gold + '). Saldrá cuando el Cavebot pase por el inicio de IDA.');
    }
    if (TripPlayer.entry(this.routes.ida, s.position, DEPART_DIST) >= 0) await this.trip({ byGold: true });
  }
}
module.exports = { TripService, parseSaleList };

},
"./escape_panel.cjs": function(module, exports, require) {
'use strict';
// Tarjeta "ESCAPATORIA PK": interruptor, estado de la alarma y curación propia (mismas opciones que Healing).
const { SUPPORT } = require('./escape.cjs');
const LABEL = { paralyze: 'Quitar parálisis', shield: 'Magic shield', haste: 'Haste', invisible: 'Invisible', poison: 'Curar veneno' };
const COLOR = { white: 'blanca', red: 'roja', black: 'negra' };
const HTML = `<div class="pt-card"><b>ESCAPATORIA PK</b> <span data-e="esc-state"></span>
<div><label><input type="checkbox" data-e="esc-on"> Huir con calavera blanca a la vista, o si me ataca un jugador</label></div>
<div class="pt-note" data-e="esc-alarm"></div><button data-a="esc-alarm-on" data-e="esc-alarm-btn">Encender la alarma PK</button>
<div class="pt-note">Una calavera roja o negra que no te ataca no hace huir. En IDA y VUELTA no se usa: el viaje sigue. Mientras huye apaga Cavebot, Target, Attack, Loot, Rune Maker, Heal Friends y General.</div>
<div><b>Curación de escape</b> <button data-a="esc-copy">Copiar mi Healing</button></div>
<div class="pt-note">Mientras huye reemplaza a tu Healing. Usa lo que tengas en la barra del juego; al terminar vuelve la tuya.</div>
<div data-e="esc-list"></div>
<div><select data-e="esc-add-heal"></select><select data-e="esc-add-item"></select></div>
<details><summary>Soportes (parálisis, haste, magic shield...)</summary><div data-e="esc-support"></div></details>
<div><button data-a="esc-now" class="pt-danger">ESCAPAR AHORA</button><button data-a="esc-restore">Volver a mi Healing</button></div>
<div class="pt-note" data-e="esc-missing"></div></div>`;
function escapePanel(d, e, service, io, render) {
  let key = ''; const esc = () => service.escape;
  const el = (tag, props, ...kids) => { const x = Object.assign(d.createElement(tag), props); kids.forEach(k => k && x.appendChild(typeof k === 'string' ? d.createTextNode(k) : k)); return x; };
  const change = fn => { const h = JSON.parse(JSON.stringify(esc().settings.healing)); fn(h); esc().configure({ healing: h }); fill(true); render(); };
  const check = (v, fn) => { const x = el('input', { type: 'checkbox', checked: v }); x.addEventListener('change', () => change(h => fn(h, x.checked))); return x; };
  const num = (v, min, max, fn) => { const x = el('input', { type: 'number', min, max, value: v }); x.style.width = '64px'; x.addEventListener('change', () => change(h => fn(h, x.value))); return x; };
  const pick = (options, value, fn) => { const x = el('select', {}); options.forEach(([v, t]) => x.appendChild(el('option', { value: v, textContent: t }))); x.value = value; x.addEventListener('change', () => change(h => fn(h, x.value))); return x; };
  const remove = fn => { const x = el('button', { textContent: '×', title: 'Quitar' }); x.addEventListener('click', () => change(fn)); return x; };
  const spells = () => io.hotbar().filter(s => s.type === 'spell' && s.words), objects = () => [...new Map(io.hotbar().filter(s => s.type === 'object' && s.name).map(s => [s.name.toLowerCase(), s])).values()];
  function fill(force) {
    const c = esc().settings, now = JSON.stringify([c, io.hotbar().map(s => [s.slot, s.name, s.words])]); if (!force && now === key) return; key = now;
    e('esc-on').checked = c.on; const h = c.healing, list = e('esc-list'), sup = e('esc-support'); list.textContent = ''; sup.textContent = '';
    const spellName = w => { const s = spells().find(x => x.words.toLowerCase() === w.toLowerCase()); return s && s.name !== w ? s.name + ' (' + w + ')' : w; };
    h.heals.forEach((r, i) => list.appendChild(el('div', {}, check(r.on, (o, v) => { o.heals[i].on = v; }), ' ' + spellName(r.words) + ' con vida ≤ ', num(r.hp, 1, 99, (o, v) => { o.heals[i].hp = v; }), ' % ', remove(o => { o.heals.splice(i, 1); }))));
    h.items.forEach((r, i) => list.appendChild(el('div', {}, check(r.on, (o, v) => { o.items[i].on = v; }), ' ' + r.name + ' con ', pick([['hp', 'vida ≤'], ['mp', 'mana ≤'], ['poison', 'veneno']], r.when, (o, v) => { o.items[i].when = v; }), ...(r.when === 'poison' ? [] : [' ', num(r.below, 1, 99, (o, v) => { o.items[i].below = v; }), ' % ']), remove(o => { o.items.splice(i, 1); }))));
    if (!h.heals.length && !h.items.length) list.appendChild(el('div', { className: 'pt-note', textContent: 'Vacía: al huir se usaría tu Healing normal.' }));
    for (const k of SUPPORT) {
      const r = h.support[k], opts = [['', '(elige hechizo)'], ...spells().map(s => [s.words, s.name + ' (' + s.words + ')'])]; if (r.words && !opts.some(o => o[0] === r.words)) opts.push([r.words, r.words]);
      sup.appendChild(el('div', {}, check(r.on, (o, v) => { o.support[k].on = v; }), ' ' + LABEL[k] + ' ', pick(opts, r.words, (o, v) => { o.support[k].words = v; }), ...(k === 'shield' ? [' vida ≤ ', num(r.hp, 1, 100, (o, v) => { o.support[k].hp = v; }), ' %'] : []), ' cada ', num(r.every, 0, 600, (o, v) => { o.support[k].every = v; }), ' s'));
    }
    const adder = (n, first, opts) => { const x = e(n); x.textContent = ''; x.appendChild(el('option', { value: '', textContent: first })); opts.forEach(([v, t]) => x.appendChild(el('option', { value: v, textContent: t }))); };
    adder('esc-add-heal', '+ Añadir hechizo de curación', spells().map(s => [s.words, s.name + ' (' + s.words + ')'])); adder('esc-add-item', '+ Añadir poción o mana fluid', objects().map(s => [s.name, s.name + (Number.isInteger(s.count) ? ' ×' + s.count : '')]));
  }
  function wire() {
    e('esc-on').addEventListener('change', () => { esc().configure({ on: e('esc-on').checked }); render(); });
    e('esc-add-heal').addEventListener('change', () => { const w = e('esc-add-heal').value; if (w) change(h => { h.heals.push({ on: true, words: w, hp: 70 }); }); });
    e('esc-add-item').addEventListener('change', () => { const n = e('esc-add-item').value; if (n) change(h => { h.items.push({ on: true, name: n, when: /mana/i.test(n) ? 'mp' : 'hp', below: 50 }); }); });
  }
  function draw(text) {
    fill(false); const pk = io.pkAlarm(), p = esc().problems(), c = esc().settings;
    text('esc-state', esc().active ? 'HUYENDO' : esc().guarded() ? 'curación de escape activa; esperando 15 s sin PK' : !c.on ? 'apagada' : p.blocking.length ? 'NO está lista' : 'armada mientras cazas');
    text('esc-alarm', pk.enabled ? 'Alarma encendida: a ' + pk.distance + ' casillas.' + (pk.skulls.includes('white') ? '' : ' Falta marcar la calavera blanca en Alarms.') : 'La alarma "PK en pantalla" está apagada: sin ella no puede huir.');
    e('esc-alarm-btn').hidden = pk.enabled; text('esc-missing', p.blocking.length || p.notes.length ? (p.blocking.length ? 'Falta: ' : 'Revisa: ') + [...p.blocking, ...p.notes].join('; ') + '.' : 'Escapatoria lista.');
  }
  const actions = {
    'esc-copy'() { esc().copyHealing(); fill(true); service.say('Curación de escape copiada de tu Healing. Ajústala aquí.'); },
    'esc-alarm-on'() { io.enablePkAlarm(); }, 'esc-restore'() { esc().cancel(); },
    'esc-now'() { esc().run('Pedido por ti').then(r => { if (!r.ok && !r.code) service.say(r.error); }); }
  };
  return { wire, draw, fill, actions };
}
module.exports = { escapePanel, HTML };

},
"./panel.cjs": function(module, exports, require) {
'use strict';
// Pestaña "Viaje" dentro del menú del motor. Solo añade su fila y su sección.
const { onlyGreeting, parseSaleList } = require('./routes.cjs');
const { escapePanel, HTML: ESCAPE_HTML } = require('./escape_panel.cjs');
const { buildReport, routeInfo } = require('./report.cjs');
const ROW = 'primibia-trip-row', SEC = 'primibia-trip-section', FLOAT = 'primibia-trip-report';
const CSS = `#${SEC}{padding:18px 22px 120px;max-width:760px;max-height:calc(100vh - 235px);overflow-y:auto;box-sizing:border-box;color:var(--bui-bone,#e6dfcc);font:13px/1.55 system-ui,sans-serif}
#${SEC} h3{margin:0 0 4px;font-size:20px} #${SEC} .pt-sub,#${SEC} .pt-note{color:var(--bui-dust,#97a19c);margin:4px 0}
#${SEC} .pt-card{background:var(--bui-slate-2,#232b31);border:1px solid var(--bui-rule,#36424b);border-radius:8px;padding:12px 14px;margin:0 0 12px}
#${SEC} button{background:var(--bui-slate-3,#2b353c);color:inherit;border:1px solid var(--bui-rule,#36424b);border-radius:6px;padding:6px 11px;margin:2px;cursor:pointer;font:inherit}
#${SEC} button:disabled{opacity:.4;cursor:default} #${SEC} .pt-main{background:var(--bui-brass,#d2a24c);color:var(--bui-brass-ink,#1b1608);font-weight:600}
#${SEC} .pt-danger{border-color:#b84e4e;color:#ffb3aa} #${SEC} input,#${SEC} textarea,#${SEC} select{background:#171d21;color:inherit;border:1px solid var(--bui-rule,#36424b);border-radius:5px;padding:5px 7px;font:inherit}
#${SEC} input[type=number]{width:96px} #${SEC} textarea{width:100%;box-sizing:border-box;user-select:text;-webkit-user-select:text} #${SEC} label{display:inline-block;margin:4px 14px 4px 0}
#${SEC} [data-e=message]{color:var(--bui-brass,#d2a24c);white-space:pre-line} #${SEC} .pt-ask{border:1px solid #b84e4e;border-radius:6px;padding:8px;margin-top:6px} #${SEC} [hidden]{display:none!important}`;
const FIX = [['rope', 'Cuerda'], ['shovel', 'Pala'], ['step', 'Pisar'], ['use', 'Usar']];
const routeCard = (w, title, where) => `<div class="pt-card"><b>${title}</b> <span data-e="info-${w}"></span><div class="pt-note">${where}</div>
<button data-a="record" data-w="${w}">Grabar</button><button data-a="stop-rec" data-w="${w}">Detener</button><button data-a="clear" data-w="${w}">Limpiar</button><button data-a="test" data-w="${w}">Probar ${title}</button>
${w === 'escape' ? '' : `<div data-e="add-${w}" hidden style="border:1px solid #d2a24c;border-radius:6px;padding:8px;margin-top:6px"><b>Agregar texto en la posición actual</b><div class="pt-note">Párate junto al NPC, elige qué es, escribe su nombre y una frase por línea. Al pulsar el botón se dice ahora en el juego y queda grabado aquí.</div><div><label>Es <select data-e="add-kind-${w}"><option value="">Otro (detectar solo)</option><option value="barco">Barco</option>${w === 'ida' ? '<option value="banco">Banco</option>' : ''}<option value="venta">Venta de ítems</option></select></label><label>Nombre del NPC <input data-e="add-npc-${w}" maxlength="40"></label></div><div class="pt-note" data-e="add-seen-${w}"></div><textarea data-e="add-text-${w}" rows="3" placeholder="hi&#10;passage&#10;yes"></textarea><button data-a="say-here" data-w="${w}" class="pt-main">OK: decirlo y grabarlo</button><div data-e="add-msg-${w}" class="pt-note"></div></div>`}
<div data-e="fix-${w}" hidden>El último cambio de piso fue con: ${FIX.map(([v, t]) => `<button data-a="fix-${v}" data-w="${w}">${t}</button>`).join('')}</div>
${w === 'escape' ? '' : `<div><button data-a="import" data-w="${w}">Importar del Cavebot</button> del waypoint <input type="number" min="1" data-e="imp-from-${w}" placeholder="1"> al <input type="number" min="1" data-e="imp-to-${w}" placeholder="último"></div><div class="pt-note" data-e="imp-${w}"></div>`}
<div class="pt-ask" data-e="ask-${w}" hidden><span data-e="ask-text-${w}"></span> <button class="pt-danger" data-a="ask-yes" data-w="${w}">Sí</button><button data-a="ask-no" data-w="${w}">No</button></div></div>`;
const HTML = `<style>${CSS}</style><h3>Viaje al banco</h3><p class="pt-sub">Usa rutas propias. Del Cavebot solo cambia encendido/apagado, nunca su script.</p>
<div class="pt-card"><b>PERFILES DE CONFIGURACIÓN COMPLETA</b><div class="pt-note">Guarda TODA la configuración actual: todos los módulos del motor (Healing, Attack, Target, Cavebot, Loot, Equipment, Rune Maker, Alarmas, General, etc.), rutas IDA/VUELTA/ESCAPE, diálogos y ajustes de Viaje, AutoDrop, Esperar maná y escape. Úsalo para conservar Liberty Bay y preparar otra zona sin sobrescribirla.</div><div><label>Nombre del perfil: <input data-e="profile-name" maxlength="50" placeholder="Liberty Bay"></label><button data-a="profile-save" class="pt-main">Guardar configuración actual</button></div><div><label>Perfiles guardados: <select data-e="profile-select"></select></label><button data-a="profile-load">Importar perfil seleccionado</button><button data-a="profile-del" class="pt-danger">Eliminar perfil</button><button data-a="profile-clear" class="pt-danger">Limpiar configuración actual (guarda respaldo automático)</button></div><div class="pt-note" data-e="profiles-msg"></div><div class="pt-note">Guardar/importar exige que no haya viaje, grabación, escape ni pausas activas. Si repites el mismo nombre, actualiza ese perfil. La importación restaura también qué módulos estaban encendidos o apagados; hazla en un lugar seguro.</div></div>
${routeCard('ida', 'IDA por etapas', 'Graba caminando. Al llegar a un capitán o al banquero usa "Agregar texto en la posición actual" y sigue. Abajo puedes reordenar o borrar pasos.')}<div class="pt-card"><b>EDITAR IDA</b><div data-e="ida-editor"></div></div>${routeCard('vuelta', 'VUELTA', 'Empieza junto al banquero y termina en la cueva, donde el Cavebot pueda seguir. En cada capitán usa "Agregar texto en la posición actual".')}
<div class="pt-card"><b>MONSTRUOS EN EL CAMINO</b> <span data-e="road"></span><div class="pt-note">En IDA y VUELTA, Target no persigue y solo ataca lo que esté pegado. Se detiene a pelear únicamente si le cierran el paso. Al terminar, Target vuelve a como lo tenías.</div></div>
<div class="pt-card"><b>BARCOS</b><div class="pt-note">Lo que se le dice a cada capitán, una frase por línea. Se envía cada línea por separado, en orden. No hace falta regrabar. Con el nombre del capitán, camina hasta quedar a su lado antes de hablar y comprueba que el viaje ocurrió.</div><div data-e="boats"></div></div>
<div class="pt-card"><b>ORO</b><div><label>Viajar al llegar a <input type="number" min="1" data-e="gold"> gold coins</label></div><div><b>Oro visto:</b> <span data-e="gold-seen"></span></div><div class="pt-note">Solo se cuenta el oro de las mochilas abiertas.</div><div>Frases para el banquero (una por línea; cada línea se envía por separado)<textarea data-e="phrases" rows="4"></textarea></div><div><label>Nombre del banquero <input data-e="banker" maxlength="40"></label></div><div class="pt-note">Con el nombre, se acerca todo lo que permita el mostrador antes de hablar. Las frases se envían directo al chat del juego, una cada 2 segundos.</div>
<button data-a="execute" class="pt-main">EJECUTAR</button><button data-a="abort" class="pt-danger">PARAR</button><div><b>Estado:</b> <span data-e="state"></span></div><div data-e="message"></div><div class="pt-note" data-e="missing"></div><div data-e="compat" style="color:#ffb3aa"></div><div data-e="hunt" style="color:#ffb3aa"></div></div>
<div class="pt-card"><b>ESPERAR AL COMBATE</b> <span data-e="wait-state"></span><div><label><input type="checkbox" data-e="wait"> Pausar el Cavebot mientras haya monstruos a</label><label><input type="number" min="1" max="7" data-e="wait-dist"> casillas o menos</label></div><div class="pt-note">Target debe estar encendido. Sigue solo cuando no quede ninguno cerca, o si pasan 20 segundos sin hacerles daño.</div><button data-a="keep-off">Dejar apagado</button></div>
<div class="pt-card"><b>CONTROL DE CAVEBOT</b> <span data-e="cavebot-state"></span><div><button data-a="cavebot-off" class="pt-danger">APAGAR CAVEBOT (no reanudar automáticamente)</button></div><div class="pt-note">Apagado manual es intención tuya: combate, maná y AutoDrop no volverán a encenderlo. Para reactivarlo, enciéndelo con el interruptor de Cavebot.</div></div>
<div class="pt-card"><b>ÚLTIMA MUERTE O CORTE EN PELEA</b><div class="pt-note">Guarda el último minuto: vida, maná, golpes y quién los dio. Sale en el reporte, que se deja listo solo.</div><div data-e="life" style="white-space:pre-wrap;max-height:260px;overflow:auto;font:12px monospace"></div></div>
<div class="pt-card"><b>ALARMA AL TELÉFONO</b> <span data-e="phone-state"></span><div><label><input type="checkbox" data-e="phone-on"> Avisarme si se corta el juego, sale el control de presencia, falla un viaje o el personaje deja de avanzar</label></div><div><label>Avisar tras <input type="number" min="20" max="600" data-e="phone-sec"> segundos sin avanzar</label></div><button data-a="phone-test">Probar alarma</button><div class="pt-note">Windows: deja abierto "Alarma al telefono.cmd"; suena en la app Primibia Alarma. Android: suena en este mismo teléfono. Se repite hasta 3 veces. Si tu script espera quieto a propósito, sube los segundos. Si sales del juego con el Cavebot encendido, también avisa.</div></div>
<div class="pt-card"><b>RECOGER SPEARS</b> <span data-e="spears-state"></span><div><label><input type="checkbox" data-e="spears-on"> Recoger siempre las spears que haya en pantalla antes de seguir</label></div><div><label>Durante la pelea, ir a buscarlas si me quedan <input type="number" min="0" max="50" data-e="spears-low"> o menos en la mano</label></div><div class="pt-note">El Cavebot espera hasta recogerlas todas. Peleando recoge las que tengas pegadas. Las deja si no queda capacidad, si no se puede llegar o si hay otro jugador al lado.</div></div>
<div class="pt-card"><b>AUTO DROP</b> <span data-e="drop-state"></span><div><label><input type="checkbox" data-e="drop-on"> Tirar automáticamente objetos de mis mochilas abiertas</label></div><div><label>IDs en AutoDrop (se llenan solos al tocar un objeto; también puedes editarlos): <input data-e="drop-ids" placeholder="toca un objeto en las mochilas abiertas"></label></div><div class="pt-note">Abre tus mochilas en el juego y toca los objetos de la lista de abajo para agregarlos; toca de nuevo para quitarlos. Sólo tira cuando no hay monstruos ni PK visibles y estás quieto. Pausa el Cavebot mientras tira. Nunca tira oro, platino ni cristales.</div><div data-e="drop-found"></div></div>
<div class="pt-card"><b>ESPERAR MANÁ</b> <span data-e="mana-state"></span><div><label><input type="checkbox" data-e="mana-on"> Pausar el Cavebot mientras el maná carga</label></div><div><label>Pausar si el maná está en <input type="number" min="0" max="99" data-e="mana-low"> % o menos</label><label>Reanudar al llegar a <input type="number" min="1" max="100" data-e="mana-full"> %</label></div><div class="pt-note">Sólo pausa el Cavebot si no hay una prioridad mayor: escape, combate o viaje. Si aparece un monstruo cede el control a Esperar al combate. AutoDrop puede seguir tirando mientras esperas maná, porque no mueve al personaje.</div></div>
<div class="pt-card"><b>ESCAPE — PARCELS</b><div><label><input type="checkbox" data-e="push-parcels"> Al quedarme atascado huyendo, empujar parcels con pasos cardinales</label></div><div class="pt-note">Sólo se usa durante ESCAPE y después de que el clic al mapa falle. Si el objeto es demasiado pesado o no hay casilla libre, no podrá moverlo.</div></div>
${routeCard('escape', 'ESCAPE', 'Grábala con el Cavebot apagado, pasando por la zona donde cazas y terminando en el lugar seguro (por ejemplo, el depot). Al huir va por los waypoints del Cavebot hasta la ruta, entra por el punto más cercano y sigue hasta el final. Carga en Cavebot el script de esta zona.')}${ESCAPE_HTML}<div class="pt-card" data-e="report-card"><b>REPORTE</b> <span data-e="faults"></span><div class="pt-note">Envía los errores a GitHub para poder repararlos. Sin el nombre de tu personaje.</div>
<button data-a="send-report" class="pt-main">Enviar ahora</button><button data-a="report">Copiar reporte</button><div><label><input type="checkbox" data-e="auto-report"> Reportar automáticamente todos los errores</label></div><div><label><input type="checkbox" data-e="watch"> Avisar y protegerme si el juego cambia y el motor deja de entenderlo</label></div>
<div data-e="report-state"></div><div class="pt-note">Windows: ten abierto "Vigilar reportes.cmd"; la primera vez te pide la clave. Android: pulsa "Copiar reporte" y abre la app Reporte Viaje.</div><textarea data-e="report" rows="16" readonly hidden></textarea></div>
<details class="pt-card"><summary>Opciones</summary><div><label>Espera mínima entre viajes (min) <input type="number" min="0" data-e="cooldown"></label><button data-a="trip">Hacer un viaje ahora</button></div>
<div><b>Añadir a la grabación, en el lugar donde estás</b><div>Hotkey <select data-e="slot"></select> hacia <select data-e="dir"><option value="">(sin dirección)</option><option value="0,0">mi casilla</option><option value="0,-1">norte</option><option value="1,0">este</option><option value="0,1">sur</option><option value="-1,0">oeste</option></select><button data-a="add-hotkey">Añadir</button></div>
<div>Vender aquí (opcional, un ítem por línea)<textarea data-e="sell" rows="2"></textarea><button data-a="add-sell">Añadir venta</button><button data-a="add-bank">El banco va aquí</button></div><div class="pt-note">Cuerda, pala, escaleras y hotkeys de texto se graban solas. Las demás hotkeys se añaden aquí. Sin "El banco va aquí", el depósito se hace al final de IDA.</div></div></details>`;
function mountPanel(window, service, io) {
  const d = window.document; let sec = null, active = false, hidden = [], navigating = false, ask = null, slotKey = '', bankKey = '', profileChoice = '', profileSig = '', dropSig = '', idaSig = '', top = 0, outer = 0, watcher = null;
  const e = n => sec.querySelector(`[data-e="${n}"]`), rows = () => Array.from(d.querySelectorAll('.bui-nav-list .bui-row')).filter(x => x.id !== ROW);
  const info = w => routeInfo(service, w);
  const esc = escapePanel(d, n => e(n), service, io, () => render());
  const text = (n, v) => { const x = e(n); if (x.textContent !== v) x.textContent = v; };
  // Botón siempre visible: rojo y con el número de errores nuevos desde el último reporte pedido.
  let seen = 0, reportState = '', openTab = () => {};
  const faults = () => service.diagnostics.total + service.failures.reduce((n, f) => n + f.times, 0);
  function drawFloat() {
    let b = d.getElementById(FLOAT);
    if (!b) {
      if (!d.body) return; b = d.createElement('button'); b.id = FLOAT; b.type = 'button';
      b.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483000;padding:8px 12px;color:#fff;border:1px solid #74b49a;border-radius:6px;font:12px system-ui,sans-serif;cursor:pointer';
      b.addEventListener('click', ev => { ev.stopPropagation(); ensureRow(); if (!d.querySelector('.bui-detail')) return; openTab(); const c = sec && e('report-card'); if (c && c.scrollIntoView) c.scrollIntoView({ block: 'start' }); }); d.body.appendChild(b);
    }
    // Grabando IDA o VUELTA: acceso directo al cuadro de texto.
    let q = d.getElementById(FLOAT + '-text'); const recw = service.recorder.recording, show = recw === 'ida' || recw === 'vuelta';
    if (show && !q) { q = d.createElement('button'); q.id = FLOAT + '-text'; q.type = 'button'; q.textContent = '＋ Agregar texto aquí'; q.style.cssText = b.style.cssText + ';bottom:48px;background:#d2a24c;color:#1b1608;font-weight:600'; q.addEventListener('click', ev => { ev.stopPropagation(); ensureRow(); if (!d.querySelector('.bui-detail')) return; openTab(); const w = service.recorder.recording, t = sec && (w === 'ida' || w === 'vuelta') && e('add-text-' + w); if (t) { if (t.scrollIntoView) t.scrollIntoView({ block: 'center' }); t.focus(); } }); d.body.appendChild(q); }
    if (q) q.hidden = !show, q.style.display = show ? '' : 'none';
    const n = faults() - seen, label = n > 0 ? '⚠ Reporte (' + n + ')' : 'Reporte'; if (b.textContent !== label) { b.textContent = label; b.style.background = n > 0 ? '#7a1f1f' : '#183c31'; }
  }
  function fillBank() {}

  const bankSlot = () => null; let boatSig = '';
  // Se redibuja solo si cambian las rutas, para no borrar lo que se está escribiendo.
  function drawBoats() {
    const all = ['ida', 'vuelta'].flatMap(w => service.boats(w).map((b, n) => ({ ...b, w, n }))), sig = JSON.stringify([service.character, all.map(b => [b.w, b.n, b.who, b.lines, b.to, b.sure, b.likely])]); if (sig === boatSig) return;
    const box = e('boats'), draft = new Map(); box.querySelectorAll('textarea,input').forEach(t => { if (t.value !== t.defaultValue) draft.set(t.dataset.boat || t.dataset.who, t.value); }); boatSig = sig; box.textContent = '';
    if (!all.length) { box.textContent = 'No hay barcos en IDA ni en VUELTA.'; return; }
    for (const b of all) {
      const id = b.w + ':' + b.n, key = id + ':' + b.to, card = d.createElement('div'), head = d.createElement('div'), t = d.createElement('textarea'), bt = d.createElement('button'), note = d.createElement('div'); card.style.margin = '8px 0';
      head.textContent = b.w.toUpperCase() + ' · barco ' + (b.n + 1) + (b.from ? ': de ' + b.from.join(',') : ':') + ' a ' + (b.to ? b.to.join(',') : 'otro lugar');
      t.rows = Math.max(3, b.lines.length + 1); t.dataset.boat = key; t.placeholder = 'hi\nthais\nyes'; t.value = t.defaultValue = b.lines.join('\n'); if (draft.has(key)) t.value = draft.get(key);
      const lab = d.createElement('label'), nm = d.createElement('input'); lab.textContent = 'Nombre del capitán '; nm.maxLength = 40; nm.dataset.who = 'who:' + key; nm.value = nm.defaultValue = b.who || ''; if (draft.has('who:' + key)) nm.value = draft.get('who:' + key); lab.appendChild(nm);
      bt.type = 'button'; bt.dataset.a = 'boat-save'; bt.dataset.i = id; bt.textContent = 'Guardar barco';
      note.className = 'pt-note'; note.textContent = onlyGreeting(b) ? 'FALTA el destino: con solo el saludo el barco no sale.' : b.sure ? (b.t ? 'Si en realidad se cruza pisando, borra las frases y pulsa Guardar.' : '') : b.lines.length ? 'Se grabó como salto. Si es un barco, revisa las frases y pulsa Guardar.' : b.likely ? 'PARECE UN BARCO: llega donde sale el otro barco. Escribe lo que le dices al capitán y pulsa Guardar.' : 'Si ahí te lleva un capitán, escribe sus frases y pulsa Guardar. Si se cruza pisando, déjalo vacío.'; if (onlyGreeting(b) || b.likely) note.style.color = '#ffb3aa';
      card.append(head, lab, t, bt, note); box.appendChild(card);
    }
  }
  function fillSettings() { const s = service.settings; esc.fill(true); e('gold').value = s.autoOro || ''; e('phrases').value = s.frases.join('\n'); e('banker').value = s.banquero || ''; fillBank(); e('auto-report').checked = s.autoReporte; e('cooldown').value = s.cooldownMin; e('wait').checked = s.esperar; e('watch').checked = s.vigilante; e('wait-dist').value = s.esperarDist; e('drop-on').checked = s.autoDrop === true; e('drop-ids').value = (s.autoDropIds || []).join(', '); e('spears-on').checked = s.spears !== false; e('spears-low').value = s.spearsLow; e('phone-on').checked = s.alarmaTel !== false; e('phone-sec').value = s.alarmaSeg; e('mana-on').checked = s.waitMana === true; e('mana-low').value = s.manaPause; e('mana-full').value = s.manaFull; e('push-parcels').checked = s.pushParcels !== false; }
  function render() {
    drawFloat(); const row = d.getElementById(ROW), sw = row && row.querySelector('.bui-switch'); if (sw && sw.getAttribute('aria-checked') !== String(service.settings.auto)) sw.setAttribute('aria-checked', String(service.settings.auto));
    if (!sec) return; const rec = service.recorder.recording, busy = service.busy(); seeTop();
    text('state', (rec ? 'grabando ' + rec.toUpperCase() : busy ? service.state : service.blocked ? (service.settings.auto ? 'detenido por un fallo: enciende el Cavebot en la cueva o pulsa EJECUTAR' : 'detenido') : service.pending ? 'esperando pasar por el inicio de IDA' : service.settings.auto ? 'vigilando el oro' : 'apagado') + (service.progress ? ` (paso ${service.progress.join(' de ')})` : ''));
    { const ps = e('profile-select'), list = service.profiles.list || [], sig = list.map(p => p.id + p.name + p.updatedAt).join('|'); if (sig !== profileSig) { profileSig = sig; ps.textContent = ''; if (!list.length) { const o = d.createElement('option'); o.value = ''; o.textContent = '(no hay perfiles guardados)'; ps.appendChild(o); } else { for (const p of list) { const o = d.createElement('option'); o.value = p.id; o.textContent = p.name + ' — ' + (p.character || '') + ' — ' + String(p.updatedAt || '').slice(0, 16).replace('T', ' '); ps.appendChild(o); } if (!list.some(p => p.id === profileChoice)) profileChoice = list[0].id; ps.value = profileChoice; } } text('profiles-msg', service.profiles.msg); }
    { let gs = ''; try { gs = service.goldText(); } catch (_) { } text('gold-seen', gs); e('gold-seen').style.color = /\(ábrelas/.test(gs) ? '#ffb3aa' : ''; }
    text('message', service.message); text('faults', 'Errores captados: ' + faults()); text('report-state', reportState); text('wait-state', service.combat.holding ? 'Cavebot en pausa: hay monstruos cerca' : service.settings.esperar ? 'activado' : 'apagado');
    text('cavebot-state', service.cavebotControl.report());     text('drop-state', service.autoDrop.report()); let found = []; try { found = service.autoDrop.rows(); } catch (_) { } const uniq = {}; for (const r of found) { if (!uniq[r.id]) uniq[r.id] = { id: r.id, name: r.name, n: 0 }; uniq[r.id].n++; } const dropNow = JSON.stringify([Object.values(uniq), service.settings.autoDropIds || []]); if (dropNow !== dropSig) { dropSig = dropNow; const dropBox = e('drop-found'); dropBox.textContent = ''; const dropHead = d.createElement('div'); dropHead.className = 'pt-note'; dropHead.textContent = found.length ? 'Abre las mochilas y toca un objeto para agregarlo o quitarlo de AutoDrop:' : 'No detecto objetos en mochilas abiertas. Ábrelas en el juego y espera un momento.'; dropBox.appendChild(dropHead); const chosen = new Set(service.settings.autoDropIds || []); for (const x of Object.values(uniq)) { const bt = d.createElement('button'); bt.type = 'button'; bt.dataset.a = 'drop-toggle'; bt.dataset.i = String(x.id); bt.textContent = (chosen.has(x.id) ? '✓ EN AUTO DROP: ' : '＋ Añadir a AutoDrop: ') + x.name + (x.n > 1 ? ' ×' + x.n + ' pilas' : ''); bt.style.margin = '3px'; if (chosen.has(x.id)) bt.style.borderColor = '#78b86a'; dropBox.appendChild(bt); } }
    text('road', service.road.backup ? 'activo ahora' : ''); text('life', service.vida.text()); text('mana-state', service.manaRest.report()); text('spears-state', service.spears.report()); text('phone-state', service.phone.report());
    esc.draw(text); drawBoats();
    const idaNow = JSON.stringify([service.routes.ida || [], !!rec, busy]); if (idaNow !== idaSig) { idaSig = idaNow; const box = e('ida-editor'); box.textContent = ''; const steps = service.routes.ida || []; if (!steps.length) box.textContent = 'IDA vacía.'; steps.forEach((st, i) => { const row = d.createElement('div'); row.style.cssText = 'display:flex;gap:6px;align-items:center;padding:3px 0'; let label = ''; if (st.k === 'm') label = 'Caminar a ' + st.p.join(','); else if (st.k === 'f') label = 'Cambio de piso ' + st.via + ' → ' + st.p.join(','); else if (st.k === 'h') label = 'Hotkey: ' + (st.name || st.words); else if (st.k === 'sell') label = 'Vender: ' + st.items.join(', '); else if (st.k === 'u') label = (st.door ? 'Abrir puerta en ' : 'Usar casilla ') + st.t.join(','); else if (st.k === 'wait') label = 'Esperar ' + st.ms / 1000 + ' s'; else if (st.k === 'bank') label = 'Depositar oro en el banco'; else if (st.k === 'talk') label = (st.waitMove ? 'BARCO / NPC + esperar viaje: ' : st.npc === 'venta' ? 'Vender a NPC: ' : 'Hablar NPC: ') + (st.who ? st.who + ': ' : '') + st.lines.join(' → ') + (st.waitMove && st.p ? ' → ' + st.p.join(',') : ''); const tx = d.createElement('span'); tx.style.flex = '1'; tx.textContent = (i + 1) + '. ' + label; row.appendChild(tx); for (const [act, title, dis] of [['up','↑',i===0],['down','↓',i===steps.length-1],['del','✕',false]]) { const bt = d.createElement('button'); bt.type = 'button'; bt.dataset.a = act; bt.dataset.i = String(i); bt.textContent = title; bt.title = act === 'up' ? 'Subir etapa' : act === 'down' ? 'Bajar etapa' : 'Borrar etapa'; bt.disabled = !!rec || busy || dis; row.appendChild(bt); } box.appendChild(row); }); }
    let ni = null; try { ni = service.nativeInfo(); } catch (_) { } const native = ni ? 'Script cargado: ' + (ni.name || 'sin nombre') + ', ' + ni.count + ' waypoints.' + (ni.labels.length ? ' Etiquetas: ' + ni.labels.slice(0, 20).map(l => l.name + ' (' + l.at + ')').join(', ') + '.' : '') + ' Solo se copia; el script no cambia.' : 'Para importar, carga el script en la pestaña Cavebot (puede estar apagado).';
    for (const w of ['ida', 'vuelta', 'escape']) { text('info-' + w, info(w)); e('fix-' + w).hidden = rec !== w || !service.recorder.lastFloor; if (w !== 'escape') { e('add-' + w).hidden = rec !== w; text('add-msg-' + w, rec === w ? service.message : ''); let ns = []; if (rec === w) try { ns = io.npcs().slice(0, 4); } catch (_) { } text('add-seen-' + w, ns.length ? 'NPC a la vista: ' + ns.map(n => n.name + ' (a ' + n.dist + ')').join(', ') : ''); } if (w !== 'escape') text('imp-' + w, native); e('ask-' + w).hidden = !(ask && ask.w === w); if (ask && ask.w === w) text('ask-text-' + w, ask.text); }
    sec.querySelectorAll('[data-a]').forEach(b => {
      const a = b.dataset.a, w = b.dataset.w;
      b.disabled = a === 'import' ? !!rec || busy || !ni : a.startsWith('fix-') ? rec !== w : a === 'record' || a === 'clear' || a === 'test' || a === 'trip' ? !!rec || busy : a === 'stop-rec' ? rec !== w : a === 'say-here' ? rec !== w || !!service.recorder.sending : a === 'execute' ? !!rec || busy || (service.settings.auto && !service.blocked) : a === 'abort' ? !busy && !service.settings.auto && !service.escape.guarded() : a === 'esc-now' ? service.escape.active : a === 'esc-restore' ? !service.escape.guarded() || service.escape.active : a === 'keep-off' ? !service.combat.holding : a === 'up' || a === 'down' || a === 'del' || a === 'boat-save' ? !!rec || busy : ['profile-save', 'profile-load', 'profile-clear'].includes(a) ? busy || !!service.starting || !!rec || service.escape.guarded() || service.autoDrop.busy || (a !== 'profile-save' && (service.combat.holding || service.autoDrop.holding || service.manaRest.holding || service.cavebotControl.holds.size > 0)) : a === 'add-bank' ? rec !== 'ida' : a.startsWith('add-') ? !rec : false;
    });
    const key = io.hotbar().map(s => s.slot + s.name).join('|');
    if (key !== slotKey) { slotKey = key; const sel = e('slot'); sel.textContent = ''; io.hotbar().forEach((s, i) => { const o = d.createElement('option'); o.value = i; o.textContent = (s.label ? s.label + ': ' : '') + s.name; sel.appendChild(o); }); }
    if (key !== bankKey) { bankKey = key; fillBank(); }
    const cp = service.settings.vigilante ? service.compat.problems() : []; text('compat', cp.length ? 'Compatibilidad: ' + cp.join('; ') + '.' : ''); if (e('wait').checked !== service.settings.esperar) e('wait').checked = service.settings.esperar;
    let h = null; try { h = io.hunt(); } catch (_) { }
    text('hunt', h && h.on.cavebot && !busy && !service.escape.guarded() && (!h.on.target || !h.hunt) ? 'Atención: Target está ' + (h.on.target ? 'en pausa' : 'apagado') + '. El Cavebot no se quedará a matar los monstruos que se acerquen.' : '');
    const bad = service.problems(); text('missing', bad.length ? 'Falta: ' + bad.join('; ') : 'Todo listo para viajar.');
  }
  const said = r => { if (r && !r.ok && r.error) service.say(r.error); };
  const actions = {
    ...esc.actions,
    async record(w) { await io.refreshHotbar(); const r = service.startRecording(w); if (r.needsConfirm) ask = { w, text: `Ya hay una ruta de ${w.toUpperCase()} con ${r.steps} pasos. ¿Reemplazarla?`, yes: () => said(service.startRecording(w, { overwrite: true })) }; else said(r); },
    'stop-rec'() { const r = service.recorder.stop(); r.ok ? service.say('Ruta grabada: ' + r.steps + ' pasos.' + (r.recalled.length ? ' Frases recuperadas del barco ' + r.recalled.join(' y ') + '.' : '')) : said(r); },
    import(w) {
      const num = n => { const v = e(n).value.trim(); return v ? Number(v) : undefined; }, o = { from: num('imp-from-' + w), to: num('imp-to-' + w) }, r = service.importNative(w, o);
      if (r.needsConfirm) ask = { w, text: `Ya hay una ruta de ${w.toUpperCase()} con ${r.steps} pasos. ¿Reemplazarla por la importada?`, yes: () => said(service.importNative(w, { ...o, overwrite: true })) }; else said(r);
    },
    ...Object.fromEntries(FIX.map(([v, t]) => ['fix-' + v, () => { const r = service.recorder.fixFloor(v); r.ok ? service.say('Último cambio de piso corregido: ' + t + '.') : said(r); }])),
    clear(w) { if (service.routes.get(w).length) ask = { w, text: `¿Borrar la ruta de ${w.toUpperCase()}?`, yes: () => said(service.recorder.clear(w)) }; },
    test(w) { service.test(w).then(r => { if (r.code) service.say((r.code === 'aborted' ? 'Prueba detenida' : 'La prueba falló: ' + r.error) + '.'); }); },
    'ask-yes'() { const a = ask; ask = null; if (a) a.yes(); }, 'ask-no'() { ask = null; },
    async 'phone-test'() { if (await service.phone.fire('prueba', 'Prueba de alarma desde Viaje.')) service.say('Alarma de prueba lista. Si "Alarma al telefono.cmd" está abierto, el teléfono suena en unos segundos.'); },
    'keep-off'() { service.combat.keepOff(); }, 'cavebot-off'() { service.cavebotControl.userOff('botón Apagar Cavebot'); service.say('Cavebot apagado. Combate, maná y AutoDrop no lo reanudarán hasta que lo enciendas tú.'); },
    up(n) { const i = Number(n), a = service.routes.ida; if (i > 0) { [a[i - 1], a[i]] = [a[i], a[i - 1]]; service.save(); } }, down(n) { const i = Number(n), a = service.routes.ida; if (i < a.length - 1) { [a[i + 1], a[i]] = [a[i], a[i + 1]]; service.save(); } }, del(i) { ask = { w: 'ida', text: '¿Borrar esta etapa de IDA?', yes: () => { service.routes.ida.splice(i, 1); service.save(); } }; },
    async 'profile-save'() { const r = await service.profiles.save(e('profile-name').value); profileChoice = r.id; service.say(service.profiles.msg); },
    async 'profile-load'() { const id = e('profile-select').value || profileChoice; const r = await service.profiles.load(id); profileChoice = r.id; fillSettings(); service.say(service.profiles.msg); },
    async 'profile-del'() { const id = e('profile-select').value || profileChoice; const r = await service.profiles.remove(id); service.say(service.profiles.msg); },
    async 'profile-clear'() { await service.profiles.clearCurrent(); profileChoice = ''; fillSettings(); service.say(service.profiles.msg); },
    'drop-toggle'(id) { const n = Number(id); if (!Number.isInteger(n) || n <= 0) return; const cur = (service.settings.autoDropIds || []).slice(), at = cur.indexOf(n); if (at >= 0) cur.splice(at, 1); else cur.push(n); service.configure({ autoDropIds: cur }); if (e('drop-ids')) e('drop-ids').value = service.settings.autoDropIds.join(', '); service.say(at >= 0 ? 'AutoDrop: objeto quitado de la lista.' : 'AutoDrop: objeto agregado a la lista.'); },
    'boat-save'(id) { const [w, n] = id.split(':'), b = service.boats(w)[Number(n)], t = b && [...e('boats').querySelectorAll('textarea')].find(x => x.dataset.boat === id + ':' + b.to); if (!t) return service.say('Ese barco ya no está en la ruta.'); const nm = [...e('boats').querySelectorAll('input')].find(x => x.dataset.who === 'who:' + id + ':' + b.to), r = service.saveBoat(w, Number(n), t.value, nm ? nm.value : undefined); if (r.ok) { t.defaultValue = t.value; if (nm) nm.defaultValue = nm.value; boatSig = ''; } else service.say('No se guardó: ' + r.error + '.'); },
    async 'say-here'(w) { const box = e('add-text-' + w), r = await service.recordText(box.value, { tipo: e('add-kind-' + w).value, nombre: e('add-npc-' + w).value }); if (r.ok) { box.value = ''; e('add-npc-' + w).value = ''; e('add-kind-' + w).value = ''; if (r.bank) { e('phrases').value = service.settings.frases.join('\n'); e('banker').value = service.settings.banquero; } } else service.say('No se agregó: ' + r.error + '.'); },
    trip() { service.configure({ frases: e('phrases').value }); service.trip(); }, abort() { service.stop(); },
    'add-hotkey'() { const s = io.hotbar()[Number(e('slot').value)], v = e('dir').value, dir = v ? v.split(',').map(Number) : null; if (!s) return service.say('No hay hotkeys en la barra.'); if (s.mode === 'crosshair' && !dir) return service.say('Esa hotkey necesita dirección.'); said(service.recorder.addHotkey(s, dir)); },
    'add-sell'() { said(service.recorder.addSell(parseSaleList(e('sell').value))); }, 'add-bank'() { said(service.recorder.addBank()); },
    async execute() { const r = await service.start({ autoOro: e('gold').value, cooldownMin: e('cooldown').value, frases: e('phrases').value, hotkeyBanco: bankSlot() }); said(r); fillSettings(); },
    async 'send-report'() { await service.publishReport('manual'); seen = faults(); reportState = 'Listo para enviar a las ' + new Date().toTimeString().slice(0, 8) + '.'; service.say('Reporte listo. Windows: si "Vigilar reportes.cmd" está abierto, lo envía en unos segundos. Android: usa "Copiar reporte" y la app Reporte Viaje.'); },
    async report() {
      const t = buildReport(service, io);
      const box = e('report'); box.value = t; box.hidden = false; box.focus(); box.select(); let ok = false;
      try { ok = d.execCommand('copy'); } catch (_) { }
      if (!ok) try { await window.navigator.clipboard.writeText(t); ok = true; } catch (_) { }
      seen = faults(); reportState = ok ? 'Reporte copiado.' : 'Selecciona el texto de abajo y cópialo.'; service.say(ok ? 'Reporte copiado. En Windows abre "Enviar reporte.cmd" para mandarlo; en Android abre la app Reporte Viaje.' : 'No se pudo copiar solo: el reporte está seleccionado abajo, pulsa Ctrl+C.');
    }
  };
  function build() {
    sec = d.createElement('div'); sec.id = SEC; for (const n of ['scroll', 'scrollend', 'wheel', 'touchmove', 'pointerup']) sec.addEventListener(n, seeTop, { passive: true }); sec.innerHTML = HTML; sec.style.display = 'none'; esc.wire(); fillSettings();
    // Que los atajos del motor no se coman lo que se escribe aquí (Ctrl+C, Enter, letras).
    for (const n of ['keydown', 'keyup', 'keypress', 'copy']) sec.addEventListener(n, ev => ev.stopPropagation());
    e('phrases').addEventListener('change', () => { service.configure({ frases: e('phrases').value }); render(); });
    e('banker').addEventListener('change', () => { service.configure({ banquero: e('banker').value }); e('banker').value = service.settings.banquero; });
    e('auto-report').addEventListener('change', () => service.configure({ autoReporte: e('auto-report').checked }));
    e('watch').addEventListener('change', () => { service.configure({ vigilante: e('watch').checked }); render(); });
    e('wait').addEventListener('change', () => { service.configure({ esperar: e('wait').checked }); render(); });
    e('wait-dist').addEventListener('change', () => { service.configure({ esperarDist: e('wait-dist').value }); e('wait-dist').value = service.settings.esperarDist; });
    e('profile-select').addEventListener('change', () => { profileChoice = e('profile-select').value; });
    e('drop-on').addEventListener('change', () => { service.configure({ autoDrop: e('drop-on').checked }); render(); });
    e('drop-ids').addEventListener('change', () => { service.configure({ autoDropIds: e('drop-ids').value }); e('drop-ids').value = service.settings.autoDropIds.join(', '); render(); });
    e('spears-on').addEventListener('change', () => { service.configure({ spears: e('spears-on').checked }); render(); });
    e('spears-low').addEventListener('change', () => { service.configure({ spearsLow: e('spears-low').value === '' ? 3 : e('spears-low').value }); e('spears-low').value = service.settings.spearsLow; });
    e('phone-on').addEventListener('change', () => { service.configure({ alarmaTel: e('phone-on').checked }); render(); });
    e('phone-sec').addEventListener('change', () => { service.configure({ alarmaSeg: e('phone-sec').value }); e('phone-sec').value = service.settings.alarmaSeg; render(); });
    e('mana-on').addEventListener('change', () => { service.configure({ waitMana: e('mana-on').checked }); render(); });
    e('mana-low').addEventListener('change', () => { service.configure({ manaPause: e('mana-low').value }); e('mana-low').value = service.settings.manaPause; });
    e('mana-full').addEventListener('change', () => { service.configure({ manaFull: e('mana-full').value }); e('mana-full').value = service.settings.manaFull; });
    e('push-parcels').addEventListener('change', () => { service.configure({ pushParcels: e('push-parcels').checked }); render(); });
    sec.addEventListener('click', async ev => { const b = ev.target.closest && ev.target.closest('[data-a]'); if (!b || b.disabled) return; try { await actions[b.dataset.a](b.dataset.w ?? b.dataset.i); } catch (x) { if (x && x.expected) service.say(x.message || String(x)); else { service.noteFailure('botón ' + b.dataset.a, x); service.say('ERROR: ' + (x.message || x)); } } render(); });
  }
  function show() {
    const detail = d.querySelector('.bui-detail'); if (!detail) return;
    if (!active) {
      if (!sec.querySelector('.pt-back')) { const nb = d.querySelector('.bui-detail-head .bui-back'); if (nb) { const c = nb.cloneNode(true); c.classList.add('pt-back'); c.removeAttribute('id'); c.addEventListener('click', ev => { ev.preventDefault(); ev.stopImmediatePropagation(); leave(); nb.click(); }); sec.insertBefore(c, sec.firstChild); } }
      hidden = Array.from(detail.children).filter(x => x !== sec); hidden.forEach(x => { x.style.display = 'none'; });
    }
    if (!sec.isConnected) detail.appendChild(sec); sec.style.display = 'block'; active = true; fillSettings();
    const own = d.getElementById(ROW); if (own) own.setAttribute('aria-current', 'true'); rows().forEach(x => x.setAttribute('aria-current', 'false')); io.refreshHotbar().then(render); render();
  }
  // El motor redibuja su ventana mientras trabaja y saca esta sección: vuelve a su sitio y a la misma altura.
  function seeTop() {
    if (watcher) { const l = watcher.takeRecords(); if (l.length) keep(l); }
    if (active && sec.isConnected) { top = sec.scrollTop; outer = sec.parentElement.scrollTop; }
  }
  function keep(list) {
    const det = d.querySelector('.bui-detail'); if (!active || !det) return;
    const moved = !det.contains(sec); if (moved) det.appendChild(sec);
    if (moved || list.some(m => Array.from(m.addedNodes).some(n => n.contains(sec)))) { sec.scrollTop = top; det.scrollTop = outer; }
    for (const x of det.children) if (x !== sec && x.style.display !== 'none') { x.style.display = 'none'; hidden.push(x); }
  }
  function leave() { if (!active) return; active = false; top = outer = 0; sec.style.display = 'none'; hidden.forEach(x => { x.style.display = ''; }); hidden = []; const r = d.getElementById(ROW); if (r) r.setAttribute('aria-current', 'false'); }
  function ensureRow() {
    const nav = d.querySelector('.bui-nav-list'), old = rows(); if (!nav || !old.length || !d.querySelector('.bui-detail') || d.getElementById(ROW)) return;
    const r = old[old.length - 1].cloneNode(true); r.id = ROW; r.className = 'bui-row'; r.setAttribute('aria-current', 'false'); r.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
    const tap = (el, fn) => { if (!el) return; let touched = 0; const go = ev => { ev.stopImmediatePropagation(); ev.preventDefault(); if (ev.type === 'click' && Date.now() - touched < 700) return; if (ev.type !== 'click') touched = Date.now(); fn(); }; el.addEventListener('pointerdown', ev => ev.preventDefault()); el.addEventListener('click', go); el.addEventListener('pointerup', ev => { if (ev.pointerType === 'touch') go(ev); }); };
    const opener = r.querySelector('.bui-row-open'); if (opener) { opener.textContent = 'Viaje'; opener.title = 'Viaje automático al banco y regreso'; }
    openTab = () => { if (active) return; navigating = true; try { const l = rows(), b = l.length && l[l.length - 1].querySelector('.bui-row-open'); if (b) b.click(); } finally { navigating = false; } show(); };
    // Abre primero una pestaña nativa para que el motor muestre el panel de detalle.
    tap(opener, openTab);
    tap(r.querySelector('.bui-switch'), async () => { if (service.settings.auto) service.stop(); else { const r = await service.start({}); said(r); } fillSettings(); render(); });
    nav.appendChild(r); render();
  }
  (function install() {
    if (!d.body || !d.querySelector('.bui')) { setTimeout(install, 500); return; }
    build(); ensureRow(); drawFloat();
    d.addEventListener('click', ev => { const row = ev.target.closest && ev.target.closest('.bui-row'); if (!navigating && row && row.id !== ROW) leave(); }, true);
    watcher = new window.MutationObserver(l => { ensureRow(); keep(l); }); watcher.observe(d.body, { childList: true, subtree: true });
  })();
  return { render: () => { if (active || d.getElementById(ROW)) render(); }, fillSettings: () => { if (sec) fillSettings(); } };
}
module.exports = { mountPanel };

},
"./main.cjs": function(module, exports, require) {
'use strict';
const { createEngineIo } = require('./engine_io.cjs');
const { TripService } = require('./service.cjs');
const { mountPanel } = require('./panel.cjs');
const { Diagnostics } = require('./diagnostico.cjs');
const { VERSION, redact } = require('./report.cjs');
// Desde el primer momento: también recoge lo que falle antes de abrir la pestaña.
const diagnostics = window.__primibiaTrip ? null : new Diagnostics(); if (diagnostics) diagnostics.install(window);
(function start() {
  try {
  if (!window.engineDebug || !window.engineHost) { setTimeout(start, 250); return; }
  if (window.__primibiaTrip) return;
  const io = createEngineIo(window, diagnostics); let panel = null, queued = false, running = false, who = null;
  const redraw = () => { if (queued || !panel) return; queued = true; setTimeout(() => { queued = false; panel.render(); }, 100); };
  const service = new TripService(io, { onChange: redraw, diagnostics });
  window.__primibiaTrip = { service, io };
  const safe = fn => { try { fn(); } catch (e) { service.noteFailure('interno', e); service.say('ERROR: ' + (e.message || e)); } };
  if (!io.listen({ onTick: () => service.sample(), onSpoke: t => service.spoke(t), onText: t => service.heard(t) })) service.say('Sin acceso al motor interno: las hotkeys de texto no se graban solas y los cambios de piso se graban de forma aproximada.');
  setInterval(() => safe(() => service.sample()), 100);
  setInterval(() => safe(() => { service.compat.watch(); service.combat.watch(); }), 250);
  setInterval(() => safe(() => { service.cavebotControl.reconcile(); }), 250);
  setInterval(() => safe(() => { service.manaRest.watch(); }), 250);
  setInterval(() => safe(() => { service.vida.watch(); }), 250);
  setInterval(() => safe(() => { service.antiLure.watch(); }), 200);
  setInterval(() => safe(() => { service.phone.watch(); }), 1000);
  setInterval(() => safe(() => { service.spears.watch().catch(e => service.noteFailure('recoger spears', e)); }), 300);
  setInterval(() => safe(() => { const r = service.escape.watch(); if (r) r.catch(e => { service.noteFailure('escape interno', e); service.say('ERROR en escape: ' + (e.message || e)); }); }), 250);
  setInterval(() => { if (service.recorder.recording) io.refreshHotbar(); }, 5000);
  setInterval(() => safe(() => { service.reportTick(); }), 1000);
  setInterval(() => safe(() => diagnostics.sample(io, service)), 2000);
  setInterval(() => safe(() => diagnostics.watch(io, service)), 250);
  diagnostics.wire = io.watchAttacks();
  setInterval(() => {
    if (running) return; running = true;
    service.tick().catch(e => { service.noteFailure('interno', e); service.say('ERROR: ' + (e.message || e)); }).finally(() => { running = false; if (service.character !== who) { who = service.character; panel.fillSettings(); io.refreshHotbar().then(redraw); } });
  }, 500);
  panel = mountPanel(window, service, io);
  service.profiles.refresh().then(redraw).catch(e => service.say('No se pudieron leer los perfiles: ' + e.message));
  } catch (e) {
    try {
      var d = window.document, box = d && d.getElementById('primibia-trip-fatal');
      if (!box && d && d.body) { box = d.createElement('pre'); box.id = 'primibia-trip-fatal'; box.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:2147483647;max-width:90vw;max-height:50vh;overflow:auto;white-space:pre-wrap;background:#3a1515;color:#ffd6d6;border:1px solid #ff7777;padding:8px;font:12px monospace'; d.body.appendChild(box); }
      if (box) box.textContent = 'ERROR VIAJE: ' + (e && (e.stack || e.message) || e);
      // Si la pestaña ni siquiera arranca, el reporte sale igual.
      if (!start.reported) { start.reported = true; window.engineHost.config({ op: 'save', name: 'viaje-reporte', config: { id: new Date().toISOString(), reason: 'auto', text: redact('VIAJE ' + VERSION + ' | no arrancó\nFALLO ' + new Date().toISOString().slice(11, 19) + ' al arrancar: ' + (e && (e.stack || e.message) || e)) } }).catch(function () {}); }
      setTimeout(start, 2000);
    } catch (_) {}
  }
})();

}
};
const cache = {};
function require(name) { if (cache[name]) return cache[name].exports; if (!defs[name]) throw new Error('module not found: ' + name); const module = {exports:{}}; cache[name] = module; defs[name](module, module.exports, require); return module.exports; }
require('./main.cjs');
})(typeof window !== 'undefined' ? window : globalThis);
