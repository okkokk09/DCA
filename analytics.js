/* BTC Historical Analytics & Risk Profile — standalone module */
'use strict';

(() => {
  const AN_CACHE = 'btc-hist-cache-v1';
  const CYCLES = [
    { name: '2011-14', from: '2011-01-01', to: '2014-12-31' },
    { name: '2015-18', from: '2015-01-01', to: '2018-12-31' },
    { name: '2019-22', from: '2019-01-01', to: '2022-12-31' },
    { name: '2023-26', from: '2023-01-01', to: '2026-12-31' },
  ];
  const anCharts = {};
  let anLoaded = false;

  const $a = (s) => document.querySelector(s);
  const pctStr = (r) => (r == null || !isFinite(r) ? '-' : (r >= 0 ? '+' : '') + (r * 100).toFixed(1) + '%');
  const usdStr = (v) => (v == null || !isFinite(v) ? '-' : '$' + v.toLocaleString('en-US', { minimumFractionDigits: v < 10 ? 2 : 0, maximumFractionDigits: v < 10 ? 2 : 0 }));

  function percentile(sorted, p) {
    if (!sorted.length) return null;
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function statsOf(arr) {
    const clean = arr.filter((x) => x != null && isFinite(x)).sort((a, b) => a - b);
    if (!clean.length) return null;
    const neg = clean.filter((x) => x < 0).length;
    return {
      n: clean.length,
      min: clean[0],
      p10: percentile(clean, 0.1),
      med: percentile(clean, 0.5),
      p90: percentile(clean, 0.9),
      max: clean[clean.length - 1],
      lossPct: (neg / clean.length) * 100,
    };
  }

  function drawAnChart(key, sel, cfg) {
    if (anCharts[key]) { anCharts[key].destroy(); anCharts[key] = null; }
    const el = $a(sel);
    if (!el || typeof Chart === 'undefined' || !cfg) return;
    cfg.options = cfg.options || {};
    cfg.options.responsive = true;
    cfg.options.maintainAspectRatio = false;
    cfg.options.interaction = cfg.options.interaction || { mode: 'index', intersect: false };
    anCharts[key] = new Chart(el, cfg);
  }

  /* ---------------- Data Fetching & Cache ---------------- */
  function readCache() {
    try {
      const c = JSON.parse(localStorage.getItem(AN_CACHE));
      if (c && Array.isArray(c.series) && c.series.length > 30) return c;
    } catch (e) { /* ignore */ }
    return null;
  }

  async function fetchBinanceAll() {
    let endTime = Date.now();
    const map = new Map();
    for (let page = 0; page < 6; page++) {
      const url = `https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=1000&endTime=${endTime}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('Binance HTTP ' + res.status);
      const rows = await res.json();
      if (!Array.isArray(rows) || !rows.length) break;
      for (const k of rows) {
        const d = new Date(k[0]).toISOString().slice(0, 10);
        const p = parseFloat(k[4]);
        if (isFinite(p) && p > 0) map.set(d, p);
      }
      if (rows.length < 1000) break;
      endTime = rows[0][0] - 1;
    }
    const series = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, p]) => ({ d, p }));
    if (series.length < 100) throw new Error('ข้อมูลจาก Binance ไม่พอ');
    return { source: 'Binance BTCUSDT', time: Date.now(), series };
  }

  async function fetchCoinGecko365() {
    const res = await fetch('https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=365&interval=daily');
    if (!res.ok) throw new Error('CoinGecko HTTP ' + res.status);
    const data = await res.json();
    const map = new Map();
    for (const [ts, p] of data.prices || []) {
      if (isFinite(p) && p > 0) map.set(new Date(ts).toISOString().slice(0, 10), p);
    }
    const series = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, p]) => ({ d, p }));
    return { source: 'CoinGecko (365d)', time: Date.now(), series };
  }

  async function loadHistory(force) {
    const meta = $a('#anMeta');
    const cached = readCache();
    if (!force && cached && (cached.source === 'TradingView CSV' || Date.now() - cached.time < 6 * 3600000)) {
      renderAnalytics(cached);
      return;
    }
    if (meta) meta.textContent = 'กำลังดึงข้อมูลราคารายวัน BTC/USD...';
    const btn = $a('#btnAnRefresh');
    if (btn) btn.disabled = true;
    try {
      let payload;
      try { payload = await fetchBinanceAll(); }
      catch (e) { payload = await fetchCoinGecko365(); }
      localStorage.setItem(AN_CACHE, JSON.stringify(payload));
      renderAnalytics(payload);
      if (force) toast('อัปเดตข้อมูล BTC Analytics แล้ว');
    } catch (e) {
      console.error(e);
      if (cached) {
        renderAnalytics(cached);
        if (meta) meta.textContent += ' (ใช้แคชเดิม — อัปเดตไม่สำเร็จ)';
      } else if (meta) {
        meta.textContent = 'โหลดข้อมูลไม่สำเร็จ — ลองกดอัปเดตใหม่ หรือนำเข้าไฟล์ CSV จาก TradingView';
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function importTradingViewCsv(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const lines = String(reader.result).replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
        const head = lines.shift().split(',').map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ''));
        const tIdx = head.findIndex((h) => h === 'time' || h === 'date' || h === 'timestamp');
        const cIdx = head.findIndex((h) => h === 'close' || h === 'price' || h === 'value');
        if (tIdx < 0 || cIdx < 0) throw new Error('ต้องมีคอลัมน์ time/date และ close/price');
        const map = new Map();
        for (const l of lines) {
          const cols = l.split(',');
          const rawT = (cols[tIdx] || '').trim().replace(/^"|"$/g, '');
          const p = parseFloat(cols[cIdx]);
          if (!rawT || !isFinite(p) || p <= 0) continue;
          let d;
          if (/^\d{9,13}$/.test(rawT)) {
            const ms = rawT.length <= 10 ? Number(rawT) * 1000 : Number(rawT);
            d = new Date(ms).toISOString().slice(0, 10);
          } else {
            const dt = new Date(rawT);
            d = isFinite(dt.getTime()) ? dt.toISOString().slice(0, 10) : rawT.slice(0, 10);
          }
          if (/^\d{4}-\d{2}-\d{2}$/.test(d)) map.set(d, p);
        }
        const series = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, p]) => ({ d, p }));
        if (series.length < 30) throw new Error('ข้อมูลใน CSV น้อยเกินไป');
        const payload = { source: 'TradingView CSV', time: Date.now(), series };
        localStorage.setItem(AN_CACHE, JSON.stringify(payload));
        renderAnalytics(payload);
        toast(`นำเข้า ${series.length.toLocaleString('th-TH')} วันจาก CSV แล้ว`);
      } catch (e) {
        alert('นำเข้า CSV ไม่สำเร็จ: ' + e.message);
      }
    };
    reader.readAsText(file);
  }

  /* ---------------- Metrics Computation ---------------- */
  function computeMetrics(series) {
    const n = series.length;
    const dates = series.map((x) => x.d);
    const prices = series.map((x) => x.p);
    const r1 = Array(n).fill(null);
    const r3 = Array(n).fill(null);
    const r5 = Array(n).fill(null);
    const vol = Array(n).fill(null);
    const dd = Array(n).fill(null);
    const logR = Array(n).fill(null);

    let ath = 0;
    for (let i = 0; i < n; i++) {
      if (prices[i] > ath) ath = prices[i];
      dd[i] = ((prices[i] - ath) / ath) * 100;
      if (i > 0) logR[i] = Math.log(prices[i] / prices[i - 1]);
      if (i >= 365) r1[i] = prices[i] / prices[i - 365] - 1;
      if (i >= 1095) r3[i] = Math.pow(prices[i] / prices[i - 1095], 1 / 3) - 1;
      if (i >= 1825) r5[i] = Math.pow(prices[i] / prices[i - 1825], 1 / 5) - 1;
      if (i >= 365) {
        let sum = 0, sumSq = 0;
        for (let k = i - 364; k <= i; k++) { sum += logR[k]; sumSq += logR[k] * logR[k]; }
        const mean = sum / 365;
        const variance = Math.max(0, sumSq / 365 - mean * mean);
        vol[i] = Math.sqrt(variance) * Math.sqrt(365) * 100;
      }
    }

    // Rolling 4Y (1460d) min/max of 1Y returns
    const r1Min4y = Array(n).fill(null);
    const r1Max4y = Array(n).fill(null);
    for (let i = 365; i < n; i++) {
      const start = Math.max(365, i - 1460);
      let mn = Infinity, mx = -Infinity;
      for (let k = start; k <= i; k++) {
        if (r1[k] != null) { if (r1[k] < mn) mn = r1[k]; if (r1[k] > mx) mx = r1[k]; }
      }
      if (isFinite(mn)) { r1Min4y[i] = mn; r1Max4y[i] = mx; }
    }

    // Cycle breakdown
    const cycleStats = CYCLES.map((cy) => {
      const c1 = [], c3 = [], c5 = [];
      let minDd = 0;
      for (let i = 0; i < n; i++) {
        if (dates[i] >= cy.from && dates[i] <= cy.to) {
          if (r1[i] != null) c1.push(r1[i]);
          if (r3[i] != null) c3.push(r3[i]);
          if (r5[i] != null) c5.push(r5[i]);
          if (dd[i] < minDd) minDd = dd[i];
        }
      }
      return { name: cy.name, s1: statsOf(c1), s3: statsOf(c3), s5: statsOf(c5), minDd };
    });

    return { dates, prices, r1, r3, r5, r1Min4y, r1Max4y, vol, dd, cycleStats };
  }

  function sampleIdx(n, maxPts = 750) {
    const step = Math.max(1, Math.ceil(n / maxPts));
    const idx = [];
    for (let i = 0; i < n; i += step) idx.push(i);
    if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
    return idx;
  }

  const toFactor = (r) => (r == null || 1 + r <= 0.01 ? null : 1 + r);
  const logPctTick = (v) => {
    const pct = (v - 1) * 100;
    if (Math.abs(pct) < 0.5) return '0%';
    return (pct > 0 ? '+' : '') + Math.round(pct) + '%';
  };

  /* ---------------- Render All 7 Charts ---------------- */
  function renderAnalytics(payload) {
    const m = computeMetrics(payload.series);
    const n = m.dates.length;
    const lastD = m.dates[n - 1], firstD = m.dates[0];
    const lastP = m.prices[n - 1];
    const l1 = m.r1[n - 1], l3 = m.r3[n - 1], l5 = m.r5[n - 1];

    $a('#anMeta').textContent = `แหล่งข้อมูล: ${payload.source} · ${firstD} ถึง ${lastD} (${n.toLocaleString('th-TH')} วัน) · อัปเดต ${new Date(payload.time).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`;

    $a('#anKpis').innerHTML = `
      <div class="an-kpi"><small>ราคาปิด BTC/USD ล่าสุด</small><b style="color:#f59e0b">${usdStr(lastP)}</b></div>
      <div class="an-kpi"><small>ผลตอบแทนถือ 1 ปี (365d)</small><b class="${l1 >= 0 ? 'pos' : 'neg'}">${pctStr(l1)}</b></div>
      <div class="an-kpi"><small>ถือ 3 ปี (1,095d CAGR)</small><b class="${l3 != null ? (l3 >= 0 ? 'pos' : 'neg') : ''}">${pctStr(l3)}</b></div>
      <div class="an-kpi"><small>ถือ 5 ปี (1,825d CAGR)</small><b class="${l5 != null ? (l5 >= 0 ? 'pos' : 'neg') : ''}">${pctStr(l5)}</b></div>`;

    const idx = sampleIdx(n, 700);
    const labels = idx.map((i) => m.dates[i]);

    // 1. Rolling Returns (Log Scale via 1+r)
    $a('#anB1').innerHTML = `
      <span class="an-badge">1Y: ${pctStr(l1)}</span>
      <span class="an-badge amber">3Y: ${pctStr(l3)}</span>
      <span class="an-badge sky">5Y: ${pctStr(l5)}</span>`;
    drawAnChart('c1', '#anChart1', {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'ถือ 1 ปี', data: idx.map((i) => toFactor(m.r1[i])), borderColor: '#f8fafc', borderWidth: 1.6, pointRadius: 0 },
          { label: 'ถือ 3 ปี (CAGR)', data: idx.map((i) => toFactor(m.r3[i])), borderColor: '#f59e0b', borderWidth: 1.8, pointRadius: 0 },
          { label: 'ถือ 5 ปี (CAGR)', data: idx.map((i) => toFactor(m.r5[i])), borderColor: '#38bdf8', borderWidth: 2, pointRadius: 0 },
        ],
      },
      options: {
        scales: {
          x: { ticks: { maxTicksLimit: 8 } },
          y: { type: 'logarithmic', ticks: { callback: logPctTick } },
        },
        plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.raw != null ? pctStr(c.raw - 1) : '-'}` } } },
      },
    });

    // 2. Histograms (1Y, 3Y, 5Y) with Median pink dashed vertical line
    const BINS = [-0.7, -0.5, -0.3, -0.1, 0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.5, 2.0, 3.0];
    const binLabels = BINS.map((b, i) => (i === 0 ? `<${Math.round(b * 100)}%` : `${Math.round(b * 100)}%`)).concat(['>300%']);
    const medianLinePlugin = {
      id: 'medianLine',
      afterDatasetsDraw(chart) {
        const mx = chart.options.plugins?.medianLine?.binPos;
        if (mx == null) return;
        const { ctx, chartArea, scales } = chart;
        const x = scales.x.getPixelForValue(mx);
        ctx.save();
        ctx.strokeStyle = '#ec4899';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x, chartArea.top);
        ctx.lineTo(x, chartArea.bottom);
        ctx.stroke();
        ctx.restore();
      },
    };
    const renderHist = (key, canvasSel, statSel, arr, title, color) => {
      const st = statsOf(arr);
      if (!st) {
        $a(statSel).innerHTML = `<b>${title}</b><br><span class="muted">ข้อมูลยังไม่ครบ</span>`;
        drawAnChart(key, canvasSel, null);
        return;
      }
      const counts = Array(BINS.length + 1).fill(0);
      for (const v of arr) {
        if (v == null || !isFinite(v)) continue;
        let b = BINS.findIndex((edge) => v < edge);
        if (b < 0) b = BINS.length;
        counts[b]++;
      }
      let medBin = BINS.findIndex((edge) => st.med < edge);
      if (medBin < 0) medBin = BINS.length;
      $a(statSel).innerHTML = `<b>${title}</b><br><span style="color:#ef4444">ขาดทุน ${st.lossPct.toFixed(1)}% ของทุกช่วง</span><br><span style="color:#ec4899">ค่ากลาง ${pctStr(st.med)} ต่อปี</span>`;
      drawAnChart(key, canvasSel, {
        type: 'bar',
        plugins: [medianLinePlugin],
        data: { labels: binLabels, datasets: [{ label: title, data: counts, backgroundColor: color, borderRadius: 2 }] },
        options: {
          plugins: {
            legend: { display: false },
            medianLine: { binPos: medBin },
            tooltip: { callbacks: { label: (c) => `${c.raw} วัน` } },
          },
          scales: { x: { ticks: { maxTicksLimit: 7, font: { size: 10 } } }, y: { display: false } },
        },
      });
    };
    renderHist('h1', '#anChart2a', '#anStat2a', m.r1, 'ถือ 1 ปี', '#f8fafc');
    renderHist('h3', '#anChart2b', '#anStat2b', m.r3, 'ถือ 3 ปี', '#f59e0b');
    renderHist('h5', '#anChart2c', '#anStat2c', m.r5, 'ถือ 5 ปี', '#38bdf8');

    // 3. 1Y Rolling Return + 4Y Min-Max Band
    const lMin4 = m.r1Min4y[n - 1], lMax4 = m.r1Max4y[n - 1];
    $a('#anB3').innerHTML = `
      <span class="an-badge green">สูงสุด 4Y: ${pctStr(lMax4)}</span>
      <span class="an-badge red">ต่ำสุด 4Y: ${pctStr(lMin4)}</span>`;
    drawAnChart('c3', '#anChart3', {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: '4Y Max', data: idx.map((i) => toFactor(m.r1Max4y[i])), borderColor: 'rgba(34,197,94,.45)', borderWidth: 1, pointRadius: 0, fill: '+1', backgroundColor: 'rgba(56,189,248,.16)' },
          { label: '4Y Min', data: idx.map((i) => toFactor(m.r1Min4y[i])), borderColor: 'rgba(239,68,68,.45)', borderWidth: 1, pointRadius: 0, fill: false },
          { label: 'ถือ 1 ปี', data: idx.map((i) => toFactor(m.r1[i])), borderColor: '#f8fafc', borderWidth: 1.8, pointRadius: 0, fill: false },
        ],
      },
      options: {
        scales: { x: { ticks: { maxTicksLimit: 8 } }, y: { type: 'logarithmic', ticks: { callback: logPctTick } } },
        plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.raw != null ? pctStr(c.raw - 1) : '-'}` } } },
      },
    });

    // 4. Horizontal Box Plot (Min-Max thin, P10-P90 thick, Median black tick)
    const boxRows = [];
    for (const cy of m.cycleStats) {
      if (cy.s1) boxRows.push({ label: `${cy.name} (1Y)`, st: cy.s1, color: '#f8fafc' });
      if (cy.s3) boxRows.push({ label: `${cy.name} (3Y)`, st: cy.s3, color: '#f59e0b' });
      if (cy.s5) boxRows.push({ label: `${cy.name} (5Y)`, st: cy.s5, color: '#38bdf8' });
    }
    const medianTickPlugin = {
      id: 'boxMedianTick',
      afterDatasetsDraw(chart) {
        const { ctx, scales } = chart;
        const meta = chart.getDatasetMeta(1);
        ctx.save();
        ctx.strokeStyle = '#0a0a0a';
        ctx.lineWidth = 2.5;
        boxRows.forEach((r, i) => {
          const bar = meta.data[i];
          if (!bar) return;
          const x = scales.x.getPixelForValue(toFactor(r.st.med));
          ctx.beginPath();
          ctx.moveTo(x, bar.y - 7);
          ctx.lineTo(x, bar.y + 7);
          ctx.stroke();
        });
        ctx.restore();
      },
    };
    drawAnChart('c4', '#anChart4', {
      type: 'bar',
      plugins: [medianTickPlugin],
      data: {
        labels: boxRows.map((r) => r.label),
        datasets: [
          { label: 'Min–Max', data: boxRows.map((r) => [toFactor(r.st.min), toFactor(r.st.max)]), backgroundColor: boxRows.map((r) => r.color + '55'), barThickness: 3, grouped: false },
          { label: 'P10–P90', data: boxRows.map((r) => [toFactor(r.st.p10), toFactor(r.st.p90)]), backgroundColor: boxRows.map((r) => r.color), barThickness: 12, grouped: false, borderRadius: 3 },
        ],
      },
      options: {
        indexAxis: 'y',
        scales: { x: { type: 'logarithmic', ticks: { callback: logPctTick } } },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (c) => {
                const s = boxRows[c.dataIndex].st;
                return c.datasetIndex === 1
                  ? `P10: ${pctStr(s.p10)} | กลาง: ${pctStr(s.med)} | P90: ${pctStr(s.p90)}`
                  : `Min: ${pctStr(s.min)} | Max: ${pctStr(s.max)}`;
              },
            },
          },
        },
      },
    });

    // 5. $100 invested for 1 year by 4Y cycle (Best / Median / Worst)
    const activeCycles = m.cycleStats.filter((c) => c.s1);
    drawAnChart('c5', '#anChart5', {
      type: 'line',
      data: {
        labels: activeCycles.map((c) => c.name),
        datasets: [
          { label: 'ดีสุด (Best)', data: activeCycles.map((c) => 100 * (1 + c.s1.max)), borderColor: '#22c55e', backgroundColor: '#22c55e', borderWidth: 2, pointRadius: 4 },
          { label: 'ค่ากลาง (Median)', data: activeCycles.map((c) => 100 * (1 + c.s1.med)), borderColor: '#f8fafc', borderDash: [5, 4], borderWidth: 2, pointRadius: 4 },
          { label: 'แย่สุด (Worst)', data: activeCycles.map((c) => Math.max(1, 100 * (1 + c.s1.min))), borderColor: '#ef4444', backgroundColor: '#ef4444', borderWidth: 2, pointRadius: 4 },
          { label: 'ทุน $100', data: activeCycles.map(() => 100), borderColor: '#525252', borderDash: [3, 3], borderWidth: 1, pointRadius: 0 },
        ],
      },
      options: {
        scales: { y: { type: 'logarithmic', ticks: { callback: (v) => '$' + Math.round(v) } } },
        plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${usdStr(c.raw)}` } } },
      },
    });

    // 6. Volatility (365d annualized)
    const curVol = m.vol[n - 1];
    $a('#anB6').innerHTML = `<span class="an-badge sky">ปัจจุบัน: ${curVol != null ? curVol.toFixed(1) + '%' : '-'}</span>`;
    drawAnChart('c6', '#anChart6', {
      type: 'line',
      data: {
        labels,
        datasets: [{ label: 'ความผันผวนต่อปี (%)', data: idx.map((i) => m.vol[i]), borderColor: '#f8fafc', backgroundColor: 'rgba(56,189,248,.22)', fill: true, borderWidth: 1.8, pointRadius: 0 }],
      },
      options: {
        scales: { x: { ticks: { maxTicksLimit: 8 } }, y: { beginAtZero: true, ticks: { callback: (v) => v + '%' } } },
        plugins: { tooltip: { callbacks: { label: (c) => `Volatility: ${c.raw != null ? c.raw.toFixed(1) + '%' : '-'}` } } },
      },
    });

    // 7. Drawdown from ATH (0% top, -100% bottom)
    const curDd = m.dd[n - 1];
    const ddBadges = m.cycleStats
      .filter((c) => c.minDd < 0)
      .map((c) => `<span class="an-badge red">${c.name}: ${c.minDd.toFixed(1)}%</span>`)
      .join('');
    $a('#anB7').innerHTML = ddBadges + `<span class="an-badge amber">ปัจจุบัน: ${curDd.toFixed(1)}%</span>`;
    drawAnChart('c7', '#anChart7', {
      type: 'line',
      data: {
        labels,
        datasets: [{ label: 'Drawdown จากจุดสูงสุด (%)', data: idx.map((i) => m.dd[i]), borderColor: '#ef4444', backgroundColor: 'rgba(239,68,68,.28)', fill: 'start', borderWidth: 1.6, pointRadius: 0 }],
      },
      options: {
        scales: { x: { ticks: { maxTicksLimit: 10 } }, y: { max: 0, min: -100, ticks: { callback: (v) => v + '%' } } },
        plugins: { tooltip: { callbacks: { label: (c) => `Drawdown: ${c.raw != null ? c.raw.toFixed(1) + '%' : '-'}` } } },
      },
    });
  }

  /* ---------------- Bindings ---------------- */
  function initAnalytics() {
    $('#tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab="analytics"]');
      if (b && !anLoaded) { anLoaded = true; loadHistory(false); }
    });
    $a('#btnAnRefresh')?.addEventListener('click', () => loadHistory(true));
    $a('#anCsvFile')?.addEventListener('change', (e) => {
      if (e.target.files[0]) importTradingViewCsv(e.target.files[0]);
      e.target.value = '';
    });
    if ($a('#tab-analytics')?.classList.contains('active')) {
      anLoaded = true;
      loadHistory(false);
    }
  }

  initAnalytics();
})();
