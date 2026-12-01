// ads-daily.js - Ads dia a dia: filtros, resumo, linhas por métrica e tabela por grupo.
// Cada dia de cada canal é um documento "AAAA-MM-DD_canal" na coleção marketing_ads_daily
// do Firestore. Importar um dia que já existe substitui só aquele dia e canal.

(function () {
  const COLLECTION = "marketing_ads_daily";
  const CHANNELS = { google: "Google Ads", meta: "Meta Ads", linkedin: "LinkedIn Ads", chatgpt: "ChatGPT Ads" };
  const FIELDS = ["impressoes", "cliques", "custo", "conversoes"];
  const SALES = ["leads", "agendados", "desqualificados"]; // opcionais, vêm do Bitrix
  const CSV_HEADER = ["data", "canal", "campanha", "grupo", ...FIELDS];
  const LINE = "#1F3DFF";
  // Cores da comparação conferidas para daltonismo; cada grupo mantém a sua enquanto estiver marcado.
  const SERIES = ["#1F3DFF", "#C2620A", "#00A3A3", "#8E24AA"];
  const DAY = 864e5;
  const narrow = window.matchMedia("(max-width: 760px)");

  const ratio = (a, b) => (b > 0 ? a / b : null);
  // "better" diz se subir é bom; null = só informa.
  const METRICS = [
    { key: "custo", label: "Gasto", format: "money", better: null, calc: (t) => t.custo },
    { key: "cliques", label: "Cliques", format: "int", better: "higher", calc: (t) => t.cliques },
    { key: "cpc", label: "Custo por clique", format: "money", better: "lower", calc: (t) => ratio(t.custo, t.cliques) },
    { key: "ctr", label: "CTR", format: "percent", better: "higher", calc: (t) => (t.impressoes > 0 ? (t.cliques / t.impressoes) * 100 : null) },
    { key: "conversoes", label: "Pedidos", format: "int", better: "higher", calc: (t) => t.conversoes },
    { key: "cpl", label: "Custo por pedido", format: "money", better: "lower", calc: (t) => ratio(t.custo, t.conversoes) },
  ];
  // O custo por pedido de um dia só engana (quase todo dia tem zero pedido): fica só no resumo.
  const CHARTS = [...METRICS.filter((m) => m.key !== "cpl")];
  CHARTS.splice(1, 0, { key: "impressoes", label: "Impressões", format: "int", better: "higher", calc: (t) => t.impressoes });

  const SALES_METRICS = [
    { key: "leads", label: "Leads no Bitrix", format: "int", calc: (t) => t.leads },
    { key: "agendados", label: "Agendaram", format: "int", calc: (t) => t.agendados },
    { key: "desqualificados", label: "Desqualificados", format: "int", calc: (t) => t.desqualificados },
    { key: "cplead", label: "Custo por lead", format: "money", calc: (t) => ratio(t.custo, t.leads) },
    { key: "cpagenda", label: "Custo por agendamento", format: "money", calc: (t) => ratio(t.custo, t.agendados) },
  ];

  const events = {}; // { id: { date, text } }
  const picked = [null, null, null, null]; // grupos no gráfico de comparação
  let pickedByUser = false;
  let compareMetric = "cliques";
  const days = {}; // { "2026-11-26_google": { date, channel, rows: [] } }
  let loaded = false;
  let loadFailed = false;
  const filter = { range: "30", from: "", to: "", channel: "todos", campaign: "todas", group: "todos" };

  const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const num = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
  function fmt(value, format) {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    if (format === "money") return money.format(value);
    if (format === "percent") return `${num.format(value)}%`;
    return num.format(value);
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const toTime = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
  const toIso = (time) => new Date(time).toISOString().slice(0, 10);
  const short = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const WEEK = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  const weekday = (iso) => WEEK[new Date(toTime(iso)).getUTCDay()];
  const isWeekend = (iso) => ["sáb", "dom"].includes(weekday(iso));

  function allRows() {
    return Object.values(days).flatMap((d) => d.rows.map((r) => ({ ...r, data: d.date, canal: d.channel })));
  }
  const emptyTotals = () => Object.fromEntries([...FIELDS, ...SALES].map((f) => [f, 0]));
  function sum(rows) {
    return rows.reduce((t, r) => { [...FIELDS, ...SALES].forEach((f) => { t[f] += r[f] || 0; }); return t; }, emptyTotals());
  }
  function applyDimensions(rows) {
    return rows.filter((r) =>
      (filter.channel === "todos" || r.canal === filter.channel) &&
      (filter.campaign === "todas" || r.campanha === filter.campaign) &&
      (filter.group === "todos" || r.grupo === filter.group));
  }
  // O período termina no último dia importado, para um dia ainda não lido não parecer queda.
  function period() {
    const dates = [...new Set(Object.values(days).filter((d) => filter.channel === "todos" || d.channel === filter.channel).map((d) => d.date))].sort();
    if (!dates.length) return null;
    const first = dates[0];
    const last = dates[dates.length - 1];
    if (filter.range === "tudo") return { from: first, to: last, dates };
    if (filter.range === "datas") {
      const from = filter.from || first;
      const to = filter.to || last;
      return from <= to ? { from, to, dates } : { from: to, to: from, dates };
    }
    const from = toIso(toTime(last) - (Number(filter.range) - 1) * DAY);
    return { from: from < first ? first : from, to: last, dates };
  }
  const inside = (rows, from, to) => rows.filter((r) => r.data >= from && r.data <= to);

  // ---- Resumo -----------------------------------------------------------------
  function previousPeriod(p) {
    const length = Math.round((toTime(p.to) - toTime(p.from)) / DAY) + 1;
    const to = toIso(toTime(p.from) - DAY);
    const from = toIso(toTime(p.from) - length * DAY);
    // Só compara se todos os dias do período anterior foram importados.
    let covered = 0;
    for (let t = toTime(from); t <= toTime(to); t += DAY) if (p.dates.includes(toIso(t))) covered += 1;
    return covered === length ? { from, to } : null;
  }
  function renderSummary(rows, p) {
    const box = document.getElementById("adsd-summary");
    const now = sum(inside(rows, p.from, p.to));
    const prevRange = previousPeriod(p);
    const prev = prevRange ? sum(inside(rows, prevRange.from, prevRange.to)) : null;
    box.innerHTML = METRICS.map((m) => {
      const value = m.calc(now);
      const before = prev ? m.calc(prev) : null;
      let note = `<span class="ads-delta neutral">Sem período anterior completo</span>`;
      if (value !== null && before !== null && before > 0) {
        const change = ((value - before) / before) * 100;
        const tone = !m.better || Math.abs(change) < 0.05 ? "neutral" : (m.better === "higher") === (change > 0) ? "good" : "bad";
        const arrow = change > 0 ? "▲" : change < 0 ? "▼" : "■";
        note = `<span class="ads-delta ${tone}">${arrow} ${num.format(Math.abs(change))}% vs. ${short(prevRange.from)} a ${short(prevRange.to)}</span>`;
      } else if (prev) {
        note = `<span class="ads-delta neutral">Sem base para comparar</span>`;
      }
      return `<div class="ads-metric"><span class="ads-metric-label">${m.label}</span><div class="ads-metric-value">${fmt(value, m.format)}</div>${note}</div>`;
    }).join("");
  }

  // ---- Gráficos ---------------------------------------------------------------
  function trend(points, metric) {
    const valid = points.map((p, i) => [i, p.value]).filter(([, v]) => v !== null);
    const few = valid.length < 7 || (metric.key === "conversoes" && valid.reduce((s, [, v]) => s + v, 0) < 5);
    if (few) return { text: metric.key === "conversoes" ? "Poucos pedidos para dizer a tendência" : "Poucos dias para dizer a tendência", tone: 0 };
    const mx = valid.reduce((s, [x]) => s + x, 0) / valid.length;
    const my = valid.reduce((s, [, y]) => s + y, 0) / valid.length;
    const den = valid.reduce((s, [x]) => s + (x - mx) ** 2, 0);
    const slope = valid.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / den;
    const change = my > 0 ? (slope * (valid[valid.length - 1][0] - valid[0][0])) / my : 0;
    if (Math.abs(change) < 0.15) return { text: "■ Estável no período", tone: 0 };
    return change > 0 ? { text: "▲ Subindo no período", tone: 1 } : { text: "▼ Caindo no período", tone: -1 };
  }
  function niceMax(value) {
    if (value <= 0) return 1;
    const pow = 10 ** Math.floor(Math.log10(value));
    return [1, 2, 2.5, 5, 10].map((k) => k * pow).find((k) => k >= value);
  }
  function buildChart(metric, points, lines) {
    const small = narrow.matches;
    const W = small ? 380 : lines ? 1120 : 560, H = small ? 240 : lines ? 300 : 220, L = small ? 60 : 58, R = small ? 22 : 16, T = 14, B = 34;
    const all = lines || [{ name: metric.label, color: LINE, points }];
    const values = all.flatMap((l) => l.points.map((p) => p.value)).filter((v) => v !== null);
    const max = metric.format === "int" ? Math.max(4, Math.ceil(niceMax(Math.max(0, ...values)) / 4) * 4) : niceMax(Math.max(0, ...values));
    const x = (i) => (points.length === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (points.length - 1));
    const y = (v) => H - B - (v / max) * (H - T - B);
    const step = points.length > 1 ? (W - L - R) / (points.length - 1) : W - L - R;
    const weekend = points.map((p, i) => (isWeekend(p.date)
      ? `<rect x="${Math.max(L, x(i) - step / 2).toFixed(1)}" y="${T}" width="${(Math.min(W - R, x(i) + step / 2) - Math.max(L, x(i) - step / 2)).toFixed(1)}" height="${H - T - B}" fill="#EEF2FF"/>` : "")).join("");
    const grid = [0, 0.25, 0.5, 0.75, 1].map((k) => `<line x1="${L}" x2="${W - R}" y1="${y(max * k)}" y2="${y(max * k)}" stroke="#E2E8F4"/><text x="${L - 8}" y="${y(max * k) + 4}" text-anchor="end">${metric.format === "money" ? "R$ " + num.format(max * k) : fmt(max * k, metric.format)}</text>`).join("");
    const every = Math.max(1, Math.ceil(points.length / (small ? 5 : 7)));
    const labels = points.map((p, i) => (i % every === 0 ? `<text x="${x(i)}" y="${H - 12}" text-anchor="middle">${short(p.date)}</text>` : "")).join("");
    const marks = points.map((p, i) => (eventsOn(p.date).length
      ? `<line x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${H - B}" stroke="#0A1A5C" stroke-dasharray="2 4"/><path d="M${x(i) - 5} ${T - 8}h10l-5 8z" fill="#0A1A5C"/>` : "")).join("");
    const drawn = all.map((l) => {
      let path = "", pen = false;
      l.points.forEach((p, i) => {
        if (p.value === null) { pen = false; return; }
        path += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`;
        pen = true;
      });
      const dots = points.length > 31 ? "" : l.points.map((p, i) => (p.value === null ? "" : `<circle cx="${x(i)}" cy="${y(p.value)}" r="4" fill="${l.color}" stroke="#fff" stroke-width="2"/>`)).join("");
      return `<path d="${path}" fill="none" stroke="${l.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${dots}`;
    }).join("");
    const card = document.createElement("figure");
    card.className = lines ? "adsd-chart adsd-chart-wide" : "adsd-chart";
    const t = lines ? { text: "", tone: 0 } : trend(points, metric);
    const tone = t.tone === 0 || !metric.better ? "neutral" : (t.tone > 0) === (metric.better === "higher") ? "good" : "bad";
    card.innerHTML = `<figcaption><strong>${metric.label} por dia</strong>${lines ? `<span class="adsd-legend">${lines.map((l) => `<span><i style="background:${l.color}"></i>${esc(l.name)}</span>`).join("")}</span>` : `<span class="ads-delta ${tone}">${t.text}</span>`}</figcaption>
      <svg viewBox="0 0 ${W} ${H}" role="img" tabindex="0" aria-label="${metric.label} por dia, de ${short(points[0].date)} a ${short(points[points.length - 1].date)}. ${t.text}.">
        ${weekend}${grid}${labels}${marks}${drawn}
        <line class="adsd-cross" y1="${T}" y2="${H - B}" stroke="#8D9BBF" stroke-dasharray="3 3" visibility="hidden"/>
      </svg><div class="adsd-tip" hidden></div>`;
    const svg = card.querySelector("svg"), cross = card.querySelector(".adsd-cross"), tip = card.querySelector(".adsd-tip");
    let index = points.length - 1;
    function show(i) {
      index = Math.max(0, Math.min(points.length - 1, i));
      const p = points[index];
      cross.setAttribute("x1", x(index)); cross.setAttribute("x2", x(index)); cross.setAttribute("visibility", "visible");
      tip.hidden = false;
      tip.innerHTML = `${lines ? lines.map((l) => `<span class="adsd-tip-row"><i style="background:${l.color}"></i>${esc(l.name)}: <b>${fmt(l.points[index].value, metric.format)}</b></span>`).join("") : `<strong>${fmt(p.value, metric.format)}</strong>`}${short(p.date)}, ${weekday(p.date)}${p.missing ? " · dia não importado" : ""}${eventsOn(p.date).map((e) => `<span class="adsd-tip-event">▼ ${esc(e.text)}</span>`).join("")}`;
      tip.style.left = `${Math.max(18, Math.min(82, (x(index) / W) * 100))}%`;
    }
    const hide = () => { cross.setAttribute("visibility", "hidden"); tip.hidden = true; };
    svg.addEventListener("pointermove", (e) => {
      const box = svg.getBoundingClientRect();
      const px = ((e.clientX - box.left) / box.width) * W;
      show(points.length === 1 ? 0 : Math.round((px - L) / step));
    });
    svg.addEventListener("pointerleave", hide);
    svg.addEventListener("focus", () => show(index));
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") { show(index - 1); e.preventDefault(); }
      if (e.key === "ArrowRight") { show(index + 1); e.preventDefault(); }
    });
    return card;
  }
  const eventsOn = (date) => Object.values(events).filter((e) => e.date === date);
  const groupKey = (r) => `${r.campanha}|${r.grupo}`;
  function renderCompare(rows, p) {
    const select = document.getElementById("adsd-metric");
    if (!select.options.length) select.innerHTML = CHARTS.map((c) => `<option value="${c.key}">${c.label}</option>`).join("");
    select.value = compareMetric;
    const spent = {};
    inside(rows, p.from, p.to).forEach((r) => { spent[groupKey(r)] = (spent[groupKey(r)] || 0) + r.custo; });
    const keys = Object.keys(spent).sort((a, b) => spent[b] - spent[a]);
    if (!pickedByUser) picked.forEach((_, i) => { picked[i] = keys[i] && spent[keys[i]] > 0 ? keys[i] : null; });
    const label = (key) => { const [c, g] = key.split("|"); return keys.filter((k) => k.split("|")[1] === g).length > 1 ? `${g} (${c})` : g; };
    const full = picked.every(Boolean);
    document.getElementById("adsd-chips").innerHTML = keys.map((key) => {
      const slot = picked.indexOf(key);
      return `<button type="button" class="adsd-chip" data-key="${esc(key)}" aria-pressed="${slot >= 0}" ${slot < 0 && full ? "disabled" : ""}>${slot >= 0 ? `<i style="background:${SERIES[slot]}"></i>` : ""}${esc(label(key))}</button>`;
    }).join("");
    document.querySelectorAll("#adsd-chips .adsd-chip").forEach((chip) => chip.addEventListener("click", () => {
      const key = chip.dataset.key, slot = picked.indexOf(key);
      pickedByUser = true;
      if (slot >= 0) picked[slot] = null;
      else if (picked.includes(null)) picked[picked.indexOf(null)] = key;
      render();
      [...document.querySelectorAll("#adsd-chips .adsd-chip")].find((c) => c.dataset.key === key)?.focus();
    }));
    const metric = CHARTS.find((c) => c.key === compareMetric);
    const lines = picked.map((key, i) => (key && keys.includes(key) ? {
      name: label(key), color: SERIES[i],
      points: series(rows.filter((r) => groupKey(r) === key), p).map((d) => ({ date: d.date, missing: d.missing, value: d.missing ? null : metric.calc(d.totals) })),
    } : null)).filter(Boolean);
    const box = document.getElementById("adsd-compare");
    box.innerHTML = "";
    if (lines.length) box.appendChild(buildChart(metric, lines[0].points, lines));
    else box.innerHTML = `<p class="ads-empty">Escolha pelo menos um grupo acima.</p>`;
  }
  function renderSales(rows, p) {
    const box = document.getElementById("adsd-sales");
    const inRange = inside(rows, p.from, p.to);
    const known = inRange.filter((r) => SALES.some((f) => Number.isFinite(r[f])));
    if (!known.length) { box.innerHTML = ""; return; }
    const t = sum(inRange);
    box.innerHTML = `<h4 class="adsd-subtitle">O que o comercial recebeu</h4><div class="adsd-summary adsd-summary-5">${SALES_METRICS.map((m) => `<div class="ads-metric"><span class="ads-metric-label">${m.label}</span><div class="ads-metric-value">${fmt(m.calc(t), m.format)}</div></div>`).join("")}</div>`;
  }
  function renderEvents() {
    const list = Object.values(events).sort((a, b) => b.date.localeCompare(a.date));
    document.getElementById("adsd-events").innerHTML = list.map((e) => `<li><strong>${short(e.date)}</strong> ${esc(e.text)}</li>`).join("") || "<li>Nenhuma mudança marcada.</li>";
  }
  async function saveEvent() {
    const date = document.getElementById("adsd-event-date").value, text = document.getElementById("adsd-event-text").value.trim(), msg = document.getElementById("adsd-event-msg");
    if (!date || !text) { msg.textContent = "Preencha o dia e o que mudou."; return; }
    const id = `evento_${date}_${Date.now()}`, event = { type: "evento", date, text };
    try {
      await window.db.collection(COLLECTION).doc(id).set({ ...event, updatedAt: Date.now() });
      events[id] = event;
      document.getElementById("adsd-event-text").value = "";
      msg.textContent = "Marcado.";
      render();
    } catch (error) {
      console.error("Erro ao marcar mudança:", error);
      msg.textContent = "Não foi possível salvar a marca.";
    }
  }
  function series(rows, p) {
    const list = [];
    for (let t = toTime(p.from); t <= toTime(p.to); t += DAY) {
      const date = toIso(t);
      const missing = !p.dates.includes(date);
      list.push({ date, missing, totals: sum(rows.filter((r) => r.data === date)) });
    }
    return list;
  }
  function renderCharts(list) {
    const box = document.getElementById("adsd-charts");
    box.innerHTML = "";
    CHARTS.forEach((m) => box.appendChild(buildChart(m, list.map((d) => ({ date: d.date, missing: d.missing, value: d.missing ? null : m.calc(d.totals) })))));
  }

  // ---- Tabelas ----------------------------------------------------------------
  function table(firstLabel, lines) {
    return `<div class="ads-table-wrap"><table class="ads-table adsd-table"><thead><tr><th scope="col">${firstLabel}</th>${METRICS.map((m) => `<th scope="col">${m.label}</th>`).join("")}</tr></thead><tbody>${lines.map(([label, t]) => `<tr><th scope="row">${label}</th>${METRICS.map((m) => `<td>${t ? fmt(m.calc(t), m.format) : "—"}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }
  function renderTables(rows, p, list) {
    const groups = {};
    inside(rows, p.from, p.to).forEach((r) => {
      const key = `${r.campanha}|${r.grupo}`;
      (groups[key] = groups[key] || []).push(r);
    });
    const lines = Object.entries(groups).map(([key, r]) => { const [c, g] = key.split("|"); return [`${esc(g)}<small>${esc(c)}</small>`, sum(r)]; }).sort((a, b) => b[1].custo - a[1].custo);
    document.getElementById("adsd-groups").innerHTML = table("Grupo", lines);
    document.getElementById("adsd-days").innerHTML = table("Dia", [...list].reverse().map((d) => [`${short(d.date)} ${weekday(d.date)}${d.missing ? "<small>não importado</small>" : ""}`, d.missing ? null : d.totals]));
  }

  // ---- Filtros ----------------------------------------------------------------
  function renderFilters() {
    const rows = allRows();
    const options = (id, first, list, value) => {
      const el = document.getElementById(id);
      el.innerHTML = `<option value="${first[0]}">${first[1]}</option>` + list.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
      el.value = value;
      return el.value === value;
    };
    const unique = (list) => [...new Set(list)].sort((a, b) => a.localeCompare(b, "pt-BR"));
    const channels = unique(rows.map((r) => r.canal));
    if (!options("adsd-channel", ["todos", "Todos os canais"], channels.map((c) => [c, CHANNELS[c] || c]), filter.channel)) filter.channel = "todos";
    const byChannel = rows.filter((r) => filter.channel === "todos" || r.canal === filter.channel);
    if (!options("adsd-campaign", ["todas", "Todas as campanhas"], unique(byChannel.map((r) => r.campanha)).map((c) => [c, c]), filter.campaign)) {
      filter.campaign = "todas"; document.getElementById("adsd-campaign").value = "todas";
    }
    const byCampaign = byChannel.filter((r) => filter.campaign === "todas" || r.campanha === filter.campaign);
    if (!options("adsd-group", ["todos", "Todos os grupos"], unique(byCampaign.map((r) => r.grupo)).map((g) => [g, g]), filter.group)) {
      filter.group = "todos"; document.getElementById("adsd-group").value = "todos";
    }
    document.getElementById("adsd-range").value = filter.range;
    document.getElementById("adsd-dates").hidden = filter.range !== "datas";
  }
  function render() {
    if (!document.getElementById("adsd-summary")) return;
    renderFilters();
    const p = period();
    const empty = document.getElementById("adsd-empty"), content = document.getElementById("adsd-content"), note = document.getElementById("adsd-note");
    content.hidden = !p;
    empty.hidden = !!p;
    if (!p) {
      empty.textContent = loadFailed ? "Não foi possível carregar os dados do dia a dia. Recarregue a página; se continuar, confira a permissão da coleção marketing_ads_daily no Firebase."
        : loaded ? "Nenhum dia importado ainda. Use “Importar dados” abaixo." : "Carregando…";
      note.textContent = "";
      return;
    }
    if (filter.range === "datas") { document.getElementById("adsd-from").value = p.from; document.getElementById("adsd-to").value = p.to; }
    const rows = applyDimensions(allRows());
    const list = series(rows, p);
    const gaps = list.filter((d) => d.missing).length;
    note.textContent = `De ${short(p.from)} a ${short(p.to)}. Último dia importado: ${short(p.dates[p.dates.length - 1])}.${gaps ? ` ${gaps} dia(s) sem dados.` : ""} Faixa clara = fim de semana; ▼ = dia de mudança.`;
    renderSummary(rows, p);
    renderSales(rows, p);
    renderCompare(rows, p);
    renderCharts(list);
    renderEvents();
    renderTables(rows, p, list);
  }

  // ---- Importação -------------------------------------------------------------
  function parseNumber(text) {
    let s = String(text).replace(/R\$|\s/g, "");
    if (s === "" || s === "—" || s === "-") return 0;
    if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  function parseCsv(text) {
    const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return { errors: ["Cole o cabeçalho e pelo menos uma linha."], docs: {} };
    const sep = lines[0].includes(";") ? ";" : lines[0].includes("\t") ? "\t" : ",";
    const header = lines[0].split(sep).map((h) => h.trim().toLowerCase());
    const missing = CSV_HEADER.filter((h) => !header.includes(h));
    if (missing.length) return { errors: [`Faltam colunas: ${missing.join(", ")}.`], docs: {} };
    const errors = [], docs = {}, seen = new Set();
    lines.slice(1).forEach((line, i) => {
      const cells = line.split(sep).map((c) => c.trim().replace(/^"|"$/g, ""));
      const n = i + 2;
      if (cells.length !== header.length) { errors.push(`Linha ${n}: ${cells.length} colunas, esperado ${header.length}.`); return; }
      const get = (h) => cells[header.indexOf(h)];
      const date = get("data"), channel = get("canal").toLowerCase();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || toIso(toTime(date)) !== date) { errors.push(`Linha ${n}: data inválida (use AAAA-MM-DD).`); return; }
      if (!CHANNELS[channel]) { errors.push(`Linha ${n}: canal "${channel}" não existe.`); return; }
      if (!get("campanha") || !get("grupo")) { errors.push(`Linha ${n}: campanha e grupo são obrigatórios.`); return; }
      const row = { campanha: get("campanha"), grupo: get("grupo") };
      for (const f of FIELDS) {
        row[f] = parseNumber(get(f));
        if (row[f] === null) { errors.push(`Linha ${n}: "${f}" não é um número.`); return; }
      }
      for (const f of SALES) {
        if (!header.includes(f) || get(f) === "") continue;
        row[f] = parseNumber(get(f));
        if (row[f] === null) { errors.push(`Linha ${n}: "${f}" não é um número.`); return; }
      }
      const unique = [date, channel, row.campanha, row.grupo].join("|");
      if (seen.has(unique)) { errors.push(`Linha ${n}: repetida (${short(date)}, ${row.grupo}).`); return; }
      seen.add(unique);
      const id = `${date}_${channel}`;
      (docs[id] = docs[id] || { date, channel, rows: [] }).rows.push(row);
    });
    return { errors, docs };
  }
  function previewImport() {
    const out = document.getElementById("adsd-preview"), save = document.getElementById("adsd-save");
    const { errors, docs } = parseCsv(document.getElementById("adsd-csv").value);
    const ids = Object.keys(docs).sort();
    save.disabled = errors.length > 0 || ids.length === 0;
    if (errors.length) { out.innerHTML = `<p class="adsd-error">Nada foi salvo. Corrija:</p><ul>${errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`; return null; }
    const t = sum(ids.flatMap((id) => docs[id].rows));
    const replaced = ids.filter((id) => days[id]).length;
    out.innerHTML = `<p><strong>${ids.length} dia(s)</strong>: ${fmt(t.custo, "money")}, ${fmt(t.cliques)} cliques, ${fmt(t.conversoes)} pedido(s).${replaced ? ` ${replaced} dia(s) já existem e serão substituídos.` : ""}</p>`;
    return docs;
  }
  async function saveImport() {
    const docs = previewImport();
    if (!docs) return;
    const button = document.getElementById("adsd-save"), out = document.getElementById("adsd-preview");
    button.disabled = true;
    try {
      const batch = window.db.batch();
      Object.entries(docs).forEach(([id, d]) => batch.set(window.db.collection(COLLECTION).doc(id), { ...d, updatedAt: Date.now() }));
      await batch.commit();
      Object.assign(days, docs);
      loaded = true;
      loadFailed = false;
      document.getElementById("adsd-csv").value = "";
      out.innerHTML = `<p class="adsd-ok">Salvo: ${Object.keys(docs).length} dia(s).</p>`;
      render();
    } catch (error) {
      console.error("Erro ao salvar Ads dia a dia:", error);
      out.innerHTML = `<p class="adsd-error">Não foi possível salvar. Nenhum dia foi gravado.</p>`;
      button.disabled = false;
    }
  }

  async function load() {
    try {
      const snapshot = await window.db.collection(COLLECTION).get();
      snapshot.forEach((doc) => {
        const d = doc.data();
        if (d && d.type === "evento") events[doc.id] = { date: d.date, text: d.text };
        else if (d && d.date && d.channel && Array.isArray(d.rows)) days[doc.id] = { date: d.date, channel: d.channel, rows: d.rows };
      });
      loaded = true;
      loadFailed = false;
    } catch (error) {
      console.error("Erro ao carregar Ads dia a dia:", error);
      loadFailed = true;
    }
  }
  // Chamado pelo ads.js quando a página de Ads abre.
  window.openAdsDaily = async function () {
    render();
    if (!loaded) {
      await load();
      render();
    }
  };

  document.addEventListener("DOMContentLoaded", () => {
    const on = (id, event, fn) => document.getElementById(id)?.addEventListener(event, fn);
    on("adsd-range", "change", (e) => { filter.range = e.target.value; render(); });
    on("adsd-from", "change", (e) => { filter.from = e.target.value; render(); });
    on("adsd-to", "change", (e) => { filter.to = e.target.value; render(); });
    on("adsd-channel", "change", (e) => { filter.channel = e.target.value; filter.campaign = "todas"; filter.group = "todos"; render(); });
    on("adsd-campaign", "change", (e) => { filter.campaign = e.target.value; filter.group = "todos"; render(); });
    on("adsd-group", "change", (e) => { filter.group = e.target.value; render(); });
    narrow.addEventListener("change", render);
    on("adsd-metric", "change", (e) => { compareMetric = e.target.value; render(); });
    on("adsd-event-save", "click", saveEvent);
    const tabs = ["dia", "mes"].map((k) => document.getElementById(`adsd-tab-${k}`));
    const openTab = (index) => tabs.forEach((tab, i) => {
      if (!tab) return;
      tab.classList.toggle("active", i === index);
      tab.setAttribute("aria-selected", String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")).hidden = i !== index;
    });
    tabs.forEach((tab, i) => {
      tab?.addEventListener("click", () => openTab(i));
      tab?.addEventListener("keydown", (e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { openTab(1 - i); tabs[1 - i].focus(); } });
    });
    on("adsd-csv", "input", previewImport);
    on("adsd-save", "click", saveImport);
    on("adsd-file", "change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      document.getElementById("adsd-csv").value = await file.text();
      e.target.value = "";
      previewImport();
    });
  });
})();
