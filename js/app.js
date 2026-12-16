/* UI wiring: tabs, CRUD tables, modals, quotation/invoice two-step flow, payments. */

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

/* Set once runLoginGate() resolves (see the bottom of this file); { username, isAdmin, isViewer, isModernTheme }. */
let currentUser = null;

/* Cached copy of currentUser.isModernTheme, set once at login alongside the other
   session-wide flags below — the single source of truth every modern-theme-only
   code path in this file reads, instead of re-deriving it from currentUser or the
   body class each time. Never re-evaluated mid-session, same as is_admin/is_viewer. */
let isModernThemeActive = false;

/* Which company's 360 page (modern theme only) is currently open, or null.
   #tab-companyDetail is deliberately not registered with activateTab()'s
   dispatch/tabGroups/Tab Layout — it's a record drilldown, reached only by
   clicking a company tile/row, not a 7th configurable nav tab. */
let openCompanyDetailId = null;
let companyDetailReturnTab = 'companies';

/* Called as the first line of every handler that mutates business data — the real
   enforcement for the view-only role (js/storage.js's writeList/writeObject throwing
   is only a backstop for anything that forgets this guard). */
function blockIfViewer() {
  if (currentUser && currentUser.isViewer) { toast('View-only account — changes are disabled'); return true; }
  return false;
}

/* Called as the second check (after blockIfViewer()) in every delete-like
   handler — regular non-admin Users keep full add/edit access, only Delete
   (and the equivalent "Clear All Data") is admin-only. js/storage.js's
   assertCanDelete() is only a backstop for anything that forgets this guard. */
function blockDeleteIfNotAdmin() {
  if (!currentUser || !currentUser.isAdmin) { toast('Only admins can delete records'); return true; }
  return false;
}

function canDelete() {
  return !!(currentUser && currentUser.isAdmin);
}

function todayISO() {
  // Not new Date().toISOString().slice(0,10) — that converts to UTC first, which
  // can show yesterday's or tomorrow's date depending on the local timezone
  // offset at the moment of the call. formatDateISO() formats local components.
  return formatDateISO(new Date());
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2600);
}

/* Most mutating handlers call Store.saveX()/deleteX() with no try/catch, so a
   thrown error (the viewer/delete-restriction backstops in storage.js, or an
   edge case in a guard like ensureEditingRecordExists) surfaces as a silent,
   uncaught exception instead of a toast. Wrap a handler's function at its
   addEventListener(...) call site with this instead of restructuring each
   handler's body individually. */
function withErrorToast(fn) {
  return function (...args) {
    try {
      const result = fn.apply(this, args);
      if (result && typeof result.catch === 'function') {
        result.catch((e) => toast('Something went wrong: ' + (e.message || e)));
      }
      return result;
    } catch (e) {
      toast('Something went wrong: ' + (e.message || e));
    }
  };
}

function openModal(id) {
  const modal = $('#' + id);
  modal.classList.add('open');
  setTimeout(() => {
    const field = $$('input:not([type="hidden"]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), select:not([disabled])', modal)
      .find(el => el.offsetParent !== null);
    if (field) field.focus();
  }, 0);
}
function closeModal(id) { $('#' + id).classList.remove('open'); }

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const openOverlay = document.querySelector('.modal-overlay.open');
  if (openOverlay) openOverlay.classList.remove('open');
});

document.addEventListener('click', (e) => {
  if (e.target.matches('[data-close]')) {
    closeModal(e.target.getAttribute('data-close'));
  }
  if (e.target.classList.contains('modal-overlay')) {
    e.target.classList.remove('open');
  }
});

/* ---------------- Tabs (two-level: primary + Sales/Financials sub-navs) ---------------- */
const tabGroups = { sales: ['quotations', 'invoices', 'payments', 'serviceReports', 'amcQuotations', 'complexQuotations'], financials: ['summary', 'pnl', 'gst'], charts: ['companySalesChart', 'productSalesChart', 'pendingPaymentsChart', 'purchaseCompanyChart', 'expenseCategoryChart', 'reports'] };
const lastSubTab = { sales: 'quotations', financials: 'summary', charts: 'companySalesChart' };

/* Admin-configurable tab layout (Settings > Tab Layout) — which of the 6
   primary nav tabs are visible/in what order. Error Logs is deliberately
   excluded: it keeps its own existing hardcoded admin-only visibility
   (see activateTab() below) and is always pinned last in the nav. */
const PRIMARY_NAV_DEFAULT_ORDER = ['financials', 'sales', 'purchases', 'products', 'companies', 'charts'];
const PRIMARY_NAV_LABELS = { financials: 'Financials', sales: 'Sales', purchases: 'Purchase', products: 'Products', companies: 'Company', charts: 'Charts/Reports' };

function normalizeTabOrder(savedOrder) {
  const valid = (savedOrder || []).filter((id) => PRIMARY_NAV_DEFAULT_ORDER.includes(id));
  const missing = PRIMARY_NAV_DEFAULT_ORDER.filter((id) => !valid.includes(id));
  return [...valid, ...missing]; // forward-compat: a future new tab not yet in a saved config just appends at the end
}

function primaryNavButtonEl(id) {
  return $(`.tabs-primary .tab-btn[data-group="${id}"]`) || $(`.tabs-primary .tab-btn[data-tab="${id}"]`);
}

/* Reorders the actual primary-nav <button> DOM elements and applies hide state.
   Reorder applies to everyone (including admins); hide only applies to
   non-admins — admins always see every tab so they can never lock themselves
   out of Settings. */
function applyTabLayout() {
  const layout = Store.getTabLayout();
  const order = normalizeTabOrder(layout.order);
  const nav = $('.tabs-primary');
  order.forEach((id) => { const btn = primaryNavButtonEl(id); if (btn) nav.appendChild(btn); });
  const errBtn = $('#navErrorLogs');
  if (errBtn) nav.appendChild(errBtn); // always pinned last, unaffected by config
  const hidden = (currentUser && currentUser.isAdmin) ? [] : (layout.hidden || []);
  order.forEach((id) => {
    const btn = primaryNavButtonEl(id);
    if (btn) btn.style.display = hidden.includes(id) ? 'none' : '';
  });
}

/* First-load landing tab: the hardcoded 'summary' default breaks if Financials
   is hidden for the current (non-admin) user, so pick the first visible tab instead. */
function getDefaultLandingTabId() {
  const layout = Store.getTabLayout();
  const hidden = (currentUser && currentUser.isAdmin) ? [] : (layout.hidden || []);
  const order = normalizeTabOrder(layout.order);
  const firstVisible = order.find((id) => !hidden.includes(id)) || 'financials';
  return tabGroups[firstVisible] ? lastSubTab[firstVisible] : firstVisible;
}

/* Always-fresh-on-tab-selection fetching (Supabase backend only —
   Store.refreshSupabaseKeys no-ops instantly for the file backend, so this
   list is harmless there too; it just means these tabs now also refresh on
   every click, not only at init() and after their own CRUD actions). Every
   tab here always refetches fresh from Supabase on every selection — there is
   no caching/skip-if-loaded — so cross-session changes (e.g. a company added
   or renamed in another session) show up on the very next visit to any tab
   that reads it, not just the Company tab itself. See "Always-fresh data on
   tab selection" in CLAUDE.md. */
const TAB_LAZY_KEYS = {
  products: [STORAGE_KEYS.products],
  /* Modern theme's company tiles (renderCompanyTiles()) show live Outstanding
     and Purchase Outstanding stat chips, sourced from computeCompanyOutstanding()
     (invoices) and computeCompanyPurchaseOutstanding() (purchases) respectively
     — both keys are included here so visiting Companies always refreshes the
     data those chips depend on, not just companies themselves. Classic theme
     doesn't render tiles at all, so this is a no-op cost there. */
  companies: [STORAGE_KEYS.companies, STORAGE_KEYS.invoices, STORAGE_KEYS.purchases],
  quotations: [STORAGE_KEYS.quotations, STORAGE_KEYS.companies],
  amcQuotations: [STORAGE_KEYS.quotations, STORAGE_KEYS.companies],
  complexQuotations: [STORAGE_KEYS.quotations, STORAGE_KEYS.companies],
  invoices: [STORAGE_KEYS.invoices, STORAGE_KEYS.companies],
  payments: [STORAGE_KEYS.invoices, STORAGE_KEYS.companies],
  serviceReports: [STORAGE_KEYS.serviceReports, STORAGE_KEYS.companies],
  /* "Cash / Manual Expenses" is a second section inside the same #tab-purchases
     panel (see index.html), not a separate nav-activated tab — there is no
     data-tab="expenses" button anywhere, so an 'expenses' key here would never
     actually be requested via activateTab(). Expenses is folded into the
     purchases entry instead, so opening/returning to the Purchase tab refreshes
     both sections' data together. */
  purchases: [STORAGE_KEYS.purchases, STORAGE_KEYS.companies, STORAGE_KEYS.expenses, STORAGE_KEYS.invoices, STORAGE_KEYS.products],
  summary: [STORAGE_KEYS.invoices, STORAGE_KEYS.companies],
  pnl: [STORAGE_KEYS.invoices, STORAGE_KEYS.purchases, STORAGE_KEYS.expenses],
  gst: [STORAGE_KEYS.invoices, STORAGE_KEYS.purchases],
  companySalesChart: [STORAGE_KEYS.invoices, STORAGE_KEYS.companies],
  productSalesChart: [STORAGE_KEYS.invoices],
  pendingPaymentsChart: [STORAGE_KEYS.invoices, STORAGE_KEYS.companies],
  purchaseCompanyChart: [STORAGE_KEYS.purchases, STORAGE_KEYS.companies],
  reports: [STORAGE_KEYS.invoices, STORAGE_KEYS.purchases, STORAGE_KEYS.companies],
  expenseCategoryChart: [STORAGE_KEYS.expenses],
};

/* Where to show a Loading…/error placeholder while a refetch is in flight —
   only for tabs whose render target is a simple table body or accordion div.
   summary/pnl/gst/charts render straight into their own stat-card/canvas
   layout once the gate resolves; a fetch failure there still surfaces via the
   catch below's toast, it just doesn't get an in-panel placeholder first —
   the data fetched is equally fresh either way, this is cosmetic only. */
const TAB_LOADING_TARGET = {
  products: { selector: '#productsTbody', colspan: 8 },
  companies: { selector: '#companiesTbody', colspan: 6 },
  quotations: { selector: '#quotationsTbody', colspan: 4 },
  amcQuotations: { selector: '#amcQuotationsTbody', colspan: 4 },
  complexQuotations: { selector: '#complexQuotationsTbody', colspan: 4 },
  invoices: { selector: '#invoicesTbody', colspan: 9 },
  serviceReports: { selector: '#serviceReportsTbody', colspan: 5 },
  purchases: { selector: '#purchasesTbody', colspan: 9 },
  payments: { selector: '#paymentsByCompany' },
};

function showTabLoading(tabId, text) {
  const target = TAB_LOADING_TARGET[tabId];
  if (!target) return;
  const el = $(target.selector);
  if (!el) return;
  el.innerHTML = target.colspan
    ? `<tr class="empty-row"><td colspan="${target.colspan}">${escapeHtml(text)}</td></tr>`
    : `<div style="text-align:center;color:var(--text-muted);padding:30px;">${escapeHtml(text)}</div>`;
}

let currentTabId = null;

function groupForTab(tabId) {
  return Object.keys(tabGroups).find(g => tabGroups[g].includes(tabId)) || null;
}

async function activateTab(tabId) {
  if (tabId === 'errorLogs' && (!currentUser || !currentUser.isAdmin)) {
    toast('Admins only');
    return;
  }
  currentTabId = tabId;
  $$('.tab-panel').forEach(p => p.classList.remove('active'));
  $('#tab-' + tabId).classList.add('active');
  const lazyKeys = TAB_LAZY_KEYS[tabId];
  if (lazyKeys) {
    showTabLoading(tabId, 'Loading…');
    try {
      await Store.refreshSupabaseKeys(lazyKeys);
    } catch (e) {
      showTabLoading(tabId, 'Could not load data: ' + (e.message || e));
      toast('Could not load data: ' + (e.message || e));
      return;
    }
  }
  if (tabId === 'products') renderProducts();
  if (tabId === 'companies') renderCompanies();
  if (tabId === 'quotations') renderQuotations();
  if (tabId === 'amcQuotations') renderAmcQuotations();
  if (tabId === 'complexQuotations') renderComplexQuotations();
  if (tabId === 'invoices') renderInvoices();
  if (tabId === 'payments') renderPayments();
  if (tabId === 'serviceReports') renderServiceReports();
  if (tabId === 'purchases') { renderPurchases(); renderExpenses(); renderMissingPurchaseEntries(); renderMissingInvoiceEntries(); }
  if (tabId === 'summary') renderSummary();
  if (tabId === 'pnl') { renderProfitLoss(); renderSummarySales(); }
  if (tabId === 'gst') renderGstPayment();
  if (tabId === 'companySalesChart') renderCompanySalesChart();
  if (tabId === 'productSalesChart') renderProductSalesChart();
  if (tabId === 'pendingPaymentsChart') renderPendingPaymentsChart();
  if (tabId === 'purchaseCompanyChart') renderPurchaseCompanyChart();
  if (tabId === 'expenseCategoryChart') renderExpenseCategoryChart();
  if (tabId === 'reports') { renderSalesByCompany(); renderPurchasesByCompany(); }
  if (tabId === 'errorLogs') renderErrorLogs();
}

function setPrimaryActive(tabIdOrGroup) {
  $$('.tabs-primary .tab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tabIdOrGroup || b.dataset.group === tabIdOrGroup);
  });
}

function showSubnav(group) {
  $$('.tabs-sub').forEach(nav => nav.style.display = 'none');
  $$('.tabs-sub .tab-btn').forEach(b => b.classList.remove('active'));
  if (group) {
    const nav = $('#subnav-' + group);
    nav.style.display = 'flex';
    const activeSubId = lastSubTab[group];
    const activeBtn = nav.querySelector(`[data-tab="${activeSubId}"]`);
    if (activeBtn) activeBtn.classList.add('active');
  }
}

/* Modern-theme mobile nav: a group's sub-tabs pop over the rest of the list
   as a floating card instead of reflowing it, confirmed against a working
   mockup (mcp__visualize) before building this — see CLAUDE.md's "Modern
   Theme" section. .tabs-sub never moves in the DOM (index.html's
   .tabs-primary/.tabs-sub are plain siblings, not nested); position:fixed
   plus coordinates computed from the tapped button's own position achieves
   the same visual adjacency without reparenting. */
function isMobileModernNav() {
  return isModernThemeActive && window.matchMedia('(max-width: 720px)').matches;
}

/* Opens below the tapped button by default; flips above it when there's not
   enough room below (e.g. a group near the bottom of the list); clamps with
   internal scroll as a last resort if it doesn't fit either way. The final
   clamp below is a second, independent safety net on top of that: it caps
   top/bottom against the actual viewport regardless of which branch ran,
   so even a button sitting right at (or, on a very short/landscape
   viewport, just past) the visible edge can never produce a popover that
   renders partially or fully off-screen. */
function positionPopover(btn, nav) {
  nav.style.maxHeight = 'none';
  const popH = nav.scrollHeight;
  const btnR = btn.getBoundingClientRect();
  const gap = 6, margin = 10;
  const viewportH = window.innerHeight;
  const spaceBelow = viewportH - btnR.bottom - margin;
  const spaceAbove = btnR.top - margin;
  let top, maxH = null;
  if (popH <= spaceBelow - gap) {
    top = btnR.bottom + gap;
  } else if (popH <= spaceAbove - gap) {
    top = btnR.top - popH - gap;
  } else if (spaceBelow >= spaceAbove) {
    top = btnR.bottom + gap;
    maxH = Math.max(spaceBelow - gap, 80);
  } else {
    maxH = Math.max(spaceAbove - gap, 80);
    top = btnR.top - maxH - gap;
  }
  const renderedH = maxH || popH;
  top = Math.max(margin, Math.min(top, viewportH - margin - renderedH));
  nav.style.top = top + 'px';
  nav.style.maxHeight = maxH ? maxH + 'px' : '';
}

function setGroupExpanded(group) {
  $$('.tabs-primary .tab-btn[data-group]').forEach(b => b.classList.remove('expanded'));
  $$('.tabs-sub').forEach(n => n.classList.remove('popover-open'));
  $('#mobileNavScrim').classList.remove('open');
  if (!group) return;
  const btn = $(`.tabs-primary .tab-btn[data-group="${group}"]`);
  const nav = $('#subnav-' + group);
  if (!btn || !nav) return;
  btn.classList.add('expanded');
  if (isMobileModernNav()) {
    positionPopover(btn, nav);
    nav.classList.add('popover-open');
    $('#mobileNavScrim').classList.add('open');
  }
}

$$('.tabs-primary .tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (btn.dataset.group) {
      const group = btn.dataset.group;
      const wasExpanded = btn.classList.contains('expanded');
      setPrimaryActive(group);
      showSubnav(group);
      activateTab(lastSubTab[group]);
      if (isMobileModernNav()) setGroupExpanded(wasExpanded ? null : group);
    } else {
      setPrimaryActive(btn.dataset.tab);
      showSubnav(null);
      activateTab(btn.dataset.tab);
      if (isMobileModernNav()) setGroupExpanded(null);
    }
  });
});

$$('.tabs-sub .tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const group = groupForTab(btn.dataset.tab);
    lastSubTab[group] = btn.dataset.tab;
    $$('.tabs-sub .tab-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activateTab(btn.dataset.tab);
  });
});

function fmt(n) {
  return (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}
function defaultQuotationAmount(it) {
  const required = Number(it.requiredQty) || 0;
  const qty = Number(it.qty) || 0;
  const rate = Number(it.rate) || 0;
  return round2((required > 0 ? required : qty) * rate);
}
function fmtDateShort(iso) {
  if (!iso) return '';
  return parseLocalDate(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
/** Formats a Date's LOCAL calendar components as "YYYY-MM-DD" — deliberately not
 *  .toISOString() (which converts to UTC and can shift the date by a day). */
function formatDateISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(iso, days) {
  const d = parseLocalDate(iso);
  d.setDate(d.getDate() + (Number(days) || 0));
  return formatDateISO(d);
}
/** Every real (non-Proforma) invoice — Proforma Invoices carry no GST liability and are excluded from all financial reporting/aggregates (Sales, GST Payment, Profit & Loss, Payments, Outstanding, Charts, Excel exports). */
function realInvoices() {
  return Store.getInvoices().filter(inv => !inv.isProforma);
}

function invoiceBalance(inv) {
  const received = inv.payment && inv.payment.received ? Number(inv.payment.amountReceived) || 0 : 0;
  const tdsSettled = inv.payment && inv.payment.received && inv.payment.shortfallType === 'tds' ? Number(inv.payment.shortfallAmount) || 0 : 0;
  return (Number(inv.total) || 0) - received - tdsSettled;
}
function expectedPaymentDate(inv) {
  if (invoiceBalance(inv) <= 0.009) return '-';
  const company = Store.getCompanies().find(c => c.id === inv.companyId);
  if (!company) return '-';
  return fmtDateShort(addDays(inv.date, company.paymentTermsDays));
}
function companyName(id) {
  const c = Store.getCompanies().find(c => c.id === id);
  return c ? c.name : '(unknown)';
}

/* Reprinting an already-saved quotation/invoice should show the company/business
   details as they were at save time (billToSnapshot/profileSnapshot, set in
   buildDocDataFromDraft), not whatever they've since been edited to — otherwise
   correcting a customer's GSTIN or your own bank details today silently rewrites
   what a reprint of an old, already-filed document shows. Records saved before
   this existed have no snapshot, so they fall back to a live lookup exactly as
   before (no change for existing data), and a snapshot is merged over — not
   instead of — the live company so a deleted company still shows its saved name/
   address/GSTIN rather than going blank. */
function resolveBillToCompany(doc) {
  const live = Store.getCompanies().find(c => c.id === doc.companyId);
  return doc.billToSnapshot ? Object.assign({}, live, doc.billToSnapshot) : live;
}

function resolveDocProfile(doc) {
  const live = Store.getProfile();
  return doc.profileSnapshot ? Object.assign({}, live, doc.profileSnapshot) : live;
}

/* Shared "Send Email" action for Invoice/Quotation/Service Report Download-PDF
   siblings. `kind` matches the existing kind vocabulary ('invoice'|'quotation'|
   'serviceReport'); `doc` is the already-built jsPDF instance (identical to what
   the sibling Download PDF button would call .save() on); `filename` is the
   exact string that sibling already passes to doc.save(filename). Feature-detects
   file-capable Web Share (never UA-sniffed) and, when available, hands the PDF as
   a real File to the OS share sheet with the fixed Subject/Body as title/text.
   Otherwise falls back to the existing download + a mailto compose window with
   the recipient left blank. A cancelled share (AbortError) is a normal outcome,
   not a failure. */
function sendDocumentEmail(kind, filename, doc) {
  const templates = Store.getEmailTemplates();
  if (!templates.enabled) return; // backstop — buttons are hidden when disabled, this just guards a stray call
  const tpl = templates[kind] || { subject: '', body: '' };
  const subject = tpl.subject || '';
  const body = tpl.body || '';

  function fallbackDownloadAndMailto() {
    doc.save(filename);
    const a = document.createElement('a');
    a.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  let file;
  try {
    file = new File([doc.output('blob')], filename, { type: 'application/pdf' });
  } catch (e) {
    fallbackDownloadAndMailto();
    return;
  }

  if (navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
    return navigator.share({ files: [file], title: subject, text: body }).catch((e) => {
      if (e && e.name === 'AbortError') return; // user cancelled the share sheet — not a failure
      fallbackDownloadAndMailto();
    });
  }
  fallbackDownloadAndMailto();
}

/* Narrows the window for two users generating the same auto-numbered document at
   nearly the same time: re-fetches the freshest copy of the relevant records right
   before a brand-new document is actually saved (a no-op on the local-file backend,
   which has no external source to refresh from — Store.refreshSupabaseKeys() already
   no-ops there) and, only if the number about to be saved has genuinely already been
   taken by something saved in the meantime, swaps in a freshly-recomputed one and
   lets the user know. Never touches a manually-typed number that doesn't actually
   collide. Only ever called for a brand-new document — an edit-save must never
   renumber an already-issued document. */
async function guardAgainstNumberCollision(lazyKeys, currentNo, existingNumbers, recomputeNextNo, fieldLabel) {
  try {
    await Store.refreshSupabaseKeys(lazyKeys);
  } catch (e) {
    return currentNo; // couldn't refresh — proceed with what's already shown rather than blocking the save
  }
  if (!existingNumbers().includes(currentNo)) return currentNo;
  const freshNo = recomputeNextNo();
  toast(`${fieldLabel} "${currentNo}" was just taken by another save — renumbered to ${freshNo}.`);
  return freshNo;
}

/* Called as the first check (after blockIfViewer()) in the Quotation/Invoice/
   Purchase Confirm/Save handlers, before any further work. If another session
   deletes the record being edited between the modal opening and Confirm being
   clicked, code further down the handler (e.g. getQuotationNoForDraft(), or
   looking up the existing invoice's payment sub-object) would otherwise throw
   an uncaught TypeError with no user-facing message. A brand-new document
   (falsy existingId) always passes — there's nothing to check yet. */
function ensureEditingRecordExists(kind, existingId, list) {
  if (!existingId) return true;
  if (list.some(r => r.id === existingId)) return true;
  toast('This record was deleted in another session — please close this and check the list.');
  return false;
}

/* A company with any existing Quotation (AMC included — same array), Invoice,
   Purchase, or Service Report can't be deleted outright: doing so used to make
   that company's entire outstanding-balance/payment history silently vanish
   from Payments/Summary/Reports, since those views are built by iterating
   companies first and dropping any with zero matches. Deleting the company is
   still offered when none of these exist; otherwise the delete handler offers
   marking it Inactive instead (see the isActive flag below). */
function companyHasLinkedRecords(companyId) {
  return Store.getQuotations().some(q => q.companyId === companyId)
      || Store.getInvoices().some(i => i.companyId === companyId)
      || Store.getPurchases().some(p => p.companyId === companyId)
      || Store.getServiceReports().some(r => r.companyId === companyId);
}

/* =====================================================================
   Generic sortable table headers (click a <th data-sort-key> to sort)
   and filter state for the Products / Company / Purchase tab tables.
===================================================================== */
const sortState = {};
const SORT_RENDER_FNS = {};

/* Default sort (before any user click) for the 4 document-number lists —
   newest number first, rather than the createdAt-desc fallback every other
   table without a sortState entry uses. */
sortState.quotations = { key: 'quotationNo', dir: 'desc', type: 'text' };
sortState.amcQuotations = { key: 'quotationNo', dir: 'desc', type: 'text' };
sortState.complexQuotations = { key: 'quotationNo', dir: 'desc', type: 'text' };
sortState.invoices = { key: 'invoiceNo', dir: 'desc', type: 'text' };
sortState.purchases = { key: 'purchaseNo', dir: 'desc', type: 'text' };
sortState.serviceReports = { key: 'reportNo', dir: 'desc', type: 'text' };

function sortRows(rows, tableKey) {
  const st = sortState[tableKey];
  if (!st) return rows;
  const { key, dir, type } = st;
  const sorted = rows.slice().sort((a, b) => {
    let av = a[key], bv = b[key];
    if (type === 'number') {
      av = Number(av) || 0; bv = Number(bv) || 0;
    } else if (type === 'date') {
      av = av ? new Date(av).getTime() : 0; bv = bv ? new Date(bv).getTime() : 0;
    } else {
      av = (av === undefined || av === null) ? '' : String(av).toLowerCase();
      bv = (bv === undefined || bv === null) ? '' : String(bv).toLowerCase();
    }
    if (av < bv) return -1;
    if (av > bv) return 1;
    return 0;
  });
  return dir === 'desc' ? sorted.reverse() : sorted;
}

function updateSortIndicators(tableKey) {
  const st = sortState[tableKey];
  $$(`th[data-sort-table="${tableKey}"]`).forEach(th => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (st && th.getAttribute('data-sort-key') === st.key) {
      th.classList.add(st.dir === 'asc' ? 'sort-asc' : 'sort-desc');
    }
  });
}

document.addEventListener('click', (e) => {
  const th = e.target.closest && e.target.closest('th[data-sort-key]');
  if (!th) return;
  const tableKey = th.getAttribute('data-sort-table');
  const key = th.getAttribute('data-sort-key');
  const type = th.getAttribute('data-sort-type') || 'text';
  const current = sortState[tableKey];
  const dir = (current && current.key === key && current.dir === 'asc') ? 'desc' : 'asc';
  sortState[tableKey] = { key, dir, type };
  const st = paginationState[tableKey];
  if (st) { if (st.pages) st.pages = {}; else st.page = 1; }
  const renderFn = SORT_RENDER_FNS[tableKey];
  if (renderFn) renderFn();
});

/* =====================================================================
   Generic pagination (click a table's Prev/Next or change its page-size
   dropdown). Mirrors the sort mechanism above: one shared paginationState
   object + a paginate helper + a bar-renderer, reusing SORT_RENDER_FNS to
   know which render function to re-invoke after a page/page-size change —
   every table with pagination already has a sort registry entry there.
   Flat tables:      paginationState[tableKey] = { page, pageSize }
   Accordion tables:  paginationState[tableKey] = { pageSize, pages: { [companyId]: page } }
===================================================================== */
const DEFAULT_PAGE_SIZE = 10;
const paginationState = {};

function paginateRows(rows, tableKey, subKey) {
  let st = paginationState[tableKey];
  if (!st) st = paginationState[tableKey] = (subKey !== undefined) ? { pageSize: DEFAULT_PAGE_SIZE, pages: {} } : { page: 1, pageSize: DEFAULT_PAGE_SIZE };
  const pageSize = st.pageSize;
  const rawPage = (subKey !== undefined) ? (st.pages[subKey] || 1) : st.page;
  const totalCount = rows.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const page = Math.min(Math.max(1, rawPage), totalPages);
  if (subKey !== undefined) st.pages[subKey] = page; else st.page = page;
  const start = (page - 1) * pageSize;
  return { pageRows: rows.slice(start, start + pageSize), page, totalPages, totalCount, pageSize, start };
}

function renderPaginationBar(tableKey, meta, subKey) {
  if (meta.totalCount === 0) return '';
  const end = Math.min(meta.start + meta.pageSize, meta.totalCount);
  const subAttr = subKey !== undefined ? ` data-page-sub="${escapeHtml(subKey)}"` : '';
  return `
    <div class="table-pagination">
      <span class="pagination-info">Showing ${meta.start + 1}–${end} of ${meta.totalCount}</span>
      <div class="pagination-controls">
        <select class="pagination-size" data-page-size-table="${tableKey}"${subAttr}>
          ${[10, 20, 50, 100].map(n => `<option value="${n}" ${n === meta.pageSize ? 'selected' : ''}>${n} / page</option>`).join('')}
        </select>
        <button type="button" class="btn-icon" data-page-prev="${tableKey}"${subAttr} ${meta.page <= 1 ? 'disabled' : ''}>&#8249;</button>
        <span class="pagination-page">Page ${meta.page} of ${meta.totalPages}</span>
        <button type="button" class="btn-icon" data-page-next="${tableKey}"${subAttr} ${meta.page >= meta.totalPages ? 'disabled' : ''}>&#8250;</button>
      </div>
    </div>`;
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest && e.target.closest('[data-page-prev], [data-page-next]');
  if (!btn) return;
  const isPrev = btn.hasAttribute('data-page-prev');
  const tableKey = btn.getAttribute(isPrev ? 'data-page-prev' : 'data-page-next');
  const subKey = btn.getAttribute('data-page-sub');
  const st = paginationState[tableKey];
  if (!st) return;
  if (subKey !== null) st.pages[subKey] = (st.pages[subKey] || 1) + (isPrev ? -1 : 1);
  else st.page = (st.page || 1) + (isPrev ? -1 : 1);
  const renderFn = SORT_RENDER_FNS[tableKey];
  if (renderFn) renderFn();
});

document.addEventListener('change', (e) => {
  const sel = e.target.closest && e.target.closest('[data-page-size-table]');
  if (!sel) return;
  const tableKey = sel.getAttribute('data-page-size-table');
  const subKey = sel.getAttribute('data-page-sub');
  const st = paginationState[tableKey] || (paginationState[tableKey] = subKey !== null ? { pageSize: DEFAULT_PAGE_SIZE, pages: {} } : { page: 1, pageSize: DEFAULT_PAGE_SIZE });
  st.pageSize = Number(sel.value) || DEFAULT_PAGE_SIZE;
  if (subKey !== null) st.pages[subKey] = 1; else st.page = 1;
  const renderFn = SORT_RENDER_FNS[tableKey];
  if (renderFn) renderFn();
});

const filterState = {
  products: { search: '', unit: '', gst: '' },
  companies: { search: '', type: '' },
  purchases: { search: '', company: '', status: '' },
  expenses: { search: '', category: '' },
};

/* =====================================================================
   PRODUCTS
===================================================================== */
function applyProductsFilter(products) {
  const f = filterState.products;
  return products.filter(p => {
    if (f.search) {
      const hay = `${p.name} ${p.hsnCode} ${p.details || ''}`.toLowerCase();
      if (!hay.includes(f.search.toLowerCase())) return false;
    }
    if (f.unit && p.unit !== f.unit) return false;
    if (f.gst && String(p.gstPercent) !== f.gst) return false;
    return true;
  });
}

function populateProductsFilterOptions() {
  const unitSel = $('#productsFilterUnit');
  const currentUnit = unitSel.value;
  const units = Store.getUnits().map(u => u.name);
  unitSel.innerHTML = `<option value="">All Units</option>` + units.map(u => `<option value="${escapeHtml(u)}">${escapeHtml(u)}</option>`).join('');
  unitSel.value = currentUnit;
  const gstSel = $('#productsFilterGst');
  const currentGst = gstSel.value;
  const rates = Store.getGstRates().map(r => r.value).sort((a, b) => a - b);
  gstSel.innerHTML = `<option value="">All GST%</option>` + rates.map(r => `<option value="${r}">${r}%</option>`).join('');
  gstSel.value = currentGst;
}

function renderProducts() {
  const tbody = $('#productsTbody');
  const all = Store.getProducts();
  const products = sortRows(applyProductsFilter(all), 'products');
  if (!all.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="8">No products yet. Click "Add Product" to create one.</td></tr>`;
    $('#productsPagination').innerHTML = '';
  } else if (!products.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="8">No products match your filters.</td></tr>`;
    $('#productsPagination').innerHTML = '';
  } else {
    const pageMeta = paginateRows(products, 'products');
    tbody.innerHTML = pageMeta.pageRows.map(p => `
      <tr>
        <td>${escapeHtml(p.name)}</td>
        <td>${escapeHtml(p.hsnCode)}</td>
        <td>${escapeHtml(p.details || '')}</td>
        <td>${p.packingQty}</td>
        <td>${escapeHtml(p.unit)}</td>
        <td>${fmt(p.rate)}</td>
        <td>${p.gstPercent}%</td>
        <td><div class="actions-cell">
          <button class="btn btn-secondary btn-sm" data-edit-product="${p.id}">Edit</button>
          ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-product="${p.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
        </div></td>
      </tr>
    `).join('');
    $('#productsPagination').innerHTML = renderPaginationBar('products', pageMeta);
  }
  updateSortIndicators('products');
}

$('#productsFilterSearch').addEventListener('input', (e) => { filterState.products.search = e.target.value; if (paginationState.products) paginationState.products.page = 1; renderProducts(); });
$('#productsFilterUnit').addEventListener('change', (e) => { filterState.products.unit = e.target.value; if (paginationState.products) paginationState.products.page = 1; renderProducts(); });
$('#productsFilterGst').addEventListener('change', (e) => { filterState.products.gst = e.target.value; if (paginationState.products) paginationState.products.page = 1; renderProducts(); });
$('#productsFilterClear').addEventListener('click', () => {
  filterState.products = { search: '', unit: '', gst: '' };
  $('#productsFilterSearch').value = '';
  $('#productsFilterUnit').value = '';
  $('#productsFilterGst').value = '';
  if (paginationState.products) paginationState.products.page = 1;
  renderProducts();
});

function escapeHtml(s) {
  if (s === undefined || s === null) return '';
  return String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

/* Mirrors pdf.js's wrapAddressLines() for on-screen HTML: splits on real
   newlines into paragraphs (joined with <br> so line breaks the user actually
   typed are respected, instead of being silently collapsed by normal HTML
   whitespace handling), and within a paragraph, wraps each " | "-separated
   piece in a non-breaking span (.addr-chunk) so the browser's own line-wrap
   can only break BETWEEN pieces, never inside one — a label like "E-mail:"
   can never end up separated from its own value. A paragraph with no "|" is
   just escaped as plain text, unaffected. */
function formatAddressHtml(text) {
  return String(text || '').split(/\r?\n/).map((para) => {
    const chunks = para.split(/\s*\|\s*/).filter(Boolean);
    if (chunks.length <= 1) return escapeHtml(para);
    return chunks.map(c => `<span class="addr-chunk">${escapeHtml(c)}</span>`).join(' | ');
  }).join('<br>');
}

/* Validates a profile.nameColor value before it's injected into an inline
   style attribute — only a strict "#rrggbb" (exactly what <input type="color">
   itself always produces) passes through; anything else (blank, or a legacy
   profile saved before this field existed) falls back to black, matching the
   app's original hardcoded business-name color. */
function sanitizeHexColor(hex) {
  return /^#[0-9a-fA-F]{6}$/.test(hex || '') ? hex : '#000000';
}

function openProductModal(product) {
  $('#productModalTitle').textContent = product ? 'Edit Product' : 'Add Product';
  $('#productId').value = product ? product.id : '';
  $('#productName').value = product ? product.name : '';
  $('#productHsn').value = product ? product.hsnCode : '';
  $('#productDetails').value = product ? (product.details || '') : '';
  $('#productPackingQty').value = product ? product.packingQty : '';
  populateUnitOptions(product ? product.unit : undefined);
  $('#productRate').value = product ? product.rate : '';
  const defaultGstRate = Store.getGstRates().find(r => r.value === 18) || Store.getGstRates()[0];
  populateGstRateOptions($('#productGst'), product ? product.gstPercent : (defaultGstRate ? defaultGstRate.value : undefined));
  $('#productExcludePurchaseCheck').checked = product ? !!product.excludeFromPurchaseCheck : false;
  $('#productExcludeInvoiceCheck').checked = product ? !!product.excludeFromInvoiceCheck : false;
  openModal('productModal');
}

$('#btnAddProduct').addEventListener('click', () => openProductModal(null));

/* #productForm's Save button lives outside the <form> in .modal-footer, so it's
   not the form's submit control — without this, pressing Enter in a field
   triggers the browser's default (no-op action) form submission, reloading the
   whole page and bouncing back through the login gate (persistSession:false). */
$('#productForm').addEventListener('submit', (e) => { e.preventDefault(); $('#saveProductBtn').click(); });

$('#saveProductBtn').addEventListener('click', withErrorToast(() => {
  if (blockIfViewer()) return;
  const form = $('#productForm');
  if (!form.reportValidity()) return;
  const product = {
    id: $('#productId').value || undefined,
    name: $('#productName').value.trim(),
    hsnCode: $('#productHsn').value.trim(),
    details: $('#productDetails').value.trim(),
    packingQty: Number($('#productPackingQty').value),
    unit: $('#productUnit').value.trim(),
    rate: Number($('#productRate').value),
    gstPercent: Number($('#productGst').value),
    excludeFromPurchaseCheck: $('#productExcludePurchaseCheck').checked,
    excludeFromInvoiceCheck: $('#productExcludeInvoiceCheck').checked,
  };
  Store.saveProduct(product);
  closeModal('productModal');
  renderProducts();
  renderMissingPurchaseEntries();
  renderMissingInvoiceEntries();
  toast('Product saved');
}));

document.addEventListener('click', withErrorToast((e) => {
  const editId = e.target.getAttribute && e.target.getAttribute('data-edit-product');
  if (editId) openProductModal(Store.getProducts().find(p => p.id === editId));
  const delBtn = e.target.closest && e.target.closest('[data-delete-product]');
  const delId = delBtn ? delBtn.getAttribute('data-delete-product') : null;
  if (delId) {
    if (blockIfViewer()) return;
    if (blockDeleteIfNotAdmin()) return;
    if (confirm('Delete this product?')) { Store.deleteProduct(delId); renderProducts(); toast('Product deleted'); }
  }
}));

/* =====================================================================
   COMPANY (unified sales customers + purchase vendors)
===================================================================== */
function companyTypeBadges(c) {
  const badges = [];
  if (c.isSalesCompany) badges.push('<span class="badge badge-success">Sales</span>');
  if (c.isPurchaseCompany) badges.push('<span class="badge badge-warning">Purchase</span>');
  return badges.join(' ') || '<span class="badge badge-muted">None</span>';
}

function applyCompaniesFilter(companies) {
  const f = filterState.companies;
  return companies.filter(c => {
    if (f.search) {
      const hay = `${c.name} ${c.address || ''} ${c.gstin || ''}`.toLowerCase();
      if (!hay.includes(f.search.toLowerCase())) return false;
    }
    if (f.type === 'sales' && !c.isSalesCompany) return false;
    if (f.type === 'purchase' && !c.isPurchaseCompany) return false;
    if (f.type === 'both' && !(c.isSalesCompany && c.isPurchaseCompany)) return false;
    return true;
  });
}

function renderCompanies() {
  const tbody = $('#companiesTbody');
  const all = Store.getCompanies();
  const companies = sortRows(applyCompaniesFilter(all), 'companies');
  if (!all.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="6">No companies yet. Click "Add Company" to create one.</td></tr>`;
    $('#companiesPagination').innerHTML = '';
  } else if (!companies.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="6">No companies match your filters.</td></tr>`;
    $('#companiesPagination').innerHTML = '';
  } else {
    const pageMeta = paginateRows(companies, 'companies');
    tbody.innerHTML = pageMeta.pageRows.map(c => `
      <tr>
        <td>${escapeHtml(c.name)}</td>
        <td>${escapeHtml(c.address || '')}</td>
        <td>${escapeHtml(c.gstin || '')}</td>
        <td>Net ${Number(c.paymentTermsDays) || 0} days</td>
        <td>${companyTypeBadges(c)}${c.isActive === false ? ' <span class="badge badge-muted">Inactive</span>' : ''}</td>
        <td><div class="actions-cell">
          <button class="btn btn-secondary btn-sm" data-edit-company="${c.id}">Edit</button>
          ${c.isActive === false ? `<button class="btn btn-success btn-sm" data-activate-company="${c.id}">Activate</button>` : ''}
          ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-company="${c.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
        </div></td>
      </tr>
    `).join('');
    $('#companiesPagination').innerHTML = renderPaginationBar('companies', pageMeta);
  }
  updateSortIndicators('companies');
  if (isModernThemeActive) renderCompanyTiles(all.length ? sortRows(applyCompaniesFilter(all), 'companies') : []);
}

$('#companiesFilterSearch').addEventListener('input', (e) => { filterState.companies.search = e.target.value; if (paginationState.companies) paginationState.companies.page = 1; renderCompanies(); });
$('#companiesFilterType').addEventListener('change', (e) => { filterState.companies.type = e.target.value; if (paginationState.companies) paginationState.companies.page = 1; renderCompanies(); });
$('#companiesFilterClear').addEventListener('click', () => {
  filterState.companies = { search: '', type: '' };
  $('#companiesFilterSearch').value = '';
  $('#companiesFilterType').value = '';
  if (paginationState.companies) paginationState.companies.page = 1;
  renderCompanies();
});

function openCompanyModal(company) {
  $('#companyModalTitle').textContent = company ? 'Edit Company' : 'Add Company';
  $('#companyId').value = company ? company.id : '';
  $('#companyName').value = company ? company.name : '';
  $('#companyAddress').value = company ? (company.address || '') : '';
  $('#companyGstin').value = company ? (company.gstin || '') : '';
  $('#companyPaymentTerms').value = company ? (Number(company.paymentTermsDays) || 0) : 30;
  $('#companyIsSales').checked = company ? !!company.isSalesCompany : true;
  $('#companyIsPurchase').checked = company ? !!company.isPurchaseCompany : false;
  openModal('companyModal');
}

$('#btnAddCompany').addEventListener('click', () => openCompanyModal(null));

/* Same Enter-key/page-reload fix as #productForm above — see that comment. */
$('#companyForm').addEventListener('submit', (e) => { e.preventDefault(); $('#saveCompanyBtn').click(); });

$('#saveCompanyBtn').addEventListener('click', withErrorToast(() => {
  if (blockIfViewer()) return;
  const form = $('#companyForm');
  if (!form.reportValidity()) return;
  if (!$('#companyIsSales').checked && !$('#companyIsPurchase').checked) {
    toast('Select at least one company type: Sales or Purchase');
    return;
  }
  const company = {
    id: $('#companyId').value || undefined,
    name: $('#companyName').value.trim(),
    address: $('#companyAddress').value.trim(),
    gstin: $('#companyGstin').value.trim().toUpperCase(),
    paymentTermsDays: Number($('#companyPaymentTerms').value) || 0,
    isSalesCompany: $('#companyIsSales').checked,
    isPurchaseCompany: $('#companyIsPurchase').checked,
  };
  Store.saveCompany(company);
  closeModal('companyModal');
  renderCompanies();
  populateCompanyDropdowns();
  populatePurchasesFilterOptions();
  if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId);
  toast('Company saved');
}));

document.addEventListener('click', withErrorToast((e) => {
  const editId = e.target.getAttribute && e.target.getAttribute('data-edit-company');
  if (editId) openCompanyModal(Store.getCompanies().find(c => c.id === editId));
  const delBtn = e.target.closest && e.target.closest('[data-delete-company]');
  const delId = delBtn ? delBtn.getAttribute('data-delete-company') : null;
  if (delId) {
    if (blockIfViewer()) return;
    if (blockDeleteIfNotAdmin()) return;
    if (companyHasLinkedRecords(delId)) {
      if (confirm('This company has existing Quotations, Invoices, Purchases, or Service Reports and cannot be deleted. Mark it Inactive instead?')) {
        const c = Store.getCompanies().find(x => x.id === delId);
        Store.saveCompany(Object.assign({}, c, { isActive: false }));
        renderCompanies(); populateCompanyDropdowns(); populatePurchasesFilterOptions();
        if (openCompanyDetailId === delId) renderCompanyDetail(delId);
        toast('Company marked Inactive');
      }
      return;
    }
    if (confirm('Delete this company?')) {
      Store.deleteCompany(delId); renderCompanies(); populateCompanyDropdowns(); populatePurchasesFilterOptions();
      if (openCompanyDetailId === delId) { openCompanyDetailId = null; activateTab('companies'); }
      toast('Company deleted');
    }
  }
  const activateId = e.target.getAttribute && e.target.getAttribute('data-activate-company');
  if (activateId) {
    if (blockIfViewer()) return;
    const c = Store.getCompanies().find(x => x.id === activateId);
    Store.saveCompany(Object.assign({}, c, { isActive: true }));
    renderCompanies(); populateCompanyDropdowns(); populatePurchasesFilterOptions();
    if (openCompanyDetailId === activateId) renderCompanyDetail(activateId);
    toast('Company marked Active');
  }
}));

/* =====================================================================
   COMPANY TILES + COMPANY 360 (modern theme only)
===================================================================== */
function renderCompanyTiles(companies) {
  const grid = $('#companiesTileGrid');
  if (!companies.length) {
    grid.innerHTML = `<div class="card" style="padding:30px; text-align:center; color:var(--text-muted);">No companies match your filters.</div>`;
    return;
  }
  const outstandingByCompanyId = new Map(computeCompanyOutstanding().map(r => [r.company.id, r]));
  const purchaseOutstandingByCompanyId = new Map(computeCompanyPurchaseOutstanding().map(r => [r.company.id, r]));
  grid.innerHTML = companies.map(c => {
    const outstanding = outstandingByCompanyId.get(c.id);
    const purchaseOutstanding = purchaseOutstandingByCompanyId.get(c.id);
    return `
    <div class="card company-tile ${c.isActive === false ? 'inactive' : ''}" data-open-company="${c.id}">
      <div class="tile-top">
        <div class="avatar">${escapeHtml((c.name || '?').trim().slice(0, 2).toUpperCase())}</div>
        <div>
          <p class="tile-name">${escapeHtml(c.name)}</p>
          <div class="tile-addr">${escapeHtml(c.address || '')}</div>
        </div>
      </div>
      <div>${companyTypeBadges(c)}${c.isActive === false ? ' <span class="badge badge-muted">Inactive</span>' : ''}</div>
      <div class="tile-stats">
        ${c.isSalesCompany ? `
        <div class="stat-chip ${outstanding && outstanding.owed > 0.009 ? 'owed' : 'clear'}">
          <span class="num">${outstanding && outstanding.owed > 0.009 ? fmt(outstanding.owed) : (outstanding ? 'All paid' : '-')}</span>
          <span class="label">Outstanding</span>
        </div>` : ''}
        ${c.isPurchaseCompany ? `
        <div class="stat-chip ${purchaseOutstanding && purchaseOutstanding.owed > 0.009 ? 'owed' : 'clear'}">
          <span class="num">${purchaseOutstanding && purchaseOutstanding.owed > 0.009 ? fmt(purchaseOutstanding.owed) : (purchaseOutstanding ? 'All paid' : '-')}</span>
          <span class="label">Purchase Outstanding</span>
        </div>` : ''}
        <div class="stat-chip neutral"><span class="num">Net ${Number(c.paymentTermsDays) || 0}d</span><span class="label">Payment Terms</span></div>
      </div>
    </div>`;
  }).join('');
}

document.addEventListener('click', (e) => {
  const tile = e.target.closest && e.target.closest('[data-open-company]');
  if (tile) {
    companyDetailReturnTab = currentTabId === 'summary' ? 'summary' : 'companies';
    openCompanyDetail(tile.getAttribute('data-open-company'));
  }
});

async function openCompanyDetail(companyId) {
  openCompanyDetailId = companyId;
  $('#companyDetailBackBtn').innerHTML = companyDetailReturnTab === 'summary' ? '&larr; Back to Summary' : '&larr; Back to Companies';
  $$('.tab-panel').forEach(p => p.classList.remove('active'));
  $('#tab-companyDetail').classList.add('active');
  $('#companyDetailSections').innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:30px;">Loading…</div>';
  try {
    await Store.refreshSupabaseKeys([STORAGE_KEYS.invoices, STORAGE_KEYS.purchases, STORAGE_KEYS.quotations, STORAGE_KEYS.serviceReports]);
  } catch (e) {
    toast('Could not load data: ' + (e.message || e));
  }
  renderCompanyDetail(companyId);
}

$('#companyDetailBackBtn').addEventListener('click', () => { openCompanyDetailId = null; activateTab(companyDetailReturnTab); });

function companyHistorySectionHtml(title, rows, columns, emptyLabel) {
  if (!rows.length) {
    return `<div class="card" style="padding:18px; margin-bottom:16px;"><h3 style="margin-top:0;">${escapeHtml(title)}</h3><div style="color:var(--text-muted); padding:10px 0;">${escapeHtml(emptyLabel)}</div></div>`;
  }
  return `
    <div class="card" style="margin-bottom:16px;">
      <div class="panel-header" style="padding:16px 18px 0;"><h3 style="margin:0;">${escapeHtml(title)}</h3></div>
      <table>
        <thead><tr>${columns.map(col => `<th>${escapeHtml(col)}</th>`).join('')}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderCompanyDetail(companyId) {
  const c = Store.getCompanies().find(x => x.id === companyId);
  if (!c) { openCompanyDetailId = null; activateTab('companies'); return; }
  const outstanding = computeCompanyOutstanding().find(r => r.company.id === companyId);

  $('#companyDetailHero').innerHTML = `
    <div class="reveal-actions-row" style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:16px; margin-bottom:20px;">
      <div style="display:flex; gap:14px; align-items:flex-start;">
        <div class="avatar" style="width:52px; height:52px; font-size:18px;">${escapeHtml((c.name || '?').trim().slice(0, 2).toUpperCase())}</div>
        <div>
          <h2 style="margin:0 0 6px;">${escapeHtml(c.name)}</h2>
          <div style="color:var(--text-muted); font-size:13px; line-height:1.6;">
            ${escapeHtml(c.address || '')}${c.address && c.gstin ? '<br>' : ''}${c.gstin ? 'GSTIN: ' + escapeHtml(c.gstin) : ''}
          </div>
          <div style="margin-top:8px;">${companyTypeBadges(c)}${c.isActive === false ? ' <span class="badge badge-muted">Inactive</span>' : ''} <span class="badge badge-muted">Net ${Number(c.paymentTermsDays) || 0} days</span></div>
        </div>
      </div>
      <div class="actions-cell">
        <button class="btn btn-secondary btn-sm" data-edit-company="${c.id}">Edit</button>
        ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-company="${c.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
      </div>
    </div>`;

  const purchaseOutstanding = c.isPurchaseCompany ? computeCompanyPurchaseOutstanding().find(r => r.company.id === companyId) : null;
  const purchaseOwed = purchaseOutstanding ? purchaseOutstanding.owed : 0;

  $('#companyDetailStats').innerHTML = `
    ${c.isSalesCompany ? `
    <div class="stat-card ${outstanding && outstanding.owed > 0.009 ? 'negative' : ''}"><div class="label">Outstanding</div><div class="value">${outstanding ? fmt(outstanding.owed) : fmt(0)}</div></div>
    <div class="stat-card"><div class="label">Unpaid Invoices</div><div class="value">${outstanding ? outstanding.unpaidCount : 0}</div></div>
    ${outstanding && outstanding.expectedDate ? `<div class="stat-card"><div class="label">Expected Payment Date</div><div class="value" style="font-size:15px;">${fmtDateShort(outstanding.expectedDate)}</div></div>` : ''}` : ''}
    ${c.isPurchaseCompany ? `
    <div class="stat-card ${purchaseOwed > 0.009 ? 'negative' : ''}"><div class="label">Purchase Outstanding</div><div class="value">${fmt(purchaseOwed)}</div></div>
    <div class="stat-card"><div class="label">Unpaid Purchases</div><div class="value">${purchaseOutstanding ? purchaseOutstanding.unpaidCount : 0}</div></div>` : ''}
  `;

  $('#companyDetailCreateWrap').innerHTML = (c.isSalesCompany || c.isPurchaseCompany) ? `
    <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:flex-start;">
    <div class="settings-menu">
      <button class="btn btn-primary" id="companyCreateBtn" type="button">+ Create</button>
      <div class="settings-dropdown" id="companyCreateDropdown">
        ${c.isSalesCompany ? `
        <button type="button" data-create-doc="invoice">Invoice</button>
        <button type="button" data-create-doc="quotation">Quotation</button>
        <button type="button" data-create-doc="serviceReport">Service Report</button>
        <button type="button" data-create-doc="amcQuotation">AMC Quotation</button>
        <button type="button" data-create-doc="complexQuotation">Complex Quotation</button>` : ''}
        ${c.isPurchaseCompany ? `<button type="button" data-create-doc="purchase">Purchase</button>` : ''}
      </div>
    </div>
    ${c.isSalesCompany ? `<button class="btn btn-secondary" type="button" data-send-ledger="${c.id}">Send Ledger</button>` : ''}
    </div>` : '';

  const sections = [];
  if (c.isSalesCompany) {
    sections.push(companyHistorySectionHtml('Sales History',
      buildCompanyInvoiceRows(companyId).map(companyDetailInvoiceRow).join(''),
      ['Invoice No', 'Date', 'Subtotal', 'GST', 'Total', 'Pending', 'Status', 'Actions'], 'No invoices yet.'));
    sections.push(companyHistorySectionHtml('Quote History',
      Store.getQuotations().filter(q => q.companyId === companyId && !q.isAMC && !q.isComplex)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .map(q => `<tr><td>${escapeHtml(q.quotationNo)}</td><td>${fmtDateShort(q.date)}</td><td><div class="actions-cell">
          <button class="btn btn-secondary btn-sm" data-edit-quotation="${q.id}">Edit</button>
          <button class="btn btn-secondary btn-sm" data-duplicate-quotation="${q.id}">Duplicate</button>
          <button class="btn btn-secondary btn-sm" data-pdf-quotation="${q.id}">PDF</button>
          ${Store.getEmailTemplates().enabled ? `<button class="btn btn-secondary btn-sm" data-email-quotation="${q.id}">Email</button>` : ''}
          ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-quotation="${q.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
        </div></td></tr>`).join(''),
      ['Quotation No', 'Date', 'Actions'], 'No quotations yet.'));
    sections.push(companyHistorySectionHtml('AMC Quotation History',
      Store.getQuotations().filter(q => q.companyId === companyId && q.isAMC)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .map(q => `<tr><td>${escapeHtml(q.quotationNo)}</td><td>${fmtDateShort(q.date)}</td><td><div class="actions-cell">
          <button class="btn btn-secondary btn-sm" data-edit-amcQuotation="${q.id}">Edit</button>
          <button class="btn btn-secondary btn-sm" data-duplicate-amcQuotation="${q.id}">Duplicate</button>
          <button class="btn btn-secondary btn-sm" data-pdf-amcQuotation="${q.id}">PDF</button>
          ${Store.getEmailTemplates().enabled ? `<button class="btn btn-secondary btn-sm" data-email-amcQuotation="${q.id}">Email</button>` : ''}
          ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-amcQuotation="${q.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
        </div></td></tr>`).join(''),
      ['Quotation No', 'Date', 'Actions'], 'No AMC quotations yet.'));
    sections.push(companyHistorySectionHtml('Complex Quotation History',
      Store.getQuotations().filter(q => q.companyId === companyId && q.isComplex)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .map(q => `<tr><td>${escapeHtml(q.quotationNo)}</td><td>${fmtDateShort(q.date)}</td><td><div class="actions-cell">
          <button class="btn btn-secondary btn-sm" data-edit-complexQuotation="${q.id}">Edit</button>
          <button class="btn btn-secondary btn-sm" data-duplicate-complexQuotation="${q.id}">Duplicate</button>
          <button class="btn btn-secondary btn-sm" data-pdf-complexQuotation="${q.id}">PDF</button>
          ${Store.getEmailTemplates().enabled ? `<button class="btn btn-secondary btn-sm" data-email-complexQuotation="${q.id}">Email</button>` : ''}
          ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-complexQuotation="${q.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
        </div></td></tr>`).join(''),
      ['Quotation No', 'Date', 'Actions'], 'No complex quotations yet.'));
    sections.push(companyHistorySectionHtml('Service Report History',
      Store.getServiceReports().filter(r => r.companyId === companyId)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .map(r => `<tr><td>${escapeHtml(r.reportNo)}</td><td>${fmtDateShort(r.date)}</td><td>${r.serviceDate ? fmtDateShort(r.serviceDate) : '-'}</td><td><div class="actions-cell">
          <button class="btn btn-secondary btn-sm" data-edit-serviceReport="${r.id}">Edit</button>
          <button class="btn btn-secondary btn-sm" data-duplicate-serviceReport="${r.id}">Duplicate</button>
          <button class="btn btn-secondary btn-sm" data-pdf-serviceReport="${r.id}">PDF</button>
          ${Store.getEmailTemplates().enabled ? `<button class="btn btn-secondary btn-sm" data-email-serviceReport="${r.id}">Email</button>` : ''}
          ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-serviceReport="${r.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
        </div></td></tr>`).join(''),
      ['Report No', 'Report Date', 'Date of Service', 'Actions'], 'No service reports yet.'));
  }
  if (c.isPurchaseCompany) {
    sections.push(companyHistorySectionHtml('Purchase History',
      buildCompanyPurchaseRows(companyId).map(companyDetailPurchaseRow).join(''),
      ['Purchase No', 'Date', 'Subtotal', 'GST', 'Total', 'Status', 'Actions'], 'No purchases yet.'));
  }
  $('#companyDetailSections').innerHTML = sections.join('');
}

document.addEventListener('click', (e) => {
  if (e.target.id === 'companyCreateBtn') {
    e.stopPropagation();
    $('#companyCreateDropdown').classList.toggle('open');
    return;
  }
  const createKind = e.target.getAttribute && e.target.getAttribute('data-create-doc');
  if (!createKind) return;
  $('#companyCreateDropdown').classList.remove('open');
  const companyId = openCompanyDetailId;
  if (createKind === 'invoice') {
    resetInvoiceModal();
    populateCompanyDropdowns({ invoice: companyId });
    $('#invoiceCompany').value = companyId;
    renderLineItems('invoice');
    openModal('invoiceModal');
  } else if (createKind === 'quotation') {
    resetQuotationModal();
    populateCompanyDropdowns({ quotation: companyId });
    $('#quotationCompany').value = companyId;
    renderLineItems('quotation');
    openModal('quotationModal');
  } else if (createKind === 'serviceReport') {
    resetServiceReportModal();
    populateCompanyDropdowns({ serviceReport: companyId });
    $('#serviceReportCompany').value = companyId;
    maybeAutoFillServiceReportParagraph();
    openModal('serviceReportModal');
  } else if (createKind === 'amcQuotation') {
    resetAmcQuotationModal();
    populateCompanyDropdowns({ amcQuotation: companyId });
    $('#amcQuotationCompany').value = companyId;
    renderAmcLineItems();
    openModal('amcQuotationModal');
  } else if (createKind === 'complexQuotation') {
    resetComplexQuotationModal();
    populateCompanyDropdowns({ complexQuotation: companyId });
    $('#complexQuotationCompany').value = companyId;
    renderComplexLineItems();
    openModal('complexQuotationModal');
  } else if (createKind === 'purchase') {
    resetPurchaseModal();
    populateCompanyDropdowns({ purchase: companyId });
    $('#purchaseCompany').value = companyId;
    openModal('purchaseModal');
  }
});

/* =====================================================================
   MOBILE NAV + TAP-TO-REVEAL ROW ACTIONS (modern theme only)
===================================================================== */
$('#mobileNavToggle').addEventListener('click', () => {
  const nowOpen = document.body.classList.toggle('mobile-nav-open');
  if (!nowOpen) setGroupExpanded(null);
});

/* Tapping the dimmed backdrop behind an open popover closes it, same as
   tapping a leaf item — standard "tap outside to dismiss" behavior. */
$('#mobileNavScrim').addEventListener('click', () => setGroupExpanded(null));

/* Closes any open popover and the hamburger menu the moment the viewport
   grows past mobile width, so a group popover opened on a phone can never
   stay stuck visible (position:fixed survives a resize on its own) once the
   two-bar desktop layout is showing again. A no-op while still mobile-width,
   so an in-progress interaction (e.g. a phone keyboard opening) is never
   disturbed. */
window.addEventListener('resize', () => {
  if (!isModernThemeActive) return;
  if (window.matchMedia('(max-width: 720px)').matches) return;
  setGroupExpanded(null);
  document.body.classList.remove('mobile-nav-open');
});

/* Auto-collapse the mobile menu once a leaf tab is picked — standard
   "select closes the menu" mobile UX. A group button (Financials/Sales/
   Charts/Reports, identified by data-group rather than data-tab) is
   deliberately excluded: tapping it only reveals its own sub-tabs in
   place (showSubnav()), it doesn't navigate anywhere by itself, so
   closing the menu here used to hide those sub-tabs again the instant
   they appeared — a real bug, not just a cosmetic one, since it meant
   the sub-tab list was only ever visible after reopening the menu a
   second time, by which point it had lost any visual connection to the
   group button that revealed it. */
document.addEventListener('click', (e) => {
  if (!isModernThemeActive) return;
  if (!window.matchMedia('(max-width: 720px)').matches) return;
  const tabBtn = e.target.closest && e.target.closest('.tab-btn');
  if (tabBtn && !tabBtn.dataset.group) {
    document.body.classList.remove('mobile-nav-open');
    setGroupExpanded(null);
  }
});

/* Generic tap-to-reveal for every table's .actions-cell on mobile+modern —
   no per-table wiring. Self-guards on theme + viewport so it's a no-op
   everywhere else (Classic theme, desktop widths). */
document.addEventListener('click', (e) => {
  if (!isModernThemeActive) return;
  if (!window.matchMedia('(max-width: 720px)').matches) return;
  if (e.target.closest && e.target.closest('.actions-cell')) return; // let the real button handle its own click
  const tr = e.target.closest && e.target.closest('tbody tr, .reveal-actions-row');
  $$('.row-revealed').forEach(r => { if (r !== tr) r.classList.remove('row-revealed'); });
  if (tr && tr.querySelector('.actions-cell')) tr.classList.toggle('row-revealed');
});

/* =====================================================================
   BUSINESS PROFILE
===================================================================== */
function loadProfileForm() {
  const p = Store.getProfile();
  $('#profName').value = p.name || '';
  $('#profGstin').value = p.gstin || '';
  $('#profAddress').value = p.address || '';
  $('#profFooterText').value = p.footerText || '';
  $('#profNameColor').value = p.nameColor || '#000000';
  $('#profLogoWidthPx').value = p.logoWidthPx || '';
  $('#profLogoHeightPx').value = p.logoHeightPx || '';
  $('#profBankName').value = p.bankName || '';
  $('#profBankAccountNo').value = p.bankAccountNo || '';
  $('#profBankIFSC').value = p.bankIFSC || '';
  $('#profBankBranch').value = p.bankBranch || '';
  setImagePreview('#profLogoPreview', p.logoDataUrl);
  setImagePreview('#profSealPreview', p.sealDataUrl);
  $('#appTitleHeading').textContent = p.name || 'Business Suite';
  document.title = p.name ? `${p.name} — Quotations & Invoicing` : 'Business Suite — Quotations & Invoicing';
  $('#topbarBizName').textContent = p.name ? 'Quotations & Invoicing' : 'Set up your Business Profile to get started';
  $$('#profileModal .accordion-header').forEach((header) => {
    header.classList.remove('expanded');
    header.nextElementSibling.style.display = 'none';
  });
}

$$('#profileModal .accordion-header').forEach((header) => {
  header.addEventListener('click', () => {
    const expanded = header.classList.toggle('expanded');
    header.nextElementSibling.style.display = expanded ? '' : 'none';
  });
});

function setImagePreview(sel, dataUrl) {
  const img = $(sel);
  if (dataUrl) { img.src = dataUrl; img.style.display = 'block'; } else { img.style.display = 'none'; }
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

let pendingLogoDataUrl = null;
let pendingSealDataUrl = null;

$('#profLogoFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  pendingLogoDataUrl = await fileToDataUrl(file);
  setImagePreview('#profLogoPreview', pendingLogoDataUrl);
});
$('#profSealFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  pendingSealDataUrl = await fileToDataUrl(file);
  setImagePreview('#profSealPreview', pendingSealDataUrl);
});

$('#profileForm').addEventListener('submit', withErrorToast((e) => {
  e.preventDefault();
  if (blockIfViewer()) return;
  const existing = Store.getProfile();
  const profile = {
    name: $('#profName').value.trim(),
    gstin: $('#profGstin').value.trim().toUpperCase(),
    address: $('#profAddress').value.trim(),
    footerText: $('#profFooterText').value.trim(),
    nameColor: $('#profNameColor').value,
    logoWidthPx: Number($('#profLogoWidthPx').value) || null,
    logoHeightPx: Number($('#profLogoHeightPx').value) || null,
    bankName: $('#profBankName').value.trim(),
    bankAccountNo: $('#profBankAccountNo').value.trim(),
    bankIFSC: $('#profBankIFSC').value.trim().toUpperCase(),
    bankBranch: $('#profBankBranch').value.trim(),
    logoDataUrl: pendingLogoDataUrl || existing.logoDataUrl || '',
    sealDataUrl: pendingSealDataUrl || existing.sealDataUrl || '',
  };
  Store.saveProfile(profile);
  loadProfileForm();
  closeModal('profileModal');
  toast('Business profile saved');
}));

$('#btnOpenSettings').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#settingsDropdown').classList.toggle('open');
});

$('#settingsDropdown').addEventListener('click', (e) => {
  const action = e.target.getAttribute('data-settings-action');
  if (!action) return;
  $('#settingsDropdown').classList.remove('open');
  if (action === 'defaultConfig') {
    renderAllConfigTables();
    openModal('defaultConfigModal');
    return;
  }
  if (action === 'syncToDb' || action === 'downloadDbSnapshot') return; // handled by their own dedicated listeners below
  if (!currentUser || !currentUser.isAdmin) { toast('Admins only'); return; }
  if (action === 'profile') {
    loadProfileForm();
    openModal('profileModal');
  } else if (action === 'dataFile') {
    openDataFileModal();
  } else if (action === 'userConfig') {
    openUserConfigModal();
  } else if (action === 'dbConnection') {
    openDbConnectionModal();
  } else if (action === 'tabLayout') {
    openTabLayoutModal();
  } else if (action === 'emailTemplates') {
    openEmailTemplatesModal();
  }
});

$('#btnLogout').addEventListener('click', async () => {
  try { await SupabaseClient.signOut(); } catch (e) { /* proceed to reload regardless */ }
  location.reload();
});

/* Settings > Tab Layout (admin-only) — lets an admin choose which of the 6
   configurable primary nav tabs regular Users/Viewers can see, and reorder
   them. Edits happen on a local draft object; nothing is persisted until
   "Save Tab Layout" is clicked. See PRIMARY_NAV_DEFAULT_ORDER/applyTabLayout
   above. */
let tabLayoutDraft = null;

function renderTabLayoutRows() {
  const tbody = $('#tabLayoutBody');
  tbody.innerHTML = tabLayoutDraft.order.map((id, idx) => `
    <tr data-layout-id="${id}">
      <td>
        <button type="button" class="btn-icon" data-move="up" data-id="${id}" ${idx === 0 ? 'disabled' : ''}>&#9650;</button>
        <button type="button" class="btn-icon" data-move="down" data-id="${id}" ${idx === tabLayoutDraft.order.length - 1 ? 'disabled' : ''}>&#9660;</button>
      </td>
      <td>${PRIMARY_NAV_LABELS[id]}</td>
      <td><label><input type="checkbox" data-visible-toggle data-id="${id}" ${tabLayoutDraft.hidden.includes(id) ? '' : 'checked'}> Visible</label></td>
    </tr>`).join('');
}

function openTabLayoutModal() {
  const saved = Store.getTabLayout();
  tabLayoutDraft = { order: normalizeTabOrder(saved.order), hidden: (saved.hidden || []).slice() };
  renderTabLayoutRows();
  openModal('tabLayoutModal');
}

$('#tabLayoutBody').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-move]');
  if (!btn) return;
  const id = btn.getAttribute('data-id');
  const i = tabLayoutDraft.order.indexOf(id);
  const j = btn.getAttribute('data-move') === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= tabLayoutDraft.order.length) return;
  [tabLayoutDraft.order[i], tabLayoutDraft.order[j]] = [tabLayoutDraft.order[j], tabLayoutDraft.order[i]];
  renderTabLayoutRows();
});

$('#tabLayoutBody').addEventListener('change', (e) => {
  const cb = e.target.closest('[data-visible-toggle]');
  if (!cb) return;
  const id = cb.getAttribute('data-id');
  tabLayoutDraft.hidden = tabLayoutDraft.hidden.filter((h) => h !== id);
  if (!cb.checked) tabLayoutDraft.hidden.push(id);
});

$('#resetTabLayoutBtn').addEventListener('click', () => {
  tabLayoutDraft = { order: PRIMARY_NAV_DEFAULT_ORDER.slice(), hidden: [] };
  renderTabLayoutRows();
});

$('#saveTabLayoutBtn').addEventListener('click', withErrorToast(() => {
  if (!currentUser || !currentUser.isAdmin) { toast('Admins only'); return; }
  Store.saveTabLayout({ order: tabLayoutDraft.order.slice(), hidden: tabLayoutDraft.hidden.slice() });
  applyTabLayout();
  closeModal('tabLayoutModal');
  toast('Tab layout saved');
}));

/* =====================================================================
   EMAIL TEMPLATES (Settings > Email Templates, admin-only)
===================================================================== */
function loadEmailTemplatesForm() {
  const t = Store.getEmailTemplates();
  $('#emailTplEnabled').checked = !!t.enabled;
  $('#emailTplBusinessEmail').value = t.businessEmail || '';
  $('#emailTplInvoiceSubject').value = (t.invoice && t.invoice.subject) || '';
  $('#emailTplInvoiceBody').value = (t.invoice && t.invoice.body) || '';
  $('#emailTplQuotationSubject').value = (t.quotation && t.quotation.subject) || '';
  $('#emailTplQuotationBody').value = (t.quotation && t.quotation.body) || '';
  $('#emailTplServiceReportSubject').value = (t.serviceReport && t.serviceReport.subject) || '';
  $('#emailTplServiceReportBody').value = (t.serviceReport && t.serviceReport.body) || '';
  $$('#emailTemplatesModal .accordion-header').forEach((header) => {
    header.classList.remove('expanded');
    header.nextElementSibling.style.display = 'none';
  });
}

$$('#emailTemplatesModal .accordion-header').forEach((header) => {
  header.addEventListener('click', () => {
    const expanded = header.classList.toggle('expanded');
    header.nextElementSibling.style.display = expanded ? '' : 'none';
  });
});

function openEmailTemplatesModal() {
  loadEmailTemplatesForm();
  openModal('emailTemplatesModal');
}

$('#emailTemplatesForm').addEventListener('submit', withErrorToast((e) => {
  e.preventDefault();
  if (blockIfViewer()) return;
  Store.saveEmailTemplates({
    enabled: $('#emailTplEnabled').checked,
    businessEmail: $('#emailTplBusinessEmail').value.trim(),
    invoice: { subject: $('#emailTplInvoiceSubject').value.trim(), body: $('#emailTplInvoiceBody').value },
    quotation: { subject: $('#emailTplQuotationSubject').value.trim(), body: $('#emailTplQuotationBody').value },
    serviceReport: { subject: $('#emailTplServiceReportSubject').value.trim(), body: $('#emailTplServiceReportBody').value },
  });
  closeModal('emailTemplatesModal');
  toast('Email templates saved');
  renderQuotations();
  renderInvoices();
  renderServiceReports();
}));

function openDataFileModal() {
  $('#dataFilePathText').value = Store.dataFileLabel;
  const connected = Store.isFolderConnected();
  const usingSupabase = Store.getDataBackendMode() === 'supabase';
  $('#dataFileNotConnectedHint').style.display = (!connected && !usingSupabase) ? 'block' : 'none';
  $('#dataFileSupabaseHint').style.display = usingSupabase ? 'block' : 'none';
  $('#connectFolderToSaveBtn').style.display = connected ? 'none' : 'inline-flex';
  $('#switchDataFolderBtn').style.display = connected ? 'inline-flex' : 'none';
  openModal('dataFileModal');
}
$('#dataFileIndicator').addEventListener('click', openDataFileModal);

$('#switchDataFolderBtn').addEventListener('click', async () => {
  try {
    const switched = await Store.switchDataFolder();
    if (switched) {
      closeModal('dataFileModal');
      init();
      toast('Switched data folder');
    }
  } catch (e) {
    toast('Could not switch data folder: ' + (e.message || e));
  }
});

$('#connectFolderToSaveBtn').addEventListener('click', async () => {
  try {
    const connected = await Store.connectFolderToSave();
    if (connected) {
      closeModal('dataFileModal');
      toast('Data folder connected — your changes are now saved to a real file.');
    }
  } catch (e) {
    toast('Could not connect a data folder: ' + (e.message || e));
  }
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.settings-menu')) {
    $('#settingsDropdown').classList.remove('open');
  }
});

/* ---------------- User Configuration (admin-only) ---------------- */
/* Login credentials live only in Supabase Auth — this modal never sees or
   stores a password, only usernames/roles via the `profiles` table. */
async function renderUserConfigTable() {
  const tbody = $('#userConfigTbody');
  tbody.innerHTML = `<tr class="empty-row"><td colspan="3">Loading…</td></tr>`;
  try {
    const profiles = await SupabaseClient.listProfiles();
    if (!profiles.length) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="3">No users yet.</td></tr>`;
      return;
    }
    tbody.innerHTML = profiles.map(p => `
      <tr>
        <td>${escapeHtml(p.username)}</td>
        <td>${p.isAdmin ? '<span class="badge badge-success">Admin</span>' : p.isViewer ? '<span class="badge badge-muted">Viewer</span>' : '<span class="badge badge-muted">User</span>'}</td>
        <td><div class="actions-cell">
          <button class="btn btn-secondary btn-sm" data-reset-user="${escapeHtml(p.username)}">Reset Password</button>
          <button class="btn btn-secondary btn-sm" data-toggle-admin-user="${escapeHtml(p.username)}" data-current-admin="${p.isAdmin}">${p.isAdmin ? 'Revoke Admin' : 'Make Admin'}</button>
          <button class="btn btn-secondary btn-sm" data-toggle-viewer-user="${escapeHtml(p.username)}" data-current-viewer="${p.isViewer}">${p.isViewer ? 'Remove Viewer' : 'Make Viewer'}</button>
          <button class="btn btn-secondary btn-sm" data-toggle-modern-user="${escapeHtml(p.username)}" data-current-modern="${p.isModernTheme}">${p.isModernTheme ? 'Switch to Classic' : 'Switch to Modern'}</button>
          ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-user="${escapeHtml(p.username)}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
        </div></td>
      </tr>
    `).join('');
  } catch (e) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="3">Could not load users: ${escapeHtml(e.message || String(e))}</td></tr>`;
  }
}

async function openUserConfigModal() {
  $('#newUserUsername').value = '';
  $('#newUserPassword').value = '';
  $('#newUserIsAdmin').checked = false;
  $('#newUserIsViewer').checked = false;
  $('#newUserIsModernTheme').checked = false;
  openModal('userConfigModal');
  await renderUserConfigTable();
}

$('#createUserBtn').addEventListener('click', async () => {
  const username = $('#newUserUsername').value.trim();
  const password = $('#newUserPassword').value;
  const isAdmin = $('#newUserIsAdmin').checked;
  const isViewer = $('#newUserIsViewer').checked;
  const isModernTheme = $('#newUserIsModernTheme').checked;
  if (!username || !password) { toast('User ID and password are required'); return; }
  try {
    await SupabaseClient.createUser(username, password, isAdmin);
    if (isViewer && !isAdmin) await SupabaseClient.setViewerFlag(username, true);
    if (isModernTheme) await SupabaseClient.setModernThemeFlag(username, true);
    $('#newUserUsername').value = '';
    $('#newUserPassword').value = '';
    $('#newUserIsAdmin').checked = false;
    $('#newUserIsViewer').checked = false;
    $('#newUserIsModernTheme').checked = false;
    await renderUserConfigTable();
    toast('User created');
  } catch (e) {
    toast('Could not create user: ' + (e.message || e));
  }
});

document.addEventListener('click', async (e) => {
  const resetUsername = e.target.getAttribute('data-reset-user');
  const toggleUsername = e.target.getAttribute('data-toggle-admin-user');
  const toggleViewerUsername = e.target.getAttribute('data-toggle-viewer-user');
  const toggleModernUsername = e.target.getAttribute('data-toggle-modern-user');
  const deleteUserBtn = e.target.closest && e.target.closest('[data-delete-user]');
  const deleteUsername = deleteUserBtn ? deleteUserBtn.getAttribute('data-delete-user') : null;
  if (resetUsername) {
    $('#resetPasswordUsername').value = resetUsername;
    $('#resetPasswordUserLabel').textContent = `Setting a new password for "${resetUsername}".`;
    $('#resetPasswordValue').value = '';
    openModal('resetPasswordModal');
  } else if (toggleUsername) {
    const currentlyAdmin = e.target.getAttribute('data-current-admin') === 'true';
    try {
      await SupabaseClient.setAdminFlag(toggleUsername, !currentlyAdmin);
      await renderUserConfigTable();
      toast('Role updated');
    } catch (err) {
      toast('Could not update role: ' + (err.message || err));
    }
  } else if (toggleViewerUsername) {
    const currentlyViewer = e.target.getAttribute('data-current-viewer') === 'true';
    try {
      await SupabaseClient.setViewerFlag(toggleViewerUsername, !currentlyViewer);
      await renderUserConfigTable();
      toast('Role updated');
    } catch (err) {
      toast('Could not update role: ' + (err.message || err));
    }
  } else if (toggleModernUsername) {
    const currentlyModern = e.target.getAttribute('data-current-modern') === 'true';
    try {
      await SupabaseClient.setModernThemeFlag(toggleModernUsername, !currentlyModern);
      await renderUserConfigTable();
      toast('Theme updated');
    } catch (err) {
      toast('Could not update theme: ' + (err.message || err));
    }
  } else if (deleteUsername) {
    let confirmed;
    try { confirmed = confirm('Delete user "' + deleteUsername + '"? This cannot be undone.'); } catch (err) { return; }
    if (!confirmed) return;
    try {
      await SupabaseClient.deleteUser(deleteUsername);
      await renderUserConfigTable();
      toast('User deleted');
    } catch (err) {
      toast('Could not delete user: ' + (err.message || err));
    }
  }
});

$('#confirmResetPasswordBtn').addEventListener('click', withErrorToast(async () => {
  const username = $('#resetPasswordUsername').value;
  const newPassword = $('#resetPasswordValue').value;
  if (!newPassword) { toast('Enter a new password'); return; }
  try {
    await SupabaseClient.resetPassword(username, newPassword);
    closeModal('resetPasswordModal');
    toast('Password reset');
  } catch (err) {
    toast('Could not reset password: ' + (err.message || err));
  }
}));

/* ---------------- DB Connection (admin-only) ---------------- */
async function openDbConnectionModal() {
  const cfg = await SecretsStore.getDbConnection();
  $('#dbConnUrl').value = cfg.supabaseUrl;
  $('#dbConnKey').value = cfg.supabaseAnonKey;
  $('#dbConnActive').checked = cfg.useSupabaseActive;
  $('#dbConnTestResult').textContent = '';
  openModal('dbConnectionModal');
}

$('#dbConnTestBtn').addEventListener('click', async () => {
  const url = $('#dbConnUrl').value.trim();
  const key = $('#dbConnKey').value.trim();
  const resultEl = $('#dbConnTestResult');
  if (!url || !key) { resultEl.textContent = 'Enter a URL and key first.'; return; }
  resultEl.textContent = 'Testing…';
  const result = await Store.testSupabaseConnection(url, key);
  resultEl.textContent = result.message;
  resultEl.style.color = result.ok ? 'var(--success)' : 'var(--danger)';
});

$('#saveDbConnectionBtn').addEventListener('click', async () => {
  const url = $('#dbConnUrl').value.trim();
  const key = $('#dbConnKey').value.trim();
  const wantsActive = $('#dbConnActive').checked;
  const cfg = await SecretsStore.getDbConnection();
  const wasActive = cfg.useSupabaseActive;

  if (!url || !key) { toast('Project URL and anon key are required'); return; }

  if (!wantsActive) {
    await SecretsStore.saveDbConnection({ supabaseUrl: url, supabaseAnonKey: key, useSupabaseActive: false });
    SupabaseClient.init(url, key);
    if (wasActive) await Store.deactivateSupabaseBackend();
    closeModal('dbConnectionModal');
    if (wasActive) { init(); toast('Switched back to the local data file'); }
    else toast('DB Connection saved');
    return;
  }

  SupabaseClient.init(url, key);

  if (wasActive) {
    await SecretsStore.saveDbConnection({ supabaseUrl: url, supabaseAnonKey: key, useSupabaseActive: true });
    closeModal('dbConnectionModal');
    toast('DB Connection saved');
    return;
  }

  let choice = null;
  try {
    if (confirm('Push your current local data to Supabase now? This overwrites whatever is currently in Supabase.\n\nClick Cancel to choose "Pull from Supabase" instead.')) {
      choice = 'push';
    } else if (confirm('Pull Supabase\'s existing data instead? This replaces what you see locally with whatever is already in Supabase.\n\nClick Cancel to abort and leave Supabase off.')) {
      choice = 'pull';
    }
  } catch (err) { /* fall through to Cancelled below */ }
  if (!choice) { toast('Cancelled'); return; }
  try {
    await Store.activateSupabaseBackend(choice);
    closeModal('dbConnectionModal');
    init();
    toast('Supabase is now the active data source');
  } catch (e) {
    toast('Could not switch to Supabase: ' + (e.message || e));
  }
});

$('#clearProfileBtn').addEventListener('click', withErrorToast(() => {
  if (blockIfViewer()) return;
  if (blockDeleteIfNotAdmin()) return;
  if (!confirm('Clear all Business Profile data, including the logo and seal? This cannot be undone.')) return;
  pendingLogoDataUrl = null;
  pendingSealDataUrl = null;
  $('#profLogoFile').value = '';
  $('#profSealFile').value = '';
  Store.saveProfile({
    name: '', address: '', gstin: '', logoDataUrl: '',
    footerText: '', logoWidthPx: null, logoHeightPx: null,
    bankName: '', bankAccountNo: '', bankIFSC: '', bankBranch: '', sealDataUrl: '',
  });
  loadProfileForm();
  toast('Business profile cleared');
}));

/* =====================================================================
   Shared: company dropdowns & product picker
===================================================================== */
/* preserveIds ({quotation, invoice, purchase}, all optional) lets an edit handler
   say "keep this company's id selectable even if it's no longer in the live
   filtered list" (e.g. a company later un-flagged as Sales/Purchase, or
   deleted) — without this, reopening such a record for edit would silently
   leave the select on its blank default, the same fallback-injection treatment
   populateUnitOptions()/populateGstRateOptions()/populateExpenseCategoryOptions()
   already give their own pick-lists. */
function populateCompanyDropdowns(preserveIds) {
  preserveIds = preserveIds || {};
  const allCompanies = Store.getCompanies();
  // Inactive companies (see the Company tab's Active/Deactivate flag) are hidden from
  // these new-document pickers, but preserveId below still needs to find one by id —
  // e.g. reopening an already-saved document whose company has since been deactivated —
  // so that lookup uses the unfiltered list, not this one.
  const companies = allCompanies.filter(c => c.isActive !== false);
  function buildSelect(selectEl, filterFn, placeholder, preserveId) {
    let opts = companies.filter(filterFn);
    if (preserveId && !opts.some(c => c.id === preserveId)) {
      const existing = allCompanies.find(c => c.id === preserveId);
      const label = existing ? `${existing.name} (not currently listed)` : '(no longer available)';
      opts = opts.concat([{ id: preserveId, name: label }]);
    }
    selectEl.innerHTML = `<option value="">${placeholder}</option>` + opts.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  }
  buildSelect($('#quotationCompany'), c => c.isSalesCompany, '-- Select Company --', preserveIds.quotation);
  buildSelect($('#amcQuotationCompany'), c => c.isSalesCompany, '-- Select Company --', preserveIds.amcQuotation);
  buildSelect($('#complexQuotationCompany'), c => c.isSalesCompany, '-- Select Company --', preserveIds.complexQuotation);
  buildSelect($('#invoiceCompany'), c => c.isSalesCompany, '-- Select Company --', preserveIds.invoice);
  buildSelect($('#purchaseCompany'), c => c.isPurchaseCompany, '-- Select Purchase Company --', preserveIds.purchase);
  buildSelect($('#serviceReportCompany'), c => c.isSalesCompany, '-- Select Company --', preserveIds.serviceReport);
}

function populateProductPicker(selectEl) {
  const products = Store.getProducts();
  selectEl.innerHTML = `<option value="">-- Select Product --</option>` +
    products.map(p => `<option value="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.unit)})</option>`).join('');
}

/* =====================================================================
   Quotation / Invoice shared line-item + totals engine
===================================================================== */
const draft = { quotation: { items: [] }, invoice: { items: [] }, purchase: { items: [] }, serviceReport: { tables: [], notes: [] }, amcQuotation: { items: [], consumables: [], terms: [] }, complexQuotation: { items: [], consumables: [], terms: [], tables: [] } };

function companiesStoreForKind(kind) {
  const companies = Store.getCompanies();
  return kind === 'purchase' ? companies.filter(c => c.isPurchaseCompany) : companies.filter(c => c.isSalesCompany);
}

function addLineItemToDraft(kind, productId) {
  const product = Store.getProducts().find(p => p.id === productId);
  if (!product) return;
  const item = {
    productId: product.id,
    name: product.name,
    hsnCode: product.hsnCode,
    unit: product.unit,
    qty: 1,
    rate: product.rate,
    gstPercent: product.gstPercent,
    details: product.details || '',
  };
  if (kind === 'quotation') item.amount = defaultQuotationAmount(item);
  draft[kind].items.push(item);
  renderLineItems(kind);
}

function renderLineItems(kind) {
  const tbody = $('#' + kind + 'LineItemsBody');
  const items = draft[kind].items;
  const isQuotation = kind === 'quotation';
  if (!items.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="${isQuotation ? 7 : 4}">No line items added yet.</td></tr>`;
  } else {
    tbody.innerHTML = items.map((it, idx) => {
      if (isQuotation && it.amount == null) it.amount = defaultQuotationAmount(it);
      return `
      <tr>
        <td>${escapeHtml(it.name)}</td>
        <td class="num-col"><input type="number" min="0" step="any" value="${it.qty}" data-line-field="qty" data-line-idx="${idx}" data-line-kind="${kind}"></td>
        ${isQuotation ? `<td class="num-col"><input type="number" min="0" step="any" value="${it.requiredQty || ''}" data-line-field="requiredQty" data-line-idx="${idx}" data-line-kind="${kind}"></td>` : ''}
        ${isQuotation ? `<td>${escapeHtml(it.unit)}</td>` : ''}
        <td class="num-col"><input type="number" min="0" step="0.01" value="${it.rate}" data-line-field="rate" data-line-idx="${idx}" data-line-kind="${kind}"></td>
        ${isQuotation
          ? `<td class="num-col"><input type="number" min="0" step="0.01" value="${round2(it.amount)}" data-line-field="amount" data-line-idx="${idx}" data-line-kind="${kind}"></td>`
          : ''}
        <td><button type="button" class="remove-line" data-remove-line="${idx}" data-remove-kind="${kind}">&times;</button></td>
      </tr>
      <tr class="line-details-row">
        <td colspan="${isQuotation ? 7 : 4}"><textarea placeholder="Additional details for this line (optional)" data-line-field="details" data-line-idx="${idx}" data-line-kind="${kind}">${escapeHtml(it.details || '')}</textarea></td>
      </tr>`;
    }).join('');
  }
  renderTotalsBox(kind);
}

function handleLineFieldChange(e) {
  const field = e.target.getAttribute('data-line-field');
  if (!field) return;
  const kind = e.target.getAttribute('data-line-kind');
  const idx = Number(e.target.getAttribute('data-line-idx'));
  if (field === 'details') {
    draft[kind].items[idx].details = e.target.value;
    return;
  }
  const it = draft[kind].items[idx];
  if (kind === 'quotation' && field === 'amount') {
    it.amount = Number(e.target.value) || 0;
  } else {
    it[field] = Number(e.target.value);
    if (kind === 'quotation' && (field === 'qty' || field === 'rate' || field === 'requiredQty')) {
      it.amount = defaultQuotationAmount(it);
      const amountInput = $(`[data-line-field="amount"][data-line-idx="${idx}"][data-line-kind="${kind}"]`);
      if (amountInput) amountInput.value = it.amount;
    }
  }
  renderTotalsBox(kind);
}
document.addEventListener('input', handleLineFieldChange);
document.addEventListener('change', handleLineFieldChange);

document.addEventListener('click', (e) => {
  const removeIdx = e.target.getAttribute('data-remove-line');
  if (removeIdx !== null && removeIdx !== undefined && e.target.hasAttribute('data-remove-line')) {
    const kind = e.target.getAttribute('data-remove-kind');
    draft[kind].items.splice(Number(removeIdx), 1);
    renderLineItems(kind);
  }
});

function currentInterState(kind) {
  const companySel = $('#' + kind + 'Company');
  const companyId = companySel ? companySel.value : '';
  const company = companiesStoreForKind(kind).find(c => c.id === companyId);
  const profile = Store.getProfile();
  return company ? isInterState(profile.gstin, company.gstin) : false;
}

$('#quotationCompany').addEventListener('change', () => renderTotalsBox('quotation'));
$('#invoiceCompany').addEventListener('change', () => renderTotalsBox('invoice'));
$('#purchaseCompany').addEventListener('change', () => renderTotalsBox('purchase'));
$('#purchaseNoGst').addEventListener('change', () => renderTotalsBox('purchase'));

function renderTotalsBox(kind) {
  const interState = currentInterState(kind);
  const totals = computeTotals(draft[kind].items, interState);
  if (kind === 'purchase' && $('#purchaseNoGst').checked) {
    totals.cgst = 0;
    totals.sgst = 0;
    totals.igst = 0;
    totals.total = totals.subtotal;
  }
  draft[kind].totals = totals;
  const box = $('#' + kind + 'TotalsBox');
  const rows = [];
  rows.push(`<div class="row"><span>Subtotal</span><span>${fmt(totals.subtotal)}</span></div>`);
  if (interState) {
    rows.push(`<div class="row"><span>IGST</span><span>${fmt(totals.igst)}</span></div>`);
  } else {
    rows.push(`<div class="row"><span>CGST</span><span>${fmt(totals.cgst)}</span></div>`);
    rows.push(`<div class="row"><span>SGST</span><span>${fmt(totals.sgst)}</span></div>`);
  }
  rows.push(`<div class="row grand"><span>Grand Total</span><span>${fmt(totals.total)}</span></div>`);
  if (kind === 'invoice' && $('#invoiceIsAdvancePayment').checked) {
    const advance = Number($('#invoiceAdvanceAmount').value) || 0;
    rows.push(`<div class="row"><span>Less: Advance Received</span><span>${fmt(advance)}</span></div>`);
    rows.push(`<div class="row grand"><span>Balance Due</span><span>${fmt(totals.total - advance)}</span></div>`);
  }
  box.innerHTML = rows.join('');
}

/* =====================================================================
   QUOTATIONS
===================================================================== */
function renderQuotations() {
  const tbody = $('#quotationsTbody');
  let quotations = Store.getQuotations().filter(q => !q.isAMC && !q.isComplex).map(q => Object.assign({}, q, { _companyName: companyName(q.companyId) }));
  quotations = sortState.quotations ? sortRows(quotations, 'quotations') : quotations.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  if (!quotations.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="4">No quotations yet.</td></tr>`;
    $('#quotationsPagination').innerHTML = '';
    updateSortIndicators('quotations');
    return;
  }
  const pageMeta = paginateRows(quotations, 'quotations');
  tbody.innerHTML = pageMeta.pageRows.map(q => `
    <tr>
      <td>${escapeHtml(q.quotationNo)}</td>
      <td>${fmtDateShort(q.date)}</td>
      <td>${escapeHtml(q._companyName)}</td>
      <td><div class="actions-cell">
        <button class="btn btn-secondary btn-sm" data-edit-quotation="${q.id}">Edit</button>
        <button class="btn btn-secondary btn-sm" data-duplicate-quotation="${q.id}">Duplicate</button>
        <button class="btn btn-secondary btn-sm" data-pdf-quotation="${q.id}">PDF</button>
        ${Store.getEmailTemplates().enabled ? `<button class="btn btn-secondary btn-sm" data-email-quotation="${q.id}">Email</button>` : ''}
        ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-quotation="${q.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
      </div></td>
    </tr>
  `).join('');
  $('#quotationsPagination').innerHTML = renderPaginationBar('quotations', pageMeta);
  updateSortIndicators('quotations');
}

function resetQuotationModal() {
  draft.quotation = { items: [], terms: Store.getTermsTemplates().map(t => t.text) };
  $('#quotationId').value = '';
  $('#quotationDate').value = todayISO();
  populateCompanyDropdowns();
  $('#quotationCompany').value = '';
  $('#quotationShowSubtotal').checked = false;
  $('#quotationShowTax').checked = false;
  $('#quotationShowGrandTotal').checked = false;
  $('#quotationShowAmount').checked = false;
  populateProductPicker($('#quotationProductPicker'));
  renderLineItems('quotation');
  renderQuotationTerms();
  showQuotationStep('form');
}

function renderQuotationTerms() {
  const tbody = $('#quotationTermsBody');
  const terms = draft.quotation.terms || [];
  if (!terms.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="3">No terms added.</td></tr>`;
    return;
  }
  tbody.innerHTML = terms.map((t, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td><textarea data-term-field data-term-idx="${idx}">${escapeHtml(t)}</textarea></td>
      <td><button type="button" class="remove-line" data-remove-term="${idx}">&times;</button></td>
    </tr>
  `).join('');
}

document.addEventListener('input', (e) => {
  if (!e.target.hasAttribute('data-term-field')) return;
  const idx = Number(e.target.getAttribute('data-term-idx'));
  draft.quotation.terms[idx] = e.target.value;
});

document.addEventListener('click', (e) => {
  if (!e.target.hasAttribute('data-remove-term')) return;
  const idx = Number(e.target.getAttribute('data-remove-term'));
  draft.quotation.terms.splice(idx, 1);
  renderQuotationTerms();
});

$('#quotationAddTermBtn').addEventListener('click', () => {
  draft.quotation.terms = draft.quotation.terms || [];
  draft.quotation.terms.push('');
  renderQuotationTerms();
  const textareas = $$('#quotationTermsBody textarea');
  if (textareas.length) textareas[textareas.length - 1].focus();
});

function getQuotationDisplayOptions() {
  return {
    showSubtotal: $('#quotationShowSubtotal').checked,
    showTax: $('#quotationShowTax').checked,
    showGrandTotal: $('#quotationShowGrandTotal').checked,
    showAmount: $('#quotationShowAmount').checked,
  };
}

function getQuotationTerms() {
  // Terms are now edited directly in the form (see #quotationTermsBody) and live in
  // draft.quotation.terms: seeded once from the current config templates for a brand-new
  // quotation (resetQuotationModal) or from the quotation's own stored terms when editing
  // (data-edit-quotation handler) — either way, edits made here only affect this quotation,
  // never the config templates themselves.
  return draft.quotation.terms || [];
}

function getQuotationNoForDraft() {
  const existingId = $('#quotationId').value;
  if (existingId) {
    return Store.getQuotations().find(q => q.id === existingId).quotationNo;
  }
  return getNextQuotationNo();
}

function showQuotationStep(step) {
  const isForm = step === 'form';
  $('#quotationStepForm').style.display = isForm ? '' : 'none';
  $('#quotationStepPreview').style.display = isForm ? 'none' : '';
  $('#quotationStepLabel1').classList.toggle('active', isForm);
  $('#quotationStepLabel2').classList.toggle('active', !isForm);
  $('#quotationNextBtn').style.display = isForm ? '' : 'none';
  $('#quotationEditBtn').style.display = isForm ? 'none' : '';
  $('#quotationDownloadBtn').style.display = isForm ? 'none' : '';
  $('#quotationConfirmBtn').style.display = isForm ? 'none' : '';
}

$('#btnAddQuotation').addEventListener('click', () => {
  if (!Store.getCompanies().some(c => c.isSalesCompany) || !Store.getProducts().length) {
    toast('Add at least one product and company first');
    return;
  }
  resetQuotationModal();
  openModal('quotationModal');
});

$('#quotationAddLineBtn').addEventListener('click', () => {
  const productId = $('#quotationProductPicker').value;
  if (!productId) { toast('Select a product first'); return; }
  addLineItemToDraft('quotation', productId);
});

function buildDocDataFromDraft(kind, extra) {
  const companyId = $('#' + kind + 'Company').value;
  const company = companiesStoreForKind(kind).find(c => c.id === companyId);
  const totals = draft[kind].totals || computeTotals(draft[kind].items, currentInterState(kind));
  const snapshotFields = {};
  if (kind !== 'purchase') {
    // Purchases have no PDF, so there's nothing to reprint later — no snapshot needed.
    // Frozen here (recomputed fresh on every save, including a re-save from Edit) so a
    // later edit to the company or business profile doesn't retroactively change what a
    // reprint of this saved document shows — see resolveBillToCompany/resolveDocProfile.
    // Text fields only (no logo/seal) to avoid duplicating large images into every record.
    const profile = Store.getProfile();
    snapshotFields.billToSnapshot = company ? { name: company.name, address: company.address || '', gstin: company.gstin || '' } : null;
    snapshotFields.profileSnapshot = {
      name: profile.name || '', address: profile.address || '', gstin: profile.gstin || '',
      bankName: profile.bankName || '', bankAccountNo: profile.bankAccountNo || '',
      bankIFSC: profile.bankIFSC || '', bankBranch: profile.bankBranch || '',
    };
  }
  const docData = Object.assign({
    id: $('#' + kind + 'Id').value || undefined,
    companyId,
    date: $('#' + kind + 'Date').value,
    items: draft[kind].items,
    subtotal: totals.subtotal,
    cgst: totals.cgst,
    sgst: totals.sgst,
    igst: totals.igst,
    total: totals.total,
  }, snapshotFields, extra || {});
  return [docData, company];
}

/* Shared "For {business name}" / seal (image or placeholder) / "Authorized
   Signatory" preview block — used by both the Invoice preview and the
   Service Report preview, so the two stay visually consistent. */
function buildSealSignatoryHtml(profile, includeSeal, includeSignatory) {
  const sealBoxHtml = includeSeal ? `<div class="seal-box">${profile.sealDataUrl ? `<img src="${profile.sealDataUrl}">` : 'Company Seal'}</div>` : '';
  if (!includeSignatory) return sealBoxHtml;
  return `
      <div class="seal-wrap">
        <div class="seal-caption">For ${escapeHtml(profile.name || 'Business Name')}</div>
        ${sealBoxHtml}
        <div class="seal-caption">Authorized Signatory</div>
      </div>`;
}

function renderDocPreview(container, docData, company, docTitle, isInvoice) {
  const profile = Store.getProfile();
  const interState = isInterState(profile.gstin, company ? company.gstin : '');
  const opts = Object.assign({ showSubtotal: true, showTax: true, showGrandTotal: true, showAmount: false }, docData.displayOptions || {});
  const showRequired = !isInvoice && docData.items.some(it => Number(it.requiredQty) > 0);

  const rowsHtml = docData.items.map((it, idx) => {
    const taxable = it.qty * it.rate;
    const tax = taxable * it.gstPercent / 100;
    const detailsHtml = it.details ? `<div class="line-details">${escapeHtml(it.details)}</div>` : '';
    if (isInvoice) {
      return `<tr>
        <td>${idx + 1}</td><td class="product-col">${escapeHtml(it.name)}${detailsHtml}</td><td>${escapeHtml(it.hsnCode)}</td>
        <td>${it.qty}</td><td>${fmt(it.rate)}</td><td>${escapeHtml(it.unit)}</td>
        <td>${it.gstPercent}%</td><td>${fmt(tax)}</td><td>${fmt(taxable + tax)}</td>
      </tr>`;
    }
    const quotationAmount = it.amount != null ? Number(it.amount) : defaultQuotationAmount(it);
    return `<tr>
      <td>${idx + 1}</td><td class="product-col">${escapeHtml(it.name)}${detailsHtml}</td>
      <td>${it.qty} ${escapeHtml(it.unit)}</td>
      ${showRequired ? `<td>${Number(it.requiredQty) > 0 ? it.requiredQty : '-'}</td>` : ''}
      <td>${fmt(it.rate)} per ${escapeHtml(it.unit || 'unit')}</td>
      ${opts.showAmount ? `<td>${fmt(quotationAmount)}</td>` : ''}
    </tr>`;
  }).join('');

  const theadHtml = isInvoice
    ? `<tr><th>#</th><th class="product-col">Product</th><th>HSN</th><th>Qty</th><th>Rate</th><th>Per</th><th>GST%</th><th>Tax</th><th>Amount</th></tr>`
    : `<tr><th>#</th><th class="product-col">Product</th><th>Qty</th>${showRequired ? '<th>Required</th>' : ''}<th>Rate</th>${opts.showAmount ? '<th>Amount</th>' : ''}</tr>`;

  const taxRowsHtml = !opts.showTax ? '' : (interState
    ? `<div class="row"><span>IGST</span><span>${fmt(docData.igst)}</span></div>`
    : `<div class="row"><span>CGST</span><span>${fmt(docData.cgst)}</span></div><div class="row"><span>SGST</span><span>${fmt(docData.sgst)}</span></div>`);

  let bankHtml = '';
  if (isInvoice) {
    const includeSeal = docData.includeSeal !== false;
    const includeSignatory = docData.includeSignatory !== false;
    const signatoryHtml = buildSealSignatoryHtml(profile, includeSeal, includeSignatory);
    bankHtml = `
      <div class="doc-footer-block">
        <div>
          <h4 style="margin:0 0 6px;font-size:12px;color:#667085;text-transform:uppercase;">Bank Details</h4>
          <div>${escapeHtml(profile.bankName || 'Not set')}</div>
          <div>A/c No: ${escapeHtml(profile.bankAccountNo || '-')}</div>
          <div>IFSC: ${escapeHtml(profile.bankIFSC || '-')}</div>
          <div>Branch: ${escapeHtml(profile.bankBranch || '-')}</div>
        </div>
        ${signatoryHtml}
      </div>`;
  }

  const headRightHtml = isInvoice ? `
    <div class="doc-title">${docTitle}</div>
    <div>Invoice No: ${escapeHtml(docData.invoiceNo || '(will be assigned)')}</div>
    <div>Invoice Date: ${fmtDateShort(docData.date)}</div>
    <div>Challan No: ${escapeHtml(docData.challanNo || (docData.showChallanDash ? '-' : ''))}</div>
    <div>Challan Date: ${docData.challanDate ? fmtDateShort(docData.challanDate) : (docData.showChallanDash ? '-' : '')}</div>
  ` : `
    <div class="doc-title">${docTitle}</div>
    <div>Quote No: ${escapeHtml(docData.quotationNo || '(will be assigned)')}</div>
    <div>Quote Date: ${fmtDateShort(docData.date)}</div>
  `;

  container.innerHTML = `
    <div class="doc-head">
      <div class="doc-head-left">
        ${profile.logoDataUrl ? `<img class="doc-logo" src="${profile.logoDataUrl}">` : ''}
        <div>
          <div class="biz-title" style="color: ${sanitizeHexColor(profile.nameColor)};">${escapeHtml(profile.name || 'Your Business Name')}</div>
          <div>${formatAddressHtml(profile.address || '')}</div>
          ${profile.gstin ? `<div>GSTIN: ${escapeHtml(profile.gstin)}</div>` : ''}
        </div>
      </div>
      <div class="doc-head-right">${headRightHtml}</div>
    </div>
    <div class="bill-to">
      <h4>${isInvoice ? 'Bill To' : 'To'}</h4>
      <div>${escapeHtml(company ? company.name : '')}</div>
      <div>${escapeHtml(company ? company.address || '' : '')}</div>
      ${company && company.gstin ? `<div>GSTIN: ${escapeHtml(company.gstin)}</div>` : ''}
    </div>
    ${isInvoice ? `
    <div class="po-block">
      <div>PO No: ${escapeHtml(docData.poNumber || '')}</div>
      <div>PO Date: ${docData.poDate ? fmtDateShort(docData.poDate) : ''}</div>
    </div>` : ''}
    <table>
      <thead>${theadHtml}</thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="totals-box">
      ${opts.showSubtotal ? `<div class="row"><span>Subtotal</span><span>${fmt(docData.subtotal)}</span></div>` : ''}
      ${taxRowsHtml}
      ${opts.showGrandTotal ? `<div class="row grand"><span>Grand Total</span><span>${fmt(docData.total)}</span></div>` : ''}
      ${isInvoice && docData.isAdvancePayment ? `
        <div class="row"><span>Less: Advance Received</span><span>${fmt(docData.advanceAmount)}</span></div>
        <div class="row grand"><span>Balance Due</span><span>${fmt(docData.total - (Number(docData.advanceAmount) || 0))}</span></div>` : ''}
    </div>
    ${!isInvoice && docData.terms && docData.terms.length ? `
      <div class="doc-terms">
        <div class="doc-terms-title">Terms &amp; Conditions</div>
        <ol>${docData.terms.map(t => `<li>${escapeHtml(t)}</li>`).join('')}</ol>
      </div>` : ''}
    ${isInvoice ? `<div class="amount-words">Amount in Words: ${amountInWords(docData.total)}</div>` : ''}
    ${bankHtml}
    <div class="doc-address-footer">${formatAddressHtml((profile.footerText && profile.footerText.trim()) ? profile.footerText.trim() : [profile.name, profile.address].filter(Boolean).join(' | '))}</div>
  `;
}

$('#quotationNextBtn').addEventListener('click', () => {
  if (!ensureEditingRecordExists('quotation', $('#quotationId').value, Store.getQuotations())) return;
  if (!$('#quotationCompany').value) { toast('Select a company'); return; }
  if (!$('#quotationDate').value) { toast('Date is required'); return; }
  if (!draft.quotation.items.length) { toast('Add at least one line item'); return; }
  const [docData, company] = buildDocDataFromDraft('quotation', {
    quotationNo: getQuotationNoForDraft(),
    displayOptions: getQuotationDisplayOptions(),
    terms: getQuotationTerms(),
  });
  renderDocPreview($('#quotationPreviewContent'), docData, company, 'QUOTATION', false);
  showQuotationStep('preview');
});

$('#quotationEditBtn').addEventListener('click', () => showQuotationStep('form'));

function getQuotationDraftDoc() {
  return buildDocDataFromDraft('quotation', {
    quotationNo: getQuotationNoForDraft(),
    displayOptions: getQuotationDisplayOptions(),
    terms: getQuotationTerms(),
  });
}

$('#quotationDownloadBtn').addEventListener('click', () => {
  const [docData, company] = getQuotationDraftDoc();
  const doc = buildQuotationPdf(docData, company, Store.getProfile());
  doc.save(`${docData.quotationNo.replace(/\//g, '-')}.pdf`);
});

$('#quotationConfirmBtn').addEventListener('click', withErrorToast(async () => {
  if (blockIfViewer()) return;
  const isNew = !$('#quotationId').value;
  if (!ensureEditingRecordExists('quotation', $('#quotationId').value, Store.getQuotations())) return;
  const [docData] = getQuotationDraftDoc();
  if (isNew) {
    docData.quotationNo = await guardAgainstNumberCollision(
      [STORAGE_KEYS.quotations], docData.quotationNo,
      () => Store.getQuotations().map(q => q.quotationNo),
      getNextQuotationNo, 'Quotation No'
    );
  }
  Store.saveQuotation(docData);
  closeModal('quotationModal');
  renderQuotations();
  if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId);
  toast('Quotation saved');
}));

document.addEventListener('click', withErrorToast((e) => {
  const editId = e.target.getAttribute && e.target.getAttribute('data-edit-quotation');
  if (editId) {
    const q = Store.getQuotations().find(x => x.id === editId);
    draft.quotation = { items: JSON.parse(JSON.stringify(q.items)), terms: JSON.parse(JSON.stringify(q.terms || [])) };
    $('#quotationId').value = q.id;
    $('#quotationDate').value = q.date;
    populateProductPicker($('#quotationProductPicker'));
    populateCompanyDropdowns({ quotation: q.companyId });
    $('#quotationCompany').value = q.companyId;
    const opts = Object.assign({ showSubtotal: true, showTax: true, showGrandTotal: true, showAmount: false }, q.displayOptions || {});
    $('#quotationShowSubtotal').checked = opts.showSubtotal;
    $('#quotationShowTax').checked = opts.showTax;
    $('#quotationShowGrandTotal').checked = opts.showGrandTotal;
    $('#quotationShowAmount').checked = opts.showAmount;
    renderLineItems('quotation');
    renderQuotationTerms();
    showQuotationStep('form');
    openModal('quotationModal');
  }
  const duplicateId = e.target.getAttribute && e.target.getAttribute('data-duplicate-quotation');
  if (duplicateId) {
    const q = Store.getQuotations().find(x => x.id === duplicateId);
    draft.quotation = { items: JSON.parse(JSON.stringify(q.items)), terms: JSON.parse(JSON.stringify(q.terms || [])) };
    $('#quotationId').value = ''; // blank id: saves as a brand-new record, with a fresh QTN- number
    $('#quotationDate').value = q.date;
    populateProductPicker($('#quotationProductPicker'));
    populateCompanyDropdowns({ quotation: q.companyId });
    $('#quotationCompany').value = q.companyId;
    const opts = Object.assign({ showSubtotal: true, showTax: true, showGrandTotal: true, showAmount: false }, q.displayOptions || {});
    $('#quotationShowSubtotal').checked = opts.showSubtotal;
    $('#quotationShowTax').checked = opts.showTax;
    $('#quotationShowGrandTotal').checked = opts.showGrandTotal;
    $('#quotationShowAmount').checked = opts.showAmount;
    renderLineItems('quotation');
    renderQuotationTerms();
    showQuotationStep('form');
    openModal('quotationModal');
  }
  const pdfId = e.target.getAttribute && e.target.getAttribute('data-pdf-quotation');
  if (pdfId) {
    const q = Store.getQuotations().find(x => x.id === pdfId);
    const doc = buildQuotationPdf(q, resolveBillToCompany(q), resolveDocProfile(q));
    doc.save(`${q.quotationNo.replace(/\//g, '-')}.pdf`);
  }
  const emailId = e.target.getAttribute && e.target.getAttribute('data-email-quotation');
  if (emailId) {
    const q = Store.getQuotations().find(x => x.id === emailId);
    const doc = buildQuotationPdf(q, resolveBillToCompany(q), resolveDocProfile(q));
    return sendDocumentEmail('quotation', `${q.quotationNo.replace(/\//g, '-')}.pdf`, doc);
  }
  const delBtn = e.target.closest && e.target.closest('[data-delete-quotation]');
  const delId = delBtn ? delBtn.getAttribute('data-delete-quotation') : null;
  if (delId) {
    if (blockIfViewer()) return;
    if (blockDeleteIfNotAdmin()) return;
    if (confirm('Delete this quotation?')) { Store.deleteQuotation(delId); renderQuotations(); if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId); toast('Quotation deleted'); }
  }
}));

/* =====================================================================
   AMC QUOTATIONS
   A specialized quotation variant for Annual Maintenance Contracts.
   Stored in the SAME `quotations` array via the SAME Store.saveQuotation /
   getQuotations / deleteQuotation, tagged with isAMC: true — this is what
   makes it share the exact same QTN- numbering sequence as regular
   Quotations (getNextQuotationNo() needs no changes at all) while still
   being filterable into its own list/tab (renderQuotations() excludes
   isAMC records; renderAmcQuotations() below shows only them).

   Deliberately NOT built by extending renderLineItems/renderDocPreview/
   buildQuotationPdf with a third branch — this is a fully separate,
   dedicated implementation so the already-shipped Quotation feature is
   never touched. Only low-level generic helpers are reused: computeTotals,
   drawHeader/drawTotalsBlock/drawFooter (pdf.js), populateProductPicker,
   companiesStoreForKind, currentInterState, resolveBillToCompany/
   resolveDocProfile, pagination/sort, guardAgainstNumberCollision,
   getNextQuotationNo.

   Main items carry no qty/unit/requiredQty — an AMC line is a flat
   per-line Rate, not a quantity-based sale — so `amount` is kept equal to
   `rate` at all times (addAmcLineItemToDraft / the rate-field input
   listener below) purely so the unmodified, generic computeTotals(items,
   interState) — which sums item.amount when present, else qty*rate —
   keeps working with zero changes to gst.js.

   Consumables are a second, independent item list that is purely a
   reference price list: it never feeds Subtotal/Tax/Grand Total, and
   prints on its own forced-page-break PDF page as the last content
   section of the document (see buildAmcQuotationPdf in pdf.js).
===================================================================== */
function renderAmcQuotations() {
  const tbody = $('#amcQuotationsTbody');
  let quotations = Store.getQuotations().filter(q => q.isAMC).map(q => Object.assign({}, q, { _companyName: companyName(q.companyId) }));
  quotations = sortState.amcQuotations ? sortRows(quotations, 'amcQuotations') : quotations.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  if (!quotations.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="4">No AMC quotations yet.</td></tr>`;
    $('#amcQuotationsPagination').innerHTML = '';
    updateSortIndicators('amcQuotations');
    return;
  }
  const pageMeta = paginateRows(quotations, 'amcQuotations');
  tbody.innerHTML = pageMeta.pageRows.map(q => `
    <tr>
      <td>${escapeHtml(q.quotationNo)}</td>
      <td>${fmtDateShort(q.date)}</td>
      <td>${escapeHtml(q._companyName)}</td>
      <td><div class="actions-cell">
        <button class="btn btn-secondary btn-sm" data-edit-amcQuotation="${q.id}">Edit</button>
        <button class="btn btn-secondary btn-sm" data-duplicate-amcQuotation="${q.id}">Duplicate</button>
        <button class="btn btn-secondary btn-sm" data-pdf-amcQuotation="${q.id}">PDF</button>
        ${Store.getEmailTemplates().enabled ? `<button class="btn btn-secondary btn-sm" data-email-amcQuotation="${q.id}">Email</button>` : ''}
        ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-amcQuotation="${q.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
      </div></td>
    </tr>
  `).join('');
  $('#amcQuotationsPagination').innerHTML = renderPaginationBar('amcQuotations', pageMeta);
  updateSortIndicators('amcQuotations');
}

function resetAmcQuotationModal() {
  draft.amcQuotation = { items: [], consumables: [], terms: Store.getAmcTermsTemplates().map(t => t.text) };
  $('#amcQuotationId').value = '';
  $('#amcQuotationDate').value = todayISO();
  populateCompanyDropdowns();
  $('#amcQuotationCompany').value = '';
  $('#amcQuotationHeading').value = '';
  $('#amcQuotationConsumableHeading').value = 'Consumable Rates';
  $('#amcQuotationShowSubtotal').checked = false;
  $('#amcQuotationShowTax').checked = false;
  $('#amcQuotationShowGrandTotal').checked = false;
  populateProductPicker($('#amcQuotationProductPicker'));
  populateProductPicker($('#amcQuotationConsumableProductPicker'));
  renderAmcLineItems();
  renderAmcConsumables();
  renderAmcQuotationTerms();
  showAmcQuotationStep('form');
}

function addAmcLineItemToDraft(productId) {
  const product = Store.getProducts().find(p => p.id === productId);
  if (!product) return;
  const rate = product.rate;
  draft.amcQuotation.items.push({
    productId: product.id,
    name: product.name,
    rate,
    amount: rate,
    gstPercent: product.gstPercent,
    details: product.details || '',
  });
  renderAmcLineItems();
}

function addAmcConsumableToDraft(productId) {
  const product = Store.getProducts().find(p => p.id === productId);
  if (!product) return;
  draft.amcQuotation.consumables.push({
    productId: product.id,
    name: product.name,
    qty: 1,
    rate: product.rate,
    details: product.details || '',
  });
  renderAmcConsumables();
}

function renderAmcLineItems() {
  const tbody = $('#amcQuotationLineItemsBody');
  const items = draft.amcQuotation.items;
  if (!items.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="3">No line items added yet.</td></tr>`;
  } else {
    tbody.innerHTML = items.map((it, idx) => `
      <tr>
        <td>${escapeHtml(it.name)}</td>
        <td class="num-col"><input type="number" min="0" step="0.01" value="${it.rate}" data-amc-line-field="rate" data-amc-line-idx="${idx}"></td>
        <td><button type="button" class="remove-line" data-amc-remove-line="${idx}">&times;</button></td>
      </tr>
      <tr class="line-details-row">
        <td colspan="3"><textarea placeholder="Additional details for this line (optional)" data-amc-line-field="details" data-amc-line-idx="${idx}">${escapeHtml(it.details || '')}</textarea></td>
      </tr>`).join('');
  }
  renderAmcTotalsBox();
}

document.addEventListener('input', (e) => {
  const field = e.target.getAttribute('data-amc-line-field');
  if (!field) return;
  const idx = Number(e.target.getAttribute('data-amc-line-idx'));
  const it = draft.amcQuotation.items[idx];
  if (field === 'details') {
    it.details = e.target.value;
    return;
  }
  if (field === 'rate') {
    it.rate = Number(e.target.value) || 0;
    it.amount = it.rate;
    renderAmcTotalsBox();
  }
});

document.addEventListener('click', (e) => {
  if (!e.target.hasAttribute('data-amc-remove-line')) return;
  const idx = Number(e.target.getAttribute('data-amc-remove-line'));
  draft.amcQuotation.items.splice(idx, 1);
  renderAmcLineItems();
});

function renderAmcTotalsBox() {
  const interState = currentInterState('amcQuotation');
  const totals = computeTotals(draft.amcQuotation.items, interState);
  draft.amcQuotation.totals = totals;
  const box = $('#amcQuotationTotalsBox');
  const rows = [];
  rows.push(`<div class="row"><span>Subtotal</span><span>${fmt(totals.subtotal)}</span></div>`);
  if (interState) {
    rows.push(`<div class="row"><span>IGST</span><span>${fmt(totals.igst)}</span></div>`);
  } else {
    rows.push(`<div class="row"><span>CGST</span><span>${fmt(totals.cgst)}</span></div>`);
    rows.push(`<div class="row"><span>SGST</span><span>${fmt(totals.sgst)}</span></div>`);
  }
  rows.push(`<div class="row grand"><span>Grand Total</span><span>${fmt(totals.total)}</span></div>`);
  box.innerHTML = rows.join('');
}

$('#amcQuotationCompany').addEventListener('change', () => renderAmcTotalsBox());

function renderAmcConsumables() {
  const tbody = $('#amcQuotationConsumablesBody');
  const items = draft.amcQuotation.consumables;
  if (!items.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="4">No consumables added yet.</td></tr>`;
  } else {
    tbody.innerHTML = items.map((it, idx) => `
      <tr>
        <td>${escapeHtml(it.name)}</td>
        <td class="num-col"><input type="number" min="0" step="any" value="${it.qty}" data-amc-consumable-field="qty" data-amc-consumable-idx="${idx}"></td>
        <td class="num-col"><input type="number" min="0" step="0.01" value="${it.rate}" data-amc-consumable-field="rate" data-amc-consumable-idx="${idx}"></td>
        <td><button type="button" class="remove-line" data-amc-remove-consumable="${idx}">&times;</button></td>
      </tr>
      <tr class="line-details-row">
        <td colspan="4"><textarea placeholder="Additional details for this line (optional)" data-amc-consumable-field="details" data-amc-consumable-idx="${idx}">${escapeHtml(it.details || '')}</textarea></td>
      </tr>`).join('');
  }
}

document.addEventListener('input', (e) => {
  const field = e.target.getAttribute('data-amc-consumable-field');
  if (!field) return;
  const idx = Number(e.target.getAttribute('data-amc-consumable-idx'));
  const it = draft.amcQuotation.consumables[idx];
  if (field === 'details') { it.details = e.target.value; return; }
  it[field] = Number(e.target.value) || 0;
});

document.addEventListener('click', (e) => {
  if (!e.target.hasAttribute('data-amc-remove-consumable')) return;
  const idx = Number(e.target.getAttribute('data-amc-remove-consumable'));
  draft.amcQuotation.consumables.splice(idx, 1);
  renderAmcConsumables();
});

function renderAmcQuotationTerms() {
  const tbody = $('#amcQuotationTermsBody');
  const terms = draft.amcQuotation.terms || [];
  if (!terms.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="3">No terms added.</td></tr>`;
    return;
  }
  tbody.innerHTML = terms.map((t, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td><textarea data-amc-term-field data-amc-term-idx="${idx}">${escapeHtml(t)}</textarea></td>
      <td><button type="button" class="remove-line" data-amc-remove-term="${idx}">&times;</button></td>
    </tr>
  `).join('');
}

document.addEventListener('input', (e) => {
  if (!e.target.hasAttribute('data-amc-term-field')) return;
  const idx = Number(e.target.getAttribute('data-amc-term-idx'));
  draft.amcQuotation.terms[idx] = e.target.value;
});

document.addEventListener('click', (e) => {
  if (!e.target.hasAttribute('data-amc-remove-term')) return;
  const idx = Number(e.target.getAttribute('data-amc-remove-term'));
  draft.amcQuotation.terms.splice(idx, 1);
  renderAmcQuotationTerms();
});

$('#amcQuotationAddTermBtn').addEventListener('click', () => {
  draft.amcQuotation.terms = draft.amcQuotation.terms || [];
  draft.amcQuotation.terms.push('');
  renderAmcQuotationTerms();
  const textareas = $$('#amcQuotationTermsBody textarea');
  if (textareas.length) textareas[textareas.length - 1].focus();
});

function getAmcQuotationDisplayOptions() {
  return {
    showSubtotal: $('#amcQuotationShowSubtotal').checked,
    showTax: $('#amcQuotationShowTax').checked,
    showGrandTotal: $('#amcQuotationShowGrandTotal').checked,
  };
}

function getAmcQuotationNoForDraft() {
  const existingId = $('#amcQuotationId').value;
  if (existingId) {
    return Store.getQuotations().find(q => q.id === existingId).quotationNo;
  }
  return getNextQuotationNo();
}

function showAmcQuotationStep(step) {
  const isForm = step === 'form';
  $('#amcQuotationStepForm').style.display = isForm ? '' : 'none';
  $('#amcQuotationStepPreview').style.display = isForm ? 'none' : '';
  $('#amcQuotationStepLabel1').classList.toggle('active', isForm);
  $('#amcQuotationStepLabel2').classList.toggle('active', !isForm);
  $('#amcQuotationNextBtn').style.display = isForm ? '' : 'none';
  $('#amcQuotationEditBtn').style.display = isForm ? 'none' : '';
  $('#amcQuotationDownloadBtn').style.display = isForm ? 'none' : '';
  $('#amcQuotationConfirmBtn').style.display = isForm ? 'none' : '';
}

$('#btnAddAmcQuotation').addEventListener('click', () => {
  if (!Store.getCompanies().some(c => c.isSalesCompany) || !Store.getProducts().length) {
    toast('Add at least one product and company first');
    return;
  }
  resetAmcQuotationModal();
  openModal('amcQuotationModal');
});

$('#amcQuotationAddLineBtn').addEventListener('click', () => {
  const productId = $('#amcQuotationProductPicker').value;
  if (!productId) { toast('Select a product first'); return; }
  addAmcLineItemToDraft(productId);
});

$('#amcQuotationConsumableAddLineBtn').addEventListener('click', () => {
  const productId = $('#amcQuotationConsumableProductPicker').value;
  if (!productId) { toast('Select a product first'); return; }
  addAmcConsumableToDraft(productId);
});

function buildAmcQuotationDraftDoc(extra) {
  const companyId = $('#amcQuotationCompany').value;
  const company = companiesStoreForKind('amcQuotation').find(c => c.id === companyId);
  const totals = draft.amcQuotation.totals || computeTotals(draft.amcQuotation.items, currentInterState('amcQuotation'));
  const profile = Store.getProfile();
  const billToSnapshot = company ? { name: company.name, address: company.address || '', gstin: company.gstin || '' } : null;
  const profileSnapshot = {
    name: profile.name || '', address: profile.address || '', gstin: profile.gstin || '',
    bankName: profile.bankName || '', bankAccountNo: profile.bankAccountNo || '',
    bankIFSC: profile.bankIFSC || '', bankBranch: profile.bankBranch || '',
  };
  const docData = Object.assign({
    id: $('#amcQuotationId').value || undefined,
    isAMC: true,
    companyId,
    date: $('#amcQuotationDate').value,
    heading: $('#amcQuotationHeading').value,
    items: draft.amcQuotation.items,
    consumableHeading: $('#amcQuotationConsumableHeading').value,
    consumables: draft.amcQuotation.consumables,
    subtotal: totals.subtotal,
    cgst: totals.cgst,
    sgst: totals.sgst,
    igst: totals.igst,
    total: totals.total,
    billToSnapshot,
    profileSnapshot,
  }, extra || {});
  return [docData, company];
}

function getAmcQuotationDraftDoc() {
  return buildAmcQuotationDraftDoc({
    quotationNo: getAmcQuotationNoForDraft(),
    displayOptions: getAmcQuotationDisplayOptions(),
    terms: draft.amcQuotation.terms || [],
  });
}

function renderAmcQuotationPreview(container, docData, company) {
  const profile = Store.getProfile();
  const opts = Object.assign({ showSubtotal: true, showTax: true, showGrandTotal: true }, docData.displayOptions || {});
  const interState = isInterState(profile.gstin, company ? company.gstin : '');

  const rowsHtml = docData.items.map((it, idx) => {
    const detailsHtml = it.details ? `<div class="line-details">${escapeHtml(it.details)}</div>` : '';
    return `<tr>
      <td>${idx + 1}</td><td class="product-col">${escapeHtml(it.name)}${detailsHtml}</td>
      <td>${fmt(it.rate)}</td>
    </tr>`;
  }).join('');

  const taxRowsHtml = !opts.showTax ? '' : (interState
    ? `<div class="row"><span>IGST</span><span>${fmt(docData.igst)}</span></div>`
    : `<div class="row"><span>CGST</span><span>${fmt(docData.cgst)}</span></div><div class="row"><span>SGST</span><span>${fmt(docData.sgst)}</span></div>`);

  const consumableRowsHtml = (docData.consumables || []).map((it, idx) => {
    const detailsHtml = it.details ? `<div class="line-details">${escapeHtml(it.details)}</div>` : '';
    return `<tr>
      <td>${idx + 1}</td><td class="product-col">${escapeHtml(it.name)}${detailsHtml}</td>
      <td>${it.qty}</td><td>${fmt(it.rate)}</td>
    </tr>`;
  }).join('');

  container.innerHTML = `
    <div class="doc-head">
      <div class="doc-head-left">
        ${profile.logoDataUrl ? `<img class="doc-logo" src="${profile.logoDataUrl}">` : ''}
        <div>
          <div class="biz-title" style="color: ${sanitizeHexColor(profile.nameColor)};">${escapeHtml(profile.name || 'Your Business Name')}</div>
          <div>${formatAddressHtml(profile.address || '')}</div>
          ${profile.gstin ? `<div>GSTIN: ${escapeHtml(profile.gstin)}</div>` : ''}
        </div>
      </div>
      <div class="doc-head-right">
        <div class="doc-title">AMC QUOTATION</div>
        <div>Quote No: ${escapeHtml(docData.quotationNo || '(will be assigned)')}</div>
        <div>Quote Date: ${fmtDateShort(docData.date)}</div>
      </div>
    </div>
    <div class="bill-to">
      <h4>To</h4>
      <div>${escapeHtml(company ? company.name : '')}</div>
      <div>${escapeHtml(company ? company.address || '' : '')}</div>
      ${company && company.gstin ? `<div>GSTIN: ${escapeHtml(company.gstin)}</div>` : ''}
    </div>
    ${docData.heading ? `<div class="doc-heading-center">${escapeHtml(docData.heading)}</div>` : ''}
    <table>
      <thead><tr><th>#</th><th class="product-col">Product</th><th>Rate</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="totals-box">
      ${opts.showSubtotal ? `<div class="row"><span>Subtotal</span><span>${fmt(docData.subtotal)}</span></div>` : ''}
      ${taxRowsHtml}
      ${opts.showGrandTotal ? `<div class="row grand"><span>Grand Total</span><span>${fmt(docData.total)}</span></div>` : ''}
    </div>
    ${docData.terms && docData.terms.length ? `
      <div class="doc-terms">
        <div class="doc-terms-title">Terms &amp; Conditions</div>
        <ol>${docData.terms.map(t => `<li>${escapeHtml(t)}</li>`).join('')}</ol>
      </div>` : ''}
    <div class="doc-heading-center">${escapeHtml(docData.consumableHeading || 'Consumable Rates')}</div>
    <table>
      <thead><tr><th>#</th><th class="product-col">Product</th><th>Qty</th><th>Rate</th></tr></thead>
      <tbody>${consumableRowsHtml}</tbody>
    </table>
    <div class="doc-address-footer">${formatAddressHtml((profile.footerText && profile.footerText.trim()) ? profile.footerText.trim() : [profile.name, profile.address].filter(Boolean).join(' | '))}</div>
  `;
}

$('#amcQuotationNextBtn').addEventListener('click', () => {
  if (!ensureEditingRecordExists('amcQuotation', $('#amcQuotationId').value, Store.getQuotations())) return;
  if (!$('#amcQuotationCompany').value) { toast('Select a company'); return; }
  if (!$('#amcQuotationDate').value) { toast('Date is required'); return; }
  if (!draft.amcQuotation.items.length) { toast('Add at least one line item'); return; }
  const [docData, company] = getAmcQuotationDraftDoc();
  renderAmcQuotationPreview($('#amcQuotationPreviewContent'), docData, company);
  showAmcQuotationStep('preview');
});

$('#amcQuotationEditBtn').addEventListener('click', () => showAmcQuotationStep('form'));

$('#amcQuotationDownloadBtn').addEventListener('click', () => {
  const [docData, company] = getAmcQuotationDraftDoc();
  const doc = buildAmcQuotationPdf(docData, company, Store.getProfile());
  doc.save(`${docData.quotationNo.replace(/\//g, '-')}.pdf`);
});

$('#amcQuotationConfirmBtn').addEventListener('click', withErrorToast(async () => {
  if (blockIfViewer()) return;
  const isNew = !$('#amcQuotationId').value;
  if (!ensureEditingRecordExists('amcQuotation', $('#amcQuotationId').value, Store.getQuotations())) return;
  const [docData] = getAmcQuotationDraftDoc();
  if (isNew) {
    docData.quotationNo = await guardAgainstNumberCollision(
      [STORAGE_KEYS.quotations], docData.quotationNo,
      () => Store.getQuotations().map(q => q.quotationNo),
      getNextQuotationNo, 'Quotation No'
    );
  }
  Store.saveQuotation(docData);
  closeModal('amcQuotationModal');
  renderAmcQuotations();
  if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId);
  toast('AMC Quotation saved');
}));

/* Edit and Duplicate share this loader. Duplicate leaves #amcQuotationId blank,
   so the existing Confirm flow saves a brand-new record and
   getAmcQuotationNoForDraft() hands out the next QTN- number — same trick as
   the regular Quotation/Invoice/Service Report Duplicate. Everything else
   (heading, items, terms, consumables, display options) carries over. */
function loadAmcQuotationIntoModal(q, asDuplicate) {
  {
    draft.amcQuotation = {
      items: JSON.parse(JSON.stringify(q.items || [])),
      consumables: JSON.parse(JSON.stringify(q.consumables || [])),
      terms: JSON.parse(JSON.stringify(q.terms || [])),
    };
    $('#amcQuotationId').value = asDuplicate ? '' : q.id;
    $('#amcQuotationDate').value = q.date;
    $('#amcQuotationHeading').value = q.heading || '';
    $('#amcQuotationConsumableHeading').value = q.consumableHeading || 'Consumable Rates';
    populateProductPicker($('#amcQuotationProductPicker'));
    populateProductPicker($('#amcQuotationConsumableProductPicker'));
    populateCompanyDropdowns({ amcQuotation: q.companyId });
    $('#amcQuotationCompany').value = q.companyId;
    const opts = Object.assign({ showSubtotal: true, showTax: true, showGrandTotal: true }, q.displayOptions || {});
    $('#amcQuotationShowSubtotal').checked = opts.showSubtotal;
    $('#amcQuotationShowTax').checked = opts.showTax;
    $('#amcQuotationShowGrandTotal').checked = opts.showGrandTotal;
    renderAmcLineItems();
    renderAmcConsumables();
    renderAmcQuotationTerms();
    showAmcQuotationStep('form');
    openModal('amcQuotationModal');
  }
}

document.addEventListener('click', withErrorToast((e) => {
  const editId = e.target.getAttribute && e.target.getAttribute('data-edit-amcQuotation');
  if (editId) loadAmcQuotationIntoModal(Store.getQuotations().find(x => x.id === editId), false);
  const duplicateId = e.target.getAttribute && e.target.getAttribute('data-duplicate-amcQuotation');
  if (duplicateId) loadAmcQuotationIntoModal(Store.getQuotations().find(x => x.id === duplicateId), true);
  const pdfId = e.target.getAttribute && e.target.getAttribute('data-pdf-amcQuotation');
  if (pdfId) {
    const q = Store.getQuotations().find(x => x.id === pdfId);
    const doc = buildAmcQuotationPdf(q, resolveBillToCompany(q), resolveDocProfile(q));
    doc.save(`${q.quotationNo.replace(/\//g, '-')}.pdf`);
  }
  const emailId = e.target.getAttribute && e.target.getAttribute('data-email-amcQuotation');
  if (emailId) {
    const q = Store.getQuotations().find(x => x.id === emailId);
    const doc = buildAmcQuotationPdf(q, resolveBillToCompany(q), resolveDocProfile(q));
    // No AMC-specific Email Template exists; AMC reuses the Quotation Subject/Body.
    return sendDocumentEmail('quotation', `${q.quotationNo.replace(/\//g, '-')}.pdf`, doc);
  }
  const delBtn = e.target.closest && e.target.closest('[data-delete-amcQuotation]');
  const delId = delBtn ? delBtn.getAttribute('data-delete-amcQuotation') : null;
  if (delId) {
    if (blockIfViewer()) return;
    if (blockDeleteIfNotAdmin()) return;
    if (confirm('Delete this AMC quotation?')) { Store.deleteQuotation(delId); renderAmcQuotations(); if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId); toast('AMC Quotation deleted'); }
  }
}));

/* =====================================================================
   COMPLEX QUOTATION
   A separate copy of the AMC Quotation implementation above (kind
   'complexQuotation', flag isComplex, ids complexQuotation*, attributes
   data-cx-*), deliberately not a parameterized AMC so AMC's code paths stay
   untouched. Same storage (the shared quotations array, shared QTN-
   sequence), plus a block between Terms and Consumable Rates: a section
   Heading (starts a new PDF page), any number of tables each with their own
   Heading, and a single optional Note. Terms seed from the regular
   Quotation Terms & Conditions list. Email (reusing the Quotation email
   template) and Duplicate, like AMC.
===================================================================== */
function renderComplexQuotations() {
  const tbody = $('#complexQuotationsTbody');
  let quotations = Store.getQuotations().filter(q => q.isComplex).map(q => Object.assign({}, q, { _companyName: companyName(q.companyId) }));
  quotations = sortState.complexQuotations ? sortRows(quotations, 'complexQuotations') : quotations.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  if (!quotations.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="4">No complex quotations yet.</td></tr>`;
    $('#complexQuotationsPagination').innerHTML = '';
    updateSortIndicators('complexQuotations');
    return;
  }
  const pageMeta = paginateRows(quotations, 'complexQuotations');
  tbody.innerHTML = pageMeta.pageRows.map(q => `
    <tr>
      <td>${escapeHtml(q.quotationNo)}</td>
      <td>${fmtDateShort(q.date)}</td>
      <td>${escapeHtml(q._companyName)}</td>
      <td><div class="actions-cell">
        <button class="btn btn-secondary btn-sm" data-edit-complexQuotation="${q.id}">Edit</button>
        <button class="btn btn-secondary btn-sm" data-duplicate-complexQuotation="${q.id}">Duplicate</button>
        <button class="btn btn-secondary btn-sm" data-pdf-complexQuotation="${q.id}">PDF</button>
        ${Store.getEmailTemplates().enabled ? `<button class="btn btn-secondary btn-sm" data-email-complexQuotation="${q.id}">Email</button>` : ''}
        ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-complexQuotation="${q.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
      </div></td>
    </tr>
  `).join('');
  $('#complexQuotationsPagination').innerHTML = renderPaginationBar('complexQuotations', pageMeta);
  updateSortIndicators('complexQuotations');
}

function resetComplexQuotationModal() {
  draft.complexQuotation = { items: [], consumables: [], terms: Store.getTermsTemplates().map(t => t.text), tables: [] };
  $('#complexQuotationId').value = '';
  $('#complexQuotationDate').value = todayISO();
  populateCompanyDropdowns();
  $('#complexQuotationCompany').value = '';
  $('#complexQuotationHeading').value = '';
  $('#complexQuotationSectionHeading').value = '';
  $('#complexQuotationNote').value = '';
  $('#complexQuotationConsumableHeading').value = 'Consumable Rates';
  $('#complexQuotationShowSubtotal').checked = false;
  $('#complexQuotationShowTax').checked = false;
  $('#complexQuotationShowGrandTotal').checked = false;
  $('#complexQuotationNewTableRows').value = 2;
  $('#complexQuotationNewTableCols').value = 2;
  $('#complexQuotationNewTableHeader').checked = false;
  populateProductPicker($('#complexQuotationProductPicker'));
  populateProductPicker($('#complexQuotationConsumableProductPicker'));
  renderComplexLineItems();
  renderComplexConsumables();
  renderComplexQuotationTerms();
  renderComplexTables();
  showComplexQuotationStep('form');
}

function addComplexLineItemToDraft(productId) {
  const product = Store.getProducts().find(p => p.id === productId);
  if (!product) return;
  const rate = product.rate;
  draft.complexQuotation.items.push({
    productId: product.id,
    name: product.name,
    rate,
    amount: rate,
    gstPercent: product.gstPercent,
    details: product.details || '',
  });
  renderComplexLineItems();
}

function addComplexConsumableToDraft(productId) {
  const product = Store.getProducts().find(p => p.id === productId);
  if (!product) return;
  draft.complexQuotation.consumables.push({
    productId: product.id,
    name: product.name,
    qty: 1,
    rate: product.rate,
    details: product.details || '',
  });
  renderComplexConsumables();
}

function renderComplexLineItems() {
  const tbody = $('#complexQuotationLineItemsBody');
  const items = draft.complexQuotation.items;
  if (!items.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="3">No line items added yet.</td></tr>`;
  } else {
    tbody.innerHTML = items.map((it, idx) => `
      <tr>
        <td>${escapeHtml(it.name)}</td>
        <td class="num-col"><input type="number" min="0" step="0.01" value="${it.rate}" data-cx-line-field="rate" data-cx-line-idx="${idx}"></td>
        <td><button type="button" class="remove-line" data-cx-remove-line="${idx}">&times;</button></td>
      </tr>
      <tr class="line-details-row">
        <td colspan="3"><textarea placeholder="Additional details for this line (optional)" data-cx-line-field="details" data-cx-line-idx="${idx}">${escapeHtml(it.details || '')}</textarea></td>
      </tr>`).join('');
  }
  renderComplexTotalsBox();
}

document.addEventListener('input', (e) => {
  const field = e.target.getAttribute('data-cx-line-field');
  if (!field) return;
  const idx = Number(e.target.getAttribute('data-cx-line-idx'));
  const it = draft.complexQuotation.items[idx];
  if (field === 'details') {
    it.details = e.target.value;
    return;
  }
  if (field === 'rate') {
    it.rate = Number(e.target.value) || 0;
    it.amount = it.rate;
    renderComplexTotalsBox();
  }
});

document.addEventListener('click', (e) => {
  if (!e.target.hasAttribute('data-cx-remove-line')) return;
  const idx = Number(e.target.getAttribute('data-cx-remove-line'));
  draft.complexQuotation.items.splice(idx, 1);
  renderComplexLineItems();
});

function renderComplexTotalsBox() {
  const interState = currentInterState('complexQuotation');
  const totals = computeTotals(draft.complexQuotation.items, interState);
  draft.complexQuotation.totals = totals;
  const box = $('#complexQuotationTotalsBox');
  const rows = [];
  rows.push(`<div class="row"><span>Subtotal</span><span>${fmt(totals.subtotal)}</span></div>`);
  if (interState) {
    rows.push(`<div class="row"><span>IGST</span><span>${fmt(totals.igst)}</span></div>`);
  } else {
    rows.push(`<div class="row"><span>CGST</span><span>${fmt(totals.cgst)}</span></div>`);
    rows.push(`<div class="row"><span>SGST</span><span>${fmt(totals.sgst)}</span></div>`);
  }
  rows.push(`<div class="row grand"><span>Grand Total</span><span>${fmt(totals.total)}</span></div>`);
  box.innerHTML = rows.join('');
}

$('#complexQuotationCompany').addEventListener('change', () => renderComplexTotalsBox());

function renderComplexConsumables() {
  const tbody = $('#complexQuotationConsumablesBody');
  const items = draft.complexQuotation.consumables;
  if (!items.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="4">No consumables added yet.</td></tr>`;
  } else {
    tbody.innerHTML = items.map((it, idx) => `
      <tr>
        <td>${escapeHtml(it.name)}</td>
        <td class="num-col"><input type="number" min="0" step="any" value="${it.qty}" data-cx-consumable-field="qty" data-cx-consumable-idx="${idx}"></td>
        <td class="num-col"><input type="number" min="0" step="0.01" value="${it.rate}" data-cx-consumable-field="rate" data-cx-consumable-idx="${idx}"></td>
        <td><button type="button" class="remove-line" data-cx-remove-consumable="${idx}">&times;</button></td>
      </tr>
      <tr class="line-details-row">
        <td colspan="4"><textarea placeholder="Additional details for this line (optional)" data-cx-consumable-field="details" data-cx-consumable-idx="${idx}">${escapeHtml(it.details || '')}</textarea></td>
      </tr>`).join('');
  }
}

document.addEventListener('input', (e) => {
  const field = e.target.getAttribute('data-cx-consumable-field');
  if (!field) return;
  const idx = Number(e.target.getAttribute('data-cx-consumable-idx'));
  const it = draft.complexQuotation.consumables[idx];
  if (field === 'details') { it.details = e.target.value; return; }
  it[field] = Number(e.target.value) || 0;
});

document.addEventListener('click', (e) => {
  if (!e.target.hasAttribute('data-cx-remove-consumable')) return;
  const idx = Number(e.target.getAttribute('data-cx-remove-consumable'));
  draft.complexQuotation.consumables.splice(idx, 1);
  renderComplexConsumables();
});

function renderComplexQuotationTerms() {
  const tbody = $('#complexQuotationTermsBody');
  const terms = draft.complexQuotation.terms || [];
  if (!terms.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="3">No terms added.</td></tr>`;
    return;
  }
  tbody.innerHTML = terms.map((t, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td><textarea data-cx-term-field data-cx-term-idx="${idx}">${escapeHtml(t)}</textarea></td>
      <td><button type="button" class="remove-line" data-cx-remove-term="${idx}">&times;</button></td>
    </tr>
  `).join('');
}

document.addEventListener('input', (e) => {
  if (!e.target.hasAttribute('data-cx-term-field')) return;
  const idx = Number(e.target.getAttribute('data-cx-term-idx'));
  draft.complexQuotation.terms[idx] = e.target.value;
});

document.addEventListener('click', (e) => {
  if (!e.target.hasAttribute('data-cx-remove-term')) return;
  const idx = Number(e.target.getAttribute('data-cx-remove-term'));
  draft.complexQuotation.terms.splice(idx, 1);
  renderComplexQuotationTerms();
});

$('#complexQuotationAddTermBtn').addEventListener('click', () => {
  draft.complexQuotation.terms = draft.complexQuotation.terms || [];
  draft.complexQuotation.terms.push('');
  renderComplexQuotationTerms();
  const textareas = $$('#complexQuotationTermsBody textarea');
  if (textareas.length) textareas[textareas.length - 1].focus();
});

/* Free-form tables, each with its own centered Heading. Same grid editor
   look/limits as Service Report's tables (reusing makeEmptyFreeTable /
   resizeFreeTableData and the .free-table-* CSS) but with its own data-cx-*
   attributes, since Service Report's listeners are global and write to
   draft.serviceReport. */
function renderComplexTables() {
  const container = $('#complexQuotationTablesContainer');
  const tables = draft.complexQuotation.tables || [];
  if (!tables.length) {
    container.innerHTML = '<div style="color:var(--text-muted); padding:6px 0;">No tables added yet.</div>';
    return;
  }
  container.innerHTML = tables.map((t, tIdx) => `
    <div class="free-table-block">
      <div class="free-table-toolbar">
        <strong>Table ${tIdx + 1}</strong>
        <label>Rows <input type="number" min="1" max="50" value="${t.rows}" data-cx-table-rows="${tIdx}"></label>
        <label>Columns <input type="number" min="1" max="20" value="${t.cols}" data-cx-table-cols="${tIdx}"></label>
        <button type="button" class="btn btn-secondary btn-sm" data-cx-resize-table="${tIdx}">Resize</button>
        <label><input type="checkbox" data-cx-header-toggle="${tIdx}" ${t.hasHeader ? 'checked' : ''}> Header Row</label>
        <button type="button" class="btn btn-danger btn-sm" data-cx-remove-table="${tIdx}">Remove Table</button>
      </div>
      <div class="form-field" style="margin-bottom:8px;">
        <label>Table Heading (optional — bold, centered)</label>
        <input type="text" value="${escapeHtml(t.heading || '')}" data-cx-table-heading="${tIdx}" placeholder="Prints bold and centered above this table">
      </div>
      <table class="free-table-grid"><tbody>
        ${t.data.map((row, rIdx) => `<tr class="${t.hasHeader && rIdx === 0 ? 'header-row' : ''}">${row.map((cell, cIdx) => `<td><textarea data-cx-cell-table="${tIdx}" data-cx-cell-row="${rIdx}" data-cx-cell-col="${cIdx}">${escapeHtml(cell)}</textarea></td>`).join('')}</tr>`).join('')}
      </tbody></table>
    </div>`).join('');
}

document.addEventListener('input', (e) => {
  if (e.target.hasAttribute('data-cx-cell-table')) {
    const tIdx = Number(e.target.getAttribute('data-cx-cell-table'));
    const rIdx = Number(e.target.getAttribute('data-cx-cell-row'));
    const cIdx = Number(e.target.getAttribute('data-cx-cell-col'));
    draft.complexQuotation.tables[tIdx].data[rIdx][cIdx] = e.target.value;
  } else if (e.target.hasAttribute('data-cx-table-heading')) {
    draft.complexQuotation.tables[Number(e.target.getAttribute('data-cx-table-heading'))].heading = e.target.value;
  }
});

document.addEventListener('click', withErrorToast((e) => {
  const resizeBtn = e.target.closest && e.target.closest('[data-cx-resize-table]');
  if (resizeBtn) {
    const tIdx = Number(resizeBtn.getAttribute('data-cx-resize-table'));
    const table = draft.complexQuotation.tables[tIdx];
    const rows = Math.max(1, Math.min(50, Number($(`[data-cx-table-rows="${tIdx}"]`).value) || table.rows));
    const cols = Math.max(1, Math.min(20, Number($(`[data-cx-table-cols="${tIdx}"]`).value) || table.cols));
    resizeFreeTableData(table, rows, cols);
    renderComplexTables();
    return;
  }
  const removeBtn = e.target.closest && e.target.closest('[data-cx-remove-table]');
  if (removeBtn) {
    if (!confirm('Remove this table?')) return;
    draft.complexQuotation.tables.splice(Number(removeBtn.getAttribute('data-cx-remove-table')), 1);
    renderComplexTables();
  }
}));

document.addEventListener('change', (e) => {
  if (!e.target.hasAttribute('data-cx-header-toggle')) return;
  draft.complexQuotation.tables[Number(e.target.getAttribute('data-cx-header-toggle'))].hasHeader = e.target.checked;
  renderComplexTables();
});

$('#complexQuotationAddTableBtn').addEventListener('click', () => {
  const rows = Math.max(1, Math.min(50, Number($('#complexQuotationNewTableRows').value) || 2));
  const cols = Math.max(1, Math.min(20, Number($('#complexQuotationNewTableCols').value) || 2));
  const table = makeEmptyFreeTable(rows, cols, $('#complexQuotationNewTableHeader').checked);
  table.heading = '';
  draft.complexQuotation.tables.push(table);
  renderComplexTables();
});

function getComplexQuotationDisplayOptions() {
  return {
    showSubtotal: $('#complexQuotationShowSubtotal').checked,
    showTax: $('#complexQuotationShowTax').checked,
    showGrandTotal: $('#complexQuotationShowGrandTotal').checked,
  };
}

function getComplexQuotationNoForDraft() {
  const existingId = $('#complexQuotationId').value;
  if (existingId) {
    return Store.getQuotations().find(q => q.id === existingId).quotationNo;
  }
  return getNextQuotationNo();
}

function showComplexQuotationStep(step) {
  const isForm = step === 'form';
  $('#complexQuotationStepForm').style.display = isForm ? '' : 'none';
  $('#complexQuotationStepPreview').style.display = isForm ? 'none' : '';
  $('#complexQuotationStepLabel1').classList.toggle('active', isForm);
  $('#complexQuotationStepLabel2').classList.toggle('active', !isForm);
  $('#complexQuotationNextBtn').style.display = isForm ? '' : 'none';
  $('#complexQuotationEditBtn').style.display = isForm ? 'none' : '';
  $('#complexQuotationDownloadBtn').style.display = isForm ? 'none' : '';
  $('#complexQuotationConfirmBtn').style.display = isForm ? 'none' : '';
}

$('#btnAddComplexQuotation').addEventListener('click', () => {
  if (!Store.getCompanies().some(c => c.isSalesCompany) || !Store.getProducts().length) {
    toast('Add at least one product and company first');
    return;
  }
  resetComplexQuotationModal();
  openModal('complexQuotationModal');
});

$('#complexQuotationAddLineBtn').addEventListener('click', () => {
  const productId = $('#complexQuotationProductPicker').value;
  if (!productId) { toast('Select a product first'); return; }
  addComplexLineItemToDraft(productId);
});

$('#complexQuotationConsumableAddLineBtn').addEventListener('click', () => {
  const productId = $('#complexQuotationConsumableProductPicker').value;
  if (!productId) { toast('Select a product first'); return; }
  addComplexConsumableToDraft(productId);
});

function buildComplexQuotationDraftDoc(extra) {
  const companyId = $('#complexQuotationCompany').value;
  const company = companiesStoreForKind('complexQuotation').find(c => c.id === companyId);
  const totals = draft.complexQuotation.totals || computeTotals(draft.complexQuotation.items, currentInterState('complexQuotation'));
  const profile = Store.getProfile();
  const billToSnapshot = company ? { name: company.name, address: company.address || '', gstin: company.gstin || '' } : null;
  const profileSnapshot = {
    name: profile.name || '', address: profile.address || '', gstin: profile.gstin || '',
    bankName: profile.bankName || '', bankAccountNo: profile.bankAccountNo || '',
    bankIFSC: profile.bankIFSC || '', bankBranch: profile.bankBranch || '',
  };
  const docData = Object.assign({
    id: $('#complexQuotationId').value || undefined,
    isComplex: true,
    companyId,
    date: $('#complexQuotationDate').value,
    heading: $('#complexQuotationHeading').value,
    items: draft.complexQuotation.items,
    sectionHeading: $('#complexQuotationSectionHeading').value,
    tables: JSON.parse(JSON.stringify(draft.complexQuotation.tables || [])),
    note: $('#complexQuotationNote').value,
    consumableHeading: $('#complexQuotationConsumableHeading').value,
    consumables: draft.complexQuotation.consumables,
    subtotal: totals.subtotal,
    cgst: totals.cgst,
    sgst: totals.sgst,
    igst: totals.igst,
    total: totals.total,
    billToSnapshot,
    profileSnapshot,
  }, extra || {});
  return [docData, company];
}

function getComplexQuotationDraftDoc() {
  return buildComplexQuotationDraftDoc({
    quotationNo: getComplexQuotationNoForDraft(),
    displayOptions: getComplexQuotationDisplayOptions(),
    terms: draft.complexQuotation.terms || [],
  });
}

function renderComplexQuotationPreview(container, docData, company) {
  const profile = Store.getProfile();
  const opts = Object.assign({ showSubtotal: true, showTax: true, showGrandTotal: true }, docData.displayOptions || {});
  const interState = isInterState(profile.gstin, company ? company.gstin : '');

  const rowsHtml = docData.items.map((it, idx) => {
    const detailsHtml = it.details ? `<div class="line-details">${escapeHtml(it.details)}</div>` : '';
    return `<tr>
      <td>${idx + 1}</td><td class="product-col">${escapeHtml(it.name)}${detailsHtml}</td>
      <td>${fmt(it.rate)}</td>
    </tr>`;
  }).join('');

  const taxRowsHtml = !opts.showTax ? '' : (interState
    ? `<div class="row"><span>IGST</span><span>${fmt(docData.igst)}</span></div>`
    : `<div class="row"><span>CGST</span><span>${fmt(docData.cgst)}</span></div><div class="row"><span>SGST</span><span>${fmt(docData.sgst)}</span></div>`);

  const consumableRowsHtml = (docData.consumables || []).map((it, idx) => {
    const detailsHtml = it.details ? `<div class="line-details">${escapeHtml(it.details)}</div>` : '';
    return `<tr>
      <td>${idx + 1}</td><td class="product-col">${escapeHtml(it.name)}${detailsHtml}</td>
      <td>${it.qty}</td><td>${fmt(it.rate)}</td>
    </tr>`;
  }).join('');

  const tablesHtml = (docData.tables || []).map(t => `
    ${t.heading ? `<div class="doc-heading-center">${escapeHtml(t.heading)}</div>` : ''}
    <table class="doc-free-table"><tbody>
      ${t.data.map((row, rIdx) => `<tr class="${t.hasHeader && rIdx === 0 ? 'header-row' : ''}">${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}
    </tbody></table>`).join('');

  container.innerHTML = `
    <div class="doc-head">
      <div class="doc-head-left">
        ${profile.logoDataUrl ? `<img class="doc-logo" src="${profile.logoDataUrl}">` : ''}
        <div>
          <div class="biz-title" style="color: ${sanitizeHexColor(profile.nameColor)};">${escapeHtml(profile.name || 'Your Business Name')}</div>
          <div>${formatAddressHtml(profile.address || '')}</div>
          ${profile.gstin ? `<div>GSTIN: ${escapeHtml(profile.gstin)}</div>` : ''}
        </div>
      </div>
      <div class="doc-head-right">
        <div class="doc-title">QUOTATION</div>
        <div>Quote No: ${escapeHtml(docData.quotationNo || '(will be assigned)')}</div>
        <div>Quote Date: ${fmtDateShort(docData.date)}</div>
      </div>
    </div>
    <div class="bill-to">
      <h4>To</h4>
      <div>${escapeHtml(company ? company.name : '')}</div>
      <div>${escapeHtml(company ? company.address || '' : '')}</div>
      ${company && company.gstin ? `<div>GSTIN: ${escapeHtml(company.gstin)}</div>` : ''}
    </div>
    ${docData.heading ? `<div class="doc-heading-center">${escapeHtml(docData.heading)}</div>` : ''}
    <table>
      <thead><tr><th>#</th><th class="product-col">Product</th><th>Rate</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="totals-box">
      ${opts.showSubtotal ? `<div class="row"><span>Subtotal</span><span>${fmt(docData.subtotal)}</span></div>` : ''}
      ${taxRowsHtml}
      ${opts.showGrandTotal ? `<div class="row grand"><span>Grand Total</span><span>${fmt(docData.total)}</span></div>` : ''}
    </div>
    ${docData.terms && docData.terms.length ? `
      <div class="doc-terms">
        <div class="doc-terms-title">Terms &amp; Conditions</div>
        <ol>${docData.terms.map(t => `<li>${escapeHtml(t)}</li>`).join('')}</ol>
      </div>` : ''}
    ${docData.sectionHeading ? `<div class="doc-heading-center" style="margin-top:20px;">${escapeHtml(docData.sectionHeading)}</div>` : ''}
    ${tablesHtml}
    ${docData.note && docData.note.trim() ? `<div class="doc-paragraph">${escapeHtml(docData.note)}</div>` : ''}
    <div class="doc-heading-center">${escapeHtml(docData.consumableHeading || 'Consumable Rates')}</div>
    <table>
      <thead><tr><th>#</th><th class="product-col">Product</th><th>Qty</th><th>Rate</th></tr></thead>
      <tbody>${consumableRowsHtml}</tbody>
    </table>
    <div class="doc-address-footer">${formatAddressHtml((profile.footerText && profile.footerText.trim()) ? profile.footerText.trim() : [profile.name, profile.address].filter(Boolean).join(' | '))}</div>
  `;
}

$('#complexQuotationNextBtn').addEventListener('click', () => {
  if (!ensureEditingRecordExists('complexQuotation', $('#complexQuotationId').value, Store.getQuotations())) return;
  if (!$('#complexQuotationCompany').value) { toast('Select a company'); return; }
  if (!$('#complexQuotationDate').value) { toast('Date is required'); return; }
  if (!draft.complexQuotation.items.length) { toast('Add at least one line item'); return; }
  const [docData, company] = getComplexQuotationDraftDoc();
  renderComplexQuotationPreview($('#complexQuotationPreviewContent'), docData, company);
  showComplexQuotationStep('preview');
});

$('#complexQuotationEditBtn').addEventListener('click', () => showComplexQuotationStep('form'));

$('#complexQuotationDownloadBtn').addEventListener('click', () => {
  const [docData, company] = getComplexQuotationDraftDoc();
  const doc = buildComplexQuotationPdf(docData, company, Store.getProfile());
  doc.save(`${docData.quotationNo.replace(/\//g, '-')}.pdf`);
});

$('#complexQuotationConfirmBtn').addEventListener('click', withErrorToast(async () => {
  if (blockIfViewer()) return;
  const isNew = !$('#complexQuotationId').value;
  if (!ensureEditingRecordExists('complexQuotation', $('#complexQuotationId').value, Store.getQuotations())) return;
  const [docData] = getComplexQuotationDraftDoc();
  if (isNew) {
    docData.quotationNo = await guardAgainstNumberCollision(
      [STORAGE_KEYS.quotations], docData.quotationNo,
      () => Store.getQuotations().map(q => q.quotationNo),
      getNextQuotationNo, 'Quotation No'
    );
  }
  Store.saveQuotation(docData);
  closeModal('complexQuotationModal');
  renderComplexQuotations();
  if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId);
  toast('Complex Quotation saved');
}));

/* Edit and Duplicate share this loader — Duplicate leaves the id blank so the
   existing Confirm flow saves a brand-new record with the next QTN- number
   (see loadAmcQuotationIntoModal). */
function loadComplexQuotationIntoModal(q, asDuplicate) {
  {
    draft.complexQuotation = {
      items: JSON.parse(JSON.stringify(q.items || [])),
      consumables: JSON.parse(JSON.stringify(q.consumables || [])),
      terms: JSON.parse(JSON.stringify(q.terms || [])),
      tables: JSON.parse(JSON.stringify(q.tables || [])),
    };
    $('#complexQuotationId').value = asDuplicate ? '' : q.id;
    $('#complexQuotationDate').value = q.date;
    $('#complexQuotationHeading').value = q.heading || '';
    $('#complexQuotationSectionHeading').value = q.sectionHeading || '';
    $('#complexQuotationNote').value = q.note || '';
    $('#complexQuotationConsumableHeading').value = q.consumableHeading || 'Consumable Rates';
    populateProductPicker($('#complexQuotationProductPicker'));
    populateProductPicker($('#complexQuotationConsumableProductPicker'));
    populateCompanyDropdowns({ complexQuotation: q.companyId });
    $('#complexQuotationCompany').value = q.companyId;
    const opts = Object.assign({ showSubtotal: true, showTax: true, showGrandTotal: true }, q.displayOptions || {});
    $('#complexQuotationShowSubtotal').checked = opts.showSubtotal;
    $('#complexQuotationShowTax').checked = opts.showTax;
    $('#complexQuotationShowGrandTotal').checked = opts.showGrandTotal;
    renderComplexLineItems();
    renderComplexConsumables();
    renderComplexQuotationTerms();
    renderComplexTables();
    showComplexQuotationStep('form');
    openModal('complexQuotationModal');
  }
}

document.addEventListener('click', withErrorToast((e) => {
  const editId = e.target.getAttribute && e.target.getAttribute('data-edit-complexQuotation');
  if (editId) loadComplexQuotationIntoModal(Store.getQuotations().find(x => x.id === editId), false);
  const duplicateId = e.target.getAttribute && e.target.getAttribute('data-duplicate-complexQuotation');
  if (duplicateId) loadComplexQuotationIntoModal(Store.getQuotations().find(x => x.id === duplicateId), true);
  const pdfId = e.target.getAttribute && e.target.getAttribute('data-pdf-complexQuotation');
  if (pdfId) {
    const q = Store.getQuotations().find(x => x.id === pdfId);
    const doc = buildComplexQuotationPdf(q, resolveBillToCompany(q), resolveDocProfile(q));
    doc.save(`${q.quotationNo.replace(/\//g, '-')}.pdf`);
  }
  const emailId = e.target.getAttribute && e.target.getAttribute('data-email-complexQuotation');
  if (emailId) {
    const q = Store.getQuotations().find(x => x.id === emailId);
    const doc = buildComplexQuotationPdf(q, resolveBillToCompany(q), resolveDocProfile(q));
    return sendDocumentEmail('quotation', `${q.quotationNo.replace(/\//g, '-')}.pdf`, doc);
  }
  const delBtn = e.target.closest && e.target.closest('[data-delete-complexQuotation]');
  const delId = delBtn ? delBtn.getAttribute('data-delete-complexQuotation') : null;
  if (delId) {
    if (blockIfViewer()) return;
    if (blockDeleteIfNotAdmin()) return;
    if (confirm('Delete this complex quotation?')) { Store.deleteQuotation(delId); renderComplexQuotations(); if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId); toast('Complex Quotation deleted'); }
  }
}));

/* =====================================================================
   INVOICES
===================================================================== */
function paymentStatusBadge(inv) {
  if (!inv.payment || !inv.payment.received) return `<span class="badge badge-muted">Unpaid</span>`;
  if (inv.payment.shortfallType === 'tds' && inv.payment.shortfallAmount > 0.009) {
    return `<span class="badge badge-success">TDS Deducted</span>`;
  }
  if (inv.payment.shortfallAmount > 0.009) {
    return `<span class="badge badge-warning">Partially Paid</span>`;
  }
  return `<span class="badge badge-success">Paid</span>`;
}

function renderInvoices() {
  const tbody = $('#invoicesTbody');
  let invoices = Store.getInvoices().map(inv => Object.assign({}, inv, {
    _companyName: companyName(inv.companyId),
    _gst: (Number(inv.cgst) || 0) + (Number(inv.sgst) || 0) + (Number(inv.igst) || 0),
    _status: paymentStatusText(inv),
  }));
  invoices = sortState.invoices ? sortRows(invoices, 'invoices') : invoices.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  if (!invoices.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="9">No invoices yet.</td></tr>`;
    $('#invoicesPagination').innerHTML = '';
    updateSortIndicators('invoices');
    return;
  }
  const pageMeta = paginateRows(invoices, 'invoices');
  tbody.innerHTML = pageMeta.pageRows.map(inv => `
    <tr>
      <td>${escapeHtml(inv.invoiceNo)}${inv.isProforma ? ' <span class="badge badge-muted">Proforma</span>' : ''}</td>
      <td>${escapeHtml(inv.challanNo || '-')}</td>
      <td>${fmtDateShort(inv.date)}</td>
      <td>${escapeHtml(inv._companyName)}</td>
      <td>${fmt(inv.subtotal)}</td>
      <td>${fmt(inv._gst)}</td>
      <td>${fmt(inv.total)}</td>
      <td>${paymentStatusBadge(inv)}</td>
      <td>${invoiceActionsCellHtml(inv)}</td>
    </tr>
  `).join('');
  $('#invoicesPagination').innerHTML = renderPaginationBar('invoices', pageMeta);
  updateSortIndicators('invoices');
}

function resetInvoiceModal() {
  draft.invoice = { items: [] };
  $('#invoiceId').value = '';
  $('#invoiceDate').value = todayISO();
  populateCompanyDropdowns();
  $('#invoiceCompany').value = '';
  $('#invoiceNo').value = getNextInvoiceNo();
  $('#invoiceChallanNo').value = getNextChallanNo();
  $('#invoiceChallanDate').value = todayISO();
  $('#invoiceChallanNo').disabled = false;
  $('#invoiceChallanDate').disabled = false;
  $('#invoicePoNumber').value = '';
  $('#invoicePoDate').value = '';
  $('#invoiceIncludeSeal').checked = true;
  $('#invoiceIncludeSignatory').checked = true;
  $('#invoiceShowChallanDash').checked = false;
  $('#invoiceIsProforma').checked = false;
  $('#invoiceIsAdvancePayment').checked = false;
  $('#invoiceIsAdvancePayment').disabled = false;
  $('#invoiceAdvanceAmount').value = '';
  $('#invoiceAdvanceAmountRow').style.display = 'none';
  $('#invoiceNoLabel').textContent = 'Invoice No';
  populateProductPicker($('#invoiceProductPicker'));
  renderLineItems('invoice');
  showInvoiceStep('form');
}

$('#invoiceIsProforma').addEventListener('change', () => {
  const isProforma = $('#invoiceIsProforma').checked;
  $('#invoiceNoLabel').textContent = isProforma ? 'Proforma Invoice No' : 'Invoice No';
  if (!$('#invoiceId').value) { // only auto-renumber a brand-new invoice, never an edit
    $('#invoiceNo').value = isProforma ? getNextProformaInvoiceNo() : getNextInvoiceNo();
  }
  $('#invoiceIsAdvancePayment').disabled = isProforma;
  if (isProforma && $('#invoiceIsAdvancePayment').checked) {
    $('#invoiceIsAdvancePayment').checked = false;
    $('#invoiceAdvanceAmount').value = '';
    $('#invoiceAdvanceAmountRow').style.display = 'none';
    renderTotalsBox('invoice');
  }
});

$('#invoiceIsAdvancePayment').addEventListener('change', () => {
  $('#invoiceAdvanceAmountRow').style.display = $('#invoiceIsAdvancePayment').checked ? '' : 'none';
  if (!$('#invoiceIsAdvancePayment').checked) $('#invoiceAdvanceAmount').value = '';
  renderTotalsBox('invoice');
});

$('#invoiceAdvanceAmount').addEventListener('input', () => renderTotalsBox('invoice'));

$('#invoiceShowChallanDash').addEventListener('change', () => {
  const checked = $('#invoiceShowChallanDash').checked;
  $('#invoiceChallanNo').disabled = checked;
  $('#invoiceChallanDate').disabled = checked;
  if (checked) {
    $('#invoiceChallanNo').value = '';
    $('#invoiceChallanDate').value = '';
  } else {
    $('#invoiceChallanNo').value = getNextChallanNo();
    $('#invoiceChallanDate').value = todayISO();
  }
});

function showInvoiceStep(step) {
  const isForm = step === 'form';
  $('#invoiceStepForm').style.display = isForm ? '' : 'none';
  $('#invoiceStepPreview').style.display = isForm ? 'none' : '';
  $('#invoiceStepLabel1').classList.toggle('active', isForm);
  $('#invoiceStepLabel2').classList.toggle('active', !isForm);
  $('#invoiceNextBtn').style.display = isForm ? '' : 'none';
  $('#invoiceEditBtn').style.display = isForm ? 'none' : '';
  $('#invoiceDownloadBtn').style.display = isForm ? 'none' : '';
  $('#invoiceConfirmBtn').style.display = isForm ? 'none' : '';
}

$('#btnAddInvoice').addEventListener('click', () => {
  if (!Store.getCompanies().some(c => c.isSalesCompany) || !Store.getProducts().length) {
    toast('Add at least one product and company first');
    return;
  }
  resetInvoiceModal();
  openModal('invoiceModal');
});

$('#invoiceAddLineBtn').addEventListener('click', () => {
  const productId = $('#invoiceProductPicker').value;
  if (!productId) { toast('Select a product first'); return; }
  addLineItemToDraft('invoice', productId);
});

function getInvoiceDraftDoc() {
  return buildDocDataFromDraft('invoice', {
    invoiceNo: $('#invoiceNo').value.trim(),
    challanNo: $('#invoiceChallanNo').value.trim(),
    challanDate: $('#invoiceChallanDate').value,
    poNumber: $('#invoicePoNumber').value.trim(),
    poDate: $('#invoicePoDate').value,
    includeSeal: $('#invoiceIncludeSeal').checked,
    includeSignatory: $('#invoiceIncludeSignatory').checked,
    showChallanDash: $('#invoiceShowChallanDash').checked,
    isProforma: $('#invoiceIsProforma').checked,
    isAdvancePayment: $('#invoiceIsAdvancePayment').checked,
    advanceAmount: $('#invoiceIsAdvancePayment').checked ? (Number($('#invoiceAdvanceAmount').value) || 0) : null,
  });
}

$('#invoiceNextBtn').addEventListener('click', () => {
  if (!$('#invoiceCompany').value) { toast('Select a company'); return; }
  if (!$('#invoiceDate').value) { toast('Invoice Date is required'); return; }
  if (!draft.invoice.items.length) { toast('Add at least one line item'); return; }
  if (!$('#invoiceNo').value.trim()) { toast('Invoice No is required'); return; }
  if ($('#invoiceIsAdvancePayment').checked && !(Number($('#invoiceAdvanceAmount').value) > 0)) {
    toast('Advance Amount is required');
    return;
  }
  const [docData, company] = getInvoiceDraftDoc();
  docData.amountInWords = amountInWords(docData.total);
  renderDocPreview($('#invoicePreviewContent'), docData, company, docData.isProforma ? 'PROFORMA INVOICE' : 'TAX INVOICE', true);
  showInvoiceStep('preview');
});

$('#invoiceEditBtn').addEventListener('click', () => showInvoiceStep('form'));

$('#invoiceDownloadBtn').addEventListener('click', () => {
  const [docData, company] = getInvoiceDraftDoc();
  docData.amountInWords = amountInWords(docData.total);
  const doc = buildInvoicePdf(docData, company, Store.getProfile());
  doc.save(`${docData.invoiceNo.replace(/\//g, '-')}.pdf`);
});

$('#invoiceConfirmBtn').addEventListener('click', withErrorToast(async () => {
  if (blockIfViewer()) return;
  const isNew = !$('#invoiceId').value;
  if (!ensureEditingRecordExists('invoice', $('#invoiceId').value, Store.getInvoices())) return;
  const [docData] = getInvoiceDraftDoc();
  docData.amountInWords = amountInWords(docData.total);
  if (isNew) {
    if (docData.isAdvancePayment && docData.advanceAmount > 0) {
      const shortfall = docData.total - docData.advanceAmount;
      docData.payment = {
        received: true,
        amountReceived: docData.advanceAmount,
        paymentDate: docData.date,
        shortfallType: shortfall > 0.009 ? 'pending' : null,
        shortfallAmount: shortfall > 0.009 ? shortfall : 0,
      };
    } else {
      docData.payment = { received: false, amountReceived: null, paymentDate: null, shortfallType: null, shortfallAmount: 0 };
    }
    docData.invoiceNo = await guardAgainstNumberCollision(
      [STORAGE_KEYS.invoices], docData.invoiceNo,
      () => Store.getInvoices().map(i => i.invoiceNo),
      docData.isProforma ? getNextProformaInvoiceNo : getNextInvoiceNo, 'Invoice No'
    );
    if (docData.challanNo) {
      docData.challanNo = await guardAgainstNumberCollision(
        [STORAGE_KEYS.invoices], docData.challanNo,
        () => Store.getInvoices().map(i => i.challanNo).filter(Boolean),
        getNextChallanNo, 'Challan No'
      );
    }
  } else {
    const existing = Store.getInvoices().find(i => i.id === docData.id);
    if (Store.getInvoices().some(i => i.id !== docData.id && i.invoiceNo === docData.invoiceNo)) {
      toast(`Invoice No "${docData.invoiceNo}" is already used by another invoice.`);
      return;
    }
    if (docData.challanNo && Store.getInvoices().some(i => i.id !== docData.id && i.challanNo === docData.challanNo)) {
      toast(`Challan No "${docData.challanNo}" is already used by another invoice.`);
      return;
    }
    // Preserve the recorded amountReceived/paymentDate/received exactly as they
    // are, but recompute the derived shortfall against this edit's (possibly
    // changed) total — otherwise a stale shortfallAmount from before the edit
    // lingers and disagrees with the invoice's own new balance.
    const payment = Object.assign({}, existing.payment);
    if (payment.received) {
      const amountReceived = Number(payment.amountReceived) || 0;
      const shortfall = docData.total - amountReceived;
      payment.shortfallAmount = shortfall > 0.009 ? shortfall : 0;
      payment.shortfallType = shortfall > 0.009 ? (payment.shortfallType || 'pending') : null;
    }
    docData.payment = payment;
  }
  Store.saveInvoice(docData);
  closeModal('invoiceModal');
  renderInvoices();
  renderPayments();
  renderSalesByCompany();
  renderMissingPurchaseEntries();
  renderMissingInvoiceEntries();
  if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId);
  toast('Invoice saved');
}));

document.addEventListener('click', withErrorToast((e) => {
  const editId = e.target.getAttribute && e.target.getAttribute('data-edit-invoice');
  if (editId) {
    const inv = Store.getInvoices().find(x => x.id === editId);
    draft.invoice = { items: JSON.parse(JSON.stringify(inv.items)) };
    $('#invoiceId').value = inv.id;
    $('#invoiceDate').value = inv.date;
    $('#invoiceNo').value = inv.invoiceNo;
    $('#invoiceChallanNo').value = inv.challanNo || '';
    $('#invoiceChallanDate').value = inv.challanDate || '';
    $('#invoicePoNumber').value = inv.poNumber || '';
    $('#invoicePoDate').value = inv.poDate || '';
    $('#invoiceIncludeSeal').checked = inv.includeSeal !== false;
    $('#invoiceIncludeSignatory').checked = inv.includeSignatory !== false;
    $('#invoiceShowChallanDash').checked = !!inv.showChallanDash;
    $('#invoiceChallanNo').disabled = !!inv.showChallanDash;
    $('#invoiceChallanDate').disabled = !!inv.showChallanDash;
    $('#invoiceIsProforma').checked = !!inv.isProforma;
    $('#invoiceNoLabel').textContent = inv.isProforma ? 'Proforma Invoice No' : 'Invoice No';
    $('#invoiceIsAdvancePayment').checked = !!inv.isAdvancePayment;
    $('#invoiceIsAdvancePayment').disabled = !!inv.isProforma;
    $('#invoiceAdvanceAmount').value = inv.advanceAmount != null ? inv.advanceAmount : '';
    $('#invoiceAdvanceAmountRow').style.display = inv.isAdvancePayment ? '' : 'none';
    populateProductPicker($('#invoiceProductPicker'));
    populateCompanyDropdowns({ invoice: inv.companyId });
    $('#invoiceCompany').value = inv.companyId;
    renderLineItems('invoice');
    showInvoiceStep('form');
    openModal('invoiceModal');
  }
  const duplicateId = e.target.getAttribute && e.target.getAttribute('data-duplicate-invoice');
  if (duplicateId) {
    const inv = Store.getInvoices().find(x => x.id === duplicateId);
    draft.invoice = { items: JSON.parse(JSON.stringify(inv.items)) };
    $('#invoiceId').value = ''; // blank id: saves as a brand-new record
    $('#invoiceDate').value = inv.date;
    $('#invoiceIsProforma').checked = !!inv.isProforma;
    $('#invoiceNoLabel').textContent = inv.isProforma ? 'Proforma Invoice No' : 'Invoice No';
    $('#invoiceNo').value = inv.isProforma ? getNextProformaInvoiceNo() : getNextInvoiceNo();
    // Challan is always fresh-like-Add on Duplicate, never carried over from the source invoice.
    $('#invoiceChallanNo').value = getNextChallanNo();
    $('#invoiceChallanDate').value = todayISO();
    $('#invoiceShowChallanDash').checked = false;
    $('#invoiceChallanNo').disabled = false;
    $('#invoiceChallanDate').disabled = false;
    $('#invoicePoNumber').value = inv.poNumber || '';
    $('#invoicePoDate').value = inv.poDate || '';
    $('#invoiceIncludeSeal').checked = inv.includeSeal !== false;
    $('#invoiceIncludeSignatory').checked = inv.includeSignatory !== false;
    // Payment/advance state is never carried over — a duplicate never inherits "already paid".
    $('#invoiceIsAdvancePayment').checked = false;
    $('#invoiceIsAdvancePayment').disabled = !!inv.isProforma;
    $('#invoiceAdvanceAmount').value = '';
    $('#invoiceAdvanceAmountRow').style.display = 'none';
    populateProductPicker($('#invoiceProductPicker'));
    populateCompanyDropdowns({ invoice: inv.companyId });
    $('#invoiceCompany').value = inv.companyId;
    renderLineItems('invoice');
    showInvoiceStep('form');
    openModal('invoiceModal');
  }
  const pdfId = e.target.getAttribute && e.target.getAttribute('data-pdf-invoice');
  if (pdfId) {
    const inv = Store.getInvoices().find(x => x.id === pdfId);
    const doc = buildInvoicePdf(inv, resolveBillToCompany(inv), resolveDocProfile(inv));
    doc.save(`${inv.invoiceNo.replace(/\//g, '-')}.pdf`);
  }
  const emailId = e.target.getAttribute && e.target.getAttribute('data-email-invoice');
  if (emailId) {
    const inv = Store.getInvoices().find(x => x.id === emailId);
    const doc = buildInvoicePdf(inv, resolveBillToCompany(inv), resolveDocProfile(inv));
    return sendDocumentEmail('invoice', `${inv.invoiceNo.replace(/\//g, '-')}.pdf`, doc);
  }
  const addPurchaseId = e.target.getAttribute && e.target.getAttribute('data-add-purchase-invoice');
  if (addPurchaseId) {
    if (blockIfViewer()) return;
    const inv = Store.getInvoices().find(x => x.id === addPurchaseId);
    if (!inv) return;
    if (!Store.getCompanies().some(c => c.isPurchaseCompany)) {
      toast('Add at least one purchase company first');
      return;
    }
    resetPurchaseModal();
    $('#purchaseDate').value = inv.date;
    // Invoice rates are selling prices; a purchase's rate is cost rate, so take the product master's rate (0 if the product was deleted).
    draft.purchase.items = inv.items.map(it => {
      const product = Store.getProducts().find(p => p.id === it.productId);
      return {
        productId: it.productId,
        name: it.name,
        hsnCode: it.hsnCode,
        unit: it.unit,
        qty: it.qty,
        rate: product ? product.rate : 0,
        gstPercent: it.gstPercent,
        details: it.details || '',
      };
    });
    renderLineItems('purchase');
    openModal('purchaseModal');
  }
  const delBtn = e.target.closest && e.target.closest('[data-delete-invoice]');
  const delId = delBtn ? delBtn.getAttribute('data-delete-invoice') : null;
  if (delId) {
    if (blockIfViewer()) return;
    if (blockDeleteIfNotAdmin()) return;
    if (confirm('Delete this invoice?')) { Store.deleteInvoice(delId); renderInvoices(); renderPayments(); renderSalesByCompany(); renderMissingPurchaseEntries(); renderMissingInvoiceEntries(); if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId); toast('Invoice deleted'); }
  }
}));

/* =====================================================================
   SERVICE REPORTS
===================================================================== */
function renderServiceReports() {
  const tbody = $('#serviceReportsTbody');
  let reports = Store.getServiceReports().map(r => Object.assign({}, r, { _companyName: companyName(r.companyId) }));
  reports = sortState.serviceReports ? sortRows(reports, 'serviceReports') : reports.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  if (!reports.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="5">No service reports yet.</td></tr>`;
    $('#serviceReportsPagination').innerHTML = '';
    updateSortIndicators('serviceReports');
    return;
  }
  const pageMeta = paginateRows(reports, 'serviceReports');
  tbody.innerHTML = pageMeta.pageRows.map(r => `
    <tr>
      <td>${escapeHtml(r.reportNo)}</td>
      <td>${fmtDateShort(r.date)}</td>
      <td>${escapeHtml(r._companyName)}</td>
      <td>${r.serviceDate ? fmtDateShort(r.serviceDate) : ''}</td>
      <td><div class="actions-cell">
        <button class="btn btn-secondary btn-sm" data-edit-serviceReport="${r.id}">Edit</button>
        <button class="btn btn-secondary btn-sm" data-duplicate-serviceReport="${r.id}">Duplicate</button>
        <button class="btn btn-secondary btn-sm" data-pdf-serviceReport="${r.id}">PDF</button>
        ${Store.getEmailTemplates().enabled ? `<button class="btn btn-secondary btn-sm" data-email-serviceReport="${r.id}">Email</button>` : ''}
        ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-serviceReport="${r.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
      </div></td>
    </tr>
  `).join('');
  $('#serviceReportsPagination').innerHTML = renderPaginationBar('serviceReports', pageMeta);
  updateSortIndicators('serviceReports');
}

/* ---- Free-form, user-configurable tables ----
   No existing pattern to copy: unlike the fixed-column line-items table or
   the one-textarea-per-row Terms & Conditions list, a Service Report can
   carry any number of tables, each with a user-chosen row/column count and
   fully free-text cells. Resize preserves existing cell content by
   [row][col] index (pads new cells with '', truncates removed ones) rather
   than wiping the table. */
function makeEmptyFreeTable(rows, cols, hasHeader) {
  return { rows, cols, hasHeader: !!hasHeader, data: Array.from({ length: rows }, () => Array.from({ length: cols }, () => '')) };
}

function resizeFreeTableData(table, newRows, newCols) {
  const data = [];
  for (let r = 0; r < newRows; r++) {
    const row = [];
    for (let c = 0; c < newCols; c++) row.push(table.data[r] && table.data[r][c] !== undefined ? table.data[r][c] : '');
    data.push(row);
  }
  table.rows = newRows;
  table.cols = newCols;
  table.data = data;
}

function renderServiceReportTables() {
  const container = $('#serviceReportTablesContainer');
  const tables = draft.serviceReport.tables;
  if (!tables.length) {
    container.innerHTML = `<p style="color:var(--text-muted);font-size:12.5px;margin:4px 0;">No tables added yet.</p>`;
    return;
  }
  container.innerHTML = tables.map((t, tIdx) => `
    <div class="free-table-block">
      <div class="free-table-toolbar">
        <strong>Table ${tIdx + 1}</strong>
        <label>Rows <input type="number" min="1" max="50" value="${t.rows}" data-table-rows="${tIdx}"></label>
        <label>Columns <input type="number" min="1" max="20" value="${t.cols}" data-table-cols="${tIdx}"></label>
        <button type="button" class="btn btn-secondary btn-sm" data-resize-table="${tIdx}">Resize</button>
        <label><input type="checkbox" data-header-toggle="${tIdx}" ${t.hasHeader ? 'checked' : ''}> Header Row</label>
        <button type="button" class="btn btn-danger btn-sm" data-remove-table="${tIdx}">Remove Table</button>
      </div>
      <table class="free-table-grid"><tbody>
        ${t.data.map((row, rIdx) => `<tr class="${t.hasHeader && rIdx === 0 ? 'header-row' : ''}">${row.map((cell, cIdx) => `
          <td><textarea data-cell-table="${tIdx}" data-cell-row="${rIdx}" data-cell-col="${cIdx}">${escapeHtml(cell)}</textarea></td>`).join('')}</tr>`).join('')}
      </tbody></table>
    </div>`).join('');
}

document.addEventListener('input', (e) => {
  if (!e.target.hasAttribute('data-cell-table')) return;
  const tIdx = Number(e.target.getAttribute('data-cell-table'));
  const rIdx = Number(e.target.getAttribute('data-cell-row'));
  const cIdx = Number(e.target.getAttribute('data-cell-col'));
  draft.serviceReport.tables[tIdx].data[rIdx][cIdx] = e.target.value;
});

document.addEventListener('click', withErrorToast((e) => {
  if (e.target.hasAttribute('data-resize-table')) {
    const tIdx = Number(e.target.getAttribute('data-resize-table'));
    const table = draft.serviceReport.tables[tIdx];
    const newRows = Math.max(1, Math.min(50, Number($(`[data-table-rows="${tIdx}"]`).value) || table.rows));
    const newCols = Math.max(1, Math.min(20, Number($(`[data-table-cols="${tIdx}"]`).value) || table.cols));
    resizeFreeTableData(table, newRows, newCols);
    renderServiceReportTables();
  }
  if (e.target.hasAttribute('data-remove-table')) {
    if (!confirm('Remove this table?')) return;
    draft.serviceReport.tables.splice(Number(e.target.getAttribute('data-remove-table')), 1);
    renderServiceReportTables();
  }
}));

document.addEventListener('change', (e) => {
  if (!e.target.hasAttribute('data-header-toggle')) return;
  const tIdx = Number(e.target.getAttribute('data-header-toggle'));
  draft.serviceReport.tables[tIdx].hasHeader = e.target.checked;
  renderServiceReportTables();
});

$('#serviceReportAddTableBtn').addEventListener('click', () => {
  const rows = Math.max(1, Math.min(50, Number($('#serviceReportNewTableRows').value) || 2));
  const cols = Math.max(1, Math.min(20, Number($('#serviceReportNewTableCols').value) || 2));
  const hasHeader = $('#serviceReportNewTableHeader').checked;
  draft.serviceReport.tables.push(makeEmptyFreeTable(rows, cols, hasHeader));
  renderServiceReportTables();
});

/* ---- Notes (numbered) ----
   1:1 copy of the Terms & Conditions dynamic-list pattern — one textarea per
   note plus a remove button, "+ Add Note" appends a blank one and focuses it. */
function renderServiceReportNotes() {
  const tbody = $('#serviceReportNotesBody');
  const notes = draft.serviceReport.notes || [];
  if (!notes.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="3">No notes added.</td></tr>`;
    return;
  }
  tbody.innerHTML = notes.map((n, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td><textarea data-note-field data-note-idx="${idx}">${escapeHtml(n)}</textarea></td>
      <td><button type="button" class="remove-line" data-remove-note="${idx}">&times;</button></td>
    </tr>`).join('');
}

document.addEventListener('input', (e) => {
  if (!e.target.hasAttribute('data-note-field')) return;
  draft.serviceReport.notes[Number(e.target.getAttribute('data-note-idx'))] = e.target.value;
});

document.addEventListener('click', (e) => {
  if (!e.target.hasAttribute('data-remove-note')) return;
  draft.serviceReport.notes.splice(Number(e.target.getAttribute('data-remove-note')), 1);
  renderServiceReportNotes();
});

$('#serviceReportAddNoteBtn').addEventListener('click', () => {
  draft.serviceReport.notes = draft.serviceReport.notes || [];
  draft.serviceReport.notes.push('');
  renderServiceReportNotes();
  const areas = $$('#serviceReportNotesBody textarea');
  if (areas.length) areas[areas.length - 1].focus();
});

/* ---- Paragraph auto-fill-once ----
   Fills the template exactly once, the first time Company/Date of Service are
   both present, then never touches it again even if those fields later
   change — protects any manual edits. "Reset to Template" regenerates on
   demand and re-arms nothing further (it always overwrites). */
function serviceReportParagraphTemplate() {
  const serviceDate = $('#serviceReportServiceDate').value;
  const dateClause = serviceDate ? ` on Dt: ${fmtDateShort(serviceDate)}` : '';
  return `With reference to the service performed${dateClause}.`;
}

let serviceReportParagraphAutoFilled = false;

function maybeAutoFillServiceReportParagraph() {
  if (serviceReportParagraphAutoFilled) return;
  const ready = $('#serviceReportCompany').value && $('#serviceReportServiceDate').value;
  if (!ready) return;
  $('#serviceReportParagraph').value = serviceReportParagraphTemplate();
  serviceReportParagraphAutoFilled = true;
}
['serviceReportCompany', 'serviceReportServiceDate'].forEach(id =>
  $('#' + id).addEventListener('change', maybeAutoFillServiceReportParagraph));

$('#serviceReportResetParagraphBtn').addEventListener('click', () => {
  if (!confirm('Reset the paragraph to the template? This will discard your current text.')) return;
  $('#serviceReportParagraph').value = serviceReportParagraphTemplate();
  serviceReportParagraphAutoFilled = true;
});

function resetServiceReportModal() {
  draft.serviceReport = { tables: [], notes: [] };
  serviceReportParagraphAutoFilled = false;
  $('#serviceReportId').value = '';
  $('#serviceReportDate').value = todayISO();
  populateCompanyDropdowns();
  $('#serviceReportCompany').value = '';
  $('#serviceReportServiceDate').value = '';
  $('#serviceReportHeading').value = '';
  $('#serviceReportParagraph').value = '';
  $('#serviceReportIncludeSeal').checked = true;
  $('#serviceReportIncludeSignatory').checked = true;
  renderServiceReportTables();
  renderServiceReportNotes();
  showServiceReportStep('form');
}

function showServiceReportStep(step) {
  const isForm = step === 'form';
  $('#serviceReportStepForm').style.display = isForm ? '' : 'none';
  $('#serviceReportStepPreview').style.display = isForm ? 'none' : '';
  $('#serviceReportStepLabel1').classList.toggle('active', isForm);
  $('#serviceReportStepLabel2').classList.toggle('active', !isForm);
  $('#serviceReportNextBtn').style.display = isForm ? '' : 'none';
  $('#serviceReportEditBtn').style.display = isForm ? 'none' : '';
  $('#serviceReportDownloadBtn').style.display = isForm ? 'none' : '';
  $('#serviceReportConfirmBtn').style.display = isForm ? 'none' : '';
}

$('#btnAddServiceReport').addEventListener('click', () => {
  if (!Store.getCompanies().some(c => c.isSalesCompany)) { toast('Add at least one company first'); return; }
  resetServiceReportModal();
  openModal('serviceReportModal');
});

function getServiceReportNoForDraft() {
  const existingId = $('#serviceReportId').value;
  if (existingId) {
    const existing = Store.getServiceReports().find(r => r.id === existingId);
    return existing ? existing.reportNo : getNextServiceReportNo();
  }
  return getNextServiceReportNo();
}

function buildServiceReportDraftDoc(extra) {
  const companyId = $('#serviceReportCompany').value;
  const company = companiesStoreForKind('serviceReport').find(c => c.id === companyId);
  const profile = Store.getProfile();
  const docData = Object.assign({
    id: $('#serviceReportId').value || undefined,
    companyId,
    date: $('#serviceReportDate').value,
    serviceDate: $('#serviceReportServiceDate').value,
    heading: $('#serviceReportHeading').value,
    paragraph: $('#serviceReportParagraph').value,
    tables: JSON.parse(JSON.stringify(draft.serviceReport.tables)),
    notes: (draft.serviceReport.notes || []).slice(),
    includeSeal: $('#serviceReportIncludeSeal').checked,
    includeSignatory: $('#serviceReportIncludeSignatory').checked,
    billToSnapshot: company ? { name: company.name, address: company.address || '', gstin: company.gstin || '' } : null,
    profileSnapshot: { name: profile.name || '', address: profile.address || '', gstin: profile.gstin || '' },
  }, extra || {});
  return [docData, company];
}

function getServiceReportDraftDoc() {
  return buildServiceReportDraftDoc({ reportNo: getServiceReportNoForDraft() });
}

function renderServiceReportPreview(container, docData, company) {
  const profile = Store.getProfile();
  const includeSeal = docData.includeSeal !== false;
  const includeSignatory = docData.includeSignatory !== false;
  const signatoryHtml = buildSealSignatoryHtml(profile, includeSeal, includeSignatory);
  const tablesHtml = (docData.tables || []).map(t => `
    <table class="doc-free-table"><tbody>
      ${t.data.map((row, rIdx) => `<tr class="${t.hasHeader && rIdx === 0 ? 'header-row' : ''}">${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}
    </tbody></table>`).join('');
  const notesHtml = (docData.notes && docData.notes.length) ? `
    <div class="doc-terms">
      <div class="doc-terms-title">Notes</div>
      <ol>${docData.notes.map(n => `<li>${escapeHtml(n)}</li>`).join('')}</ol>
    </div>` : '';
  container.innerHTML = `
    <div class="doc-head">
      <div class="doc-head-left">
        ${profile.logoDataUrl ? `<img class="doc-logo" src="${profile.logoDataUrl}">` : ''}
        <div>
          <div class="biz-title" style="color: ${sanitizeHexColor(profile.nameColor)};">${escapeHtml(profile.name || 'Your Business Name')}</div>
          <div>${formatAddressHtml(profile.address || '')}</div>
          ${profile.gstin ? `<div>GSTIN: ${escapeHtml(profile.gstin)}</div>` : ''}
        </div>
      </div>
      <div class="doc-head-right">
        <div class="doc-title">SERVICE REPORT</div>
        <div>Report No: ${escapeHtml(docData.reportNo || '(will be assigned)')}</div>
        <div>Report Date: ${fmtDateShort(docData.date)}</div>
      </div>
    </div>
    <div class="bill-to">
      <h4>To</h4>
      <div>${escapeHtml(company ? company.name : '')}</div>
      <div>${escapeHtml(company ? company.address || '' : '')}</div>
      ${company && company.gstin ? `<div>GSTIN: ${escapeHtml(company.gstin)}</div>` : ''}
    </div>
    ${docData.heading ? `<div class="doc-heading-center">${escapeHtml(docData.heading)}</div>` : ''}
    <div class="doc-service-date">Date of Service: ${docData.serviceDate ? fmtDateShort(docData.serviceDate) : ''}</div>
    <div class="doc-paragraph">${escapeHtml(docData.paragraph || '').replace(/\n/g, '<br>')}</div>
    ${tablesHtml}
    ${notesHtml}
    <div class="doc-footer-block" style="justify-content:flex-end;">${signatoryHtml}</div>
    <div class="doc-address-footer">${formatAddressHtml((profile.footerText && profile.footerText.trim()) ? profile.footerText.trim() : [profile.name, profile.address].filter(Boolean).join(' | '))}</div>
  `;
}

function serviceReportHasContent() {
  const paragraphFilled = $('#serviceReportParagraph').value.trim().length > 0;
  const notesFilled = (draft.serviceReport.notes || []).some(n => n.trim().length > 0);
  const tablesFilled = (draft.serviceReport.tables || []).some(t => t.data.some(row => row.some(cell => cell.trim().length > 0)));
  return paragraphFilled || notesFilled || tablesFilled;
}

$('#serviceReportNextBtn').addEventListener('click', () => {
  if (!$('#serviceReportCompany').value) { toast('Select a company'); return; }
  if (!$('#serviceReportDate').value) { toast('Report Date is required'); return; }
  if (!serviceReportHasContent()) { toast('Add a Paragraph, a Table, or a Note before continuing'); return; }
  const [docData, company] = getServiceReportDraftDoc();
  renderServiceReportPreview($('#serviceReportPreviewContent'), docData, company);
  showServiceReportStep('preview');
});

$('#serviceReportEditBtn').addEventListener('click', () => showServiceReportStep('form'));

$('#serviceReportDownloadBtn').addEventListener('click', () => {
  const [docData, company] = getServiceReportDraftDoc();
  const doc = buildServiceReportPdf(docData, company, Store.getProfile());
  doc.save(`${docData.reportNo.replace(/\//g, '-')}.pdf`);
});

$('#serviceReportConfirmBtn').addEventListener('click', withErrorToast(async () => {
  if (blockIfViewer()) return;
  const isNew = !$('#serviceReportId').value;
  if (!ensureEditingRecordExists('serviceReport', $('#serviceReportId').value, Store.getServiceReports())) return;
  const [docData] = getServiceReportDraftDoc();
  if (isNew) {
    docData.reportNo = await guardAgainstNumberCollision(
      [STORAGE_KEYS.serviceReports], docData.reportNo,
      () => Store.getServiceReports().map(r => r.reportNo),
      getNextServiceReportNo, 'Service Report No'
    );
  }
  Store.saveServiceReport(docData);
  closeModal('serviceReportModal');
  renderServiceReports();
  if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId);
  toast('Service Report saved');
}));

document.addEventListener('click', withErrorToast((e) => {
  const editId = e.target.getAttribute && e.target.getAttribute('data-edit-serviceReport');
  if (editId) {
    const r = Store.getServiceReports().find(x => x.id === editId);
    draft.serviceReport = {
      tables: JSON.parse(JSON.stringify(r.tables || [])),
      notes: JSON.parse(JSON.stringify(r.notes || [])),
    };
    serviceReportParagraphAutoFilled = true; // never clobber an already-saved paragraph
    $('#serviceReportId').value = r.id;
    $('#serviceReportDate').value = r.date;
    $('#serviceReportServiceDate').value = r.serviceDate || '';
    $('#serviceReportHeading').value = r.heading || '';
    $('#serviceReportParagraph').value = r.paragraph || '';
    $('#serviceReportIncludeSeal').checked = r.includeSeal !== false;
    $('#serviceReportIncludeSignatory').checked = r.includeSignatory !== false;
    populateCompanyDropdowns({ serviceReport: r.companyId });
    $('#serviceReportCompany').value = r.companyId;
    renderServiceReportTables();
    renderServiceReportNotes();
    showServiceReportStep('form');
    openModal('serviceReportModal');
  }
  const duplicateId = e.target.getAttribute && e.target.getAttribute('data-duplicate-serviceReport');
  if (duplicateId) {
    const r = Store.getServiceReports().find(x => x.id === duplicateId);
    draft.serviceReport = {
      tables: JSON.parse(JSON.stringify(r.tables || [])),
      notes: JSON.parse(JSON.stringify(r.notes || [])),
    };
    serviceReportParagraphAutoFilled = true; // never clobber the carried-over paragraph
    $('#serviceReportId').value = ''; // blank id: saves as a brand-new record, with a fresh SR/ number
    $('#serviceReportDate').value = r.date;
    $('#serviceReportServiceDate').value = r.serviceDate || '';
    $('#serviceReportHeading').value = r.heading || '';
    $('#serviceReportParagraph').value = r.paragraph || '';
    $('#serviceReportIncludeSeal').checked = r.includeSeal !== false;
    $('#serviceReportIncludeSignatory').checked = r.includeSignatory !== false;
    populateCompanyDropdowns({ serviceReport: r.companyId });
    $('#serviceReportCompany').value = r.companyId;
    renderServiceReportTables();
    renderServiceReportNotes();
    showServiceReportStep('form');
    openModal('serviceReportModal');
  }
  const pdfId = e.target.getAttribute && e.target.getAttribute('data-pdf-serviceReport');
  if (pdfId) {
    const r = Store.getServiceReports().find(x => x.id === pdfId);
    const doc = buildServiceReportPdf(r, resolveBillToCompany(r), resolveDocProfile(r));
    doc.save(`${r.reportNo.replace(/\//g, '-')}.pdf`);
  }
  const emailId = e.target.getAttribute && e.target.getAttribute('data-email-serviceReport');
  if (emailId) {
    const r = Store.getServiceReports().find(x => x.id === emailId);
    const doc = buildServiceReportPdf(r, resolveBillToCompany(r), resolveDocProfile(r));
    return sendDocumentEmail('serviceReport', `${r.reportNo.replace(/\//g, '-')}.pdf`, doc);
  }
  const delBtn = e.target.closest && e.target.closest('[data-delete-serviceReport]');
  const delId = delBtn ? delBtn.getAttribute('data-delete-serviceReport') : null;
  if (delId) {
    if (blockIfViewer()) return;
    if (blockDeleteIfNotAdmin()) return;
    if (confirm('Delete this service report?')) { Store.deleteServiceReport(delId); renderServiceReports(); if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId); toast('Service Report deleted'); }
  }
}));

/* =====================================================================
   PURCHASES
===================================================================== */
function purchasePaymentBadge(p) {
  return p.paymentDone ? '<span class="badge badge-success">Paid</span>' : '<span class="badge badge-muted">Unpaid</span>';
}

function applyPurchasesFilter(purchases) {
  const f = filterState.purchases;
  return purchases.filter(p => {
    if (f.search) {
      const hay = `${p.purchaseNo} ${p._companyName} ${p.paymentNote || ''}`.toLowerCase();
      if (!hay.includes(f.search.toLowerCase())) return false;
    }
    if (f.company && p.companyId !== f.company) return false;
    if (f.status === 'paid' && !p.paymentDone) return false;
    if (f.status === 'unpaid' && p.paymentDone) return false;
    return true;
  });
}

function populatePurchasesFilterOptions() {
  const sel = $('#purchasesFilterCompany');
  const current = sel.value;
  const companies = Store.getCompanies().filter(c => c.isPurchaseCompany).slice().sort((a, b) => a.name.localeCompare(b.name));
  sel.innerHTML = `<option value="">All Companies</option>` + companies.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  sel.value = current;
}

function renderPurchases() {
  const tbody = $('#purchasesTbody');
  const all = Store.getPurchases();
  let purchases = all.map(p => Object.assign({}, p, {
    _companyName: companyName(p.companyId),
    _gst: (Number(p.cgst) || 0) + (Number(p.sgst) || 0) + (Number(p.igst) || 0),
    _status: p.paymentDone ? 'Paid' : 'Unpaid',
  }));
  purchases = applyPurchasesFilter(purchases);
  purchases = sortState.purchases ? sortRows(purchases, 'purchases') : purchases.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  if (!all.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="9">No purchases yet.</td></tr>`;
    $('#purchasesPagination').innerHTML = '';
  } else if (!purchases.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="9">No purchases match your filters.</td></tr>`;
    $('#purchasesPagination').innerHTML = '';
  } else {
    const pageMeta = paginateRows(purchases, 'purchases');
    tbody.innerHTML = pageMeta.pageRows.map(p => `
      <tr>
        <td>${escapeHtml(p.purchaseNo)}</td>
        <td>${fmtDateShort(p.date)}</td>
        <td>${escapeHtml(p._companyName)}</td>
        <td>${fmt(p.subtotal)}</td>
        <td>${fmt(p._gst)}</td>
        <td>${fmt(p.total)}</td>
        <td>${purchasePaymentBadge(p)}</td>
        <td class="truncate-cell" title="${escapeHtml(p.paymentNote || '')}">${escapeHtml(p.paymentNote || '-')}</td>
        <td><div class="actions-cell">
          <button class="btn btn-secondary btn-sm" data-edit-purchase="${p.id}">Edit</button>
          ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-purchase="${p.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
        </div></td>
      </tr>
    `).join('');
    $('#purchasesPagination').innerHTML = renderPaginationBar('purchases', pageMeta);
  }
  updateSortIndicators('purchases');
}

$('#purchasesFilterSearch').addEventListener('input', (e) => { filterState.purchases.search = e.target.value; if (paginationState.purchases) paginationState.purchases.page = 1; renderPurchases(); });
$('#purchasesFilterCompany').addEventListener('change', (e) => { filterState.purchases.company = e.target.value; if (paginationState.purchases) paginationState.purchases.page = 1; renderPurchases(); });
$('#purchasesFilterStatus').addEventListener('change', (e) => { filterState.purchases.status = e.target.value; if (paginationState.purchases) paginationState.purchases.page = 1; renderPurchases(); });
$('#purchasesFilterClear').addEventListener('click', () => {
  filterState.purchases = { search: '', company: '', status: '' };
  $('#purchasesFilterSearch').value = '';
  $('#purchasesFilterCompany').value = '';
  $('#purchasesFilterStatus').value = '';
  if (paginationState.purchases) paginationState.purchases.page = 1;
  renderPurchases();
});

let expandedPurchaseCompanies = new Set();

function purchaseRow(p) {
  return `
    <tr>
      <td>${escapeHtml(p.purchaseNo)}</td>
      <td>${fmtDateShort(p.date)}</td>
      <td>${fmt(p.subtotal)}</td>
      <td>${fmt((Number(p.cgst) || 0) + (Number(p.sgst) || 0) + (Number(p.igst) || 0))}</td>
      <td>${fmt(p.total)}</td>
      <td>${purchasePaymentBadge(p)}</td>
    </tr>`;
}

/* Company 360 (modern theme) only — a copy of purchaseRow() with an Actions
   cell added, deliberately NOT folded into purchaseRow() itself since that
   function is shared with the Reports tab's Purchases-by-Company accordion
   (both themes), which is a deliberate "scanning view, no Actions column"
   design. Reuses the exact data-edit-purchase/data-delete-purchase
   attributes renderPurchases() already uses, so the existing delegated
   handlers pick these up with no new wiring. */
function companyDetailPurchaseRow(p) {
  return `
    <tr>
      <td>${escapeHtml(p.purchaseNo)}</td>
      <td>${fmtDateShort(p.date)}</td>
      <td>${fmt(p.subtotal)}</td>
      <td>${fmt((Number(p.cgst) || 0) + (Number(p.sgst) || 0) + (Number(p.igst) || 0))}</td>
      <td>${fmt(p.total)}</td>
      <td>${purchasePaymentBadge(p)}</td>
      <td><div class="actions-cell">
        <button class="btn btn-secondary btn-sm" data-edit-purchase="${p.id}">Edit</button>
        ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-purchase="${p.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
      </div></td>
    </tr>`;
}

/** Per-product qty sold, from real (non-Proforma) invoices only, with per-invoice drill-down rows. */
function computeProductSoldDetail() {
  const map = new Map(); // productId -> { name, qty, rows: [{invoiceNo, date, qty}] }
  realInvoices().forEach(inv => {
    (inv.items || []).forEach(item => {
      if (!item.productId) return;
      const entry = map.get(item.productId) || { name: item.name, qty: 0, rows: [] };
      const qty = Number(item.qty) || 0;
      entry.qty += qty;
      entry.rows.push({ invoiceNo: inv.invoiceNo, date: inv.date, qty });
      map.set(item.productId, entry);
    });
  });
  return map;
}

/** Per-product qty purchased, from Purchase line items (any GST%, including a no-GST
 * purchase via the noGst flag), with per-purchase drill-down rows. Mirrors
 * computeProductSoldDetail. */
function computeProductPurchasedDetail() {
  const map = new Map(); // productId -> { qty, rows: [{purchaseNo, date, qty}] }
  Store.getPurchases().forEach(p => {
    (p.items || []).forEach(item => {
      if (!item.productId) return;
      const entry = map.get(item.productId) || { qty: 0, rows: [] };
      const qty = Number(item.qty) || 0;
      entry.qty += qty;
      entry.rows.push({ purchaseNo: p.purchaseNo, date: p.date, qty });
      map.set(item.productId, entry);
    });
  });
  return map;
}

/** Products whose sold qty exceeds purchased qty, excluding opted-out products
 * (Product.excludeFromPurchaseCheck). Computed fresh at render time — no stored
 * aggregate, matching every other report in this app. */
function computeMissingPurchaseEntries() {
  const sold = computeProductSoldDetail();
  const purchased = computeProductPurchasedDetail();
  const products = Store.getProducts();
  const result = [];
  sold.forEach((soldEntry, productId) => {
    const product = products.find(p => p.id === productId);
    if (product && product.excludeFromPurchaseCheck) return;
    const purchasedEntry = purchased.get(productId) || { qty: 0, rows: [] };
    const shortfall = soldEntry.qty - purchasedEntry.qty;
    if (shortfall <= 0.009) return;
    result.push({
      productName: product ? product.name : soldEntry.name,
      soldQty: soldEntry.qty,
      purchasedQty: purchasedEntry.qty,
      shortfall: Math.round(shortfall * 100) / 100,
      soldRows: soldEntry.rows,
      purchasedRows: purchasedEntry.rows,
    });
  });
  return result.sort((a, b) => b.shortfall - a.shortfall);
}

function renderMissingPurchaseEntries() {
  const container = $('#missingPurchaseEntries');
  const rows = computeMissingPurchaseEntries();
  if (!rows.length) {
    container.innerHTML = `<div class="card" style="padding:20px; text-align:center; color:var(--text-muted);">No products currently show a purchase shortfall.</div>`;
    return;
  }
  container.innerHTML = `
    <div class="card">
      <table>
        <thead><tr><th>Product</th><th>Qty Sold</th><th>Qty Purchased</th><th>Shortfall</th><th>Details</th></tr></thead>
        <tbody>
          ${rows.map(r => `
            <tr>
              <td>${escapeHtml(r.productName)}</td>
              <td>${r.soldQty}</td>
              <td>${r.purchasedQty}</td>
              <td><span class="badge badge-warning">${r.shortfall}</span></td>
              <td><details>
                <summary>View Invoices / Purchases</summary>
                <strong>Sold in Invoices</strong>
                <table class="diff-table">
                  <thead><tr><th>Invoice No</th><th>Date</th><th>Qty</th></tr></thead>
                  <tbody>${r.soldRows.map(x => `<tr><td>${escapeHtml(x.invoiceNo || '')}</td><td>${fmtDateShort(x.date)}</td><td>${x.qty}</td></tr>`).join('')}</tbody>
                </table>
                <strong>Purchased via</strong>
                ${r.purchasedRows.length ? `
                <table class="diff-table">
                  <thead><tr><th>Purchase No</th><th>Date</th><th>Qty</th></tr></thead>
                  <tbody>${r.purchasedRows.map(x => `<tr><td>${escapeHtml(x.purchaseNo || '')}</td><td>${fmtDateShort(x.date)}</td><td>${x.qty}</td></tr>`).join('')}</tbody>
                </table>` : `<div style="color:var(--text-muted);">No purchase entries at all for this product.</div>`}
              </details></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

/** Mirror of computeMissingPurchaseEntries: products whose purchased qty exceeds
 * invoiced qty, excluding opted-out products (Product.excludeFromInvoiceCheck).
 * Purchased-but-unsold can also just be stock on hand, so this is a nudge, not
 * an error — the product flag is the escape hatch. */
function computeMissingInvoiceEntries() {
  const sold = computeProductSoldDetail();
  const purchased = computeProductPurchasedDetail();
  const products = Store.getProducts();
  const result = [];
  purchased.forEach((purchasedEntry, productId) => {
    const product = products.find(p => p.id === productId);
    if (product && product.excludeFromInvoiceCheck) return;
    const soldEntry = sold.get(productId) || { qty: 0, rows: [] };
    const unsold = purchasedEntry.qty - soldEntry.qty;
    if (unsold <= 0.009) return;
    const firstRowName = (Store.getPurchases().flatMap(p => p.items || []).find(i => i.productId === productId) || {}).name;
    result.push({
      productName: product ? product.name : (firstRowName || ''),
      purchasedQty: purchasedEntry.qty,
      soldQty: soldEntry.qty,
      unsold: Math.round(unsold * 100) / 100,
      purchasedRows: purchasedEntry.rows,
      soldRows: soldEntry.rows,
    });
  });
  return result.sort((a, b) => b.unsold - a.unsold);
}

function renderMissingInvoiceEntries() {
  const container = $('#missingInvoiceEntries');
  const rows = computeMissingInvoiceEntries();
  if (!rows.length) {
    container.innerHTML = `<div class="card" style="padding:20px; text-align:center; color:var(--text-muted);">No products currently show purchases without an invoice.</div>`;
    return;
  }
  container.innerHTML = `
    <div class="card">
      <table>
        <thead><tr><th>Product</th><th>Qty Purchased</th><th>Qty Invoiced</th><th>Not Invoiced</th><th>Details</th></tr></thead>
        <tbody>
          ${rows.map(r => `
            <tr>
              <td>${escapeHtml(r.productName)}</td>
              <td>${r.purchasedQty}</td>
              <td>${r.soldQty}</td>
              <td><span class="badge badge-warning">${r.unsold}</span></td>
              <td><details>
                <summary>View Purchases / Invoices</summary>
                <strong>Purchased via</strong>
                <table class="diff-table">
                  <thead><tr><th>Purchase No</th><th>Date</th><th>Qty</th></tr></thead>
                  <tbody>${r.purchasedRows.map(x => `<tr><td>${escapeHtml(x.purchaseNo || '')}</td><td>${fmtDateShort(x.date)}</td><td>${x.qty}</td></tr>`).join('')}</tbody>
                </table>
                <strong>Invoiced in</strong>
                ${r.soldRows.length ? `
                <table class="diff-table">
                  <thead><tr><th>Invoice No</th><th>Date</th><th>Qty</th></tr></thead>
                  <tbody>${r.soldRows.map(x => `<tr><td>${escapeHtml(x.invoiceNo || '')}</td><td>${fmtDateShort(x.date)}</td><td>${x.qty}</td></tr>`).join('')}</tbody>
                </table>` : `<div style="color:var(--text-muted);">No invoice entries at all for this product.</div>`}
              </details></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

/* Shared by the Reports tab's Purchases-by-Company accordion and the Company
   360 page (modern theme) — see buildCompanyInvoiceRows() above for why. */
function buildCompanyPurchaseRows(companyId) {
  let list = Store.getPurchases().filter(p => p.companyId === companyId).map(p => Object.assign({}, p, {
    _gst: (Number(p.cgst) || 0) + (Number(p.sgst) || 0) + (Number(p.igst) || 0),
    _status: p.paymentDone ? 'Paid' : 'Unpaid',
  }));
  list = sortState.purchasesByCompany ? sortRows(list, 'purchasesByCompany') : list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return list;
}

function renderPurchasesByCompany() {
  const container = $('#purchasesByCompany');
  const purchases = Store.getPurchases();
  if (!purchases.length) {
    container.innerHTML = `<div class="card" style="padding:30px; text-align:center; color:var(--text-muted);">No purchases yet.</div>`;
    return;
  }
  const companies = Store.getCompanies().filter(c => c.isPurchaseCompany);
  const groups = companies.map(c => {
    const list = buildCompanyPurchaseRows(c.id);
    return { company: c, purchases: list };
  }).filter(g => g.purchases.length > 0);

  container.innerHTML = groups.map(g => {
    const total = g.purchases.reduce((sum, p) => sum + (Number(p.total) || 0), 0);
    const expanded = expandedPurchaseCompanies.has(g.company.id);
    const meta = `${g.purchases.length} purchase${g.purchases.length === 1 ? '' : 's'} · Total ${fmt(total)}`;
    const pageMeta = paginateRows(g.purchases, 'purchasesByCompany', g.company.id);
    return `
    <div class="card accordion-item">
      <div class="accordion-header ${expanded ? 'expanded' : ''}" data-toggle-purchase-company="${g.company.id}">
        <span class="accordion-caret">&#9656;</span>
        <span class="accordion-title">${escapeHtml(g.company.name)}</span>
        <span class="accordion-meta">${meta}</span>
      </div>
      <div class="accordion-body" style="display:${expanded ? '' : 'none'};">
        <table>
          <thead>
            <tr>
              <th class="sortable" data-sort-table="purchasesByCompany" data-sort-key="purchaseNo" data-sort-type="text">Purchase No</th>
              <th class="sortable" data-sort-table="purchasesByCompany" data-sort-key="date" data-sort-type="date">Date</th>
              <th class="sortable" data-sort-table="purchasesByCompany" data-sort-key="subtotal" data-sort-type="number">Total</th>
              <th class="sortable" data-sort-table="purchasesByCompany" data-sort-key="_gst" data-sort-type="number">GST</th>
              <th class="sortable" data-sort-table="purchasesByCompany" data-sort-key="total" data-sort-type="number">Purchase Total</th>
              <th class="sortable" data-sort-table="purchasesByCompany" data-sort-key="_status" data-sort-type="text">Payment Status</th>
            </tr>
          </thead>
          <tbody>${pageMeta.pageRows.map(purchaseRow).join('')}</tbody>
        </table>
        ${renderPaginationBar('purchasesByCompany', pageMeta, g.company.id)}
      </div>
    </div>`;
  }).join('');
  updateSortIndicators('purchasesByCompany');
}

document.addEventListener('click', (e) => {
  const toggleHeader = e.target.closest && e.target.closest('[data-toggle-purchase-company]');
  if (toggleHeader) {
    const cid = toggleHeader.getAttribute('data-toggle-purchase-company');
    if (expandedPurchaseCompanies.has(cid)) expandedPurchaseCompanies.delete(cid); else expandedPurchaseCompanies.add(cid);
    renderPurchasesByCompany();
  }
});

/* "Sales by Company" — mirrors renderPurchasesByCompany() above field-for-field,
   sourced from realInvoices() (Proforma excluded, matching every other sales
   aggregate) and isSalesCompany companies, using paymentStatusBadge/Text for
   the richer invoice payment-status display. */
let expandedSalesCompanies = new Set();

function salesInvoiceRow(inv) {
  return `
    <tr>
      <td>${escapeHtml(inv.invoiceNo)}</td>
      <td>${fmtDateShort(inv.date)}</td>
      <td>${fmt(inv.subtotal)}</td>
      <td>${fmt((Number(inv.cgst) || 0) + (Number(inv.sgst) || 0) + (Number(inv.igst) || 0))}</td>
      <td>${fmt(inv.total)}</td>
      <td>${paymentStatusBadge(inv)}</td>
    </tr>`;
}

/* Company 360 (modern theme) only — a copy of salesInvoiceRow() with an
   Actions cell added, deliberately NOT folded into salesInvoiceRow() itself
   since that function is shared with the Reports tab's Sales-by-Company
   accordion (both themes), a deliberate "scanning view, no Actions column"
   design. Reuses the exact data-edit-invoice/data-duplicate-invoice/
   data-pdf-invoice/data-email-invoice/data-delete-invoice attributes
   renderInvoices() already uses, so the existing delegated handlers pick
   these up with no new wiring. */
function companyDetailInvoiceRow(inv) {
  return `
    <tr>
      <td>${escapeHtml(inv.invoiceNo)}${inv.isProforma ? ' <span class="badge badge-muted">Proforma</span>' : ''}</td>
      <td>${fmtDateShort(inv.date)}</td>
      <td>${fmt(inv.subtotal)}</td>
      <td>${fmt((Number(inv.cgst) || 0) + (Number(inv.sgst) || 0) + (Number(inv.igst) || 0))}</td>
      <td>${fmt(inv.total)}</td>
      <td>${invoicePendingCellHtml(inv)}</td>
      <td>${paymentStatusBadge(inv)}</td>
      <td>${invoiceActionsCellHtml(inv)}</td>
    </tr>`;
}

/* Shared Actions cell for the Invoices tab and Company 360's Sales History:
   Edit/Email stay visible, the rest live in the shared #rowMoreMenu popover
   (see invoiceMoreMenuHtml). */
function invoiceActionsCellHtml(inv) {
  return `<div class="actions-cell">
        <button class="btn btn-secondary btn-sm" data-edit-invoice="${inv.id}">Edit</button>
        ${Store.getEmailTemplates().enabled ? `<button class="btn btn-secondary btn-sm" data-email-invoice="${inv.id}">Email</button>` : ''}
        <button class="btn btn-secondary btn-sm btn-more" data-more-invoice="${inv.id}" aria-haspopup="menu" aria-label="More actions" title="More actions">&#8942;</button>
      </div>`;
}

/* Items reuse the exact data-* attributes the existing delegated invoice
   handlers already read, so the menu needs no handler wiring of its own
   except the new Add to Purchase one. */
function invoiceMoreMenuHtml(id) {
  return `
    <button type="button" data-duplicate-invoice="${id}">Duplicate</button>
    <button type="button" data-pdf-invoice="${id}">PDF</button>
    <button type="button" data-add-purchase-invoice="${id}">Add to Purchase</button>
    ${canDelete() ? `<button type="button" class="danger" data-delete-invoice="${id}">Delete</button>` : ''}`;
}

function closeRowMoreMenu() {
  const m = $('#rowMoreMenu');
  if (m) m.classList.remove('open');
}

function openRowMoreMenu(btn, html) {
  const m = $('#rowMoreMenu');
  m.innerHTML = html;
  m.classList.add('open');
  m.style.maxHeight = '';
  const margin = 8;
  const r = btn.getBoundingClientRect();
  const vh = window.innerHeight, vw = window.innerWidth;
  const h = m.offsetHeight, w = m.offsetWidth;
  let top = r.bottom + 4;
  if (top + h > vh - margin) top = r.top - 4 - h;
  top = Math.max(margin, Math.min(top, vh - margin - h));
  let left = Math.max(margin, Math.min(r.right - w, vw - margin - w));
  m.style.top = top + 'px';
  m.style.left = left + 'px';
}

document.addEventListener('click', (e) => {
  const moreBtn = e.target.closest && e.target.closest('[data-more-invoice]');
  if (moreBtn) {
    const menu = $('#rowMoreMenu');
    if (menu.classList.contains('open') && menu._anchor === moreBtn) { closeRowMoreMenu(); return; }
    menu._anchor = moreBtn;
    openRowMoreMenu(moreBtn, invoiceMoreMenuHtml(moreBtn.getAttribute('data-more-invoice')));
    return;
  }
  closeRowMoreMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeRowMoreMenu(); });
window.addEventListener('scroll', closeRowMoreMenu, true);
window.addEventListener('resize', closeRowMoreMenu);

/* Shared by the Reports tab's Sales-by-Company accordion and the Company 360
   page (modern theme) — a single source for "this company's own invoices,
   with computed display fields, sorted" so the two never drift apart. */
function buildCompanyInvoiceRows(companyId) {
  let list = realInvoices().filter(inv => inv.companyId === companyId).map(inv => Object.assign({}, inv, {
    _gst: (Number(inv.cgst) || 0) + (Number(inv.sgst) || 0) + (Number(inv.igst) || 0),
    _status: paymentStatusText(inv),
  }));
  list = sortState.salesByCompany ? sortRows(list, 'salesByCompany') : list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return list;
}

function renderSalesByCompany() {
  const container = $('#salesByCompany');
  const invoices = realInvoices();
  if (!invoices.length) {
    container.innerHTML = `<div class="card" style="padding:30px; text-align:center; color:var(--text-muted);">No invoices yet.</div>`;
    return;
  }
  const companies = Store.getCompanies().filter(c => c.isSalesCompany);
  const groups = companies.map(c => {
    const list = buildCompanyInvoiceRows(c.id);
    return { company: c, invoices: list };
  }).filter(g => g.invoices.length > 0);

  container.innerHTML = groups.map(g => {
    const total = g.invoices.reduce((sum, inv) => sum + (Number(inv.total) || 0), 0);
    const expanded = expandedSalesCompanies.has(g.company.id);
    const meta = `${g.invoices.length} invoice${g.invoices.length === 1 ? '' : 's'} · Total ${fmt(total)}`;
    const pageMeta = paginateRows(g.invoices, 'salesByCompany', g.company.id);
    return `
    <div class="card accordion-item">
      <div class="accordion-header ${expanded ? 'expanded' : ''}" data-toggle-sales-company="${g.company.id}">
        <span class="accordion-caret">&#9656;</span>
        <span class="accordion-title">${escapeHtml(g.company.name)}</span>
        <span class="accordion-meta">${meta}</span>
      </div>
      <div class="accordion-body" style="display:${expanded ? '' : 'none'};">
        <table>
          <thead>
            <tr>
              <th class="sortable" data-sort-table="salesByCompany" data-sort-key="invoiceNo" data-sort-type="text">Invoice No</th>
              <th class="sortable" data-sort-table="salesByCompany" data-sort-key="date" data-sort-type="date">Date</th>
              <th class="sortable" data-sort-table="salesByCompany" data-sort-key="subtotal" data-sort-type="number">Total</th>
              <th class="sortable" data-sort-table="salesByCompany" data-sort-key="_gst" data-sort-type="number">GST</th>
              <th class="sortable" data-sort-table="salesByCompany" data-sort-key="total" data-sort-type="number">Invoice Total</th>
              <th class="sortable" data-sort-table="salesByCompany" data-sort-key="_status" data-sort-type="text">Payment Status</th>
            </tr>
          </thead>
          <tbody>${pageMeta.pageRows.map(salesInvoiceRow).join('')}</tbody>
        </table>
        ${renderPaginationBar('salesByCompany', pageMeta, g.company.id)}
      </div>
    </div>`;
  }).join('');
  updateSortIndicators('salesByCompany');
}

document.addEventListener('click', (e) => {
  const toggleHeader = e.target.closest && e.target.closest('[data-toggle-sales-company]');
  if (toggleHeader) {
    const cid = toggleHeader.getAttribute('data-toggle-sales-company');
    if (expandedSalesCompanies.has(cid)) expandedSalesCompanies.delete(cid); else expandedSalesCompanies.add(cid);
    renderSalesByCompany();
  }
});

function resetPurchaseModal() {
  draft.purchase = { items: [] };
  $('#purchaseModalTitle').textContent = 'Add Purchase';
  $('#purchaseId').value = '';
  $('#purchaseDate').value = todayISO();
  populateCompanyDropdowns();
  $('#purchaseCompany').value = '';
  $('#purchaseNo').value = getNextPurchaseNo();
  $('#purchasePaymentDone').checked = false;
  $('#purchasePaymentNote').value = '';
  $('#purchaseNoGst').checked = false;
  populateProductPicker($('#purchaseProductPicker'));
  renderLineItems('purchase');
}

$('#btnAddPurchase').addEventListener('click', () => {
  if (!Store.getCompanies().some(c => c.isPurchaseCompany) || !Store.getProducts().length) {
    toast('Add at least one product and purchase company first');
    return;
  }
  resetPurchaseModal();
  openModal('purchaseModal');
});

$('#purchaseAddLineBtn').addEventListener('click', () => {
  const productId = $('#purchaseProductPicker').value;
  if (!productId) { toast('Select a product first'); return; }
  addLineItemToDraft('purchase', productId);
});

$('#savePurchaseBtn').addEventListener('click', withErrorToast(async () => {
  if (blockIfViewer()) return;
  if (!$('#purchaseCompany').value) { toast('Select a purchase company'); return; }
  if (!$('#purchaseDate').value) { toast('Date is required'); return; }
  if (!draft.purchase.items.length) { toast('Add at least one line item'); return; }
  if (!$('#purchaseNo').value.trim()) { toast('Purchase No is required'); return; }
  const isNew = !$('#purchaseId').value;
  if (!ensureEditingRecordExists('purchase', $('#purchaseId').value, Store.getPurchases())) return;
  const [docData] = buildDocDataFromDraft('purchase', {
    purchaseNo: $('#purchaseNo').value.trim(),
    paymentDone: $('#purchasePaymentDone').checked,
    paymentNote: $('#purchasePaymentNote').value.trim(),
    noGst: $('#purchaseNoGst').checked,
  });
  if (isNew) {
    docData.purchaseNo = await guardAgainstNumberCollision(
      [STORAGE_KEYS.purchases], docData.purchaseNo,
      () => Store.getPurchases().map(p => p.purchaseNo),
      getNextPurchaseNo, 'Purchase No'
    );
  }
  Store.savePurchase(docData);
  closeModal('purchaseModal');
  renderPurchases();
  renderPurchasesByCompany();
  renderMissingPurchaseEntries();
  renderMissingInvoiceEntries();
  if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId);
  toast('Purchase saved');
}));

document.addEventListener('click', withErrorToast((e) => {
  const editId = e.target.getAttribute && e.target.getAttribute('data-edit-purchase');
  if (editId) {
    const p = Store.getPurchases().find(x => x.id === editId);
    draft.purchase = { items: JSON.parse(JSON.stringify(p.items)) };
    $('#purchaseModalTitle').textContent = 'Edit Purchase';
    $('#purchaseId').value = p.id;
    $('#purchaseDate').value = p.date;
    $('#purchaseNo').value = p.purchaseNo;
    $('#purchasePaymentDone').checked = !!p.paymentDone;
    $('#purchasePaymentNote').value = p.paymentNote || '';
    $('#purchaseNoGst').checked = !!p.noGst;
    populateProductPicker($('#purchaseProductPicker'));
    populateCompanyDropdowns({ purchase: p.companyId });
    $('#purchaseCompany').value = p.companyId;
    renderLineItems('purchase');
    openModal('purchaseModal');
  }
  const delBtn = e.target.closest && e.target.closest('[data-delete-purchase]');
  const delId = delBtn ? delBtn.getAttribute('data-delete-purchase') : null;
  if (delId) {
    if (blockIfViewer()) return;
    if (blockDeleteIfNotAdmin()) return;
    if (confirm('Delete this purchase?')) { Store.deletePurchase(delId); renderPurchases(); renderPurchasesByCompany(); renderMissingPurchaseEntries(); renderMissingInvoiceEntries(); if (openCompanyDetailId) renderCompanyDetail(openCompanyDetailId); toast('Purchase deleted'); }
  }
}));

/* =====================================================================
   CASH / MANUAL EXPENSES
===================================================================== */
function applyExpensesFilter(expenses) {
  const f = filterState.expenses;
  return expenses.filter(e => {
    if (f.search) {
      const hay = `${e.category} ${e.description || ''}`.toLowerCase();
      if (!hay.includes(f.search.toLowerCase())) return false;
    }
    if (f.category && e.category !== f.category) return false;
    return true;
  });
}

function populateExpensesFilterOptions() {
  const sel = $('#expensesFilterCategory');
  const current = sel.value;
  const categories = Store.getExpenseCategories().map(c => c.name);
  sel.innerHTML = `<option value="">All Categories</option>` + categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  sel.value = current;
}

function renderExpenses() {
  const tbody = $('#expensesTbody');
  const all = Store.getExpenses();
  let expenses = applyExpensesFilter(all);
  expenses = sortState.expenses ? sortRows(expenses, 'expenses') : expenses.sort((a, b) => new Date(b.date) - new Date(a.date));
  if (!all.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="5">No expenses recorded yet.</td></tr>`;
    $('#expensesPagination').innerHTML = '';
  } else if (!expenses.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="5">No expenses match your filters.</td></tr>`;
    $('#expensesPagination').innerHTML = '';
  } else {
    const pageMeta = paginateRows(expenses, 'expenses');
    tbody.innerHTML = pageMeta.pageRows.map(e => `
      <tr>
        <td>${fmtDateShort(e.date)}</td>
        <td>${escapeHtml(e.category)}</td>
        <td>${escapeHtml(e.description || '')}</td>
        <td>${fmt(e.amount)}</td>
        <td><div class="actions-cell">
          <button class="btn btn-secondary btn-sm" data-edit-expense="${e.id}">Edit</button>
          ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-expense="${e.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
        </div></td>
      </tr>
    `).join('');
    $('#expensesPagination').innerHTML = renderPaginationBar('expenses', pageMeta);
  }
  updateSortIndicators('expenses');
}

$('#expensesFilterSearch').addEventListener('input', (e) => { filterState.expenses.search = e.target.value; if (paginationState.expenses) paginationState.expenses.page = 1; renderExpenses(); });
$('#expensesFilterCategory').addEventListener('change', (e) => { filterState.expenses.category = e.target.value; if (paginationState.expenses) paginationState.expenses.page = 1; renderExpenses(); });
$('#expensesFilterClear').addEventListener('click', () => {
  filterState.expenses = { search: '', category: '' };
  $('#expensesFilterSearch').value = '';
  $('#expensesFilterCategory').value = '';
  if (paginationState.expenses) paginationState.expenses.page = 1;
  renderExpenses();
});

function openExpenseModal(expense) {
  $('#expenseModalTitle').textContent = expense ? 'Edit Expense' : 'Add Expense';
  $('#expenseId').value = expense ? expense.id : '';
  $('#expenseDate').value = expense ? expense.date : todayISO();
  populateExpenseCategoryOptions(expense ? expense.category : undefined);
  $('#expenseDescription').value = expense ? (expense.description || '') : '';
  $('#expenseAmount').value = expense ? expense.amount : '';
  openModal('expenseModal');
}

$('#btnAddExpense').addEventListener('click', () => openExpenseModal(null));

/* Same Enter-key/page-reload fix as #productForm above — see that comment. */
$('#expenseForm').addEventListener('submit', (e) => { e.preventDefault(); $('#saveExpenseBtn').click(); });

$('#saveExpenseBtn').addEventListener('click', withErrorToast(() => {
  if (blockIfViewer()) return;
  const form = $('#expenseForm');
  if (!form.reportValidity()) return;
  const expense = {
    id: $('#expenseId').value || undefined,
    date: $('#expenseDate').value,
    category: $('#expenseCategory').value.trim(),
    description: $('#expenseDescription').value.trim(),
    amount: Number($('#expenseAmount').value),
  };
  Store.saveExpense(expense);
  closeModal('expenseModal');
  renderExpenses();
  toast('Expense saved');
}));

document.addEventListener('click', withErrorToast((e) => {
  const editId = e.target.getAttribute && e.target.getAttribute('data-edit-expense');
  if (editId) openExpenseModal(Store.getExpenses().find(x => x.id === editId));
  const delBtn = e.target.closest && e.target.closest('[data-delete-expense]');
  const delId = delBtn ? delBtn.getAttribute('data-delete-expense') : null;
  if (delId) {
    if (blockIfViewer()) return;
    if (blockDeleteIfNotAdmin()) return;
    if (confirm('Delete this expense?')) { Store.deleteExpense(delId); renderExpenses(); toast('Expense deleted'); }
  }
}));

/* =====================================================================
   DEFAULT CONFIGURATIONS (Units, GST Rates, Expense Categories, Terms & Conditions)
   These are pick-lists only — every consumer (Products, line items, Expenses, Quotations)
   copies the selected value by plain value at the moment it's chosen/saved, so editing or
   deleting a config row here never retroactively changes any previously-saved record.
===================================================================== */
const CONFIG_TYPES = {
  unit: {
    getAll: () => Store.getUnits(), save: (r) => Store.saveUnit(r), del: (id) => Store.deleteUnit(id),
    field: 'name', fieldKind: 'text', label: 'Unit Name', tbody: '#unitsConfigTbody',
  },
  gstRate: {
    getAll: () => Store.getGstRates(), save: (r) => Store.saveGstRate(r), del: (id) => Store.deleteGstRate(id),
    field: 'value', fieldKind: 'number', label: 'GST Rate (%)', tbody: '#gstRatesConfigTbody',
  },
  expenseCategory: {
    getAll: () => Store.getExpenseCategories(), save: (r) => Store.saveExpenseCategory(r), del: (id) => Store.deleteExpenseCategory(id),
    field: 'name', fieldKind: 'text', label: 'Category Name', tbody: '#expenseCategoriesConfigTbody',
  },
  term: {
    getAll: () => Store.getTermsTemplates(), save: (r) => Store.saveTermsTemplate(r), del: (id) => Store.deleteTermsTemplate(id),
    field: 'text', fieldKind: 'textarea', label: 'Clause Text', tbody: '#termsConfigTbody',
  },
  amcTerm: {
    getAll: () => Store.getAmcTermsTemplates(), save: (r) => Store.saveAmcTermsTemplate(r), del: (id) => Store.deleteAmcTermsTemplate(id),
    field: 'text', fieldKind: 'textarea', label: 'Clause Text', tbody: '#amcTermsConfigTbody',
  },
};

function renderConfigTable(type) {
  const cfg = CONFIG_TYPES[type];
  const tbody = $(cfg.tbody);
  const rows = cfg.getAll();
  if (!rows.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="2">No entries yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(r => `
    <tr>
      <td>${escapeHtml(String(r[cfg.field]))}${cfg.field === 'value' ? '%' : ''}</td>
      <td><div class="actions-cell">
        <button class="btn btn-secondary btn-sm" data-edit-config-type="${type}" data-edit-config-id="${r.id}">Edit</button>
        ${canDelete() ? `<button class="btn btn-danger btn-sm" data-delete-config-type="${type}" data-delete-config-id="${r.id}" title="Delete" aria-label="Delete"><svg class="icon-trash" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ''}
      </div></td>
    </tr>`).join('');
}
function renderUnitsConfig() { renderConfigTable('unit'); }
function renderGstRatesConfig() { renderConfigTable('gstRate'); }
function renderExpenseCategoriesConfig() { renderConfigTable('expenseCategory'); }
function renderTermsConfig() { renderConfigTable('term'); }
function renderAmcTermsConfig() { renderConfigTable('amcTerm'); }
function renderAllConfigTables() { renderUnitsConfig(); renderGstRatesConfig(); renderExpenseCategoriesConfig(); renderTermsConfig(); renderAmcTermsConfig(); }

function openConfigModal(type, id) {
  const cfg = CONFIG_TYPES[type];
  const item = id ? cfg.getAll().find(r => r.id === id) : null;
  $('#configItemModalTitle').textContent = (item ? 'Edit ' : 'Add ') + cfg.label;
  $('#configItemType').value = type;
  $('#configItemId').value = item ? item.id : '';
  $('#configItemTextFieldWrap').style.display = cfg.fieldKind === 'text' ? '' : 'none';
  $('#configItemNumberFieldWrap').style.display = cfg.fieldKind === 'number' ? '' : 'none';
  $('#configItemTextareaFieldWrap').style.display = cfg.fieldKind === 'textarea' ? '' : 'none';
  if (cfg.fieldKind === 'text') {
    $('#configItemFieldLabel').textContent = cfg.label;
    $('#configItemTextValue').value = item ? item[cfg.field] : '';
  }
  if (cfg.fieldKind === 'number') {
    $('#configItemNumberValue').value = item ? item[cfg.field] : '';
  }
  if (cfg.fieldKind === 'textarea') {
    $('#configItemTextareaValue').value = item ? item[cfg.field] : '';
  }
  openModal('configItemModal');
}

function refreshConfigConsumers(type) {
  if (type === 'unit') { populateUnitOptions(); populateProductsFilterOptions(); }
  if (type === 'gstRate') { populateGstRateOptions($('#productGst')); populateProductsFilterOptions(); }
  if (type === 'expenseCategory') { populateExpenseCategoryOptions(); populateExpensesFilterOptions(); }
}

$('#saveConfigItemBtn').addEventListener('click', withErrorToast(() => {
  if (blockIfViewer()) return;
  const type = $('#configItemType').value;
  const cfg = CONFIG_TYPES[type];
  const value = cfg.fieldKind === 'text' ? $('#configItemTextValue').value.trim()
    : cfg.fieldKind === 'number' ? Number($('#configItemNumberValue').value)
    : $('#configItemTextareaValue').value.trim();
  if (cfg.fieldKind !== 'number' && !value) { toast('Value is required'); return; }
  if (cfg.fieldKind === 'number' && !($('#configItemNumberValue').value)) { toast('Value is required'); return; }
  const editingId = $('#configItemId').value;
  if (type === 'gstRate' && Store.getGstRates().some(r => r.id !== editingId && r.value === value)) {
    toast(`A GST Rate of ${value}% already exists`);
    return;
  }
  const record = { id: editingId || undefined, [cfg.field]: value };
  cfg.save(record);
  closeModal('configItemModal');
  renderConfigTable(type);
  refreshConfigConsumers(type);
  toast('Saved');
}));

document.addEventListener('click', withErrorToast((e) => {
  const addType = e.target.getAttribute && e.target.getAttribute('data-add-config');
  if (addType) openConfigModal(addType, null);
  const editType = e.target.getAttribute && e.target.getAttribute('data-edit-config-type');
  if (editType) openConfigModal(editType, e.target.getAttribute('data-edit-config-id'));
  const delConfigBtn = e.target.closest && e.target.closest('[data-delete-config-type]');
  const delType = delConfigBtn ? delConfigBtn.getAttribute('data-delete-config-type') : null;
  if (delType) {
    if (blockIfViewer()) return;
    if (blockDeleteIfNotAdmin()) return;
    const delId = delConfigBtn.getAttribute('data-delete-config-id');
    if (confirm('Delete this entry? Existing records that used it will keep their own saved value.')) {
      CONFIG_TYPES[delType].del(delId);
      renderConfigTable(delType);
      refreshConfigConsumers(delType);
      toast('Deleted');
    }
  }
}));

function populateUnitOptions(selectedValue) {
  const el = $('#productUnit');
  let names = Store.getUnits().map(u => u.name);
  if (selectedValue && !names.includes(selectedValue)) names = names.concat([selectedValue]);
  el.innerHTML = names.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
  if (selectedValue) el.value = selectedValue;
}

function populateGstRateOptions(selectEl, selectedValue) {
  let values = Store.getGstRates().map(r => r.value);
  if (selectedValue !== undefined && selectedValue !== null && selectedValue !== '' && !values.includes(Number(selectedValue))) {
    values = values.concat([Number(selectedValue)]);
  }
  values.sort((a, b) => a - b);
  selectEl.innerHTML = values.map(v => `<option value="${v}">${v}%</option>`).join('');
  if (selectedValue !== undefined && selectedValue !== null && selectedValue !== '') selectEl.value = String(Number(selectedValue));
}

function populateExpenseCategoryOptions(selectedValue) {
  const el = $('#expenseCategory');
  let names = Store.getExpenseCategories().map(c => c.name);
  if (selectedValue && !names.includes(selectedValue)) names = names.concat([selectedValue]);
  el.innerHTML = names.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
  if (selectedValue) el.value = selectedValue;
}

/* =====================================================================
   PAYMENTS (grouped by company, collapsible — default collapsed)
===================================================================== */
let expandedPaymentCompanies = new Set();

/* "Pending" for an invoice is whatever invoiceBalance() says is still owed —
   NOT just a partial payment's 'pending' shortfall. An invoice with no payment
   recorded at all is entirely pending, which the old shortfall-only logic
   showed as "-", disagreeing with Outstanding/Summary (both use invoiceBalance). */
function invoicePendingAmount(inv) {
  return Math.max(invoiceBalance(inv), 0);
}
function invoicePendingCellHtml(inv) {
  const p = invoicePendingAmount(inv);
  return p > 0.009 ? fmt(p) : '-';
}

function paymentInvoiceRow(inv) {
  const pay = inv.payment || {};
  return `
    <tr>
      <td>${escapeHtml(inv.invoiceNo)}</td>
      <td>${fmt(inv.subtotal)}</td>
      <td>${fmt((Number(inv.cgst) || 0) + (Number(inv.sgst) || 0) + (Number(inv.igst) || 0))}</td>
      <td>${fmt(inv.total)}</td>
      <td>${pay.received ? fmt(pay.amountReceived) : '-'}</td>
      <td>${invoicePendingCellHtml(inv)}</td>
      <td>${pay.received && pay.shortfallType === 'tds' && pay.shortfallAmount > 0.009 ? fmt(pay.shortfallAmount) : '-'}</td>
      <td>${pay.received ? fmtDateShort(pay.paymentDate) : '-'}</td>
      <td>${expectedPaymentDate(inv)}</td>
      <td>${paymentStatusBadge(inv)}</td>
      <td><div class="actions-cell">
        <button class="btn btn-success btn-sm" data-record-payment="${inv.id}">${pay.received ? 'Edit Payment' : 'Record Payment'}</button>
      </div></td>
    </tr>`;
}

function renderPayments() {
  const container = $('#paymentsByCompany');
  const invoices = realInvoices();
  if (!invoices.length) {
    container.innerHTML = `<div class="card" style="padding:30px; text-align:center; color:var(--text-muted);">No invoices yet.</div>`;
    return;
  }
  const companies = Store.getCompanies();
  const groups = companies.map(c => {
    let list = invoices.filter(i => i.companyId === c.id).map(inv => {
      const pay = inv.payment || {};
      return Object.assign({}, inv, {
        _gst: (Number(inv.cgst) || 0) + (Number(inv.sgst) || 0) + (Number(inv.igst) || 0),
        _amountReceived: pay.received ? (Number(pay.amountReceived) || 0) : 0,
        _pending: invoicePendingAmount(inv),
        _tds: pay.received && pay.shortfallType === 'tds' ? (Number(pay.shortfallAmount) || 0) : 0,
        _paymentDate: pay.received ? pay.paymentDate : '',
        _status: paymentStatusText(inv),
      });
    });
    list = sortState.payments ? sortRows(list, 'payments') : list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return { company: c, invoices: list };
  }).filter(g => g.invoices.length > 0);

  container.innerHTML = groups.map(g => {
    const outstanding = g.invoices.reduce((sum, inv) => sum + Math.max(invoiceBalance(inv), 0), 0);
    const expanded = expandedPaymentCompanies.has(g.company.id);
    const meta = `${g.invoices.length} invoice${g.invoices.length === 1 ? '' : 's'} · Outstanding ${fmt(outstanding)}`;
    const pageMeta = paginateRows(g.invoices, 'payments', g.company.id);
    return `
    <div class="card accordion-item">
      <div class="accordion-header ${expanded ? 'expanded' : ''}" data-toggle-company="${g.company.id}">
        <span class="accordion-caret">&#9656;</span>
        <span class="accordion-title">${escapeHtml(g.company.name)}</span>
        <span class="accordion-meta">${meta}</span>
      </div>
      <div class="accordion-body" style="display:${expanded ? '' : 'none'};">
        <table>
          <thead>
            <tr>
              <th class="sortable" data-sort-table="payments" data-sort-key="invoiceNo" data-sort-type="text">Invoice No</th>
              <th class="sortable" data-sort-table="payments" data-sort-key="subtotal" data-sort-type="number">Total</th>
              <th class="sortable" data-sort-table="payments" data-sort-key="_gst" data-sort-type="number">GST</th>
              <th class="sortable" data-sort-table="payments" data-sort-key="total" data-sort-type="number">Invoice Total</th>
              <th class="sortable" data-sort-table="payments" data-sort-key="_amountReceived" data-sort-type="number">Amount Received</th>
              <th class="sortable" data-sort-table="payments" data-sort-key="_pending" data-sort-type="number">Pending</th>
              <th class="sortable" data-sort-table="payments" data-sort-key="_tds" data-sort-type="number">TDS</th>
              <th class="sortable" data-sort-table="payments" data-sort-key="_paymentDate" data-sort-type="date">Payment Date</th>
              <th>Expected Payment</th>
              <th class="sortable" data-sort-table="payments" data-sort-key="_status" data-sort-type="text">Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>${pageMeta.pageRows.map(paymentInvoiceRow).join('')}</tbody>
        </table>
        ${renderPaginationBar('payments', pageMeta, g.company.id)}
      </div>
    </div>`;
  }).join('');
  updateSortIndicators('payments');
}

document.addEventListener('click', (e) => {
  const invId = e.target.getAttribute && e.target.getAttribute('data-record-payment');
  if (invId) openPaymentModal(invId);
  const toggleHeader = e.target.closest && e.target.closest('[data-toggle-company]');
  if (toggleHeader) {
    const cid = toggleHeader.getAttribute('data-toggle-company');
    if (expandedPaymentCompanies.has(cid)) expandedPaymentCompanies.delete(cid); else expandedPaymentCompanies.add(cid);
    renderPayments();
  }
});

function openPaymentModal(invoiceId) {
  const inv = Store.getInvoices().find(i => i.id === invoiceId);
  $('#paymentInvoiceId').value = inv.id;
  $('#paymentInvoiceTotal').value = fmt(inv.total);
  const pay = inv.payment || {};
  $('#paymentAmountReceived').value = pay.received ? pay.amountReceived : inv.total;
  $('#paymentDate').value = pay.received && pay.paymentDate ? pay.paymentDate : todayISO();
  $('#paymentShortfallType').value = pay.shortfallType || 'pending';
  updateShortfallVisibility(inv.total);
  openModal('paymentModal');
}

function updateShortfallVisibility(invoiceTotal) {
  const received = Number($('#paymentAmountReceived').value) || 0;
  const shortfall = Number(invoiceTotal) - received;
  const wrap = $('#paymentShortfallWrap');
  const hint = $('#paymentShortfallHint');
  if (shortfall > 0.009) {
    wrap.style.display = '';
    hint.textContent = `Amount received is less than invoice total by ${fmt(shortfall)}. Please classify the shortfall.`;
  } else if (shortfall < -0.009) {
    wrap.style.display = 'none';
    hint.textContent = `Amount received exceeds invoice total by ${fmt(-shortfall)}.`;
  } else {
    wrap.style.display = 'none';
    hint.textContent = '';
  }
}

$('#paymentAmountReceived').addEventListener('input', () => {
  const total = Number(String($('#paymentInvoiceTotal').value).replace(/,/g, ''));
  updateShortfallVisibility(total);
});

$('#savePaymentBtn').addEventListener('click', withErrorToast(() => {
  if (blockIfViewer()) return;
  const invoiceId = $('#paymentInvoiceId').value;
  // Clone before mutating — Store.getInvoices() can hand back a live reference
  // into the Supabase backend's shared cache (supabaseData/syncedSupabaseData
  // alias the same objects), and mutating that shared object in place here
  // silently corrupts the "last confirmed synced" baseline too, making this
  // change invisible to the next sync diff and dropping it before it ever
  // reaches the server. Every other Save handler in this app already avoids
  // this by building a fresh object instead of mutating a fetched one.
  const original = Store.getInvoices().find(i => i.id === invoiceId);
  const inv = original ? Object.assign({}, original) : original;
  const amountReceived = Number($('#paymentAmountReceived').value);
  const paymentDate = $('#paymentDate').value;
  if (!paymentDate || isNaN(amountReceived) || amountReceived < 0) { toast('Amount received must be a valid, non-negative number'); return; }
  if (amountReceived > inv.total + 0.009) { toast(`Amount received cannot exceed the invoice total of ${fmt(inv.total)}`); return; }
  if (amountReceived === 0) {
    // Recording a ₹0 payment is treated as un-recording any payment at all.
    inv.payment = { received: false, amountReceived: null, paymentDate: null, shortfallType: null, shortfallAmount: 0 };
  } else {
    const shortfall = inv.total - amountReceived;
    inv.payment = {
      received: true,
      amountReceived,
      paymentDate,
      shortfallType: shortfall > 0.009 ? $('#paymentShortfallType').value : null,
      shortfallAmount: shortfall > 0.009 ? shortfall : 0,
    };
  }
  Store.saveInvoice(inv);
  closeModal('paymentModal');
  renderInvoices();
  renderPayments();
  renderSalesByCompany();
  toast('Payment recorded');
}));

/* =====================================================================
   SUMMARY (outstanding by company + sales over time)
===================================================================== */
function computeCompanyOutstanding() {
  const companies = Store.getCompanies();
  const invoices = realInvoices();
  return companies.map(c => {
    const invs = invoices.filter(i => i.companyId === c.id);
    let owed = 0, gstOwed = 0, subtotalOwed = 0, unpaidCount = 0, oldestUnpaidDate = null;
    invs.forEach(inv => {
      const bal = invoiceBalance(inv);
      if (bal > 0.009) {
        owed += bal;
        gstOwed += (Number(inv.cgst) || 0) + (Number(inv.sgst) || 0) + (Number(inv.igst) || 0);
        subtotalOwed += Number(inv.subtotal) || 0;
        unpaidCount++;
        if (!oldestUnpaidDate || new Date(inv.date) < new Date(oldestUnpaidDate)) oldestUnpaidDate = inv.date;
      }
    });
    const expectedDate = oldestUnpaidDate ? addDays(oldestUnpaidDate, c.paymentTermsDays) : null;
    return { company: c, invoiceCount: invs.length, unpaidCount, owed, gstOwed, subtotalOwed, expectedDate };
  }).filter(r => r.invoiceCount > 0);
}

/* Mirror-image of computeCompanyOutstanding() for the purchase side — a
   purchase has no invoiceBalance()-style partial-payment concept, just the
   flat paymentDone boolean, so "owed" is simply the sum of unpaid purchases'
   own totals. Used by both Company 360's stat cards and the Company tab's
   own tiles, so a purchase company's "Outstanding" figure is never silently
   blank just because computeCompanyOutstanding() (sales-only) has nothing
   for it. */
function computeCompanyPurchaseOutstanding() {
  const companies = Store.getCompanies();
  const purchases = Store.getPurchases();
  return companies.map(c => {
    const pur = purchases.filter(p => p.companyId === c.id);
    let owed = 0, unpaidCount = 0;
    pur.forEach(p => {
      if (!p.paymentDone) {
        owed += Number(p.total) || 0;
        unpaidCount++;
      }
    });
    return { company: c, purchaseCount: pur.length, unpaidCount, owed };
  }).filter(r => r.purchaseCount > 0);
}

function renderSummaryOutstanding() {
  const tbody = $('#summaryOutstandingTbody');
  let rows = computeCompanyOutstanding().map(r => Object.assign({}, r, { _companyName: r.company.name }));
  rows = sortState.summaryOutstanding ? sortRows(rows, 'summaryOutstanding') : rows;
  if (!rows.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="6">No invoices yet.</td></tr>`;
    updateSortIndicators('summaryOutstanding');
    if (isModernThemeActive) renderSummaryOutstandingTiles();
    return;
  }
  tbody.innerHTML = rows.map(r => `
    <tr>
      <td>${escapeHtml(r.company.name)}</td>
      <td>${r.unpaidCount}</td>
      <td>${r.subtotalOwed > 0.009 ? fmt(r.subtotalOwed) : '-'}</td>
      <td>${r.gstOwed > 0.009 ? fmt(r.gstOwed) : '-'}</td>
      <td>${r.owed > 0.009 ? fmt(r.owed) : '-'}</td>
      <td>${r.expectedDate ? fmtDateShort(r.expectedDate) : '-'}</td>
    </tr>
  `).join('');
  updateSortIndicators('summaryOutstanding');
  if (isModernThemeActive) renderSummaryOutstandingTiles();
}

/* Modern-theme-only tile grid for Summary's Outstanding-by-Company, scoped to
   Sales Companies only and sorted by Amount Owed desc, Expected Payment Date
   asc as the tiebreak — a distinct view from the classic table above, not fed
   by sortState.summaryOutstanding (which is a user-driven column sort for the
   table only). */
function renderSummaryOutstandingTiles() {
  const grid = $('#summaryOutstandingTileGrid');
  const rows = computeCompanyOutstanding()
    .filter(r => r.company.isSalesCompany)
    .sort((a, b) => {
      if (b.owed !== a.owed) return b.owed - a.owed;
      if (!a.expectedDate) return 1;
      if (!b.expectedDate) return -1;
      return new Date(a.expectedDate) - new Date(b.expectedDate);
    });
  if (!rows.length) {
    grid.innerHTML = `<div class="card" style="padding:30px; text-align:center; color:var(--text-muted);">No sales companies with invoices yet.</div>`;
    return;
  }
  grid.innerHTML = rows.map(r => `
    <div class="card company-tile" data-open-company="${r.company.id}">
      <div class="tile-top">
        <div class="avatar">${escapeHtml((r.company.name || '?').trim().slice(0, 2).toUpperCase())}</div>
        <div>
          <p class="tile-name">${escapeHtml(r.company.name)}</p>
          <div class="tile-addr">${r.unpaidCount} unpaid invoice${r.unpaidCount === 1 ? '' : 's'}</div>
        </div>
      </div>
      <div class="tile-stats">
        <div class="stat-chip ${r.owed > 0.009 ? 'owed' : 'clear'}">
          <span class="num">${r.owed > 0.009 ? fmt(r.owed) : 'All paid'}</span>
          <span class="label">Amount Owed</span>
        </div>
        <div class="stat-chip neutral">
          <span class="num">${r.expectedDate ? fmtDateShort(r.expectedDate) : '-'}</span>
          <span class="label">Expected Payment</span>
        </div>
      </div>
    </div>
  `).join('');
}

let summaryPeriodMode = 'annual';

function computeSalesByPeriod(mode) {
  const invoices = realInvoices();
  const map = new Map();
  invoices.forEach(inv => {
    const key = mode === 'annual' ? currentFinancialYear(parseLocalDate(inv.date)) : inv.date.slice(0, 7);
    if (!map.has(key)) map.set(key, { sales: 0, received: 0, tds: 0 });
    const row = map.get(key);
    row.sales += Number(inv.total) || 0;
    row.received += inv.payment && inv.payment.received ? Number(inv.payment.amountReceived) || 0 : 0;
    row.tds += inv.payment && inv.payment.received && inv.payment.shortfallType === 'tds' ? Number(inv.payment.shortfallAmount) || 0 : 0;
  });
  return Array.from(map.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([key, v]) => ({
      key,
      period: mode === 'annual' ? `FY ${key}` : formatMonthLabel(key),
      sales: v.sales,
      received: v.received,
      tds: v.tds,
      pending: v.sales - v.received - v.tds,
    }));
}

function formatMonthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
}

function renderSummarySales() {
  const tbody = $('#summarySalesTbody');
  let rows = computeSalesByPeriod(summaryPeriodMode);
  rows = sortState.summarySales ? sortRows(rows, 'summarySales') : rows;
  if (!rows.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="5">No invoices yet.</td></tr>`;
    updateSortIndicators('summarySales');
    return;
  }
  tbody.innerHTML = rows.map(r => `
    <tr>
      <td>${escapeHtml(r.period)}</td>
      <td>${fmt(r.sales)}</td>
      <td>${fmt(r.received)}</td>
      <td>${fmt(r.tds)}</td>
      <td>${fmt(r.pending)}</td>
    </tr>
  `).join('');
  updateSortIndicators('summarySales');
}

$('#summaryAnnualBtn').addEventListener('click', () => {
  summaryPeriodMode = 'annual';
  $('#summaryAnnualBtn').classList.add('active');
  $('#summaryMonthlyBtn').classList.remove('active');
  renderSummarySales();
});
$('#summaryMonthlyBtn').addEventListener('click', () => {
  summaryPeriodMode = 'monthly';
  $('#summaryMonthlyBtn').classList.add('active');
  $('#summaryAnnualBtn').classList.remove('active');
  renderSummarySales();
});

function renderSummaryPendingStats() {
  const rows = computeCompanyOutstanding();
  const totalOwed = rows.reduce((s, r) => s + r.owed, 0);
  const unpaidInvoices = rows.reduce((s, r) => s + r.unpaidCount, 0);
  const companiesOwing = rows.filter(r => r.owed > 0.009).length;
  $('#summaryPendingStats').innerHTML = `
    <div class="stat-card ${totalOwed > 0.009 ? 'negative' : ''}"><div class="label">Total Pending Payments</div><div class="value">${fmt(totalOwed)}</div></div>
    <div class="stat-card"><div class="label">Unpaid Invoices</div><div class="value">${unpaidInvoices}</div></div>
    <div class="stat-card"><div class="label">Companies Owing</div><div class="value">${companiesOwing}</div></div>
  `;
}

function renderSummary() {
  renderSummaryPendingStats();
  renderSummaryOutstanding();
}

/* =====================================================================
   PROFIT & LOSS
===================================================================== */
function computeProfitLossByPeriod(mode) {
  const map = new Map();
  function ensure(key) {
    if (!map.has(key)) map.set(key, { sales: 0, purchases: 0, expenses: 0, tds: 0 });
    return map.get(key);
  }
  const keyFor = (dateStr) => mode === 'annual' ? currentFinancialYear(parseLocalDate(dateStr)) : dateStr.slice(0, 7);
  realInvoices().forEach(inv => {
    const row = ensure(keyFor(inv.date));
    row.sales += Number(inv.subtotal) || 0;
    row.tds += inv.payment && inv.payment.received && inv.payment.shortfallType === 'tds' ? Number(inv.payment.shortfallAmount) || 0 : 0;
  });
  Store.getPurchases().forEach(p => { ensure(keyFor(p.date)).purchases += Number(p.subtotal) || 0; });
  Store.getExpenses().forEach(e => { ensure(keyFor(e.date)).expenses += Number(e.amount) || 0; });
  return Array.from(map.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([key, v]) => ({
      key,
      period: mode === 'annual' ? `FY ${key}` : formatMonthLabel(key),
      ...v,
      profit: v.sales - v.purchases - v.expenses,
    }));
}

let pnlPeriodMode = 'annual';

function renderProfitLoss() {
  const rows = computeProfitLossByPeriod(pnlPeriodMode);
  const totals = rows.reduce((acc, r) => ({
    sales: acc.sales + r.sales,
    purchases: acc.purchases + r.purchases,
    expenses: acc.expenses + r.expenses,
    profit: acc.profit + r.profit,
    tds: acc.tds + r.tds,
  }), { sales: 0, purchases: 0, expenses: 0, profit: 0, tds: 0 });

  $('#pnlStatCards').innerHTML = `
    <div class="stat-card"><div class="label">Total Sales</div><div class="value">${fmt(totals.sales)}</div></div>
    <div class="stat-card"><div class="label">Total Purchases</div><div class="value">${fmt(totals.purchases)}</div></div>
    <div class="stat-card"><div class="label">Total Expenses</div><div class="value">${fmt(totals.expenses)}</div></div>
    <div class="stat-card"><div class="label">Total TDS Deducted</div><div class="value">${fmt(totals.tds)}</div></div>
    <div class="stat-card ${totals.profit < 0 ? 'negative' : 'positive'}"><div class="label">Net Profit / Loss</div><div class="value">${fmt(totals.profit)}</div></div>
  `;

  const tbody = $('#pnlTbody');
  const sortedRows = sortState.pnl ? sortRows(rows, 'pnl') : rows;
  if (!sortedRows.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="6">No sales, purchases, or expenses recorded yet.</td></tr>`;
    updateSortIndicators('pnl');
    return;
  }
  tbody.innerHTML = sortedRows.map(r => `
    <tr>
      <td>${escapeHtml(r.period)}</td>
      <td>${fmt(r.sales)}</td>
      <td>${fmt(r.tds)}</td>
      <td>${fmt(r.purchases)}</td>
      <td>${fmt(r.expenses)}</td>
      <td>${fmt(r.profit)}</td>
    </tr>
  `).join('');
  updateSortIndicators('pnl');
}

$('#pnlAnnualBtn').addEventListener('click', () => {
  pnlPeriodMode = 'annual';
  $('#pnlAnnualBtn').classList.add('active');
  $('#pnlMonthlyBtn').classList.remove('active');
  renderProfitLoss();
});
$('#pnlMonthlyBtn').addEventListener('click', () => {
  pnlPeriodMode = 'monthly';
  $('#pnlMonthlyBtn').classList.add('active');
  $('#pnlAnnualBtn').classList.remove('active');
  renderProfitLoss();
});

/* =====================================================================
   GST PAYMENT (monthly output vs. input GST owed to the government)
===================================================================== */
function computeGSTByPeriod(mode) {
  const map = new Map();
  function ensure(key) {
    if (!map.has(key)) map.set(key, { output: 0, input: 0 });
    return map.get(key);
  }
  const keyFor = (dateStr) => mode === 'annual' ? currentFinancialYear(parseLocalDate(dateStr)) : dateStr.slice(0, 7);
  realInvoices().forEach(inv => {
    const row = ensure(keyFor(inv.date));
    row.output += (Number(inv.cgst) || 0) + (Number(inv.sgst) || 0) + (Number(inv.igst) || 0);
  });
  Store.getPurchases().forEach(p => {
    const row = ensure(keyFor(p.date));
    row.input += (Number(p.cgst) || 0) + (Number(p.sgst) || 0) + (Number(p.igst) || 0);
  });
  return Array.from(map.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([key, v]) => ({
      key,
      period: mode === 'annual' ? `FY ${key}` : formatMonthLabel(key),
      output: v.output,
      input: v.input,
      net: v.output - v.input,
      dueDate: mode === 'monthly' ? gstDueDate(key) : null,
    }));
}

function gstDueDate(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m, 20).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

let gstPeriodMode = 'annual';

function renderGstPayment() {
  const rows = computeGSTByPeriod(gstPeriodMode);
  const totals = rows.reduce((acc, r) => ({
    output: acc.output + r.output,
    input: acc.input + r.input,
    net: acc.net + r.net,
  }), { output: 0, input: 0, net: 0 });

  $('#gstStatCards').innerHTML = `
    <div class="stat-card"><div class="label">Total Output GST (Collected)</div><div class="value">${fmt(totals.output)}</div></div>
    <div class="stat-card"><div class="label">Total Input GST (ITC)</div><div class="value">${fmt(totals.input)}</div></div>
    <div class="stat-card"><div class="label">Net GST Payable</div><div class="value">${fmt(totals.net)}</div></div>
  `;

  const tbody = $('#gstTbody');
  const sortedRows = sortState.gst ? sortRows(rows, 'gst') : rows;
  if (!sortedRows.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="5">No invoices or purchases recorded yet.</td></tr>`;
    updateSortIndicators('gst');
    return;
  }
  tbody.innerHTML = sortedRows.map(r => `
    <tr>
      <td>${escapeHtml(r.period)}</td>
      <td>${fmt(r.output)}</td>
      <td>${fmt(r.input)}</td>
      <td>${fmt(r.net)}</td>
      <td>${r.dueDate ? escapeHtml(r.dueDate) : '-'}</td>
    </tr>
  `).join('');
  updateSortIndicators('gst');
}

$('#gstAnnualBtn').addEventListener('click', () => {
  gstPeriodMode = 'annual';
  $('#gstAnnualBtn').classList.add('active');
  $('#gstMonthlyBtn').classList.remove('active');
  renderGstPayment();
});
$('#gstMonthlyBtn').addEventListener('click', () => {
  gstPeriodMode = 'monthly';
  $('#gstMonthlyBtn').classList.add('active');
  $('#gstAnnualBtn').classList.remove('active');
  renderGstPayment();
});

/* =====================================================================
   CHARTS (Charts tab: Company Sales / Product Sales / Pending Payments /
   Purchases by Company / Cash-Manual Expenses)
===================================================================== */
const CHART_COLORS = ['#2f6fed', '#1a9c5f', '#d9432f', '#b8860b', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#0d9488'];
function colorForIndex(i) { return CHART_COLORS[i % CHART_COLORS.length]; }

/** Sums every invoice's total by company — all-time, no period filter, so any invoice (past, present, or backdated) always counts. */
function computeCompanySalesTotals(fy) {
  const totals = new Map(); // companyId -> total
  realInvoices()
    .filter(inv => fy === undefined || currentFinancialYear(parseLocalDate(inv.date)) === fy)
    .forEach(inv => {
      totals.set(inv.companyId, (totals.get(inv.companyId) || 0) + (Number(inv.total) || 0));
    });
  return Array.from(totals.entries())
    .map(([companyId, total]) => ({ name: companyName(companyId) || 'Unknown Company', value: Math.round(total * 100) / 100 }))
    .filter(s => s.value > 0.009)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Sums every invoice line item's total (qty*rate*(1+gst%), matching pdf.js's buildItemRows) by product name — all-time, no period filter. */
function computeProductSalesTotals(fy) {
  const totals = new Map(); // product name -> total
  realInvoices()
    .filter(inv => fy === undefined || currentFinancialYear(parseLocalDate(inv.date)) === fy)
    .forEach(inv => {
      (inv.items || []).forEach(item => {
        const taxable = (Number(item.qty) || 0) * (Number(item.rate) || 0);
        const lineTotal = taxable * (1 + (Number(item.gstPercent) || 0) / 100);
        totals.set(item.name, (totals.get(item.name) || 0) + lineTotal);
      });
    });
  return Array.from(totals.entries())
    .map(([name, total]) => ({ name, value: Math.round(total * 100) / 100 }))
    .filter(s => s.value > 0.009)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Indian FY quarter: Q1 Apr-Jun, Q2 Jul-Sep, Q3 Oct-Dec, Q4 Jan-Mar (aligns with currentFinancialYear's Apr-start FY). */
function financialQuarterOf(date) {
  const month = date.getMonth(); // 0 = Jan
  if (month >= 3 && month <= 5) return 1;
  if (month >= 6 && month <= 8) return 2;
  if (month >= 9 && month <= 11) return 3;
  return 4;
}

function salesTrendPeriodKey(mode, dateStr) {
  const d = parseLocalDate(dateStr);
  if (mode === 'annual') {
    const fy = currentFinancialYear(d);
    return { key: fy, label: `FY ${fy}` };
  }
  if (mode === 'quarterly') {
    const fy = currentFinancialYear(d);
    const q = financialQuarterOf(d);
    return { key: `${fy}-Q${q}`, label: `Q${q} FY ${fy}` };
  }
  const ym = dateStr.slice(0, 7);
  return { key: ym, label: formatMonthLabel(ym) };
}

/** Groups invoice totals by company and by period (mode: 'monthly' | 'quarterly' | 'annual') for the Trend bar view. */
function computeCompanySalesByPeriod(mode) {
  const periodLabels = new Map();
  const companyTotals = new Map(); // companyId -> Map(periodKey -> total)

  realInvoices().forEach(inv => {
    const { key, label } = salesTrendPeriodKey(mode, inv.date);
    if (!periodLabels.has(key)) periodLabels.set(key, label);
    if (!companyTotals.has(inv.companyId)) companyTotals.set(inv.companyId, new Map());
    const perPeriod = companyTotals.get(inv.companyId);
    perPeriod.set(key, (perPeriod.get(key) || 0) + (Number(inv.total) || 0));
  });

  const sortedKeys = Array.from(periodLabels.keys()).sort();
  const labels = sortedKeys.map(k => periodLabels.get(k));
  const datasets = Array.from(companyTotals.entries())
    .map(([companyId, perPeriod]) => ({
      name: companyName(companyId) || 'Unknown Company',
      data: sortedKeys.map(k => Math.round((perPeriod.get(k) || 0) * 100) / 100),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { labels, datasets };
}

/** Groups each invoice line item's total by product name and period (mode: 'monthly' | 'quarterly' | 'annual') for the Trend bar view. */
function computeProductSalesByPeriod(mode) {
  const periodLabels = new Map();
  const productTotals = new Map(); // product name -> Map(periodKey -> total)

  realInvoices().forEach(inv => {
    const { key, label } = salesTrendPeriodKey(mode, inv.date);
    if (!periodLabels.has(key)) periodLabels.set(key, label);
    (inv.items || []).forEach(item => {
      const taxable = (Number(item.qty) || 0) * (Number(item.rate) || 0);
      const lineTotal = taxable * (1 + (Number(item.gstPercent) || 0) / 100);
      if (!productTotals.has(item.name)) productTotals.set(item.name, new Map());
      const perPeriod = productTotals.get(item.name);
      perPeriod.set(key, (perPeriod.get(key) || 0) + lineTotal);
    });
  });

  const sortedKeys = Array.from(periodLabels.keys()).sort();
  const labels = sortedKeys.map(k => periodLabels.get(k));
  const datasets = Array.from(productTotals.entries())
    .map(([name, perPeriod]) => ({
      name,
      data: sortedKeys.map(k => Math.round((perPeriod.get(k) || 0) * 100) / 100),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { labels, datasets };
}

/** Sums every purchase's total by company — all-time, no period filter, mirrors computeCompanySalesTotals. */
function computePurchaseCompanyTotals(fy) {
  const totals = new Map(); // companyId -> total
  Store.getPurchases()
    .filter(p => fy === undefined || currentFinancialYear(parseLocalDate(p.date)) === fy)
    .forEach(p => {
      totals.set(p.companyId, (totals.get(p.companyId) || 0) + (Number(p.total) || 0));
    });
  return Array.from(totals.entries())
    .map(([companyId, total]) => ({ name: companyName(companyId) || 'Unknown Company', value: Math.round(total * 100) / 100 }))
    .filter(s => s.value > 0.009)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Sums every cash/manual expense's amount by category — all-time, no period filter. */
function computeExpenseCategoryTotals(fy) {
  const totals = new Map(); // category -> total
  Store.getExpenses()
    .filter(e => fy === undefined || currentFinancialYear(parseLocalDate(e.date)) === fy)
    .forEach(e => {
      const cat = e.category || 'Uncategorized';
      totals.set(cat, (totals.get(cat) || 0) + (Number(e.amount) || 0));
    });
  return Array.from(totals.entries())
    .map(([name, total]) => ({ name, value: Math.round(total * 100) / 100 }))
    .filter(s => s.value > 0.009)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Groups purchase totals by company and by period (mode: 'monthly' | 'quarterly' | 'annual') for the Trend bar view. */
function computePurchaseCompanyByPeriod(mode) {
  const periodLabels = new Map();
  const companyTotals = new Map(); // companyId -> Map(periodKey -> total)

  Store.getPurchases().forEach(p => {
    const { key, label } = salesTrendPeriodKey(mode, p.date);
    if (!periodLabels.has(key)) periodLabels.set(key, label);
    if (!companyTotals.has(p.companyId)) companyTotals.set(p.companyId, new Map());
    const perPeriod = companyTotals.get(p.companyId);
    perPeriod.set(key, (perPeriod.get(key) || 0) + (Number(p.total) || 0));
  });

  const sortedKeys = Array.from(periodLabels.keys()).sort();
  const labels = sortedKeys.map(k => periodLabels.get(k));
  const datasets = Array.from(companyTotals.entries())
    .map(([companyId, perPeriod]) => ({
      name: companyName(companyId) || 'Unknown Company',
      data: sortedKeys.map(k => Math.round((perPeriod.get(k) || 0) * 100) / 100),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { labels, datasets };
}

/** Groups expense amounts by category and by period (mode: 'monthly' | 'quarterly' | 'annual') for the Trend bar view. */
function computeExpenseCategoryByPeriod(mode) {
  const periodLabels = new Map();
  const categoryTotals = new Map(); // category -> Map(periodKey -> total)

  Store.getExpenses().forEach(e => {
    const { key, label } = salesTrendPeriodKey(mode, e.date);
    if (!periodLabels.has(key)) periodLabels.set(key, label);
    const cat = e.category || 'Uncategorized';
    if (!categoryTotals.has(cat)) categoryTotals.set(cat, new Map());
    const perPeriod = categoryTotals.get(cat);
    perPeriod.set(key, (perPeriod.get(key) || 0) + (Number(e.amount) || 0));
  });

  const sortedKeys = Array.from(periodLabels.keys()).sort();
  const labels = sortedKeys.map(k => periodLabels.get(k));
  const datasets = Array.from(categoryTotals.entries())
    .map(([name, perPeriod]) => ({
      name,
      data: sortedKeys.map(k => Math.round((perPeriod.get(k) || 0) * 100) / 100),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { labels, datasets };
}

/** Shared pie renderer (Breakdown view): destroys any prior instance and either draws the pie or shows the empty-state card. */
function renderPieChart(canvasSel, emptyElSel, prevInstance, slices) {
  const canvas = $(canvasSel);
  const emptyEl = $(emptyElSel);
  if (prevInstance) prevInstance.destroy();

  if (!slices.length) {
    canvas.style.display = 'none';
    emptyEl.style.display = 'block';
    return null;
  }
  canvas.style.display = 'block';
  emptyEl.style.display = 'none';

  return new Chart(canvas.getContext('2d'), {
    type: 'pie',
    data: {
      labels: slices.map(s => s.name),
      datasets: [{ data: slices.map(s => s.value), backgroundColor: slices.map((_, i) => colorForIndex(i)) }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'right' },
        tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${fmt(ctx.parsed)}` } },
      },
    },
  });
}

/** Shared grouped-bar renderer (Trend view): one bar series per company/product, periods along the x-axis. */
function renderBarChart(canvasSel, emptyElSel, prevInstance, labels, datasets) {
  const canvas = $(canvasSel);
  const emptyEl = $(emptyElSel);
  if (prevInstance) prevInstance.destroy();

  if (!datasets.length) {
    canvas.style.display = 'none';
    emptyEl.style.display = 'block';
    return null;
  }
  canvas.style.display = 'block';
  emptyEl.style.display = 'none';

  return new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: datasets.map((ds, i) => ({ label: ds.name, data: ds.data, backgroundColor: colorForIndex(i) })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { y: { beginAtZero: true, ticks: { callback: (v) => fmt(v) } } },
      plugins: {
        legend: { position: 'bottom' },
        tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmt(ctx.parsed.y)}` } },
      },
    },
  });
}

/**
 * Company Sales, Product Sales, Purchases by Company, and Cash/Manual Expenses (by Category)
 * each toggle between a Breakdown pie (all-time totals, always reflects every record regardless
 * of date) and a Trend bar chart (Monthly/Quarterly/FY, one series per company/product/category)
 * — sharing this one config-driven implementation instead of near-identical copies.
 */
/* Lists every FY that has at least one record for the given date strings —
   used to populate each chart's "Financial Year" dropdown, scoped to just
   that chart's own entity (unlike getFinancialYearOptions() below, which
   unions invoices+purchases+expenses together for the Export modal). */
function financialYearsFromDates(dateStrs) {
  const keys = new Set(dateStrs.filter(Boolean).map(d => currentFinancialYear(parseLocalDate(d))));
  return Array.from(keys).sort().reverse();
}

const SALES_CHARTS = {
  company: { prefix: 'companySales', computeTotals: computeCompanySalesTotals, computeByPeriod: computeCompanySalesByPeriod, getFYs: () => financialYearsFromDates(realInvoices().map(inv => inv.date)) },
  product: { prefix: 'productSales', computeTotals: computeProductSalesTotals, computeByPeriod: computeProductSalesByPeriod, getFYs: () => financialYearsFromDates(realInvoices().map(inv => inv.date)) },
  purchaseCompany: { prefix: 'purchaseCompany', computeTotals: computePurchaseCompanyTotals, computeByPeriod: computePurchaseCompanyByPeriod, getFYs: () => financialYearsFromDates(Store.getPurchases().map(p => p.date)) },
  expenseCategory: { prefix: 'expenseCategory', computeTotals: computeExpenseCategoryTotals, computeByPeriod: computeExpenseCategoryByPeriod, getFYs: () => financialYearsFromDates(Store.getExpenses().map(e => e.date)) },
};
const salesChartState = {
  company: { view: 'breakdown', trend: 'annual', fy: null, instance: null },
  product: { view: 'breakdown', trend: 'annual', fy: null, instance: null },
  purchaseCompany: { view: 'breakdown', trend: 'annual', fy: null, instance: null },
  expenseCategory: { view: 'breakdown', trend: 'annual', fy: null, instance: null },
};

function renderSalesChart(key) {
  const cfg = SALES_CHARTS[key];
  const state = salesChartState[key];
  const canvasSel = `#${cfg.prefix}ChartCanvas`;
  const emptySel = `#${cfg.prefix}ChartEmpty`;
  if (state.view === 'trend') {
    const { labels, datasets } = cfg.computeByPeriod(state.trend);
    state.instance = renderBarChart(canvasSel, emptySel, state.instance, labels, datasets);
  } else if (state.view === 'fy') {
    populateFYSelect(key);
    state.instance = renderPieChart(canvasSel, emptySel, state.instance, cfg.computeTotals(state.fy));
  } else {
    state.instance = renderPieChart(canvasSel, emptySel, state.instance, cfg.computeTotals());
  }
}

/* Rebuilds a chart's Financial Year <select> options from whatever FYs
   currently have data, keeping the current selection if it's still valid
   (e.g. re-render after a save), else defaulting to the newest FY. */
function populateFYSelect(key) {
  const cfg = SALES_CHARTS[key];
  const state = salesChartState[key];
  const fys = cfg.getFYs();
  if (!state.fy || !fys.includes(state.fy)) state.fy = fys[0] || null;
  const sel = $(`#${cfg.prefix}FYSelect`);
  sel.innerHTML = fys.length
    ? fys.map(fy => `<option value="${fy}" ${fy === state.fy ? 'selected' : ''}>FY ${fy}</option>`).join('')
    : `<option value="">No data yet</option>`;
}

function wireSalesChartToggles(key) {
  const p = SALES_CHARTS[key].prefix;
  $(`#${p}ViewBreakdownBtn`).addEventListener('click', () => {
    salesChartState[key].view = 'breakdown';
    $(`#${p}ViewBreakdownBtn`).classList.add('active');
    $(`#${p}ViewTrendBtn`).classList.remove('active');
    $(`#${p}ViewFYBtn`).classList.remove('active');
    $(`#${p}TrendToggleRow`).style.display = 'none';
    $(`#${p}FYToggleRow`).style.display = 'none';
    renderSalesChart(key);
  });
  $(`#${p}ViewTrendBtn`).addEventListener('click', () => {
    salesChartState[key].view = 'trend';
    $(`#${p}ViewTrendBtn`).classList.add('active');
    $(`#${p}ViewBreakdownBtn`).classList.remove('active');
    $(`#${p}ViewFYBtn`).classList.remove('active');
    $(`#${p}TrendToggleRow`).style.display = 'flex';
    $(`#${p}FYToggleRow`).style.display = 'none';
    renderSalesChart(key);
  });
  $(`#${p}ViewFYBtn`).addEventListener('click', () => {
    salesChartState[key].view = 'fy';
    $(`#${p}ViewFYBtn`).classList.add('active');
    $(`#${p}ViewBreakdownBtn`).classList.remove('active');
    $(`#${p}ViewTrendBtn`).classList.remove('active');
    $(`#${p}TrendToggleRow`).style.display = 'none';
    $(`#${p}FYToggleRow`).style.display = 'flex';
    renderSalesChart(key);
  });
  $(`#${p}FYSelect`).addEventListener('change', (e) => {
    salesChartState[key].fy = e.target.value;
    renderSalesChart(key);
  });
  const trendIds = { monthly: `#${p}MonthlyBtn`, quarterly: `#${p}QuarterlyBtn`, annual: `#${p}AnnualBtn` };
  Object.entries(trendIds).forEach(([mode, id]) => {
    $(id).addEventListener('click', () => {
      salesChartState[key].trend = mode;
      Object.values(trendIds).forEach(i => $(i).classList.remove('active'));
      $(id).classList.add('active');
      renderSalesChart(key);
    });
  });
}
wireSalesChartToggles('company');
wireSalesChartToggles('product');
wireSalesChartToggles('purchaseCompany');
wireSalesChartToggles('expenseCategory');

function renderCompanySalesChart() { renderSalesChart('company'); }
function renderProductSalesChart() { renderSalesChart('product'); }
function renderPurchaseCompanyChart() { renderSalesChart('purchaseCompany'); }
function renderExpenseCategoryChart() { renderSalesChart('expenseCategory'); }

let pendingPaymentsChartInstance = null;
function renderPendingPaymentsChart() {
  const slices = computeCompanyOutstanding()
    .filter(r => r.owed > 0.009)
    .map(r => ({ name: r.company.name, value: Math.round(r.owed * 100) / 100 }));
  pendingPaymentsChartInstance = renderPieChart('#pendingPaymentsChartCanvas', '#pendingPaymentsChartEmpty', pendingPaymentsChartInstance, slices);
}

/* =====================================================================
   SEND LEDGER (Company 360, sales companies)
   A real account ledger per company per financial year, built from the
   company's real (non-Proforma) invoices: each invoice is a debit on its
   date; a recorded payment is a credit on its payment date, and a TDS
   shortfall is a second credit (a 'pending' shortfall isn't an entry — it
   just stays in the balance). Opening balance = everything dated before
   the FY start, so unpaid invoices from earlier years carry forward.
   Read-only: nothing here writes to Store.
===================================================================== */
let ledgerCtx = null; // { company, fy, ledger, html }

function ledgerFyRange(fy) {
  const y = parseInt(fy, 10);
  return { start: `${y}-04-01`, end: `${y + 1}-03-31` };
}

function computeCompanyLedger(companyId, fy) {
  const { start, end } = ledgerFyRange(fy);
  const events = [];
  realInvoices().filter(i => i.companyId === companyId).forEach(inv => {
    events.push({ date: inv.date, order: 0, description: `Invoice ${inv.invoiceNo}`, ref: inv.invoiceNo, debit: Number(inv.total) || 0, credit: 0 });
    const pay = inv.payment;
    if (pay && pay.received) {
      const pdate = pay.paymentDate || inv.date;
      const rec = Number(pay.amountReceived) || 0;
      if (rec > 0.009) events.push({ date: pdate, order: 1, description: `Payment received against ${inv.invoiceNo}`, ref: inv.invoiceNo, debit: 0, credit: rec });
      const tds = pay.shortfallType === 'tds' ? Number(pay.shortfallAmount) || 0 : 0;
      if (tds > 0.009) events.push({ date: pdate, order: 2, description: `TDS deducted against ${inv.invoiceNo}`, ref: inv.invoiceNo, debit: 0, credit: tds });
    }
  });
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order));
  const opening = events.filter(e => e.date < start).reduce((s, e) => s + e.debit - e.credit, 0);
  let balance = opening;
  let totalBilled = 0, totalReceived = 0;
  const entries = events.filter(e => e.date >= start && e.date <= end).map(e => {
    balance += e.debit - e.credit;
    totalBilled += e.debit;
    totalReceived += e.credit;
    return Object.assign({}, e, { balance });
  });
  return { fy, start, end, opening, entries, totalBilled, totalReceived, closing: balance, asOf: todayISO() };
}

function ledgerBalanceText(n) {
  const v = round2(n);
  return v < 0 ? `${fmt(-v)} Cr` : fmt(v);
}

function ledgerExportRows(ledger) {
  const rows = [{ Date: '', Particulars: 'Opening Balance', Reference: '', Debit: '', Credit: '', Balance: round2(ledger.opening) }];
  ledger.entries.forEach(e => rows.push({
    Date: e.date, Particulars: e.description, Reference: e.ref,
    Debit: e.debit ? round2(e.debit) : '', Credit: e.credit ? round2(e.credit) : '', Balance: round2(e.balance),
  }));
  rows.push({ Date: '', Particulars: 'Closing Balance (Pending Dues)', Reference: '', Debit: round2(ledger.totalBilled), Credit: round2(ledger.totalReceived), Balance: round2(ledger.closing) });
  return rows;
}

function ledgerPlainText(ledger, company) {
  const lines = [`Account Ledger of ${company.name} — FY ${ledger.fy}`, `Opening balance: ${ledgerBalanceText(ledger.opening)}`];
  ledger.entries.forEach(e => lines.push(`${fmtDateShort(e.date)}  ${e.description}  Dr ${e.debit ? fmt(e.debit) : '-'}  Cr ${e.credit ? fmt(e.credit) : '-'}  Bal ${ledgerBalanceText(e.balance)}`));
  lines.push(`Total billed: ${fmt(ledger.totalBilled)}`, `Total received (incl. TDS): ${fmt(ledger.totalReceived)}`, `Closing balance (pending dues): ${ledgerBalanceText(ledger.closing)}`);
  return lines.join('\n');
}

/* Inline-styled on purpose (no CSS classes): the very same markup is shown in
   the modal AND written to the clipboard as rich text, so it has to carry its
   own styling to paste correctly into an email client. */
function buildLedgerHtml(ledger, company, profile) {
  const th = 'padding:9px 10px; background:#28375a; color:#ffffff; font-size:12px; text-align:right; border:1px solid #28375a;';
  const td = 'padding:8px 10px; font-size:12.5px; text-align:right; border:1px solid #e3e7f1; color:#1d2433;';
  const box = (label, value, strong) => `<td style="padding:12px 14px; border:1px solid ${strong ? '#e8a5a0' : '#e3e7f1'}; background:${strong ? '#fdecea' : '#f6f8fd'}; text-align:center; width:25%;">
      <div style="font-size:11px; color:#6b7385; text-transform:uppercase; letter-spacing:.4px;">${label}</div>
      <div style="font-size:16px; font-weight:700; color:${strong ? '#b3261e' : '#1d2433'}; margin-top:4px;">${value}</div></td>`;
  const rowHtml = (cells, bg, bold) => `<tr style="background:${bg};${bold ? ' font-weight:700;' : ''}">${cells}</tr>`;
  const body = [
    rowHtml(`<td style="${td} text-align:left;">&nbsp;</td><td style="${td} text-align:left;">Opening Balance</td><td style="${td}">&nbsp;</td><td style="${td}">&nbsp;</td><td style="${td}">${ledgerBalanceText(ledger.opening)}</td>`, '#eef1f8', true),
    ...ledger.entries.map((e, i) => rowHtml(
      `<td style="${td} text-align:left; white-space:nowrap;">${fmtDateShort(e.date)}</td><td style="${td} text-align:left;">${escapeHtml(e.description)}</td><td style="${td}">${e.debit ? fmt(e.debit) : '-'}</td><td style="${td}">${e.credit ? fmt(e.credit) : '-'}</td><td style="${td}">${ledgerBalanceText(e.balance)}</td>`,
      i % 2 ? '#f9fafd' : '#ffffff', false)),
    rowHtml(`<td style="${td} text-align:left;">&nbsp;</td><td style="${td} text-align:left;">Closing Balance (Pending Dues)</td><td style="${td}">${fmt(ledger.totalBilled)}</td><td style="${td}">${fmt(ledger.totalReceived)}</td><td style="${td} color:#b3261e;">${ledgerBalanceText(ledger.closing)}</td>`, '#eef1f8', true),
  ].join('');
  return `<div style="font-family:Segoe UI, Arial, sans-serif; color:#1d2433; max-width:760px;">
    <div style="border-bottom:3px solid #28375a; padding-bottom:10px; margin-bottom:14px;">
      <div style="font-size:18px; font-weight:700; color:${sanitizeHexColor(profile.nameColor)};">${escapeHtml(profile.name || 'Your Business Name')}</div>
      <div style="font-size:12px; color:#6b7385;">${escapeHtml(profile.address || '')}${profile.gstin ? ' &middot; GSTIN: ' + escapeHtml(profile.gstin) : ''}</div>
    </div>
    <div style="font-size:16px; font-weight:700; margin-bottom:2px;">Account Ledger &mdash; FY ${escapeHtml(ledger.fy)}</div>
    <div style="font-size:12px; color:#6b7385; margin-bottom:12px;">${fmtDateShort(ledger.start)} to ${fmtDateShort(ledger.end)} &middot; Statement date ${fmtDateShort(ledger.asOf)}</div>
    <div style="margin-bottom:14px; font-size:13px;"><strong>${escapeHtml(company.name)}</strong>${company.address ? '<br>' + escapeHtml(company.address) : ''}${company.gstin ? '<br>GSTIN: ' + escapeHtml(company.gstin) : ''}</div>
    <table style="border-collapse:collapse; width:100%; margin-bottom:16px;"><tr>
      ${box('Opening Balance', ledgerBalanceText(ledger.opening), false)}
      ${box('Total Billed', fmt(ledger.totalBilled), false)}
      ${box('Received (incl. TDS)', fmt(ledger.totalReceived), false)}
      ${box('Pending Dues', ledgerBalanceText(ledger.closing), true)}
    </tr></table>
    <table style="border-collapse:collapse; width:100%;">
      <tr><th style="${th} text-align:left;">Date</th><th style="${th} text-align:left;">Particulars</th><th style="${th}">Debit</th><th style="${th}">Credit</th><th style="${th}">Balance</th></tr>
      ${body}
    </table>
    <div style="font-size:11px; color:#6b7385; margin-top:10px;">Debit = invoices raised; Credit = payments received and TDS deducted. Balance is the amount receivable.</div>
  </div>`;
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest && e.target.closest('[data-send-ledger]');
  if (!btn) return;
  const companyId = btn.getAttribute('data-send-ledger');
  const company = Store.getCompanies().find(c => c.id === companyId);
  if (!company) return;
  const fys = financialYearsFromDates(realInvoices().filter(i => i.companyId === companyId).map(i => i.date));
  if (!fys.length) { toast('No sales invoices for this company yet'); return; }
  ledgerCtx = { company };
  $('#ledgerFyCompany').textContent = company.name;
  $('#ledgerFySelect').innerHTML = fys.map(fy => `<option value="${escapeHtml(fy)}">${escapeHtml(fy)}</option>`).join('');
  openModal('ledgerFySelectModal');
});

$('#ledgerViewBtn').addEventListener('click', () => {
  if (!ledgerCtx) return;
  const fy = $('#ledgerFySelect').value;
  if (!fy) { toast('Select a financial year'); return; }
  const company = ledgerCtx.company;
  const ledger = computeCompanyLedger(company.id, fy);
  const html = buildLedgerHtml(ledger, company, Store.getProfile());
  ledgerCtx = { company, fy, ledger, html };
  $('#ledgerModalTitle').textContent = `Account Ledger — ${company.name} — FY ${fy}`;
  $('#ledgerPreviewContent').innerHTML = html;
  $('#ledgerEmailBtn').style.display = Store.getEmailTemplates().enabled ? '' : 'none';
  closeModal('ledgerFySelectModal');
  openModal('ledgerModal');
});

function ledgerFileBase() {
  return `Ledger-${ledgerCtx.company.name.replace(/[^\w]+/g, '_')}-${ledgerCtx.fy}`;
}

$('#ledgerExcelBtn').addEventListener('click', () => {
  if (!ledgerCtx || !ledgerCtx.ledger) return;
  downloadWorkbook([{ name: 'Ledger', rows: ledgerExportRows(ledgerCtx.ledger) }], `${ledgerFileBase()}.xlsx`);
});

$('#ledgerPdfBtn').addEventListener('click', () => {
  if (!ledgerCtx || !ledgerCtx.ledger) return;
  buildLedgerPdf(ledgerCtx.ledger, ledgerCtx.company, Store.getProfile()).save(`${ledgerFileBase()}.pdf`);
});

function copyElementAsRichText(el) {
  try {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const ok = document.execCommand('copy');
    sel.removeAllRanges();
    return ok;
  } catch (err) {
    return false;
  }
}

/* Send Email: the ledger is copied to the clipboard as rich text (a mailto: link
   can't carry formatted HTML or attachments), then the same two paths as
   sendDocumentEmail — file-capable Web Share with the PDF, otherwise a blank
   mailto compose window — with the fixed ledger subject. Recipient is left
   blank, like every other email in this app. */
$('#ledgerEmailBtn').addEventListener('click', withErrorToast(async () => {
  if (!ledgerCtx || !ledgerCtx.ledger) return;
  if (!Store.getEmailTemplates().enabled) return;
  const { company, ledger, html } = ledgerCtx;
  const subject = `Pending Dues/Account Ledger of ${company.name}`;
  const text = ledgerPlainText(ledger, company);
  let copied = false;
  try {
    if (navigator.clipboard && window.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      })]);
      copied = true;
    }
  } catch (err) { /* fall through to the selection-based copy */ }
  if (!copied) copied = copyElementAsRichText($('#ledgerPreviewContent'));
  toast(copied ? 'Ledger copied — paste it into the email body' : 'Could not copy automatically — select the ledger and copy it manually');

  const filename = `${ledgerFileBase()}.pdf`;
  let file = null;
  try { file = new File([buildLedgerPdf(ledger, company, Store.getProfile()).output('blob')], filename, { type: 'application/pdf' }); } catch (err) { file = null; }
  const openMailto = () => {
    const a = document.createElement('a');
    a.href = `mailto:?subject=${encodeURIComponent(subject)}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };
  if (file && navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
    return navigator.share({ files: [file], title: subject, text }).catch((err) => {
      if (err && err.name === 'AbortError') return;
      openMailto();
    });
  }
  openMailto();
}));

/* =====================================================================
   EXCEL EXPORT
===================================================================== */
function paymentStatusText(inv) {
  if (!inv.payment || !inv.payment.received) return 'Unpaid';
  if (inv.payment.shortfallType === 'tds' && inv.payment.shortfallAmount > 0.009) return 'TDS Deducted';
  if (inv.payment.shortfallAmount > 0.009) return 'Partially Paid';
  return 'Paid';
}

function invoiceExportRow(inv) {
  return {
    'Invoice No': inv.invoiceNo,
    'Date': inv.date,
    'Company': companyName(inv.companyId),
    'Subtotal': Number(inv.subtotal) || 0,
    'CGST': Number(inv.cgst) || 0,
    'SGST': Number(inv.sgst) || 0,
    'IGST': Number(inv.igst) || 0,
    'Total': Number(inv.total) || 0,
    'Amount Received': inv.payment && inv.payment.received ? Number(inv.payment.amountReceived) || 0 : 0,
    'Payment Date': inv.payment && inv.payment.received ? (inv.payment.paymentDate || '') : '',
    'Shortfall Type': inv.payment && inv.payment.shortfallType ? (inv.payment.shortfallType === 'tds' ? 'TDS' : 'Pending') : '',
    'Shortfall Amount': inv.payment ? Number(inv.payment.shortfallAmount) || 0 : 0,
    'Balance Due': Math.round(invoiceBalance(inv) * 100) / 100,
    'Status': paymentStatusText(inv),
  };
}

function paymentExportRow(inv) {
  return {
    'Invoice No': inv.invoiceNo,
    'Date': inv.date,
    'Company': companyName(inv.companyId),
    'Invoice Total': Number(inv.total) || 0,
    'Amount Received': inv.payment && inv.payment.received ? Number(inv.payment.amountReceived) || 0 : 0,
    'Payment Date': inv.payment && inv.payment.received ? (inv.payment.paymentDate || '') : '',
    'Balance Due': Math.round(invoiceBalance(inv) * 100) / 100,
    'Expected Payment Date': expectedPaymentDate(inv),
    'Status': paymentStatusText(inv),
  };
}

function purchaseExportRow(p) {
  return {
    'Purchase No': p.purchaseNo,
    'Date': p.date,
    'Company': companyName(p.companyId),
    'Subtotal': Number(p.subtotal) || 0,
    'CGST': Number(p.cgst) || 0,
    'SGST': Number(p.sgst) || 0,
    'IGST': Number(p.igst) || 0,
    'Total': Number(p.total) || 0,
    'Payment Done': p.paymentDone ? 'Yes' : 'No',
    'Payment Note': p.paymentNote || '',
  };
}

function expenseExportRow(e) {
  return {
    'Date': e.date,
    'Category': e.category,
    'Description': e.description || '',
    'Amount': Number(e.amount) || 0,
  };
}

/* Free-text fields (company names, payment notes, descriptions) reach exported
 * rows unsanitized — a value starting with =/+/-/@ would otherwise export as a
 * live formula Excel may execute on open. Prefixing with a straight quote is
 * Excel's own "treat as text" escape and doesn't change how the value displays. */
function sanitizeForExcel(value) {
  return (typeof value === 'string' && /^[=+\-@\t\r]/.test(value)) ? `'${value}` : value;
}

function downloadWorkbook(sheets, filename) {
  const wb = XLSX.utils.book_new();
  sheets.forEach(({ name, rows }) => {
    const safeRows = rows.map(row => {
      const safe = {};
      Object.keys(row).forEach(k => { safe[k] = sanitizeForExcel(row[k]); });
      return safe;
    });
    const ws = safeRows.length ? XLSX.utils.json_to_sheet(safeRows) : XLSX.utils.aoa_to_sheet([['No data for this selection']]);
    XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  });
  XLSX.writeFile(wb, filename);
}

/* Triggers a browser download of a plain JS object as a formatted JSON file —
 * used by the "Download DB Snapshot" button below. A transient <a download>
 * + object URL is the standard no-backend way to save a file; revoked right
 * after the click since the browser has already captured the blob by then. */
function downloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* Admin-only: pulls the freshest copy of every entity straight from Supabase
 * (independent of dataBackendMode — works whether the app's active backend is
 * currently 'file' or 'supabase') and downloads it as business-suite-data.json,
 * shaped exactly like the real local data file. Lets an admin grab an
 * up-to-date backup/inspection copy without switching the session's data
 * source over. Hidden outright for non-admins via body.non-admin in
 * css/style.css; this check is the backstop in case it's reached another way. */
$('#btnDownloadDbSnapshot').addEventListener('click', withErrorToast(async () => {
  if (!currentUser || !currentUser.isAdmin) { toast('Admins only'); return; }
  toast('Fetching latest data from the database…');
  const snapshot = await Store.fetchLatestDataFromSupabase();
  downloadJSON(snapshot, 'business-suite-data.json');
  toast('Downloaded the latest database snapshot');
}));

/* =====================================================================
   SYNC TO DB (Admin-only) — pushes the local file's current data to
   Supabase, but only after showing a full field-level diff for review.
   Deliberately independent of dataBackendMode, mirroring the Download DB
   Snapshot button above; see Store.computeSyncDiff/syncPushToSupabase.
===================================================================== */
const SYNC_ENTITY_LABELS = {
  [STORAGE_KEYS.products]: 'Products',
  [STORAGE_KEYS.companies]: 'Companies',
  [STORAGE_KEYS.profile]: 'Business Profile',
  [STORAGE_KEYS.quotations]: 'Quotations',
  [STORAGE_KEYS.invoices]: 'Invoices',
  [STORAGE_KEYS.purchases]: 'Purchases',
  [STORAGE_KEYS.expenses]: 'Expenses',
  [STORAGE_KEYS.units]: 'Units',
  [STORAGE_KEYS.gstRates]: 'GST Rates',
  [STORAGE_KEYS.expenseCategories]: 'Expense Categories',
  [STORAGE_KEYS.termsTemplates]: 'Terms & Conditions',
  [STORAGE_KEYS.amcTermsTemplates]: 'Terms & Conditions for AMC Quotation',
};

function syncRecordLabel(record) {
  if (!record) return '(none)';
  return record.invoiceNo || record.quotationNo || record.purchaseNo || record.name || record.value || record.text
    || (record.date ? `${record.date}${record.category ? ' — ' + record.category : ''}` : record.id);
}

function formatDiffValue(v) {
  if (v === undefined || v === null || v === '') return '<em>(empty)</em>';
  if (typeof v === 'object') return `<code>${escapeHtml(JSON.stringify(v))}</code>`;
  return escapeHtml(String(v));
}

function diffFieldsTable(changes) {
  return `<table class="diff-table"><thead><tr><th>Field</th><th>Current (DB)</th><th>New (Local)</th></tr></thead><tbody>
    ${changes.map(c => `<tr><td>${escapeHtml(c.field)}</td><td>${formatDiffValue(c.oldValue)}</td><td>${formatDiffValue(c.newValue)}</td></tr>`).join('')}
  </tbody></table>`;
}

function renderSyncDiffModal(diff) {
  let totalChanges = 0;
  const sections = ALL_BUSINESS_DATA_KEYS.map((key) => {
    const d = diff[key];
    if (!d) return '';
    const label = SYNC_ENTITY_LABELS[key] || key;
    if (d.type === 'object') {
      if (!d.changes.length) return '';
      totalChanges += 1;
      return `<details open><summary><strong>${escapeHtml(label)}</strong> — changed</summary>${diffFieldsTable(d.changes)}</details>`;
    }
    const { added, changed, removed } = d;
    if (!added.length && !changed.length && !removed.length) return '';
    totalChanges += added.length + changed.length + removed.length;
    const addedHtml = added.length ? `<div><strong>Added (${added.length}):</strong> ${added.map(r => escapeHtml(syncRecordLabel(r))).join(', ')}</div>` : '';
    const removedHtml = removed.length ? `<div><strong>Removed (${removed.length}):</strong> ${removed.map(r => escapeHtml(syncRecordLabel(r))).join(', ')}</div>` : '';
    const changedHtml = changed.length ? changed.map(c => `
      <details><summary>Changed: ${escapeHtml(syncRecordLabel(c.record))}</summary>${diffFieldsTable(c.changes)}</details>`).join('') : '';
    return `<details open><summary><strong>${escapeHtml(label)}</strong> — ${added.length} added, ${changed.length} changed, ${removed.length} removed</summary>
      <div style="padding:8px 0 8px 16px;">${addedHtml}${removedHtml}${changedHtml}</div>
    </details>`;
  }).filter(Boolean).join('');

  $('#syncDiffBody').innerHTML = totalChanges ? sections : '<p>No differences — local data already matches the database.</p>';
  $('#confirmSyncBtn').style.display = totalChanges ? '' : 'none';
}

$('#btnSyncToDb').addEventListener('click', withErrorToast(async () => {
  if (!currentUser || !currentUser.isAdmin) { toast('Admins only'); return; }
  toast('Comparing local data with the database…');
  const diff = await Store.computeSyncDiff();
  renderSyncDiffModal(diff);
  openModal('syncDiffModal');
}));

$('#confirmSyncBtn').addEventListener('click', withErrorToast(async () => {
  if (!currentUser || !currentUser.isAdmin) { toast('Admins only'); return; }
  await Store.syncPushToSupabase();
  closeModal('syncDiffModal');
  toast('Synced local data to the database');
}));

function invoicePeriodKey(mode, dateStr) {
  return mode === 'annual' ? currentFinancialYear(parseLocalDate(dateStr)) : dateStr.slice(0, 7);
}

function getInvoicePeriodOptions(mode) {
  const keys = new Set(realInvoices().map(inv => invoicePeriodKey(mode, inv.date)));
  return Array.from(keys).sort().reverse().map(key => ({
    value: key,
    label: mode === 'annual' ? `FY ${key}` : formatMonthLabel(key),
  }));
}

function getFinancialYearOptions() {
  const keys = new Set([
    ...realInvoices().map(inv => currentFinancialYear(parseLocalDate(inv.date))),
    ...Store.getPurchases().map(p => currentFinancialYear(parseLocalDate(p.date))),
    ...Store.getExpenses().map(e => currentFinancialYear(parseLocalDate(e.date))),
  ]);
  return Array.from(keys).sort().reverse();
}

let exportPeriodMode = 'monthly';

function populateExportPeriodSelect() {
  const options = getInvoicePeriodOptions(exportPeriodMode);
  const sel = $('#exportPeriodValue');
  sel.innerHTML = options.length
    ? options.map(o => `<option value="${o.value}">${escapeHtml(o.label)}</option>`).join('')
    : `<option value="">No invoices yet</option>`;
}

function populateExportFYSelect() {
  const fys = getFinancialYearOptions();
  const sel = $('#exportFYValue');
  sel.innerHTML = fys.length
    ? fys.map(fy => `<option value="${fy}">FY ${fy}</option>`).join('')
    : `<option value="">No data yet</option>`;
}

function populateExportCompanySelect() {
  const companies = Store.getCompanies().filter(c => c.isSalesCompany).slice().sort((a, b) => a.name.localeCompare(b.name));
  const sel = $('#exportCompanyId');
  sel.innerHTML = companies.length
    ? companies.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')
    : `<option value="">No companies yet</option>`;
}

function updateExportFieldsVisibility() {
  const type = $('#exportType').value;
  $('#exportPeriodFields').style.display = type === 'invoicesByPeriod' ? '' : 'none';
  $('#exportFYFields').style.display = type === 'fySummary' ? '' : 'none';
  $('#exportCompanyFields').style.display = type === 'invoicesByCompany' ? '' : 'none';
  if (type === 'invoicesByPeriod') populateExportPeriodSelect();
  if (type === 'fySummary') populateExportFYSelect();
  if (type === 'invoicesByCompany') populateExportCompanySelect();
}

$('#btnOpenExport').addEventListener('click', () => {
  $('#exportType').value = 'invoicesByPeriod';
  exportPeriodMode = 'monthly';
  $('#exportPeriodModeMonthlyBtn').classList.add('active');
  $('#exportPeriodModeAnnualBtn').classList.remove('active');
  updateExportFieldsVisibility();
  openModal('exportModal');
});

$('#exportType').addEventListener('change', updateExportFieldsVisibility);

$('#exportPeriodModeMonthlyBtn').addEventListener('click', () => {
  exportPeriodMode = 'monthly';
  $('#exportPeriodModeMonthlyBtn').classList.add('active');
  $('#exportPeriodModeAnnualBtn').classList.remove('active');
  populateExportPeriodSelect();
});
$('#exportPeriodModeAnnualBtn').addEventListener('click', () => {
  exportPeriodMode = 'annual';
  $('#exportPeriodModeAnnualBtn').classList.add('active');
  $('#exportPeriodModeMonthlyBtn').classList.remove('active');
  populateExportPeriodSelect();
});

function exportInvoicesByPeriod(mode, key) {
  const invoices = realInvoices()
    .filter(inv => invoicePeriodKey(mode, inv.date) === key)
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  const label = mode === 'annual' ? `FY_${key}` : key;
  downloadWorkbook([{ name: 'Invoices', rows: invoices.map(invoiceExportRow) }], `Invoices_${label}.xlsx`);
}

function exportFinancialYearSummary(fy) {
  const inFY = (dateStr) => currentFinancialYear(parseLocalDate(dateStr)) === fy;
  const invoices = realInvoices().filter(inv => inFY(inv.date)).sort((a, b) => new Date(a.date) - new Date(b.date));
  const purchases = Store.getPurchases().filter(p => inFY(p.date)).sort((a, b) => new Date(a.date) - new Date(b.date));
  const expenses = Store.getExpenses().filter(e => inFY(e.date)).sort((a, b) => new Date(a.date) - new Date(b.date));
  downloadWorkbook([
    { name: 'Invoices', rows: invoices.map(invoiceExportRow) },
    { name: 'Payments', rows: invoices.map(paymentExportRow) },
    { name: 'Purchases', rows: purchases.map(purchaseExportRow) },
    { name: 'Expenses', rows: expenses.map(expenseExportRow) },
  ], `Financial_Summary_FY_${fy}.xlsx`);
}

function exportInvoicesByCompany(companyId) {
  const invoices = realInvoices()
    .filter(inv => inv.companyId === companyId)
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  const safeName = companyName(companyId).replace(/[^a-z0-9]+/gi, '_');
  downloadWorkbook([{ name: 'Invoices', rows: invoices.map(invoiceExportRow) }], `Invoices_${safeName}.xlsx`);
}

$('#downloadExportBtn').addEventListener('click', () => {
  const type = $('#exportType').value;
  if (type === 'invoicesByPeriod') {
    const key = $('#exportPeriodValue').value;
    if (!key) { toast('No invoices available for that selection'); return; }
    exportInvoicesByPeriod(exportPeriodMode, key);
  } else if (type === 'fySummary') {
    const fy = $('#exportFYValue').value;
    if (!fy) { toast('No data available to export'); return; }
    exportFinancialYearSummary(fy);
  } else if (type === 'invoicesByCompany') {
    const companyId = $('#exportCompanyId').value;
    if (!companyId) { toast('Select a company first'); return; }
    exportInvoicesByCompany(companyId);
  }
  closeModal('exportModal');
  toast('Export downloaded');
});

/* =====================================================================
   ERROR LOGS (Admin-only) — reads/writes go straight through ErrorLog, not
   Store/TAB_LAZY_KEYS, since error_logs is a real per-row Supabase table,
   independent of whichever backend (file/Supabase) holds business data.
===================================================================== */
async function renderErrorLogs() {
  const tbody = $('#errorLogsTbody');
  if (!tbody) return;
  tbody.innerHTML = `<tr class="empty-row"><td colspan="6">Loading…</td></tr>`;
  $('#errorLogsPagination').innerHTML = '';
  try {
    let rows = await ErrorLog.fetchRecent(200);
    if (!rows.length) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="6">No errors logged yet.</td></tr>`;
      $('#errorLogsPagination').innerHTML = '';
      return;
    }
    rows = sortState.errorLogs ? sortRows(rows, 'errorLogs') : rows;
    const pageMeta = paginateRows(rows, 'errorLogs');
    tbody.innerHTML = pageMeta.pageRows.map(r => `
      <tr>
        <td>${escapeHtml(new Date(r.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }))}</td>
        <td>${escapeHtml(r.source || '-')}</td>
        <td>${escapeHtml(r.message || '-')}</td>
        <td>${escapeHtml(r.probable_cause || '-')}</td>
        <td>${escapeHtml(r.username || '-')}</td>
        <td>${r.details ? `<details><summary>View</summary><pre>${escapeHtml(r.details)}</pre></details>` : '-'}</td>
      </tr>
    `).join('');
    $('#errorLogsPagination').innerHTML = renderPaginationBar('errorLogs', pageMeta);
    updateSortIndicators('errorLogs');
  } catch (e) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="6">Could not load logs: ${escapeHtml(e.message || String(e))}</td></tr>`;
    $('#errorLogsPagination').innerHTML = '';
  }
}

$('#errorLogsRefreshBtn').addEventListener('click', renderErrorLogs);

$('#errorLogsClearBtn').addEventListener('click', async () => {
  const days = Number($('#errorLogsClearDays').value) || 30;
  if (!confirm(`Delete all logs older than ${days} day(s)? This cannot be undone.`)) return;
  try {
    await ErrorLog.clearOlderThan(days);
    await renderErrorLogs();
    toast('Old logs cleared');
  } catch (e) {
    toast('Could not clear logs: ' + (e.message || e));
  }
});

/* =====================================================================
   INIT
===================================================================== */
Object.assign(SORT_RENDER_FNS, {
  products: renderProducts,
  companies: renderCompanies,
  quotations: renderQuotations,
  amcQuotations: renderAmcQuotations,
  complexQuotations: renderComplexQuotations,
  invoices: renderInvoices,
  serviceReports: renderServiceReports,
  purchases: renderPurchases,
  purchasesByCompany: renderPurchasesByCompany,
  salesByCompany: renderSalesByCompany,
  expenses: renderExpenses,
  payments: renderPayments,
  summaryOutstanding: renderSummaryOutstanding,
  summarySales: renderSummarySales,
  pnl: renderProfitLoss,
  gst: renderGstPayment,
  errorLogs: renderErrorLogs,
});

function init() {
  loadProfileForm();
  populateProductsFilterOptions();
  renderProducts();
  renderCompanies();
  populateCompanyDropdowns();
  populatePurchasesFilterOptions();
  populateExpensesFilterOptions();
  populateUnitOptions();
  populateGstRateOptions($('#productGst'));
  populateExpenseCategoryOptions();
  applyTabLayout();
  /* Quotations/Invoices/Purchases/Expenses/Payments/Summary no longer render
     here unconditionally — they go through activateTab's lazy-fetch gate
     instead (see TAB_LAZY_KEYS above), so re-render whichever tab is actually
     showing. On the very first load (currentTabId still null), the landing
     tab is no longer hardcoded to Summary — getDefaultLandingTabId() picks
     the first tab actually visible to the current user, in case Financials
     has been hidden for a non-admin via Tab Layout; this also requires
     re-driving setPrimaryActive/showSubnav here (the hardcoded HTML 'active'
     classes only match the true default), while later init() re-calls
     (Switch Folder, DB Connection save, etc.) keep reusing currentTabId
     exactly as before. */
  if (!currentTabId) {
    const landing = getDefaultLandingTabId();
    const landingGroup = groupForTab(landing);
    setPrimaryActive(landingGroup || landing);
    showSubnav(landingGroup);
  }
  activateTab(currentTabId || getDefaultLandingTabId());
  updateConnectivityBanner();
}

/* Renders the header connectivity banner from Store.getConnectivityStatus() —
   called from init() (so a fresh load shows the right state immediately) and
   from storage.js's notifyConnectivityChanged() on every state change
   (poll result, successful/failed persist, entering/leaving offline bypass).
   Three mutually exclusive groups: connected-to-Supabase monitoring, the
   pre-login offline-bypass state (with its "Log In & Sync" recovery button),
   or plain local-file mode with neither — hidden entirely in that last case. */
function updateConnectivityBanner() {
  const status = Store.getConnectivityStatus();
  const banner = $('#dbConnectivityBanner');
  const text = $('#dbConnectivityText');
  const syncBtn = $('#bypassLoginSyncBtn');
  banner.classList.remove('db-connectivity-ok', 'db-connectivity-warn', 'db-connectivity-down');

  if (status.mode === 'supabase') {
    syncBtn.style.display = 'none';
    banner.style.display = 'flex';
    if (status.supabaseHealthy && status.pendingCount === 0) {
      banner.classList.add('db-connectivity-ok');
      text.textContent = 'Database connected';
    } else if (status.supabaseHealthy && status.pendingCount > 0) {
      banner.classList.add('db-connectivity-warn');
      text.textContent = `Database connected — syncing ${status.pendingCount} pending change(s)…`;
    } else if (status.pendingCount > 0) {
      banner.classList.add('db-connectivity-down');
      text.textContent = `Database unreachable — ${status.pendingCount} change(s) waiting to sync`;
    } else {
      banner.classList.add('db-connectivity-down');
      text.textContent = 'Database unreachable';
    }
  } else if (status.offlineBypass) {
    banner.style.display = 'flex';
    banner.classList.add('db-connectivity-down');
    syncBtn.style.display = '';
    text.textContent = status.bypassHasUnsynced
      ? 'Working offline — changes not yet synced to the database'
      : 'Working offline — not connected to the database';
  } else {
    banner.style.display = 'none';
    syncBtn.style.display = 'none';
  }
}

$('#bypassLoginSyncBtn').addEventListener('click', withErrorToast(async () => {
  await runLoginGate();
  if (confirm('Sync your local changes made while offline up to the database now? This will overwrite the database\'s copy of any records you changed.')) {
    await Store.activateSupabaseBackend('push');
    Store.clearOfflineBypassMode();
    toast('Synced — now connected to the database');
    init();
  } else {
    Store.clearOfflineBypassMode();
    toast('Logged in — you can sync later from DB Connection');
    updateConnectivityBanner();
  }
}));

/* ---------------- Bootstrap gates: file folder -> Supabase setup -> login -> app ---------------- */

/* First run only: ask for the Supabase Project URL/anon key once, then remember them.
   Every load after that, this just re-initializes the client from the saved config. */
async function runSupabaseSetupGate() {
  const cfg = await SecretsStore.getDbConnection();
  if (cfg.supabaseUrl && cfg.supabaseAnonKey) {
    SupabaseClient.init(cfg.supabaseUrl, cfg.supabaseAnonKey);
    return;
  }
  return new Promise((resolve) => {
    const overlay = $('#supabaseSetupGateOverlay');
    const errorEl = $('#supabaseSetupError');
    overlay.style.display = 'flex';
    $('#supabaseSetupSaveBtn').addEventListener('click', async function onSave() {
      const url = $('#supabaseSetupUrl').value.trim();
      const key = $('#supabaseSetupKey').value.trim();
      if (!url || !key) {
        errorEl.textContent = 'Both fields are required.';
        errorEl.style.display = 'block';
        return;
      }
      await SecretsStore.saveDbConnection({ supabaseUrl: url, supabaseAnonKey: key, useSupabaseActive: false });
      SupabaseClient.init(url, key);
      overlay.style.display = 'none';
      resolve();
    });
  });
}

/* Runs fresh every time it's invoked (no persisted session, by design) — real
   password verification happens on Supabase's server via SupabaseClient.signIn.
   The actual submit listeners are registered exactly once, below, at module
   load — runLoginGate() itself just shows the overlay and hands out a promise
   resolved by the next successful submit, so it's safely re-invokable. This
   matters because "Log In & Sync" (the offline-bypass recovery action) can
   trigger a real login a second time in the same session, not just once at boot. */
let pendingLoginResolve = null;

async function handleLoginSubmit() {
  if (!pendingLoginResolve) return;
  const username = $('#loginUsername').value.trim();
  const password = $('#loginPassword').value;
  const errorEl = $('#loginError');
  errorEl.style.display = 'none';
  try {
    await SupabaseClient.signIn(username, password);
    currentUser = await SupabaseClient.getMyProfile();
    ErrorLog.record('Login succeeded', null, { source: 'SupabaseClient.signIn', username });
    Store.setViewerMode(currentUser.isViewer);
    document.body.classList.toggle('viewer-mode', !!currentUser.isViewer);
    Store.setDeleteRestricted(!currentUser.isAdmin);
    document.body.classList.toggle('non-admin', !currentUser.isAdmin);
    isModernThemeActive = !!currentUser.isModernTheme;
    document.body.classList.toggle('theme-modern', isModernThemeActive);
    $('#loginGateOverlay').style.display = 'none';
    const resolve = pendingLoginResolve;
    pendingLoginResolve = null;
    resolve();
  } catch (e) {
    // The proactive runDatabaseConnectivityGate() (below) already catches a fully
    // unreachable database before this screen even shows — this classification is
    // for the rarer case where that check passed but the real sign-in still fails
    // (a genuine wrong password, or an auth-layer flake right after the check).
    errorEl.textContent = ErrorLog.guessProbableCause(e) || ('Could not log in: ' + (e.message || e));
    errorEl.style.display = 'block';
  }
}
$('#loginSubmitBtn').addEventListener('click', handleLoginSubmit);
$('#loginPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleLoginSubmit(); });

async function runLoginGate() {
  return new Promise((resolve) => {
    $('#loginGateOverlay').style.display = 'flex';
    pendingLoginResolve = resolve;
  });
}

/* Proactive, one-time check at boot — before the login screen ever shows — so a
   genuine database outage doesn't masquerade as "wrong password" (handled above
   only for the rarer post-check failure). Never re-triggered mid-session; that's
   the separate, ongoing connectivity banner (updateConnectivityBanner()) instead.
   Resolves true only if the user explicitly chose to bypass login and work
   offline; false if connectivity is fine (or was restored via Retry). */
async function runDatabaseConnectivityGate() {
  if (!SupabaseClient.isInitialized()) return false;
  const cfg = await SecretsStore.getDbConnection();
  // The file-gate overlay is still up at this point (app.js's bootstrap chain
  // hasn't called hideGate() yet — see the bottom of this file), so give this
  // wait its own accurate heading instead of leaving the stale "Connect Your
  // Data Folder" / "Loading…" text showing while the connectivity check is
  // in flight. Message cleared since the heading alone says it all here.
  showGate('', false, 'Checking Database Connection');
  const result = await Store.testSupabaseConnection(cfg.supabaseUrl, cfg.supabaseAnonKey);
  if (result.ok) return false;

  return new Promise((resolve) => {
    const overlay = $('#dbConnectivityGateOverlay');
    overlay.style.display = 'flex';
    $('#dbConnectivityRetryBtn').addEventListener('click', async () => {
      // Hide this failure card and let the always-on file-gate overlay underneath
      // (lower z-index, never actually dismissed until the whole bootstrap chain
      // finishes) show the same "Checking Database Connection" state the initial
      // check used — so a retry gives the same visible feedback instead of the
      // button just sitting there silently during the network round-trip.
      overlay.style.display = 'none';
      showGate('', false, 'Checking Database Connection');
      const retryResult = await Store.testSupabaseConnection(cfg.supabaseUrl, cfg.supabaseAnonKey);
      if (retryResult.ok) {
        resolve(false);
      } else {
        overlay.style.display = 'flex';
        toast('Still could not reach the database.');
      }
    });
    $('#dbConnectivityLoadFileBtn').addEventListener('click', () => {
      overlay.style.display = 'none';
      resolve(true);
    });
  });
}

/* If Supabase was left active last session, resume it silently (pull fresh from
   Supabase rather than re-prompting) so the pilot state survives a reload. If it
   wasn't active but is configured, ping it in the background so connection
   problems surface early without blocking the app. A resume failure while the
   Database flag is on must never silently fall through to anything (previously
   it silently degraded to the browser's own localStorage) — the user is asked
   explicitly via runSupabaseResumeFailedGate() instead. */
async function resumeActiveSupabaseBackend() {
  try {
    const cfg = await SecretsStore.getDbConnection();
    if (cfg.useSupabaseActive && SupabaseClient.isInitialized()) {
      await Store.activateSupabaseBackend('pull');
    } else if (cfg.supabaseUrl && cfg.supabaseAnonKey) {
      Store.testSupabaseConnection(cfg.supabaseUrl, cfg.supabaseAnonKey).catch(() => {});
    }
  } catch (e) {
    console.error('Could not resume the Supabase data backend.', e);
    ErrorLog.record('Could not resume the Supabase data backend', e, { source: 'resumeActiveSupabaseBackend' });
    await runSupabaseResumeFailedGate();
  }
}

/* Blocks until the user picks Retry (re-attempts the Supabase pull, and can be
   clicked again on repeated failure) or Use Local Data File Instead (a
   session-only fallback via Store.recoverToLocalFileAfterSupabaseFailure() —
   the saved useSupabaseActive flag is untouched, so Supabase is tried again on
   the next reload). Reuses the same .file-gate-overlay/.file-gate-card pattern
   as the other three bootstrap gates. */
async function runSupabaseResumeFailedGate() {
  return new Promise((resolve) => {
    const overlay = $('#supabaseResumeFailedOverlay');
    overlay.style.display = 'flex';
    $('#supabaseResumeRetryBtn').addEventListener('click', async () => {
      try {
        await Store.activateSupabaseBackend('pull');
        overlay.style.display = 'none';
        resolve();
      } catch (e) {
        ErrorLog.record('Retry: could not resume the Supabase data backend', e, { source: 'resumeActiveSupabaseBackend.retry' });
        toast('Still could not reach Supabase.');
      }
    });
    $('#supabaseResumeUseLocalBtn').addEventListener('click', async () => {
      await Store.recoverToLocalFileAfterSupabaseFailure();
      overlay.style.display = 'none';
      resolve();
    });
  });
}

Store.ready
  .then(runSupabaseSetupGate)
  .then(async () => {
    const bypassed = await runDatabaseConnectivityGate();
    if (bypassed) {
      await Store.enterOfflineBypassMode();
      return; // skip login + resumeActiveSupabaseBackend entirely for this session
    }
    await runLoginGate();
    await resumeActiveSupabaseBackend();
  })
  .then(() => {
    // The file-gate overlay (repurposed as a generic "Loading…" cover once its
    // own job is done — see storage.js's bootstrapDataSource/initFileStorage)
    // has been up continuously since first paint, so the specific gates above
    // (Setup/Connectivity/Login/Resume-failed) always render on top of *something*
    // rather than a flash of unrendered app content. Only now, once the whole
    // chain is genuinely done, do we dismiss it and reveal the real app.
    hideGate();
    init();
  });