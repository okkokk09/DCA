/* DCA Tracker — vanilla JS, ข้อมูลเก็บใน localStorage */
'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const STORE_KEY = 'dca-tracker-v1';
const CG = 'https://api.coingecko.com/api/v3';
const BG = 'https://bitcoin-data.com/v1';
const DAY = 86400000;

const DEFAULT_ASSETS = [
  { id: 'btc', symbol: 'BTC', name: 'Bitcoin', cgId: 'bitcoin', color: '#f7931a' },
  { id: 'eth', symbol: 'ETH', name: 'Ethereum', cgId: 'ethereum', color: '#627eea' },
];
const DEFAULT_TXS = [
  {
    id: 'init-btc-1',
    assetId: 'btc',
    type: 'buy',
    date: '2026-12-21',
    currency: 'THB',
    fiat: 1000.00254771,
    qty: 0.00064879,
    price: 1000.00254771 / 0.00064879,
    fee: 0,
    note: 'ซื้อทันที',
    created: 1797878910000,
  },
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
      const merged = { currency: 'THB', priceCurrency: 'USD', txs: [], pricesByCur: { thb: {}, usd: {} }, change24ByCur: { thb: {}, usd: {} }, fxRate: null, priceTime: null, mvrv: null, ...s };
      if (!merged.seededReceipt2) {
        const onlyBroken = merged.txs.length === 0 || (merged.txs.length === 1 && merged.txs[0].id !== 'init-btc-1' && (Math.abs(merged.txs[0].fiat - 1081.32) < 1 || Math.abs(merged.txs[0].qty - 0.00000065) < 1e-10 || Math.abs(merged.txs[0].qty - 0.02218771) < 1e-8));
        if (onlyBroken) merged.txs = structuredClone(DEFAULT_TXS);
        merged.seededReceipt2 = true;
        localStorage.setItem(STORE_KEY, JSON.stringify(merged));
      }
      return merged;
    }
  } catch (e) { /* ignore */ }
  return { currency: 'THB', priceCurrency: 'USD', assets: structuredClone(DEFAULT_ASSETS), txs: structuredClone(DEFAULT_TXS), pricesByCur: { thb: {}, usd: {} }, change24ByCur: { thb: {}, usd: {} }, fxRate: null, priceTime: null, mvrv: null, seededReceipt1: true };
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
const sym = (c = state.currency) => (c === 'THB' ? '฿' : '$');
function money(n, cur = state.currency) {
  if (n == null || !isFinite(n)) return '-';
  return (n < 0 ? '-' : '') + sym(cur) + fmt(Math.abs(n), 2, 2);
}
const qtyFmt = (n) => (n == null || !isFinite(n) ? '-' : fmt(n, 0, 8));
const pct = (n) => (n == null || !isFinite(n) ? '-' : (n > 0 ? '+' : '') + fmt(n, 2) + '%');
const cls = (n) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');
const signedMoney = (n, cur = state.currency) => (n > 0 ? '+' : '') + money(n, cur);
const priceMoney = (n) => money(n, state.priceCurrency);
function convert(val, fromCur, toCur = state.currency) {
  if (val == null || !isFinite(val)) return val;
  const f = (fromCur || 'THB').toUpperCase();
  const t = (toCur || 'THB').toUpperCase();
  if (f === t) return val;
  const fx = state.fxRate || 34.5;
  return f === 'THB' && t === 'USD' ? val / fx : val * fx;
}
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
function getPrice(aid, cur = state.currency) {
  const a = getAsset(aid);
  if (!a) return null;
  if (!a.cgId) return a.manualPrice != null ? convert(a.manualPrice, a.manualCur || 'THB', cur) : null;
  const k = cur.toLowerCase();
  const direct = state.pricesByCur?.[k]?.[aid];
  if (direct != null) return direct;
  if (state.priceCur === cur && state.prices?.[aid] != null) return state.prices[aid];
  return null;
}

async function refreshPrices(silent) {
  const list = state.assets.filter((a) => a.cgId);
  if (!list.length) return;
  const btn = $('#btnRefresh');
  btn.disabled = true;
  try {
    const ids = [...new Set(list.map((a) => a.cgId))].join(',');
    const res = await fetch(`${CG}/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=thb,usd&include_24hr_change=true`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const pricesByCur = { thb: {}, usd: {} };
    const change24ByCur = { thb: {}, usd: {} };
    let fx = null;
    for (const a of list) {
      const d = data[a.cgId];
      if (!d) continue;
      if (d.thb != null) { pricesByCur.thb[a.id] = d.thb; change24ByCur.thb[a.id] = d.thb_24h_change; }
      if (d.usd != null) { pricesByCur.usd[a.id] = d.usd; change24ByCur.usd[a.id] = d.usd_24h_change; }
      if (!fx && d.thb > 0 && d.usd > 0) fx = d.thb / d.usd;
    }
    state.pricesByCur = pricesByCur;
    state.change24ByCur = change24ByCur;
    if (fx) state.fxRate = fx;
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
  if (!state.priceTime) { el.textContent = 'ยังไม่มีราคาล่าสุด'; return; }
  const t = new Date(state.priceTime).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  const fx = state.fxRate ? ` · 1 USD ≈ ฿${fmt(state.fxRate, 2)}` : '';
  el.textContent = `ราคา ณ ${t}${fx}`;
}

/* ---------------- Core calculation (Average cost method) ---------------- */
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.created || 0) - (b.created || 0));

function calcAsset(aid) {
  const txs = state.txs.filter((t) => t.assetId === aid).sort(byDate);
  let qty = 0, cost = 0, realized = 0, invested = 0, buys = 0;
  const rows = [];
  for (const t of txs) {
    const tc = t.currency || 'THB';
    const fiat = convert(t.fiat, tc);
    const fee = convert(num(t.fee), tc);
    const priceDisp = convert(t.price, tc);
    let realizedTx = null;
    if (t.type === 'buy') {
      qty += t.qty;
      cost += fiat + fee;
      invested += fiat + fee;
      buys++;
    } else {
      const avg = qty > 0 ? cost / qty : 0;
      const q = Math.min(t.qty, qty);
      realizedTx = fiat - fee - avg * q;
      realized += realizedTx;
      cost -= avg * q;
      qty -= q;
      if (qty < 1e-12) { qty = 0; cost = 0; }
    }
    rows.push({ t, fiatDisp: fiat, feeDisp: fee, priceDisp, qty, cost, avg: qty > 0 ? cost / qty : 0, realizedTx });
  }
  const price = getPrice(aid, state.priceCurrency);
  const priceBase = getPrice(aid, state.currency);
  const avg = qty > 0 ? cost / qty : 0;
  const avgPrice = convert(avg, state.currency, state.priceCurrency);
  const value = priceBase != null ? qty * priceBase : null;
  const pnl = value != null ? value - cost : null;
  return {
    rows: rows.map((r) => ({ ...r, avgPrice: convert(r.avg, state.currency, state.priceCurrency), priceShow: convert(r.priceDisp, state.currency, state.priceCurrency) })),
    qty, cost, avg, avgPrice, realized, invested, buys, price, priceBase, value, pnl,
    pnlPct: pnl != null && cost > 0 ? (pnl / cost) * 100 : null,
    diffPct: price != null && avgPrice > 0 ? ((price - avgPrice) / avgPrice) * 100 : null,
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
  $$('.priceCurLabel').forEach((e) => (e.textContent = state.priceCurrency));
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
      const ch = state.change24ByCur?.[state.priceCurrency.toLowerCase()]?.[a.id];
      const priceHtml = a.cgId
        ? `<b>${priceMoney(s.price)}</b> ${ch != null ? `<small class="${cls(ch)}">${pct(ch)} 24ชม.</small>` : ''}`
        : `<span class="manual-price"><input type="number" step="any" data-manual="${a.id}" value="${s.price != null ? +s.price.toPrecision(8) : ''}" placeholder="กรอกราคา (${state.priceCurrency})"></span>`;
      let tip = '';
      if (s.qty > 0 && s.diffPct != null) {
        if (s.diffPct < 0) tip = `<div class="tip good">📉 ราคาต่ำกว่าต้นทุนเฉลี่ย ${fmt(-s.diffPct)}% — ไม้ถัดไปจะช่วย <b>ดึงต้นทุนลง</b> (ลองคำนวณในแท็บ “คำนวณไม้ถัดไป”)</div>`;
        else if (s.diffPct > 30) tip = `<div class="tip warn">🚀 ราคาสูงกว่าต้นทุน ${fmt(s.diffPct)}% — ไม้ใหม่จะดันต้นทุนขึ้น พิจารณา DCA ตามแผนต่อ หรือทยอยขายทำกำไรบางส่วน</div>`;
        else tip = `<div class="tip">📈 ราคาสูงกว่าต้นทุน ${fmt(s.diffPct)}% — DCA ตามแผนต่อได้</div>`;
      } else if (s.buys === 0) tip = `<div class="tip">ยังไม่มีไม้ — เริ่มบันทึกในแท็บ “บันทึกไม้”</div>`;
      const sats = a.symbol === 'BTC' && s.qty > 0 ? `<small>${fmt(s.qty * 1e8, 0)} sats</small>` : '';
      const avgSub = s.qty > 0 && state.priceCurrency !== state.currency ? `<small>${money(s.avg)}</small>` : '';
      return `<div class="asset-card" style="--c:${a.color}">
        <div class="top"><span class="sym">${esc(a.symbol)} <small class="muted">${esc(a.name)}</small></span><span>${priceHtml}</span></div>
        <div class="grid">
          <div><small>ถืออยู่</small><b>${qtyFmt(s.qty)}</b> ${sats}</div>
          <div><small>ต้นทุนเฉลี่ย</small><b>${s.qty > 0 ? priceMoney(s.avgPrice) : '-'}</b> ${avgSub}</div>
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

  renderMvrv();
  renderScorecard();
  renderHistoryChart();
}

/* ---------------- MVRV Z-Score ---------------- */
async function fetchMvrv(silent) {
  const btn = $('#btnMvrvRefresh');
  if (btn) btn.disabled = true;
  try {
    const start = new Date(Date.now() - 365 * DAY).toISOString().slice(0, 10);
    const [r1, r2] = await Promise.all([
      fetch(`${BG}/mvrv-zscore/last`),
      fetch(`${BG}/mvrv-zscore?startday=${start}`),
    ]);
    if (!r1.ok) throw new Error('HTTP ' + r1.status);
    const last = await r1.json();
    const hist = r2.ok ? await r2.json() : [];
    state.mvrv = {
      ...(state.mvrv || {}),
      score: Number(last.mvrvZscore),
      date: last.d,
      delayed: !!last.delayed,
      history: Array.isArray(hist) ? hist.map((x) => ({ d: x.d, z: Number(x.mvrvZscore) })) : [],
      time: Date.now(),
    };
    save();
    renderMvrv();
    renderScorecard();
    if ($('#tab-calc').classList.contains('active')) renderCalc();
    if (!silent) toast('อัปเดต MVRV Z-Score แล้ว');
  } catch (e) {
    console.error(e);
    if (!silent) toast('ดึง MVRV Z-Score ไม่สำเร็จ (กรอกเลขเองจาก Bitbo ได้)');
    renderMvrv();
  } finally {
    if (btn) btn.disabled = false;
  }
}

function getActiveMvrv() {
  const c = state.mvrv?.custom;
  if (c != null && isFinite(c)) return { z: c, isCustom: true, date: 'กำหนดเอง' };
  if (state.mvrv?.score != null && isFinite(state.mvrv.score)) return { z: state.mvrv.score, isCustom: false, date: state.mvrv.date, delayed: state.mvrv.delayed };
  return null;
}

function evalMvrv(z, btcStats) {
  let verdict, badge, tone, mult, zoneReason;
  if (z < 0) {
    verdict = 'คุ้มมาก — น่าสะสมหนัก'; badge = 'โซนถูกมาก (Undervalued)'; tone = 'good'; mult = 2;
    zoneReason = `MVRV Z-Score = ${fmt(z, 2)} (ต่ำกว่า 0): มูลค่าตลาดของ BTC ต่ำกว่าต้นทุนเฉลี่ยของเหรียญทั้งหมดในเครือข่าย (Realized Cap) ในอดีตมักเป็นโซนก้นเหวของรอบตลาด`;
  } else if (z < 1.0) {
    verdict = 'คุ้มค่า — เหมาะสำหรับ DCA'; badge = 'โซนคุ้มค่า (Accumulate)'; tone = 'good'; mult = 1.5;
    zoneReason = `MVRV Z-Score = ${fmt(z, 2)} (0 – 1.0): ราคาอยู่ใกล้ต้นทุนเฉลี่ยของตลาดโดยรวม ยังห่างจากโซนฟองสบู่มาก ความเสี่ยงระยะยาวต่ำ`;
  } else if (z < 2.5) {
    verdict = 'เหมาะสม — ซื้อตามแผนได้'; badge = 'โซนปกติ (Neutral)'; tone = ''; mult = 1;
    zoneReason = `MVRV Z-Score = ${fmt(z, 2)} (1.0 – 2.5): ตลาดอยู่ในช่วงกลางรอบ ไม่ถูกมากแต่ยังไม่ร้อนแรงเกินไป เหมาะสำหรับ DCA ตามงบปกติ`;
  } else if (z < 5.0) {
    verdict = 'เริ่มแพง — ระมัดระวัง'; badge = 'โซนเริ่มร้อน (Warming)'; tone = 'warn'; mult = 0.5;
    zoneReason = `MVRV Z-Score = ${fmt(z, 2)} (2.5 – 5.0): มูลค่าตลาดสูงกว่าต้นทุนเฉลี่ยของเครือข่ายมาก โอกาสปรับฐานแรงมีสูงขึ้น`;
  } else {
    verdict = 'ไม่คุ้ม — เสี่ยงฟองสบู่สูง'; badge = 'โซนร้อนจัด (Overheated)'; tone = 'bad'; mult = 0;
    zoneReason = `MVRV Z-Score = ${fmt(z, 2)} (≥ 5.0): ในอดีตโซนนี้มักเป็นจุดยอดของรอบตลาด (Market Top) ไม่เหมาะไล่ซื้อเพิ่ม`;
  }

  const reasons = [zoneReason];
  if (btcStats && btcStats.qty > 0 && btcStats.diffPct != null) {
    if (btcStats.diffPct < 0) {
      reasons.push(`เทียบต้นทุนของคุณ: ราคาปัจจุบัน (${priceMoney(btcStats.price)}) ต่ำกว่าต้นทุนเฉลี่ยของคุณ (${priceMoney(btcStats.avgPrice)}) อยู่ ${fmt(-btcStats.diffPct)}% — ไม้ใหม่ช่วยดึงต้นทุนลง`);
    } else {
      reasons.push(`เทียบต้นทุนของคุณ: ราคาปัจจุบัน (${priceMoney(btcStats.price)}) สูงกว่าต้นทุนเฉลี่ยของคุณ (${priceMoney(btcStats.avgPrice)}) อยู่ +${fmt(btcStats.diffPct)}% — ไม้ใหม่จะดันต้นทุนเฉลี่ยขึ้น`);
    }
  } else {
    reasons.push('ยังไม่มีข้อมูลพอร์ต BTC ของคุณ (บันทึกไม้แรกในแท็บ “บันทึกไม้” เพื่อเทียบกับต้นทุนตัวเอง)');
  }

  if (mult > 1) reasons.push(`กลยุทธ์แนะนำ: เพิ่มขนาดไม้ DCA เป็น ${mult}× ของงบปกติ (Smart DCA)`);
  else if (mult === 1) reasons.push('กลยุทธ์แนะนำ: ลงเงิน DCA 1× ตามแผนปกติอย่างมีวินัย');
  else if (mult > 0) reasons.push('กลยุทธ์แนะนำ: ลดขนาดไม้ลงเหลือ 0.5× หรือเก็บเงินสดบางส่วนรอจังหวะย่อ');
  else reasons.push('กลยุทธ์แนะนำ: ชะลอการซื้อ (0×) และพิจารณาทยอยแบ่งขายทำกำไรบางส่วน');

  return { verdict, badge, tone, mult, reasons };
}

function renderMvrv() {
  const m = getActiveMvrv();
  const meta = $('#mvrvMeta');
  const box = $('#mvrvVerdict');
  const customInput = $('#mvrvCustom');
  if (customInput && document.activeElement !== customInput) {
    customInput.value = state.mvrv?.custom != null ? state.mvrv.custom : '';
  }
  if (!m) {
    meta.textContent = 'ยังไม่มีข้อมูล (กรอกเลขเองจาก Bitbo ได้)';
    box.innerHTML = '<div class="muted">กำลังดึงข้อมูล หรือกด ⟳ เพื่อลองใหม่</div>';
    return;
  }
  meta.textContent = m.isCustom
    ? 'ใช้ค่าที่กำหนดเอง'
    : `ข้อมูลล่าสุด ${m.date}${m.delayed ? ' (API ฟรีดีเลย์ ~7 วัน · เช็กวันล่าสุดที่ Bitbo)' : ''}`;

  const btc = state.assets.find((a) => a.cgId === 'bitcoin' || a.symbol === 'BTC');
  const btcStats = btc ? calcAsset(btc.id) : null;
  const ev = evalMvrv(m.z, btcStats);
  const pinPct = Math.max(0, Math.min(100, ((m.z + 0.5) / 8) * 100));

  box.innerHTML = `<div class="mvrv-box ${ev.tone}">
    <div class="mvrv-top">
      <div>
        <div class="muted small">MVRV Z-Score</div>
        <div class="mvrv-score">${fmt(m.z, 2)} <small class="muted" style="font-size:15px">${ev.verdict}</small></div>
      </div>
      <span class="mvrv-badge">${ev.badge} · แนะนำ ${ev.mult}×</span>
    </div>
    <div class="mvrv-gauge"><div class="mvrv-pin" style="left:${pinPct}%"></div></div>
    <div class="mvrv-scale"><span>&lt;0 ถูกมาก</span><span>0–1 คุ้ม</span><span>1–2.5 ปกติ</span><span>2.5–5 เริ่มแพง</span><span>5+ ร้อนจัด</span></div>
    <ul class="mvrv-reasons">${ev.reasons.map((r) => `<li>${r}</li>`).join('')}</ul>
  </div>`;

  const hist = state.mvrv?.history || [];
  $('#chartMvrv').parentElement.classList.toggle('hidden', hist.length === 0);
  if (hist.length) {
    drawChart('mvrv', '#chartMvrv', {
      data: {
        labels: hist.map((x) => x.d),
        datasets: [
          { type: 'line', label: 'MVRV Z-Score', data: hist.map((x) => x.z), borderColor: '#ffb547', backgroundColor: 'rgba(255,181,71,.12)', fill: true, pointRadius: 0, borderWidth: 2 },
          { type: 'line', label: 'โซนถูก (0)', data: hist.map(() => 0), borderColor: '#22c55e', borderDash: [5, 4], pointRadius: 0, borderWidth: 1.2 },
          { type: 'line', label: 'โซนร้อน (5)', data: hist.map(() => 5), borderColor: '#ef4444', borderDash: [5, 4], pointRadius: 0, borderWidth: 1.2 },
        ],
      },
      options: {
        scales: { x: { ticks: { maxTicksLimit: 10 } } },
        plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmt(c.raw, 2)}` } } },
      },
    });
  }
}

/* ---------------- Composite Valuation Scorecard ---------------- */
async function fetchMayer() {
  try {
    let closes = [];
    try {
      const r = await fetch('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=200');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = await r.json();
      closes = data.map((k) => parseFloat(k[4])).filter((x) => isFinite(x) && x > 0);
    } catch (e) {
      const r2 = await fetch(`${CG}/coins/bitcoin/market_chart?vs_currency=usd&days=200&interval=daily`);
      if (!r2.ok) throw new Error('HTTP ' + r2.status);
      const d2 = await r2.json();
      closes = (d2.prices || []).map((p) => p[1]).filter((x) => isFinite(x) && x > 0);
    }
    if (closes.length < 50) throw new Error('ข้อมูล 200D MA ไม่พอ');
    const ma200 = closes.reduce((a, b) => a + b, 0) / closes.length;
    const btc = state.assets.find((a) => a.cgId === 'bitcoin' || a.symbol === 'BTC');
    const liveUsd = btc ? getPrice(btc.id, 'USD') : null;
    const curPrice = liveUsd || closes[closes.length - 1];
    state.scorecard = state.scorecard || {};
    state.scorecard.mayer = { value: curPrice / ma200, ma200, price: curPrice, days: closes.length, time: Date.now(), err: null };
    save();
  } catch (e) {
    console.error(e);
    state.scorecard = state.scorecard || {};
    state.scorecard.mayer = { ...(state.scorecard.mayer || {}), err: 'โหลดไม่สำเร็จ (กรอกเองได้)' };
  }
}

async function fetchFng() {
  try {
    const r = await fetch('https://api.alternative.me/fng/?limit=1');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    const item = data?.data?.[0];
    if (!item) throw new Error('ไม่มีข้อมูล F&G');
    state.scorecard = state.scorecard || {};
    state.scorecard.fng = { value: Number(item.value), label: item.value_classification, time: Date.now(), err: null };
    save();
  } catch (e) {
    console.error(e);
    state.scorecard = state.scorecard || {};
    state.scorecard.fng = { ...(state.scorecard.fng || {}), err: 'โหลดไม่สำเร็จ (กรอกเองได้)' };
  }
}

async function fetchScorecard(silent) {
  const btn = $('#btnScorecardRefresh');
  if (btn) btn.disabled = true;
  try {
    await Promise.allSettled([fetchMayer(), fetchFng(), !getActiveMvrv() ? fetchMvrv(true) : Promise.resolve()]);
    renderScorecard();
    if (!silent) toast('อัปเดต Composite Scorecard แล้ว');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function evalMayer(m) {
  if (m < 0.8) return { label: 'โซนถูกมาก', tone: 'good', mult: 2 };
  if (m <= 1.0) return { label: 'คุ้ม', tone: 'good', mult: 1.5 };
  if (m <= 1.6) return { label: 'ปกติ', tone: 'neutral', mult: 1 };
  if (m <= 2.4) return { label: 'เริ่มแพง', tone: 'warn', mult: 0.5 };
  return { label: 'ร้อนจัด', tone: 'bad', mult: 0 };
}

function evalFng(v) {
  if (v < 25) return { label: 'Extreme Fear / ถูกมาก', tone: 'good', mult: 2 };
  if (v <= 45) return { label: 'Fear / คุ้ม', tone: 'good', mult: 1.5 };
  if (v <= 70) return { label: 'Neutral / ปกติ', tone: 'neutral', mult: 1 };
  if (v <= 80) return { label: 'Greed / เริ่มแพง', tone: 'warn', mult: 0.5 };
  return { label: 'Extreme Greed / ร้อนจัด', tone: 'bad', mult: 0 };
}

function renderScorecard() {
  const grid = $('#scorecardGrid'), sumEl = $('#scorecardSummary'), metaEl = $('#scorecardMeta');
  if (!grid || !sumEl) return;
  const sc = state.scorecard || {};
  const mcInput = $('#mayerCustom'), fcInput = $('#fngCustom');
  if (mcInput && document.activeElement !== mcInput) mcInput.value = sc.mayerCustom != null ? sc.mayerCustom : '';
  if (fcInput && document.activeElement !== fcInput) fcInput.value = sc.fngCustom != null ? sc.fngCustom : '';

  const mv = getActiveMvrv();
  let mvCard = { title: 'MVRV Z-Score', weight: 0.5, val: '-', sub: 'รอข้อมูล', label: 'ไม่มีข้อมูล', tone: '', mult: null };
  if (mv) {
    const ev = evalMvrv(mv.z, null);
    const tone = ev.tone === '' ? 'neutral' : ev.tone;
    mvCard = { title: 'MVRV Z-Score', weight: 0.5, val: fmt(mv.z, 2), sub: mv.isCustom ? 'กำหนดเอง' : `ณ ${mv.date}`, label: ev.badge.split(' (')[0], tone, mult: ev.mult };
  }

  const mayerVal = sc.mayerCustom != null && isFinite(sc.mayerCustom) ? sc.mayerCustom : sc.mayer?.value;
  let myCard = { title: 'Mayer Multiple', weight: 0.25, val: '-', sub: sc.mayer?.err || 'กำลังโหลด...', label: 'ไม่มีข้อมูล', tone: '', mult: null };
  if (mayerVal != null && isFinite(mayerVal)) {
    const ev = evalMayer(mayerVal);
    const sub = sc.mayerCustom != null ? 'กำหนดเอง' : `200D MA: $${fmt(sc.mayer.ma200, 0)}`;
    myCard = { title: 'Mayer Multiple', weight: 0.25, val: fmt(mayerVal, 2), sub, label: ev.label, tone: ev.tone, mult: ev.mult };
  }

  const fngVal = sc.fngCustom != null && isFinite(sc.fngCustom) ? sc.fngCustom : sc.fng?.value;
  let fgCard = { title: 'Fear & Greed Index', weight: 0.25, val: '-', sub: sc.fng?.err || 'กำลังโหลด...', label: 'ไม่มีข้อมูล', tone: '', mult: null };
  if (fngVal != null && isFinite(fngVal)) {
    const ev = evalFng(fngVal);
    const sub = sc.fngCustom != null ? 'กำหนดเอง' : (sc.fng?.label || 'Alternative.me');
    fgCard = { title: 'Fear & Greed Index', weight: 0.25, val: fmt(fngVal, 0), sub, label: ev.label, tone: ev.tone, mult: ev.mult };
  }

  const cards = [mvCard, myCard, fgCard];
  grid.innerHTML = cards.map((c) => `
    <div class="score-card ${c.tone}">
      <div class="sc-head"><span class="sc-title">${c.title}</span><span class="sc-weight">น้ำหนัก ${c.weight * 100}%</span></div>
      <div class="sc-val">${c.val}</div>
      <div class="sc-foot">
        <span class="score-badge">${c.label}</span>
        <span class="muted small">${c.mult != null ? `แนะนำ <b>${c.mult}×</b>` : c.sub}</span>
      </div>
      <div class="muted small" style="margin-top:6px">${c.mult != null ? c.sub : ''}</div>
    </div>`).join('');

  const valid = cards.filter((c) => c.mult != null);
  if (!valid.length) {
    sumEl.innerHTML = '<div class="score-summary"><div class="muted">กำลังดึงข้อมูลตัวชี้วัด หรือกรอกค่าเองด้านบน</div></div>';
    return;
  }
  const wSum = valid.reduce((a, c) => a + c.weight, 0);
  const compMult = valid.reduce((a, c) => a + c.mult * c.weight, 0) / wSum;
  const sumTone = compMult >= 1.5 ? 'good' : compMult >= 1.0 ? 'neutral' : compMult >= 0.5 ? 'warn' : 'bad';
  const actionTxt = compMult >= 1.5 ? 'จังหวะสะสมเชิงรุก — เพิ่มงบต่อไม้' : compMult >= 1.0 ? 'ทยอย DCA ตามแผนปกติ' : compMult > 0 ? 'ตลาดเริ่มตึง — ลดขนาดไม้ลง' : 'ตลาดร้อนจัด — ชะลอการซื้อ';

  const parts = valid.map((c) => `${c.title} อยู่ในโซน "${c.label}" (${c.mult}×)`).join(', ');
  const partialNote = valid.length < 3 ? ` (คำนวณจาก ${valid.length}/3 ตัวที่โหลดสำเร็จ)` : '';
  metaEl.textContent = `MVRV Z-Score 50% · Mayer Multiple 25% · Fear & Greed 25%${partialNote}`;

  sumEl.innerHTML = `<div class="score-summary ${sumTone}">
    <div class="ss-top">
      <div>
        <div class="muted small">ตัวคูณ Dynamic DCA แนะนำสุทธิ</div>
        <div class="ss-mult">${fmt(compMult, 2)}× <small class="muted" style="font-size:15px">${actionTxt}</small></div>
      </div>
      <span class="score-badge">คะแนนรวมถ่วงน้ำหนัก</span>
    </div>
    <p class="hint" style="margin-top:8px;color:var(--text)">
      <b>ทำไมระบบจึงแนะนำตัวคูณนี้:</b> ${parts} เมื่อคำนวณถ่วงน้ำหนักรวมกันจึงได้ <b>${fmt(compMult, 2)}×</b> ของงบ DCA ปกติต่อไม้
    </p>
  </div>`;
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
    { type: 'line', label: 'ต้นทุนเฉลี่ย', data: s.rows.map((r) => r.avgPrice || null), borderColor: '#ffb547', backgroundColor: '#ffb547', stepped: true, pointRadius: 0, borderWidth: 2 },
    { type: 'line', showLine: false, label: 'ราคาซื้อแต่ละไม้', data: s.rows.map((r) => (r.t.type === 'buy' ? r.priceShow : null)), backgroundColor: '#22c55e', borderColor: '#22c55e', pointRadius: 5 },
    { type: 'line', showLine: false, label: 'ราคาขาย', data: s.rows.map((r) => (r.t.type === 'sell' ? r.priceShow : null)), backgroundColor: '#ef4444', borderColor: '#ef4444', pointRadius: 5 },
  ];
  if (s.price != null) datasets.push({ type: 'line', label: 'ราคาปัจจุบัน', data: labels.map(() => s.price), borderColor: '#3b82f6', borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 });
  if (!s.rows.some((r) => r.t.type === 'sell')) datasets.splice(2, 1);
  drawChart('history', '#chartHistory', {
    data: { labels, datasets },
    options: { scales: { y: { ticks: { callback: (v) => priceMoney(v) } } }, plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${priceMoney(c.raw)}` } } } },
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
    s.rows.forEach((r, i) => all.push({ ...r, a, idx: i + 1, priceBase: s.priceBase }));
  }
  all.sort((x, y) => -byDate(x.t, y.t));
  $('#txEmpty').classList.toggle('hidden', all.length > 0);
  $('#txTable tbody').innerHTML = all.map((r) => {
    const t = r.t;
    let pl = '-';
    if (t.type === 'buy' && r.priceBase != null) {
      const v = t.qty * r.priceBase - r.fiatDisp - r.feeDisp;
      const p = r.priceDisp > 0 ? ((r.priceBase - r.priceDisp) / r.priceDisp) * 100 : null;
      pl = `<span class="${cls(v)}">${signedMoney(v)}${p != null ? ` (${pct(p)})` : ''}</span>`;
    } else if (t.type === 'sell' && r.realizedTx != null) {
      pl = `<span class="${cls(r.realizedTx)}">${signedMoney(r.realizedTx)} <small>ขายแล้ว</small></span>`;
    }
    const origTag = (t.currency || 'THB') !== state.currency ? ` <small class="muted">(${t.currency})</small>` : '';
    return `<tr>
      <td class="muted">${r.idx}</td><td>${t.date}</td>
      <td><span class="badge ${t.type}">${t.type === 'buy' ? 'ซื้อ' : 'ขาย'}</span></td>
      <td><span class="dot" style="background:${r.a.color}"></span>${esc(r.a.symbol)}${t.note ? ` <small class="muted" title="${esc(t.note)}">📝</small>` : ''}</td>
      <td class="r">${money(r.fiatDisp)}${origTag}</td><td class="r">${priceMoney(r.priceShow)}</td><td class="r">${qtyFmt(t.qty)}</td>
      <td class="r">${r.feeDisp ? money(r.feeDisp) : '-'}</td>
      <td class="r"><b>${r.qty > 0 ? priceMoney(r.avgPrice) : '-'}</b></td><td class="r">${qtyFmt(r.qty)}</td>
      <td class="r">${pl}</td>
      <td class="r"><button class="btn sm ghost" data-edit="${t.id}">แก้</button> <button class="btn sm danger" data-del="${t.id}">ลบ</button></td>
    </tr>`;
  }).join('');
}

function updateTxCurLabel() {
  const c = $('#txCur').value;
  $$('.txCurLabel').forEach((e) => (e.textContent = c));
}
function updateTxHint() {
  const aid = $('#txAsset').value; const s = calcAsset(aid);
  const tc = $('#txCur').value;
  const fiatRaw = num($('#txFiat').value), qty = num($('#txQty').value), feeRaw = num($('#txFee').value);
  const hint = $('#txHint');
  if (!(fiatRaw > 0 && qty > 0)) { hint.textContent = ''; return; }
  const unitInTc = (fiatRaw + feeRaw) / qty;
  const unitShow = convert(unitInTc, tc, state.priceCurrency);
  const unitHtml = `ราคาทุนไม้นี้ ≈ <b>${priceMoney(unitShow)}</b>`;
  if ($('#txType').value !== 'buy' || editingId) { hint.innerHTML = unitHtml; return; }
  const fiat = convert(fiatRaw, tc), fee = convert(feeRaw, tc);
  const newAvg = (s.cost + fiat + fee) / (s.qty + qty);
  const newAvgP = convert(newAvg, state.currency, state.priceCurrency);
  const ch = s.avgPrice > 0 ? ((newAvgP - s.avgPrice) / s.avgPrice) * 100 : null;
  hint.innerHTML = `${unitHtml} · หลังไม้นี้ต้นทุนเฉลี่ย ≈ <b>${priceMoney(newAvgP)}</b> ${ch != null ? `<span class="${cls(-ch)}">(${pct(ch)})</span>` : ''}`;
}

function resetTxForm() {
  editingId = null;
  $('#txForm').reset();
  $('#txDate').value = today();
  $('#txCur').value = state.currency;
  $('#txFee').value = 0;
  $('#txFormTitle').textContent = 'บันทึกไม้ใหม่';
  $('#btnSaveTx').textContent = '+ บันทึกไม้';
  $('#btnCancelEdit').classList.add('hidden');
  $('#txHint').textContent = '';
  updateTxCurLabel();
}

function onTxSubmit(e) {
  e.preventDefault();
  const fiat = num($('#txFiat').value), qty = num($('#txQty').value), tc = $('#txCur').value;
  if (!(qty > 0) || !(fiat > 0)) { toast('กรอกจำนวนเงินที่จ่าย และจำนวนเหรียญที่ได้ให้ครบ'); return; }
  const priceInTc = fiat / qty;
  const priceInPc = convert(priceInTc, tc, state.priceCurrency);
  const mktPc = getPrice($('#txAsset').value, state.priceCurrency);
  if (mktPc > 0 && (priceInPc > mktPc * 5 || priceInPc < mktPc / 5)) {
    if (!confirm(`ราคาเฉลี่ยไม้นี้ (${priceMoney(priceInPc)}) ต่างจากราคาตลาดปัจจุบัน (${priceMoney(mktPc)}) มาก\nตรวจสอบจำนวนเงินหรือจำนวนเหรียญอีกครั้ง — ต้องการบันทึกต่อหรือไม่?`)) return;
  }
  const tx = {
    id: editingId || uid(),
    assetId: $('#txAsset').value,
    type: $('#txType').value,
    date: $('#txDate').value || today(),
    currency: tc,
    fiat, qty, price: priceInTc,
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
  $('#txCur').value = t.currency || 'THB';
  updateTxCurLabel();
  $('#txFiat').value = t.fiat; $('#txQty').value = t.qty;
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
  if (s.avgPrice && p) $('#tTarget').value = +((s.avgPrice + Math.min(p, s.avgPrice)) / 2).toPrecision(6);
  if (p) { $('#lHigh').value = p; $('#lLow').value = +(p * 0.7).toPrecision(6); }
  renderCalc();
}

function renderCalc() {
  const Q = num($('#cQty').value), C = num($('#cCost').value);
  const avg = Q > 0 ? C / Q : 0;
  const avgP = convert(avg, state.currency, state.priceCurrency);
  $('#cAvg').value = Q > 0 ? priceMoney(avgP) : '-';

  // 1) next buy (nf in currency, np in priceCurrency)
  const nf = num($('#nFiat').value), np = num($('#nPrice').value);
  if (nf > 0 && np > 0) {
    const q = convert(nf, state.currency, state.priceCurrency) / np;
    const newAvgP = convert((C + nf) / (Q + q), state.currency, state.priceCurrency);
    const ch = avgP > 0 ? ((newAvgP - avgP) / avgP) * 100 : null;
    $('#nResult').innerHTML = `
      <div>ได้เหรียญ <b>${qtyFmt(q)}</b></div>
      <div>ต้นทุนเฉลี่ยใหม่ <span class="big">${priceMoney(newAvgP)}</span> ${ch != null ? `<span class="${cls(-ch)}">(${pct(ch)})</span>` : ''}</div>
      <div class="muted small">ถือรวม ${qtyFmt(Q + q)} · ต้นทุนรวม ${money(C + nf)}</div>`;
  } else $('#nResult').innerHTML = '<span class="muted">กรอกจำนวนเงินและราคา</span>';

  // 2) target average:  X_p = (T·Q − C_p) / (1 − T/P)
  const T = num($('#tTarget').value), P = num($('#tPrice').value);
  const out = $('#tResult');
  if (!(Q > 0)) out.innerHTML = '<span class="muted">ต้องมีเหรียญที่ถืออยู่ก่อน</span>';
  else if (!(T > 0 && P > 0)) out.innerHTML = '<span class="muted">กรอกต้นทุนเป้าหมายและราคาซื้อ</span>';
  else if (Math.abs(T - avgP) < 1e-9) out.innerHTML = 'ต้นทุนเฉลี่ยตอนนี้เท่ากับเป้าหมายแล้ว 🎉';
  else if (!((P < T && T < avgP) || (P > T && T > avgP))) {
    out.innerHTML = T < avgP
      ? `<span class="neg">เป็นไปไม่ได้</span> — ต้องซื้อที่ราคา <b>ต่ำกว่า</b> ${priceMoney(T)} จึงจะดึงต้นทุนลงไปถึงเป้าได้`
      : `<span class="neg">เป็นไปไม่ได้</span> — ต้องซื้อที่ราคา <b>สูงกว่า</b> ${priceMoney(T)}`;
  } else {
    const C_p = convert(C, state.currency, state.priceCurrency);
    const X_p = (T * Q - C_p) / (1 - T / P);
    const X = convert(X_p, state.priceCurrency, state.currency);
    out.innerHTML = `
      <div>ต้องลงเงินเพิ่ม <span class="big">${money(X)}</span></div>
      <div>ได้เหรียญ <b>${qtyFmt(X_p / P)}</b> ที่ราคา ${priceMoney(P)}</div>
      <div class="muted small">เงินลงรวมจะเป็น ${money(C + X)}${C > 0 ? ` (เพิ่ม ${fmt((X / C) * 100)}% จากเดิม)` : ''}</div>`;
  }

  renderLadder(Q, C);

  // MVRV Z-Score tip when BTC is selected
  const calcA = getAsset($('#calcAsset').value);
  const tipEl = $('#calcMvrvTip');
  const m = getActiveMvrv();
  if (tipEl && calcA && (calcA.cgId === 'bitcoin' || calcA.symbol === 'BTC') && m) {
    const ev = evalMvrv(m.z, calcAsset(calcA.id));
    tipEl.classList.remove('hidden');
    tipEl.innerHTML = `<div class="tip ${ev.tone === 'good' ? 'good' : ev.tone ? 'warn' : ''}">
      <b>MVRV Z-Score = ${fmt(m.z, 2)}</b> (${ev.verdict})
      ${ev.mult !== 1 ? ` · <button type="button" class="btn sm" data-apply-mult="${ev.mult}">ปรับงบเป็น ${ev.mult}× (${money(num($('#nFiat').value) * ev.mult)})</button>` : ''}
    </div>`;
  } else if (tipEl) {
    tipEl.classList.add('hidden');
  }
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
    const qq = convert(amt, state.currency, state.priceCurrency) / price;
    q += qq; c += amt;
    rows += `<tr><td>${i + 1}</td><td class="r">${priceMoney(price)}</td><td class="r ${cls(price - hi)}">${pct(((price - hi) / hi) * 100)}</td>
      <td class="r">${money(amt)}</td><td class="r">${qtyFmt(qq)}</td><td class="r"><b>${priceMoney(convert(c / q, state.currency, state.priceCurrency))}</b></td></tr>`;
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
    const avgNow = q > 0 ? convert(c / q, state.currency, state.priceCurrency) : Infinity;
    const amt = smart && p < avgNow ? amount * mult : amount;
    const qq = convert(amt, state.currency, state.priceCurrency) / p;
    q += qq; c += amt; invested += amt;
    const d = new Date(startDate.getTime() + i * freq * DAY);
    const val = q * convert(p, state.priceCurrency, state.currency);
    rows.push({ i: i + 1, d, p, amt, qq, q, c, avg: convert(c / q, state.currency, state.priceCurrency), value: val });
  });

  const last = rows[rows.length - 1];
  $('#planSummary').innerHTML = last ? `
    <div class="card"><div class="label">เงินลงใหม่ทั้งหมด</div><div class="value">${money(invested)}</div><div class="sub">${rows.length} งวด</div></div>
    <div class="card"><div class="label">เหรียญที่จะมี</div><div class="value">${qtyFmt(last.q)}</div><div class="sub">${inc ? 'รวมที่ถืออยู่' : 'จากแผนนี้'}</div></div>
    <div class="card"><div class="label">ต้นทุนเฉลี่ยปลายแผน</div><div class="value">${priceMoney(last.avg)}</div><div class="sub">ราคาปลาย ${priceMoney(last.p)}</div></div>
    <div class="card"><div class="label">มูลค่า / กำไร ณ ปลายแผน</div><div class="value ${cls(last.value - last.c)}">${money(last.value)}</div><div class="sub ${cls(last.value - last.c)}">${signedMoney(last.value - last.c)} (${pct(((last.value - last.c) / last.c) * 100)})</div></div>`
    : '<div class="card"><div class="label">กรอกราคาเริ่มต้นเพื่อดูผลจำลอง</div></div>';

  $('#planTable tbody').innerHTML = rows.map((r) => `<tr>
    <td>${r.i}</td><td>${r.d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' })}</td>
    <td class="r">${priceMoney(r.p)}</td><td class="r">${money(r.amt)}${r.amt > amount ? ' ⚡' : ''}</td><td class="r">${qtyFmt(r.qq)}</td>
    <td class="r">${qtyFmt(r.q)}</td><td class="r">${money(r.c)}</td><td class="r"><b>${priceMoney(r.avg)}</b></td>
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
        y: { position: 'left', title: { display: true, text: `ราคา (${state.priceCurrency})` }, ticks: { callback: (v) => priceMoney(v) } },
        y2: { position: 'right', grid: { display: false }, title: { display: true, text: `มูลค่า (${state.currency})` }, ticks: { callback: (v) => money(v) } },
      },
      plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.dataset.yAxisID === 'y' ? priceMoney(c.raw) : money(c.raw)}` } } },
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
  const p = getPrice($('#pAsset').value, state.priceCurrency);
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
        <div class="kv"><span>ต้นทุนเฉลี่ย</span><b>${priceMoney(convert(r.avg, state.currency, state.priceCurrency))}</b></div>
        <div class="kv"><span>มูลค่าวันนี้</span><b>${money(r.value)}</b></div>
        <div class="kv"><span>กำไร/ขาดทุน</span><b class="${cls(pnl)}">${signedMoney(pnl)} (${pct((pnl / r.c) * 100)})</b></div>${extra}</div>`;
    };
    const rets = [dca, smart, lump].map((r) => (r.value - r.c) / r.c);
    const best = rets.indexOf(Math.max(...rets));
    $('#btCards').innerHTML =
      card('DCA ปกติ', dca, best === 0) +
      card(`Smart DCA (×${mult} เมื่อต่ำกว่าต้นทุน)`, smart, best === 1) +
      card('ซื้อก้อนเดียววันแรก', lump, best === 2, `<div class="kv"><span>ราคาวันแรก → วันนี้</span><b>${priceMoney(convert(series[0].p, state.currency, state.priceCurrency))} → ${priceMoney(convert(nowP, state.currency, state.priceCurrency))}</b></div>`);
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
    lines.push([t.date, t.type, a?.symbol || '', t.fiat, t.price, t.qty, t.fee || 0, `"${(t.note || '').replace(/"/g, '""')}"`, t.currency || state.currency].join(','));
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
        state = { currency: 'THB', priceCurrency: 'USD', pricesByCur: { thb: {}, usd: {} }, change24ByCur: { thb: {}, usd: {} }, fxRate: null, priceTime: null, mvrv: null, ...s };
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
          const rawCur = idx('currency') >= 0 ? (c[idx('currency')] || '').trim().toUpperCase() : '';
          const currency = rawCur === 'USD' || rawCur === 'THB' ? rawCur : state.currency;
          state.txs.push({
            id: uid(), assetId: a.id, type: (c[idx('type')] || 'buy').trim() === 'sell' ? 'sell' : 'buy',
            date: (c[idx('date')] || today()).trim(), currency, fiat, qty, price: num(c[idx('price')]) || fiat / qty,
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

function setCurrency(cur) {
  if (cur !== 'THB' && cur !== 'USD') return;
  state.currency = cur;
  save();
  if (!editingId) { $('#txCur').value = cur; updateTxCurLabel(); }
  renderAll();
  if ($('#tab-calc').classList.contains('active')) loadCalcFromPortfolio();
  if ($('#tab-planner').classList.contains('active')) loadPlannerPrice();
  if (!state.priceTime) refreshPrices(true);
}

function setPriceCurrency(cur) {
  if (cur !== 'THB' && cur !== 'USD') return;
  state.priceCurrency = cur;
  save();
  if (!editingId) { $('#txPriceCur') && ($('#txPriceCur').value = cur); updateTxCurLabel(); }
  renderAll();
  if ($('#tab-calc').classList.contains('active')) loadCalcFromPortfolio();
  if ($('#tab-planner').classList.contains('active')) loadPlannerPrice();
  if (!state.priceTime) refreshPrices(true);
}

/* ---------------- Render all ---------------- */
function renderAll() {
  fillAssetSelects();
  renderPriceStatus();
  renderDashboard();
  renderTxTable();
  renderAssetList();
  $('#sCurrency').value = state.currency;
  $$('#curToggle button').forEach((b) => b.classList.toggle('active', b.dataset.cur === state.currency));
  $$('#priceCurToggle button').forEach((b) => b.classList.toggle('active', b.dataset.pcur === state.priceCurrency));
  if (!editingId) updateTxCurLabel();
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

  $('#curToggle').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cur]');
    if (b) setCurrency(b.dataset.cur);
  });
  $('#priceCurToggle').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-pcur]');
    if (b) setPriceCurrency(b.dataset.pcur);
  });
  $('#btnRefresh').addEventListener('click', () => refreshPrices());
  $('#btnMvrvRefresh').addEventListener('click', () => fetchMvrv());
  $('#mvrvCustom').addEventListener('input', (e) => {
    const v = e.target.value.trim();
    state.mvrv = state.mvrv || {};
    state.mvrv.custom = v === '' ? null : num(v);
    save();
    renderMvrv();
    renderScorecard();
    if ($('#tab-calc').classList.contains('active')) renderCalc();
  });
  $('#btnScorecardRefresh').addEventListener('click', () => fetchScorecard());
  $('#mayerCustom').addEventListener('input', (e) => {
    const v = e.target.value.trim();
    state.scorecard = state.scorecard || {};
    state.scorecard.mayerCustom = v === '' ? null : num(v);
    save();
    renderScorecard();
  });
  $('#fngCustom').addEventListener('input', (e) => {
    const v = e.target.value.trim();
    state.scorecard = state.scorecard || {};
    state.scorecard.fngCustom = v === '' ? null : num(v);
    save();
    renderScorecard();
  });
  $('#calcMvrvTip').addEventListener('click', (e) => {
    const mult = parseFloat(e.target.dataset.applyMult);
    if (!isFinite(mult)) return;
    $('#nFiat').value = +(num($('#nFiat').value) * mult).toFixed(2);
    renderCalc();
  });
  $('#dashAsset').addEventListener('change', renderHistoryChart);

  // manual price on dashboard
  $('#assetCards').addEventListener('change', (e) => {
    const id = e.target.dataset.manual;
    if (!id) return;
    const a = getAsset(id);
    const v = num(e.target.value);
    a.manualPrice = v > 0 ? v : null;
    a.manualCur = state.priceCurrency;
    save();
    renderAll();
  });

  // tx form
  ['#txFiat', '#txQty', '#txFee', '#txType'].forEach((s) => $(s).addEventListener('input', updateTxHint));
  $('#txCur').addEventListener('change', () => { updateTxCurLabel(); updateTxHint(); });
  $('#txAsset').addEventListener('change', updateTxHint);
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
  $('#sCurrency').addEventListener('change', (e) => setCurrency(e.target.value));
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
    state = { currency: state.currency, priceCurrency: state.priceCurrency || 'USD', assets: structuredClone(DEFAULT_ASSETS), txs: [], pricesByCur: { thb: {}, usd: {} }, change24ByCur: { thb: {}, usd: {} }, fxRate: null, priceTime: null, mvrv: null };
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
if (!state.priceTime || Date.now() - state.priceTime > 60000 || !state.pricesByCur?.usd) refreshPrices(true);
if (!state.mvrv?.time || Date.now() - state.mvrv.time > 6 * 3600000) fetchMvrv(true);
if (!state.scorecard?.mayer?.time || Date.now() - state.scorecard.mayer.time > 3600000 || !state.scorecard?.fng?.time || Date.now() - state.scorecard.fng.time > 3600000) fetchScorecard(true);
setInterval(() => { if (!document.hidden) refreshPrices(true); }, 5 * 60000);
