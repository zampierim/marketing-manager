// ads-daily.js - Página de Ads: "Dia a dia" (o que melhorou, o que piorou, um gráfico, por grupo)
// e "Antes e agora" (resumo da gestão anterior comparado com a atual).
// Firestore, coleção marketing_ads_daily: um documento por dia e canal ("AAAA-MM-DD_canal"),
// "evento_*" (mudanças marcadas), "base" (resumo da gestão anterior) e "leads" (contagem do comercial, sem contatos).

(function () {
  const COLLECTION = "marketing_ads_daily";
  const CHANNELS = { google: "Google Ads", meta: "Meta Ads", linkedin: "LinkedIn Ads", chatgpt: "ChatGPT Ads" };
  const FIELDS = ["impressoes", "cliques", "custo", "conversoes"];
  const SALES = ["leads", "agendados", "desqualificados"]; // opcionais, vêm do Bitrix
  const REQUIRED = ["data", "campanha", "grupo", ...FIELDS];
  const BLUE = "#1F3DFF";
  // Cores do SAAM: azul, amarelo, marinho e azul claro; cada grupo mantém a sua enquanto estiver marcado.
  const SERIES = [BLUE, "#F5B800", "#0A1A5C", "#7FB2E5"];
  const DAY = 864e5;
  const NEW_TEAM_START = "2026-11-26"; // primeiro dia da gestão atual
  const narrow = window.matchMedia("(max-width: 760px)");

  const ratio = (a, b) => (b > 0 ? a / b : null);
  // "better": subir é bom ("higher"), ruim ("lower") ou só informa (null).
  const METRICS = {
    custo: { label: "Gasto", format: "money", better: null, calc: (t) => t.custo },
    impressoes: { label: "Impressões", format: "int", better: "higher", calc: (t) => t.impressoes },
    cliques: { label: "Cliques", format: "int", better: "higher", calc: (t) => t.cliques },
    cpc: { label: "Custo por clique", format: "money", better: "lower", calc: (t) => ratio(t.custo, t.cliques) },
    ctr: { label: "CTR", format: "percent", better: "higher", calc: (t) => (t.impressoes > 0 ? (t.cliques / t.impressoes) * 100 : null) },
    conversoes: { label: "Pedidos", format: "int", better: "higher", calc: (t) => t.conversoes },
    cpl: { label: "Custo por pedido", format: "money", better: "lower", calc: (t) => ratio(t.custo, t.conversoes) },
    leads: { label: "Leads no Bitrix", format: "int", better: "higher", calc: (t) => t.leads },
    agendados: { label: "Agendaram", format: "int", better: "higher", calc: (t) => t.agendados },
  };
  const CARDS = ["custo", "cliques", "conversoes", "cpl"];
  // Totais do dia em barras; preço e taxa, que são média, em linha.
  const BARS = ["cliques", "custo", "impressoes", "conversoes"];
  const CHART_METRICS = ["cliques", "custo", "cpc", "ctr", "impressoes", "conversoes"];
  const HELP = {
    cliques: "Quantas pessoas clicaram no anúncio em cada dia.",
    custo: "Quanto foi gasto em cada dia.",
    cpc: "Quanto custou cada clique. Quanto menor, melhor.",
    ctr: "De cada 100 pessoas que viram o anúncio, quantas clicaram.",
    impressoes: "Quantas vezes o anúncio apareceu.",
    conversoes: "Quantas pessoas pediram demonstração.",
  };

  const days = {};
  const events = {};
  let base = null;
  let loaded = false;
  let loadFailed = false;
  const filter = { range: "30", from: "", to: "", channel: "todos", campaign: "todas", group: "todos" };
  const weekdays = new Set([0, 1, 2, 3, 4, 5, 6]);
  const dayOn = (iso, set = weekdays) => set.has(new Date(toTime(iso)).getUTCDay());
  let chartMetric = "cliques";
  const picked = [null, null, null, null];

  // ---- Formatos ---------------------------------------------------------------
  const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const num = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
  const whole = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
  function fmt(value, format) {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    if (format === "money") return money.format(value);
    if (format === "percent") return `${num.format(value)}%`;
    return num.format(value);
  }
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const toTime = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
  const toIso = (time) => new Date(time).toISOString().slice(0, 10);
  const short = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const span = (r) => (r.from === r.to ? short(r.from) : `${short(r.from)} a ${short(r.to)}`);
  const WEEK = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  const weekday = (iso) => WEEK[new Date(toTime(iso)).getUTCDay()];
  const isWeekend = (iso) => ["sáb", "dom"].includes(weekday(iso));
  const groupKey = (r) => `${r.campanha}|${r.grupo}`;
  const shortGroup = (g) => g.replace(/\s+-\s+/, " · ");
  const plural = (n, one, many) => `${num.format(n)} ${n === 1 ? one : many}`;

  // ---- Contas -----------------------------------------------------------------
  const allRows = () => Object.values(days).flatMap((d) => d.rows.map((r) => ({ ...r, data: d.date, canal: d.channel })));
  function sum(rows) {
    const t = Object.fromEntries([...FIELDS, ...SALES].map((f) => [f, 0]));
    rows.forEach((r) => Object.keys(t).forEach((f) => { t[f] += r[f] || 0; }));
    return t;
  }
  const inside = (rows, r) => rows.filter((x) => x.data >= r.from && x.data <= r.to);
  const filtered = () => allRows().filter((r) =>
    dayOn(r.data) &&
    (filter.channel === "todos" || r.canal === filter.channel) &&
    (filter.campaign === "todas" || r.campanha === filter.campaign) &&
    (filter.group === "todos" || r.grupo === filter.group));
  // O período termina no último dia importado, para um dia ainda não lido não parecer queda.
  function period() {
    const dates = [...new Set(Object.values(days).filter((d) => filter.channel === "todos" || d.channel === filter.channel).map((d) => d.date))].sort();
    if (!dates.length) return null;
    const first = dates[0], last = dates[dates.length - 1];
    let from = first, to = last;
    if (filter.range === "datas") {
      [from, to] = [filter.from || first, filter.to || last].sort();
    } else if (filter.range !== "tudo") {
      from = toIso(toTime(last) - (Number(filter.range) - 1) * DAY);
      if (from < first) from = first;
    }
    return { from, to, dates: dates.filter((d) => dayOn(d)) };
  }
  // Compara com o período anterior do mesmo tamanho; com pouco dado, os últimos dias com os dias antes deles.
  function versus(p) {
    const length = Math.round((toTime(p.to) - toTime(p.from)) / DAY) + 1;
    const prev = { from: toIso(toTime(p.from) - length * DAY), to: toIso(toTime(p.from) - DAY) };
    let covered = 0;
    for (let t = toTime(prev.from); t <= toTime(prev.to); t += DAY) if (p.dates.includes(toIso(t))) covered += 1;
    if (covered === length && weekdays.size === 7) return { now: { from: p.from, to: p.to }, before: prev };
    const list = p.dates.filter((d) => d >= p.from && d <= p.to);
    const n = Math.min(7, Math.floor(list.length / 2));
    if (n < 1) return null;
    return { now: { from: list[list.length - n], to: list[list.length - 1] }, before: { from: list[list.length - 2 * n], to: list[list.length - n - 1] } };
  }
  const change = (now, before) => (before > 0 ? ((now - before) / before) * 100 : null);

  // ---- Resumo: total do período, comparação e o que olhar ------------------------
  let compareWith = "agencia";
  const EARLY = 10; // com menos pedidos que isso, não dá para dizer se melhorou
  const PER_DAY = [
    { label: "Custo por clique", format: "money", better: "lower", calc: (t) => ratio(t.custo, t.cliques) },
    { label: "Cliques por dia", format: "int", better: "higher", calc: (t) => ratio(t.cliques, t.dias) },
    { label: "Gasto por dia", format: "money", better: null, calc: (t) => ratio(t.custo, t.dias) },
    { label: "Pedidos a cada 30 dias", format: "int", better: "higher", orders: true, calc: (t) => (t.dias > 0 ? (t.conversoes / t.dias) * 30 : null) },
    { label: "Custo por pedido", format: "money", better: "lower", orders: true, calc: (t) => ratio(t.custo, t.conversoes) },
    { label: "Cliques que viram pedido", format: "percent", better: "higher", orders: true, calc: (t) => (t.cliques > 0 ? (t.conversoes / t.cliques) * 100 : null) },
  ];
  const LAST_DAYS = ["cpc", "cliques", "custo", "conversoes", "cpl", "ctr"].map((k) => ({ ...METRICS[k], orders: ["conversoes", "cpl"].includes(k) }));
  function cardNote(key, t, n) {
    if (key === "custo") return n > 0 ? `${fmt(t.custo / n, "money")} por dia, em média` : "";
    if (key === "cliques") return t.cliques > 0 ? `${fmt(t.custo / t.cliques, "money")} por clique` : "";
    if (key === "conversoes") return t.conversoes > 0 ? `1 pedido a cada ${whole.format(t.cliques / t.conversoes)} cliques` : "nenhum pedido ainda";
    return t.conversoes > 0 ? "gasto dividido pelos pedidos" : "aparece quando houver pedido";
  }
  function compareCard(m, before, now, early) {
    const a = m.calc(now), b = m.calc(before);
    const value = (v) => fmt(v === null ? null : m.format === "money" ? v : Math.round(v * 10) / 10, m.format);
    let tone = "neutral", word = "Sem dado", text = "";
    if (a !== null && b !== null) {
      const c = change(a, b), same = a === b || (c !== null && Math.abs(c) < 5);
      if (same) word = "Igual";
      else if (m.orders && early) { word = "Cedo para dizer"; }
      else if (!m.better) word = a > b ? "Subiu" : "Caiu";
      else { tone = (m.better === "higher") === (a > b) ? "good" : "bad"; word = tone === "good" ? "Melhorou" : "Piorou"; }
      if (!same && c !== null) text = a >= 2 * b ? `${num.format(Math.round((a / b) * 10) / 10)} vezes o de antes` : `${whole.format(Math.abs(c))}% a ${a > b ? "mais" : "menos"}`;
      else if (!same) text = `${value(a)} a mais`;
    }
    return `<article class="adsd-cmp">
      <h5>${m.label}</h5>
      <div><b>${value(a)}</b><span class="adsd-tag ${tone}">${word}</span></div>
      <p>antes ${value(b)}${text ? `<span>${text}</span>` : ""}</p></article>`;
  }
  function agencySide(rows, p) {
    const b = (base && base.valores) || {};
    if (!["busca_gasto", "busca_cliques", "busca_pedidos", "busca_dias"].every((k) => Number.isFinite(b[k]))) return null;
    const from = p.from > NEW_TEAM_START ? p.from : NEW_TEAM_START;
    const mine = inside(rows, { from, to: p.to }).filter((r) => r.canal === "google" && !/^SHE\b/.test(r.campanha));
    if (!mine.length) return null;
    const dates = [...new Set(mine.map((r) => r.data))].sort();
    return {
      before: { custo: b.busca_gasto, cliques: b.busca_cliques, conversoes: b.busca_pedidos, dias: b.busca_dias },
      now: { ...sum(mine), dias: dates.length },
      beforeText: `Antes: ${esc(base.titulo || "agência")}, busca do Google${base.busca_periodo ? `, ${esc(base.busca_periodo)}` : ""}`,
      nowText: `Agora: nossa busca do Google, ${span({ from: dates[0], to: dates[dates.length - 1] })}`,
    };
  }
  function renderSummary(rows, p) {
    const total = sum(inside(rows, p));
    const count = p.dates.filter((d) => d >= p.from && d <= p.to).length;
    $("adsd-cards").innerHTML = CARDS.map((key) => {
      const m = METRICS[key];
      return `<div class="ads-metric"><span class="ads-metric-label">${m.label}</span><div class="ads-metric-value">${fmt(m.calc(total), m.format)}</div><span class="adsd-card-note">${cardNote(key, total, count)}</span></div>`;
    }).join("");

    const inPeriod = (leads || []).filter((r) => dayOn(r.d) && r.d >= p.from && r.d <= p.to).reduce((n, r) => n + r.n, 0);
    const after = filter.range === "datas" || weekdays.size < 7 ? 0 : (leads || []).filter((r) => r.d > p.to).reduce((n, r) => n + r.n, 0);
    $("adsd-sales").innerHTML = leads
      ? `“Pedidos” é só o que o Google contou a partir do anúncio. <strong>O comercial registrou ${plural(inPeriod, "lead", "leads")}</strong> de ${short(p.from)} a ${short(p.to)}, somando todas as origens${after ? `, e mais ${num.format(after)} depois disso` : ""}. O detalhe está no Resumo.`
      : "“Pedidos” é só o que o Google contou a partir do anúncio. Para ver todos os leads, importe a planilha do comercial.";
    let body, dates = "";
    if (compareWith === "agencia") {
      const s = agencySide(rows, p);
      if (s) {
        const early = s.now.conversoes < EARLY;
        dates = `<span>${s.nowText}</span><span>${s.beforeText}</span>`;
        body = `<div class="adsd-cmps">${PER_DAY.map((m) => compareCard(m, s.before, s.now, early)).join("")}</div>${early ? `<p class="adsd-hint">Pedidos: só ${plural(s.now.conversoes, "pedido", "pedidos")} até agora. A partir de ${EARLY}, a página diz se melhorou ou piorou.</p>` : ""}`;
      } else body = `<p class="ads-empty">${filter.channel !== "todos" && filter.channel !== "google" ? "A comparação com a agência existe só para o Google." : "Para comparar com a agência, importe o arquivo antes-agencia.csv em “Atualizar com a planilha”."}</p>`;
    } else {
      const v = versus(p);
      if (v) {
        const now = sum(inside(rows, v.now)), before = sum(inside(rows, v.before));
        dates = `<span>Agora: ${span(v.now)}</span><span>Antes: ${span(v.before)}</span>`;
        body = `<div class="adsd-cmps">${LAST_DAYS.map((m) => compareCard(m, before, now, now.conversoes + before.conversoes < EARLY)).join("")}</div>`;
      } else body = `<p class="ads-empty">Ainda não dá para comparar. Precisa de pelo menos 2 dias na planilha.</p>`;
    }
    const groups = {};
    inside(rows, p).forEach((r) => { (groups[groupKey(r)] = groups[groupKey(r)] || []).push(r); });
    const stats = Object.entries(groups).map(([k, r]) => ({ name: shortGroup(k.split("|")[1]), ...sum(r) }));
    const watch = stats.filter((g) => g.conversoes === 0 && total.custo > 0 && g.custo / total.custo >= 0.1).sort((a, b) => b.custo - a.custo).slice(0, 2)
      .map((g) => [esc(g.name), `gastou ${fmt(g.custo, "money")} e não trouxe pedido`]);
    if (total.desqualificados > 0) watch.push(["Comercial", `desqualificou ${num.format(total.desqualificados)} de ${plural(total.leads, "lead", "leads")} do anúncio`]);
    const tab = (key, label) => `<button type="button" class="ads-tab${compareWith === key ? " active" : ""}" data-compare="${key}" aria-pressed="${compareWith === key}">${label}</button>`;
    $("adsd-story").innerHTML = `
      <div class="adsd-cmp-head"><h4>O que mudou</h4><div class="ads-tabs" role="group" aria-label="Comparar com">${tab("agencia", "Com a agência")}${tab("dias", "Com os dias anteriores")}</div></div>
      ${dates ? `<p class="adsd-cmp-dates">${dates}</p>` : ""}${body}`;
    $("adsd-watch").innerHTML = watch.length ? `<h4>Olhar agora</h4><ul>${watch.map(([n, t]) => `<li><strong>${n}</strong><span>${t}</span></li>`).join("")}</ul>` : "";
  }

  // ---- Gráfico ----------------------------------------------------------------
  const eventsOn = (date) => Object.values(events).filter((e) => e.date === date);
  function series(rows, p) {
    const list = [];
    for (let t = toTime(p.from); t <= toTime(p.to); t += DAY) {
      const date = toIso(t);
      if (!dayOn(date)) continue;
      list.push({ date, missing: !p.dates.includes(date), totals: sum(rows.filter((r) => r.data === date)) });
    }
    return list;
  }
  function niceMax(value) {
    if (value <= 0) return 1;
    const pow = 10 ** Math.floor(Math.log10(value));
    return [1, 2, 2.5, 5, 10].map((k) => k * pow).find((k) => k >= value);
  }
  function drawChart(metric, lines, bars, average) {
    const small = narrow.matches;
    const W = small ? 380 : 880, H = small ? 250 : 360, L = 66, R = small ? 24 : 28, T = 18, B = 38;
    const points = lines[0].points;
    const top = Math.max(0, average || 0, ...lines.flatMap((l) => l.points.map((p) => p.value)).filter((v) => v !== null));
    const max = metric.format === "int" ? Math.max(4, Math.ceil(niceMax(top) / 4) * 4) : niceMax(top);
    const wide = (W - L - R) / points.length;
    const x = (i) => (bars ? L + (i + 0.5) * wide : points.length === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (points.length - 1));
    const y = (v) => H - B - (v / max) * (H - T - B);
    const step = bars ? wide : points.length > 1 ? (W - L - R) / (points.length - 1) : W - L - R;
    const bands = points.map((p, i) => {
      if (!isWeekend(p.date)) return "";
      const a = Math.max(L, x(i) - step / 2), b = Math.min(W - R, x(i) + step / 2);
      return `<rect x="${a}" y="${T}" width="${b - a}" height="${H - T - B}" fill="#EEF2FF"/>`;
    }).join("");
    const grid = [0, 0.25, 0.5, 0.75, 1].map((k) => `<line x1="${L}" x2="${W - R}" y1="${y(max * k)}" y2="${y(max * k)}" stroke="#E2E8F4"/><text x="${L - 8}" y="${y(max * k) + 4}" text-anchor="end">${metric.format === "money" ? `R$ ${num.format(max * k)}` : fmt(max * k, metric.format)}</text>`).join("");
    const every = Math.max(1, Math.ceil(points.length / (small ? 5 : 10)));
    const labels = points.map((p, i) => (i % every === 0 ? `<text x="${x(i)}" y="${H - 13}" text-anchor="middle">${short(p.date)}</text>` : "")).join("");
    const marks = points.map((p, i) => (eventsOn(p.date).length ? `<line x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${H - B}" stroke="#0A1A5C" stroke-dasharray="2 4"/><path d="M${x(i) - 5} ${T - 9}h10l-5 8z" fill="#0A1A5C"/>` : "")).join("");
    const slot = Math.min(64 * lines.length, wide * 0.72) / lines.length;
    const drawBars = () => lines.map((l, n) => l.points.map((p, i) => {
      if (!p.value) return "";
      const w = Math.max(1.5, slot - (lines.length > 1 ? 2 : 0)), left = x(i) - (slot * lines.length) / 2 + n * slot, t = y(p.value), r = Math.min(5, w / 2, H - B - t);
      const value = lines.length === 1 && points.length <= (small ? 7 : 14) ? `<text class="adsd-bar-value" x="${x(i)}" y="${t - 7}" text-anchor="middle">${metric.format === "money" ? `R$ ${whole.format(p.value)}` : fmt(p.value, metric.format)}</text>` : "";
      return `<path d="M${left} ${H - B}V${t + r}Q${left} ${t} ${left + r} ${t}H${left + w - r}Q${left + w} ${t} ${left + w} ${t + r}V${H - B}Z" fill="${l.color}"/>${value}`;
    }).join("")).join("");
    const mean = average ? `<line x1="${L}" x2="${W - R}" y1="${y(average)}" y2="${y(average)}" stroke="#5B6B99" stroke-width="1.5" stroke-dasharray="6 5"/>` : "";
    const drawn = bars ? drawBars() : lines.map((l) => {
      let path = "", pen = false;
      l.points.forEach((p, i) => {
        if (p.value === null) { pen = false; return; }
        path += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`;
        pen = true;
      });
      const dots = points.length > 31 ? "" : l.points.map((p, i) => (p.value === null ? "" : `<circle cx="${x(i)}" cy="${y(p.value)}" r="5" fill="${l.color}" stroke="#fff" stroke-width="2"/>`)).join("");
      return `<path d="${path}" fill="none" stroke="${l.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>${dots}`;
    }).join("");
    const box = document.createElement("figure");
    box.className = "adsd-chart";
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" tabindex="0" aria-label="${metric.label} por dia, de ${short(points[0].date)} a ${short(points[points.length - 1].date)}. Use as setas para ver cada dia.">${bands}${grid}${labels}${marks}${drawn}${mean}<line class="adsd-cross" y1="${T}" y2="${H - B}" stroke="#8D9BBF" stroke-dasharray="3 3" visibility="hidden"/></svg><div class="adsd-tip" hidden></div>`;
    const svg = box.querySelector("svg"), cross = box.querySelector(".adsd-cross"), tip = box.querySelector(".adsd-tip");
    let index = points.length - 1;
    function show(i) {
      index = Math.max(0, Math.min(points.length - 1, i));
      const p = points[index];
      ["x1", "x2"].forEach((a) => cross.setAttribute(a, x(index)));
      cross.setAttribute("visibility", "visible");
      tip.hidden = false;
      const values = lines.length > 1
        ? lines.map((l) => `<span class="adsd-tip-row"><i style="background:${l.color}"></i>${esc(l.name)}: <b>${fmt(l.points[index].value, metric.format)}</b></span>`).join("")
        : `<strong>${fmt(p.value, metric.format)}</strong>`;
      tip.innerHTML = `${values}${short(p.date)}, ${weekday(p.date)}${p.missing ? " · dia não importado" : ""}${eventsOn(p.date).map((e) => `<span class="adsd-tip-event">▼ ${esc(e.text)}</span>`).join("")}`;
      tip.style.left = `${Math.max(18, Math.min(82, (x(index) / W) * 100))}%`;
    }
    const hide = () => { cross.setAttribute("visibility", "hidden"); tip.hidden = true; };
    svg.addEventListener("pointermove", (e) => {
      const r = svg.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * W - L;
      show(bars ? Math.floor(px / wide) : points.length === 1 ? 0 : Math.round(px / step));
    });
    svg.addEventListener("pointerleave", hide);
    svg.addEventListener("focus", () => show(index));
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") { show(index - 1); e.preventDefault(); }
      if (e.key === "ArrowRight") { show(index + 1); e.preventDefault(); }
    });
    return box;
  }
  function renderChart(rows, p) {
    $("adsd-metric-tabs").innerHTML = CHART_METRICS.map((k) => `<button type="button" class="ads-tab${k === chartMetric ? " active" : ""}" data-metric="${k}" aria-pressed="${k === chartMetric}">${METRICS[k].label}</button>`).join("");
    $("adsd-metric-help").textContent = HELP[chartMetric];
    const metric = METRICS[chartMetric];
    const spent = {};
    inside(rows, p).forEach((r) => { spent[groupKey(r)] = (spent[groupKey(r)] || 0) + r.custo; });
    const keys = Object.keys(spent).sort((a, b) => spent[b] - spent[a]);
    const label = (key) => { const [c, g] = key.split("|"); return keys.filter((k) => k.split("|")[1] === g).length > 1 ? `${shortGroup(g)} (${c})` : shortGroup(g); };
    const full = picked.every(Boolean);
    $("adsd-chips").innerHTML = keys.map((key) => {
      const slot = picked.indexOf(key);
      return `<button type="button" class="adsd-chip" data-key="${esc(key)}" aria-pressed="${slot >= 0}" ${slot < 0 && full ? "disabled" : ""}>${slot >= 0 ? `<i style="background:${SERIES[slot]}"></i>` : ""}${esc(label(key))}</button>`;
    }).join("");
    const points = (list) => series(list, p).map((d) => ({ date: d.date, missing: d.missing, value: d.missing ? null : metric.calc(d.totals) }));
    const chosen = picked.map((key, i) => (key && keys.includes(key) ? { name: label(key), color: SERIES[i], points: points(rows.filter((r) => groupKey(r) === key)) } : null)).filter(Boolean);
    const lines = chosen.length ? chosen : [{ name: metric.label, color: BLUE, points: points(rows) }];
    const box = $("adsd-chart");
    box.innerHTML = chosen.length ? `<p class="adsd-legend">${chosen.map((l) => `<span><i style="background:${l.color}"></i>${esc(l.name)}</span>`).join("")}</p>` : "";
    const bars = BARS.includes(chartMetric);
    const average = !bars && !chosen.length ? metric.calc(sum(inside(rows, p))) : null;
    if (average) $("adsd-metric-help").textContent += ` A linha tracejada é a média do período: ${fmt(average, metric.format)}.`;
    box.appendChild(drawChart(metric, lines, bars, average));
  }

  // ---- O que tem em cada grupo ---------------------------------------------------
  const groupCode = (name) => { const m = String(name).match(/^([A-Z]+[0-9]+)/); return m ? m[1] : plain(name); };
  const infoOf = (campaign, name) => {
    if (!groupInfo) return null;
    const list = groupInfo.filter((g) => groupCode(g.grupo) === groupCode(name));
    return list.find((g) => g.campanha === campaign) || (/^SHE/.test(campaign) ? null : list[0]) || null;
  };
  function groupButton(key) {
    const open = openGroups.has(key);
    return `<button type="button" class="adsd-open" data-group-key="${esc(key)}" aria-expanded="${open}"><i aria-hidden="true"></i>${esc(shortGroup(key.split("|")[1]))}</button>`;
  }
  function groupInfoHtml(key) {
    const [campaign, name] = key.split("|"), g = infoOf(campaign, name);
    const page = g && /^https?:/.test(g.pagina || "") ? `<a href="${esc(g.pagina)}" target="_blank" rel="noopener">${esc(g.pagina.replace(/^https?:[/][/]/, ""))}</a>` : "não informada";
    const body = !g ? `<p>O conteúdo deste grupo ainda não foi importado. Use o arquivo grupos-campanhas.csv em “Atualizar com a planilha”.</p>` : `
      <p><b>Página</b> ${page}</p>
      <p><b>Palavras que disparam o anúncio (${g.palavras.length})</b></p>
      <p class="adsd-words">${g.palavras.map((w) => `<span>${esc(w)}</span>`).join("")}</p>
      <div class="adsd-adlist">${g.anuncios.map((a) => `<section><b>${esc(a.nome)}</b>
        <ol>${a.titulos.map((t) => `<li>${esc(t)}</li>`).join("")}</ol>
        ${a.descricoes.map((t) => `<p>${esc(t)}</p>`).join("")}</section>`).join("")}</div>`;
    return `<p><b>Campanha</b> ${esc(campaign)}</p>${body}`;
  }
  const groupDetail = (key, columns) => (openGroups.has(key) ? `<tr class="adsd-detail"><td colspan="${columns}"><div>${groupInfoHtml(key)}</div></td></tr>` : "");
  // Lista "grupo;item;texto": campanha, página, palavras, anúncios, títulos e descrições.
  function parseGroups(text) {
    const first = text.split("\n").find((l) => l.trim()) || "";
    for (const sep of SEPARATORS) {
      if (splitLine(first, sep).map(plain).join("|") !== "grupo|item|texto") continue;
      const groups = {}, errors = [];
      splitRecords(text.slice(text.indexOf(first)), sep).slice(1).forEach((cells, i) => {
        if (!cells.some((c) => c)) return;
        const [name, item, value = ""] = cells, k = plain(item || "");
        const g = (groups[name] = groups[name] || { grupo: name, campanha: "", pagina: "", palavras: [], anuncios: [] });
        const ad = g.anuncios[g.anuncios.length - 1];
        if (k === "campanha" || k === "pagina") g[k] = value;
        else if (k === "palavra") g.palavras.push(value);
        else if (k === "anuncio") g.anuncios.push({ nome: value, titulos: [], descricoes: [] });
        else if (k === "titulo" && ad) ad.titulos.push(value);
        else if (k === "descricao" && ad) ad.descricoes.push(value);
        else errors.push(`Linha ${i + 2}: item "${item}" não reconhecido.`);
      });
      const list = Object.values(groups);
      return { errors: errors.length || list.length ? errors : ["Nenhum grupo na planilha."], docs: {}, groups: list };
    }
    return null;
  }

  // ---- Tabelas ----------------------------------------------------------------
  function table(first, keys, lines) {
    return `<div class="ads-table-wrap"><table class="ads-table adsd-table"><thead><tr><th scope="col">${first}</th>${keys.map((k) => `<th scope="col">${METRICS[k].label}</th>`).join("")}</tr></thead><tbody>${lines.map(([label, t, key]) => `<tr><th scope="row">${label}</th>${keys.map((k) => `<td>${t ? fmt(METRICS[k].calc(t), METRICS[k].format) : "—"}</td>`).join("")}</tr>${key ? groupDetail(key, keys.length + 1) : ""}`).join("")}</tbody></table></div>`;
  }
  function renderTables(rows, p) {
    const groups = {};
    inside(rows, p).forEach((r) => { (groups[groupKey(r)] = groups[groupKey(r)] || []).push(r); });
    const lines = Object.entries(groups).map(([k, r]) => [groupButton(k), sum(r), k]).filter(([, t]) => t.impressoes > 0).sort((a, b) => b[1].custo - a[1].custo);
    const columns = ["custo", "cliques", "cpc", "conversoes", "cpl"], idle = lines.filter(([, t]) => !(t.custo > 0));
    $("adsd-groups").innerHTML = table("Grupo", columns, lines.filter(([, t]) => t.custo > 0))
      + (idle.length ? `<details class="adsd-details"${idle.some(([, , k]) => openGroups.has(k)) ? " open" : ""}><summary>Ver ${plural(idle.length, "grupo que apareceu sem gastar", "grupos que apareceram sem gastar")}</summary>${table("Grupo", ["impressoes", ...columns.slice(1)], idle)}</details>` : "");
    $("adsd-days").innerHTML = table("Dia", ["custo", "cliques", "cpc", "conversoes", "leads", "agendados"], series(rows, p).reverse().map((d) => [`${short(d.date)} ${weekday(d.date)}${d.missing ? "<small>não importado</small>" : ""}`, d.missing ? null : d.totals]));
    $("adsd-events").innerHTML = Object.values(events).sort((a, b) => b.date.localeCompare(a.date)).map((e) => `<li><strong>${short(e.date)}</strong> ${esc(e.text)}</li>`).join("") || "<li>Nenhuma mudança marcada.</li>";
  }

  // ---- Antes e agora ----------------------------------------------------------
  function renderBefore() {
    const box = $("adsd-before");
    if (!base) { box.innerHTML = `<p class="ads-empty">O resumo da agência ainda não foi importado. Use “Atualizar com a planilha” no topo da página.</p>`; return; }
    const rows = allRows().filter((r) => r.canal === "google" && r.data >= NEW_TEAM_START && !/^SHE\b/.test(r.campanha));
    const now = sum(rows), b = { ...(base.valores || {}) }, dates = rows.map((r) => r.data).sort();
    // Com a planilha do comercial, os dois lados contam o Site inteiro (origens Google e Site).
    const joined = !!leads;
    if (joined) {
      const google = (inRange) => macroData(inRange).channel.google;
      const was = google((d) => d >= "2026-01-01" && d < NEW_TEAM_START);
      const is = dates.length ? google((d) => d >= dates[0] && d <= dates[dates.length - 1]) : emptyCount();
      Object.assign(b, { leads: was.leads, apresentados: was.agendou });
      Object.assign(now, { leads: is.leads, agendados: is.agendou });
    }
    const early = now.leads < 10;
    const n = new Set(dates).size, part = n > 0 && b.dias > 0 ? n / b.dias : null;
    const same = (v) => (part && Number.isFinite(v) ? Math.round(v * part * 10) / 10 : null);
    const lines = [
      ...(part ? [
        ["Gasto", b.gasto * part, now.custo, "money", null],
        ["Cliques", Math.round(b.cliques * part), now.cliques, "int", "higher"],
        [joined ? "Leads do Site" : "Leads no comercial", same(b.leads), now.leads, "int", "higher", true],
        ["Agendaram ou apresentaram", same(b.apresentados), now.agendados, "int", "higher", true],
      ] : []),
      ["Custo por clique", ratio(b.gasto, b.cliques), ratio(now.custo, now.cliques), "money", "lower"],
      [joined ? "Custo por lead do Site" : "Custo por lead no comercial", ratio(b.gasto, b.leads), ratio(now.custo, now.leads), "money", "lower"],
      ["Leads que agendaram ou apresentaram", b.leads > 0 ? (b.apresentados / b.leads) * 100 : null, now.leads > 0 ? (now.agendados / now.leads) * 100 : null, "percent", "higher"],
      ["Custo por agendamento ou apresentação", ratio(b.gasto, b.apresentados), ratio(now.custo, now.agendados), "money", "lower"],
    ];
    box.innerHTML = `
      <p class="adsd-sales adsd-average"><strong>Mesmo tempo dos dois lados: ${plural(n, "dia", "dias")}.</strong> ${part ? `O “Antes” é a média da agência para ${plural(n, "dia", "dias")}: o total de ${esc(base.periodo || "todo o período")} (${num.format(b.dias)} dias) dividido por dia. A cada dia nosso que entra na planilha, a comparação cresce dos dois lados.` : "O “Antes” é a média de todo o período da agência. Importe de novo o antes-agencia.csv para comparar o mesmo número de dias."}</p>
      <div class="ads-table-wrap"><table class="ads-table adsd-table adsd-ba-table"><thead><tr><th scope="col">Para comparar</th><th scope="col">Antes<small>${part ? `média da agência em ${plural(n, "dia", "dias")}` : "média da agência"}</small></th><th scope="col">Agora<small>${dates.length ? span({ from: dates[0], to: dates[dates.length - 1] }) : ""}</small></th></tr></thead><tbody>${lines.map(([l, a, c, f, good]) => {
        const tone = early || !good || a === null || c === null || a === c ? "" : (good === "higher") === (c > a) ? "good" : "bad";
        return `<tr><th scope="row">${l}</th><td>${fmt(a, f)}</td><td>${fmt(c, f)}${tone ? ` <span class="ads-delta ${tone} adsd-inline">${tone === "good" ? "✓ melhor" : "▼ pior"}</span>` : ""}</td></tr>`;
      }).join("")}</tbody></table></div>
      <p class="adsd-help">${early ? `Ainda é cedo para dizer o que melhorou: ${plural(now.leads, "lead", "leads")} até agora. A partir de 10, a página marca melhor ou pior. ` : ""}${joined ? "Nos dois lados contam todos os leads de origem Google e Site na planilha do comercial, pagos ou orgânicos. O gasto é só o dos anúncios do Google. Use como referência, não como conta exata." : esc(base.aviso || "")}</p>
      <div class="adsd-ba">
        <section class="adsd-ba-col"><h4>Antes: ${esc(base.titulo || "gestão anterior")}</h4><p class="adsd-help">${esc(base.periodo || "")}</p>
          <p class="adsd-ba-num">${fmt(b.gasto, "money")}</p><p>${fmt(b.cliques)} cliques, ${fmt(b.leads)} leads ${joined ? "do Site" : "no comercial"} e ${fmt(b.apresentados)} que agendaram ou apresentaram</p>
          <ul>${(base.notas || []).map((n) => `<li>${esc(n)}</li>`).join("")}</ul></section>
        <section class="adsd-ba-col now"><h4>Agora</h4><p class="adsd-help">${dates.length ? `De ${short(dates[0])} até ${short(dates[dates.length - 1])}` : "Sem dados importados"}</p>
          <p class="adsd-ba-num">${fmt(now.custo, "money")}</p><p>${plural(now.cliques, "clique", "cliques")}, ${plural(now.leads, "lead", "leads")} ${joined ? "do Site" : "no comercial"} e ${fmt(now.agendados)} que ${now.agendados === 1 ? "agendou ou apresentou" : "agendaram ou apresentaram"}</p>
          <ul>${(base.agora || []).map((n) => `<li>${esc(n)}</li>`).join("")}</ul></section>
      </div>`;
  }

  // ---- Resumo: de onde vieram os leads, como foi e onde o dinheiro foi. O canal escolhido vale para a página toda.
  // A planilha do comercial vira só contagem: dia, origem e situação. Nenhum contato é guardado.
  const MACRO = [["meta", "Meta"], ["google", "Site"], ["linkedin", "LinkedIn"], ["chatgpt", "IA"]];
  const ORIGIN_CHANNEL = {
    meta: ["facebook", "instagram", "meta", "meta ads"], google: ["google", "google ads", "site"], linkedin: ["linkedin", "linkedin ads"],
    chatgpt: ["chatgpt", "chatgpt ads", "ia", "gemini", "perplexity", "copilot", "claude"],
  };
  const MONTH_NAMES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
  let leads = null;
  let groupInfo = null;
  const openGroups = new Set();
  let macroPeriod = "agora";
  const macroDates = { from: "", to: "" };
  let macroChannel = "todos";
  // ---- Movimento: ao trocar o filtro, barras e números vão do valor antigo para o novo --------
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  const bar = (key, share, side = "width") => `<i data-bar="${esc(key)}" data-side="${side}" data-v="${share.toFixed(2)}" style="${side}:${share.toFixed(2)}%"></i>`;
  const count = (key, value, format) => `<span data-num="${key}" data-v="${value}" data-f="${format}">${fmt(value, format)}</span>`;
  function paint(box, html) {
    const old = {};
    box.querySelectorAll("[data-bar],[data-num]").forEach((el) => { old[el.dataset.bar || `#${el.dataset.num}`] = Number(el.dataset.v); });
    box.innerHTML = html;
    if (calm.matches || !box.offsetParent) return;
    box.querySelectorAll("[data-bar]").forEach((el) => {
      const from = old[el.dataset.bar] || 0, to = Number(el.dataset.v), side = el.dataset.side;
      if (from === to) return;
      const move = el.animate([{ [side]: `${from}%` }, { [side]: `${to}%` }], { duration: 420, easing: "cubic-bezier(.2,.8,.2,1)" });
      setTimeout(() => move.finish(), 600);
    });
    box.querySelectorAll("[data-num]").forEach((el) => {
      const from = old[`#${el.dataset.num}`], to = Number(el.dataset.v), end = el.textContent;
      if (from === undefined || from === to || !Number.isFinite(to)) return;
      let start = null, done = false;
      // Se a aba estiver escondida o movimento para: o número certo entra do mesmo jeito.
      setTimeout(() => { done = true; el.textContent = end; }, 600);
      const step = (t) => {
        if (done) return;
        start = start || t;
        const k = Math.min(1, (t - start) / 420), v = from + (to - from) * (1 - (1 - k) ** 3);
        el.textContent = k < 1 ? fmt(el.dataset.f === "money" ? v : Math.round(v), el.dataset.f) : end;
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }
  // Colunas com o valor em cima. Com "pick", cada coluna é um botão que escolhe aquele período.
  function columns(id, items, format, pick) {
    const max = Math.max(1, ...items.map((i) => i.value));
    const many = items.length > 8, value = (v) => (format === "money" ? `${many ? "" : "R$ "}${whole.format(v)}` : fmt(v, format));
    const wide = many && items.some((i) => value(i.value).length > 3);
    return `<ol class="adsd-cols${many ? " many" : ""}${wide ? " wide" : ""}">${items.map((i) => {
      const inner = `<b>${value(i.value)}</b><span class="adsd-col-box">${bar(`${id}-${i.key}`, (i.value / max) * 100, "height")}</span><span class="adsd-col-name">${i.label}${i.sub ? `<small>${i.sub}</small>` : ""}</span>${i.tip ? `<span class="adsd-col-tip">${i.tip}</span>` : ""}`;
      return `<li${i.part ? ` class="part"` : ""}>${pick ? `<button type="button" class="adsd-col" ${pick}="${i.key}" aria-pressed="${!!i.on}">${inner}</button>` : `<div class="adsd-col" tabindex="0">${inner}</div>`}</li>`;
    }).join("")}</ol>`;
  }
  const pills = (attr, list, active) => list.map(([k, l]) => `<button type="button" class="ads-tab${k === active ? " active" : ""}" ${attr}="${k}" aria-pressed="${k === active}">${l}</button>`).join("");
  // Detalhes que continuam abertos quando o filtro muda.
  const openBits = new Set();
  const more = (key, title, html) => `<details class="adsd-details" data-bit="${key}"${openBits.has(key) ? " open" : ""}><summary>${title}</summary>${html}</details>`;

  // Documento "fechamento" (automacao/fechamento_gravar.mjs): planilha Fechamento Mensal Comercial, só contagens por mês.
  let fechamento = null, salesMonth = null, salesMetric = "vendas";
  const SALES_COLS = [["leads", "Leads"], ["qualificados", "Qualificados"], ["reunioes", "Reuniões agendadas"], ["apresentacoes", "Apresentações"], ["propostas", "Propostas"], ["vendas", "Vendas fechadas"]];
  function renderVendas() {
    const box = $("adsd-vendas");
    if (!box) return;
    const rows = fechamento && Array.isArray(fechamento.rows) ? [...fechamento.rows].sort((a, b) => a.mes.localeCompare(b.mes)) : [];
    if (!rows.length) {
      box.innerHTML = `<p class="ads-empty">${loaded ? "Ainda não há vendas lidas da planilha de fechamento do comercial." : loadFailed ? "Não foi possível carregar os dados. Recarregue a página." : "Carregando…"}</p>`;
      return;
    }
    const now = toIso(Date.now()).slice(0, 7), name = (r) => MONTH_NAMES[+r.mes.slice(5) - 1], read = String(fechamento.atualizado || "");
    const shown = rows.slice(-12);
    if (!shown.some((r) => r.mes === salesMonth)) salesMonth = shown[shown.length - 1].mes;
    const cur = rows.find((r) => r.mes === salesMonth), year = cur.mes.slice(0, 4), ofYear = rows.filter((r) => r.mes.startsWith(year));
    const total = Object.fromEntries(SALES_COLS.map(([k]) => [k, ofYear.reduce((n, r) => n + r[k], 0)]));
    const part = (r) => (r.qualificados ? Math.round((r.vendas / r.qualificados) * 100) : 0), rate = (r) => (r.qualificados ? `${part(r)}%` : "—");
    const big = (k, value, text) => `<div><dt>${text}</dt><dd>${count(k, value, "int")}</dd></div>`;
    const most = Math.max(1, ...SALES_COLS.map(([k]) => cur[k]));
    const metrics = [["vendas", "Vendas"], ["leads", "Leads"], ["qualificados", "Qualificados"], ["apresentacoes", "Apresentações"]];
    const line = (head, r) => `<tr><th scope="row">${head}</th>${SALES_COLS.map(([k, l]) => `<td data-label="${l}">${k === "vendas" ? `<b>${num.format(r[k])}</b>` : num.format(r[k])}</td>`).join("")}<td data-label="Qualificados que fecharam">${rate(r)}</td></tr>`;
    paint(box, `
      <div class="adsd-top"><div class="ads-block-head"><h3>Vendas</h3><p>Planilha de fechamento do comercial${read ? `, conferida em ${short(read.slice(0, 10))} às ${read.slice(11, 16)}` : ""}.</p></div></div>
      <section class="adsd-hero">
        <div class="adsd-hero-say"><h4>${name(cur)} de ${year}</h4><p>${cur.mes === now ? "Mês em aberto: os números ainda vão mudar. " : ""}As vendas foram <strong>${rate(cur)}</strong> dos leads qualificados do mês. No ano, a média é ${rate(total)}.</p></div>
        <dl>${big("v-vendas", cur.vendas, cur.vendas === 1 ? "venda no mês" : "vendas no mês")}${big("v-apres", cur.apresentacoes, "apresentações")}${big("v-leads", cur.leads, "leads")}${big("v-ano", total.vendas, `vendas em ${year}`)}</dl>
      </section>
      <section class="ads-block">
        <div class="adsd-chart-head"><h4>Mês a mês</h4><div class="ads-tabs" role="group" aria-label="O que mostrar">${pills("data-sales", metrics, salesMetric)}</div></div>
        <p class="adsd-help">Clique em um mês para ver o caminho dele.</p>
        ${columns("v", shown.map((r) => ({ key: r.mes, label: name(r).slice(0, 3), sub: r.mes === now ? "em aberto" : "", value: r[salesMetric], on: r.mes === salesMonth })), "int", "data-mes")}
      </section>
      <section class="ads-block">
        <h4 class="adsd-subtitle">O caminho até a venda em ${name(cur).toLowerCase()}</h4>
        <p class="adsd-help">Quantos passaram por cada etapa no mês. Soma todas as origens: a planilha não mostra de qual canal veio cada venda.</p>
        <ul class="adsd-path">${SALES_COLS.map(([k, l]) => `<li class="${k === "vendas" ? "goal" : ""}"><span>${l}</span><span class="adsd-money-track">${bar(`p-${k}`, (cur[k] / most) * 100)}</span><b>${num.format(cur[k])}</b></li>`).join("")}</ul>
        ${more("vendas", `Ver ${year} inteiro em tabela`, `<div class="ads-table-wrap"><table class="ads-table adsd-table adsd-channels"><thead><tr><th scope="col">Mês</th>${SALES_COLS.map(([, l]) => `<th scope="col">${l}</th>`).join("")}<th scope="col">Qualificados que fecharam</th></tr></thead><tbody>${ofYear.slice().reverse().map((r) => line(`${name(r)}${r.mes === now ? "<small>mês em aberto</small>" : ""}`, r)).join("")}</tbody><tfoot>${line(`Total de ${year}`, total)}</tfoot></table></div>`)}
      </section>`);
  }
  function stage(status) {
    const s = plain(status);
    if (s === "agendado" || s === "apresentado") return "agendou";
    if (s === "desqualificado" || s === "descartado") return "fora";
    return "andamento";
  }
  // Origens que são a mesma coisa com nomes diferentes na planilha do comercial.
  const otherName = (o) => (plain(o).startsWith("indicacao") ? "Indicação" : o);
  // Canal de um lead: um dos canais de anúncio ou "o:" + a origem escrita na planilha.
  const leadKey = (r) => (r.p ? "google" : Object.keys(ORIGIN_CHANNEL).find((k) => ORIGIN_CHANNEL[k].includes(plain(r.o))) || `o:${otherName(r.o)}`);
  const emptyCount = () => ({ leads: 0, agendou: 0, andamento: 0, fora: 0 });
  function macroData(inRange) {
    const channel = Object.fromEntries([...MACRO.map(([k]) => k), "outros"].map((k) => [k, emptyCount()]));
    const others = {};
    (leads || []).filter((r) => inRange(r.d)).forEach((r) => {
      const k = leadKey(r), key = k.startsWith("o:") ? "outros" : k, name = k.slice(2);
      const place = [channel[key]];
      if (key === "outros") place.push(others[name] = others[name] || emptyCount());
      place.forEach((t) => { t.leads += r.n; t[stage(r.s)] += r.n; });
    });
    const rows = allRows().filter((r) => r.data >= NEW_TEAM_START && inRange(r.data));
    const spend = {};
    MACRO.forEach(([k]) => { const list = rows.filter((r) => r.canal === k); spend[k] = list.length ? sum(list) : null; });
    // Sem a planilha do comercial, vale o que está anotado junto do anúncio.
    const known = spend.google;
    if (!leads && known) channel.google = { leads: known.leads, agendou: known.agendados, fora: known.desqualificados, andamento: Math.max(0, known.leads - known.agendados - known.desqualificados) };
    return { channel, spend, others, rows };
  }
  // Leitura da semana: últimos 7 dias contra os 7 anteriores (com menos dias, metade contra metade).
  const WEEK_CARDS = [
    { label: "Gasto", format: "money", better: null, calc: (t) => t.custo },
    { label: "Cliques", format: "int", better: "higher", calc: (t) => t.cliques },
    { label: "Custo por clique", format: "money", better: "lower", calc: (t) => ratio(t.custo, t.cliques) },
    { label: "Leads", format: "int", better: "higher", orders: true, calc: (t) => t.cLeads },
    { label: "Agendaram ou apresentaram", format: "int", better: "higher", orders: true, calc: (t) => t.cAgendou },
    { label: "Custo por lead dos canais", format: "money", better: "lower", orders: true, calc: (t) => ratio(t.custo, t.adLeads) },
  ];
  const DROP = 25; // a partir de 25% de queda (ou alta de custo), avisa
  function weekOf(key, lastDay) {
    const usable = allRows().filter((r) => r.data >= NEW_TEAM_START && r.data <= lastDay && (key === "todos" || r.canal === key));
    let channels = [...new Set(usable.map((r) => r.canal))];
    if (!channels.length) return null;
    const lastOf = (c) => usable.filter((r) => r.canal === c).reduce((m, r) => (r.data > m ? r.data : m), "");
    const newest = channels.map(lastOf).sort().pop();
    // Um canal importado só até certo dia não pode parecer queda: a comparação para no último dia em comum.
    channels = channels.filter((c) => toTime(newest) - toTime(lastOf(c)) < 7 * DAY);
    const end = channels.map(lastOf).sort()[0];
    const dates = [...new Set(usable.filter((r) => channels.includes(r.canal) && r.data <= end).map((r) => r.data))].sort();
    const n = Math.min(7, Math.floor(dates.length / 2));
    if (n < 1) return { early: true, days: dates.length };
    const now = { from: dates[dates.length - n], to: dates[dates.length - 1] };
    const before = { from: dates[dates.length - 2 * n], to: dates[dates.length - n - 1] };
    channels = channels.filter((c) => [now, before].every((w) => usable.some((r) => r.canal === c && r.data >= w.from && r.data <= w.to)));
    if (!channels.length) return { early: true, days: dates.length };
    const side = (w) => {
      const rows = usable.filter((r) => channels.includes(r.canal) && r.data >= w.from && r.data <= w.to);
      const sales = macroData((d) => d >= w.from && d <= w.to).channel;
      const total = (list, f) => list.reduce((t, c) => t + (sales[c] ? sales[c][f] : 0), 0), from = key === "todos" ? Object.keys(sales) : channels;
      const t = sum(rows);
      return { rows, ...t, cLeads: Math.max(total(from, "leads"), t.leads), cAgendou: Math.max(total(from, "agendou"), t.agendados), adLeads: Math.max(total(channels, "leads"), t.leads) };
    };
    return { early: n < 7, n, now, before, a: side(now), b: side(before) };
  }
  const pct = (c) => `${whole.format(Math.abs(c))}%`;
  // Sinais da semana e o motivo mais provável, tirado dos próprios números.
  function signalsOf(w) {
    const bad = [], good = [];
    const { a, b } = w;
    const clicks = change(a.cliques, b.cliques), spend = change(a.custo, b.custo), shows = change(a.impressoes, b.impressoes);
    const cpc = b.cliques > 0 && a.cliques > 0 ? change(a.custo / a.cliques, b.custo / b.cliques) : null;
    const ctr = b.impressoes > 0 && a.impressoes > 0 && b.cliques > 0 ? change(a.cliques / a.impressoes, b.cliques / b.impressoes) : null;
    if (clicks !== null && clicks <= -DROP) {
      let why = "";
      if (spend !== null && spend <= -DROP) why = ` O gasto também caiu ${pct(spend)}: o anúncio rodou menos.`;
      else if (shows !== null && shows <= -DROP) why = ` O anúncio apareceu ${pct(shows)} menos.`;
      else if (ctr !== null && ctr <= -10) why = ` O anúncio apareceu, mas menos gente clicou (CTR ${pct(ctr)} menor).`;
      bad.push(`<strong>Cliques caíram ${pct(clicks)}</strong> (de ${fmt(b.cliques)} para ${fmt(a.cliques)}).${why}`);
      const by = {};
      [[a.rows, 1], [b.rows, -1]].forEach(([rows, sign]) => rows.forEach((r) => { const k = groupKey(r); by[k] = (by[k] || 0) + sign * r.cliques; }));
      const worst = Object.entries(by).sort((x, y) => x[1] - y[1])[0];
      if (worst && worst[1] < 0) bad.push(`A maior queda veio de <strong>${esc(shortGroup(worst[0].split("|")[1]))}</strong>: ${plural(-worst[1], "clique", "cliques")} a menos.`);
    } else if (clicks !== null && clicks >= DROP) good.push(`<strong>Cliques subiram ${pct(clicks)}</strong> (de ${fmt(b.cliques)} para ${fmt(a.cliques)}).`);
    if (cpc !== null && cpc >= DROP) bad.push(`<strong>Cada clique ficou ${pct(cpc)} mais caro</strong> (de ${fmt(b.custo / b.cliques, "money")} para ${fmt(a.custo / a.cliques, "money")}).`);
    else if (cpc !== null && cpc <= -DROP) good.push(`<strong>Cada clique ficou ${pct(cpc)} mais barato</strong>.`);
    if (a.cLeads < b.cLeads) bad.push(`<strong>Leads caíram</strong> de ${fmt(b.cLeads)} para ${fmt(a.cLeads)}.`);
    else if (a.cLeads > b.cLeads) good.push(`<strong>Leads subiram</strong> de ${fmt(b.cLeads)} para ${fmt(a.cLeads)}.`);
    else if (spend !== null && spend >= DROP) bad.push(`<strong>O gasto subiu ${pct(spend)}</strong> e os leads continuaram em ${fmt(a.cLeads)}.`);
    if (a.cAgendou < b.cAgendou) bad.push(`<strong>Agendamentos caíram</strong> de ${fmt(b.cAgendou)} para ${fmt(a.cAgendou)}.`);
    const marks = Object.values(events).filter((e) => e.date >= w.before.from && e.date <= w.now.to).sort((x, y) => x.date.localeCompare(y.date));
    return { bad, good, marks };
  }
  function weekStatus(w) {
    if (!w) return { tone: "neutral", word: "Sem dados" };
    if (w.early || !w.a) return { tone: "neutral", word: "Cedo para dizer" };
    return signalsOf(w).bad.length ? { tone: "watch", word: "Ficar de olho" } : { tone: "good", word: "OK" };
  }
  // Semanas de segunda a domingo. Semana incompleta é comparada pela média por dia.
  function renderWeeks(key) {
    const rows = allRows().filter((r) => r.data >= NEW_TEAM_START && (key === "todos" || r.canal === key));
    if (!rows.length) return "";
    const monday = (d) => toIso(toTime(d) - ((new Date(toTime(d)).getUTCDay() + 6) % 7) * DAY);
    const starts = [...new Set(rows.map((r) => monday(r.data)))].sort();
    const weeks = starts.map((from) => {
      const to = toIso(toTime(from) + 6 * DAY), list = rows.filter((r) => r.data >= from && r.data <= to);
      const dates = [...new Set(list.map((r) => r.data))].sort(), until = from === starts[starts.length - 1] ? dates[dates.length - 1] : to, sales = macroData((d) => d >= NEW_TEAM_START && d >= from && d <= until).channel; // na semana aberta, conta leads só até o último dia com gasto
      const ads = key === "todos" ? MACRO.map(([k]) => k) : [key], keys = key === "todos" ? Object.keys(sales) : [key];
      return { from: dates[0], to: dates[dates.length - 1], n: dates.length, t: sum(list), leads: keys.reduce((x, k) => x + sales[k].leads, 0), agendou: keys.reduce((x, k) => x + sales[k].agendou, 0), adLeads: ads.reduce((x, k) => x + sales[k].leads, 0) };
    });
    const lines = weeks.map((w, i) => {
      const p = weeks[i - 1], c = p ? change(w.t.cliques / w.n, p.t.cliques / p.n) : null;
      const enough = p && w.n >= 4 && p.n >= 4;
      const tag = c === null ? "—" : !enough ? `<span class="adsd-tag neutral">Cedo para dizer</span>` : Math.abs(c) < 10 ? `<span class="adsd-tag neutral">Igual</span>` : c > 0 ? `<span class="adsd-tag good">Subiu ${pct(c)}</span>` : `<span class="adsd-tag ${c <= -DROP ? "bad" : "neutral"}">Caiu ${pct(c)}</span>`;
      return `<tr><th scope="row">${span(w)}${w.n < 7 ? `<small>${plural(w.n, "dia", "dias")} de 7</small>` : ""}</th><td>${fmt(w.t.custo, "money")}</td><td>${fmt(w.t.cliques)}</td><td>${fmt(w.leads)}</td><td>${fmt(w.agendou)}</td><td>${fmt(ratio(w.t.custo, w.adLeads), "money")}</td><td>${tag}</td></tr>`;
    }).reverse();
    return `<h4 class="adsd-subtitle adsd-next">Semana a semana</h4><div class="ads-table-wrap"><table class="ads-table adsd-table"><thead><tr><th scope="col">Semana</th><th scope="col">Gasto</th><th scope="col">Cliques</th><th scope="col">Leads</th><th scope="col">Agendaram</th><th scope="col">Custo por lead dos canais</th><th scope="col">Cliques por dia</th></tr></thead><tbody>${lines.join("")}</tbody></table></div>`;
  }
  function macroDetail(key, label, data) {
    const rows = data.rows.filter((r) => key === "todos" || r.canal === key);
    if (!rows.length) return `<p class="ads-empty">Ainda não há números de ${label} na planilha. Baixe o relatório por dia no gerenciador de anúncios e use “Atualizar com a planilha” no topo da página.</p>`;
    const tree = {};
    rows.forEach((r) => { const c = (tree[r.campanha] = tree[r.campanha] || { rows: [], groups: {} }); c.rows.push(r); (c.groups[r.grupo] = c.groups[r.grupo] || []).push(r); });
    const cells = (t) => `<td>${fmt(t.custo, "money")}</td><td>${fmt(t.cliques)}</td><td>${fmt(ratio(t.custo, t.cliques), "money")}</td><td>${fmt(t.conversoes)}</td><td>${fmt(t.leads)}</td><td>${fmt(t.agendados)}</td>`;
    const body = Object.entries(tree).map(([name, c]) => [name, sum(c.rows), c.groups]).sort((a, b) => b[1].custo - a[1].custo)
      .map(([name, t, groups]) => `<tr class="adsd-camp"><th scope="row">${esc(name)}</th>${cells(t)}</tr>${Object.entries(groups).map(([g, r]) => [g, sum(r)]).filter(([, s]) => s.custo > 0).sort((a, b) => b[1].custo - a[1].custo).map(([g, s]) => `<tr class="adsd-grp"><th scope="row">${groupButton(`${name}|${g}`)}</th>${cells(s)}</tr>${groupDetail(`${name}|${g}`, 7)}`).join("")}`).join("");
    return `<div class="ads-table-wrap"><table class="ads-table adsd-table"><thead><tr><th scope="col">Campanha e grupo</th><th scope="col">Gasto</th><th scope="col">Cliques</th><th scope="col">Custo por clique</th><th scope="col">Pedidos</th><th scope="col">Leads</th><th scope="col">Agendaram</th></tr></thead><tbody>${body}</tbody></table></div>
      <button type="button" class="adsd-save" data-open-days="${key}">Ver ${key === "todos" ? "tudo" : label} dia a dia</button>`;
  }
  let trendMetric = "leads", allGroups = false;
  const TREND = [["leads", "Leads", "int"], ["agendou", "Agendaram", "int"], ["custo", "Gasto", "money"], ["cliques", "Cliques", "int"]];
  // Até 14 dias mostra por dia; mais que isso, por semana; mais que 14 semanas, por mês.
  function buckets(from, to) {
    const total = Math.round((toTime(to) - toTime(from)) / DAY) + 1, list = [];
    for (let t = toTime(from); t <= toTime(to);) {
      const a = toIso(t);
      let b = a;
      if (total > 98) b = toIso(Date.UTC(+a.slice(0, 4), +a.slice(5, 7), 0));
      else if (total > 14) b = toIso(t + ((7 - new Date(t).getUTCDay()) % 7) * DAY);
      if (b > to) b = to;
      // Barra clara: semana ou mês que não está completo, ou o dia de hoje.
      const full = total > 98 ? a.endsWith("-01") && toIso(toTime(b) + DAY).endsWith("-01") : total > 14 ? toTime(b) - toTime(a) === 6 * DAY : b < toIso(Date.now());
      list.push({ from: a, to: b, key: a, part: !full, label: total > 98 ? MONTH_NAMES[+a.slice(5, 7) - 1].slice(0, 3) : short(a), sub: total > 98 ? a.slice(0, 4) : total > 14 ? (a === b ? "" : `a ${short(b)}`) : weekday(a) });
      t = toTime(b) + DAY;
    }
    return { list, unit: total > 98 ? "mês" : total > 14 ? "semana" : "dia" };
  }
  // O gasto da Meta chega por quinzena (aba Criativos): só conta a quinzena que cabe inteira no período.
  function metaSpend(from, to) {
    const rows = (criativos || []).filter((r) => r.de >= from && r.ate <= to);
    return rows.length ? { g: rows.reduce((n, r) => n + (r.g || 0), 0), from: rows.map((r) => r.de).sort()[0], to: rows.map((r) => r.ate).sort().pop() } : null;
  }
  function renderMacro() {
    const box = $("adsd-macro"), periods = $("adsd-macro-period");
    if (!box) return;
    const all = [...allRows().map((r) => r.data), ...(leads || []).map((r) => r.d)].filter((d) => d >= NEW_TEAM_START).sort();
    periods.hidden = !all.length;
    if (!all.length) {
      $("adsd-macro-note").textContent = "";
      box.innerHTML = `<p class="ads-empty">${loaded ? "Ainda não há dados. Use “Atualizar com a planilha” no topo da página." : loadFailed ? "Não foi possível carregar os dados. Recarregue a página." : "Carregando…"}</p>`;
      return;
    }
    // Período
    const end = all[all.length - 1], lastData = allRows().map((r) => r.data).sort().pop() || end;
    const months = [...new Set(all.map((d) => d.slice(0, 7)))].filter((m) => m >= "2026-12").reverse().slice(0, 2);
    const back = (k) => toIso(toTime(lastData) - (Number(k) - 1) * DAY), quick = ["7", "14", "30"].filter((k) => back(k) > NEW_TEAM_START);
    if (!["agora", "datas", ...quick, ...months].includes(macroPeriod)) macroPeriod = "agora";
    if (macroPeriod === "datas" && !macroDates.from) { macroDates.from = NEW_TEAM_START; macroDates.to = end; }
    periods.innerHTML = pills("data-periodo", [["agora", `Desde ${short(NEW_TEAM_START)}`], ...months.map((m) => [m, MONTH_NAMES[+m.slice(5) - 1]]), ...quick.map((k) => [k, `${k} dias`]), ["datas", "Datas"]], macroPeriod);
    $("adsd-macro-dates").hidden = macroPeriod !== "datas";
    $("adsd-macro-from").value = macroDates.from;
    $("adsd-macro-to").value = macroDates.to;
    let from = NEW_TEAM_START, to = end;
    if (macroPeriod === "datas") [from, to] = [macroDates.from, macroDates.to].sort();
    else if (quick.includes(macroPeriod)) { from = back(macroPeriod); to = lastData; }
    else if (macroPeriod !== "agora") { from = `${macroPeriod}-01`; to = toIso(Date.UTC(+macroPeriod.slice(0, 4), +macroPeriod.slice(5, 7), 0)); }
    if (from < NEW_TEAM_START) from = NEW_TEAM_START;
    if (to > end) to = end;
    const data = macroData((d) => d >= from && d <= to);
    const last = (list) => (list.length ? short(list.sort()[list.length - 1]) : null);
    const lastAds = last(allRows().map((r) => r.data)), lastLead = last((leads || []).map((r) => r.d));
    $("adsd-macro-note").textContent = [lastAds && `Anúncios até ${lastAds}.`, lastLead ? `Leads do comercial até ${lastLead}.` : "Leads: falta a planilha do comercial."].filter(Boolean).join(" ");

    // Canal escolhido: vale para a página inteira
    const names = Object.fromEntries([...MACRO, ...Object.keys(data.others).map((n) => [`o:${n}`, n])]);
    if (macroChannel !== "todos" && !names[macroChannel]) macroChannel = "todos";
    const key = macroChannel, label = key === "todos" ? "Todos os canais" : names[key];
    const got = (f) => Object.values(data.channel).reduce((t, c) => t + c[f], 0);
    const total = { leads: got("leads"), agendou: got("agendou"), andamento: got("andamento"), fora: got("fora") };
    const countOf = (k) => (k === "todos" ? total : k.startsWith("o:") ? data.others[k.slice(2)] || emptyCount() : data.channel[k]);
    const mine = countOf(key);
    const paidKeys = MACRO.map(([k]) => k).filter((k) => data.spend[k] && data.spend[k].custo > 0);
    const spentOf = (k) => (k === "todos" ? paidKeys.reduce((t, x) => t + data.spend[x].custo, 0) : data.spend[k] ? data.spend[k].custo : 0);
    const spent = spentOf(key), onlyGoogle = paidKeys.length === 1 && paidKeys[0] === "google";
    const meta = ["todos", "meta"].includes(key) && !data.spend.meta ? metaSpend(from, to) : null;

    // Semana
    const weeks = Object.fromEntries(["todos", ...MACRO.map(([k]) => k)].map((k) => [k, weekOf(k, to)]));
    const win = weeks.todos && weeks.todos.now ? weeks.todos : null;
    const myLeads = (leads || []).filter((r) => key === "todos" || leadKey(r) === key);
    const leadsIn = (a, b, f) => myLeads.filter((r) => r.d >= a && r.d <= b && (!f || stage(r.s) === f)).reduce((n, r) => n + r.n, 0);
    let say = "Com 2 dias de anúncio, a página começa a comparar uma semana com a outra.", tone = null;
    if (win) {
      const a = leadsIn(win.now.from, win.now.to), b = leadsIn(win.before.from, win.before.to), n = plural(win.n, "dia", "dias");
      say = `De ${span(win.now)} ${a === 1 ? "entrou" : "entraram"} <strong>${plural(a, "lead", "leads")}</strong>: ${a === b ? `igual aos ${n} antes` : `${num.format(Math.abs(a - b))} a ${a > b ? "mais" : "menos"} que nos ${n} antes`}.`;
      const s = weekStatus(key === "todos" || weeks[key] ? weeks[key] : null);
      tone = s.word === "Sem dados" ? null : { ...s, word: s.word === "OK" ? "Tudo certo" : s.word };
    }
    const big = (k, value, format, text) => `<div><dt>${text}</dt><dd>${count(k, value, format)}</dd></div>`;
    const money = spent ? big("gasto", spent, "money", onlyGoogle ? "gasto no Google" : "gasto em anúncio") : meta && key === "meta" ? big("gasto", meta.g, "money", `gasto na Meta, de ${span(meta)}`) : big("andamento", mine.andamento, "int", "em andamento");
    const hero = `<section class="adsd-hero">
        <div class="adsd-hero-say">${tone ? `<span class="adsd-tag ${tone.tone}">${tone.word}</span>` : ""}<h4>${esc(label)}</h4><p>${say}</p>${key === "todos" ? "" : `<button type="button" class="adsd-back" data-macro="todos">Ver todos os canais</button>`}</div>
        <dl>${big("leads", mine.leads, "int", mine.leads === 1 ? "lead" : "leads")}${big("agendou", mine.agendou, "int", "agendaram ou apresentaram")}${big("fora", mine.fora, "int", mine.fora === 1 ? "desqualificado" : "desqualificados")}${money}</dl>
      </section>`;

    // De onde vieram os leads e o que aconteceu com eles
    const order = Object.keys(names).map((k) => [k, countOf(k)]).sort((x, y) => y[1].leads - x[1].leads);
    const alive = order.filter(([, c]) => c.leads > 0), quiet = order.filter(([, c]) => !c.leads).map(([k]) => names[k]);
    const most = Math.max(1, ...alive.map(([, c]) => c.leads));
    const PARTS = [["agendou", "Agendaram ou apresentaram"], ["andamento", "Em andamento"], ["fora", "Desqualificados"]];
    const whoRow = ([k, c]) => `<li><button type="button" class="adsd-who-row" data-who="${esc(k)}" data-macro="${k === key ? "todos" : esc(k)}" aria-pressed="${k === key}" aria-label="${esc(names[k])}: ${plural(c.leads, "lead", "leads")}. ${PARTS.map(([f, t]) => `${t}: ${c[f]}`).join(". ")}.">
        <span class="adsd-who-name">${esc(names[k])}</span><span class="adsd-who-track">${PARTS.map(([f]) => {
          const share = (c[f] / most) * 100;
          return `<span class="adsd-seg ${f}" data-bar="${esc(k)}-${f}" data-side="width" data-v="${share.toFixed(2)}" style="width:${share.toFixed(2)}%">${share >= 5 ? c[f] : ""}</span>`;
        }).join("")}</span><b>${num.format(c.leads)}</b></button></li>`;
    const join = (list) => (list.length > 1 ? `${list.slice(0, -1).join(", ")} e ${list[list.length - 1]}` : list[0]);
    const cell = (l, value) => `<td data-label="${l}">${value}</td>`;
    const line = (head, c, s, cost = c) => `<tr><th scope="row">${head}</th>${cell("Gasto", s ? fmt(s, "money") : "—")}${cell("Leads", num.format(c.leads))}${cell("Agendaram", num.format(c.agendou))}${cell("Em andamento", num.format(c.andamento))}${cell("Desqualificados", num.format(c.fora))}${cell("Custo por lead", s ? fmt(ratio(s, cost.leads), "money") : "—")}${cell("Custo por agendamento", s ? fmt(ratio(s, cost.agendou), "money") : "—")}</tr>`;
    // O custo do total usa só os canais que têm gasto na planilha.
    const paid = emptyCount();
    paidKeys.forEach((k) => Object.keys(paid).forEach((f) => { paid[f] += data.channel[k][f]; }));
    const heads = ["Canal", "Gasto", "Leads", "Agendaram", "Em andamento", "Desqualificados", "Custo por lead", "Custo por agendamento"];
    const tableHtml = `<div class="ads-table-wrap"><table class="ads-table adsd-table adsd-channels"><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${order.map(([k, c]) => line(esc(names[k]), c, spentOf(k))).join("")}</tbody><tfoot>${line("Todos", total, spentOf("todos"), paid)}</tfoot></table></div>`;
    const confirmed = data.spend.google ? data.spend.google.leads : 0;
    const who = `<section class="ads-block">
        <h4 class="adsd-subtitle">De onde vieram os leads e o que aconteceu com eles</h4>
        <p class="adsd-help">Clique em um canal para a página inteira mostrar só ele.</p>
        <p class="adsd-key">${PARTS.map(([f, t]) => `<span><i class="adsd-seg ${f}"></i>${t}</span>`).join("")}</p>
        ${alive.length ? `<ul class="adsd-who${key === "todos" ? "" : " chosen"}">${alive.map(whoRow).join("")}</ul>` : `<p class="ads-empty">Nenhum lead nesse período.</p>`}
        ${quiet.length ? `<p class="adsd-help">Sem lead no período: ${esc(join(quiet))}.</p>` : ""}
        ${more("canais", "Ver os números em tabela", `${tableHtml}<p class="adsd-help">“Site” junta tudo que chega pelo site: anúncio do Google e quem achou sozinho.${confirmed ? ` ${plural(confirmed, "lead foi confirmado", "leads foram confirmados")} como anúncio do Google.` : ""} O custo por lead divide o gasto do Google por todos os leads do site.</p>`)}
      </section>`;

    // Evolução
    const adRows = data.rows.filter((r) => key === "todos" || r.canal === key), hasAds = adRows.some((r) => r.custo > 0);
    const options = TREND.filter(([k]) => hasAds || ["leads", "agendou"].includes(k));
    const metric = options.find(([k]) => k === trendMetric) || options[0];
    const ofAds = ["custo", "cliques"].includes(metric[0]), { list, unit } = buckets(from, ofAds && lastData < to && lastData >= from ? lastData : to);
    const points = list.map((b) => {
      const t = sum(adRows.filter((r) => r.data >= b.from && r.data <= b.to)), v = { leads: leadsIn(b.from, b.to), agendou: leadsIn(b.from, b.to, "agendou"), custo: t.custo, cliques: t.cliques };
      return { ...b, value: v[metric[0]], tip: `<strong>${b.from === b.to ? `${short(b.from)}, ${weekday(b.from)}` : span(b)}</strong>${plural(v.leads, "lead", "leads")}<br>${num.format(v.agendou)} ${v.agendou === 1 ? "agendou" : "agendaram"}${hasAds ? `<br>${fmt(v.custo, "money")} de gasto<br>${plural(v.cliques, "clique", "cliques")}` : ""}` };
    });
    const trendHelp = { leads: "Quantos leads entraram.", agendou: "Dos leads que entraram, quantos já agendaram ou apresentaram. Os mais novos ainda podem agendar.", custo: "Quanto foi gasto em anúncio, em reais.", cliques: "Quantas pessoas clicaram no anúncio." }[metric[0]];
    const w = key.startsWith("o:") ? null : weeks[key];
    const sig = w && w.a ? signalsOf(w) : null;
    const news = sig ? [...sig.bad.map((t) => ["bad", t]), ...sig.good.map((t) => ["good", t])] : [];
    const trend = `<section class="ads-block">
        <div class="adsd-chart-head"><h4>${key === "todos" ? "Como foi" : esc(label)}, por ${unit}</h4><div class="ads-tabs" role="group" aria-label="O que mostrar">${pills("data-trend", options, metric[0])}</div></div>
        <p class="adsd-help">${trendHelp}${list.some((b) => b.part) ? ` Barra clara: ${unit === "semana" ? "semana incompleta" : `${unit} incompleto`}.` : ""}</p>
        ${columns("t", points, metric[2])}
        ${news.length ? `<div class="adsd-week ${sig.bad.length ? "watch" : "good"}"><strong class="adsd-week-title">O que mudou nos últimos ${plural(w.n, "dia", "dias")}</strong><ul>${news.map(([k, t]) => `<li class="${k}">${t}</li>`).join("")}</ul></div>` : ""}
        ${w && w.a ? more("semana", "Ver a comparação completa, semana a semana", `<p class="adsd-cmp-dates"><span>Agora: ${span(w.now)}</span><span>Antes: ${span(w.before)}</span></p><div class="adsd-cmps">${WEEK_CARDS.map((m) => compareCard(m, w.b, w.a, w.a.cLeads + w.b.cLeads < EARLY)).join("")}</div>${renderWeeks(key)}`) : ""}
      </section>`;

    // Onde o dinheiro foi
    const groups = {};
    adRows.forEach((r) => { (groups[groupKey(r)] = groups[groupKey(r)] || []).push(r); });
    const ranked = Object.entries(groups).map(([k, r]) => [k, sum(r)]).filter(([, t]) => t.custo > 0).sort((a, b) => b[1].custo - a[1].custo);
    const top = ranked.length ? ranked[0][1].custo : 1, shown = allGroups || ranked.length <= 6 ? ranked : ranked.slice(0, 5);
    const cost = key === "todos" ? paid : mine;
    const groupRow = ([k, t]) => `<li><button type="button" class="adsd-money-row" data-group-key="${esc(k)}" aria-expanded="${openGroups.has(k)}">
        <span class="adsd-money-name">${esc(k.split("|")[1].replace(/^[A-Z]+\d+\s*[-·]\s*/, ""))}</span><span class="adsd-money-track">${bar(`g-${k}`, (t.custo / top) * 100)}</span><b>${fmt(t.custo, "money")}</b><small>${t.leads ? `${plural(t.leads, "lead", "leads")}, ${fmt(t.custo / t.leads, "money")} cada` : "nenhum lead ainda"}</small></button>${openGroups.has(k) ? `<div class="adsd-money-open">${groupInfoHtml(k)}</div>` : ""}</li>`;
    const metaLine = meta && key === "todos" ? `<p class="adsd-missing"><strong>A Meta gastou mais ${fmt(meta.g, "money")}</strong> de ${span(meta)}. Esse valor chega por quinzena, por isso não entra na soma. O detalhe está em Anúncios › Criativos.</p>` : "";
    const where = ranked.length ? `<section class="ads-block">
        <h4 class="adsd-subtitle">Onde o dinheiro foi</h4>
        <p class="adsd-help">${fmt(spent, "money")}${onlyGoogle ? " no Google" : ""}, por assunto do anúncio.${cost.leads ? ` Cada lead ${onlyGoogle ? "do site " : ""}custou ${fmt(ratio(spent, cost.leads), "money")}${cost.agendou ? ` e cada agendamento, ${fmt(ratio(spent, cost.agendou), "money")}` : ""}.` : ""} Clique em um assunto para ver as palavras e os anúncios.</p>
        <ul class="adsd-money">${shown.map(groupRow).join("")}</ul>
        ${ranked.length > 6 ? `<button type="button" class="adsd-link" data-all-groups aria-expanded="${allGroups}">${allGroups ? "Ver só os 5 maiores" : `Ver os outros ${ranked.length - 5}`}</button>` : ""}
        <p class="adsd-help">Aqui só contam os leads confirmados como vindos do anúncio.</p>
        ${metaLine}
        ${more("campanhas", "Ver por campanha, em tabela", macroDetail(key, label, data))}
      </section>` : key === "meta" ? `<section class="ads-block"><h4 class="adsd-subtitle">Onde o dinheiro foi</h4><p class="adsd-help">${meta ? `A Meta gastou ${fmt(meta.g, "money")} de ${span(meta)}. ` : ""}O gasto da Meta chega por quinzena, arte por arte.</p><button type="button" class="adsd-save" data-go="criativos">Ver os criativos da Meta</button></section>` : "";
    paint(box, `${hero}${leads ? "" : `<p class="adsd-missing"><strong>Falta a planilha do comercial.</strong> Por enquanto só aparecem os leads ligados ao clique do anúncio. Importe o arquivo em “Atualizar com a planilha”, no topo da página.</p>`}${who}${trend}${where}`);
  }
  // Divide respeitando aspas: a observação do comercial pode ter quebra de linha.
  function splitRecords(text, sep) {
    const out = [];
    let row = [], cell = "", quoted = false;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"' && !cell) quoted = true;
      else if (c === sep) { row.push(cell.trim()); cell = ""; } else if (c === "\n") { row.push(cell.trim()); out.push(row); row = []; cell = ""; } else cell += c;
    }
    row.push(cell.trim());
    out.push(row);
    return out;
  }
  function parseLeads(text) {
    const first = text.split("\n").find((l) => l.trim()) || "";
    for (const sep of SEPARATORS) {
      const head = splitLine(first, sep).map(plain);
      const at = (...names) => head.findIndex((h) => names.includes(h));
      const d = at("data de entrada", "data"), o = at("origem"), s = at("status"), q = at("quantidade"), g = at("codigo do clique (google)");
      if (d < 0 || o < 0 || s < 0) continue;
      const counts = {};
      let skipped = 0, total = 0;
      splitRecords(text.slice(text.indexOf(first)), sep).slice(1).forEach((cells) => {
        if (!cells.some((c) => c)) return;
        const date = parseDate(cells[d] || ""), n = q < 0 ? 1 : parseNumber(cells[q] || "");
        if (!date || !n) { skipped += 1; return; }
        const row = { d: date, o: (cells[o] || "").replace(/\s+/g, " ") || "Não informado", s: (cells[s] || "").replace(/\s+/g, " ") || "Sem status", n: 0 };
        if (g >= 0 && cells[g]) row.p = 1;
        const key = [row.d, row.o, row.s, row.p || 0].join("|");
        (counts[key] = counts[key] || row).n += n;
        total += n;
      });
      const rows = Object.values(counts);
      return { errors: rows.length ? [] : ["Nenhum lead com data na planilha do comercial."], docs: {}, leads: rows, total, skipped };
    }
    return null;
  }

  // ---- Filtros e desenho --------------------------------------------------------
  function renderFilters() {
    const rows = allRows();
    const fill = (id, first, list, value) => {
      const el = $(id);
      el.innerHTML = `<option value="${first[0]}">${first[1]}</option>` + list.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
      el.value = value;
      if (el.value === value) return value;
      el.value = first[0];
      return first[0];
    };
    const unique = (list) => [...new Set(list)].sort((a, b) => a.localeCompare(b, "pt-BR"));
    filter.channel = fill("adsd-channel", ["todos", "Todos os canais"], unique(rows.map((r) => r.canal)).map((c) => [c, CHANNELS[c] || c]), filter.channel);
    const a = rows.filter((r) => filter.channel === "todos" || r.canal === filter.channel);
    filter.campaign = fill("adsd-campaign", ["todas", "Todas as campanhas"], unique(a.map((r) => r.campanha)).map((c) => [c, c]), filter.campaign);
    const b = a.filter((r) => filter.campaign === "todas" || r.campanha === filter.campaign);
    filter.group = fill("adsd-group", ["todos", "Todos os grupos"], unique(b.map((r) => r.grupo)).map((g) => [g, shortGroup(g)]), filter.group);
    $("adsd-range").value = filter.range;
    window.adsWeekdayChips($("adsd-weekdays"), weekdays, render);
    $("adsd-dates").hidden = filter.range !== "datas";
  }
  function render() {
    if (!$("adsd-cards")) return;
    renderCriativos();
    renderEngajamento();
    renderCampeoes();
    renderVendas();
    renderFilters();
    renderBefore();
    renderMacro();
    const p = period();
    $("adsd-content").hidden = !p;
    $("adsd-empty").hidden = !!p;
    if (!p) {
      $("adsd-empty").textContent = loadFailed ? "Não foi possível carregar os dados. Recarregue a página; se continuar, confira a permissão da coleção marketing_ads_daily no Firebase."
        : loaded ? "Ainda não há dados. Use “Atualizar com a planilha” no topo da página." : "Carregando…";
      $("adsd-note").textContent = "";
      return;
    }
    if (filter.range === "datas") { $("adsd-from").value = p.from; $("adsd-to").value = p.to; }
    const gaps = series([], p).filter((d) => d.missing).length;
    $("adsd-note").textContent = `${span(p)}. ${weekdays.size < 7 ? "Só os dias da semana marcados. " : ""}${p.dates.length ? `Último dia na planilha: ${short(p.dates[p.dates.length - 1])}.` : ""}${gaps ? ` Faltam ${plural(gaps, "dia", "dias")}.` : ""}`;
    const rows = filtered();
    renderSummary(rows, p);
    renderChart(rows, p);
    renderTables(rows, p);
  }

  // ---- Criativos da Meta por quinzena ------------------------------------------
  // Documento "criativos_meta": uma linha por anúncio, conjunto e quinzena (1 a 15 e 16 ao fim do mês).
  // Vem do arquivo criativos-meta-quinzenas.csv (puxar_quinzenas.py, só lê a conta da Meta).
  let criativos = null;
  let crQuinzena = null;
  let crImgs = {};
  let crTxts = {}; // legenda (texto principal) de cada criativo, pelo nome
  const CR_COLS = { de: "quinzena_inicio", ate: "quinzena_fim", camp: "campanha", conj: "conjunto", nome: "anuncio", id: "id_anuncio", st: "status_meta", g: "gasto", imp: "impressoes", fr: "frequencia", cl: "cliques_link", l: "leads", ag: "agendados", img: "imagem", leg: "legenda", au: "autoria", cr: "criado_em" };
  function parseCriativos(text) {
    const lines = text.split("\n").filter((l) => l.trim());
    for (const sep of SEPARATORS) {
      const head = splitLine(lines[0] || "", sep).map(plain);
      if (!head.includes("quinzena_inicio") || !head.includes("anuncio")) continue;
      const at = (k) => head.indexOf(CR_COLS[k]), errors = [], rows = [], imgs = {}, txts = {};
      ["de", "ate", "nome", "g", "imp", "cl", "l"].forEach((k) => { if (at(k) < 0) errors.push(`Falta a coluna ${CR_COLS[k]}.`); });
      if (errors.length) return { errors, docs: {} };
      lines.slice(1).forEach((line, i) => {
        const c = splitLine(line, sep), get = (k) => (at(k) >= 0 ? c[at(k)] || "" : "");
        const de = parseDate(get("de")), ate = parseDate(get("ate"));
        if (!de || !ate) { errors.push(`Linha ${i + 2}: quinzena sem data.`); return; }
        const r = { de, ate, camp: get("camp"), conj: get("conj"), nome: get("nome"), id: get("id"), st: get("st"), au: plain(get("au")) === "saam" ? "saam" : "agencia" };
        const cr = parseDate(get("cr"));
        if (cr) r.cr = cr;
        if (/^data:image\/(jpeg|png|webp);base64,/.test(get("img"))) imgs[crName(r.nome)] = get("img");
        // No CSV a quebra de linha da legenda vem como \n (uma linha por anúncio).
        if (get("leg")) txts[crName(r.nome)] = get("leg").replace(/\\n/g, "\n").slice(0, 3000);
        for (const k of ["g", "imp", "fr", "cl", "l", "ag"]) {
          if (k === "ag" && get(k) === "") continue;
          r[k] = parseNumber(get(k));
          if (r[k] === null) { errors.push(`Linha ${i + 2}: "${CR_COLS[k]}" não é um número.`); return; }
        }
        rows.push(r);
      });
      if (!rows.length) errors.push("Nenhum anúncio na planilha de criativos.");
      return { errors, docs: {}, criativos: rows, imgs, txts };
    }
    return null;
  }
  // O mesmo anúncio roda em mais de um conjunto: junta pelo nome, sem o final " - BR" ou " - Nucleo".
  const crName = (n) => String(n).replace(/\s+-\s+(br|nucleo|núcleo)$/i, "").trim();
  function crGroup(rows) {
    const out = {};
    rows.forEach((r) => {
      const k = crName(r.nome), t = out[k] || (out[k] = { nome: k, g: 0, imp: 0, cl: 0, l: 0, ag: null, fr: 0, ativo: false, au: "agencia", conj: [] });
      t.g += r.g; t.imp += r.imp; t.cl += r.cl; t.l += r.l;
      if (Number.isFinite(r.ag)) t.ag = (t.ag || 0) + r.ag;
      t.fr = Math.max(t.fr, r.fr || 0);
      if (r.st === "ACTIVE") t.ativo = true;
      if (r.au === "saam") t.au = "saam";
      if (r.cr && (!t.cr || r.cr < t.cr)) t.cr = r.cr;
      t.conj.push(r);
    });
    return out;
  }
  const crSpan = (de, ate) => (de.slice(5, 7) === ate.slice(5, 7) ? `${de.slice(8, 10)} a ${short(ate)}` : `${short(de)} a ${short(ate)}`);
  const crDays = (de, ate) => Math.round((toTime(ate) - toTime(de)) / DAY) + 1;
  const crFull = (de) => (de.slice(8, 10) === "01" ? 15 : new Date(Number(de.slice(0, 4)), Number(de.slice(5, 7)), 0).getDate() - 15);
  // Regras de leitura (iguais para todos os criativos da quinzena):
  // trocar = frequência 3 ou mais, ou gastou o dobro do custo médio sem lead, ou lead a mais do dobro da média;
  // deu certo = lead no custo médio ou abaixo; quase não roda = menos de R$ 15 na quinzena; o resto, observar.
  // Anúncio pausado que nunca gastou = reserva; publicado há 7 dias ou menos e com pouco gasto = começou agora (não julgar ainda).
  function crJudge(c, avg, prev, fim) {
    const cpl = ratio(c.g, c.l), ref = avg || 100, money2 = (v) => fmt(v, "money");
    const ag = c.ag ? ` e ${plural(c.ag, "agendou", "agendaram")}` : "";
    if (!c.ativo && !c.g) return { k: "reserve", tag: "Na reserva", why: "Pronto no Gerenciador e pausado. Ainda não foi ao ar." };
    if (c.cr && fim && crDays(c.cr, fim) <= 7 && c.g < 15) return { k: "new", tag: "Começou agora", why: `Publicado em ${short(c.cr)}. Nos primeiros dias o Meta testa devagar: a leitura vale depois de uma semana.` };
    if (c.g < 15) return { k: "quiet", tag: "Quase não roda", why: `O Meta gastou só ${money2(c.g)}: ele está preferindo os outros anúncios.${prev && prev.g < 15 ? " Segunda quinzena assim: dá para trocar por um ângulo novo." : ""}` };
    if (c.fr >= 3) return { k: "bad", tag: "Trocar", why: `Frequência ${num.format(c.fr)}: as mesmas pessoas já viram muitas vezes.` };
    if (!c.l && c.g >= Math.max(2 * ref, 100)) return { k: "bad", tag: "Trocar", why: `Gastou ${money2(c.g)} sem nenhum lead (o custo médio da quinzena é ${money2(ref)}).` };
    if (c.l && cpl > 2 * ref && c.g >= 100) return { k: "bad", tag: "Trocar", why: `Lead a ${money2(cpl)}, mais que o dobro da média (${money2(ref)}).` };
    if (c.ag && c.l) return { k: "good", tag: "Deu certo", why: `${plural(c.l, "lead", "leads")}${ag}. É o que mais importa.` };
    if (c.l >= 2 && cpl <= ref * 1.2) return { k: "good", tag: "Deu certo", why: `${plural(c.l, "lead", "leads")} a ${money2(cpl)} cada (média ${money2(ref)}).` };
    if (c.l === 1 && cpl <= ref) return { k: "good", tag: "Deu certo", why: `1 lead a ${money2(cpl)} (média ${money2(ref)}). Ainda pouco volume: confirme na próxima quinzena.` };
    return { k: "watch", tag: "Observar", why: c.l ? `${plural(c.l, "lead", "leads")} a ${money2(cpl)} cada (média ${money2(ref)}). Ainda não dá para dizer.` : `${money2(c.g)} gastos e nenhum lead ainda. Se passar de ${money2(Math.max(2 * ref, 100))} sem lead, trocar.` };
  }
  function crVersus(c, prev) {
    if (!prev || prev.g < 15 || c.g < 15) return "";
    const ctr = (x) => (x.imp > 0 ? (x.cl / x.imp) * 100 : null), a = ctr(c), b = ctr(prev);
    const parts = [];
    if (a !== null && b) { const d = change(a, b); if (Math.abs(d) >= 15) parts.push(`cliques por impressão ${d > 0 ? "subiram" : "caíram"} ${pct(d)}`); }
    const ca = ratio(c.g, c.l), cb = ratio(prev.g, prev.l);
    if (ca && cb) { const d = change(ca, cb); if (Math.abs(d) >= 15) parts.push(`custo por lead ${d > 0 ? "subiu" : "caiu"} ${pct(d)}`); }
    return parts.length ? `<p class="adsd-cr-vs">Na quinzena anterior: ${parts.join(", ")}.</p>` : "";
  }
  let crModo = "m"; // mês é o padrão; quinzena fica como opção
  const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const CR_ORDER = { good: 0, watch: 1, bad: 2, new: 3, quiet: 4, reserve: 5 };
  function renderCriativos() {
    const box = $("adsd-criativos");
    if (!box) return;
    if (!criativos || !criativos.length) {
      box.innerHTML = `<p class="ads-empty">${loadFailed ? "Não foi possível carregar os dados." : loaded ? "Ainda não há criativos. Solte o arquivo criativos-meta-quinzenas.csv em “Atualizar com a planilha”, no topo da página." : "Carregando…"}</p>`;
      return;
    }
    // Período: mês (chave AAAA-MM) ou quinzena (chave = primeiro dia).
    const mes = crModo === "m", keyOf = (r) => (mes ? r.de.slice(0, 7) : r.de);
    const qs = [...new Set(criativos.map(keyOf))].sort();
    const rowsOf = (k) => criativos.filter((r) => keyOf(r) === k);
    const endOf = (k) => rowsOf(k).map((r) => r.ate).sort().pop();
    const monthEnd = (k) => `${k}-${String(new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)), 0).getDate()).padStart(2, "0")}`;
    const label = (k, year) => (mes ? `${MESES[Number(k.slice(5, 7)) - 1]}${year ? `/${k.slice(0, 4)}` : ""}` : `${crSpan(k, endOf(k))}${year ? `/${k.slice(0, 4)}` : ""}`);
    const daysIn = (k) => (mes ? crDays(`${k}-01`, endOf(k)) : crDays(k, endOf(k)));
    const fullIn = (k) => (mes ? crDays(`${k}-01`, monthEnd(k)) : crFull(k));
    if (!qs.includes(crQuinzena)) {
      const last = qs[qs.length - 1];
      crQuinzena = daysIn(last) >= 7 || qs.length < 2 ? last : qs[qs.length - 2];
    }
    const k = crQuinzena, prevK = qs[qs.indexOf(k) - 1];
    const now = crGroup(rowsOf(k)), before = prevK ? crGroup(rowsOf(prevK)) : {};
    const list = Object.values(now), tg = list.reduce((n, c) => n + c.g, 0), tl = list.reduce((n, c) => n + c.l, 0), avg = ratio(tg, tl);
    const fix = (t) => (mes ? t.replace("Segunda quinzena assim", "Segundo mês assim").replace("da quinzena", "do mês").replace("Na quinzena anterior", "No mês anterior").replace("na próxima quinzena", "no próximo mês") : t);
    const judged = list.map((c) => ({ c, j: crJudge(c, avg, before[c.nome], endOf(k)), prev: before[c.nome] }))
      .sort((x, y) => CR_ORDER[x.j.k] - CR_ORDER[y.j.k] || y.c.g - x.c.g);
    const who = (au) => `<span class="adsd-cr-who ${au}">${au === "saam" ? "SAAM" : "Agência"}</span>`;
    const thumb = (n, cls) => (crImgs[n] ? `<button type="button" class="adsd-cr-zoom ${cls}" data-cr-img="${esc(n)}" aria-label="Ampliar a arte de ${esc(n)}"><img src="${crImgs[n]}" alt="" loading="lazy"></button>` : `<span class="adsd-cr-noimg ${cls}" aria-hidden="true"></span>`);
    const side = (au) => {
      const v = list.filter((c) => c.au === au), g = v.reduce((n, c) => n + c.g, 0), l = v.reduce((n, c) => n + c.l, 0);
      return v.length ? `${who(au)} ${plural(l, "lead", "leads")}${l ? ` a ${fmt(ratio(g, l), "money")}` : ""} <small>(${fmt(g, "money")})</small>` : `${who(au)} <small>${au === "saam" ? "ainda sem criativos" : "sem criativos"}</small>`;
    };
    // Lista do período: uma linha por criativo, do que deu certo ao que quase não rodou.
    // Cartões agrupados pela leitura: deu certo, observar, trocar e quase não rodou.
    const vs = (c, prev) => fix(crVersus(c, prev).replace(/<[^>]+>/g, ""));
    // Legenda do anúncio, embaixo da imagem e dos números: começa nas primeiras linhas e abre inteira no botão.
    const caption = (n) => {
      const t = crTxts[n];
      if (!t) return "";
      const long = t.length > 160 || t.split("\n").length > 3;
      return `<div class="adsd-cr-leg"><span>Legenda</span><p class="${long ? "cut" : ""}">${esc(t)}</p>${long ? `<button type="button" class="adsd-cr-more" data-cr-more aria-expanded="false">Ver legenda inteira</button>` : ""}</div>`;
    };
    const card = ({ c, j, prev }) => `<article class="adsd-cr-item ${j.k}">
        ${thumb(c.nome, "adsd-cr-big")}
        <div class="adsd-cr-body">
          <header><h5>${esc(c.nome)}</h5><p>${who(c.au)}${c.ativo ? "" : `<span class="adsd-cr-paused">pausado</span>`}</p></header>
          <dl class="adsd-cr-nums"><div><dt>Gasto</dt><dd>${fmt(c.g, "money")}</dd></div><div><dt>Leads</dt><dd>${fmt(c.l)}</dd></div><div><dt>Custo por lead</dt><dd>${c.l ? fmt(ratio(c.g, c.l), "money") : "—"}</dd></div><div><dt>Cliques</dt><dd>${fmt(c.cl)}</dd></div></dl>
          <p class="adsd-cr-why">${esc(fix(j.why))}</p>${vs(c, prev) ? `<p class="adsd-cr-vs">${esc(vs(c, prev))}</p>` : ""}
        </div>
        ${caption(c.nome)}
      </article>`;
    const GROUPS = [["good", "Deu certo", "Trazem lead no custo médio ou abaixo. Manter e fazer variações do mesmo tema."], ["watch", "Observar", "Ainda sem número para decidir."], ["bad", "Trocar", "Gastaram sem lead, o lead saiu caro demais ou o público cansou."], ["new", "Começaram agora", "Publicados há uma semana ou menos. Ainda em aprendizado: não julgar."], ["quiet", "Quase não rodaram", "O Meta quase não mostrou. Se continuar assim, trocar por um ângulo novo."], ["reserve", "Na reserva", "Prontos no Gerenciador, pausados. Para ligar no lugar de um anúncio que precisa ser trocado."]];
    const lines = GROUPS.map(([g, title, help]) => {
      const items = judged.filter((x) => x.j.k === g);
      return items.length ? `<section class="adsd-cr-group ${g}"><h4><i aria-hidden="true"></i>${title} <small>${items.length}</small></h4><p class="adsd-help">${help}</p><div class="adsd-cr-items">${items.map(card).join("")}</div></section>` : "";
    }).join("");
    const modeBtn = (m, text) => `<button type="button" class="ads-tab${crModo === m ? " active" : ""}" data-cr-modo="${m}" aria-pressed="${crModo === m}">${text}</button>`;
    const partial = daysIn(k) < fullIn(k);
    box.innerHTML = `
      <div class="adsd-top">
        <div class="ads-block-head"><h3>Criativos da Meta</h3><p>O que está rodando, o que deu certo e o que precisamos trocar.</p></div>
        <div class="adsd-cr-controls">
          <div class="ads-tabs adsd-cr-modo" role="group" aria-label="Ver por">${modeBtn("m", "Por mês")}${modeBtn("q", "Por quinzena")}</div>
          <label class="adsd-range">${mes ? "Mês" : "Quinzena"}<select id="adsd-cr-q">${qs.slice().reverse().map((q) => `<option value="${q}"${q === k ? " selected" : ""}>${label(q, true)}</option>`).join("")}</select></label>
        </div>
      </div>
      <section class="ads-block">
        <div class="adsd-cr-kpis">
          <div><span>Gasto</span><b>${fmt(tg, "money")}</b></div>
          <div><span>Leads</span><b>${fmt(tl)}</b></div>
          <div><span>Custo por lead</span><b>${avg ? fmt(avg, "money") : "—"}</b></div>
          <div class="adsd-cr-who-box"><span>Quem fez</span><p>${side("agencia")}</p><p>${side("saam")}</p></div>
        </div>
        ${partial ? `<p class="adsd-missing"><strong>${mes ? "Mês" : "Quinzena"} em andamento:</strong> ${plural(daysIn(k), "dia", "dias")} de ${fullIn(k)}. A decisão vale no fim d${mes ? "o mês" : "a quinzena"}.</p>` : ""}
        ${lines}
        <p class="adsd-help">Clique na imagem para ampliar e ler a legenda ao lado da arte. “Leads” é o que o Meta contou; quem agendou de verdade está no Bitrix.</p>
      </section>
      <dialog class="adsd-cr-dialog" id="adsd-cr-dialog"><form method="dialog"><button class="adsd-cr-close" aria-label="Fechar">×</button></form><img alt=""><p></p><div class="adsd-cr-dialog-leg" hidden></div></dialog>`;
  }

  // ---- Planilha -----------------------------------------------------------------
  // Nomes de coluna que a página entende (planilha da equipe, Google Ads e Meta Ads).
  const ALIASES = {
    data: ["data", "dia", "day", "date", "inicio dos relatorios", "reporting starts"],
    canal: ["canal", "channel"],
    campanha: ["campanha", "campaign", "nome da campanha", "campaign name"],
    grupo: ["grupo", "grupo de anuncios", "ad group", "conjunto de anuncios", "nome do conjunto de anuncios", "ad set name"],
    impressoes: ["impressoes", "impr", "impressions"],
    cliques: ["cliques", "clicks", "cliques no link", "link clicks"],
    custo: ["custo", "cost", "gasto", "valor usado (brl)", "valor gasto (brl)", "amount spent (brl)"],
    conversoes: ["conversoes", "conversions", "pedidos", "resultados", "results"],
    leads: ["leads", "leads no bitrix"],
    agendados: ["agendados", "agendaram", "demonstracoes agendadas"],
    desqualificados: ["desqualificados"],
  };
  const isAccent = (c) => c >= 0x300 && c <= 0x36f;
  const plain = (s) => [...String(s).normalize("NFD")].filter((c) => !isAccent(c.charCodeAt(0))).join("").toLowerCase().replace(/[.:]+$/, "").replace(/\s+/g, " ").trim();
  const columnOf = (h) => Object.keys(ALIASES).find((k) => ALIASES[k].includes(plain(h))) || null;
  const stripMark = (t) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);
  function splitLine(line, sep) {
    const out = [];
    let cell = "", quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i];
      if (quoted) {
        if (c === '"' && line[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === sep) { out.push(cell.trim()); cell = ""; } else cell += c;
    }
    out.push(cell.trim());
    return out;
  }
  const SEPARATORS = [String.fromCharCode(9), ";", ","];
  const MONTHS = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
  function parseDate(text) {
    const t = plain(text);
    let m, iso = null;
    if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) iso = [m[1], m[2], m[3]];
    else if ((m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) iso = [m[3], m[2], m[1]];
    else if ((m = t.match(/^(?:[a-z]+\.?,? )?(\d{1,2}) (?:de )?([a-z]{3})[a-z]*\.? (?:de )?(\d{4})$/)) && MONTHS[m[2]]) iso = [m[3], String(MONTHS[m[2]]), m[1]];
    if (!iso) return null;
    const date = `${iso[0]}-${iso[1].padStart(2, "0")}-${iso[2].padStart(2, "0")}`;
    const time = toTime(date);
    return Number.isFinite(time) && toIso(time) === date ? date : null;
  }
  function parseNumber(text) {
    let s = String(text).replace(/R\$|\s/g, "");
    if (["", "—", "-", "--"].includes(s)) return 0;
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
    else if (s.lastIndexOf(",") > s.lastIndexOf(".")) s = s.replace(/\./g, "").replace(",", ".");
    else s = s.replace(/,/g, "");
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  // Resumo da gestão anterior: duas colunas, "antes" e "valor".
  function parseBase(lines) {
    for (const sep of SEPARATORS) {
      const head = splitLine(lines[0], sep).map(plain);
      if (head[0] !== "antes" || head[1] !== "valor") continue;
      const out = { type: "base", titulo: "", periodo: "", aviso: "", valores: {}, notas: [], agora: [] }, errors = [];
      lines.slice(1).forEach((line, i) => {
        // O texto pode ter o próprio separador: junta o que vier depois da primeira coluna.
        const [key, ...rest] = splitLine(line, sep), value = rest.join(`${sep} `);
        const k = plain(key);
        if (["titulo", "periodo", "aviso", "busca_periodo"].includes(k)) out[k] = value;
        else if (k === "nota") out.notas.push(value);
        else if (k === "agora") out.agora.push(value);
        else if (["gasto", "cliques", "leads", "apresentados", "busca_gasto", "busca_cliques", "busca_pedidos", "busca_dias", "dias"].includes(k)) {
          const n = parseNumber(value);
          if (n === null) errors.push(`Linha ${i + 2}: "${value}" não é número.`); else out.valores[k] = n;
        } else errors.push(`Linha ${i + 2}: campo "${key}" não reconhecido.`);
      });
      return { errors, base: out, docs: {} };
    }
    return null;
  }
  function parseSheet(text) {
    const lines = stripMark(text).split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return { errors: [], docs: {} };
    const reference = parseCriativos(stripMark(text).replace(/\r\n?/g, "\n")) || parseBase(lines) || parseGroups(stripMark(text).replace(/\r\n?/g, "\n")) || parseLeads(stripMark(text).replace(/\r\n?/g, "\n"));
    if (reference) return reference;
    // O Google Ads põe título e período antes do cabeçalho: procura a linha que tem as colunas.
    let start = -1, sep = ",", header = [];
    for (let i = 0; i < Math.min(lines.length, 15) && start < 0; i += 1) {
      for (const s of SEPARATORS) {
        const h = splitLine(lines[i], s).map(columnOf);
        if (["data", "custo", "cliques"].every((k) => h.includes(k))) { start = i; sep = s; header = h; break; }
      }
    }
    if (start < 0) return { errors: ["Não achei as colunas de dia, cliques e custo. No Google Ads, use Segmentar › Dia antes de baixar."], docs: {} };
    const missing = REQUIRED.filter((h) => !header.includes(h));
    if (missing.length) return { errors: [`Faltam colunas: ${missing.join(", ")}.`], docs: {} };
    const errors = [], docs = {}, seen = new Set();
    const meta = /conjunto de an|ad set|valor usado|amount spent/i.test(lines[start]);
    lines.slice(start + 1).forEach((line, i) => {
      const cells = splitLine(line, sep), n = start + i + 2;
      if (/^total/i.test(cells[0]) || cells.every((c) => ["", "--", "—"].includes(c))) return;
      if (cells.length !== header.length) { errors.push(`Linha ${n}: ${cells.length} colunas, esperado ${header.length}.`); return; }
      const get = (h) => (header.includes(h) ? cells[header.indexOf(h)] : "");
      const date = parseDate(get("data")), channel = plain(get("canal") || (meta ? "meta" : "google")).replace(/ ads$/, "");
      if (!date) { errors.push(`Linha ${n}: data "${get("data")}" não reconhecida.`); return; }
      if (!CHANNELS[channel]) { errors.push(`Linha ${n}: canal "${channel}" não existe.`); return; }
      if (!get("campanha") || !get("grupo")) { errors.push(`Linha ${n}: falta campanha ou grupo.`); return; }
      const row = { campanha: get("campanha"), grupo: get("grupo") };
      for (const f of [...FIELDS, ...SALES]) {
        if (SALES.includes(f) && get(f) === "") continue;
        row[f] = parseNumber(get(f));
        if (row[f] === null) { errors.push(`Linha ${n}: "${f}" não é um número.`); return; }
      }
      const id = `${date}_${channel}`, unique = `${id}|${groupKey(row)}`;
      if (seen.has(unique)) { errors.push(`Linha ${n}: repetida (${short(date)}, ${row.grupo}).`); return; }
      seen.add(unique);
      (docs[id] = docs[id] || { date, channel, rows: [] }).rows.push(row);
    });
    // Planilha sem as colunas do comercial não apaga o que já foi anotado para o mesmo grupo e dia.
    Object.entries(docs).forEach(([id, d]) => d.rows.forEach((row) => {
      const old = days[id]?.rows.find((r) => groupKey(r) === groupKey(row));
      if (old) SALES.forEach((f) => { if (row[f] === undefined && Number.isFinite(old[f])) row[f] = old[f]; });
    }));
    if (!errors.length && !Object.keys(docs).length) errors.push("Nenhuma linha com dados.");
    return { errors, docs };
  }
  let pending = null;
  function previewSheet() {
    const out = $("adsd-preview"), save = $("adsd-save"), text = $("adsd-csv").value;
    pending = null;
    save.disabled = true;
    if (!text.trim()) { out.innerHTML = ""; return; }
    const result = parseSheet(text);
    if (result.errors.length) {
      out.innerHTML = `<p class="adsd-error">Nada foi salvo. Corrija:</p><ul>${result.errors.slice(0, 6).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`;
      return;
    }
    if (result.groups) {
      out.innerHTML = `<p><strong>O que tem em cada grupo</strong>: ${plural(result.groups.length, "grupo", "grupos")}, ${plural(result.groups.reduce((n, g) => n + g.palavras.length, 0), "palavra", "palavras")} e ${plural(result.groups.reduce((n, g) => n + g.anuncios.length, 0), "anúncio", "anúncios")}.</p>`;
      pending = result;
      save.disabled = false;
      return;
    }
    if (result.criativos) {
      const qs = [...new Set(result.criativos.map((r) => r.de))].sort();
      out.innerHTML = `<p><strong>Criativos da Meta: ${plural(result.criativos.length, "linha", "linhas")}</strong>, ${plural(qs.length, "quinzena", "quinzenas")} (${short(qs[0])} a ${short(result.criativos.map((r) => r.ate).sort().pop())})${Object.keys(result.txts || {}).length ? `, ${plural(Object.keys(result.txts).length, "legenda", "legendas")}` : ""}. As quinzenas do arquivo substituem as que já estavam salvas.</p>`;
      pending = result;
      save.disabled = false;
      return;
    }
    if (result.leads) {
      // Os contatos saem da tela assim que a planilha é lida.
      $("adsd-csv").value = "";
      out.innerHTML = `<p><strong>Planilha do comercial: ${plural(result.total, "lead", "leads")}</strong>. Só o dia, a origem e o status são guardados; nome, telefone e e-mail não.${result.skipped ? ` ${plural(result.skipped, "linha sem data ficou", "linhas sem data ficaram")} de fora.` : ""}</p>`;
      pending = result;
      save.disabled = false;
      return;
    }
    const ids = Object.keys(result.docs), t = sum(ids.flatMap((id) => result.docs[id].rows)), replaced = ids.filter((id) => days[id]).length;
    out.innerHTML = result.base
      ? `<p><strong>Resumo: ${esc(result.base.titulo || "antes")}</strong>. ${fmt(result.base.valores.gasto, "money")} e ${fmt(result.base.valores.leads)} leads.</p>`
      : `<p><strong>${plural(ids.length, "dia", "dias")}</strong>: ${fmt(t.custo, "money")}, ${plural(t.cliques, "clique", "cliques")} e ${plural(t.conversoes, "pedido", "pedidos")}.${replaced ? ` ${plural(replaced, "dia já existe e será atualizado", "dias já existem e serão atualizados")}.` : ""}</p>`;
    pending = result;
    save.disabled = false;
  }
  async function saveSheet() {
    if (!pending) return;
    const out = $("adsd-preview"), save = $("adsd-save"), data = pending;
    save.disabled = true;
    try {
      const batch = window.db.batch(), col = window.db.collection(COLLECTION);
      Object.entries(data.docs).forEach(([id, d]) => batch.set(col.doc(id), { ...d, updatedAt: Date.now() }));
      if (data.base) batch.set(col.doc("base"), { ...data.base, updatedAt: Date.now() });
      if (data.groups) batch.set(col.doc("grupos"), { type: "grupos", groups: data.groups, updatedAt: Date.now() });
      let newLeads = null, newCr = null, newImgs = null, newTxts = null;
      if (data.criativos) {
        const qs = new Set(data.criativos.map((r) => r.de));
        newCr = (criativos || []).filter((r) => !qs.has(r.de)).concat(data.criativos);
        batch.set(col.doc("criativos_meta"), { type: "criativos", rows: newCr, updatedAt: Date.now() });
        // Guarda a imagem de cada criativo que está nos dados (miniaturas de 260 px, para o documento ficar abaixo de 1 MB).
        const keep = new Set(newCr.map((r) => crName(r.nome)));
        newImgs = Object.fromEntries(Object.entries({ ...crImgs, ...(data.imgs || {}) }).filter(([k]) => keep.has(k)));
        batch.set(col.doc("criativos_imagens"), { type: "criativos_img", imgs: newImgs, updatedAt: Date.now() });
        // As legendas ficam num documento próprio, pelo nome do criativo.
        newTxts = Object.fromEntries(Object.entries({ ...crTxts, ...(data.txts || {}) }).filter(([k]) => keep.has(k)));
        batch.set(col.doc("criativos_textos"), { type: "criativos_txt", txts: newTxts, updatedAt: Date.now() });
      }
      if (data.leads) {
        const dates = data.leads.map((r) => r.d).sort(), from = dates[0], to = dates[dates.length - 1];
        newLeads = (leads || []).filter((r) => r.d < from || r.d > to).concat(data.leads);
        batch.set(col.doc("leads"), { type: "leads", rows: newLeads, updatedAt: Date.now() });
      }
      await batch.commit();
      if (newLeads) leads = newLeads;
      if (newCr) { criativos = newCr; crImgs = newImgs; crTxts = newTxts; crQuinzena = null; }
      if (data.groups) groupInfo = data.groups;
      Object.assign(days, data.docs);
      if (data.base) base = data.base;
      loaded = true;
      loadFailed = false;
      pending = null;
      $("adsd-csv").value = "";
      out.innerHTML = `<p class="adsd-ok">Salvo. Tudo atualizado.</p>`;
      render();
      if (window.refreshAdsMonth) window.refreshAdsMonth();
    } catch (error) {
      console.error("Erro ao salvar a planilha de Ads:", error);
      out.innerHTML = `<p class="adsd-error">Não foi possível salvar. Nada foi gravado.</p>`;
      save.disabled = false;
    }
  }
  // O Google Ads exporta CSV em UTF-16; planilhas comuns vêm em UTF-8 ou Windows-1252.
  async function readFile(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text;
    if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le").decode(bytes);
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder("utf-16be").decode(bytes);
    else {
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch (e) { text = new TextDecoder("windows-1252").decode(bytes); }
    }
    $("adsd-csv").value = text;
    previewSheet();
  }
  async function saveEvent() {
    const date = $("adsd-event-date").value, text = $("adsd-event-text").value.trim(), msg = $("adsd-event-msg");
    if (!date || !text) { msg.textContent = "Preencha o dia e o que mudou."; return; }
    const id = `evento_${date}_${Date.now()}`, event = { type: "evento", date, text };
    try {
      await window.db.collection(COLLECTION).doc(id).set({ ...event, updatedAt: Date.now() });
      events[id] = event;
      $("adsd-event-text").value = "";
      msg.textContent = "Marcado.";
      render();
    } catch (error) {
      console.error("Erro ao marcar mudança:", error);
      msg.textContent = "Não foi possível salvar a marca.";
    }
  }

  // Soma do mês por canal: a aba Mês a mês preenche sozinha o que estiver em branco.
  window.adsDailyMonth = function (key, channel) {
    const list = Object.values(days).filter((d) => d.channel === channel && d.date.startsWith(key) && d.date >= NEW_TEAM_START);
    if (!list.length) return null;
    const rows = list.flatMap((d) => d.rows), t = sum(rows);
    const values = { investimento: Math.round(t.custo * 100) / 100, impressoes: t.impressoes, cliques: t.cliques };
    const sales = leads ? macroData((d) => d >= NEW_TEAM_START && d.startsWith(key)).channel[channel] : null;
    if (sales) Object.assign(values, { leads: sales.leads, demonstracoes: sales.agendou });
    else if (rows.some((r) => Number.isFinite(r.leads))) values.leads = t.leads;
    if (!sales && rows.some((r) => Number.isFinite(r.agendados))) values.demonstracoes = t.agendados;
    const [y, m] = key.split("-").map(Number);
    return { values, days: list.length, total: new Date(y, m, 0).getDate() };
  };
  // Recorte livre para a aba Mês e verba: datas, dias da semana e canal.
  const rangeRows = (from, to, set, channel) => allRows().filter((r) => r.data >= NEW_TEAM_START && r.data >= from && r.data <= to && dayOn(r.data, set) && (channel === "total" || r.canal === channel));
  window.adsDailyLast = () => Object.values(days).map((d) => d.date).sort().pop() || null;
  window.adsDailyCount = (from, to, set, channel) => new Set(rangeRows(from, to, set, channel).map((r) => r.data)).size;
  window.adsDailyRange = function (from, to, set, channel) {
    const rows = rangeRows(from, to, set, channel);
    const sales = leads ? macroData((d) => d >= NEW_TEAM_START && d >= from && d <= to && dayOn(d, set)).channel[channel] : null;
    if (!rows.length && !(sales && sales.leads)) return null;
    const values = {}, t = sum(rows);
    if (rows.length) Object.assign(values, { investimento: Math.round(t.custo * 100) / 100, impressoes: t.impressoes, cliques: t.cliques, leads: t.leads, demonstracoes: t.agendados });
    // O lead do fim de semana entra na planilha do comercial só na segunda: vale o maior dos dois.
    if (sales) Object.assign(values, { leads: Math.max(sales.leads, t.leads), demonstracoes: Math.max(sales.agendou, t.agendados) });
    return values;
  };
  // ---- Campeões: os anúncios que mais deram resultado no Meta e no Google ----------------
  // Documento "campeoes" (trafego/varredura-2026-12-14/campeoes/gerar_campeoes.py): o que ganhou,
  // por que ganhou e as versões novas para fazer melhor. Lead que vira reunião vale mais que lead barato.
  let campeoes = null;
  const CH_GRUPOS = { good: "Deu certo", watch: "Bom sinal", warn: "Volume sem qualidade", bad: "Não repetir" };
  function renderCampeoes() {
    const box = $("adsd-campeoes");
    if (!box) return;
    if (!campeoes) {
      box.innerHTML = `<p class="ads-empty">${loadFailed ? "Não foi possível carregar os dados." : loaded ? "Ainda não há campeões salvos." : "Carregando…"}</p>`;
      return;
    }
    const c = campeoes, canais = Array.isArray(c.canais) ? c.canais.filter((x) => x.leads > 0) : [];
    const taxa = (x) => x.apresentados / x.leads, maior = Math.max(...canais.map(taxa), 0.01);
    const linhas = canais.map((x) => `<li><span class="adsd-ch-nome">${esc(x.nome)}</span><span class="adsd-ch-bar" aria-hidden="true"><i style="width:${Math.max(1.5, (taxa(x) / maior) * 100).toFixed(1)}%"></i></span><b>${Math.round(taxa(x) * 100)}%</b><small>${x.apresentados} de ${x.leads} leads</small></li>`).join("");
    const nums = (n) => `<dl class="adsd-cr-nums">${(n || []).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
    const selo = (x) => `<span class="adsd-ch-selo ${esc(x.tipo)}" title="${esc(CH_GRUPOS[x.tipo] || "")}">${esc(x.selo)}</span>`;
    const ideias = (x) => (x.ideias && x.ideias.length ? `<div class="adsd-ch-ideias"><span>Como fazer melhor</span><ul>${x.ideias.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div>` : "");
    const nota = (x) => (x.nota ? `<p class="adsd-ch-nota">${esc(x.nota)}</p>` : "");
    const meta = (x, i) => `<article class="adsd-cr-item adsd-ch-item ${esc(x.tipo)}">
        ${x.img ? `<button type="button" class="adsd-cr-zoom adsd-cr-big" data-ch-img="${i}" aria-label="Ampliar a arte de ${esc(x.nome)}"><img src="${x.img}" alt="" loading="lazy"></button>` : `<span class="adsd-cr-noimg adsd-cr-big" aria-hidden="true"></span>`}
        <div class="adsd-cr-body">
          ${selo(x)}
          <header><h5>${esc(x.nome)}</h5><p><span class="adsd-cr-who ${x.quem === "saam" ? "saam" : "agencia"}">${x.quem === "saam" ? "SAAM" : "Agência"}</span><span class="adsd-cr-paused">${esc(x.periodo)}</span></p></header>
          ${nums(x.nums)}
          <p class="adsd-cr-why">${esc(x.porque)}</p>
        </div>
        ${x.titulo || x.texto ? `<div class="adsd-cr-leg"><span>Título e texto do anúncio</span><p class="${(x.texto || "").length > 160 ? "cut" : ""}"><b>${esc(x.titulo || "")}</b>${x.texto ? `\n${esc(x.texto)}` : ""}</p>${(x.texto || "").length > 160 ? `<button type="button" class="adsd-cr-more" data-ch-more aria-expanded="false">Ver texto inteiro</button>` : ""}</div>` : ""}
        ${ideias(x)}${nota(x)}
      </article>`;
    const google = (x) => `<article class="adsd-cr-item adsd-ch-item adsd-ch-g ${esc(x.tipo)}">
        <div class="adsd-cr-body">
          ${selo(x)}
          <header><h5>${esc(x.nome)}</h5><p><span class="adsd-cr-paused">${esc(x.periodo)}</span></p></header>
          ${x.anuncio ? `<div class="adsd-ch-gad"><small>Patrocinado · ${esc(x.anuncio.url || "")}</small><strong>${(x.anuncio.titulos || []).map(esc).join(" | ")}</strong><p>${esc(x.anuncio.descricao || "")}</p></div>` : ""}
          ${nums(x.nums)}
          <p class="adsd-cr-why">${esc(x.porque)}</p>
        </div>
        ${ideias(x)}${nota(x)}
      </article>`;
    const quando = c.atualizado ? `${c.atualizado.slice(8, 10)}/${c.atualizado.slice(5, 7)}/${c.atualizado.slice(0, 4)}` : "";
    box.innerHTML = `
      <div class="adsd-top">
        <div class="ads-block-head"><h3>Campeões</h3><p>Os anúncios que mais deram resultado, por que deram certo e o que fazer para superar cada um.${quando ? ` Atualizado em ${quando}.` : ""}</p></div>
      </div>
      <section class="ads-block adsd-ch-canais">
        <h4>De onde vem o lead que vira apresentação</h4>
        <p class="adsd-help">Parte dos leads de cada origem que chegou à apresentação do SAAM. Lead barato que não vira reunião não é campeão.</p>
        <ul>${linhas}</ul>
        ${c.canaisNota ? `<p class="adsd-ch-nota">${esc(c.canaisNota)}</p>` : ""}
      </section>
      <section class="adsd-cr-group adsd-ch-sec"><h4><i aria-hidden="true"></i>Meta Ads <small>${(c.meta || []).length}</small></h4><p class="adsd-help">Do campeão em reunião ao que não vale repetir. O que conta é o lead que agenda, não o custo por lead.</p><div class="adsd-cr-items">${(c.meta || []).map(meta).join("")}</div></section>
      <section class="adsd-cr-group adsd-ch-sec g"><h4><i aria-hidden="true"></i>Google Ads <small>${(c.google || []).length}</small></h4><p class="adsd-help">Como o anúncio aparece na busca, quanto trouxe e o que fazer agora.</p><div class="adsd-cr-items">${(c.google || []).map(google).join("")}</div></section>
      <dialog class="adsd-cr-dialog" id="adsd-ch-dialog"><form method="dialog"><button class="adsd-cr-close" aria-label="Fechar">×</button></form><img alt=""><p></p></dialog>`;
  }
  // ---- Engajamento: Reels do Instagram impulsionados para testar assunto -------------------
  // Documento "engajamento" (trafego/conta-comercial-saam/engajamento/puxar_engajamento.py, só lê o Meta):
  // { atualizado, testes: [{ id, nome, de, ate, verba, posts: [...] }] }. Aqui não se mede lead.
  let engajamento = null;
  let enTeste = null;
  const enSoma = (p) => (p.curt || 0) + (p.com || 0) + (p.comp || 0) + (p.salv || 0);
  const enPor10 = (p) => (p.g > 0 ? (enSoma(p) / p.g) * 10 : 0);
  // O primeiro lugar só aparece quando todos gastaram pelo menos 40% da verba e ele tem 5 interações ou mais.
  function enLider(t, acabou) {
    const ordem = t.posts.slice().sort((a, b) => enPor10(b) - enPor10(a)), p = ordem[0];
    if (!p || enSoma(p) < 5) return null;
    return acabou || t.posts.every((x) => x.g >= 0.4 * x.verba) ? p : null;
  }
  function renderEngajamento() {
    const box = $("adsd-engajamento");
    if (!box) return;
    const testes = engajamento && Array.isArray(engajamento.testes) ? engajamento.testes : [];
    if (!testes.length) {
      box.innerHTML = `<p class="ads-empty">${loadFailed ? "Não foi possível carregar os dados." : loaded ? "Ainda não há posts impulsionados salvos." : "Carregando…"}</p>`;
      return;
    }
    const t = testes.find((x) => x.id === enTeste) || testes[testes.length - 1];
    const lido = engajamento.atualizado || "", hoje = lido.slice(0, 10), acabou = hoje > t.ate;
    const tot = (f) => t.posts.reduce((n, p) => n + (f(p) || 0), 0), gasto = tot((p) => p.g), inter = tot(enSoma);
    const lider = enLider(t, acabou), maior = Math.max(...t.posts.map(enPor10), 0.01);
    const posts = t.posts.slice().sort((a, b) => enPor10(b) - enPor10(a) || b.g - a.g);
    const quando = lido ? `${short(hoje)} às ${lido.slice(11, 13)}h${lido.slice(14, 16)}` : "";
    const selo = (p) => (p === lider ? ["good", acabou ? "Ganhou" : "Na frente"] : !p.g ? ["", "Ainda não começou"] : acabou ? ["", "Terminou"] : ["watch", "Rodando"]);
    const aviso = acabou
      ? `<strong>Teste encerrado em ${short(t.ate)}.</strong> ${lider ? `O assunto que mais prendeu foi ${esc(lider.assunto)}. Ele vira criativo de lead.` : "Nenhum assunto se destacou."}`
      : !gasto
        ? `<strong>O Meta ainda não começou a mostrar.</strong> O teste vai de ${short(t.de)} a ${short(t.ate)}.`
        : `<strong>Teste em andamento, até ${short(t.ate)}.</strong> ${lider ? "Já dá para ver quem está na frente, mas a decisão vale no fim." : "Ainda é cedo para dizer qual assunto ganhou."}`;
    const linhas = posts.map((p) => `<li><span class="adsd-ch-nome">${esc(p.assunto)}</span><span class="adsd-ch-bar" aria-hidden="true"><i style="width:${p.g ? Math.max(1.5, (enPor10(p) / maior) * 100).toFixed(1) : 0}%"></i></span><b>${p.g ? num.format(Math.round(enPor10(p) * 10) / 10) : "—"}</b><small>${plural(enSoma(p), "interação", "interações")}</small></li>`).join("");
    const card = (p) => {
      const [cor, texto] = selo(p), longa = (p.leg || "").length > 160 || (p.leg || "").split("\n").length > 3;
      const det = [plural(p.curt || 0, "curtida", "curtidas"), plural(p.com || 0, "comentário", "comentários"), plural(p.comp || 0, "compartilhamento", "compartilhamentos"), plural(p.salv || 0, "salvamento", "salvamentos")].join(", ");
      return `<article class="adsd-cr-item ${cor === "watch" ? "new" : cor}">
        ${p.img ? `<span class="adsd-cr-big adsd-en-img"><img src="${p.img}" alt="Capa do Reel: ${esc(p.titulo)}" loading="lazy"></span>` : `<span class="adsd-cr-noimg adsd-cr-big" aria-hidden="true"></span>`}
        <div class="adsd-cr-body">
          <span class="adsd-ch-selo ${cor}">${texto}</span>
          <header><h5>${esc(p.assunto)}</h5><p><span class="adsd-cr-paused">post de ${short(p.post)}</span></p></header>
          <dl class="adsd-cr-nums"><div><dt>Gasto</dt><dd>${fmt(p.g, "money")}</dd></div><div><dt>Pessoas</dt><dd>${fmt(p.alc, "int")}</dd></div><div><dt>Interações</dt><dd>${fmt(enSoma(p), "int")}</dd></div><div><dt>Tempo médio</dt><dd>${p.g && p.tempo ? `${num.format(p.tempo)} s` : "—"}</dd></div></dl>
          ${p.g ? `<p class="adsd-cr-why">${det}. Visto até o fim, ou por 15 segundos, ${plural(p.fim || 0, "vez", "vezes")}.</p>` : ""}
          ${p.antes ? `<p class="adsd-cr-vs">Antes do impulso, sem pagar: ${plural(p.antes.i, "interação", "interações")} em ${fmt(p.antes.v, "int")} visualizações.</p>` : ""}
        </div>
        ${p.leg ? `<div class="adsd-cr-leg"><span>Legenda</span><p class="${longa ? "cut" : ""}">${esc(p.leg)}</p>${longa ? `<button type="button" class="adsd-cr-more" data-en-more aria-expanded="false">Ver legenda inteira</button>` : ""}</div>` : ""}
      </article>`;
    };
    box.innerHTML = `
      <div class="adsd-top">
        <div class="ads-block-head"><h3>Engajamento no Instagram</h3><p>Posts impulsionados para descobrir qual assunto prende mais as pessoas. Aqui não se mede lead.${quando ? ` Atualizado em ${quando}.` : ""}</p></div>
        ${testes.length > 1 ? `<label class="adsd-range">Teste<select id="adsd-en-teste">${testes.slice().reverse().map((x) => `<option value="${esc(x.id)}"${x === t ? " selected" : ""}>${short(x.de)} a ${short(x.ate)}</option>`).join("")}</select></label>` : ""}
      </div>
      <section class="ads-block">
        <div class="adsd-cr-kpis adsd-en-kpis">
          <div><span>Gasto (de ${fmt(t.verba, "money")})</span><b>${fmt(gasto, "money")}</b></div>
          <div><span>Visualizações</span><b>${fmt(tot((p) => p.vis), "int")}</b></div>
          <div><span>Interações</span><b>${fmt(inter, "int")}</b></div>
          <div><span>Custo por interação</span><b>${inter ? fmt(gasto / inter, "money") : "—"}</b></div>
        </div>
        <p class="adsd-missing">${aviso}</p>
        ${gasto ? `<div class="adsd-ch-canais"><h4>Qual assunto rende mais</h4><p class="adsd-help">Quantas interações cada R$ 10 compraram. Quanto maior, melhor.</p><ul>${linhas}</ul></div>` : ""}
        <section class="adsd-cr-group"><h4>Os posts do teste <small>${t.posts.length}</small></h4><p class="adsd-help">Todos com a mesma verba e o mesmo público, para a comparação ser justa.</p><div class="adsd-cr-items">${posts.map(card).join("")}</div></section>
        <p class="adsd-help">Interação é curtida, comentário, compartilhamento ou salvamento que veio do anúncio.</p>
      </section>`;
  }
  async function load() {
    try {
      const snapshot = await window.db.collection(COLLECTION).get();
      snapshot.forEach((doc) => {
        const d = doc.data() || {};
        if (d.type === "evento") events[doc.id] = { date: d.date, text: d.text };
        else if (d.type === "base") base = d;
        else if (d.type === "grupos" && Array.isArray(d.groups)) groupInfo = d.groups;
        else if (d.type === "leads" && Array.isArray(d.rows)) leads = d.rows;
        else if (d.type === "criativos" && Array.isArray(d.rows)) criativos = d.rows;
        else if (d.type === "criativos_img" && d.imgs) crImgs = d.imgs;
        else if (d.type === "criativos_txt" && d.txts) crTxts = d.txts;
        else if (d.type === "campeoes") campeoes = d;
        else if (d.type === "engajamento") engajamento = d;
        else if (d.type === "fechamento") fechamento = d;
        else if (d.date && d.channel && Array.isArray(d.rows)) days[doc.id] = { date: d.date, channel: d.channel, rows: d.rows };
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
    const on = (id, type, fn) => $(id)?.addEventListener(type, fn);
    const set = (id, key, resets = {}) => on(id, "change", (e) => { filter[key] = e.target.value; Object.assign(filter, resets); picked.fill(null); render(); });
    set("adsd-range", "range");
    set("adsd-from", "from");
    set("adsd-to", "to");
    set("adsd-channel", "channel", { campaign: "todas", group: "todos" });
    set("adsd-campaign", "campaign", { group: "todos" });
    set("adsd-group", "group");
    narrow.addEventListener("change", render);
    on("adsd-metric-tabs", "click", (e) => {
      const b = e.target.closest("[data-metric]");
      if (!b) return;
      chartMetric = b.dataset.metric;
      render();
      document.querySelector(`#adsd-metric-tabs [data-metric="${chartMetric}"]`)?.focus();
    });
    ["adsd-groups", "adsd-macro"].forEach((id) => on(id, "click", (e) => {
      const b = e.target.closest("[data-group-key]");
      if (!b) return;
      const key = b.dataset.groupKey;
      if (!openGroups.delete(key)) openGroups.add(key);
      render();
      [...document.querySelectorAll(`#${id} [data-group-key]`)].find((x) => x.dataset.groupKey === key)?.focus({ preventScroll: true });
    }));
    on("adsd-story", "click", (e) => {
      const b = e.target.closest("[data-compare]");
      if (!b) return;
      compareWith = b.dataset.compare;
      render();
      document.querySelector(`#adsd-story [data-compare="${compareWith}"]`)?.focus();
    });
    on("adsd-chips", "click", (e) => {
      const chip = e.target.closest("[data-key]");
      if (!chip || chip.disabled) return;
      const key = chip.dataset.key, slot = picked.indexOf(key);
      if (slot >= 0) picked[slot] = null;
      else if (picked.includes(null)) picked[picked.indexOf(null)] = key;
      render();
      [...document.querySelectorAll("#adsd-chips [data-key]")].find((c) => c.dataset.key === key)?.focus();
    });
    on("adsd-import-open", "click", (e) => {
      const panel = $("adsd-import");
      panel.hidden = !panel.hidden;
      e.currentTarget.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) $("adsd-file").focus();
    });
    on("adsd-csv", "input", previewSheet);
    on("adsd-criativos", "change", (e) => { if (e.target.id !== "adsd-cr-q") return; crQuinzena = e.target.value; renderCriativos(); $("adsd-cr-q").focus(); });
    on("adsd-criativos", "click", (e) => {
      const z = e.target.closest("[data-cr-img]");
      if (z) {
        const d = $("adsd-cr-dialog"), n = z.dataset.crImg;
        d.querySelector("img").src = crImgs[n];
        d.querySelector("img").alt = `Arte do anúncio ${n}`;
        d.querySelector("p").textContent = n;
        const leg = d.querySelector(".adsd-cr-dialog-leg");
        leg.textContent = crTxts[n] || "";
        leg.hidden = !crTxts[n];
        d.showModal();
        return;
      }
      const more = e.target.closest("[data-cr-more]");
      if (more) {
        const open = more.getAttribute("aria-expanded") !== "true";
        more.previousElementSibling.classList.toggle("cut", !open);
        more.setAttribute("aria-expanded", String(open));
        more.textContent = open ? "Ver menos" : "Ver legenda inteira";
        return;
      }
      const b = e.target.closest("[data-cr-modo]");
      if (!b || b.dataset.crModo === crModo) return;
      crModo = b.dataset.crModo;
      crQuinzena = null;
      renderCriativos();
      document.querySelector(`#adsd-criativos [data-cr-modo="${crModo}"]`)?.focus();
    });
    on("adsd-engajamento", "change", (e) => { if (e.target.id !== "adsd-en-teste") return; enTeste = e.target.value; renderEngajamento(); $("adsd-en-teste").focus(); });
    on("adsd-engajamento", "click", (e) => {
      const more = e.target.closest("[data-en-more]");
      if (!more) return;
      const open = more.getAttribute("aria-expanded") !== "true";
      more.previousElementSibling.classList.toggle("cut", !open);
      more.setAttribute("aria-expanded", String(open));
      more.textContent = open ? "Ver menos" : "Ver legenda inteira";
    });
    on("adsd-campeoes", "click", (e) => {
      const z = e.target.closest("[data-ch-img]");
      if (z && campeoes && Array.isArray(campeoes.meta)) {
        const x = campeoes.meta[Number(z.dataset.chImg)], d = $("adsd-ch-dialog");
        if (!x || !d) return;
        d.querySelector("img").src = x.img;
        d.querySelector("img").alt = `Arte do anúncio ${x.nome}`;
        d.querySelector("p").textContent = x.nome;
        d.showModal();
        return;
      }
      const more = e.target.closest("[data-ch-more]");
      if (more) {
        const open = more.getAttribute("aria-expanded") !== "true";
        more.previousElementSibling.classList.toggle("cut", !open);
        more.setAttribute("aria-expanded", String(open));
        more.textContent = open ? "Ver menos" : "Ver texto inteiro";
      }
    });
    on("adsd-save", "click", saveSheet);
    on("adsd-event-save", "click", saveEvent);
    on("adsd-file", "change", (e) => { const f = e.target.files[0]; if (f) readFile(f).then(() => { e.target.value = ""; }); });
    const drop = $("adsd-drop");
    ["dragenter", "dragover"].forEach((t) => drop?.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((t) => drop?.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
    drop?.addEventListener("drop", (e) => { if (e.dataTransfer.files[0]) readFile(e.dataTransfer.files[0]); });
    on("adsd-macro-period", "click", (e) => {
      const b = e.target.closest("[data-periodo]");
      if (!b) return;
      macroPeriod = b.dataset.periodo;
      renderMacro();
      document.querySelector(`#adsd-macro-period [data-periodo="${macroPeriod}"]`)?.focus();
    });
    ["adsd-macro", "adsd-vendas"].forEach((id) => $(id)?.addEventListener("toggle", (e) => {
      const k = e.target.dataset.bit;
      if (k) openBits[e.target.open ? "add" : "delete"](k);
    }, true));
    on("adsd-vendas", "click", (e) => {
      const m = e.target.closest("[data-mes]"), s = e.target.closest("[data-sales]");
      if (!m && !s) return;
      if (m) salesMonth = m.dataset.mes; else salesMetric = s.dataset.sales;
      renderVendas();
      document.querySelector(m ? `#adsd-vendas [data-mes="${salesMonth}"]` : `#adsd-vendas [data-sales="${salesMetric}"]`)?.focus({ preventScroll: true });
    });
    ["from", "to"].forEach((k) => on(`adsd-macro-${k}`, "change", (e) => { macroDates[k] = e.target.value || macroDates[k]; renderMacro(); }));
    on("adsd-macro", "click", (e) => {
      const card = e.target.closest("[data-macro]"), go = e.target.closest("[data-open-days]"), view = e.target.closest("[data-trend]"), tab = e.target.closest("[data-go]");
      const focus = (s) => document.querySelector(`#adsd-macro ${s}`)?.focus({ preventScroll: true });
      if (view) {
        trendMetric = view.dataset.trend;
        renderMacro();
        focus(`[data-trend="${trendMetric}"]`);
      } else if (e.target.closest("[data-all-groups]")) {
        allGroups = !allGroups;
        renderMacro();
        focus("[data-all-groups]");
      } else if (tab) {
        $(`adsd-tab-${tab.dataset.go}`).click();
        window.scrollTo({ top: 0 });
      } else if (card) {
        const who = card.dataset.who;
        macroChannel = card.dataset.macro;
        renderMacro();
        [...document.querySelectorAll("#adsd-macro .adsd-who-row")].find((b) => !who || b.dataset.who === who)?.focus({ preventScroll: true });
      } else if (go) {
        Object.assign(filter, { channel: go.dataset.openDays, campaign: "todas", group: "todos" });
        picked.fill(null);
        render();
        $("adsd-tab-dia").click();
        $("adsd-tab-dia").focus();
      }
    });
    const tabs = ["geral", "vendas", "criativos", "engajamento", "campeoes", "dia", "antes", "mes"].map((k) => $(`adsd-tab-${k}`)).filter(Boolean);
    // 4 partes no topo; as abas de cada parte aparecem embaixo quando há mais de uma.
    const parts = [...document.querySelectorAll("#adsd-grupos [data-grupo]")], lastOf = {};
    const open = (index) => {
      const part = tabs[index].dataset.de;
      lastOf[part] = index;
      tabs.forEach((tab, i) => {
        tab.classList.toggle("active", i === index);
        tab.setAttribute("aria-selected", String(i === index));
        tab.tabIndex = i === index ? 0 : -1;
        tab.hidden = tab.dataset.de !== part;
        $(tab.getAttribute("aria-controls")).hidden = i !== index;
      });
      tabs[index].parentElement.hidden = tabs.filter((t) => t.dataset.de === part).length < 2;
      parts.forEach((b) => { b.classList.toggle("active", b.dataset.grupo === part); b.setAttribute("aria-pressed", String(b.dataset.grupo === part)); });
    };
    parts.forEach((b) => b.addEventListener("click", () => open(lastOf[b.dataset.grupo] ?? tabs.findIndex((t) => t.dataset.de === b.dataset.grupo))));
    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => open(i));
      tab.addEventListener("keydown", (e) => {
        const move = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!move) return;
        const mates = tabs.filter((t) => t.dataset.de === tab.dataset.de);
        const next = tabs.indexOf(mates[(mates.indexOf(tab) + move + mates.length) % mates.length]);
        open(next);
        tabs[next].focus();
      });
    });
  });
})();
