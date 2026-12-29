const $ = (id) => document.getElementById(id);
const LEGACY_STORE = "rationShopData_v1";
const STORE = "rationShopStores_v1";
// Native Android shell injects window.RationAndroid (file export, printing, back button).
const NATIVE_APP = !!(
  window.RationAndroid && typeof window.RationAndroid.exportText === "function"
);
const STORES = [
  { id: "dhasambail", name: "Dhasambail" },
  { id: "kothalam", name: "Kothalam" },
  { id: "murukalnatham", name: "Murukalnatham" },
  { id: "gundankadu", name: "Gundankadu" },
  { id: "chinnavartampatti", name: "Chinnavartampatti" },
];
const DEFAULT_ITEMS = [
  { name: "suger", unit: "kg", rate: 25, opening: 0, low: 10 },
  { name: "TD", unit: "kg", rate: 30, opening: 0, low: 10 },
  { name: "P oil", unit: "litre", rate: 25, opening: 0, low: 10 },
  { name: "Rice", unit: "kg", rate: 0, opening: 0, low: 10 },
  { name: "AAY Rice", unit: "kg", rate: 0, opening: 0, low: 10 },
  { name: "Weet", unit: "kg", rate: 0, opening: 0, low: 10 },
  { name: "Raagi", unit: "kg", rate: 0, opening: 0, low: 10 },
  { name: "AAY Suger", unit: "kg", rate: 13.5, opening: 0, low: 10 },
  { name: "KO", unit: "litre", rate: 15.6, opening: 0, low: 10 },
];
let appData = loadAll();
let db = appData.stores[appData.activeStore];
let toastTimer;
function curMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function monthLabel(ym) {
  if (!/^\d{4}-\d{2}$/.test(ym || "")) return ym || "—";
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-IN", {
    month: "long",
    year: "numeric",
  });
}
function nextMonth(ym) {
  const [y, m] = (/^\d{4}-\d{2}$/.test(ym || "") ? ym : curMonth())
    .split("-")
    .map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
function itemOpenVal(i) {
  return i.openingVal !== undefined && i.openingVal !== null
    ? num(i.openingVal)
    : num(i.opening) * num(i.rate);
}
function emptyStore() {
  return { items: [], transactions: [], month: curMonth(), closedMonths: [] };
}
function loadAll() {
  let data = null;
  try {
    data = JSON.parse(localStorage.getItem(STORE));
  } catch {}
  if (!data || typeof data !== "object" || !data.stores) {
    data = { stores: {}, activeStore: STORES[0].id };
    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_STORE));
      if (
        legacy &&
        Array.isArray(legacy.items) &&
        Array.isArray(legacy.transactions)
      )
        data.stores[STORES[0].id] = legacy;
    } catch {}
  }
  let changed = false;
  STORES.forEach((s) => {
    if (
      !data.stores[s.id] ||
      !Array.isArray(data.stores[s.id].items) ||
      !Array.isArray(data.stores[s.id].transactions)
    ) {
      data.stores[s.id] = emptyStore();
      changed = true;
    }
    if (!data.stores[s.id].month) {
      data.stores[s.id].month = curMonth();
      changed = true;
    }
    if (!Array.isArray(data.stores[s.id].closedMonths)) {
      data.stores[s.id].closedMonths = [];
      changed = true;
    }
    if (ensureStoreItems(data.stores[s.id])) changed = true;
  });
  if (!STORES.some((s) => s.id === data.activeStore)) {
    data.activeStore = STORES[0].id;
    changed = true;
  }
  if (changed)
    try {
      localStorage.setItem(STORE, JSON.stringify(data));
    } catch {}
  return data;
}
function ensureStoreItems(storeDb) {
  if (storeDb.items.length) return false;
  DEFAULT_ITEMS.forEach((d) =>
    storeDb.items.push({
      id: uid(),
      name: d.name,
      unit: d.unit,
      rate: d.rate,
      opening: d.opening,
      low: d.low,
    }),
  );
  return true;
}
function activeStoreObj() {
  return STORES.find((s) => s.id === appData.activeStore) || STORES[0];
}
function setDbStatus(state, text) {
  const el = $("dbStatus");
  if (!el) return;
  el.className = "db-status " + state;
  el.textContent = text;
  const f = $("footerSync");
  if (f)
    f.textContent =
      state === "local"
        ? "• On-device storage (offline) — export backups regularly"
        : state === "offline"
          ? "• Offline mode (saved in browser localStorage)"
          : "• Saved to backend SQLite database (data/ration_store.db)";
}
let backendOnline = false,
  syncTimer = null,
  syncInFlight = false,
  syncPending = false;
function normalizeData(data) {
  if (!data || typeof data !== "object" || !data.stores)
    data = { stores: {}, activeStore: STORES[0].id };
  STORES.forEach((s) => {
    if (
      !data.stores[s.id] ||
      !Array.isArray(data.stores[s.id].items) ||
      !Array.isArray(data.stores[s.id].transactions)
    )
      data.stores[s.id] = emptyStore();
    if (!data.stores[s.id].month) data.stores[s.id].month = curMonth();
    if (!Array.isArray(data.stores[s.id].closedMonths))
      data.stores[s.id].closedMonths = [];
    ensureStoreItems(data.stores[s.id]);
  });
  if (!STORES.some((s) => s.id === data.activeStore))
    data.activeStore = STORES[0].id;
  return data;
}
function hasActivity(data) {
  return STORES.some((s) => {
    const sdb = data?.stores?.[s.id];
    return (
      sdb &&
      ((sdb.transactions?.length || 0) > 0 ||
        (sdb.closedMonths?.length || 0) > 0 ||
        sdb.items?.some((i) => num(i.opening) > 0 || num(i.openingVal) > 0))
    );
  });
}
async function pushToServer() {
  if (syncInFlight) {
    syncPending = true;
    return;
  }
  syncInFlight = true;
  setDbStatus("saving", "● Saving…");
  try {
    const res = await fetch("/api/data", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(appData),
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    backendOnline = true;
    setDbStatus("ok", "● DB Saved");
  } catch {
    backendOnline = false;
    setDbStatus("offline", "● Offline (Local)");
  } finally {
    syncInFlight = false;
    if (syncPending) {
      syncPending = false;
      pushToServer();
    }
  }
}
function scheduleSync() {
  if (NATIVE_APP) return;
  if (!backendOnline && location.protocol === "file:") return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(pushToServer, 120);
}
async function initBackend() {
  if (NATIVE_APP) {
    backendOnline = false;
    setDbStatus("local", "● On-device");
    return;
  }
  if (location.protocol === "file:") {
    setDbStatus("offline", "● Offline (Local)");
    return;
  }
  try {
    const res = await fetch("/api/data", { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const serverData = normalizeData(await res.json());
    const localHas = hasActivity(appData),
      serverHas = hasActivity(serverData);
    backendOnline = true;
    if (localHas && !serverHas) {
      await pushToServer();
      toast("Local data synced to SQLite database.");
    } else {
      appData = serverData;
      db = appData.stores[appData.activeStore];
      try {
        localStorage.setItem(STORE, JSON.stringify(appData));
      } catch {}
      render();
      setDbStatus("ok", "● DB Connected");
    }
  } catch {
    backendOnline = false;
    setDbStatus("offline", "● Offline (Local)");
  }
}
function selectStore(id) {
  if (!STORES.some((s) => s.id === id) || appData.activeStore === id) return;
  appData.activeStore = id;
  db = appData.stores[id];
  try {
    localStorage.setItem(STORE, JSON.stringify(appData));
  } catch {}
  clearBulk("IN");
  clearBulk("OUT");
  render();
  toast(`Switched to ${activeStoreObj().name}`);
  if (backendOnline)
    fetch("/api/active-store", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activeStore: id }),
    }).catch(() => setDbStatus("offline", "● Offline (Local)"));
}
function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify(appData));
  } catch {}
  render();
  scheduleSync();
}
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function num(v) {
  return Number(v) || 0;
}
function money(v) {
  return (
    "₹" +
    num(v).toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}
function qty(v) {
  return num(v).toLocaleString("en-IN", { maximumFractionDigits: 3 });
}
function esc(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}
function nowLocal() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
function dateOf(s) {
  return String(s || "").slice(0, 10);
}
function stockInStore(storeDb, itemId, excludeId = "") {
  const it = storeDb.items.find((x) => x.id === itemId);
  if (!it) return 0;
  return (
    num(it.opening) +
    storeDb.transactions
      .filter((t) => t.itemId === itemId && t.id !== excludeId)
      .reduce((a, t) => a + (t.type === "IN" ? num(t.qty) : -num(t.qty)), 0)
  );
}
function stock(itemId, excludeId = "") {
  return stockInStore(db, itemId, excludeId);
}
function totals() {
  return db.items.reduce((a, it) => a + stock(it.id), 0);
}
function toast(msg) {
  $("toast").textContent = msg;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 2600);
}
function show(view) {
  document
    .querySelectorAll(".view")
    .forEach((x) => x.classList.toggle("active", x.id === view));
  document
    .querySelectorAll(".tab")
    .forEach((x) => x.classList.toggle("active", x.dataset.view === view));
  if (view === "reports") runReport();
  if (view === "stockin" && !$("bulkInDate").value)
    $("bulkInDate").value = nowLocal();
  if (view === "stockout" && !$("bulkOutDate").value)
    $("bulkOutDate").value = nowLocal();
  window.scrollTo(0, 0);
}
document
  .querySelectorAll(".tab")
  .forEach((b) => (b.onclick = () => show(b.dataset.view)));
document
  .querySelectorAll("[data-goto]")
  .forEach((b) => (b.onclick = () => show(b.dataset.goto)));
function render() {
  renderStores();
  renderDashboard();
  renderBulk("IN");
  renderBulk("OUT");
  renderItems();
  renderTransactions();
  fillReportItems();
  runReport();
}
function renderStores() {
  const active = activeStoreObj();
  if ($("storeSelect")) {
    $("storeSelect").innerHTML = STORES.map(
      (s, ix) => `<option value="${s.id}">${ix + 1}. ${esc(s.name)}</option>`,
    ).join("");
    $("storeSelect").value = active.id;
  }
  if ($("activeStoreBadge")) $("activeStoreBadge").textContent = active.name;
  if ($("dashStoreTitle"))
    $("dashStoreTitle").textContent = `${active.name} — Inventory overview`;
  if ($("stockInStoreSub"))
    $("stockInStoreSub").textContent =
      `${active.name} — Select items, enter quantities, and calculate total`;
  if ($("stockOutStoreSub"))
    $("stockOutStoreSub").textContent =
      `${active.name} — Select items, enter issued quantities, and calculate total`;
  if ($("txStoreSub"))
    $("txStoreSub").textContent =
      `${active.name} — Purchases and beneficiary distributions`;
  if ($("itemsStoreSub"))
    $("itemsStoreSub").textContent =
      `${active.name} — Item records, rates and opening stock`;
  if ($("reportsStoreSub"))
    $("reportsStoreSub").textContent =
      `${active.name} — Stock movement and transaction values`;
  if ($("printStoreTitle"))
    $("printStoreTitle").textContent = `Reports • ${active.name}`;
  if ($("storeGrid"))
    $("storeGrid").innerHTML = STORES.map((s, ix) => {
      const sdb = appData.stores[s.id],
        ins = sdb.transactions.filter((t) => t.type === "IN"),
        outs = sdb.transactions.filter((t) => t.type === "OUT"),
        inQty = ins.reduce((a, t) => a + num(t.qty), 0),
        outQty = outs.reduce((a, t) => a + num(t.qty), 0),
        bal = sdb.items.reduce((a, it) => a + stockInStore(sdb, it.id), 0),
        sales = outs.reduce((a, t) => a + num(t.total), 0),
        isAct = s.id === active.id;
      return `<button type="button" class="store-card ${isAct ? "active" : ""}" onclick="selectStore('${s.id}')"><div class="store-card-top"><span class="store-num">${ix + 1}</span>${isAct ? '<span class="store-check">Selected</span>' : ""}</div><strong>${esc(s.name)}</strong><div class="store-stats"><span>IN: <b class="s-in">${qty(inQty)}</b></span><span>OUT: <b class="s-out">${qty(outQty)}</b></span><span>Bal: <b>${qty(bal)}</b></span><span>Sales: <b>${money(sales)}</b></span><span class="s-close">Closing: <b class="${sdb.items.reduce((a, it) => a + itemOpenVal(it), 0) + ins.reduce((a, t) => a + num(t.total), 0) - sales < 0 ? "s-out" : "s-in"}">${money(sdb.items.reduce((a, it) => a + itemOpenVal(it), 0) + ins.reduce((a, t) => a + num(t.total), 0) - sales)}</b></span></div></button>`;
    }).join("");
}
$("storeSelect").onchange = (e) => selectStore(e.target.value);
function renderDashboard() {
  const ins = db.transactions.filter((t) => t.type === "IN"),
    outs = db.transactions.filter((t) => t.type === "OUT"),
    openQty = db.items.reduce((a, i) => a + num(i.opening), 0),
    openVal = db.items.reduce((a, i) => a + itemOpenVal(i), 0),
    purchaseVal = ins.reduce((a, t) => a + num(t.total), 0),
    salesVal = outs.reduce((a, t) => a + num(t.total), 0),
    closingVal = openVal + purchaseVal - salesVal,
    balQty = totals(),
    mLbl = monthLabel(db.month || curMonth());
  if ($("activeMonthBadge")) $("activeMonthBadge").textContent = mLbl;
  if ($("closeMonthBtn"))
    $("closeMonthBtn").textContent =
      `Close ${mLbl} → ${monthLabel(nextMonth(db.month))}`;
  if ($("mOpeningBalance")) $("mOpeningBalance").textContent = money(openVal);
  if ($("mOpeningQty"))
    $("mOpeningQty").textContent = `${qty(openQty)} qty opening`;
  $("mPurchase").textContent = money(purchaseVal);
  $("mSales").textContent = money(salesVal);
  if ($("cOpening")) $("cOpening").textContent = money(openVal);
  if ($("cPurchase")) $("cPurchase").textContent = money(purchaseVal);
  if ($("cSales")) $("cSales").textContent = money(salesVal);
  if ($("mClosingValue")) {
    $("mClosingValue").textContent = money(closingVal);
    $("mClosingValue").parentElement.classList.toggle("neg", closingVal < 0);
  }
  if ($("mClosingQty"))
    $("mClosingQty").textContent = `${qty(balQty)} qty remaining`;
  if ($("closingStoreBadge"))
    $("closingStoreBadge").textContent = `${activeStoreObj().name} · ${mLbl}`;
  if ($("dashClosingTable")) {
    let totOpen = 0,
      totOpenV = 0,
      totIn = 0,
      totOut = 0,
      totBal = 0,
      totPV = 0,
      totSV = 0,
      totCV = 0;
    $("dashClosingTable").innerHTML = db.items
      .map((i) => {
        const iIn = ins.filter((t) => t.itemId === i.id),
          iOut = outs.filter((t) => t.itemId === i.id),
          oQ = num(i.opening),
          oV = itemOpenVal(i),
          inQ = iIn.reduce((a, t) => a + num(t.qty), 0),
          outQ = iOut.reduce((a, t) => a + num(t.qty), 0),
          bal = stock(i.id),
          pv = iIn.reduce((a, t) => a + num(t.total), 0),
          sv = iOut.reduce((a, t) => a + num(t.total), 0),
          cv = oV + pv - sv;
        totOpen += oQ;
        totOpenV += oV;
        totIn += inQ;
        totOut += outQ;
        totBal += bal;
        totPV += pv;
        totSV += sv;
        totCV += cv;
        return `<tr><td><b>${esc(i.name)}</b></td><td>${esc(i.unit)}</td><td>${qty(oQ)}</td><td class="num-col">${money(oV)}</td><td class="qty-in">${qty(inQ)}</td><td class="qty-out">${qty(outQ)}</td><td><b>${qty(bal)}</b></td><td class="num-col">${money(pv)}</td><td class="num-col">${money(sv)}</td><td class="num-col ${cv < 0 ? "qty-out" : "qty-in"}"><b>${money(cv)}</b></td></tr>`;
      })
      .join("");
    if ($("dashClosingFoot"))
      $("dashClosingFoot").innerHTML =
        `<tr><td colspan="2">Total</td><td>${qty(totOpen)}</td><td class="num-col">${money(totOpenV)}</td><td class="qty-in">${qty(totIn)}</td><td class="qty-out">${qty(totOut)}</td><td>${qty(totBal)}</td><td class="num-col">${money(totPV)}</td><td class="num-col">${money(totSV)}</td><td class="num-col ${totCV < 0 ? "qty-out" : "qty-in"}">${money(totCV)}</td></tr>`;
  }
  const hist = db.closedMonths || [];
  if ($("historyPanel"))
    $("historyPanel").classList.toggle("hidden", hist.length === 0);
  if ($("closedMonthsTable"))
    $("closedMonthsTable").innerHTML = hist
      .map(
        (h) =>
          `<tr><td><b>${esc(monthLabel(h.month))}</b></td><td class="muted">${esc(new Date(h.closedAt).toLocaleString())}</td><td>${qty(h.openingQty)}</td><td class="num-col">${money(h.openingVal)}</td><td class="num-col qty-in">${money(h.purchaseVal)}</td><td class="num-col qty-out">${money(h.salesVal)}</td><td><b>${qty(h.closingQty)}</b></td><td class="num-col ${h.closingVal < 0 ? "qty-out" : "qty-in"}"><b>${money(h.closingVal)}</b></td><td>${h.transactions?.length || 0}</td></tr>`,
      )
      .join("");
  const lows = db.items.filter((i) => stock(i.id) <= num(i.low));
  $("lowStock").innerHTML = lows.length
    ? lows
        .map(
          (i) =>
            `<div class="list-row"><b>${esc(i.name)}</b><span class="muted">${qty(stock(i.id))} ${esc(i.unit)} remaining · Alert at ${qty(i.low)}</span></div>`,
        )
        .join("")
    : '<div class="empty">No low-stock items.</div>';
  const recent = [...db.transactions]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5);
  $("recentList").innerHTML = recent.length
    ? recent
        .map(
          (t) =>
            `<div class="list-row"><b>${esc(t.itemName)} <span class="pill ${t.type === "IN" ? "type-in" : "type-out"}">${t.type}</span></b><span class="muted">${t.party ? esc(t.party) + " · " : ""}${qty(t.qty)} ${esc(t.unit)} · ${money(t.total)}</span></div>`,
        )
        .join("")
    : '<div class="empty">No transactions yet.</div>';
}
function closeMonth() {
  const cur = db.month || curMonth(),
    next = nextMonth(cur),
    ins = db.transactions.filter((t) => t.type === "IN"),
    outs = db.transactions.filter((t) => t.type === "OUT"),
    openQty = db.items.reduce((a, i) => a + num(i.opening), 0),
    openVal = db.items.reduce((a, i) => a + itemOpenVal(i), 0),
    purchaseVal = ins.reduce((a, t) => a + num(t.total), 0),
    salesVal = outs.reduce((a, t) => a + num(t.total), 0),
    closingVal = openVal + purchaseVal - salesVal,
    closingQty = totals();
  if (
    !confirm(
      `Close ${monthLabel(cur)} for ${activeStoreObj().name} and start ${monthLabel(next)}?\n\nClosing Qty: ${qty(closingQty)} → becomes Opening Stock Qty\nClosing Value: ${money(closingVal)} → becomes Opening Balance (₹)\n\nCurrent month transactions (${db.transactions.length}) will be saved in Closed Months History.`,
    )
  )
    return;
  const prevOpenings = db.items.map((i) => ({
    id: i.id,
    opening: num(i.opening),
    openingVal:
      i.openingVal !== undefined && i.openingVal !== null
        ? num(i.openingVal)
        : null,
  }));
  const snap = {
    month: cur,
    closedAt: new Date().toISOString(),
    openingQty: openQty,
    openingVal: openVal,
    purchaseVal,
    salesVal,
    closingQty,
    closingVal,
    prevOpenings,
    transactions: JSON.parse(JSON.stringify(db.transactions)),
  };
  db.items.forEach((i) => {
    const pv = ins
        .filter((t) => t.itemId === i.id)
        .reduce((a, t) => a + num(t.total), 0),
      sv = outs
        .filter((t) => t.itemId === i.id)
        .reduce((a, t) => a + num(t.total), 0),
      cQ = stock(i.id),
      cV = itemOpenVal(i) + pv - sv;
    i.opening = cQ;
    i.openingVal = cV;
  });
  db.closedMonths = db.closedMonths || [];
  db.closedMonths.unshift(snap);
  db.month = next;
  db.transactions = [];
  clearBulk("IN");
  clearBulk("OUT");
  save();
  toast(
    `${monthLabel(cur)} closed. ${monthLabel(next)} started with Opening Balance ${money(closingVal)}.`,
  );
}
function undoLastClose() {
  const snap = (db.closedMonths || [])[0];
  if (!snap) return;
  if (
    !confirm(
      `Undo closing ${monthLabel(snap.month)} for ${activeStoreObj().name}?\n\nThis will restore ${monthLabel(snap.month)}'s opening stock and ${snap.transactions?.length || 0} transactions (replacing current ${monthLabel(db.month)} entries).`,
    )
  )
    return;
  snap.prevOpenings.forEach((p) => {
    const it = db.items.find((i) => i.id === p.id);
    if (it) {
      it.opening = p.opening;
      if (p.openingVal === null) delete it.openingVal;
      else it.openingVal = p.openingVal;
    }
  });
  db.month = snap.month;
  db.transactions = snap.transactions || [];
  db.closedMonths.shift();
  clearBulk("IN");
  clearBulk("OUT");
  save();
  toast(`Restored ${monthLabel(snap.month)}.`);
}
$("closeMonthBtn").onclick = closeMonth;
$("undoCloseBtn").onclick = undoLastClose;
const BULK_CFG = {
  IN: {
    table: "bulkInTable",
    empty: "bulkInEmpty",
    selectAll: "bulkSelectAll",
    date: "bulkInDate",
    ref: "bulkInRef",
    count: "bulkSelCount",
    qty: "bulkSelQty",
    total: "bulkGrandTotal",
    party: null,
  },
  OUT: {
    table: "bulkOutTable",
    empty: "bulkOutEmpty",
    selectAll: "bulkOutSelectAll",
    date: "bulkOutDate",
    ref: "bulkOutRef",
    count: "bulkOutSelCount",
    qty: "bulkOutSelQty",
    total: "bulkOutGrandTotal",
    party: "bulkOutParty",
  },
};
function renderBulk(mode) {
  const c = BULK_CFG[mode],
    tb = $(c.table);
  if (!tb) return;
  const draft = {};
  tb.querySelectorAll("tr[data-id]").forEach((tr) => {
    draft[tr.dataset.id] = {
      checked: tr.querySelector(".bulk-chk").checked,
      qty: tr.querySelector(".bulk-qty").value,
      rate: tr.querySelector(".bulk-rate").value,
    };
  });
  if (!$(c.date).value) $(c.date).value = nowLocal();
  tb.innerHTML = db.items
    .map((i) => {
      const avail = stock(i.id),
        noStock = mode === "OUT" && avail <= 0,
        d = draft[i.id],
        active = d && !noStock && (d.checked || num(d.qty) > 0),
        checked = !noStock && !!d?.checked,
        chk = checked ? "checked" : "",
        dis = noStock ? "disabled" : "",
        qv = !noStock && d ? d.qty : "",
        rv = active ? d.rate : num(i.rate),
        availCls = noStock ? "no-stock" : "muted",
        availText = noStock
          ? `${qty(avail)} ${esc(i.unit)} · Out of stock`
          : `${qty(avail)} ${esc(i.unit)}`,
        rowCls = [checked ? "selected" : "", noStock ? "out-of-stock" : ""]
          .filter(Boolean)
          .join(" ");
      return `<tr data-id="${i.id}" class="${rowCls}"><td class="col-check"><input type="checkbox" class="bulk-chk" ${chk} ${dis} title="${noStock ? "No stock available" : ""}"></td><td><b>${esc(i.name)}</b></td><td class="${availCls}">${availText}</td><td>${esc(i.unit)}</td><td><input type="number" class="bulk-num bulk-qty" min="0" step="0.001" placeholder="${noStock ? "—" : "0"}" value="${esc(qv)}" ${dis}></td><td><input type="number" class="bulk-num bulk-rate" min="0" step="0.01" value="${esc(rv)}" ${dis}></td><td class="num-col bulk-amount">₹0.00</td></tr>`;
    })
    .join("");
  $(c.empty).classList.toggle("hidden", db.items.length > 0);
  tb.querySelectorAll("tr[data-id]").forEach((tr) => {
    const chk = tr.querySelector(".bulk-chk"),
      qi = tr.querySelector(".bulk-qty"),
      ri = tr.querySelector(".bulk-rate");
    if (chk.disabled) return;
    chk.onchange = () => {
      tr.classList.toggle("selected", chk.checked);
      if (chk.checked && num(qi.value) <= 0) qi.focus();
      calcBulk(mode);
    };
    qi.oninput = () => {
      if (num(qi.value) > 0) chk.checked = true;
      else if (qi.value === "" || num(qi.value) === 0) chk.checked = false;
      tr.classList.toggle("selected", chk.checked);
      calcBulk(mode);
    };
    ri.oninput = () => calcBulk(mode);
  });
  calcBulk(mode);
}
function calcBulk(mode) {
  const c = BULK_CFG[mode],
    rows = [...document.querySelectorAll(`#${c.table} tr[data-id]`)],
    enabledRows = rows.filter((tr) => !tr.querySelector(".bulk-chk").disabled);
  let selCount = 0,
    selQty = 0,
    grand = 0;
  rows.forEach((tr) => {
    const chk = tr.querySelector(".bulk-chk"),
      checked = !chk.disabled && chk.checked,
      rawQ = chk.disabled ? 0 : num(tr.querySelector(".bulk-qty").value),
      r = num(tr.querySelector(".bulk-rate").value),
      amt = rawQ > 0 && r >= 0 ? rawQ * r : 0,
      over = mode === "OUT" && rawQ > stock(tr.dataset.id) + 1e-9;
    tr.classList.toggle("selected", checked);
    tr.classList.toggle("over-stock", over && checked);
    tr.querySelector(".bulk-amount").textContent = money(amt);
    if (checked && rawQ > 0) {
      selCount++;
      selQty += rawQ;
      grand += amt;
    }
  });
  const selAll = $(c.selectAll);
  selAll.disabled = enabledRows.length === 0;
  const allChecked =
    enabledRows.length > 0 &&
    enabledRows.every((tr) => tr.querySelector(".bulk-chk").checked);
  selAll.checked = allChecked;
  selAll.indeterminate =
    !allChecked &&
    enabledRows.some((tr) => tr.querySelector(".bulk-chk").checked);
  $(c.count).textContent = selCount;
  $(c.qty).textContent = qty(selQty);
  $(c.total).textContent = money(grand);
}
function clearBulk(mode) {
  const c = BULK_CFG[mode];
  document.querySelectorAll(`#${c.table} tr[data-id]`).forEach((tr) => {
    tr.querySelector(".bulk-chk").checked = false;
    tr.querySelector(".bulk-qty").value = "";
    tr.classList.remove("over-stock");
    const it = db.items.find((i) => i.id === tr.dataset.id);
    if (it) tr.querySelector(".bulk-rate").value = num(it.rate);
  });
  $(c.ref).value = "";
  $(c.date).value = nowLocal();
  if (c.party) $(c.party).value = "";
  calcBulk(mode);
}
function saveBulk(mode) {
  if (!db.items.length) return toast("Please add an item first.");
  const c = BULK_CFG[mode],
    date = $(c.date).value || nowLocal(),
    ref = $(c.ref).value.trim(),
    party = c.party ? $(c.party).value.trim() : "";
  const entries = [];
  for (const tr of document.querySelectorAll(`#${c.table} tr[data-id]`)) {
    if (!tr.querySelector(".bulk-chk").checked) continue;
    const q = num(tr.querySelector(".bulk-qty").value),
      r = num(tr.querySelector(".bulk-rate").value);
    if (q <= 0) continue;
    if (r < 0) return toast("Rate cannot be negative.");
    const it = db.items.find((i) => i.id === tr.dataset.id);
    if (!it) continue;
    if (mode === "OUT") {
      const avail = stock(it.id);
      if (q > avail + 1e-9)
        return toast(
          `Insufficient stock for ${it.name}. Available: ${qty(avail)} ${it.unit}`,
        );
    }
    entries.push({
      id: uid(),
      type: mode,
      itemId: it.id,
      itemName: it.name,
      unit: it.unit,
      party,
      qty: q,
      rate: r,
      total: q * r,
      date,
      ref,
    });
  }
  if (!entries.length)
    return toast("Select at least one item and enter a quantity.");
  const totalAmt = entries.reduce((a, t) => a + t.total, 0);
  db.transactions.push(...entries);
  clearBulk(mode);
  save();
  toast(
    `Saved ${entries.length} Stock ${mode} ${entries.length === 1 ? "entry" : "entries"} (${money(totalAmt)}).`,
  );
}
$("bulkSelectAll").onchange = (e) => {
  const on = e.target.checked;
  document.querySelectorAll("#bulkInTable tr[data-id]").forEach((tr) => {
    tr.querySelector(".bulk-chk").checked = on;
  });
  calcBulk("IN");
};
$("bulkInClear").onclick = () => clearBulk("IN");
$("bulkInSave").onclick = () => saveBulk("IN");
$("bulkInSaveTop").onclick = () => saveBulk("IN");
$("bulkOutSelectAll").onchange = (e) => {
  const on = e.target.checked;
  document.querySelectorAll("#bulkOutTable tr[data-id]").forEach((tr) => {
    const chk = tr.querySelector(".bulk-chk");
    if (!chk.disabled) chk.checked = on;
  });
  calcBulk("OUT");
};
$("bulkOutClear").onclick = () => clearBulk("OUT");
$("bulkOutSave").onclick = () => saveBulk("OUT");
$("bulkOutSaveTop").onclick = () => saveBulk("OUT");
function renderItems() {
  $("itemTable").innerHTML = db.items
    .map((i) => {
      const ins = db.transactions
          .filter((t) => t.itemId === i.id && t.type === "IN")
          .reduce((a, t) => a + num(t.qty), 0),
        outs = db.transactions
          .filter((t) => t.itemId === i.id && t.type === "OUT")
          .reduce((a, t) => a + num(t.qty), 0),
        bal = stock(i.id),
        rateLabel =
          num(i.rate) === 0
            ? '<span class="pill type-in">Free (₹0.00)</span>'
            : money(i.rate);
      return `<tr><td><b>${esc(i.name)}</b></td><td>${esc(i.unit)}</td><td>${rateLabel}</td><td>${qty(i.opening)}</td><td class="qty-in">${qty(ins)}</td><td class="qty-out">${qty(outs)}</td><td><b>${qty(bal)}</b></td><td>${qty(i.low)} ${esc(i.unit)}</td><td><button class="mini secondary" onclick="editItem('${i.id}')">Edit</button><button class="mini danger" onclick="deleteItem('${i.id}')">Delete</button></td></tr>`;
    })
    .join("");
  $("itemEmpty").classList.toggle("hidden", db.items.length > 0);
}
function renderTransactions() {
  const q = $("txSearch").value.toLowerCase(),
    type = $("txType").value,
    from = $("txFrom").value,
    to = $("txTo").value;
  const rows = [...db.transactions]
    .filter(
      (t) =>
        (type === "all" || t.type === type) &&
        (!from || dateOf(t.date) >= from) &&
        (!to || dateOf(t.date) <= to) &&
        [t.itemName, t.party, t.ref, t.type]
          .join(" ")
          .toLowerCase()
          .includes(q),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  $("txTable").innerHTML = rows
    .map(
      (t) =>
        `<tr><td>${esc(new Date(t.date).toLocaleString())}</td><td><span class="pill ${t.type === "IN" ? "type-in" : "type-out"}">${t.type}</span></td><td><b>${esc(t.itemName)}</b></td><td>${esc(t.party || "—")}</td><td class="${t.type === "IN" ? "qty-in" : "qty-out"}">${qty(t.qty)} ${esc(t.unit)}</td><td>${money(t.rate)}</td><td><b>${money(t.total)}</b></td><td>${esc(t.ref || "—")}</td><td><button class="mini secondary" onclick="editTx('${t.id}')">Edit</button><button class="mini danger" onclick="deleteTx('${t.id}')">Delete</button></td></tr>`,
    )
    .join("");
  $("txEmpty").classList.toggle("hidden", rows.length > 0);
}
["txSearch", "txType", "txFrom", "txTo"].forEach((id) =>
  $(id).addEventListener("input", renderTransactions),
);
function fillItems(selected = "") {
  $("fItem").innerHTML = db.items
    .map((i) => `<option value="${i.id}">${esc(i.name)}</option>`)
    .join("");
  if (selected) $("fItem").value = selected;
  updateUnit();
}
function updateUnit() {
  const it = db.items.find((i) => i.id === $("fItem").value);
  $("fUnit").textContent = it?.unit || "—";
  const id = $("txId").value;
  $("stockHint").textContent = it
    ? `Available stock: ${qty(stock(it.id, id))} ${it.unit}`
    : "Add an item first.";
}
function applyItemRate() {
  const it = db.items.find((i) => i.id === $("fItem").value);
  $("fRate").value = it ? num(it.rate) : "";
  calcTotal();
}
function openTx(type, t = null) {
  if (!db.items.length && !t) {
    toast("Please add an item first.");
    show("items");
    return;
  }
  $("txForm").reset();
  const mode = t?.type || type;
  $("txId").value = t?.id || "";
  $("txMode").value = mode;
  $("txModalTitle").textContent = (t ? "Edit" : "New") + " Stock " + mode;
  $("txModalSub").textContent =
    mode === "IN"
      ? "Purchase / receipt details"
      : "Sales / distribution details";
  const isOut = mode === "OUT";
  $("partyLabel").classList.toggle("hidden", !isOut);
  $("fParty").required = isOut;
  fillItems(t?.itemId || "");
  $("fParty").value = isOut ? t?.party || "" : "";
  $("fQty").value = t?.qty ?? "";
  $("fRate").value = t?.rate ?? "";
  $("fTotal").value = t ? num(t.total).toFixed(2) : "";
  $("fDate").value = t?.date || nowLocal();
  $("fRef").value = t?.ref || "";
  $("txModal").classList.remove("hidden");
  updateUnit();
  if (!t) applyItemRate();
  else calcTotal();
}
$("fItem").onchange = () => {
  updateUnit();
  applyItemRate();
};
["fQty", "fRate"].forEach((id) => $(id).addEventListener("input", calcTotal));
function calcTotal() {
  $("fTotal").value = (num($("fQty").value) * num($("fRate").value)).toFixed(2);
}
$("newIn").onclick = () => show("stockin");
$("newOut").onclick = () => show("stockout");
$("quickIn").onclick = () => show("stockin");
$("quickOut").onclick = () => show("stockout");
$("txForm").onsubmit = (e) => {
  e.preventDefault();
  const id = $("txId").value,
    type = $("txMode").value,
    it = db.items.find((i) => i.id === $("fItem").value),
    q = num($("fQty").value),
    rate = num($("fRate").value);
  if (!it || q <= 0 || rate < 0)
    return toast("Enter a valid item, quantity and rate.");
  const available = stock(it.id, id);
  if (type === "OUT" && q > available + 1e-9)
    return toast(`Insufficient stock. Available: ${qty(available)} ${it.unit}`);
  const tx = {
    id: id || uid(),
    type,
    itemId: it.id,
    itemName: it.name,
    unit: it.unit,
    party: type === "OUT" ? $("fParty").value.trim() : "",
    qty: q,
    rate,
    total: q * rate,
    date: $("fDate").value,
    ref: $("fRef").value.trim(),
  };
  if (type === "OUT" && !tx.party) return toast("Enter beneficiary name.");
  if (id) {
    const ix = db.transactions.findIndex((x) => x.id === id);
    db.transactions[ix] = tx;
  } else db.transactions.push(tx);
  $("txModal").classList.add("hidden");
  save();
  toast("Transaction saved successfully.");
};
function editTx(id) {
  const t = db.transactions.find((x) => x.id === id);
  if (t) openTx(t.type, t);
}
function deleteTx(id) {
  if (
    !confirm(
      "Delete this transaction? Stock balance and reports will be recalculated.",
    )
  )
    return;
  db.transactions = db.transactions.filter((t) => t.id !== id);
  save();
  toast("Transaction deleted.");
}
$("addItem").onclick = () => openItem();
function resetItems() {
  if (
    !confirm(
      `Reset item names, units, rates and low-stock levels for ${activeStoreObj().name} to the default 9 ration items? Existing transactions will be kept.`,
    )
  )
    return;
  const next = [];
  DEFAULT_ITEMS.forEach((d) => {
    const existing = db.items.find(
      (i) => i.name.toLowerCase() === d.name.toLowerCase(),
    );
    if (existing) {
      existing.name = d.name;
      existing.unit = d.unit;
      existing.rate = d.rate;
      existing.low = d.low;
      db.transactions
        .filter((t) => t.itemId === existing.id)
        .forEach((t) => {
          t.itemName = d.name;
          t.unit = d.unit;
        });
      next.push(existing);
    } else
      next.push({
        id: uid(),
        name: d.name,
        unit: d.unit,
        rate: d.rate,
        opening: d.opening,
        low: d.low,
      });
  });
  const keptCustom = db.items.filter(
    (i) => !next.includes(i) && db.transactions.some((t) => t.itemId === i.id),
  );
  db.items = [...next, ...keptCustom];
  save();
  toast(
    keptCustom.length
      ? `Defaults restored for ${activeStoreObj().name} (${keptCustom.length} item${keptCustom.length === 1 ? "" : "s"} with transactions kept).`
      : `Items reset to defaults for ${activeStoreObj().name}.`,
  );
}
$("resetItems").onclick = resetItems;
function openItem(i = null) {
  $("itemForm").reset();
  $("itemId").value = i?.id || "";
  $("itemModalTitle").textContent = i ? "Edit Item" : "Add Item";
  $("iName").value = i?.name || "";
  $("iUnit").value = i?.unit || "kg";
  $("iRate").value = i?.rate ?? 0;
  $("iOpening").value = i?.opening ?? 0;
  $("iLow").value = i?.low ?? 10;
  $("iOpening").disabled = !!i;
  $("itemModal").classList.remove("hidden");
}
function editItem(id) {
  const i = db.items.find((x) => x.id === id);
  if (i) openItem(i);
}
function deleteItem(id) {
  if (db.transactions.some((t) => t.itemId === id))
    return toast(
      "Cannot delete item with transactions. Delete its transactions first.",
    );
  if (!confirm("Delete this item?")) return;
  db.items = db.items.filter((i) => i.id !== id);
  save();
  toast("Item deleted.");
}
$("itemForm").onsubmit = (e) => {
  e.preventDefault();
  const id = $("itemId").value,
    name = $("iName").value.trim();
  if (!name) return;
  const duplicate = db.items.some(
    (i) => i.name.toLowerCase() === name.toLowerCase() && i.id !== id,
  );
  if (duplicate) return toast("An item with this name already exists.");
  const item = {
    id: id || uid(),
    name,
    unit: $("iUnit").value,
    rate: num($("iRate").value),
    opening: num($("iOpening").value),
    low: num($("iLow").value),
  };
  if (id) {
    const old = db.items.find((i) => i.id === id);
    old.name = item.name;
    old.unit = item.unit;
    old.rate = item.rate;
    old.low = item.low;
    old.opening = item.opening;
    db.transactions
      .filter((t) => t.itemId === id)
      .forEach((t) => {
        t.itemName = item.name;
        t.unit = item.unit;
      });
  } else {
    item.openingVal = item.opening * item.rate;
    db.items.push(item);
  }
  $("itemModal").classList.add("hidden");
  save();
  toast("Item saved.");
};
document
  .querySelectorAll("[data-close]")
  .forEach(
    (b) => (b.onclick = () => $(b.dataset.close).classList.add("hidden")),
  );
document.querySelectorAll(".modal-backdrop").forEach((m) =>
  m.addEventListener("click", (e) => {
    if (e.target === m) m.classList.add("hidden");
  }),
);
function fillReportItems() {
  const val = $("reportItem").value;
  $("reportItem").innerHTML =
    '<option value="all">All items</option>' +
    db.items
      .map((i) => `<option value="${i.id}">${esc(i.name)}</option>`)
      .join("");
  $("reportItem").value = db.items.some((i) => i.id === val) ? val : "all";
}
function reportRows() {
  const from = $("reportFrom").value,
    to = $("reportTo").value,
    item = $("reportItem").value;
  return [...db.transactions]
    .filter(
      (t) =>
        (!from || dateOf(t.date) >= from) &&
        (!to || dateOf(t.date) <= to) &&
        (item === "all" || t.itemId === item),
    )
    .sort((a, b) => a.date.localeCompare(b.date));
}
function runReport() {
  if (!$("reportTable")) return;
  const rows = reportRows(),
    ins = rows.filter((t) => t.type === "IN"),
    outs = rows.filter((t) => t.type === "OUT"),
    sum = (a) => a.reduce((n, t) => n + num(t.total), 0);
  $("reportSummary").innerHTML = [
    ["Transactions", rows.length],
    ["Purchase value", money(sum(ins))],
    ["Sales value", money(sum(outs))],
    [
      "Net quantity movement",
      qty(
        rows.reduce(
          (a, t) => a + (t.type === "IN" ? num(t.qty) : -num(t.qty)),
          0,
        ),
      ),
    ],
  ]
    .map(
      ([a, b]) =>
        `<div class="summary-chip"><span>${a}</span><strong>${b}</strong></div>`,
    )
    .join("");
  $("reportTable").innerHTML = rows
    .map(
      (t) =>
        `<tr><td>${esc(new Date(t.date).toLocaleString())}</td><td><span class="pill ${t.type === "IN" ? "type-in" : "type-out"}">${t.type}</span></td><td>${esc(t.itemName)}</td><td>${esc(t.party || "—")}</td><td>${qty(t.qty)} ${esc(t.unit)}</td><td>${money(t.rate)}</td><td>${money(t.total)}</td><td>${esc(t.ref || "—")}</td></tr>`,
    )
    .join("");
  $("reportEmpty").classList.toggle("hidden", rows.length > 0);
  $("valueTable").innerHTML = db.items
    .filter(
      (i) => $("reportItem").value === "all" || i.id === $("reportItem").value,
    )
    .map((i) => {
      const ts = rows.filter((t) => t.itemId === i.id),
        a = ts.filter((t) => t.type === "IN"),
        b = ts.filter((t) => t.type === "OUT");
      return `<tr><td><b>${esc(i.name)}</b></td><td>${qty(i.opening)}</td><td>${qty(a.reduce((n, t) => n + num(t.qty), 0))}</td><td>${qty(b.reduce((n, t) => n + num(t.qty), 0))}</td><td>${qty(stock(i.id))}</td><td>${money(sum(a))}</td><td>${money(sum(b))}</td></tr>`;
    })
    .join("");
}
$("runReport").onclick = runReport;
$("reportItem").onchange = runReport;
$("reportFrom").onchange = runReport;
$("reportTo").onchange = runReport;
$("printReport").onclick = () => {
  show("reports");
  if (NATIVE_APP && typeof window.RationAndroid.printPage === "function") {
    window.RationAndroid.printPage();
    return;
  }
  window.print();
};
$("exportCsv").onclick = () => {
  const rows = reportRows(),
    st = activeStoreObj(),
    head = [
      "Store",
      "Date & Time",
      "Type",
      "Item",
      "Party",
      "Quantity",
      "Unit",
      "Rate",
      "Total",
      "Reference",
    ];
  const data = [
    head,
    ...rows.map((t) => [
      st.name,
      t.date,
      t.type,
      t.itemName,
      t.party,
      t.qty,
      t.unit,
      t.rate,
      t.total,
      t.ref,
    ]),
  ];
  const csv =
    "\ufeff" +
    data
      .map((r) =>
        r.map((v) => '"' + String(v ?? "").replace(/"/g, '""') + '"').join(","),
      )
      .join("\r\n");
  download(
    new Blob([csv], { type: "text/csv;charset=utf-8;" }),
    `${st.id}-ration-report.csv`,
  );
  toast(`CSV exported for ${st.name}.`);
};
function download(blob, name) {
  if (NATIVE_APP) {
    // Android: open the system "Save as" picker via the native bridge.
    blob
      .text()
      .then((text) =>
        window.RationAndroid.exportText(
          name,
          blob.type || "application/octet-stream",
          text,
        ),
      )
      .catch(() => toast("Could not export the file."));
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
$("backupBtn").onclick = () => {
  if (backendOnline) {
    const a = document.createElement("a");
    a.href = "/api/backup";
    a.download = "ration-shops-backup.json";
    a.click();
    toast("Downloading backup from SQLite database.");
  } else
    download(
      new Blob([JSON.stringify(appData, null, 2)], {
        type: "application/json",
      }),
      "ration-shops-backup.json",
    );
};
$("restoreFile").onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d && d.stores && typeof d.stores === "object") {
      if (
        !confirm("Import multi-store backup and replace data for all 5 stores?")
      )
        return;
      STORES.forEach((s) => {
        if (
          d.stores[s.id] &&
          Array.isArray(d.stores[s.id].items) &&
          Array.isArray(d.stores[s.id].transactions)
        ) {
          appData.stores[s.id] = d.stores[s.id];
          if (!appData.stores[s.id].month)
            appData.stores[s.id].month = curMonth();
          if (!Array.isArray(appData.stores[s.id].closedMonths))
            appData.stores[s.id].closedMonths = [];
        } else ensureStoreItems(appData.stores[s.id]);
      });
      if (STORES.some((s) => s.id === d.activeStore))
        appData.activeStore = d.activeStore;
      db = appData.stores[appData.activeStore];
      save();
      toast("All stores backup restored.");
    } else if (Array.isArray(d.items) && Array.isArray(d.transactions)) {
      if (!confirm(`Import single-store backup into ${activeStoreObj().name}?`))
        return;
      d.month = d.month || curMonth();
      d.closedMonths = Array.isArray(d.closedMonths) ? d.closedMonths : [];
      appData.stores[appData.activeStore] = d;
      db = appData.stores[appData.activeStore];
      save();
      toast(`Backup restored into ${activeStoreObj().name}.`);
    } else throw Error();
  } catch {
    toast("Invalid backup file.");
  }
  e.target.value = "";
};
// Handles the Android hardware/gesture back button:
// close an open dialog first, then return to the dashboard, otherwise exit the app.
window.rationHandleBack = function () {
  const openModal = Array.from(
    document.querySelectorAll(".modal-backdrop:not(.hidden)"),
  ).pop();
  if (openModal) {
    openModal.classList.add("hidden");
    return true;
  }
  const activeView = document.querySelector(".view.active");
  if (activeView && activeView.id !== "dashboard") {
    show("dashboard");
    return true;
  }
  return false;
};
setInterval(
  () => ($("liveClock").textContent = new Date().toLocaleString()),
  1000,
);
render();
initBackend();
