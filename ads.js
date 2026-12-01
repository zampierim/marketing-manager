// ads.js - Painel de Ads & Tráfego Pago: distribuição da verba por canal, números do mês
// por canal, métricas calculadas (por canal e no total), comparação com o mês anterior e
// análise do mês. Cada mês é um documento "AAAA-MM" na coleção marketing_ads_metrics do
// Firestore, salvo automaticamente enquanto a pessoa digita.

(function () {
  const COLLECTION = "marketing_ads_metrics";
  const MONTHS = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
  const MONTHS_SHORT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

  const CHANNELS = [
    { key: "google", label: "Google Ads", color: "#1F3DFF" },
    { key: "meta", label: "Meta Ads", color: "#F5B800" },
    { key: "linkedin", label: "LinkedIn Ads", color: "#0A1A5C" },
    { key: "chatgpt", label: "ChatGPT Ads", color: "#7FB2E5" },
  ];

  // Números brutos que a equipe preenche em cada canal.
  const INPUTS = [
    { key: "investimento", label: "Investimento", money: true, hint: "Total gasto no canal no mês" },
    { key: "impressoes", label: "Impressões", hint: "Vezes que os anúncios apareceram" },
    { key: "alcance", label: "Alcance", hint: "Pessoas diferentes que viram os anúncios" },
    { key: "cliques", label: "Cliques no link", hint: "Cliques que levaram ao site ou formulário" },
    { key: "leads", label: "Leads", hint: "Formulários ou contatos recebidos" },
    { key: "demonstracoes", label: "Demonstrações agendadas", hint: "Leads que marcaram demonstração" },
    { key: "clientes", label: "Clientes fechados", hint: "Vendas que vieram dos anúncios" },
    { key: "receita", label: "Receita gerada", money: true, hint: "Valor dos contratos fechados" },
  ];

  const ratio = (a, b, factor = 1) => (Number.isFinite(a) && Number.isFinite(b) && b > 0 ? (a / b) * factor : null);

  // Métricas calculadas, na ordem do funil. "better" diz se subir é bom ("higher") ou ruim ("lower").
  const GROUPS = [
    {
      title: "Alcance",
      metrics: [
        { key: "cpm", label: "CPM", name: "Custo por mil impressões", format: "money", better: "lower",
          calc: (v) => ratio(v.investimento, v.impressoes, 1000),
          how: "Quanto custa aparecer mil vezes. Sobe quando o público é pequeno demais ou a concorrência pelo mesmo público aumenta. Para melhorar: amplie o público, teste outros posicionamentos e renove os criativos." },
        { key: "frequencia", label: "Frequência", name: "Vezes que cada pessoa viu", format: "number", better: null,
          calc: (v) => ratio(v.impressoes, v.alcance),
          how: "Quantas vezes, em média, a mesma pessoa viu os anúncios. Se a frequência sobe enquanto o CTR cai, o público cansou do criativo: troque os criativos ou amplie o público." },
      ],
    },
    {
      title: "Cliques",
      metrics: [
        { key: "ctr", label: "CTR", name: "Taxa de cliques", format: "percent", better: "higher",
          calc: (v) => ratio(v.cliques, v.impressoes, 100),
          how: "De quem viu o anúncio, quantos clicaram. Mostra se o anúncio chama atenção. Para melhorar: headline com a dor do público fiscal, imagem mais clara e testes A/B entre criativos." },
        { key: "cpc", label: "CPC", name: "Custo por clique", format: "money", better: "lower",
          calc: (v) => ratio(v.investimento, v.cliques),
          how: "Quanto custa cada clique. Normalmente cai quando o CTR sobe. Para melhorar: aumente a relevância do anúncio para o público e pause os anúncios com CTR baixo." },
      ],
    },
    {
      title: "Conversão",
      metrics: [
        { key: "conversao", label: "Conversão da página", name: "Cliques que viraram lead", format: "percent", better: "higher",
          calc: (v) => ratio(v.leads, v.cliques, 100),
          how: "De quem clicou, quantos deixaram o contato. Mede a página de destino. Para melhorar: formulário curto, a mesma promessa do anúncio na página e carregamento rápido no celular." },
        { key: "cpl", label: "CPL", name: "Custo por lead", format: "money", better: "lower",
          calc: (v) => ratio(v.investimento, v.leads),
          how: "Quanto custa cada lead. Junta o desempenho do anúncio e da página. Compare sempre com a qualidade dos leads: um CPL baixo com leads que não agendam demonstração não ajuda." },
      ],
    },
    {
      title: "Resultado comercial",
      metrics: [
        { key: "leadDemo", label: "Lead → demonstração", name: "Leads que agendaram", format: "percent", better: "higher",
          calc: (v) => ratio(v.demonstracoes, v.leads, 100),
          how: "Quantos leads agendaram demonstração. Mede a qualidade do lead e a rapidez do comercial. Para melhorar: segmente melhor o público e faça o primeiro contato no mesmo dia." },
        { key: "custoDemo", label: "Custo por demonstração", name: "Investimento por demonstração", format: "money", better: "lower",
          calc: (v) => ratio(v.investimento, v.demonstracoes),
          how: "Quanto custa cada demonstração agendada. É a métrica mais próxima do resultado de vendas; compare entre os canais para decidir onde colocar mais verba." },
        { key: "cac", label: "CAC de mídia", name: "Custo por cliente", format: "money", better: "lower",
          calc: (v) => ratio(v.investimento, v.clientes),
          how: "Investimento em anúncios dividido pelos clientes fechados. Não inclui salários e ferramentas. Como a venda leva tempo, olhe a tendência de alguns meses, não só um." },
        { key: "roas", label: "ROAS", name: "Retorno sobre o investimento em anúncios", format: "times", better: "higher",
          calc: (v) => ratio(v.receita, v.investimento),
          how: "Quanto de receita volta para cada R$ 1 investido. Em vendas com ciclo longo, o retorno de um mês pode aparecer nos meses seguintes." },
      ],
    },
  ];
  const ALL_METRICS = GROUPS.flatMap((g) => g.metrics);

  const NOTES = [
    { key: "funcionou", label: "O que funcionou", placeholder: "Canais, campanhas, públicos ou criativos que trouxeram bons resultados..." },
    { key: "naoFuncionou", label: "O que não funcionou", placeholder: "O que gastou verba sem trazer resultado..." },
    { key: "testar", label: "O que vamos testar no próximo mês", placeholder: "Nova divisão da verba, públicos, criativos, ofertas ou ajustes na página..." },
  ];

  // Período dos números: o mês (editável) ou um recorte livre, calculado pela planilha.
  const slice = { mode: "mes", from: "", to: "", days: new Set([0, 1, 2, 3, 4, 5, 6]) };
  const DAY_MS = 864e5;
  const isoTime = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const isoOf = (time) => new Date(time).toISOString().slice(0, 10);
  const dayLabel = (iso) => `${iso.slice(8)}/${iso.slice(5, 7)}`;
  // Botões dos dias da semana, usados também no Dia a dia.
  window.adsWeekdayChips = function (box, set, onChange) {
    if (!box) return;
    const all = [1, 2, 3, 4, 5, 6, 0], names = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
    const presets = [["Todos", all], ["Dias úteis", [1, 2, 3, 4, 5]], ["Fim de semana", [6, 0]]];
    const same = (list) => list.length === set.size && list.every((d) => set.has(d));
    box.innerHTML = presets.map(([label, list], i) => `<button type="button" class="adsd-chip" data-preset="${i}" aria-pressed="${same(list)}">${label}</button>`).join("")
      + `<span class="adsd-day-split" aria-hidden="true"></span>`
      + all.map((d) => `<button type="button" class="adsd-chip" data-day="${d}" aria-pressed="${set.has(d)}">${names[d]}</button>`).join("");
    const label = box.closest("details")?.querySelector("summary b");
    if (label) label.textContent = same(all) ? "todos" : presets.slice(1).find(([, list]) => same(list))?.[0].toLowerCase() || all.filter((d) => set.has(d)).map((d) => names[d].toLowerCase()).join(", ");
    box.onclick = (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.preset) { set.clear(); presets[+b.dataset.preset][1].forEach((d) => set.add(d)); }
      else if (set.has(+b.dataset.day)) { if (set.size > 1) set.delete(+b.dataset.day); } else set.add(+b.dataset.day);
      const selector = b.dataset.preset ? `[data-preset="${b.dataset.preset}"]` : `[data-day="${b.dataset.day}"]`;
      onChange();
      box.querySelector(selector)?.focus();
    };
  };

  const months = {}; // { "2026-10": { budget: { total, split: {} }, channels: { google: {...} }, notes: {} } }
  let loaded = false;
  let current = new Date();
  current.setDate(1);
  if (current < new Date(2026, 11, 1)) current = new Date(2026, 11, 1);
  let view = "total"; // "total" ou a chave de um canal
  let saveTimer = null;

  const monthKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  const shiftMonth = (date, delta) => new Date(date.getFullYear(), date.getMonth() + delta, 1);
  const shortLabel = (key) => {
    const [y, m] = key.split("-");
    return `${MONTHS_SHORT[Number(m) - 1]}/${y.slice(2)}`;
  };

  const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
  function formatValue(value, format) {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    if (format === "money") return money.format(value);
    if (format === "percent") return `${decimal.format(value)}%`;
    if (format === "times") return `${decimal.format(value)}x`;
    return decimal.format(value);
  }

  function monthData(key, create = false) {
    if (!months[key]) {
      const empty = { budget: { split: {} }, channels: {}, notes: {} };
      if (!create) return empty;
      months[key] = empty;
    }
    return months[key];
  }

  // Números de um canal, ou a soma de todos os canais quando a visão é "total".
  function valuesFor(key, channel) {
    const data = monthData(key);
    // O que foi digitado vale; o que está em branco vem da planilha diária.
    const merged = (c) => {
      const auto = window.adsDailyMonth ? window.adsDailyMonth(key, c) : null;
      return { ...(auto ? auto.values : {}), ...((data.channels || {})[c] || {}) };
    };
    if (channel !== "total") return merged(channel);
    const sum = {};
    CHANNELS.forEach((c) => {
      const values = merged(c.key);
      INPUTS.forEach((input) => {
        if (Number.isFinite(values[input.key])) sum[input.key] = (sum[input.key] || 0) + values[input.key];
      });
    });
    return sum;
  }
  // Os meses da agência ficam só no resumo "Antes e agora".
  const FIRST_MONTH = "2026-12";
  const hasData = (key) => Object.keys(valuesFor(key, "total")).length > 0 || Number.isFinite(monthData(key).budget?.total);

  function setSaveState(text, state) {
    const el = document.getElementById("ads-save-state");
    if (!el) return;
    el.textContent = text;
    el.dataset.state = state || "";
  }

  function scheduleSave() {
    setSaveState("Salvando…", "saving");
    clearTimeout(saveTimer);
    const key = monthKey(current);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveMonth(key);
    }, 900);
  }

  async function saveMonth(key) {
    const data = monthData(key);
    try {
      await window.db.collection(COLLECTION).doc(key).set({
        month: key,
        budget: data.budget,
        channels: data.channels,
        notes: data.notes,
        updatedAt: Date.now(),
      });
      const now = new Date();
      setSaveState(`Salvo às ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`, "ok");
      renderHistory();
    } catch (error) {
      console.error("Erro ao salvar métricas de Ads:", error);
      setSaveState("Não foi possível salvar", "error");
      if (typeof showToast === "function") showToast("Não foi possível salvar os dados de Ads. Tente de novo.", "error");
    }
  }

  // Aceita 4.800, 4800,50 e R$ 4.800,00. Só grava ao sair do campo ou no Enter, para não atrapalhar a digitação.
  function parseTyped(text) {
    let t = String(text).replace(/[^\d.,]/g, "");
    if (t === "") return String(text).trim() === "" ? null : undefined;
    if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "");
    const n = Number(t);
    return Number.isFinite(n) ? n : undefined;
  }
  function numberInput(value, onChange, { placeholder = "—", disabled = false, label = "" } = {}) {
    const el = document.createElement("input");
    el.type = "text";
    el.inputMode = "decimal";
    el.autocomplete = "off";
    el.placeholder = placeholder;
    el.disabled = disabled;
    if (label) el.setAttribute("aria-label", label);
    const shown = Number.isFinite(value) ? decimal.format(value) : "";
    el.value = shown;
    if (onChange) {
      el.addEventListener("focus", () => el.select());
      el.addEventListener("keydown", (e) => { if (e.key === "Enter") el.blur(); });
      el.addEventListener("change", () => {
        const number = parseTyped(el.value);
        if (number === undefined) { el.value = shown; return; }
        onChange(number);
      });
    }
    return el;
  }

  // ---- Distribuição da verba -------------------------------------------------
  // O valor de cada canal é o que se digita; meses antigos, gravados em porcentagem, viram valor.
  function amountsOf(budget) {
    const out = {};
    CHANNELS.forEach((c) => {
      const typed = (budget.amounts || {})[c.key], pct = (budget.split || {})[c.key];
      if (Number.isFinite(typed)) out[c.key] = typed;
      else if (!budget.amounts && Number.isFinite(pct) && Number.isFinite(budget.total)) out[c.key] = Math.round(budget.total * pct) / 100;
    });
    return out;
  }
  function renderBudget() {
    const container = document.getElementById("ads-budget");
    if (!container) return;
    const key = monthKey(current);
    const budget = monthData(key).budget || { split: {} };
    const total = budget.total;
    const amounts = amountsOf(budget);
    const distributed = CHANNELS.reduce((sum, c) => sum + (amounts[c.key] || 0), 0);
    const invested = valuesFor(key, "total").investimento;
    // Redesenha só depois que o foco já passou para o próximo campo, e devolve o foco a ele.
    const again = () => setTimeout(() => {
      const focused = container.contains(document.activeElement) ? document.activeElement.dataset.field : null;
      renderBudget();
      if (focused) container.querySelector(`[data-field="${focused}"]`)?.focus();
    }, 0);
    const change = (fn) => (value) => {
      const data = monthData(monthKey(current), true);
      fn(data.budget, value);
      again();
      scheduleSave();
    };
    container.innerHTML = "";

    const top = document.createElement("div");
    top.className = "ads-budget-top";
    const totalField = document.createElement("label");
    totalField.className = "ads-input ads-budget-total";
    totalField.innerHTML = `<span class="ads-input-label">Orçamento do mês (R$)</span><span class="ads-input-hint">Quanto a empresa vai investir em anúncios</span>`;
    const totalInput = numberInput(total, change((b, value) => {
      if (!b.amounts) b.amounts = amountsOf(b);
      if (value === null) delete b.total; else b.total = value;
    }));
    totalInput.dataset.field = "total";
    totalField.appendChild(totalInput);
    top.appendChild(totalField);

    let status = "";
    const gap = Number.isFinite(total) ? Math.round((total - distributed) * 100) / 100 : null;
    if (distributed === 0) status = `<span class="ads-split-status neutral">Digite o valor de cada canal</span>`;
    else if (gap === null) status = `<span class="ads-split-status neutral">Distribuído: ${money.format(distributed)}</span>`;
    else if (gap === 0) status = `<span class="ads-split-status good">Verba toda distribuída</span>`;
    else if (gap > 0) status = `<span class="ads-split-status warn">Faltam ${money.format(gap)} para distribuir</span>`;
    else status = `<span class="ads-split-status bad">Passou ${money.format(-gap)} do orçamento</span>`;
    const investedText = Number.isFinite(invested)
      ? `Investido até agora: <strong>${money.format(invested)}</strong>${Number.isFinite(total) && total > 0 ? ` de ${money.format(total)} (${decimal.format((invested / total) * 100)}%)` : ""}`
      : "O investido aparece sozinho quando a planilha do mês for atualizada.";
    const summary = document.createElement("div");
    summary.className = "ads-budget-summary";
    summary.innerHTML = `${status}<span class="ads-budget-invested">${investedText}</span>`;
    top.appendChild(summary);
    container.appendChild(top);

    const reference = Number.isFinite(total) && total > 0 ? total : distributed;
    const bar = document.createElement("div");
    bar.className = "ads-split-bar";
    CHANNELS.forEach((c) => {
      if (!(amounts[c.key] > 0) || !(reference > 0)) return;
      const piece = document.createElement("span");
      piece.style.width = `${Math.min((amounts[c.key] / Math.max(reference, distributed)) * 100, 100)}%`;
      piece.style.background = c.color;
      piece.title = `${c.label}: ${money.format(amounts[c.key])}`;
      bar.appendChild(piece);
    });
    container.appendChild(bar);

    // Uma linha por canal: valor digitado, porcentagem calculada e investido
    const rows = document.createElement("div");
    rows.className = "ads-budget-rows";
    CHANNELS.forEach((c) => {
      const planned = Number.isFinite(amounts[c.key]) ? amounts[c.key] : null;
      const spent = valuesFor(key, c.key).investimento;
      const row = document.createElement("div");
      row.className = "ads-budget-row";
      row.innerHTML = `<span class="ads-channel-name"><i style="background:${c.color}"></i>${c.label}</span>`;

      const valueWrap = document.createElement("label");
      valueWrap.className = "ads-pct ads-value";
      valueWrap.insertAdjacentHTML("beforeend", "<span>R$</span>");
      const input = numberInput(planned, change((b, value) => {
        if (!b.amounts) b.amounts = amountsOf(b);
        if (value === null) delete b.amounts[c.key]; else b.amounts[c.key] = value;
      }), { placeholder: "0", label: `Valor para ${c.label}` });
      input.dataset.field = c.key;
      valueWrap.appendChild(input);
      row.appendChild(valueWrap);

      const pctEl = document.createElement("span");
      pctEl.className = "ads-budget-planned";
      pctEl.innerHTML = `<small>Da verba</small>${planned !== null && reference > 0 ? `${decimal.format(Math.round((planned / reference) * 1000) / 10)}%` : "—"}`;
      row.appendChild(pctEl);

      const spentEl = document.createElement("span");
      spentEl.className = "ads-budget-spent";
      let progress = "";
      if (Number.isFinite(spent) && planned > 0) {
        const used = (spent / planned) * 100;
        progress = `<span class="ads-progress"><span style="width:${Math.min(used, 100)}%;background:${used > 100 ? "#EF4444" : c.color}"></span></span><small>${decimal.format(Math.round(used * 10) / 10)}% do planejado</small>`;
      }
      spentEl.innerHTML = `<small>Investido</small>${formatValue(Number.isFinite(spent) ? spent : null, "money")}${progress}`;
      row.appendChild(spentEl);
      rows.appendChild(row);
    });
    container.appendChild(rows);
  }

  // ---- Números e métricas -------------------------------------------------------
  function renderTabs() {
    const container = document.getElementById("ads-channel-tabs");
    if (!container) return;
    container.innerHTML = "";
    [{ key: "total", label: "Total" }, ...CHANNELS].forEach((c) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "ads-tab" + (view === c.key ? " active" : "");
      tab.innerHTML = c.color ? `<i style="background:${c.color}"></i>${c.label}` : c.label;
      tab.addEventListener("click", () => {
        view = c.key;
        renderTabs();
        renderInputs();
        renderMetrics();
      });
      container.appendChild(tab);
    });
  }

  function sliceRange() {
    const key = monthKey(current), last = window.adsDailyLast ? window.adsDailyLast() : null;
    const lastOfMonth = isoOf(Date.UTC(current.getFullYear(), current.getMonth() + 1, 0));
    if (slice.mode === "mes") return { from: `${key}-01`, to: lastOfMonth };
    if (slice.mode === "datas") {
      const list = [slice.from, slice.to].filter(Boolean).sort();
      return list.length ? { from: list[0], to: list[list.length - 1] } : null;
    }
    if (!last) return null;
    if (slice.mode === "semana" || slice.mode === "passada") {
      const monday = isoTime(last) - ((new Date(isoTime(last)).getUTCDay() + 6) % 7) * DAY_MS - (slice.mode === "passada" ? 7 * DAY_MS : 0);
      return { from: isoOf(monday), to: isoOf(monday + 6 * DAY_MS) };
    }
    return { from: isoOf(isoTime(last) - (Number(slice.mode) - 1) * DAY_MS), to: last };
  }
  const isSlice = () => slice.mode !== "mes" || slice.days.size < 7;
  function sliceValues(range, channel) {
    const list = channel === "total" ? CHANNELS.map((c) => c.key) : [channel], total = {};
    if (range && window.adsDailyRange) list.forEach((c) => Object.entries(window.adsDailyRange(range.from, range.to, slice.days, c) || {}).forEach(([k, v]) => { total[k] = (total[k] || 0) + v; }));
    return total;
  }
  const shownValues = () => (isSlice() ? sliceValues(sliceRange(), view) : valuesFor(monthKey(current), view));
  function renderSlice() {
    const select = document.getElementById("ads-period");
    if (!select) return;
    select.value = slice.mode;
    document.getElementById("ads-period-dates").hidden = slice.mode !== "datas";
    document.getElementById("ads-period-from").value = slice.from;
    document.getElementById("ads-period-to").value = slice.to;
    window.adsWeekdayChips(document.getElementById("ads-period-days"), slice.days, () => { renderSlice(); renderInputs(); renderMetrics(); });
  }
  function bindSlice() {
    const select = document.getElementById("ads-period");
    if (!select || select.dataset.ready) return;
    select.dataset.ready = "1";
    const again = () => { renderSlice(); renderInputs(); renderMetrics(); };
    select.addEventListener("change", () => {
      const before = sliceRange();
      slice.mode = select.value;
      if (slice.mode === "datas" && !slice.from && before) {
        const last = window.adsDailyLast ? window.adsDailyLast() : null;
        slice.to = last || before.to;
        slice.from = last ? isoOf(isoTime(last) - 6 * DAY_MS) : before.from;
      }
      again();
    });
    document.getElementById("ads-period-from").addEventListener("change", (e) => { slice.from = e.target.value; again(); });
    document.getElementById("ads-period-to").addEventListener("change", (e) => { slice.to = e.target.value; again(); });
  }
  function renderInputs() {
    const container = document.getElementById("ads-inputs");
    if (!container) return;
    const key = monthKey(current);
    const isTotal = view === "total";
    const values = shownValues(), cut = isSlice();
    container.innerHTML = "";
    const note = document.getElementById("ads-inputs-note");
    if (note) {
      note.textContent = isTotal
        ? "Total = soma dos canais. Para preencher, escolha um canal acima."
        : `Preencha os números de ${CHANNELS.find((c) => c.key === view).label} neste mês.`;
    }
    const typed = (monthData(key).channels || {})[view] || {};
    const auto = !cut && !isTotal && window.adsDailyMonth ? window.adsDailyMonth(key, view) : null;
    if (note && auto) note.textContent = `Preenchido pela planilha: ${auto.days} de ${auto.total} dias do mês. Se você digitar um número, ele vale no lugar.`;
    const last = window.adsDailyLast ? window.adsDailyLast() : null;
    if (note && cut) {
      const range = sliceRange(), n = range && window.adsDailyCount ? window.adsDailyCount(range.from, range.to, slice.days, view) : 0;
      note.textContent = !range ? "Escolha as datas para ver os números."
        : `${dayLabel(range.from)} a ${dayLabel(range.to)}: ${n === 0 ? "sem dados na planilha" : `${n} ${n === 1 ? "dia" : "dias"} com dados na planilha`}. Para digitar números, volte para “O mês inteiro”, com todos os dias.`;
    } else if (note && last && last < `${key}-01`) note.textContent += ` A planilha vai até ${dayLabel(last)}; para ver esses dias, troque o período.`;
    INPUTS.forEach((input) => {
      const isAuto = auto && auto.values[input.key] !== undefined && typed[input.key] === undefined;
      const field = document.createElement("label");
      field.className = "ads-input";
      field.innerHTML = `<span class="ads-input-label">${input.label}${input.money ? " (R$)" : ""}</span><span class="ads-input-hint">${isAuto || (cut && values[input.key] !== undefined) ? "Automático, da planilha" : input.hint}</span>`;
      field.appendChild(numberInput(values[input.key], isTotal || cut ? null : (value) => {
        const data = monthData(monthKey(current), true);
        if (!data.channels[view]) data.channels[view] = {};
        if (value === null) delete data.channels[view][input.key];
        else data.channels[view][input.key] = value;
        renderMetrics();
        renderBudget();
        scheduleSave();
      }, { disabled: isTotal || cut }));
      field.querySelector("input").dataset.input = input.key;
      container.appendChild(field);
    });
  }

  function renderMetrics() {
    const container = document.getElementById("ads-metrics");
    if (!container) return;
    const key = monthKey(current);
    const prevKey = monthKey(shiftMonth(current, -1));
    const cut = isSlice(), range = cut ? sliceRange() : null, values = shownValues();
    // No recorte, compara com o mesmo tamanho de período logo antes, nos mesmos dias da semana.
    const size = range ? isoTime(range.to) - isoTime(range.from) + DAY_MS : 0;
    const back = slice.days.size < 7 ? Math.ceil(size / (7 * DAY_MS)) * 7 * DAY_MS : size;
    const before = range ? { from: isoOf(isoTime(range.from) - back), to: isoOf(isoTime(range.to) - back) } : null;
    const prevValues = cut ? sliceValues(before, view) : prevKey < FIRST_MONTH ? {} : valuesFor(prevKey, view);
    const prevName = before ? `${dayLabel(before.from)} a ${dayLabel(before.to)}` : shortLabel(prevKey);
    container.innerHTML = "";

    GROUPS.forEach((group, index) => {
      const column = document.createElement("div");
      column.className = "ads-group";
      column.innerHTML = `<h4 class="ads-group-title"><span>${index + 1}</span>${group.title}</h4>`;

      group.metrics.forEach((metric) => {
        const value = metric.calc(values);
        const prev = metric.calc(prevValues);
        let delta = "";
        if (value !== null && prev !== null && prev > 0) {
          const change = ((value - prev) / prev) * 100;
          const arrow = change > 0 ? "▲" : change < 0 ? "▼" : "■";
          let tone = "neutral";
          if (metric.better && change !== 0) {
            const improved = metric.better === "higher" ? change > 0 : change < 0;
            tone = improved ? "good" : "bad";
          }
          delta = `<span class="ads-delta ${tone}">${arrow} ${decimal.format(Math.abs(change))}% vs. ${prevName}</span>`;
        } else if (value !== null) {
          delta = `<span class="ads-delta neutral">${!cut && prevKey < FIRST_MONTH ? "Primeiro mês" : `Sem ${prevName} para comparar`}</span>`;
        }

        const card = document.createElement("div");
        card.className = "ads-metric";
        card.innerHTML = `
          <div class="ads-metric-head">
            <span class="ads-metric-label">${metric.label}</span>
            <span class="ads-metric-name">${metric.name}</span>
          </div>
          <div class="ads-metric-value">${formatValue(value, metric.format)}</div>
          ${delta}
          <details class="ads-metric-how">
            <summary>Como ler e melhorar</summary>
            <p>${metric.how}</p>
          </details>
        `;
        column.appendChild(card);
      });
      container.appendChild(column);
    });
  }

  // ---- Análise do mês -------------------------------------------------------
  function renderNotes() {
    const container = document.getElementById("ads-notes");
    if (!container) return;
    const notes = monthData(monthKey(current)).notes || {};
    container.innerHTML = "";
    NOTES.forEach((note) => {
      const field = document.createElement("label");
      field.className = "ads-note";
      field.innerHTML = `<span class="ads-input-label">${note.label}</span>`;
      const textarea = document.createElement("textarea");
      textarea.placeholder = note.placeholder;
      textarea.value = notes[note.key] || "";
      textarea.addEventListener("input", () => {
        const data = monthData(monthKey(current), true);
        if (textarea.value.trim()) data.notes[note.key] = textarea.value;
        else delete data.notes[note.key];
        scheduleSave();
      });
      field.appendChild(textarea);
      container.appendChild(field);
    });
  }

  // ---- Evolução -------------------------------------------------------------
  function renderHistory() {
    const container = document.getElementById("ads-history");
    if (!container) return;
    const keys = [...new Set([...Object.keys(months), monthKey(current), monthKey(new Date())])].filter((k) => k >= FIRST_MONTH && hasData(k)).sort().reverse();
    if (keys.length === 0) {
      container.innerHTML = `<p class="ads-empty">Os meses preenchidos aparecem aqui para comparar a evolução.</p>`;
      return;
    }
    const metricColumn = (metricKey) => {
      const metric = ALL_METRICS.find((m) => m.key === metricKey);
      return { label: metric.label, get: (k) => formatValue(metric.calc(valuesFor(k, "total")), metric.format) };
    };
    const columns = [
      { label: "Orçamento", get: (k) => formatValue(monthData(k).budget?.total ?? null, "money") },
      { label: "Investido", get: (k) => formatValue(valuesFor(k, "total").investimento ?? null, "money") },
      { label: "Leads", get: (k) => formatValue(valuesFor(k, "total").leads ?? null, "number") },
      ...["ctr", "cpl", "leadDemo", "custoDemo", "cac", "roas"].map(metricColumn),
    ];
    const rows = keys.map((key) => {
      const [y, m] = key.split("-");
      const cells = columns.map((c) => `<td>${c.get(key)}</td>`).join("");
      return `<tr data-month="${key}"><th scope="row">${MONTHS[Number(m) - 1]} ${y}</th>${cells}</tr>`;
    }).join("");
    container.innerHTML = `
      <div class="ads-table-wrap">
        <table class="ads-table">
          <thead><tr><th scope="col">Mês</th>${columns.map((c) => `<th scope="col">${c.label}</th>`).join("")}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
    container.querySelectorAll("tr[data-month]").forEach((row) => {
      row.addEventListener("click", () => {
        const [y, m] = row.dataset.month.split("-").map(Number);
        goToMonth(new Date(y, m - 1, 1));
      });
    });
  }

  function renderAll() {
    const label = document.getElementById("ads-month-label");
    if (label) label.textContent = `${MONTHS[current.getMonth()]} ${current.getFullYear()}`;
    const prevButton = document.getElementById("ads-prev-month");
    if (prevButton) prevButton.disabled = monthKey(shiftMonth(current, -1)) < FIRST_MONTH;
    setSaveState("", "");
    renderBudget();
    renderTabs();
    bindSlice();
    renderSlice();
    renderInputs();
    renderMetrics();
    renderNotes();
    renderHistory();
  }

  function goToMonth(date) {
    if (monthKey(date) < FIRST_MONTH) return;
    // Grava na hora o que ainda estava esperando, antes de trocar de mês.
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      saveMonth(monthKey(current));
    }
    current = date;
    renderAll();
  }

  async function load() {
    try {
      const snapshot = await window.db.collection(COLLECTION).get();
      snapshot.forEach((doc) => {
        const data = doc.data();
        months[doc.id] = {
          budget: { split: {}, ...(data.budget || {}) },
          channels: data.channels || {},
          notes: data.notes || {},
        };
      });
      loaded = true;
    } catch (error) {
      console.error("Erro ao carregar métricas de Ads:", error);
      setSaveState("Não foi possível carregar os dados", "error");
    }
  }

  // Chamado pelo app.js sempre que a página de Ads abre.
  window.openAdsMetrics = async function () {
    const daily = window.openAdsDaily ? window.openAdsDaily() : null;
    renderAll();
    if (!loaded) {
      await load();
      renderAll();
    }
    if (daily) {
      await daily;
      renderAll();
    }
  };
  window.refreshAdsMonth = renderAll;

  document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("ads-prev-month")?.addEventListener("click", () => goToMonth(shiftMonth(current, -1)));
    document.getElementById("ads-next-month")?.addEventListener("click", () => goToMonth(shiftMonth(current, 1)));
  });
})();
