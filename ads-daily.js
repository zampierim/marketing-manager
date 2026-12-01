// ads-daily.js - Página de Ads: "Dia a dia" (o que melhorou, o que piorou, um gráfico, por grupo)
// e "Antes e agora" (resumo da gestão anterior comparado com a atual).
// Firestore, coleção marketing_ads_daily: um documento por dia e canal ("AAAA-MM-DD_canal"),
// "evento_*" (mudanças marcadas) e "base" (resumo da gestão anterior).

(function () {
  const COLLECTION = "marketing_ads_daily";
  const CHANNELS = { google: "Google Ads", meta: "Meta Ads", linkedin: "LinkedIn Ads", chatgpt: "ChatGPT Ads" };
  const FIELDS = ["impressoes", "cliques", "custo", "conversoes"];
  const SALES = ["leads", "agendados", "desqualificados"]; // opcionais, vêm do Bitrix
  const REQUIRED = ["data", "campanha", "grupo", ...FIELDS];
  const BLUE = "#1F3DFF";
  // Cores da comparação conferidas para daltonismo; cada grupo mantém a sua enquanto estiver marcado.
  const SERIES = [BLUE, "#C2620A", "#00A3A3", "#8E24AA"];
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
    return { from, to, dates };
  }
  // Compara com o período anterior do mesmo tamanho; com pouco dado, os últimos dias com os dias antes deles.
  function versus(p) {
    const length = Math.round((toTime(p.to) - toTime(p.from)) / DAY) + 1;
    const prev = { from: toIso(toTime(p.from) - length * DAY), to: toIso(toTime(p.from) - DAY) };
    let covered = 0;
    for (let t = toTime(prev.from); t <= toTime(prev.to); t += DAY) if (p.dates.includes(toIso(t))) covered += 1;
    if (covered === length) return { now: { from: p.from, to: p.to }, before: prev };
    const list = p.dates.filter((d) => d >= p.from && d <= p.to);
    const n = Math.min(7, Math.floor(list.length / 2));
    if (n < 1) return null;
    return { now: { from: list[list.length - n], to: list[list.length - 1] }, before: { from: list[list.length - 2 * n], to: list[list.length - n - 1] } };
  }
  const change = (now, before) => (before > 0 ? ((now - before) / before) * 100 : null);

  // ---- Resumo: frase, cartões, melhorou / piorou / olhar ------------------------
  function verdict(now, before) {
    const move = (c, up, down, same) => (Math.abs(c) < 5 ? same : `${c > 0 ? up : down} ${whole.format(Math.abs(c))}%`);
    const spend = change(now.custo, before.custo), clicks = change(now.cliques, before.cliques);
    const orders = now.conversoes - before.conversoes;
    const parts = [
      spend === null ? null : `o gasto ${move(spend, "subiu", "caiu", "ficou igual")}`,
      clicks === null ? null : `os cliques ${move(clicks, "subiram", "caíram", "ficaram iguais")}`,
      orders === 0 ? `os pedidos continuaram em ${num.format(now.conversoes)}` : `os pedidos foram de ${num.format(before.conversoes)} para ${num.format(now.conversoes)}`,
    ].filter(Boolean);
    const text = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} e ${parts[parts.length - 1]}` : parts[0];
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
  }
  function renderSummary(rows, p) {
    const v = versus(p), total = sum(inside(rows, p));
    const now = v ? sum(inside(rows, v.now)) : null, before = v ? sum(inside(rows, v.before)) : null;
    $("adsd-verdict").innerHTML = v
      ? `<strong>${verdict(now, before)}</strong><span>Comparando ${span(v.now)} com ${span(v.before)}.</span>`
      : `<strong>Ainda não dá para comparar.</strong><span>Precisa de pelo menos 2 dias na planilha.</span>`;
    $("adsd-cards").innerHTML = CARDS.map((key) => {
      const m = METRICS[key];
      let note = "";
      if (v) {
        const a = m.calc(now), b = m.calc(before);
        if (a !== null && b !== null && a !== b) {
          const tone = !m.better ? "neutral" : (m.better === "higher") === (a > b) ? "good" : "bad";
          note = `<span class="ads-delta ${tone}">${a > b ? "▲" : "▼"} de ${fmt(b, m.format)} para ${fmt(a, m.format)}</span>`;
        } else if (a !== null && a === b) note = `<span class="ads-delta neutral">■ igual ao período anterior</span>`;
      }
      return `<div class="ads-metric"><span class="ads-metric-label">${m.label}</span><div class="ads-metric-value">${fmt(m.calc(total), m.format)}</div>${note}</div>`;
    }).join("");

    const better = [], worse = [];
    if (v) {
      ["conversoes", "cpl", "cliques", "cpc", "ctr", "agendados"].forEach((key) => {
        const m = METRICS[key], a = m.calc(now), b = m.calc(before);
        if (a === null || b === null || a === b) return;
        const c = change(a, b);
        if (c !== null && Math.abs(c) < 5) return;
        ((m.better === "higher") === (a > b) ? better : worse).push(`<strong>${m.label}</strong>: ${a > b ? "subiu" : "caiu"} de ${fmt(b, m.format)} para ${fmt(a, m.format)}`);
      });
    }
    const groups = {};
    inside(rows, p).forEach((r) => { (groups[groupKey(r)] = groups[groupKey(r)] || []).push(r); });
    const stats = Object.entries(groups).map(([k, r]) => ({ name: shortGroup(k.split("|")[1]), ...sum(r) }));
    const watch = stats.filter((g) => g.conversoes === 0 && total.custo > 0 && g.custo / total.custo >= 0.1).sort((a, b) => b.custo - a.custo).slice(0, 2)
      .map((g) => `<strong>${esc(g.name)}</strong>: gastou ${fmt(g.custo, "money")} e não trouxe pedido`);
    if (total.desqualificados > 0) watch.push(`<strong>Comercial</strong>: desqualificou ${num.format(total.desqualificados)} de ${plural(total.leads, "lead", "leads")}`);
    const li = (items, empty) => `<ul>${(items.length ? items : [empty]).map((i) => `<li>${i}</li>`).join("")}</ul>`;
    const box = (cls, title, body) => `<section class="adsd-box ${cls}"><h4>${title}</h4>${body}</section>`;
    $("adsd-story").innerHTML =
      box("good", "▲ Melhorou", li(better, "Nada melhorou de forma relevante.")) +
      box("bad", "▼ Piorou", li(worse, "Nada piorou de forma relevante.")) +
      box("watch", "! Olhar agora", li(watch, "Nenhum grupo gastando muito sem pedido."));
  }

  // ---- Gráfico ----------------------------------------------------------------
  const eventsOn = (date) => Object.values(events).filter((e) => e.date === date);
  function series(rows, p) {
    const list = [];
    for (let t = toTime(p.from); t <= toTime(p.to); t += DAY) {
      const date = toIso(t);
      list.push({ date, missing: !p.dates.includes(date), totals: sum(rows.filter((r) => r.data === date)) });
    }
    return list;
  }
  function niceMax(value) {
    if (value <= 0) return 1;
    const pow = 10 ** Math.floor(Math.log10(value));
    return [1, 2, 2.5, 5, 10].map((k) => k * pow).find((k) => k >= value);
  }
  function drawChart(metric, lines) {
    const small = narrow.matches;
    const W = small ? 380 : 1120, H = small ? 250 : 360, L = 66, R = small ? 24 : 28, T = 18, B = 38;
    const points = lines[0].points;
    const top = Math.max(0, ...lines.flatMap((l) => l.points.map((p) => p.value)).filter((v) => v !== null));
    const max = metric.format === "int" ? Math.max(4, Math.ceil(niceMax(top) / 4) * 4) : niceMax(top);
    const x = (i) => (points.length === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (points.length - 1));
    const y = (v) => H - B - (v / max) * (H - T - B);
    const step = points.length > 1 ? (W - L - R) / (points.length - 1) : W - L - R;
    const bands = points.map((p, i) => {
      if (!isWeekend(p.date)) return "";
      const a = Math.max(L, x(i) - step / 2), b = Math.min(W - R, x(i) + step / 2);
      return `<rect x="${a}" y="${T}" width="${b - a}" height="${H - T - B}" fill="#EEF2FF"/>`;
    }).join("");
    const grid = [0, 0.25, 0.5, 0.75, 1].map((k) => `<line x1="${L}" x2="${W - R}" y1="${y(max * k)}" y2="${y(max * k)}" stroke="#E2E8F4"/><text x="${L - 8}" y="${y(max * k) + 4}" text-anchor="end">${metric.format === "money" ? `R$ ${num.format(max * k)}` : fmt(max * k, metric.format)}</text>`).join("");
    const every = Math.max(1, Math.ceil(points.length / (small ? 5 : 10)));
    const labels = points.map((p, i) => (i % every === 0 ? `<text x="${x(i)}" y="${H - 13}" text-anchor="middle">${short(p.date)}</text>` : "")).join("");
    const marks = points.map((p, i) => (eventsOn(p.date).length ? `<line x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${H - B}" stroke="#0A1A5C" stroke-dasharray="2 4"/><path d="M${x(i) - 5} ${T - 9}h10l-5 8z" fill="#0A1A5C"/>` : "")).join("");
    const drawn = lines.map((l) => {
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
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" tabindex="0" aria-label="${metric.label} por dia, de ${short(points[0].date)} a ${short(points[points.length - 1].date)}. Use as setas para ver cada dia.">${bands}${grid}${labels}${marks}${drawn}<line class="adsd-cross" y1="${T}" y2="${H - B}" stroke="#8D9BBF" stroke-dasharray="3 3" visibility="hidden"/></svg><div class="adsd-tip" hidden></div>`;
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
      show(points.length === 1 ? 0 : Math.round((((e.clientX - r.left) / r.width) * W - L) / step));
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
    box.appendChild(drawChart(metric, lines));
  }

  // ---- Tabelas ----------------------------------------------------------------
  function table(first, keys, lines) {
    return `<div class="ads-table-wrap"><table class="ads-table adsd-table"><thead><tr><th scope="col">${first}</th>${keys.map((k) => `<th scope="col">${METRICS[k].label}</th>`).join("")}</tr></thead><tbody>${lines.map(([label, t]) => `<tr><th scope="row">${label}</th>${keys.map((k) => `<td>${t ? fmt(METRICS[k].calc(t), METRICS[k].format) : "—"}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }
  function renderTables(rows, p) {
    const groups = {};
    inside(rows, p).forEach((r) => { (groups[groupKey(r)] = groups[groupKey(r)] || []).push(r); });
    const lines = Object.entries(groups).map(([k, r]) => [esc(shortGroup(k.split("|")[1])), sum(r)]).filter(([, t]) => t.impressoes > 0).sort((a, b) => b[1].custo - a[1].custo);
    $("adsd-groups").innerHTML = table("Grupo", ["custo", "cliques", "cpc", "conversoes", "cpl"], lines);
    $("adsd-days").innerHTML = table("Dia", ["custo", "cliques", "cpc", "conversoes", "leads", "agendados"], series(rows, p).reverse().map((d) => [`${short(d.date)} ${weekday(d.date)}${d.missing ? "<small>não importado</small>" : ""}`, d.missing ? null : d.totals]));
    $("adsd-events").innerHTML = Object.values(events).sort((a, b) => b.date.localeCompare(a.date)).map((e) => `<li><strong>${short(e.date)}</strong> ${esc(e.text)}</li>`).join("") || "<li>Nenhuma mudança marcada.</li>";
  }

  // ---- Antes e agora ----------------------------------------------------------
  function renderBefore() {
    const box = $("adsd-before");
    if (!base) { box.innerHTML = `<p class="ads-empty">O resumo da agência ainda não foi importado. Use “Atualizar com a planilha” na aba Dia a dia.</p>`; return; }
    const rows = allRows().filter((r) => r.canal === "google" && r.data >= NEW_TEAM_START && !/^SHE\b/.test(r.campanha));
    const now = sum(rows), b = base.valores || {}, dates = rows.map((r) => r.data).sort(), early = now.leads < 10;
    const lines = [
      ["Custo por clique", ratio(b.gasto, b.cliques), ratio(now.custo, now.cliques), "money", "lower"],
      ["Custo por lead no comercial", ratio(b.gasto, b.leads), ratio(now.custo, now.leads), "money", "lower"],
      ["Leads que viraram apresentação", b.leads > 0 ? (b.apresentados / b.leads) * 100 : null, now.leads > 0 ? (now.agendados / now.leads) * 100 : null, "percent", "higher"],
      ["Custo por apresentação", ratio(b.gasto, b.apresentados), ratio(now.custo, now.agendados), "money", "lower"],
    ];
    box.innerHTML = `
      <div class="adsd-ba">
        <section class="adsd-ba-col"><h4>Antes: ${esc(base.titulo || "gestão anterior")}</h4><p class="adsd-help">${esc(base.periodo || "")}</p>
          <p class="adsd-ba-num">${fmt(b.gasto, "money")}</p><p>${fmt(b.cliques)} cliques, ${fmt(b.leads)} leads no comercial e ${fmt(b.apresentados)} apresentações</p>
          <ul>${(base.notas || []).map((n) => `<li>${esc(n)}</li>`).join("")}</ul></section>
        <section class="adsd-ba-col now"><h4>Agora</h4><p class="adsd-help">${dates.length ? `De ${short(dates[0])} até ${short(dates[dates.length - 1])}` : "Sem dados importados"}</p>
          <p class="adsd-ba-num">${fmt(now.custo, "money")}</p><p>${plural(now.cliques, "clique", "cliques")}, ${plural(now.leads, "lead", "leads")} no comercial e ${plural(now.agendados, "agendamento", "agendamentos")}</p>
          <ul>${(base.agora || []).map((n) => `<li>${esc(n)}</li>`).join("")}</ul></section>
      </div>
      <div class="ads-table-wrap"><table class="ads-table adsd-table"><thead><tr><th scope="col">Para comparar</th><th scope="col">Antes</th><th scope="col">Agora</th></tr></thead><tbody>${lines.map(([l, a, c, f, good]) => {
        const tone = early || a === null || c === null || a === c ? "" : (good === "higher") === (c > a) ? "good" : "bad";
        return `<tr><th scope="row">${l}</th><td>${fmt(a, f)}</td><td>${fmt(c, f)}${tone ? ` <span class="ads-delta ${tone} adsd-inline">${tone === "good" ? "✓ melhor" : "▼ pior"}</span>` : ""}</td></tr>`;
      }).join("")}</tbody></table></div>
      <p class="adsd-help">${early ? `Ainda é cedo para dizer o que melhorou: ${plural(now.leads, "lead", "leads")} até agora. A partir de 10, a página marca melhor ou pior. ` : ""}${esc(base.aviso || "")}</p>`;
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
    $("adsd-dates").hidden = filter.range !== "datas";
  }
  function render() {
    if (!$("adsd-cards")) return;
    renderFilters();
    renderBefore();
    const p = period();
    $("adsd-content").hidden = !p;
    $("adsd-empty").hidden = !!p;
    if (!p) {
      $("adsd-empty").textContent = loadFailed ? "Não foi possível carregar os dados. Recarregue a página; se continuar, confira a permissão da coleção marketing_ads_daily no Firebase."
        : loaded ? "Ainda não há dados. Use “Atualizar com a planilha” logo abaixo." : "Carregando…";
      $("adsd-note").textContent = "";
      return;
    }
    if (filter.range === "datas") { $("adsd-from").value = p.from; $("adsd-to").value = p.to; }
    const gaps = series([], p).filter((d) => d.missing).length;
    $("adsd-note").textContent = `${span(p)}. Último dia na planilha: ${short(p.dates[p.dates.length - 1])}.${gaps ? ` Faltam ${plural(gaps, "dia", "dias")}.` : ""}`;
    const rows = filtered();
    renderSummary(rows, p);
    renderChart(rows, p);
    renderTables(rows, p);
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
        const [key, value = ""] = splitLine(line, sep);
        const k = plain(key);
        if (["titulo", "periodo", "aviso"].includes(k)) out[k] = value;
        else if (k === "nota") out.notas.push(value);
        else if (k === "agora") out.agora.push(value);
        else if (["gasto", "cliques", "leads", "apresentados"].includes(k)) {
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
    const reference = parseBase(lines);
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
      await batch.commit();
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
    if (rows.some((r) => Number.isFinite(r.leads))) values.leads = t.leads;
    if (rows.some((r) => Number.isFinite(r.agendados))) values.demonstracoes = t.agendados;
    const [y, m] = key.split("-").map(Number);
    return { values, days: list.length, total: new Date(y, m, 0).getDate() };
  };
  async function load() {
    try {
      const snapshot = await window.db.collection(COLLECTION).get();
      snapshot.forEach((doc) => {
        const d = doc.data() || {};
        if (d.type === "evento") events[doc.id] = { date: d.date, text: d.text };
        else if (d.type === "base") base = d;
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
    on("adsd-chips", "click", (e) => {
      const chip = e.target.closest("[data-key]");
      if (!chip || chip.disabled) return;
      const key = chip.dataset.key, slot = picked.indexOf(key);
      if (slot >= 0) picked[slot] = null;
      else if (picked.includes(null)) picked[picked.indexOf(null)] = key;
      render();
      [...document.querySelectorAll("#adsd-chips [data-key]")].find((c) => c.dataset.key === key)?.focus();
    });
    on("adsd-csv", "input", previewSheet);
    on("adsd-save", "click", saveSheet);
    on("adsd-event-save", "click", saveEvent);
    on("adsd-file", "change", (e) => { const f = e.target.files[0]; if (f) readFile(f).then(() => { e.target.value = ""; }); });
    const drop = $("adsd-drop");
    ["dragenter", "dragover"].forEach((t) => drop?.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((t) => drop?.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
    drop?.addEventListener("drop", (e) => { if (e.dataTransfer.files[0]) readFile(e.dataTransfer.files[0]); });
    const tabs = ["dia", "antes", "mes"].map((k) => $(`adsd-tab-${k}`)).filter(Boolean);
    const open = (index) => tabs.forEach((tab, i) => {
      tab.classList.toggle("active", i === index);
      tab.setAttribute("aria-selected", String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      $(tab.getAttribute("aria-controls")).hidden = i !== index;
    });
    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => open(i));
      tab.addEventListener("keydown", (e) => {
        const move = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!move) return;
        const next = (i + move + tabs.length) % tabs.length;
        open(next);
        tabs[next].focus();
      });
    });
  });
})();
