/* DCA Tracker — vanilla JS, ข้อมูลเก็บใน localStorage */
'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const STORE_KEY = 'dca-tracker-v1';
const CG = 'https://api.coingecko.com/api/v3';
const DAY = 86400000;

const DEFAULT_ASSETS = [
  { id: 'btc', symbol: 'BTC', name: 'Bitcoin', cgId: 'bitcoin', color: '#f7931a' },
  { id: 'eth', symbol: 'ETH', name: 'Ethereum', cgId: 'ethereum', color: '#627eea' },
];

/* ---------------- State ---------------- */
let state = loadState();
const charts = {};
let editingId = null;
let lastEdited = 'fiat'; // fiat | qty

function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && Array.isArray(s.assets)) {
      return { currency: 'THB', txs: [], prices: {}, priceCur: null, priceTime: null, ...s };
    }
  } catch (e) { /* ignore */ }
  return { currency: 'THB', assets: structuredClone(DEFAULT_ASSETS), txs: [], prices: {}, priceCur: null, priceTime: null };
}
function save() { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const getAsset = (id) => state.assets.find((a) => a.id === id);

/* ---------------- Formatting ---------------- */
const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
function fmt(n, min = 2, max = min) {
  if (n == null || !isFinite(n)) return '-';
  return n.toLocaleString('th-TH', { minimumFractionDigits: min, maximumFractionDigits: max });
}
const sym = () => (state.currency === 'THB' ? '฿' : '$');
function money(n) {
  if (n == null || !isFinite(n)) return '-';
  const a = Math.abs(n);
  const d = a === 0 ? 2 : a < 1 ? 6 : a < 100 ? 4 : 2;
  return (n < 0 ? '-' : '') + sym() + fmt(a, 2, d);
}
const qtyFmt = (n) => (n == null || !isFinite(n) ? '-' : fmt(n, 0, 8));
const pct = (n) => (n == null || !isFinite(n) ? '-' : (n > 0 ? '+' : '') + fmt(n, 2) + '%');
const cls = (n) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');
const signedMoney = (n) => (n > 0 ? '+' : '') + money(n);
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------------- Prices ---------------- */
function getPrice(aid) {
  const a = getAsset(aid);
  if (!a) return null;
  if (a.manualPrice != null && !a.cgId) return a.manualPrice;
  if (state.priceCur !== state.currency) return null;
  return state.prices[aid] ?? null;
}

async function refreshPrices(silent) {
  const list = state.assets.filter((a) => a.cgId);
  if (!list.length) return;
  const btn = $('#btnRefresh');
  btn.disabled = true;
  try {
    const cur = state.currency.toLowerCase();
    const ids = [...new Set(list.map((a) => a.cgId))].join(',');
    const res = await fetch(`${CG}/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=${cur}&include_24hr_change=true`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (state.priceCur !== state.currency) state.prices = {};
    state.change24 = {};
    for (const a of list) {
      const d = data[a.cgId];
      if (d && d[cur] != null) {
        state.prices[a.id] = d[cur];
        state.change24[a.id] = d[cur + '_24h_change'];
      }
    }
    state.priceCur = state.currency;
    state.priceTime = Date.now();
    save();
    renderAll();
    if (!silent) toast('อัปเดตราคาแล้ว');
  } catch (e) {
    console.error(e);
    toast('ดึงราคาไม่สำเร็จ (อาจโดนจำกัดจำนวนครั้ง ลองใหม่ภายหลัง)');
  } finally {
    btn.disabled = false;
    renderPriceStatus();
  }
}

function renderPriceStatus() {
  const el = $('#priceStatus');
  if (!state.priceTime || state.priceCur !== state.currency) { el.textContent = 'ยังไม่มีราคาล่าสุด'; return; }
  el.textContent = 'ราคา ณ ' + new Date(state.priceTime).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
}

/* ---------------- Core calculation (Average cost method) ---------------- */
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.created || 0) - (b.created || 0));

function calcAsset(aid) {
  const txs = state.txs.filter((t) => t.assetId === aid).sort(byDate);
  let qty = 0, cost = 0, realized = 0, invested = 0, buys = 0;
  const rows = [];
  for (const t of txs) {
    const fee = num(t.fee);
    let realizedTx = null;
    if (t.type === 'buy') {
      qty += t.qty;
      cost += t.fiat + fee;
      invested += t.fiat + fee;
      buys++;
    } else {
      const avg = qty > 0 ? cost / qty : 0;
      const q = Math.min(t.qty, qty);
      realizedTx = t.fiat - fee - avg * q;
      realized += realizedTx;
      cost -= avg * q;
      qty -= q;
      if (qty < 1e-12) { qty = 0; cost = 0; }
    }
    rows.push({ t, qty, cost, avg: qty > 0 ? cost / qty : 0, realizedTx });
  }
  const price = getPrice(aid);
  const avg = qty > 0 ? cost / qty : 0;
  const value = price != null ? qty * price : null;
  const pnl = value != null ? value - cost : null;
  return {
    rows, qty, cost, avg, realized, invested, buys, price, value, pnl,
    pnlPct: pnl != null && cost > 0 ? (pnl / cost) * 100 : null,
    diffPct: price != null && avg > 0 ? ((price - avg) / avg) * 100 : null,
  };
}

/* ---------------- Rendering: selects ---------------- */
function fillAssetSelects() {
  const opts = state.assets.map((a) => `<option value="${a.id}">${esc(a.symbol)} — ${esc(a.name)}</option>`).join('');
  for (const id of ['#txAsset', '#dashAsset', '#calcAsset', '#pAsset']) {
    const el = $(id); const v = el.value; el.innerHTML = opts;
    if (getAsset(v)) el.value = v;
  }
  const bt = $('#bAsset'); const bv = bt.value;
  bt.innerHTML = state.assets.filter((a) => a.cgId).map((a) => `<option value="${a.id}">${esc(a.symbol)} — ${esc(a.name)}</option>`).join('');
  if (getAsset(bv)) bt.value = bv;
  const f = $('#txFilter'); const fv = f.value;
  f.innerHTML = '<option value="">ทุกสินทรัพย์</option>' + opts;
  f.value = getAsset(fv) ? fv : '';
  $$('.curLabel').forEach((e) => (e.textContent = state.currency));
}

/* ---------------- Dashboard ---------------- */
function renderDashboard() {
  const stats = state.assets.map((a) => ({ a, s: calcAsset(a.id) }));
  const held = stats.filter((x) => x.s.qty > 0 || x.s.buys > 0);
  const totalCost = held.reduce((t, x) => t + x.s.cost, 0);
  const priced = held.filter((x) => x.s.value != null);
  const totalValue = priced.reduce((t, x) => t + x.s.value, 0);
  const pricedCost = priced.reduce((t, x) => t + x.s.cost, 0);
  const pnl = totalValue - pricedCost;
  const realized = held.reduce((t, x) => t + x.s.realized, 0);
  const totalBuys = held.reduce((t, x) => t + x.s.buys, 0);

  $('#summaryCards').innerHTML = `
    <div class="card"><div class="label">ต้นทุนที่ถืออยู่</div><div class="value">${money(totalCost)}</div><div class="sub">${totalBuys} ไม้ที่ซื้อ</div></div>
    <div class="card"><div class="label">มูลค่าปัจจุบัน</div><div class="value">${priced.length ? money(totalValue) : '-'}</div><div class="sub">${priced.length < held.length ? 'บางเหรียญยังไม่มีราคา' : 'ตามราคาตลาด'}</div></div>
    <div class="card"><div class="label">กำไร/ขาดทุน (ยังไม่ขาย)</div><div class="value ${cls(pnl)}">${priced.length ? signedMoney(pnl) : '-'}</div><div class="sub ${cls(pnl)}">${pricedCost > 0 ? pct((pnl / pricedCost) * 100) : ''}</div></div>
    <div class="card"><div class="label">กำไรที่ขายแล้ว (Realized)</div><div class="value ${cls(realized)}">${signedMoney(realized)}</div><div class="sub">คิดแบบต้นทุนเฉลี่ย</div></div>`;

  // asset cards
  const wrap = $('#assetCards');
  if (!state.assets.length) { wrap.innerHTML = '<div class="empty">ไม่มีสินทรัพย์ เพิ่มได้ที่แท็บตั้งค่า</div>'; }
  else {
    wrap.innerHTML = stats.map(({ a, s }) => {
      const ch = state.change24?.[a.id];
      const priceHtml = a.cgId
        ? `<b>${money(s.price)}</b> ${ch != null && state.priceCur === state.currency ? `<small class="${cls(ch)}">${pct(ch)} 24ชม.</small>` : ''}`
        : `<span class="manual-price"><input type="number" step="any" data-manual="${a.id}" value="${a.manualPrice ?? ''}" placeholder="กรอกราคา"></span>`;
      let tip = '';
      if (s.qty > 0 && s.diffPct != null) {
        if (s.diffPct < 0) tip = `<div class="tip good">📉 ราคาต่ำกว่าต้นทุนเฉลี่ย ${fmt(-s.diffPct)}% — ไม้ถัดไปจะช่วย <b>ดึงต้นทุนลง</b> (ลองคำนวณในแท็บ “คำนวณไม้ถัดไป”)</div>`;
        else if (s.diffPct > 30) tip = `<div class="tip warn">🚀 ราคาสูงกว่าต้นทุน ${fmt(s.diffPct)}% — ไม้ใหม่จะดันต้นทุนขึ้น พิจารณา DCA ตามแผนต่อ หรือทยอยขายทำกำไรบางส่วน</div>`;
        else tip = `<div class="tip">📈 ราคาสูงกว่าต้นทุน ${fmt(s.diffPct)}% — DCA ตามแผนต่อได้</div>`;
      } else if (s.buys === 0) tip = `<div class="tip">ยังไม่มีไม้ — เริ่มบันทึกในแท็บ “บันทึกไม้”</div>`;
      const sats = a.symbol === 'BTC' && s.qty > 0 ? `<small>${fmt(s.qty * 1e8, 0)} sats</small>` : '';
      return `<div class="asset-card" style="--c:${a.color}">
        <div class="top"><span class="sym">${esc(a.symbol)} <small class="muted">${esc(a.name)}</small></span><span>${priceHtml}</span></div>
        <div class="grid">
          <div><small>ถืออยู่</small><b>${qtyFmt(s.qty)}</b> ${sats}</div>
          <div><small>ต้นทุนเฉลี่ย</small><b>${s.qty > 0 ? money(s.avg) : '-'}</b></div>
          <div><small>ต้นทุนรวม</small><b>${money(s.cost)}</b></div>
          <div><small>มูลค่า</small><b>${money(s.value)}</b></div>
          <div><small>กำไร/ขาดทุน</small><b class="${cls(s.pnl)}">${s.pnl != null && s.qty > 0 ? signedMoney(s.pnl) + ' (' + pct(s.pnlPct) + ')' : '-'}</b></div>
          <div><small>จำนวนไม้</small><b>${s.buys}</b></div>
        </div>${tip}</div>`;
    }).join('');
  }

  // allocation chart
  const alloc = priced.filter((x) => x.s.value > 0);
  $('#allocEmpty').classList.toggle('hidden', alloc.length > 0);
  $('#chartAlloc').classList.toggle('hidden', alloc.length === 0);
  drawChart('alloc', '#chartAlloc', {
    type: 'doughnut',
    data: {
      labels: alloc.map((x) => x.a.symbol),
      datasets: [{ data: alloc.map((x) => x.s.value), backgroundColor: alloc.map((x) => x.a.color), borderColor: '#151c2b', borderWidth: 3 }],
    },
    options: {
      plugins: {
        legend: { position: 'right' },
        tooltip: { callbacks: { label: (c) => `${c.label}: ${money(c.raw)} (${fmt((c.raw / totalValue) * 100)}%)` } },
      },
    },
  });

  renderHistoryChart();
}

function renderHistoryChart() {
  const aid = $('#dashAsset').value;
  const a = getAsset(aid);
  const s = a ? calcAsset(aid) : null;
  const has = s && s.rows.length > 0;
  $('#historyEmpty').classList.toggle('hidden', has);
  $('#chartHistory').classList.toggle('hidden', !has);
  if (!has) { drawChart('history', '#chartHistory', null); return; }
  const labels = s.rows.map((r) => r.t.date);
  const datasets = [
    { type: 'line', label: 'ต้นทุนเฉลี่ย', data: s.rows.map((r) => r.avg || null), borderColor: '#ffb547', backgroundColor: '#ffb547', stepped: true, pointRadius: 0, borderWidth: 2 },
    { type: 'line', showLine: false, label: 'ราคาซื้อแต่ละไม้', data: s.rows.map((r) => (r.t.type === 'buy' ? r.t.price : null)), backgroundColor: '#22c55e', borderColor: '#22c55e', pointRadius: 5 },
    { type: 'line', showLine: false, label: 'ราคาขาย', data: s.rows.map((r) => (r.t.type === 'sell' ? r.t.price : null)), backgroundColor: '#ef4444', borderColor: '#ef4444', pointRadius: 5 },
  ];
  if (s.price != null) datasets.push({ type: 'line', label: 'ราคาปัจจุบัน', data: labels.map(() => s.price), borderColor: '#3b82f6', borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 });
  if (!s.rows.some((r) => r.t.type === 'sell')) datasets.splice(2, 1);
  drawChart('history', '#chartHistory', {
    data: { labels, datasets },
    options: { scales: { y: { ticks: { callback: (v) => money(v) } } }, plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${money(c.raw)}` } } } },
  });
}

/* ---------------- Charts helper ---------------- */
function drawChart(key, sel, cfg) {
  if (charts[key]) { charts[key].destroy(); charts[key] = null; }
  if (!cfg || typeof Chart === 'undefined') return;
  cfg.type = cfg.type || 'line';
  cfg.options = cfg.options || {};
  cfg.options.responsive = true;
  cfg.options.maintainAspectRatio = false;
  cfg.options.interaction = cfg.options.interaction || { mode: 'index', intersect: false };
  charts[key] = new Chart($(sel), cfg);
}
if (typeof Chart !== 'undefined') {
  Chart.defaults.color = '#8b97ad';
  Chart.defaults.borderColor = '#263046';
  Chart.defaults.font.family = '"IBM Plex Sans Thai", system-ui, sans-serif';
}

/* ---------------- Transactions ---------------- */
function renderTxTable() {
  const filter = $('#txFilter').value;
  const all = [];
  for (const a of state.assets) {
    if (filter && a.id !== filter) continue;
    const s = calcAsset(a.id);
    s.rows.forEach((r, i) => all.push({ ...r, a, idx: i + 1, price: s.price }));
  }
  all.sort((x, y) => -byDate(x.t, y.t));
  $('#txEmpty').classList.toggle('hidden', all.length > 0);
  $('#txTable tbody').innerHTML = all.map((r) => {
    const t = r.t;
    let pl = '-';
    if (t.type === 'buy' && r.price != null) {
      const v = t.qty * r.price - t.fiat - num(t.fee);
      const p = ((r.price - t.price) / t.price) * 100;
      pl = `<span class="${cls(v)}">${signedMoney(v)} (${pct(p)})</span>`;
    } else if (t.type === 'sell' && r.realizedTx != null) {
      pl = `<span class="${cls(r.realizedTx)}">${signedMoney(r.realizedTx)} <small>ขายแล้ว</small></span>`;
    }
    return `<tr>
      <td class="muted">${r.idx}</td><td>${t.date}</td>
      <td><span class="badge ${t.type}">${t.type === 'buy' ? 'ซื้อ' : 'ขาย'}</span></td>
      <td><span class="dot" style="background:${r.a.color}"></span>${esc(r.a.symbol)}${t.note ? ` <small class="muted" title="${esc(t.note)}">📝</small>` : ''}</td>
      <td class="r">${money(t.fiat)}</td><td class="r">${money(t.price)}</td><td class="r">${qtyFmt(t.qty)}</td>
      <td class="r">${num(t.fee) ? money(num(t.fee)) : '-'}</td>
      <td class="r"><b>${r.qty > 0 ? money(r.avg) : '-'}</b></td><td class="r">${qtyFmt(r.qty)}</td>
      <td class="r">${pl}</td>
      <td class="r"><button class="btn sm ghost" data-edit="${t.id}">แก้</button> <button class="btn sm danger" data-del="${t.id}">ลบ</button></td>
    </tr>`;
  }).join('');
}

function txAutoCalc() {
  const fiat = num($('#txFiat').value), price = num($('#txPrice').value), qty = num($('#txQty').value);
  if (price > 0) {
    if (lastEdited === 'fiat' && fiat > 0) $('#txQty').value = +(fiat / price).toFixed(10);
    else if (lastEdited === 'qty' && qty > 0) $('#txFiat').value = +(qty * price).toFixed(2);
  } else if (fiat > 0 && qty > 0 && lastEdited !== 'price') {
    $('#txPrice').value = +(fiat / qty).toFixed(8);
  }
  updateTxHint();
}
function updateTxHint() {
  const aid = $('#txAsset').value; const s = calcAsset(aid);
  const fiat = num($('#txFiat').value), price = num($('#txPrice').value), qty = num($('#txQty').value), fee = num($('#txFee').value);
  const hint = $('#txHint');
  if ($('#txType').value !== 'buy' || !(qty > 0) || editingId) { hint.textContent = ''; return; }
  const newAvg = (s.cost + fiat + fee) / (s.qty + qty);
  const ch = s.avg > 0 ? ((newAvg - s.avg) / s.avg) * 100 : null;
  hint.innerHTML = `หลังไม้นี้ ต้นทุนเฉลี่ย ≈ <b>${money(newAvg)}</b> ${ch != null ? `<span class="${cls(-ch)}">(${pct(ch)})</span>` : ''}${price > 0 ? '' : ''}`;
}

function resetTxForm() {
  editingId = null;
  $('#txForm').reset();
  $('#txDate').value = today();
  $('#txFee').value = 0;
  $('#txFormTitle').textContent = 'บันทึกไม้ใหม่';
  $('#btnSaveTx').textContent = '+ บันทึกไม้';
  $('#btnCancelEdit').classList.add('hidden');
  $('#txHint').textContent = '';
  lastEdited = 'fiat';
  const p = getPrice($('#txAsset').value);
  $('#txPrice').placeholder = p ? 'ปัจจุบัน ' + fmt(p, 0, 6) : 'ราคาตอนซื้อ';
}

function onTxSubmit(e) {
  e.preventDefault();
  const fiat = num($('#txFiat').value), price = num($('#txPrice').value);
  let qty = num($('#txQty').value);
  if (!(qty > 0) && fiat > 0 && price > 0) qty = fiat / price;
  if (!(qty > 0) || !(fiat > 0)) { toast('กรอกจำนวนเงิน และราคาหรือจำนวนเหรียญให้ครบ'); return; }
  const tx = {
    id: editingId || uid(),
    assetId: $('#txAsset').value,
    type: $('#txType').value,
    date: $('#txDate').value || today(),
    fiat, qty, price: price > 0 ? price : fiat / qty,
    fee: num($('#txFee').value),
    note: $('#txNote').value.trim(),
    created: Date.now(),
  };
  if (tx.type === 'sell') {
    const s = calcAsset(tx.assetId);
    const owned = s.qty + (editingId ? (state.txs.find((t) => t.id === editingId)?.type === 'sell' ? state.txs.find((t) => t.id === editingId).qty : 0) : 0);
    if (tx.qty > owned + 1e-12 && !confirm('จำนวนที่ขายมากกว่าที่ถืออยู่ ต้องการบันทึกต่อหรือไม่?')) return;
  }
  if (editingId) {
    const i = state.txs.findIndex((t) => t.id === editingId);
    tx.created = state.txs[i].created;
    state.txs[i] = tx;
    toast('แก้ไขรายการแล้ว');
  } else {
    state.txs.push(tx);
    toast('บันทึกไม้แล้ว ✔');
  }
  save();
  const keepAsset = tx.assetId;
  resetTxForm();
  $('#txAsset').value = keepAsset;
  renderAll();
}

function editTx(id) {
  const t = state.txs.find((x) => x.id === id);
  if (!t) return;
  editingId = id;
  $('#txAsset').value = t.assetId; $('#txType').value = t.type; $('#txDate').value = t.date;
  $('#txFiat').value = t.fiat; $('#txPrice').value = t.price; $('#txQty').value = t.qty;
  $('#txFee').value = t.fee || 0; $('#txNote').value = t.note || '';
  $('#txFormTitle').textContent = 'แก้ไขรายการ';
  $('#btnSaveTx').textContent = '💾 บันทึกการแก้ไข';
  $('#btnCancelEdit').classList.remove('hidden');
  $('#txHint').textContent = '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------------- Calculators ---------------- */
function loadCalcFromPortfolio() {
  const s = calcAsset($('#calcAsset').value);
  $('#cQty').value = s.qty ? +s.qty.toFixed(10) : 0;
  $('#cCost').value = s.cost ? +s.cost.toFixed(2) : 0;
  const p = s.price ?? '';
  $('#cMarket').value = p;
  $('#nPrice').value = p;
  $('#tPrice').value = p;
  if (s.avg && p) $('#tTarget').value = +((s.avg + Math.min(p, s.avg)) / 2).toPrecision(6);
  if (p) { $('#lHigh').value = p; $('#lLow').value = +(p * 0.7).toPrecision(6); }
  renderCalc();
}

function renderCalc() {
  const Q = num($('#cQty').value), C = num($('#cCost').value);
  const avg = Q > 0 ? C / Q : 0;
  $('#cAvg').value = Q > 0 ? money(avg) : '-';

  // 1) next buy
  const nf = num($('#nFiat').value), np = num($('#nPrice').value);
  if (nf > 0 && np > 0) {
    const q = nf / np, newAvg = (C + nf) / (Q + q);
    const ch = avg > 0 ? ((newAvg - avg) / avg) * 100 : null;
    $('#nResult').innerHTML = `
      <div>ได้เหรียญ <b>${qtyFmt(q)}</b></div>
      <div>ต้นทุนเฉลี่ยใหม่ <span class="big">${money(newAvg)}</span> ${ch != null ? `<span class="${cls(-ch)}">(${pct(ch)})</span>` : ''}</div>
      <div class="muted small">ถือรวม ${qtyFmt(Q + q)} · ต้นทุนรวม ${money(C + nf)}</div>`;
  } else $('#nResult').innerHTML = '<span class="muted">กรอกจำนวนเงินและราคา</span>';

  // 2) target average:  X = (T·Q − C) / (1 − T/P)
  const T = num($('#tTarget').value), P = num($('#tPrice').value);
  const out = $('#tResult');
  if (!(Q > 0)) out.innerHTML = '<span class="muted">ต้องมีเหรียญที่ถืออยู่ก่อน</span>';
  else if (!(T > 0 && P > 0)) out.innerHTML = '<span class="muted">กรอกต้นทุนเป้าหมายและราคาซื้อ</span>';
  else if (Math.abs(T - avg) < 1e-9) out.innerHTML = 'ต้นทุนเฉลี่ยตอนนี้เท่ากับเป้าหมายแล้ว 🎉';
  else if (!((P < T && T < avg) || (P > T && T > avg))) {
    out.innerHTML = T < avg
      ? `<span class="neg">เป็นไปไม่ได้</span> — ต้องซื้อที่ราคา <b>ต่ำกว่า</b> ${money(T)} จึงจะดึงต้นทุนลงไปถึงเป้าได้`
      : `<span class="neg">เป็นไปไม่ได้</span> — ต้องซื้อที่ราคา <b>สูงกว่า</b> ${money(T)}`;
  } else {
    const X = (T * Q - C) / (1 - T / P);
    out.innerHTML = `
      <div>ต้องลงเงินเพิ่ม <span class="big">${money(X)}</span></div>
      <div>ได้เหรียญ <b>${qtyFmt(X / P)}</b> ที่ราคา ${money(P)}</div>
      <div class="muted small">เงินลงรวมจะเป็น ${money(C + X)} (เพิ่ม ${fmt((X / C) * 100)}% จากเดิม)</div>`;
  }

  renderLadder(Q, C);
}

function renderLadder(Q, C) {
  const budget = num($('#lBudget').value), hi = num($('#lHigh').value), lo = num($('#lLow').value);
  const n = Math.max(1, Math.min(50, Math.round(num($('#lCount').value) || 1)));
  const tbody = $('#ladderTable tbody');
  if (!(budget > 0 && hi > 0 && lo > 0) || lo > hi) { tbody.innerHTML = `<tr><td colspan="6" class="muted">กรอกงบ ราคาเริ่ม และราคาต่ำสุด (ต่ำสุด ≤ เริ่ม)</td></tr>`; return; }
  const w = $('#lWeight').value;
  const weights = Array.from({ length: n }, (_, i) => (w === 'equal' ? 1 : w === 'linear' ? i + 1 : Math.pow(1.5, i)));
  const wsum = weights.reduce((a, b) => a + b, 0);
  const inc = $('#lIncludeHold').checked;
  let q = inc ? Q : 0, c = inc ? C : 0;
  let rows = '';
  for (let i = 0; i < n; i++) {
    const price = n === 1 ? hi : hi - ((hi - lo) * i) / (n - 1);
    const amt = (budget * weights[i]) / wsum;
    const qq = amt / price;
    q += qq; c += amt;
    rows += `<tr><td>${i + 1}</td><td class="r">${money(price)}</td><td class="r ${cls(price - hi)}">${pct(((price - hi) / hi) * 100)}</td>
      <td class="r">${money(amt)}</td><td class="r">${qtyFmt(qq)}</td><td class="r"><b>${money(c / q)}</b></td></tr>`;
  }
  tbody.innerHTML = rows;
}

/* ---------------- Planner ---------------- */
function buildPrices(n) {
  const start = num($('#pStart').value);
  const sc = $('#pScenario').value;
  if (sc === 'custom') {
    const arr = $('#pCustom').value.split(/[,\s]+/).map(num).filter((x) => x > 0);
    return arr;
  }
  if (!(start > 0)) return [];
  if (sc === 'flat') return Array(n).fill(start);
  const end = num($('#pEnd').value) || start;
  const geo = (a, b, k, m) => (m <= 0 ? a : a * Math.pow(b / a, k / m));
  if (sc === 'linear') return Array.from({ length: n }, (_, i) => geo(start, end, i, n - 1));
  const low = num($('#pLow').value) || start * 0.6;
  const mid = Math.floor((n - 1) / 2);
  return Array.from({ length: n }, (_, i) => (i <= mid ? geo(start, low, i, mid) : geo(low, end, i - mid, n - 1 - mid)));
}

function renderPlanner() {
  const aid = $('#pAsset').value;
  const s = calcAsset(aid);
  const amount = num($('#pAmount').value);
  const freq = +$('#pFreq').value;
  const periods = Math.max(1, Math.min(1000, Math.round(num($('#pPeriods').value) || 1)));
  const prices = buildPrices(periods);
  const smart = $('#pSmart').checked, mult = Math.max(1, num($('#pMult').value) || 1);
  const inc = $('#pIncludeHold').checked;
  let q = inc ? s.qty : 0, c = inc ? s.cost : 0, invested = 0;
  const rows = [];
  const startDate = new Date();
  prices.forEach((p, i) => {
    const avgNow = q > 0 ? c / q : Infinity;
    const amt = smart && p < avgNow ? amount * mult : amount;
    const qq = amt / p;
    q += qq; c += amt; invested += amt;
    const d = new Date(startDate.getTime() + i * freq * DAY);
    rows.push({ i: i + 1, d, p, amt, qq, q, c, avg: c / q, value: q * p });
  });

  const last = rows[rows.length - 1];
  $('#planSummary').innerHTML = last ? `
    <div class="card"><div class="label">เงินลงใหม่ทั้งหมด</div><div class="value">${money(invested)}</div><div class="sub">${rows.length} งวด</div></div>
    <div class="card"><div class="label">เหรียญที่จะมี</div><div class="value">${qtyFmt(last.q)}</div><div class="sub">${inc ? 'รวมที่ถืออยู่' : 'จากแผนนี้'}</div></div>
    <div class="card"><div class="label">ต้นทุนเฉลี่ยปลายแผน</div><div class="value">${money(last.avg)}</div><div class="sub">ราคาปลาย ${money(last.p)}</div></div>
    <div class="card"><div class="label">มูลค่า / กำไร ณ ปลายแผน</div><div class="value ${cls(last.value - last.c)}">${money(last.value)}</div><div class="sub ${cls(last.value - last.c)}">${signedMoney(last.value - last.c)} (${pct(((last.value - last.c) / last.c) * 100)})</div></div>`
    : '<div class="card"><div class="label">กรอกราคาเริ่มต้นเพื่อดูผลจำลอง</div></div>';

  $('#planTable tbody').innerHTML = rows.map((r) => `<tr>
    <td>${r.i}</td><td>${r.d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' })}</td>
    <td class="r">${money(r.p)}</td><td class="r">${money(r.amt)}${r.amt > amount ? ' ⚡' : ''}</td><td class="r">${qtyFmt(r.qq)}</td>
    <td class="r">${qtyFmt(r.q)}</td><td class="r">${money(r.c)}</td><td class="r"><b>${money(r.avg)}</b></td>
    <td class="r">${money(r.value)}</td><td class="r ${cls(r.value - r.c)}">${signedMoney(r.value - r.c)}</td></tr>`).join('');

  drawChart('plan', '#chartPlan', rows.length ? {
    data: {
      labels: rows.map((r) => 'งวด ' + r.i),
      datasets: [
        { type: 'line', label: 'ราคา', data: rows.map((r) => r.p), borderColor: '#3b82f6', pointRadius: 2, yAxisID: 'y' },
        { type: 'line', label: 'ต้นทุนเฉลี่ย', data: rows.map((r) => r.avg), borderColor: '#ffb547', pointRadius: 0, borderWidth: 2.5, yAxisID: 'y' },
        { type: 'bar', label: 'มูลค่าพอร์ต', data: rows.map((r) => r.value), backgroundColor: 'rgba(34,197,94,.25)', yAxisID: 'y2' },
        { type: 'bar', label: 'เงินลงสะสม', data: rows.map((r) => r.c), backgroundColor: 'rgba(139,151,173,.25)', yAxisID: 'y2' },
      ],
    },
    options: {
      scales: {
        y: { position: 'left', title: { display: true, text: 'ราคา' }, ticks: { callback: (v) => money(v) } },
        y2: { position: 'right', grid: { display: false }, title: { display: true, text: 'มูลค่า' }, ticks: { callback: (v) => money(v) } },
      },
      plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${money(c.raw)}` } } },
    },
  } : null);
}

function syncPlannerFields() {
  const sc = $('#pScenario').value;
  $('#pEndWrap').classList.toggle('hidden', sc === 'flat' || sc === 'custom');
  $('#pLowWrap').classList.toggle('hidden', sc !== 'v');
  $('#pCustomWrap').classList.toggle('hidden', sc !== 'custom');
  $('#pMultWrap').classList.toggle('hidden', !$('#pSmart').checked);
}
function loadPlannerPrice() {
  const p = getPrice($('#pAsset').value);
  if (p) {
    $('#pStart').value = p;
    $('#pEnd').value = +(p * 1.2).toPrecision(6);
    $('#pLow').value = +(p * 0.7).toPrecision(6);
  }
  renderPlanner();
}

/* ---------------- Backtest ---------------- */
async function runBacktest() {
  const a = getAsset($('#bAsset').value);
  if (!a || !a.cgId) { toast('เลือกสินทรัพย์ที่มีใน CoinGecko'); return; }
  const days = +$('#bDays').value, freq = +$('#bFreq').value, amount = num($('#bAmount').value);
  const mult = Math.max(1, num($('#bMult').value) || 1);
  if (!(amount > 0)) { toast('กรอกเงินลงต่องวด'); return; }
  const btn = $('#btnBacktest');
  btn.disabled = true;
  $('#btStatus').textContent = 'กำลังดึงข้อมูลราคาย้อนหลัง...';
  try {
    const cur = state.currency.toLowerCase();
    const res = await fetch(`${CG}/coins/${encodeURIComponent(a.cgId)}/market_chart?vs_currency=${cur}&days=${days}&interval=daily`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    // one price per day
    const map = new Map();
    for (const [ts, p] of data.prices) map.set(new Date(ts).toISOString().slice(0, 10), p);
    const series = [...map.entries()].map(([d, p]) => ({ d, p }));
    if (series.length < 2) throw new Error('ข้อมูลไม่พอ');
    const nowP = series[series.length - 1].p;

    const sim = (smart) => {
      let q = 0, c = 0; const curve = [];
      series.forEach((pt, i) => {
        if (i % freq === 0) {
          const avg = q > 0 ? c / q : Infinity;
          const amt = smart && pt.p < avg ? amount * mult : amount;
          q += amt / pt.p; c += amt;
        }
        curve.push({ v: q * pt.p, c });
      });
      return { q, c, avg: c / q, value: q * nowP, curve };
    };
    const dca = sim(false), smart = sim(true);
    const lumpQ = dca.c / series[0].p;
    const lump = { q: lumpQ, c: dca.c, avg: series[0].p, value: lumpQ * nowP, curve: series.map((pt) => ({ v: lumpQ * pt.p, c: dca.c })) };

    const card = (title, r, best, extra = '') => {
      const pnl = r.value - r.c;
      return `<div class="card ${best ? 'best' : ''}"><h3>${title} ${best ? '🏆' : ''}</h3>
        <div class="kv"><span>เงินลงทั้งหมด</span><b>${money(r.c)}</b></div>
        <div class="kv"><span>เหรียญที่ได้</span><b>${qtyFmt(r.q)}</b></div>
        <div class="kv"><span>ต้นทุนเฉลี่ย</span><b>${money(r.avg)}</b></div>
        <div class="kv"><span>มูลค่าวันนี้</span><b>${money(r.value)}</b></div>
        <div class="kv"><span>กำไร/ขาดทุน</span><b class="${cls(pnl)}">${signedMoney(pnl)} (${pct((pnl / r.c) * 100)})</b></div>${extra}</div>`;
    };
    const rets = [dca, smart, lump].map((r) => (r.value - r.c) / r.c);
    const best = rets.indexOf(Math.max(...rets));
    $('#btCards').innerHTML =
      card('DCA ปกติ', dca, best === 0) +
      card(`Smart DCA (×${mult} เมื่อต่ำกว่าต้นทุน)`, smart, best === 1) +
      card('ซื้อก้อนเดียววันแรก', lump, best === 2, `<div class="kv"><span>ราคาวันแรก → วันนี้</span><b>${money(series[0].p)} → ${money(nowP)}</b></div>`);
    $('#btStatus').textContent = `${a.symbol} ย้อนหลัง ${series.length} วัน (${series[0].d} ถึง ${series[series.length - 1].d})`;
    $('#btChartPanel').classList.remove('hidden');
    drawChart('bt', '#chartBacktest', {
      data: {
        labels: series.map((s) => s.d),
        datasets: [
          { type: 'line', label: 'มูลค่า DCA ปกติ', data: dca.curve.map((x) => x.v), borderColor: '#ffb547', pointRadius: 0, borderWidth: 2 },
          { type: 'line', label: 'มูลค่า Smart DCA', data: smart.curve.map((x) => x.v), borderColor: '#22c55e', pointRadius: 0, borderWidth: 2 },
          { type: 'line', label: 'มูลค่า Lump Sum', data: lump.curve.map((x) => x.v), borderColor: '#3b82f6', pointRadius: 0, borderWidth: 1.5 },
          { type: 'line', label: 'เงินลงสะสม (DCA ปกติ)', data: dca.curve.map((x) => x.c), borderColor: '#8b97ad', borderDash: [5, 4], pointRadius: 0, borderWidth: 1.5, stepped: true },
        ],
      },
      options: {
        scales: { y: { ticks: { callback: (v) => money(v) } }, x: { ticks: { maxTicksLimit: 10 } } },
        plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${money(c.raw)}` } } },
      },
    });
  } catch (e) {
    console.error(e);
    $('#btStatus').textContent = 'ดึงข้อมูลไม่สำเร็จ: ' + e.message + ' (CoinGecko อาจจำกัดจำนวนครั้ง รอสักครู่แล้วลองใหม่)';
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- Settings ---------------- */
function renderAssetList() {
  $('#assetList').innerHTML = state.assets.map((a) => {
    const n = state.txs.filter((t) => t.assetId === a.id).length;
    return `<div class="asset-row">
      <input type="color" value="${a.color}" data-color="${a.id}" title="เปลี่ยนสี" />
      <div class="name"><b>${esc(a.symbol)}</b> <span class="muted">${esc(a.name)}</span><br><small class="muted">${a.cgId ? 'CoinGecko: ' + esc(a.cgId) : 'กรอกราคาเอง'} · ${n} รายการ</small></div>
      <button class="btn sm danger" data-rmasset="${a.id}">ลบ</button></div>`;
  }).join('') || '<div class="empty">ไม่มีสินทรัพย์</div>';
}

const PALETTE = ['#14f195', '#e84142', '#23292f', '#c2a633', '#0033ad', '#8247e5', '#26a17b', '#f0b90b', '#ff007a', '#00d1ff'];
function addAsset(a) {
  if (state.assets.some((x) => (a.cgId && x.cgId === a.cgId) || x.symbol === a.symbol)) { toast(a.symbol + ' มีอยู่แล้ว'); return; }
  state.assets.push({ id: uid(), color: PALETTE[state.assets.length % PALETTE.length], ...a });
  save();
  renderAll();
  toast('เพิ่ม ' + a.symbol + ' แล้ว');
  if (a.cgId) refreshPrices(true);
}

async function searchCoin() {
  const q = $('#searchCoin').value.trim();
  if (!q) return;
  const box = $('#searchResults');
  box.innerHTML = '<span class="muted">กำลังค้นหา...</span>';
  try {
    const res = await fetch(`${CG}/search?query=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const coins = (data.coins || []).slice(0, 12);
    box.innerHTML = coins.map((c) => `<div class="asset-row">
      <img src="${esc(c.thumb)}" alt="" />
      <div class="name"><b>${esc(c.symbol)}</b> <span class="muted">${esc(c.name)}</span> ${c.market_cap_rank ? `<small class="muted">#${c.market_cap_rank}</small>` : ''}</div>
      <button class="btn sm" data-addcg="${esc(c.id)}" data-sym="${esc(c.symbol)}" data-name="${esc(c.name)}">+ เพิ่ม</button></div>`).join('') || '<span class="muted">ไม่พบ</span>';
  } catch (e) {
    box.innerHTML = '<span class="neg">ค้นหาไม่สำเร็จ ลองใหม่ภายหลัง</span>';
  }
}

function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportCsv() {
  const head = ['date', 'type', 'symbol', 'fiat', 'price', 'qty', 'fee', 'note', 'currency'];
  const lines = [head.join(',')];
  for (const t of [...state.txs].sort(byDate)) {
    const a = getAsset(t.assetId);
    lines.push([t.date, t.type, a?.symbol || '', t.fiat, t.price, t.qty, t.fee || 0, `"${(t.note || '').replace(/"/g, '""')}"`, state.currency].join(','));
  }
  download(`dca-${today()}.csv`, '\uFEFF' + lines.join('\n'), 'text/csv;charset=utf-8');
}
function parseCsvLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}
function importFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const text = String(reader.result).replace(/^\uFEFF/, '');
      if (file.name.toLowerCase().endsWith('.json')) {
        const s = JSON.parse(text);
        if (!Array.isArray(s.assets) || !Array.isArray(s.txs)) throw new Error('รูปแบบไฟล์ไม่ถูกต้อง');
        if (!confirm(`นำเข้าจะ “แทนที่” ข้อมูลปัจจุบัน (${s.txs.length} รายการ) ยืนยัน?`)) return;
        state = { currency: 'THB', prices: {}, priceCur: null, ...s };
      } else {
        const lines = text.split(/\r?\n/).filter((l) => l.trim());
        const head = parseCsvLine(lines.shift()).map((h) => h.trim().toLowerCase());
        const idx = (k) => head.indexOf(k);
        let n = 0;
        for (const l of lines) {
          const c = parseCsvLine(l);
          const symbol = (c[idx('symbol')] || '').trim().toUpperCase();
          if (!symbol) continue;
          let a = state.assets.find((x) => x.symbol.toUpperCase() === symbol);
          if (!a) { a = { id: uid(), symbol, name: symbol, cgId: null, color: PALETTE[state.assets.length % PALETTE.length] }; state.assets.push(a); }
          const fiat = num(c[idx('fiat')]), qty = num(c[idx('qty')]);
          if (!(fiat > 0 && qty > 0)) continue;
          state.txs.push({
            id: uid(), assetId: a.id, type: (c[idx('type')] || 'buy').trim() === 'sell' ? 'sell' : 'buy',
            date: (c[idx('date')] || today()).trim(), fiat, qty, price: num(c[idx('price')]) || fiat / qty,
            fee: num(c[idx('fee')]), note: idx('note') >= 0 ? c[idx('note')] : '', created: Date.now() + n,
          });
          n++;
        }
        toast(`นำเข้า ${n} รายการ (เพิ่มต่อจากเดิม)`);
      }
      save();
      renderAll();
      refreshPrices(true);
    } catch (e) {
      alert('นำเข้าไม่สำเร็จ: ' + e.message);
    }
  };
  reader.readAsText(file);
}

/* ---------------- Render all ---------------- */
function renderAll() {
  fillAssetSelects();
  renderPriceStatus();
  renderDashboard();
  renderTxTable();
  renderAssetList();
  $('#sCurrency').value = state.currency;
  if ($('#tab-calc').classList.contains('active')) renderCalc();
  if ($('#tab-planner').classList.contains('active')) renderPlanner();
}

/* ---------------- Events ---------------- */
function bind() {
  // tabs
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    $$('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
    if (b.dataset.tab === 'calc') loadCalcFromPortfolio();
    if (b.dataset.tab === 'planner') { if (!num($('#pStart').value)) loadPlannerPrice(); else renderPlanner(); }
    if (b.dataset.tab === 'dashboard') renderDashboard();
    localStorage.setItem(STORE_KEY + '-tab', b.dataset.tab);
  });

  $('#btnRefresh').addEventListener('click', () => refreshPrices());
  $('#dashAsset').addEventListener('change', renderHistoryChart);

  // manual price on dashboard
  $('#assetCards').addEventListener('change', (e) => {
    const id = e.target.dataset.manual;
    if (!id) return;
    const a = getAsset(id);
    a.manualPrice = num(e.target.value) || null;
    save();
    renderAll();
  });

  // tx form
  $('#txFiat').addEventListener('input', () => { lastEdited = 'fiat'; txAutoCalc(); });
  $('#txQty').addEventListener('input', () => { lastEdited = 'qty'; txAutoCalc(); });
  $('#txPrice').addEventListener('input', () => { txAutoCalc(); });
  ['#txFee', '#txType'].forEach((s) => $(s).addEventListener('input', updateTxHint));
  $('#txAsset').addEventListener('change', () => {
    const p = getPrice($('#txAsset').value);
    $('#txPrice').placeholder = p ? 'ปัจจุบัน ' + fmt(p, 0, 6) : 'ราคาตอนซื้อ';
    updateTxHint();
  });
  $('#btnUseNow').addEventListener('click', () => {
    const p = getPrice($('#txAsset').value);
    if (!p) { toast('ยังไม่มีราคาปัจจุบัน กด “อัปเดตราคา” ก่อน'); return; }
    $('#txPrice').value = p;
    $('#txDate').value = today();
    txAutoCalc();
  });
  $('#txForm').addEventListener('submit', onTxSubmit);
  $('#btnCancelEdit').addEventListener('click', resetTxForm);
  $('#txFilter').addEventListener('change', renderTxTable);
  $('#txTable').addEventListener('click', (e) => {
    const ed = e.target.dataset.edit, del = e.target.dataset.del;
    if (ed) editTx(ed);
    if (del && confirm('ลบรายการนี้?')) {
      state.txs = state.txs.filter((t) => t.id !== del);
      if (editingId === del) resetTxForm();
      save(); renderAll(); toast('ลบแล้ว');
    }
  });

  // calculators
  $('#calcAsset').addEventListener('change', loadCalcFromPortfolio);
  ['#cQty', '#cCost', '#cMarket', '#nFiat', '#nPrice', '#tTarget', '#tPrice', '#lBudget', '#lHigh', '#lLow', '#lCount', '#lWeight', '#lIncludeHold']
    .forEach((s) => $(s).addEventListener('input', renderCalc));

  // planner
  $('#pAsset').addEventListener('change', loadPlannerPrice);
  ['#pAmount', '#pFreq', '#pPeriods', '#pStart', '#pEnd', '#pLow', '#pCustom', '#pScenario', '#pIncludeHold', '#pSmart', '#pMult']
    .forEach((s) => $(s).addEventListener('input', () => { syncPlannerFields(); renderPlanner(); }));

  // backtest
  $('#btnBacktest').addEventListener('click', runBacktest);

  // settings
  $('#sCurrency').addEventListener('change', (e) => {
    if (state.txs.length && !confirm('เปลี่ยนสกุลเงินหลัก? ตัวเลขรายการเดิมจะไม่ถูกแปลงค่า')) { e.target.value = state.currency; return; }
    state.currency = e.target.value;
    save(); renderAll(); refreshPrices(true);
  });
  $('#btnSearchCoin').addEventListener('click', searchCoin);
  $('#searchCoin').addEventListener('keydown', (e) => { if (e.key === 'Enter') searchCoin(); });
  $('#searchResults').addEventListener('click', (e) => {
    const b = e.target.closest('[data-addcg]');
    if (b) addAsset({ symbol: b.dataset.sym.toUpperCase(), name: b.dataset.name, cgId: b.dataset.addcg });
  });
  $('#btnAddManual').addEventListener('click', () => {
    const symbol = $('#mSymbol').value.trim().toUpperCase();
    if (!symbol) { toast('กรอกสัญลักษณ์'); return; }
    addAsset({ symbol, name: $('#mName').value.trim() || symbol, cgId: null, manualPrice: null });
    $('#mSymbol').value = ''; $('#mName').value = '';
  });
  $('#assetList').addEventListener('input', (e) => {
    const id = e.target.dataset.color;
    if (!id) return;
    getAsset(id).color = e.target.value;
    save();
  });
  $('#assetList').addEventListener('change', (e) => { if (e.target.dataset.color) renderAll(); });
  $('#assetList').addEventListener('click', (e) => {
    const id = e.target.dataset.rmasset;
    if (!id) return;
    const a = getAsset(id);
    const n = state.txs.filter((t) => t.assetId === id).length;
    if (!confirm(`ลบ ${a.symbol}${n ? ` และรายการทั้งหมด ${n} รายการ` : ''}?`)) return;
    state.assets = state.assets.filter((x) => x.id !== id);
    state.txs = state.txs.filter((t) => t.assetId !== id);
    save(); renderAll();
  });
  $('#btnExportJson').addEventListener('click', () => download(`dca-backup-${today()}.json`, JSON.stringify(state, null, 2), 'application/json'));
  $('#btnExportCsv').addEventListener('click', exportCsv);
  $('#fileImport').addEventListener('change', (e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; });
  $('#btnClear').addEventListener('click', () => {
    if (!confirm('ลบข้อมูลทั้งหมด? (แนะนำให้ Export สำรองก่อน)')) return;
    state = { currency: state.currency, assets: structuredClone(DEFAULT_ASSETS), txs: [], prices: {}, priceCur: null, priceTime: null };
    save(); renderAll(); refreshPrices(true);
  });
}

/* ---------------- Init ---------------- */
bind();
fillAssetSelects();
resetTxForm();
syncPlannerFields();
renderAll();
const savedTab = localStorage.getItem(STORE_KEY + '-tab');
if (savedTab && savedTab !== 'dashboard') $(`#tabs button[data-tab="${savedTab}"]`)?.click();
if (!state.priceTime || Date.now() - state.priceTime > 60000 || state.priceCur !== state.currency) refreshPrices(true);
setInterval(() => { if (!document.hidden) refreshPrices(true); }, 5 * 60000);
