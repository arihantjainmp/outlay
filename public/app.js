const STATUS_TONES = { pending: 'warning', processing: 'info', completed: 'success', failed: 'danger' };
const OUTCOME_TONES = { accepted: 'success', needs_review: 'warning', rejected: 'danger', not_transaction: 'neutral' };
const TYPE_TONES = {
  expense: 'info',
  refund: 'warning',
  transfer: 'neutral',
  fee: 'neutral',
  cash_withdrawal: 'neutral',
  unknown: 'neutral',
};
const RUN_TONES = { running: 'info', completed: 'success', failed: 'danger' };
const BUDGET_STATUS_TONES = { exceeded: 'danger', warning: 'warning', ok: 'success' };
const BUDGET_STATUS_LABELS = { exceeded: 'over budget', warning: 'near limit', ok: 'on track' };
const BUDGET_STATUS_PRIORITY = { exceeded: 3, warning: 2, ok: 1 };
const STAGE_LABELS = { decision: 'Decision', classification: 'Classification', extraction: 'Extraction' };
const REJECTING_FLAGS = { amount_missing: true, amount_unparseable: true, amount_zero: true };
const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

const state = {
  tab: 'overview',
  user: null,
  categories: [],
  messages: {
    items: [],
    nextCursor: null,
    page: 1,
    totalPages: 1,
    total: null,
    limit: 25,
    loading: false,
    requestId: 0,
  },
  transactions: {
    items: [],
    nextCursor: null,
    page: 1,
    totalPages: 1,
    total: null,
    limit: 25,
    loading: false,
    requestId: 0,
  },
  budgets: { month: '', items: [], meta: null, page: 1, totalPages: 1, total: null, limit: 25, loading: false, requestId: 0 },
  categoriesPage: { items: [], page: 1, totalPages: 1, total: null, limit: 25, loading: false, requestId: 0 },
  recurring: { items: [], page: 1, totalPages: 1, total: null, limit: 25, loading: false, requestId: 0 },
  fxRates: { items: [], page: 1, totalPages: 1, total: null, limit: 25, loading: false, requestId: 0 },
  agentActivity: { items: [], page: 1, totalPages: 1, total: null, limit: 25, loading: false, requestId: 0 },
  agents: { items: [], page: 1, totalPages: 1, total: null, limit: 25, loading: false, requestId: 0, meta: null },
  admin: {
    overview: null,
    settings: null,
    users: { items: [], page: 1, totalPages: 1, total: null, limit: 25, loading: false },
    invites: { items: [], page: 1, totalPages: 1, total: null, limit: 25, loading: false },
    audit: { items: [], page: 1, totalPages: 1, total: null, limit: 25, loading: false },
  },
};
const NAV_GROUPS_KEY = 'outlay.navGroups';
const PAGE_TITLES = {
  overview: 'Overview',
  messages: 'Messages',
  transactions: 'Transactions',
  budgets: 'Budgets',
  categories: 'Categories',
  reports: 'Reports',
  recurring: 'Recurring',
  agents: 'Agents',
  admin: 'Admin',
  settings: 'Settings',
  help: 'Help',
};
const SHORTCUT_TARGET_ORIGIN = 'https://outlay.arihant.workers.dev';
const TABS = new Set(Object.keys(PAGE_TITLES));
const COMMAND_PAGES = [
  { tab: 'overview', label: 'Overview', description: 'Spending, budgets, and recent activity', keywords: 'home dashboard' },
  { tab: 'reports', label: 'Reports', description: 'Visual spending and budget reports', keywords: 'charts analytics trends' },
  { tab: 'transactions', label: 'Transactions', description: 'Browse, filter, and edit expenses', keywords: 'expenses payments' },
  { tab: 'budgets', label: 'Budgets', description: 'Monthly category limits and alerts', keywords: 'limits alerts' },
  { tab: 'categories', label: 'Categories', description: 'Manage spending categories', keywords: 'taxonomy' },
  { tab: 'messages', label: 'Messages', description: 'SMS pipeline and processing history', keywords: 'sms otp ingestion' },
  { tab: 'recurring', label: 'Recurring', description: 'Scheduled transactions and templates', keywords: 'subscriptions bills' },
  { tab: 'agents', label: 'Agents', description: 'Connect and test AI agents over MCP', keywords: 'mcp ai oauth agent tokens' },
  { tab: 'admin', label: 'Admin', description: 'Manage accounts, invites, and signup access', keywords: 'super admin users invite signup', adminOnly: true },
  { tab: 'settings', label: 'Settings', description: 'Profile, base currency, and FX rates', keywords: 'account currency fx' },
  { tab: 'help', label: 'Help', description: 'REST API quickstart and iPhone Shortcut setup', keywords: 'docs api shortcut iphone rest help' },
];
const COMMAND_ACTIONS = [
  {
    label: 'Ingest SMS',
    description: 'Submit a message to the AI pipeline',
    keywords: 'sms message add ingest',
    run: () => openIngestDialog(),
  },
  {
    label: 'Add transaction',
    description: 'Create a manual expense',
    keywords: 'new expense payment add',
    run: () => {
      showTab('transactions');
      openCreateTransaction();
    },
  },
  {
    label: 'Add budget',
    description: 'Set a monthly category limit',
    keywords: 'new limit budget add',
    run: () => {
      showTab('budgets');
      openBudgetDialog();
    },
  },
  {
    label: 'Add category',
    description: 'Create a custom category',
    keywords: 'new category add',
    run: () => {
      showTab('categories');
      openCategoryDialog();
    },
  },
  {
    label: 'Add recurring template',
    description: 'Schedule a repeating expense',
    keywords: 'new recurring subscription add',
    run: () => {
      showTab('recurring');
      openRecurringDialog();
    },
  },
];
const commandPalette = {
  query: '',
  selectedIndex: 0,
  visibleItems: [],
  searchResults: { transactions: [], messages: [], categories: [] },
  searching: false,
  error: null,
  requestId: 0,
  timer: null,
};
 let editingTransactionId = null;
 let editingBudgetId = null;
let messagesFilterTimer = null;
let reportsRequestId = 0;
 let reportPickerYear = null;
 let reportAvailableMonths = new Set();
 let lastInviteUrl = '';

const polling = {
  activeMessageId: null,
  messageTimer: null,
  detailSeq: 0,
  awaitingCompletion: false,
  activeTransactionId: null,
  transactionSeq: 0,
};

const dateTimeShort = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const dateTimeFull = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const dateOnlyUtc = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const dateTimeUtc = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

// ---------------------------------------------------------------------------
// DOM & formatting helpers
// ---------------------------------------------------------------------------

function $(id) {
  return document.getElementById(id);
}

function appendChildren(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/**
 * Minimal element builder. All text is inserted as text nodes or via
 * textContent, so API data (including SMS bodies) is never parsed as HTML.
 */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = String(value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style' && value && typeof value === 'object') Object.assign(el.style, value);
    else if (key === 'on') {
      for (const [event, handler] of Object.entries(value)) el.addEventListener(event, handler);
    } else if (value === true) {
      el.setAttribute(key, '');
    } else {
      el.setAttribute(key, String(value));
    }
  }
  appendChildren(el, children);
  return el;
}

function humanize(value) {
  return value ? String(value).replaceAll('_', ' ') : '';
}

function shortId(id) {
  return typeof id === 'string' && id.length > 8 ? id.slice(0, 8) : id;
}

function formatShort(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateTimeShort.format(date);
}

function formatFull(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateTimeFull.format(date);
}

function formatTransactionDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const midnightUtc =
    date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
  return midnightUtc ? dateOnlyUtc.format(date) : `${dateTimeUtc.format(date)} UTC`;
}

function parseCoordinateValue(raw, min, max) {
  const text = String(raw ?? '').trim();
  if (!text || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= min && value <= max ? value : null;
}

function hasLocationCoordinates(details) {
  return Boolean(
    details &&
      typeof details.latitude === 'number' &&
      Number.isFinite(details.latitude) &&
      details.latitude >= -90 &&
      details.latitude <= 90 &&
      typeof details.longitude === 'number' &&
      Number.isFinite(details.longitude) &&
      details.longitude >= -180 &&
      details.longitude <= 180,
  );
}

function formatCoordinate(value) {
  const fixed = value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return fixed === '-0' ? '0' : fixed;
}

function formatLocationCoordinates(details) {
  const parts = [`${formatCoordinate(details.latitude)}, ${formatCoordinate(details.longitude)}`];
  if (typeof details.altitude === 'number' && Number.isFinite(details.altitude)) {
    parts.push(`${formatCoordinate(details.altitude)} m`);
  }
  return parts.join(' · ');
}

function osmEmbedUrl(latitude, longitude) {
  const deltaLat = 0.0035;
  const deltaLng = 0.0055;
  const bbox = [longitude - deltaLng, latitude - deltaLat, longitude + deltaLng, latitude + deltaLat]
    .map((value) => value.toFixed(6))
    .join(',');
  return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${encodeURIComponent(`${latitude},${longitude}`)}`;
}

function osmMapUrl(latitude, longitude) {
  return `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=16/${latitude}/${longitude}`;
}

function renderLocationCard(label, details) {
  if (!hasLocationCoordinates(details)) return null;
  const title = label && label !== '—' ? label : formatLocationCoordinates(details);
  return h(
    'div',
    { class: 'location-card' },
    h(
      'div',
      { class: 'location-card-head' },
      h(
        'div',
        { class: 'location-card-info' },
        h('div', { class: 'location-card-label' }, title),
        h('div', { class: 'location-card-coords mono' }, formatLocationCoordinates(details)),
      ),
      h(
        'a',
        {
          class: 'link-btn location-link',
          href: osmMapUrl(details.latitude, details.longitude),
          target: '_blank',
          rel: 'noreferrer',
        },
        'Open map ↗',
      ),
    ),
    h('iframe', {
      class: 'location-map-frame',
      src: osmEmbedUrl(details.latitude, details.longitude),
      title: `Map of ${title}`,
      loading: 'lazy',
      referrerpolicy: 'no-referrer',
    }),
  );
}

function pill(text, tone = 'neutral', pulse = false) {
  return h('span', { class: `pill pill-${tone}${pulse ? ' pill-pulse' : ''}` }, text);
}

function pillFor(value, tones) {
  const active = value === 'pending' || value === 'processing' || value === 'running';
  return pill(humanize(value), tones[value] ?? 'neutral', active);
}

function kvGrid(entries) {
  return h(
    'dl',
    { class: 'kv-grid' },
    entries.map(([label, value]) => h('div', { class: 'kv' }, h('dt', {}, label), h('dd', {}, value ?? '—'))),
  );
}

function loadingRow(colspan, text) {
  return h(
    'tr',
    {},
    h(
      'td',
      { class: 'empty-cell', colspan: String(colspan) },
      h('span', { class: 'state-block' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', {}, text)),
    ),
  );
}

function emptyRow(colspan, title, hint) {
  return h(
    'tr',
    {},
    h(
      'td',
      { class: 'empty-cell', colspan: String(colspan) },
      h('div', { class: 'empty-title' }, title),
      h('div', { class: 'muted small' }, hint),
    ),
  );
}

function loadingBlock(text) {
  return h('div', { class: 'state-block' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', {}, text));
}

function errorBlock(err, retry) {
  return h(
    'div',
    { class: 'state-block state-error' },
    h(
      'div',
      {},
      h('strong', {}, 'Could not load'),
      h('p', { class: 'muted small' }, err instanceof Error ? err.message : 'Unknown error'),
    ),
    h(
      'div',
      { class: 'pill-row' },
      err instanceof ApiError && err.status === 401
        ? h('button', { class: 'btn btn-sm', type: 'button', on: { click: () => redirectToLogin() } }, 'Sign in')
        : null,
      h('button', { class: 'btn btn-sm', type: 'button', on: { click: retry } }, 'Retry'),
    ),
  );
}

// ---------------------------------------------------------------------------
// API client, banners, toast, health
// ---------------------------------------------------------------------------

class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

async function api(path, options = {}) {
  const { silentAuth: _silentAuth, ...fetchOptions } = options;
  const headers = { accept: 'application/json', ...(fetchOptions.headers ?? {}) };
  const init = { ...fetchOptions, headers };
  if (options.body !== undefined && typeof options.body !== 'string') {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }

  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError('Network error — is the Worker running?', 0, null);
  }

  let payload = null;
  if ((res.headers.get('content-type') ?? '').includes('application/json')) {
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
  }

  if (res.status === 401) {
    if (!options.silentAuth) redirectToLogin({ expired: true });
    throw new ApiError(payload?.error?.message ?? 'Authentication required', 401, payload);
  }
  if (!res.ok) {
    throw new ApiError(payload?.error?.message ?? `Request failed (${res.status})`, res.status, payload);
  }
  return payload;
}

function showError(message) {
  $('error-banner-text').textContent = message;
  $('error-banner').hidden = false;
}

function hideError() {
  $('error-banner').hidden = true;
}

function reportError(err) {
  if (err instanceof ApiError && err.status === 401) {
    showError('Sign in required — your session is missing or expired.');
    return;
  }
  showError(err instanceof Error ? err.message : 'Something went wrong');
}

function formatApiError(err) {
  const details = err instanceof ApiError ? err.payload?.error?.details : null;
  const lines = [err instanceof Error ? err.message : String(err)];
  if (Array.isArray(details)) {
    for (const detail of details.slice(0, 6)) {
      lines.push(`• ${detail.path ? `${detail.path}: ` : ''}${detail.message}`);
    }
  }
  return lines.join('\n');
}

let toastTimer = null;
function toast(message, tone = 'ok') {
  const el = $('toast');
  el.textContent = message;
  el.dataset.tone = tone;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 3200);
}

async function checkHealth() {
  const el = $('health');
  el.dataset.state = 'loading';
  $('health-text').textContent = 'Checking API…';
  try {
    const res = await fetch('/healthz', { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    el.dataset.state = 'ok';
    $('health-text').textContent = 'API online';
  } catch {
    el.dataset.state = 'error';
    $('health-text').textContent = 'API offline';
  }
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

function messageRow(message) {
  const open = () => openMessage(message.id);
  return h(
    'tr',
    {
      class: 'row',
      tabindex: '0',
      role: 'button',
      'aria-label': `Open message from ${message.sender}`,
      on: {
        click: open,
        keydown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            open();
          }
        },
      },
    },
    h('td', {}, h('div', { class: 'cell-main' }, message.sender), h('div', { class: 'cell-sub mono' }, shortId(message.id))),
    h('td', { class: 'snippet', title: message.body }, message.body),
    h('td', {}, pillFor(message.status, STATUS_TONES)),
    h('td', {}, message.outcome ? pillFor(message.outcome, OUTCOME_TONES) : h('span', { class: 'muted' }, '—')),
    h('td', { class: 'num' }, String(message.attempts)),
    h('td', { class: 'nowrap' }, formatShort(message.receivedAt)),
  );
}

function transactionRow(transaction) {
  const open = () => openTransaction(transaction.id);
  const merchantSub = [
    transaction.source ? humanize(transaction.source) : null,
    transaction.notes ? transaction.notes : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return h(
    'tr',
    {
      class: 'row',
      tabindex: '0',
      role: 'button',
      'aria-label': `Open transaction at ${transaction.merchant ?? 'unknown merchant'}`,
      on: {
        click: open,
        keydown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            open();
          }
        },
      },
    },
    h(
      'td',
      {},
      h(
        'div',
        { class: 'amount-cell' },
        h(
          'span',
          { class: 'amount-value' },
          transaction.amountMinor != null
            ? formatNumberMinor(transaction.amountMinor, transaction.currency)
            : transaction.amount ?? '—',
        ),
        h('span', { class: 'amount-code' }, transaction.currency),
      ),
    ),
    h('td', {}, pillFor(transaction.type, TYPE_TONES)),
    h('td', {}, pillFor(transaction.status, OUTCOME_TONES)),
    h(
      'td',
      {},
      transaction.merchant ? h('span', { class: 'cell-main' }, transaction.merchant) : h('span', { class: 'muted' }, '—'),
      merchantSub ? h('div', { class: 'cell-sub' }, merchantSub) : null,
    ),
    h('td', { class: 'nowrap' }, formatTransactionDate(transaction.transactionDate)),
    h(
      'td',
      {},
      transaction.category ?? h('span', { class: 'muted' }, '—'),
      transaction.tags?.length
        ? h('div', { class: 'tag-list' }, transaction.tags.map((tag) => pill(`#${tag}`, 'neutral')))
        : null,
    ),
    h('td', { class: 'nowrap num' }, `${Math.round(transaction.confidence * 100)}%`),
  );
}

function hasMessageFilters() {
  return Boolean(
    $('messages-status').value ||
      $('messages-outcome').value ||
      $('messages-from').value ||
      $('messages-to').value ||
      $('messages-sender').value.trim() ||
      $('messages-q').value.trim(),
  );
}

function setListCount(elementId, collection, itemCount, emptyText = '') {
  const element = $(elementId);
  if (!element) return;
  const { page, total, limit, loading } = collection;
  if (loading || itemCount === 0 || total === null) {
    element.textContent = loading ? '' : emptyText;
    return;
  }
  const start = (page - 1) * limit + 1;
  element.textContent = `Showing ${start}–${start + itemCount - 1} of ${total}`;
}

function renderPager(containerId, collection, onPage, onLimit) {
  const container = $(containerId);
  if (!container) return;
  const { page, totalPages, loading, total } = collection;
  if (!Number.isFinite(total) || total <= 0) {
    container.hidden = true;
    container.replaceChildren();
    return;
  }
  container.hidden = false;
  const sizes = PAGE_SIZE_OPTIONS.includes(collection.limit)
    ? PAGE_SIZE_OPTIONS
    : [...PAGE_SIZE_OPTIONS, collection.limit].sort((a, b) => a - b);
  const sizeSelect = h(
    'label',
    { class: 'pager-size' },
    h('span', { class: 'small muted' }, 'Rows per page'),
    h(
      'select',
      {
        'aria-label': 'Rows per page',
        disabled: loading,
        ...(onLimit
          ? {
              on: {
                change: (event) => {
                  const limit = Number(event.currentTarget.value);
                  if (limit && limit !== collection.limit) onLimit(limit);
                },
              },
            }
          : {}),
      },
      ...sizes.map((size) =>
        h('option', { value: String(size), ...(size === collection.limit ? { selected: true } : {}) }, String(size)),
      ),
    ),
  );
  const children = [sizeSelect];
  if (totalPages > 1) {
    const go = (target) => {
      if (loading || target === page || target < 1 || target > totalPages) return;
      onPage(target);
    };
    children.push(
      h(
        'button',
        { class: 'btn btn-sm', type: 'button', disabled: loading || page <= 1, on: { click: () => go(page - 1) } },
        'Previous',
      ),
      h(
        'div',
        { class: 'pager-pages' },
        ...pageNumbers(page, totalPages).map((pageNumber) =>
          pageNumber === null
            ? h('span', { class: 'page-ellipsis', 'aria-hidden': 'true' }, '…')
            : h(
                'button',
                {
                  class: `page-btn${pageNumber === page ? ' page-btn-current' : ''}`,
                  type: 'button',
                  'aria-label': `Page ${pageNumber}`,
                  ...(pageNumber === page ? { 'aria-current': 'page' } : {}),
                  on: { click: () => go(pageNumber) },
                },
                String(pageNumber),
              ),
        ),
      ),
      h(
        'button',
        { class: 'btn btn-sm', type: 'button', disabled: loading || page >= totalPages, on: { click: () => go(page + 1) } },
        'Next',
      ),
    );
  }
  container.replaceChildren(...children);
}

function pageNumbers(current, totalPages) {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);
  const pages = new Set([1, totalPages, current]);
  for (let page = current - 1; page <= current + 1; page += 1) {
    if (page > 1 && page < totalPages) pages.add(page);
  }
  if (current <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  }
  if (current >= totalPages - 2) {
    pages.add(totalPages - 1);
    pages.add(totalPages - 2);
    pages.add(totalPages - 3);
  }
  const sorted = [...pages].filter((page) => page >= 1 && page <= totalPages).sort((a, b) => a - b);
  const result = [];
  let previous = 0;
  for (const page of sorted) {
    if (previous && page - previous > 1) result.push(null);
    result.push(page);
    previous = page;
  }
  return result;
}

function renderMessages() {
  const { items, total, loading } = state.messages;
  const tbody = $('messages-body');
  const filtered = hasMessageFilters();
  if (items.length === 0) {
    tbody.replaceChildren(
      loading
        ? loadingRow(6, 'Loading messages…')
        : filtered
          ? emptyRow(6, 'No messages match these filters', 'Adjust or clear the filters above.')
          : emptyRow(6, 'No messages yet', 'Use “Ingest SMS” to submit one.'),
    );
  } else {
    tbody.replaceChildren(...items.map(messageRow));
  }
  setListCount(
    'messages-count',
    state.messages,
    items.length,
    total === 0 && filtered ? 'No matching messages' : '',
  );
  renderPager(
    'messages-pager',
    state.messages,
    (page) => loadMessages({ page }),
    (limit) => loadMessages({ limit, resetPage: true }),
  );
}

function renderTransactions() {
  const { items, loading } = state.transactions;
  const tbody = $('transactions-body');
  if (items.length === 0) {
    tbody.replaceChildren(
      loading
        ? loadingRow(7, 'Loading transactions…')
        : emptyRow(7, 'No transactions yet', 'Messages processed as transactions will appear here.'),
    );
  } else {
    tbody.replaceChildren(...items.map(transactionRow));
  }
  setListCount('transactions-count', state.transactions, items.length);
  renderPager(
    'transactions-pager',
    state.transactions,
    (page) => loadTransactions({ page }),
    (limit) => loadTransactions({ limit, resetPage: true }),
  );
}

function messageQueryParams() {
  const params = new URLSearchParams({
    limit: String(state.messages.limit || 25),
    page: String(state.messages.page),
  });
  const status = $('messages-status').value;
  const outcome = $('messages-outcome').value;
  const from = $('messages-from').value;
  const to = $('messages-to').value;
  const sender = $('messages-sender').value.trim();
  const q = $('messages-q').value.trim();
  if (status) params.set('status', status);
  if (outcome) params.set('outcome', outcome);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (sender) params.set('sender', sender);
  if (q) params.set('q', q);
  return params;
}

async function loadMessages({ page = null, resetPage = false, silent = false, limit = null } = {}) {
  const collection = state.messages;
  if (limit !== null) {
    collection.limit = limit;
    collection.page = 1;
    collection.totalPages = 1;
    collection.total = null;
  } else if (resetPage) {
    collection.page = 1;
    collection.totalPages = 1;
    collection.total = null;
  } else if (page !== null) {
    collection.page = page;
  }
  const requestId = ++collection.requestId;
  collection.loading = true;
  if (!silent) {
    collection.items = [];
    collection.nextCursor = null;
  }
  renderMessages();

  try {
    const payload = await api(`/v1/messages?${messageQueryParams()}`);
    if (requestId !== collection.requestId) return;
    collection.items = payload.data;
    collection.nextCursor = payload.pagination.nextCursor;
    collection.total = payload.pagination.total ?? null;
    collection.limit = payload.pagination.limit ?? collection.limit;
    collection.page = payload.pagination.page ?? collection.page;
    collection.totalPages = payload.pagination.totalPages ?? 1;
    hideError();
  } catch (err) {
    if (requestId !== collection.requestId) return;
    reportError(err);
    if (!silent) {
      collection.items = [];
      collection.nextCursor = null;
    }
  } finally {
    if (requestId === collection.requestId) {
      collection.loading = false;
      renderMessages();
    }
  }
}

function transactionQueryParams() {
  const params = new URLSearchParams({
    limit: String(state.transactions.limit || 25),
    page: String(state.transactions.page),
  });
  const status = $('transactions-status').value;
  const type = $('transactions-type').value;
  const currency = $('transactions-currency').value.trim().toUpperCase();
  const from = $('transactions-from').value;
  const to = $('transactions-to').value;
  const category = $('transactions-category')?.value ?? '';
  const source = $('transactions-source')?.value ?? '';
  const q = $('transactions-q')?.value.trim() ?? '';
  if (status) params.set('status', status);
  if (type) params.set('type', type);
  if (currency) params.set('currency', currency);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (category) params.set('category', category);
  if (source) params.set('source', source);
  if (q) params.set('q', q);
  return params;
}

async function loadTransactions({ page = null, resetPage = false, silent = false, limit = null } = {}) {
  const collection = state.transactions;
  if (limit !== null) {
    collection.limit = limit;
    collection.page = 1;
    collection.totalPages = 1;
    collection.total = null;
  } else if (resetPage) {
    collection.page = 1;
    collection.totalPages = 1;
    collection.total = null;
  } else if (page !== null) {
    collection.page = page;
  }
  const requestId = ++collection.requestId;
  collection.loading = true;
  if (!silent) {
    collection.items = [];
    collection.nextCursor = null;
  }
  renderTransactions();

  try {
    const payload = await api(`/v1/transactions?${transactionQueryParams()}`);
    if (requestId !== collection.requestId) return;
    collection.items = payload.data;
    collection.nextCursor = payload.pagination.nextCursor;
    collection.total = payload.pagination.total ?? null;
    collection.limit = payload.pagination.limit ?? collection.limit;
    collection.page = payload.pagination.page ?? collection.page;
    collection.totalPages = payload.pagination.totalPages ?? 1;
    hideError();
  } catch (err) {
    if (requestId !== collection.requestId) return;
    reportError(err);
    if (!silent) {
      collection.items = [];
      collection.nextCursor = null;
    }
  } finally {
    if (requestId === collection.requestId) {
      collection.loading = false;
      renderTransactions();
    }
  }
}

// ---------------------------------------------------------------------------
// Detail rendering
// ---------------------------------------------------------------------------

function renderTransactionSummary(transaction, { onOpen, onEdit, onDelete } = {}) {
  const flags = transaction.validationFlags.length
    ? h(
        'div',
        { class: 'flags' },
        transaction.validationFlags.map((flag) =>
          h('span', { class: REJECTING_FLAGS[flag] ? 'flag flag-danger' : 'flag' }, flag),
        ),
      )
    : h('span', { class: 'muted' }, 'None');

  return h(
    'section',
    { class: 'section card' },
    h(
      'div',
      { class: 'section-head' },
      h(
        'div',
        { class: 'amount-display' },
        h(
          'span',
          { class: 'amount-value' },
          transaction.amountMinor != null
            ? formatNumberMinor(transaction.amountMinor, transaction.currency)
            : transaction.amount ?? '—',
        ),
        h('span', { class: 'amount-code' }, transaction.currency),
      ),
      h(
        'div',
        { class: 'pill-row' },
        pillFor(transaction.type, TYPE_TONES),
        pillFor(transaction.status, OUTCOME_TONES),
        onOpen ? h('button', { class: 'btn btn-sm', type: 'button', on: { click: onOpen } }, 'Open') : null,
        onEdit ? h('button', { class: 'btn btn-sm', type: 'button', on: { click: onEdit } }, 'Edit') : null,
        onDelete
          ? h(
              'button',
              { class: 'btn btn-sm btn-danger', type: 'button', on: { click: onDelete } },
              'Delete',
            )
          : null,
      ),
    ),
    kvGrid([
      ['Merchant', transaction.merchant ?? '—'],
      ['Transaction date', formatTransactionDate(transaction.transactionDate)],
      ['Direction', transaction.direction ?? '—'],
      ['Category', transaction.category ?? '—'],
      ['Account', transaction.account ?? '—'],
      ['Card last 4', transaction.cardLast4 ?? '—'],
      ['Reference', transaction.reference ?? '—'],
      ['Source', humanize(transaction.source ?? 'sms')],
      ['Balance', transaction.balanceMinor != null ? formatMoney(transaction.balanceMinor, transaction.currency) : transaction.balance !== null ? `${transaction.balance} ${transaction.currency}` : '—'],
      ['Notes', transaction.notes ?? '—'],
      [
        'Tags',
        transaction.tags?.length
          ? h('span', { class: 'tag-list' }, transaction.tags.map((tag) => pill(`#${tag}`, 'neutral')))
          : '—',
      ],
    ]),
    h(
      'div',
      { class: 'confidence-row' },
      h('span', { class: 'small muted' }, 'Confidence'),
      h('progress', { class: 'confidence', max: '1', value: String(transaction.confidence) }),
      h('span', { class: 'mono small' }, `${Math.round(transaction.confidence * 100)}%`),
    ),
    h('div', { class: 'kv' }, h('dt', {}, 'Validation flags'), h('dd', {}, flags)),
    h(
      'details',
      { class: 'json-details' },
      h('summary', {}, 'Extraction details & confidence breakdown'),
      h('pre', { class: 'json' }, JSON.stringify(transaction.details, null, 2)),
    ),
  );
}

function renderRun(run) {
  return h(
    'article',
    { class: 'run' },
    h(
      'div',
      { class: 'run-head' },
      h('div', { class: 'pill-row' }, h('span', { class: 'run-title' }, `Attempt ${run.attempt}`), pillFor(run.status, RUN_TONES)),
      h(
        'span',
        { class: 'muted small nowrap' },
        `${formatShort(run.startedAt)}${run.finishedAt ? ` → ${formatShort(run.finishedAt)}` : ''}`,
      ),
    ),
    run.error ? h('div', { class: 'error-box' }, run.error) : null,
    run.stageTrace.length > 0
      ? h(
          'div',
          { class: 'stage-list' },
          run.stageTrace.map((stage) =>
            h(
              'div',
              { class: 'stage' },
              h(
                'div',
                { class: 'stage-main' },
                h('span', { class: 'stage-name' }, STAGE_LABELS[stage.stage] ?? stage.stage),
                h('span', { class: 'mono small muted' }, stage.model),
              ),
              h(
                'div',
                { class: 'stage-meta' },
                pill(
                  stage.status === 'ok' ? 'ok' : stage.status === 'error' ? 'error' : humanize(stage.status),
                  stage.status === 'ok' ? 'success' : stage.status === 'error' ? 'danger' : 'neutral',
                ),
                h('span', { class: 'muted small nowrap' }, `${stage.attempts}× · ${stage.durationMs} ms`),
              ),
              stage.error ? h('div', { class: 'stage-error' }, stage.error) : null,
            ),
          ),
        )
      : null,
    run.result
      ? h(
          'details',
          { class: 'json-details' },
          h('summary', {}, 'Stage results'),
          h('pre', { class: 'json' }, JSON.stringify(run.result, null, 2)),
        )
      : null,
  );
}

function renderMessageDetail(detail, runs) {
  const body = $('message-detail');
  const active = detail.status === 'pending' || detail.status === 'processing';
  const sections = [];

  const hero = h(
    'div',
    { class: 'detail-hero' },
    h(
      'div',
      { class: 'section-head' },
      h(
        'div',
        { class: 'pill-row' },
        pillFor(detail.status, STATUS_TONES),
        detail.outcome ? pillFor(detail.outcome, OUTCOME_TONES) : null,
      ),
      h(
        'div',
        { class: 'pill-row' },
        h(
          'button',
          {
            class: 'btn btn-sm',
            type: 'button',
            disabled: active ? true : null,
            on: { click: () => reprocessMessage(detail.id) },
          },
          active ? 'Processing…' : 'Reprocess',
        ),
        h(
          'button',
          {
            class: 'btn btn-sm btn-danger',
            type: 'button',
            on: { click: () => deleteMessage(detail.id, Boolean(detail.transaction)) },
          },
          'Delete',
        ),
      ),
    ),
  );
  if (detail.lastError) hero.append(h('div', { class: 'error-box' }, detail.lastError));
  sections.push(hero);

  sections.push(
    h(
      'section',
      { class: 'section' },
      h('h3', { class: 'section-title' }, 'Original SMS'),
      h('pre', { class: 'sms-block' }, detail.body),
      kvGrid([
        ['Sender', detail.sender],
        ['Received', formatFull(detail.receivedAt)],
        ['Location', detail.location ?? '—'],
        ['Message ID', h('span', { class: 'mono small' }, detail.id)],
        ['Attempts', String(detail.attempts)],
        ['Processed', detail.processedAt ? formatFull(detail.processedAt) : '—'],
        ['Metadata', detail.metadata ? h('span', { class: 'mono small' }, JSON.stringify(detail.metadata)) : '—'],
      ]),
      renderLocationCard(detail.location, detail.locationDetails),
    ),
  );

  if (detail.transaction) {
    sections.push(
      renderTransactionSummary(detail.transaction, {
        onOpen: () => openTransactionFromMessage(detail.transaction.id),
      }),
    );
  } else {
    sections.push(
      h(
        'section',
        { class: 'section' },
        h('h3', { class: 'section-title' }, 'Extracted transaction'),
        h(
          'p',
          { class: 'muted small' },
          active
            ? 'Waiting for the pipeline to finish…'
            : detail.outcome === 'not_transaction'
              ? detail.latestRun?.result?.decision?.guard === 'otp'
                ? 'The deterministic OTP guard matched this SMS, so it was not sent to any AI model and no transaction was created.'
                : 'The decision stage determined this SMS is not a financial transaction.'
              : detail.outcome
                ? 'The extracted transaction is no longer available (it may have been deleted).'
                : 'No transaction was extracted.',
        ),
      ),
    );
  }

  sections.push(
    h(
      'section',
      { class: 'section' },
      h('h3', { class: 'section-title' }, `Pipeline runs (${runs.length})`),
      runs.length > 0
        ? h('div', { class: 'run-list' }, runs.map(renderRun))
        : h('p', { class: 'muted small' }, 'No pipeline runs yet.'),
    ),
  );

  body.replaceChildren(...sections);
}

// ---------------------------------------------------------------------------
// Message detail dialog + polling
// ---------------------------------------------------------------------------

async function openMessage(id) {
  polling.activeMessageId = id;
  polling.awaitingCompletion = false;
  clearTimeout(polling.messageTimer);
  polling.messageTimer = null;
  polling.detailSeq++;
  $('message-detail').replaceChildren(loadingBlock('Loading message…'));
  const dialog = $('message-dialog');
  if (!dialog.open) dialog.showModal();
  await refreshMessageDetail(id);
}

async function refreshMessageDetail(id) {
  const seq = ++polling.detailSeq;
  try {
    const [detailPayload, runsPayload] = await Promise.all([
      api(`/v1/messages/${encodeURIComponent(id)}`),
      api(`/v1/messages/${encodeURIComponent(id)}/runs`),
    ]);
    if (seq !== polling.detailSeq || polling.activeMessageId !== id) return;
    const detail = detailPayload.data;
    renderMessageDetail(detail, runsPayload.data);
    const active = detail.status === 'pending' || detail.status === 'processing';
    if (active) {
      polling.awaitingCompletion = true;
      polling.messageTimer = setTimeout(() => {
        if (polling.activeMessageId === id) refreshMessageDetail(id);
      }, 1500);
    } else if (polling.awaitingCompletion) {
      polling.awaitingCompletion = false;
      showTab(state.tab);
    }
  } catch (err) {
    if (seq !== polling.detailSeq || polling.activeMessageId !== id) return;
    $('message-detail').replaceChildren(errorBlock(err, () => refreshMessageDetail(id)));
  }
}

async function deleteMessage(id, hasLinkedTransaction = false) {
  const prompt = hasLinkedTransaction
    ? 'Delete this message and its linked transaction? This cannot be undone.'
    : 'Delete this message? This cannot be undone.';
  if (!window.confirm(prompt)) return;
  try {
    const result = await api(`/v1/messages/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast(result.data.deletedTransactionId ? 'Message and linked transaction deleted' : 'Message deleted');
    if ($('message-dialog').open) $('message-dialog').close();
    if ($('transaction-dialog').open) $('transaction-dialog').close();
    if (state.tab === 'messages') {
      const lastItemOnPage = state.messages.items.length === 1 && state.messages.page > 1;
      await loadMessages(lastItemOnPage ? { page: state.messages.page - 1 } : {});
    } else if (state.tab === 'transactions') await loadTransactions();
    else if (state.tab === 'overview') await loadOverview();
    else if (state.tab === 'budgets') await loadBudgets();
    else if (state.tab === 'reports') await loadReports();
    else await loadMessages();
  } catch (err) {
    toast(formatApiError(err), 'error');
  }
}

async function reprocessMessage(id) {
  try {
    await api(`/v1/messages/${encodeURIComponent(id)}/reprocess`, { method: 'POST' });
    polling.awaitingCompletion = true;
    toast('Reprocessing started');
    await refreshMessageDetail(id);
  } catch (err) {
    toast(formatApiError(err), 'error');
    await refreshMessageDetail(id);
  }
}

// ---------------------------------------------------------------------------
// Transaction detail dialog
// ---------------------------------------------------------------------------

async function openTransaction(id) {
  polling.activeTransactionId = id;
  polling.transactionSeq++;
  $('transaction-detail').replaceChildren(loadingBlock('Loading transaction…'));
  const dialog = $('transaction-dialog');
  if (!dialog.open) dialog.showModal();
  await refreshTransactionDetail(id);
}

function openTransactionFromMessage(id) {
  $('message-dialog').close();
  openTransaction(id);
}

function openMessageFromTransaction(messageId) {
  $('transaction-dialog').close();
  openMessage(messageId);
}

async function refreshTransactionDetail(id) {
  const seq = ++polling.transactionSeq;
  try {
    const payload = await api(`/v1/transactions/${encodeURIComponent(id)}`);
    if (seq !== polling.transactionSeq || polling.activeTransactionId !== id) return;
    renderTransactionDetail(payload.data);
  } catch (err) {
    if (seq !== polling.transactionSeq || polling.activeTransactionId !== id) return;
    $('transaction-detail').replaceChildren(errorBlock(err, () => refreshTransactionDetail(id)));
  }
}

function renderTransactionDetail(transaction) {
  const source = transaction.sourceMessage;
  const sections = [
    renderTransactionSummary(transaction, {
      onEdit: () => openEditTransaction(transaction),
      onDelete: () => deleteTransaction(transaction.id),
    }),
  ];
  if (source) {
    sections.push(
      h(
        'section',
        { class: 'section' },
        h(
          'div',
          { class: 'section-head' },
          h('h3', { class: 'section-title' }, 'Source SMS'),
          h(
            'button',
            { class: 'btn btn-sm', type: 'button', on: { click: () => openMessageFromTransaction(source.id) } },
            'Open message',
          ),
        ),
        h('pre', { class: 'sms-block' }, source.body),
        kvGrid([
          ['Sender', source.sender],
          ['Received', formatFull(source.receivedAt)],
          ['Location', source.location ?? '—'],
          ['Message ID', h('span', { class: 'mono small' }, source.id)],
        ]),
        renderLocationCard(source.location, source.locationDetails),
      ),
    );
  } else {
    sections.push(h('p', { class: 'muted small' }, 'Source message is not available.'));
  }
  $('transaction-detail').replaceChildren(...sections);
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function readNavGroupState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(NAV_GROUPS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function persistNavGroupState(groupName, collapsed) {
  if (!groupName) return;
  try {
    const state = readNavGroupState();
    state[groupName] = collapsed;
    localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(state));
  } catch {
    // Navigation state is a convenience; storage may be unavailable.
  }
}

function setNavGroupCollapsed(group, collapsed) {
  group.classList.toggle('is-collapsed', collapsed);
  group.querySelector('.nav-group-toggle')?.setAttribute('aria-expanded', String(!collapsed));
}

function initNavGroups() {
  const state = readNavGroupState();
  for (const group of document.querySelectorAll('.nav-group')) {
    const name = group.dataset.group;
    setNavGroupCollapsed(group, state[name] === true);
    group.querySelector('.nav-group-toggle')?.addEventListener('click', () => {
      const collapsed = !group.classList.contains('is-collapsed');
      setNavGroupCollapsed(group, collapsed);
      persistNavGroupState(name, collapsed);
    });
  }
}

// ---------------------------------------------------------------------------
// Command palette
// ---------------------------------------------------------------------------

function commandItemIcon(kind) {
  const svg = svgEl('svg', {
    class: 'command-item-icon',
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.5',
    'aria-hidden': 'true',
  });
  if (kind === 'message') {
    svg.append(svgEl('path', { d: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z', 'stroke-linejoin': 'round' }));
  } else if (kind === 'transaction') {
    svg.append(
      svgEl('rect', { x: 2, y: 3.5, width: 12, height: 9, rx: 1.5 }),
      svgEl('path', { d: 'M2 6.5h12M5 9.5h3' }),
    );
  } else if (kind === 'category') {
    svg.append(
      svgEl('path', { d: 'M2.5 2.5h5l6 6-5 5-6-6z' }),
      svgEl('circle', { cx: 5, cy: 5, r: 1 }),
    );
  } else if (kind === 'action') {
    svg.append(svgEl('path', { d: 'M8 3v10M3 8h10' }));
  } else {
    svg.append(svgEl('path', { d: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3' }));
  }
  return svg;
}

function commandMatches(entry, terms) {
  if (terms.length === 0) return true;
  const haystack = `${entry.label} ${entry.description ?? ''} ${entry.keywords ?? ''}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function buildCommandItems() {
  const query = commandPalette.query.trim().toLowerCase();
  const terms = query ? query.split(/\s+/) : [];
  const items = [];

  for (const page of COMMAND_PAGES) {
    if (page.adminOnly && state.user?.role !== 'super_admin') continue;
    if (!commandMatches(page, terms)) continue;
    items.push({
      id: `page-${page.tab}`,
      section: 'Pages',
      label: page.label,
      description: page.description,
      icon: 'page',
      run: () => showTab(page.tab),
    });
  }
  for (const action of COMMAND_ACTIONS) {
    if (!commandMatches(action, terms)) continue;
    items.push({
      id: `action-${action.label.toLowerCase().replace(/\s+/g, '-')}`,
      section: 'Actions',
      label: action.label,
      description: action.description,
      icon: 'action',
      run: action.run,
    });
  }

  if (query) {
    const results = commandPalette.searchResults;
    for (const transaction of results.transactions ?? []) {
      items.push({
        id: `transaction-${transaction.id}`,
        section: 'Transactions',
        label: transaction.merchant || 'Unknown merchant',
        description: `${formatMoney(transaction.amountMinor ?? 0, transaction.currency)} · ${humanize(transaction.status)} · ${categoryName(transaction.category)}`,
        meta: formatShort(transaction.transactionDate),
        icon: 'transaction',
        run: () => {
          showTab('transactions');
          openTransaction(transaction.id);
        },
      });
    }
    for (const message of results.messages ?? []) {
      items.push({
        id: `message-${message.id}`,
        section: 'Messages',
        label: message.sender,
        description: message.body,
        meta: formatShort(message.receivedAt),
        icon: 'message',
        run: () => {
          showTab('messages');
          openMessage(message.id);
        },
      });
    }
    for (const category of results.categories ?? []) {
      items.push({
        id: `category-${category.id}`,
        section: 'Categories',
        label: category.name,
        description: `Category · ${category.slug}${category.isSystem ? ' · system' : ''}`,
        icon: 'category',
        run: () => showTab('categories'),
      });
    }
  }
  return items;
}

function renderCommandResults() {
  const results = $('command-results');
  const input = $('command-input');
  const items = (commandPalette.visibleItems = buildCommandItems());
  if (commandPalette.selectedIndex >= items.length) {
    commandPalette.selectedIndex = Math.max(0, items.length - 1);
  }
  if (items.length === 0) {
    const message = commandPalette.searching
      ? 'Searching…'
      : commandPalette.error
        ? commandPalette.error
        : commandPalette.query
          ? `No results for “${commandPalette.query}”`
          : 'Start typing to search…';
    results.replaceChildren(h('div', { class: 'command-empty' }, message));
    input.removeAttribute('aria-activedescendant');
    return;
  }

  const groups = new Map();
  items.forEach((item, index) => {
    if (!groups.has(item.section)) groups.set(item.section, []);
    groups.get(item.section).push({ item, index });
  });
  results.replaceChildren(
    ...[...groups.entries()].map(([section, entries]) =>
      h(
        'div',
        { class: 'command-group', role: 'group', 'aria-label': section },
        h('div', { class: 'command-group-label' }, section),
        ...entries.map(({ item, index }) => {
          const selected = index === commandPalette.selectedIndex;
          return h(
            'button',
            {
              class: `command-item${selected ? ' is-selected' : ''}`,
              type: 'button',
              role: 'option',
              id: `command-option-${index}`,
              'aria-selected': selected ? 'true' : 'false',
              on: { click: () => runCommandItem(item) },
            },
            commandItemIcon(item.icon),
            h(
              'span',
              { class: 'command-item-body' },
              h('span', { class: 'command-item-label' }, item.label),
              item.description ? h('span', { class: 'command-item-description' }, item.description) : null,
            ),
            item.meta ? h('span', { class: 'command-item-meta' }, item.meta) : null,
          );
        }),
      ),
    ),
  );
  input.setAttribute('aria-activedescendant', `command-option-${commandPalette.selectedIndex}`);
  document
    .getElementById(`command-option-${commandPalette.selectedIndex}`)
    ?.scrollIntoView({ block: 'nearest' });
}

function updateCommandSelection() {
  const items = $('command-results').querySelectorAll('.command-item');
  items.forEach((item, index) => {
    const selected = index === commandPalette.selectedIndex;
    item.classList.toggle('is-selected', selected);
    item.setAttribute('aria-selected', selected ? 'true' : 'false');
  });
  $('command-input').setAttribute(
    'aria-activedescendant',
    `command-option-${commandPalette.selectedIndex}`,
  );
  document
    .getElementById(`command-option-${commandPalette.selectedIndex}`)
    ?.scrollIntoView({ block: 'nearest' });
}

function moveCommandSelection(delta) {
  const count = commandPalette.visibleItems.length;
  if (count === 0) return;
  commandPalette.selectedIndex = (commandPalette.selectedIndex + delta + count) % count;
  updateCommandSelection();
}

function runCommandItem(item) {
  if (!item) return;
  closeCommandPalette();
  item.run();
}

function handleCommandInput() {
  const query = $('command-input').value.trim();
  commandPalette.query = query;
  commandPalette.selectedIndex = 0;
  commandPalette.error = null;
  clearTimeout(commandPalette.timer);
  commandPalette.timer = null;
  const requestId = ++commandPalette.requestId;
  commandPalette.searchResults = { transactions: [], messages: [], categories: [] };
  commandPalette.searching = Boolean(query);
  renderCommandResults();
  if (!query) return;

  commandPalette.timer = setTimeout(async () => {
    try {
      const res = await api(`/v1/search?q=${encodeURIComponent(query)}&limit=6`);
      if (requestId !== commandPalette.requestId) return;
      commandPalette.searchResults = res.data;
      commandPalette.searching = false;
      commandPalette.error = null;
    } catch (err) {
      if (requestId !== commandPalette.requestId) return;
      commandPalette.searchResults = { transactions: [], messages: [], categories: [] };
      commandPalette.searching = false;
      commandPalette.error = formatApiError(err);
    }
    if ($('command-dialog').open) renderCommandResults();
  }, 180);
}

function resetCommandPalette() {
  clearTimeout(commandPalette.timer);
  commandPalette.timer = null;
  commandPalette.requestId += 1;
  commandPalette.query = '';
  commandPalette.selectedIndex = 0;
  commandPalette.visibleItems = [];
  commandPalette.searchResults = { transactions: [], messages: [], categories: [] };
  commandPalette.searching = false;
  commandPalette.error = null;
  $('command-input').value = '';
  $('command-input').removeAttribute('aria-activedescendant');
}

function openCommandPalette() {
  const dialog = $('command-dialog');
  if (dialog.open) return;
  resetCommandPalette();
  renderCommandResults();
  dialog.showModal();
  $('command-input').focus();
}

function closeCommandPalette() {
  const dialog = $('command-dialog');
  if (dialog.open) dialog.close();
}

function tabFromHash() {
  const raw = location.hash.replace(/^#\//, '').split(/[?/]/)[0];
  return TABS.has(raw) ? raw : 'overview';
}

function showTab(tab, { reload = true } = {}) {
  let target = TABS.has(tab) ? tab : 'overview';
  if (target === 'admin' && state.user?.role !== 'super_admin') {
    toast('Super admin access required', 'error');
    target = 'overview';
  }
  state.tab = target;
  const hash = `#/${target}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
  for (const view of document.querySelectorAll('[data-view]')) {
    view.hidden = view.dataset.view !== target;
  }
  for (const link of document.querySelectorAll('[data-tab]')) {
    if (link.dataset.tab === target) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const group of document.querySelectorAll('.nav-group')) {
    const hasActive = Boolean(group.querySelector('[data-tab][aria-current="page"]'));
    group.classList.toggle('has-active', hasActive);
    if (hasActive && group.classList.contains('is-collapsed')) {
      setNavGroupCollapsed(group, false);
      persistNavGroupState(group.dataset.group, false);
    }
  }
  const title = PAGE_TITLES[target] ?? 'Overview';
  $('page-context').textContent = title;
  document.title = `${title} · Outlay`;
  if (reload) {
    if (target === 'overview') loadOverview();
    else if (target === 'messages') loadMessages();
    else if (target === 'transactions') loadTransactions();
    else if (target === 'budgets') loadBudgets();
    else if (target === 'categories') loadCategories();
    else if (target === 'reports') loadReports();
    else if (target === 'recurring') loadRecurring();
    else if (target === 'agents') loadAgents();
    else if (target === 'admin') loadAdmin();
    else if (target === 'settings') loadSettings();
    else if (target === 'help') loadHelp();
  }
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function overviewMessageItem(message) {
  return h(
    'button',
    { class: 'activity-item', type: 'button', on: { click: () => openMessage(message.id) } },
    h(
      'div',
      { class: 'activity-main' },
      h('span', { class: 'activity-title' }, message.sender),
      h('span', { class: 'activity-sub' }, message.body),
    ),
    h(
      'div',
      { class: 'activity-side' },
      message.outcome ? pillFor(message.outcome, OUTCOME_TONES) : pillFor(message.status, STATUS_TONES),
      h('span', { class: 'activity-time' }, formatShort(message.receivedAt)),
    ),
  );
}

function overviewTransactionItem(transaction) {
  const title = transaction.merchant || transaction.reference || humanize(transaction.type);
  const amountText =
    transaction.amountMinor != null
      ? formatMoney(transaction.amountMinor, transaction.currency)
      : `${transaction.amount ?? '—'} ${transaction.currency}`;
  const sub = `${amountText} · ${humanize(transaction.type)}${transaction.category ? ` · ${humanize(transaction.category)}` : ''}`;
  return h(
    'button',
    { class: 'activity-item', type: 'button', on: { click: () => openTransaction(transaction.id) } },
    h('div', { class: 'activity-main' }, h('span', { class: 'activity-title' }, title), h('span', { class: 'activity-sub' }, sub)),
    h(
      'div',
      { class: 'activity-side' },
      pillFor(transaction.status, OUTCOME_TONES),
      h('span', { class: 'activity-time' }, formatTransactionDate(transaction.transactionDate)),
    ),
  );
}

function renderOverview(data, recentMessages, recentTransactions, report, trend) {
  const stats = $('overview-stats');
  const m = data.messages;
  const t = data.transactions;
  const metaParts = (...parts) => h('div', { class: 'stat-meta' }, ...parts.filter(Boolean));

  const monthly = data.monthly;
  $('overview-monthly').replaceChildren(
    ...(monthly
      ? [
          h(
            'div',
            { class: 'monthly-card' },
            h('span', { class: 'label' }, `Spending · ${formatMonthLong(monthly.month)}`),
            h('span', { class: 'value' }, formatMoney(monthly.spendingMinor, monthly.baseCurrency)),
          ),
          h(
            'button',
            {
              class: 'monthly-card',
              type: 'button',
              on: { click: () => showTab('budgets') },
            },
            h('span', { class: 'label' }, 'Budget remaining'),
            h('span', { class: 'value' }, formatMoney(monthly.budgetRemainingMinor, monthly.baseCurrency)),
            monthly.alertCount > 0
              ? h('span', { class: 'small', style: { color: 'var(--warning)' } }, `${monthly.alertCount} budget alert${monthly.alertCount === 1 ? '' : 's'}`)
              : null,
          ),
        ]
      : []),
  );

  stats.replaceChildren(
    h(
      'button',
      { class: 'stat-card', type: 'button', on: { click: () => showTab('messages') } },
      h(
        'span',
        { class: 'stat-label' },
        'Messages',
        m.pending + m.processing > 0 ? h('span', { class: 'muted' }, `${m.pending + m.processing} active`) : null,
      ),
      h('span', { class: 'stat-value' }, String(m.total)),
      metaParts(
        h('span', {}, `${m.completed} processed`),
        h('span', {}, `${m.failed} failed`),
        m.byOutcome.not_transaction ? h('span', {}, `${m.byOutcome.not_transaction} ignored`) : null,
      ),
    ),
    h(
      'button',
      { class: 'stat-card', type: 'button', on: { click: () => showTab('transactions') } },
      h('span', { class: 'stat-label' }, 'Transactions', h('span', { class: 'muted' }, `${t.total} total`)),
      h('span', { class: 'stat-value' }, String(t.accepted)),
      metaParts(h('span', {}, `${t.acceptedExpenses} expenses`)),
    ),
    h(
      'button',
      { class: 'stat-card', type: 'button', on: { click: () => showTab('transactions') } },
      h('span', { class: 'stat-label' }, 'Needs review', h('span', { class: 'muted' }, `${t.rejected} rejected`)),
      h('span', { class: 'stat-value' }, String(t.needsReview)),
      metaParts(
        h('span', {}, 'Low confidence or incomplete'),
        m.byOutcome.needs_review ? h('span', {}, `${m.byOutcome.needs_review} messages`) : null,
      ),
    ),
  );

  $('overview-messages').replaceChildren(
    ...(recentMessages.length > 0
      ? recentMessages.map(overviewMessageItem)
      : [h('div', { class: 'activity-empty' }, 'No messages yet. Ingest an SMS to start the pipeline.')]),
  );
  $('overview-transactions').replaceChildren(
    ...(recentTransactions.length > 0
      ? recentTransactions.map(overviewTransactionItem)
      : [h('div', { class: 'activity-empty' }, 'No transactions extracted yet.')]),
  );
  const currency = report?.baseCurrency ?? data.monthly?.baseCurrency ?? state.user?.baseCurrency ?? 'INR';
  renderTrendChart($('overview-trend'), trend, currency);
  renderCategoryBars($('overview-category-chart'), report);
}

async function loadOverview() {
  const stats = $('overview-stats');
  stats.replaceChildren(loadingBlock('Loading overview…'));
  $('overview-trend').replaceChildren(loadingBlock('Loading chart…'));
  $('overview-category-chart').replaceChildren(loadingBlock('Loading chart…'));
  $('overview-messages').replaceChildren();
  $('overview-transactions').replaceChildren();
  try {
    const [overview, messages, transactions, reportRes, trendRes] = await Promise.all([
      api('/v1/overview'),
      api('/v1/messages?limit=5'),
      api('/v1/transactions?limit=5'),
      api('/v1/reports/monthly'),
      api('/v1/reports/trend?months=6'),
    ]);
    if (overview.data.user) {
      state.user = { ...(state.user ?? {}), ...overview.data.user };
      renderAccountButton();
    }
    renderOverview(overview.data, messages.data, transactions.data, reportRes.data, trendRes.data);
  } catch (err) {
    stats.replaceChildren(errorBlock(err, loadOverview));
    $('overview-monthly').replaceChildren();
    $('overview-trend').replaceChildren();
    $('overview-category-chart').replaceChildren();
    $('overview-messages').replaceChildren();
    $('overview-transactions').replaceChildren();
  }
}

function openEditTransaction(transaction) {
  editingTransactionId = transaction.id;
  $('transaction-edit-error').hidden = true;
  $('edit-type').value = transaction.type ?? 'expense';
  $('edit-tags').value = (transaction.tags ?? []).join(', ');
  $('edit-notes').value = transaction.notes ?? '';
  $('edit-merchant').value = transaction.merchant ?? '';
  $('edit-reference').value = transaction.reference ?? '';
  $('edit-amount').value = transaction.amount ?? '';
  $('edit-currency').value = transaction.currency ?? '';
  $('edit-transaction-date').value = transaction.transactionDate ? transaction.transactionDate.slice(0, 10) : '';
  $('edit-category').value = transaction.category ?? '';
  $('edit-account').value = transaction.account ?? '';
  $('edit-card-last4').value = transaction.cardLast4 ?? '';
  $('transaction-edit-dialog').showModal();
  $('edit-merchant').focus();
}

async function submitEditTransaction(event) {
  event.preventDefault();
  const id = editingTransactionId;
  if (!id) return;
  const form = $('transaction-edit-form');
  if (!form.reportValidity()) return;
  const errorBox = $('transaction-edit-error');
  errorBox.hidden = true;
  const optional = (value) => (value.trim() ? value.trim() : null);
  const payload = {
    merchant: optional($('edit-merchant').value),
    reference: optional($('edit-reference').value),
    amount: $('edit-amount').value.trim(),
    currency: $('edit-currency').value.trim().toUpperCase(),
    transactionDate: $('edit-transaction-date').value,
    category: optional($('edit-category').value),
    account: optional($('edit-account').value),
    cardLast4: optional($('edit-card-last4').value),
    type: $('edit-type').value,
    notes: optional($('edit-notes').value),
    tags: $('edit-tags')
      .value.split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
  };
  const submitButton = $('transaction-edit-submit');
  const originalLabel = submitButton.textContent;
  submitButton.disabled = true;
  submitButton.textContent = 'Saving…';
  try {
    const result = await api(`/v1/transactions/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload });
    $('transaction-edit-dialog').close();
    toast('Transaction updated');
    if ($('transaction-dialog').open) await refreshTransactionDetail(id);
    if (state.tab === 'transactions') await loadTransactions();
    else if (state.tab === 'overview') await loadOverview();
    else if (state.tab === 'budgets') await loadBudgets();
    else if (state.tab === 'reports') await loadReports();
    else await loadMessages();
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = originalLabel;
  }
}

async function deleteTransaction(id) {
  if (!window.confirm('Delete this transaction?')) {
    return;
  }
  try {
    await api(`/v1/transactions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast('Transaction deleted');
    if ($('transaction-dialog').open) $('transaction-dialog').close();
    if (state.tab === 'transactions') await loadTransactions();
    else if (state.tab === 'overview') await loadOverview();
    else if (state.tab === 'budgets') await loadBudgets();
    else if (state.tab === 'reports') await loadReports();
    else await loadMessages();
  } catch (err) {
    toast(formatApiError(err), 'error');
  }
}

// ---------------------------------------------------------------------------
// Ingesting SMS
// ---------------------------------------------------------------------------

function setDefaultTimestamp() {
  const input = $('ingest-timestamp');
  if (input.value) return;
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  input.value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

let ingestMapTimer = null;

function updateIngestLocationPreview() {
  const container = $('ingest-map');
  if (!container) return;
  const latitude = parseCoordinateValue($('ingest-latitude').value, -90, 90);
  const longitude = parseCoordinateValue($('ingest-longitude').value, -180, 180);
  if (latitude === null || longitude === null) {
    container.hidden = true;
    container.replaceChildren();
    return;
  }
  const label = $('ingest-location').value.trim();
  const card = renderLocationCard(label, { latitude, longitude });
  if (!card) {
    container.hidden = true;
    container.replaceChildren();
    return;
  }
  container.hidden = false;
  container.replaceChildren(card);
}

function scheduleIngestLocationPreview() {
  clearTimeout(ingestMapTimer);
  ingestMapTimer = setTimeout(updateIngestLocationPreview, 250);
}

function locateForIngest() {
  const button = $('ingest-geolocate');
  const errorBox = $('ingest-error');
  if (!navigator.geolocation) {
    errorBox.textContent = 'Geolocation is not available in this browser.';
    errorBox.hidden = false;
    return;
  }
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = 'Locating…';
  errorBox.hidden = true;
  navigator.geolocation.getCurrentPosition(
    (position) => {
      $('ingest-latitude').value = position.coords.latitude.toFixed(6);
      $('ingest-longitude').value = position.coords.longitude.toFixed(6);
      updateIngestLocationPreview();
      button.disabled = false;
      button.textContent = originalLabel;
    },
    (error) => {
      errorBox.textContent = `Could not get your location: ${error.message || 'permission denied'}. You can enter it manually.`;
      errorBox.hidden = false;
      button.disabled = false;
      button.textContent = originalLabel;
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
  );
}

function openIngestDialog() {
  $('ingest-error').hidden = true;
  setDefaultTimestamp();
  updateIngestLocationPreview();
  $('ingest-dialog').showModal();
  $('ingest-sender').focus();
}

async function submitIngest(event) {
  event.preventDefault();
  const form = $('ingest-form');
  if (!form.reportValidity()) return;

  const errorBox = $('ingest-error');
  errorBox.hidden = true;

  const parsedTime = new Date($('ingest-timestamp').value);
  if (Number.isNaN(parsedTime.getTime())) {
    errorBox.textContent = 'Timestamp is invalid.';
    errorBox.hidden = false;
    return;
  }

  const payload = {
    sender: $('ingest-sender').value.trim(),
    body: $('ingest-body').value,
    timestamp: parsedTime.toISOString(),
  };
  const locationLabel = $('ingest-location').value.trim();
  const latitudeRaw = $('ingest-latitude').value.trim();
  const longitudeRaw = $('ingest-longitude').value.trim();
  if (latitudeRaw || longitudeRaw) {
    const latitude = parseCoordinateValue(latitudeRaw, -90, 90);
    const longitude = parseCoordinateValue(longitudeRaw, -180, 180);
    if (latitude === null || longitude === null) {
      errorBox.textContent = 'Enter both latitude (-90 to 90) and longitude (-180 to 180), or leave both blank.';
      errorBox.hidden = false;
      return;
    }
    payload.location = { latitude, longitude, ...(locationLabel ? { label: locationLabel } : {}) };
  } else if (locationLabel) {
    payload.location = locationLabel;
  }
  const metadata = {};
  const currency = $('ingest-currency').value.trim().toUpperCase();
  if (currency) metadata.currency = currency;
  if (Object.keys(metadata).length > 0) payload.metadata = metadata;
  const idempotencyKey = $('ingest-idempotency').value.trim();
  if (idempotencyKey) payload.idempotencyKey = idempotencyKey;

  const sync = $('ingest-sync').checked;
  const submitButton = $('ingest-submit');
  const originalLabel = submitButton.textContent;
  submitButton.disabled = true;
  submitButton.textContent = sync ? 'Processing…' : 'Submitting…';

  try {
    const result = await api(`/v1/messages${sync ? '?sync=true' : ''}`, { method: 'POST', body: payload });
    const duplicate = result.meta?.duplicate === true;
    $('ingest-dialog').close();
    form.reset();
    updateIngestLocationPreview();
    showTab('messages');
    toast(duplicate ? 'Duplicate found — showing existing message' : sync ? 'Message processed' : 'Message queued for processing');
    await openMessage(result.data.id);
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = originalLabel;
  }
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

function renderAccountButton() {
  const button = $('account-btn');
  if (!button) return;
  button.textContent = state.user ? state.user.displayName || state.user.email : 'Sign in';
  const adminLink = $('nav-admin');
  if (adminLink) adminLink.hidden = state.user?.role !== 'super_admin';
}

function redirectToLogin({ expired = false } = {}) {
  if (location.pathname === '/login' || location.pathname === '/signup') return;
  const current = `${location.pathname}${location.search}${location.hash}`;
  const params = new URLSearchParams({ next: current });
  if (expired) params.set('reason', 'session');
  location.replace(`/login?${params.toString()}`);
}

async function logout() {
  try {
    await api('/v1/auth/logout', { method: 'POST', silentAuth: true });
  } catch {
    // Session may already be gone; still send the user to login.
  }
  state.user = null;
  renderAccountButton();
  location.replace('/login?logged_out=1');
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

function categoryName(slug) {
  if (!slug) return 'Uncategorized';
  return state.categories.find((category) => category.slug === slug)?.name ?? humanize(slug);
}

function fillCategorySelect(select, { includeEmpty = false, emptyLabel = 'Uncategorized' } = {}) {
  if (!select) return;
  const current = select.value;
  const options = [];
  if (includeEmpty) options.push(h('option', { value: '' }, emptyLabel));
  for (const category of state.categories) {
    options.push(h('option', { value: category.slug }, category.name));
  }
  select.replaceChildren(...options);
  if (current && [...select.options].some((option) => option.value === current)) select.value = current;
}

function applyCategorySelects() {
  fillCategorySelect($('transactions-category'), { includeEmpty: true, emptyLabel: 'All categories' });
  fillCategorySelect($('create-category'), { includeEmpty: true });
  fillCategorySelect($('recurring-category'), { includeEmpty: true });
  fillCategorySelect($('budget-category'), { includeEmpty: true, emptyLabel: 'Select category' });
}

async function loadCategories({ page = null, resetPage = false, silent = false, limit = null } = {}) {
  const collection = state.categoriesPage;
  if (limit !== null) {
    collection.limit = limit;
    collection.page = 1;
    collection.totalPages = 1;
    collection.total = null;
  } else if (resetPage) {
    collection.page = 1;
    collection.totalPages = 1;
    collection.total = null;
  } else if (page !== null) {
    collection.page = page;
  }
  collection.loading = true;
  const requestId = ++collection.requestId;
  try {
    const [optionsPayload, pagePayload] = await Promise.all([
      api('/v1/categories?limit=100', { silentAuth: true }),
      api(`/v1/categories?limit=${collection.limit}&page=${collection.page}`, { silentAuth: true }),
    ]);
    if (requestId !== collection.requestId) return;
    state.categories = optionsPayload.data;
    applyCategorySelects();
    collection.items = pagePayload.data;
    collection.page = pagePayload.pagination?.page ?? collection.page;
    collection.totalPages = pagePayload.pagination?.totalPages ?? 1;
    collection.total = pagePayload.pagination?.total ?? null;
    collection.limit = pagePayload.pagination?.limit ?? collection.limit;
    collection.loading = false;
    if (state.tab === 'categories') renderCategories();
  } catch (err) {
    if (requestId !== collection.requestId) return;
    collection.loading = false;
    if (!silent) {
      $('categories-body').replaceChildren(h('tr', {}, h('td', { colspan: '5' }, errorBlock(err, () => loadCategories()))));
      $('categories-count').textContent = '';
      $('categories-pager').hidden = true;
    }
  }
}

function renderCategories() {
  const tbody = $('categories-body');
  const { items } = state.categoriesPage;
  setListCount('categories-count', state.categoriesPage, items.length);
  renderPager(
    'categories-pager',
    state.categoriesPage,
    (page) => loadCategories({ page }),
    (limit) => loadCategories({ limit, resetPage: true }),
  );
  if (items.length === 0) {
    tbody.replaceChildren(emptyRow(5, 'No categories yet', 'Add a category to organize transactions and budgets.'));
    return;
  }
  tbody.replaceChildren(
    ...items.map((category) =>
      h(
        'tr',
        {},
        h('td', {}, h('span', { class: 'cell-main' }, category.name)),
        h('td', { class: 'mono small' }, category.slug),
        h('td', {}, category.isSystem ? pill('system', 'neutral') : pill('custom', 'neutral')),
        h('td', { class: 'nowrap muted small' }, formatShort(category.createdAt)),
        h(
          'td',
          {},
          h(
            'div',
            { class: 'pill-row actions-row' },
            category.isSystem
              ? null
              : h(
                  'button',
                  {
                    class: 'btn btn-sm',
                    type: 'button',
                    on: {
                      click: async () => {
                        const next = window.prompt('Rename category', category.name);
                        if (next === null || !next.trim() || next.trim() === category.name) return;
                        try {
                          await api(`/v1/categories/${encodeURIComponent(category.id)}`, {
                            method: 'PATCH',
                            body: { name: next.trim() },
                          });
                          toast('Category renamed');
                          await loadCategories();
                          if (state.tab === 'categories') renderCategories();
                        } catch (err) {
                          toast(formatApiError(err), 'error');
                        }
                      },
                    },
                  },
                  'Rename',
                ),
            category.isSystem
              ? null
              : h(
                  'button',
                  {
                    class: 'btn btn-sm btn-danger',
                    type: 'button',
                    on: {
                      click: async () => {
                        if (!window.confirm(`Delete "${category.name}"? Transactions will be uncategorized and its budgets removed.`)) return;
                        try {
                          await api(`/v1/categories/${encodeURIComponent(category.id)}`, { method: 'DELETE' });
                          toast('Category deleted');
                          await loadCategories();
                          if (state.tab === 'categories') renderCategories();
                        } catch (err) {
                          toast(formatApiError(err), 'error');
                        }
                      },
                    },
                  },
                  'Delete',
                ),
          ),
        ),
      ),
    ),
  );
}

function openCategoryDialog() {
  $('category-error').hidden = true;
  $('category-form').reset();
  $('category-dialog').showModal();
  $('category-name').focus();
}

async function submitCategory(event) {
  event.preventDefault();
  const form = $('category-form');
  if (!form.reportValidity()) return;
  const errorBox = $('category-error');
  errorBox.hidden = true;
  try {
    await api('/v1/categories', { method: 'POST', body: { name: $('category-name').value.trim() } });
    $('category-dialog').close();
    toast('Category created');
    await loadCategories({ resetPage: true });
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  }
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

function currentMonthKey() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function ensureMonthInput(id) {
  const input = $(id);
  if (!input.value) input.value = currentMonthKey();
  return input.value;
}

function alertMessage(alert, currency) {
  if (!currency || alert.spentMinor == null || alert.amountMinor == null) return alert.message;
  const name = alert.categoryName ?? categoryName(alert.categorySlug);
  if (alert.status === 'exceeded') {
    return `${name} is over budget (${alert.percentUsed}%): ${formatMoney(alert.spentMinor, currency)} spent of ${formatMoney(alert.amountMinor, currency)}`;
  }
  return `${name} is at ${alert.percentUsed}% of its ${formatMoney(alert.amountMinor, currency)} budget`;
}

function renderAlerts(container, alerts, currency) {
  if (!alerts || alerts.length === 0) {
    container.replaceChildren();
    return;
  }
  container.replaceChildren(
    ...alerts.map((alert) =>
      h(
        'div',
        { class: `alert-item${alert.status === 'exceeded' ? ' alert-exceeded' : ''}` },
        h('span', {}, alertMessage(alert, currency)),
        pill(alert.status, alert.status === 'exceeded' ? 'danger' : 'warning'),
      ),
    ),
  );
}

function summaryCards(entries) {
  return entries.map(([label, value, sub]) =>
    h(
      'div',
      { class: 'monthly-card' },
      h('span', { class: 'label' }, label),
      h('span', { class: 'value' }, value),
      sub ? h('span', { class: 'small muted' }, sub) : null,
    ),
  );
}

async function loadBudgets({ page = null, resetPage = false, silent = false, limit = null } = {}) {
  const month = ensureMonthInput('budgets-month');
  const collection = state.budgets;
  if (limit !== null) {
    collection.limit = limit;
    collection.page = 1;
    collection.totalPages = 1;
    collection.total = null;
  } else if (resetPage) {
    collection.page = 1;
    collection.totalPages = 1;
    collection.total = null;
  } else if (page !== null) {
    collection.page = page;
  }
  collection.month = month;
  collection.loading = true;
  const requestId = ++collection.requestId;
  const tbody = $('budgets-body');
  if (!silent) {
    collection.items = [];
    tbody.replaceChildren(loadingRow(7, 'Loading budgets…'));
    renderPager(
      'budgets-pager',
      collection,
      (nextPage) => loadBudgets({ page: nextPage }),
      (limit) => loadBudgets({ limit, resetPage: true }),
    );
  }
  try {
    const payload = await api(
      `/v1/budgets?month=${encodeURIComponent(month)}&limit=${collection.limit}&page=${collection.page}`,
    );
    if (requestId !== collection.requestId) return;
    collection.items = payload.data;
    collection.meta = payload.meta;
    collection.page = payload.pagination?.page ?? collection.page;
    collection.totalPages = payload.pagination?.totalPages ?? 1;
    collection.total = payload.pagination?.total ?? null;
    collection.limit = payload.pagination?.limit ?? collection.limit;
    collection.loading = false;
    renderBudgets();
  } catch (err) {
    if (requestId !== collection.requestId) return;
    collection.loading = false;
    tbody.replaceChildren(h('tr', {}, h('td', { colspan: '7' }, errorBlock(err, loadBudgets))));
    $('budgets-summary').replaceChildren();
    $('budgets-alerts').replaceChildren();
    $('budgets-count').textContent = '';
    $('budgets-pager').hidden = true;
  }
}

function renderBudgets() {
  const { month, items, meta } = state.budgets;
  const base = meta?.baseCurrency ?? state.user?.baseCurrency ?? '';
  $('budgets-summary').replaceChildren(
    ...summaryCards([
      ['Total budget', formatMoney(meta?.totalBudgetMinor ?? 0, base), formatMonthLong(month)],
      ['Spent against budgets', formatMoney(meta?.totalSpentMinor ?? 0, base), null],
      ['Remaining', formatMoney(meta?.totalRemainingMinor ?? 0, base), null],
      ['Alerts', String(meta?.alerts?.length ?? 0), meta?.alerts?.length ? 'At or over threshold' : 'All budgets on track'],
    ]),
  );
  renderAlerts($('budgets-alerts'), meta?.alerts ?? [], base);
  const tbody = $('budgets-body');
  setListCount('budgets-count', state.budgets, items.length);
  renderPager(
    'budgets-pager',
    state.budgets,
    (page) => loadBudgets({ page }),
    (limit) => loadBudgets({ limit, resetPage: true }),
  );
  if (items.length === 0) {
    tbody.replaceChildren(emptyRow(7, 'No budgets for this month', 'Use “Add budget” to set a recurring monthly category limit.'));
    return;
  }
  tbody.replaceChildren(
    ...items.map((budget) => {
      const width = Math.min(100, Math.max(0, budget.percentUsed));
      return h(
        'tr',
        {},
        h(
          'td',
          {},
          h('div', { class: 'cell-main' }, budget.categoryName ?? categoryName(budget.categorySlug)),
          budget.isOverride ? h('div', { class: 'cell-sub' }, 'month override') : null,
        ),
        h(
          'td',
          { class: 'num' },
          h('div', {}, formatMoney(budget.amountMinor, base)),
          h('div', { class: 'cell-sub' }, `alert @ ${budget.alertThresholdPct}%`),
        ),
        h('td', { class: 'num' }, formatMoney(budget.spentMinor, base)),
        h('td', { class: 'num' }, formatMoney(budget.remainingMinor, base)),
        h(
          'td',
          {},
          h(
            'div',
            { class: 'budget-cell' },
            h(
              'div',
              { class: 'budget-progress', title: `${budget.percentUsed}% used` },
              h('span', { class: budget.status, style: { width: `${width}%` } }),
            ),
            h('span', { class: 'small muted' }, `${budget.percentUsed}% used`),
          ),
        ),
        h('td', {}, pill(budget.status, budget.status === 'exceeded' ? 'danger' : budget.status === 'warning' ? 'warning' : 'success')),
        h(
          'td',
          {},
          h(
            'div',
            { class: 'pill-row actions-row' },
            h('button', { class: 'btn btn-sm', type: 'button', on: { click: () => openBudgetDialog(budget) } }, 'Edit'),
            h(
              'button',
              {
                class: 'btn btn-sm',
                type: 'button',
                on: {
                  click: async () => {
                    const answer = window.prompt(`Limit for ${formatMonthLong(month)} (leave blank to remove override)`, budget.amount);
                    if (answer === null) return;
                    try {
                      if (!answer.trim()) {
                        await api(`/v1/budgets/${encodeURIComponent(budget.id)}/overrides/${encodeURIComponent(month)}`, {
                          method: 'DELETE',
                        });
                        toast('Override removed');
                      } else {
                        await api(`/v1/budgets/${encodeURIComponent(budget.id)}/overrides/${encodeURIComponent(month)}`, {
                          method: 'PUT',
                          body: { amount: answer.trim() },
                        });
                        toast('Monthly override saved');
                      }
                      await loadBudgets();
                    } catch (err) {
                      toast(formatApiError(err), 'error');
                    }
                  },
                },
              },
              'Override',
            ),
            h(
              'button',
              {
                class: 'btn btn-sm btn-danger',
                type: 'button',
                on: {
                  click: async () => {
                    if (!window.confirm(`Delete budget for ${budget.categoryName ?? budget.categorySlug}?`)) return;
                    try {
                      await api(`/v1/budgets/${encodeURIComponent(budget.id)}`, { method: 'DELETE' });
                      toast('Budget deleted');
                      await loadBudgets();
                    } catch (err) {
                      toast(formatApiError(err), 'error');
                    }
                  },
                },
              },
              'Delete',
            ),
          ),
        ),
      );
    }),
  );
}

function openBudgetDialog(budget = null) {
  editingBudgetId = budget?.id ?? null;
  $('budget-error').hidden = true;
  $('budget-form').reset();
  $('budget-title').textContent = budget ? 'Edit budget' : 'Add monthly budget';
  fillCategorySelect($('budget-category'), { includeEmpty: true, emptyLabel: 'Select category' });
  if (budget) {
    $('budget-category').value = budget.categorySlug;
    $('budget-amount').value = budget.amount;
    $('budget-threshold').value = budget.alertThresholdPct;
  }
  $('budget-dialog').showModal();
  $('budget-amount').focus();
}

async function submitBudget(event) {
  event.preventDefault();
  const form = $('budget-form');
  if (!form.reportValidity()) return;
  const errorBox = $('budget-error');
  errorBox.hidden = true;
  const payload = {
    category: $('budget-category').value,
    amount: $('budget-amount').value.trim(),
    alertThresholdPct: Number($('budget-threshold').value),
  };
  try {
    if (editingBudgetId) {
      await api(`/v1/budgets/${encodeURIComponent(editingBudgetId)}`, { method: 'PATCH', body: payload });
      toast('Budget updated');
    } else {
      await api('/v1/budgets', { method: 'POST', body: payload });
      toast('Budget created');
    }
    $('budget-dialog').close();
    await loadBudgets();
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  }
}

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------

function svgEl(tag, attrs = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    el.setAttribute(key, String(value));
  }
  appendChildren(el, children);
  return el;
}

function currencyFractionDigits(currency) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

function formatNumberMinor(minor, currency) {
  const digits = currencyFractionDigits(currency);
  const major = minor / 10 ** digits;
  try {
    return new Intl.NumberFormat(undefined, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(major);
  } catch {
    const [whole, fraction] = major.toFixed(digits).split('.');
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return fraction ? `${grouped}.${fraction}` : grouped;
  }
}

function formatMoney(minor, currency, { compact = false } = {}) {
  const major = minor / 10 ** currencyFractionDigits(currency);
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      notation: compact ? 'compact' : 'standard',
      maximumFractionDigits: compact ? 1 : 2,
    }).format(major);
  } catch {
    return compact ? `${major.toFixed(0)} ${currency}` : `${formatNumberMinor(minor, currency)} ${currency}`;
  }
}

function chartEmpty(message) {
  return h('div', { class: 'chart-empty muted small' }, message);
}

function chartMonthLabel(month) {
  return formatMonthLong(month);
}

function niceCeil(value) {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

function renderTrendChart(container, trend, currency, { showBudget = false } = {}) {
  if (!Array.isArray(trend) || trend.length === 0) {
    container.replaceChildren(chartEmpty('No trend data yet.'));
    return;
  }
  const maxBudget = showBudget
    ? Math.max(0, ...trend.map((point) => Math.max(0, point.budgetMinor ?? 0)))
    : 0;
  const maxRaw = Math.max(1, ...trend.map((point) => Math.abs(point.spendingMinor)), maxBudget);
  if (maxRaw <= 1 && trend.every((point) => point.spendingMinor === 0) && maxBudget === 0) {
    container.replaceChildren(chartEmpty('No accepted spending in this period.'));
    return;
  }

  const availableWidth = Math.max(280, (container.clientWidth || 640) - 32);
  const width = Math.min(showBudget ? 880 : 640, availableWidth);
  const compact = width < 480;
  const height = showBudget ? (compact ? 230 : 280) : compact ? 220 : 250;
  const left = compact ? 54 : 64;
  const right = 14;
  const top = 18;
  const bottom = 38;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const maxValue = niceCeil(maxRaw);
  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'chart-svg',
    role: 'img',
    'aria-label': `Monthly spending${showBudget ? ' versus budget' : ''} over ${trend.length} months in ${currency}`,
  });

  for (let tick = 0; tick <= 4; tick++) {
    const value = (maxValue * tick) / 4;
    const y = top + plotHeight * (1 - tick / 4);
    svg.append(
      svgEl('line', { x1: left, x2: width - right, y1: y, y2: y, class: 'chart-grid-line' }),
      svgEl(
        'text',
        { x: left - 9, y: y + 3, class: 'chart-axis-label', 'text-anchor': 'end' },
        formatMoney(value, currency, { compact: true }),
      ),
    );
  }

  const groupWidth = plotWidth / trend.length;
  const barWidth = Math.min(30, Math.max(8, groupWidth * 0.45));
  const showAllLabels = trend.length <= (compact ? 4 : 6);
  const labelIndices = new Set();
  if (showAllLabels) {
    for (let index = 0; index < trend.length; index += 1) labelIndices.add(index);
  } else {
    for (let index = 0; index < trend.length; index += 2) labelIndices.add(index);
    labelIndices.add(trend.length - 1);
    if (trend.length % 2 === 0) labelIndices.delete(trend.length - 2);
  }
  trend.forEach((point, index) => {
    const center = left + groupWidth * (index + 0.5);
    const label = chartMonthLabel(point.month);
    const value = point.spendingMinor;
    const magnitude = Math.abs(value);
    const barHeight = magnitude > 0 ? Math.max(2, (magnitude / maxValue) * plotHeight) : 0;
    if (barHeight > 0) {
      svg.append(
        svgEl(
          'rect',
          {
            x: center - barWidth / 2,
            y: top + plotHeight - barHeight,
            width: barWidth,
            height: barHeight,
            rx: 3,
            class: 'chart-bar',
          },
          svgEl('title', {}, `${label} · Spending: ${formatMoney(value, currency)}`),
        ),
      );
    }
    if (labelIndices.has(index)) {
      svg.append(
        svgEl(
          'text',
          { x: center, y: top + plotHeight + 22, class: 'chart-axis-label', 'text-anchor': 'middle' },
          label,
        ),
      );
    }
  });

  if (showBudget && maxBudget > 0) {
    const points = trend.map((point, index) => {
      const center = left + groupWidth * (index + 0.5);
      const value = Math.max(0, point.budgetMinor ?? 0);
      return { x: center, y: top + plotHeight * (1 - value / maxValue), value };
    });
    svg.append(
      svgEl('polyline', {
        points: points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' '),
        class: 'chart-budget-line',
      }),
    );
    points.forEach((point, index) => {
      if (point.value <= 0) return;
      svg.append(
        svgEl(
          'circle',
          { cx: point.x, cy: point.y, r: 3, class: 'chart-budget-dot' },
          svgEl(
            'title',
            {},
            `${chartMonthLabel(trend[index].month)} · Budget: ${formatMoney(point.value, currency)}`,
          ),
        ),
      );
    });
  }

  svg.append(
    svgEl('line', {
      x1: left,
      x2: width - right,
      y1: top + plotHeight,
      y2: top + plotHeight,
      class: 'chart-axis-line',
    }),
  );
  container.replaceChildren(svg);
}

function renderCategoryBars(container, report) {
  const currency = report?.baseCurrency ?? 'INR';
  const categories = (report?.byCategory ?? [])
    .filter((item) => item.spendingMinor > 0)
    .sort((a, b) => b.spendingMinor - a.spendingMinor);
  if (categories.length === 0) {
    container.replaceChildren(chartEmpty('No spending this month.'));
    return;
  }

  const slices = categories.slice(0, 5).map((item) => ({
    name: item.categoryName || 'Uncategorized',
    minor: item.spendingMinor,
  }));
  const otherMinor = categories.slice(5).reduce((sum, item) => sum + item.spendingMinor, 0);
  if (otherMinor > 0) slices.push({ name: 'Other', minor: otherMinor });
  const total = slices.reduce((sum, item) => sum + item.minor, 0);
  if (total <= 0) {
    container.replaceChildren(chartEmpty('No spending this month.'));
    return;
  }

  const width = 420;
  const rowHeight = 42;
  const height = slices.length * rowHeight;
  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'chart-svg',
    role: 'img',
    'aria-label': `Spending by category in ${currency}`,
  });

  slices.forEach((slice, index) => {
    const percent = Math.round((slice.minor / total) * 100);
    const barWidth = Math.max(4, (slice.minor / total) * width);
    const y = index * rowHeight;
    const label = slice.name.length > 22 ? `${slice.name.slice(0, 21)}…` : slice.name;
    svg.append(
      svgEl(
        'g',
        { class: 'category-bar-row' },
        svgEl('title', {}, `${slice.name}: ${formatMoney(slice.minor, currency)} (${percent}%)`),
        svgEl('text', { x: 0, y: y + 12, class: 'category-bar-name' }, label),
        svgEl(
          'text',
          { x: width, y: y + 12, class: 'category-bar-value', 'text-anchor': 'end' },
          `${formatMoney(slice.minor, currency)} · ${percent}%`,
        ),
        svgEl('rect', { x: 0, y: y + 20, width, height: 6, rx: 3, class: 'category-bar-track' }),
        svgEl('rect', { x: 0, y: y + 20, width: barWidth, height: 6, rx: 3, class: 'category-bar-fill' }),
      ),
    );
  });

  container.replaceChildren(svg);
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

function formatMonthLong(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
  } catch {
    return month;
  }
}

function formatMonthSelect(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
  } catch {
    return month;
  }
}

function clientPercentChange(current, previous) {
  if (previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

function reportEmpty(title, hint) {
  return h(
    'div',
    { class: 'report-empty' },
    h('div', { class: 'empty-title' }, title),
    h('div', { class: 'muted small' }, hint),
  );
}

function reportDelta(changePct, previousMonth, nullLabel = 'No prior comparison') {
  if (changePct === null || changePct === undefined) {
    return h('span', { class: 'report-delta delta-flat' }, nullLabel);
  }
  const previousLabel = formatMonthLong(previousMonth);
  if (changePct === 0) {
    return h(
      'span',
      { class: 'report-delta delta-flat', title: `Compared with ${previousLabel}` },
      `No change vs ${previousLabel}`,
    );
  }
  const up = changePct > 0;
  return h(
    'span',
    { class: `report-delta ${up ? 'delta-up' : 'delta-down'}`, title: `Compared with ${previousLabel}` },
    `${up ? '↑' : '↓'} ${Math.abs(changePct)}% vs ${previousLabel}`,
  );
}

function reportRow({ name, amount, progressPct, progressClass = '', metaLeft, metaRight = null }) {
  const width = Math.min(100, Math.max(0, progressPct));
  return h(
    'div',
    { class: 'report-row' },
    h(
      'div',
      { class: 'report-row-head' },
      h('span', { class: 'report-row-name' }, name),
      h('span', { class: 'report-row-amount' }, amount),
    ),
    h(
      'div',
      { class: 'report-progress' },
      h('span', { class: progressClass, style: { width: `${width}%` } }),
    ),
    h('div', { class: 'report-row-meta' }, h('span', {}, metaLeft), metaRight),
  );
}

function renderReportStats(container, report) {
  const summary = report.summary;
  const base = report.baseCurrency;
  const budgetWidth = Math.min(100, Math.max(0, summary.budgetPercentUsed));
  const budgetClass =
    summary.budgetPercentUsed > 100
      ? 'exceeded'
      : summary.budgetPercentUsed >= 80
        ? 'warning'
        : '';
  container.replaceChildren(
    h(
      'div',
      { class: 'report-stat' },
      h('span', { class: 'label' }, 'Total spent'),
      h('span', { class: 'value' }, formatMoney(summary.spendingMinor, base)),
      reportDelta(
        summary.changePct,
        report.previousMonth,
        summary.previousSpendingMinor === 0 ? 'No prior-month spending' : 'No prior comparison',
      ),
    ),
    h(
      'div',
      { class: 'report-stat' },
      h('span', { class: 'label' }, 'Average per day'),
      h('span', { class: 'value' }, formatMoney(summary.averagePerDayMinor, base)),
      h(
        'span',
        { class: 'small muted' },
        report.elapsedDays > 0
          ? `${report.elapsedDays} day${report.elapsedDays === 1 ? '' : 's'} elapsed`
          : 'Future month',
      ),
    ),
    h(
      'div',
      { class: 'report-stat' },
      h('span', { class: 'label' }, 'Budget used'),
      h(
        'span',
        { class: 'value' },
        summary.budgetCount > 0 ? `${summary.budgetPercentUsed}%` : '—',
      ),
      summary.budgetCount > 0
        ? h(
            'div',
            { class: 'report-stat-detail' },
            h(
              'div',
              { class: 'report-progress' },
              h('span', { class: budgetClass, style: { width: `${budgetWidth}%` } }),
            ),
            h(
              'span',
              { class: 'small muted' },
              `${formatMoney(summary.budgetRemainingMinor, base)} remaining of ${formatMoney(summary.budgetMinor, base)}`,
            ),
          )
        : h('span', { class: 'small muted' }, 'No budgets set for this month'),
    ),
    h(
      'div',
      { class: 'report-stat' },
      h('span', { class: 'label' }, 'Transactions'),
      h('span', { class: 'value' }, String(summary.transactionCount)),
      h(
        'span',
        { class: 'small muted' },
        summary.largestCategory
          ? `${formatMoney(summary.averageTransactionMinor, base)} avg · top: ${summary.largestCategory.categoryName}`
          : `${formatMoney(summary.averageTransactionMinor, base)} average`,
      ),
    ),
  );
}

function renderReportBudgets(container, report) {
  const base = report.baseCurrency;
  const rows = [...report.budgets]
    .sort(
      (a, b) =>
        (BUDGET_STATUS_PRIORITY[b.status] ?? 0) - (BUDGET_STATUS_PRIORITY[a.status] ?? 0) ||
        b.percentUsed - a.percentUsed,
    )
    .map((budget) => {
      const over = budget.remainingMinor < 0;
      const remainingText = over
        ? `${formatMoney(Math.abs(budget.remainingMinor), base)} over`
        : `${formatMoney(budget.remainingMinor, base)} left`;
      return reportRow({
        name: budget.categoryName ?? budget.categorySlug,
        amount: h(
          'span',
          {},
          formatMoney(budget.spentMinor, base),
          h('span', { class: 'muted' }, ` / ${formatMoney(budget.amountMinor, base)}`),
        ),
        progressPct: budget.percentUsed,
        progressClass: budget.status,
        metaLeft: `${budget.percentUsed}% used · ${remainingText}`,
        metaRight: pill(
          BUDGET_STATUS_LABELS[budget.status] ?? budget.status,
          BUDGET_STATUS_TONES[budget.status] ?? 'neutral',
        ),
      });
    });
  const unbudgeted =
    report.summary.unbudgetedCount > 0 || report.summary.unbudgetedMinor !== 0
      ? h(
          'div',
          { class: 'report-unbudgeted' },
          h('span', { class: 'report-row-name' }, 'Unbudgeted spending'),
          h(
            'span',
            { class: 'report-row-amount' },
            `${formatMoney(report.summary.unbudgetedMinor, base)} · ${report.summary.unbudgetedCount} txn${report.summary.unbudgetedCount === 1 ? '' : 's'}`,
          ),
        )
      : null;
  if (rows.length === 0) {
    container.replaceChildren(
      reportEmpty('No budgets set for this month', 'Add monthly category limits in Budgets to compare limits with actual spending.'),
      ...(unbudgeted ? [unbudgeted] : []),
    );
    return;
  }
  container.replaceChildren(...rows, ...(unbudgeted ? [unbudgeted] : []));
}

function renderReportCategories(container, report) {
  const base = report.baseCurrency;
  const positive = report.byCategory.filter((item) => item.spendingMinor > 0);
  if (positive.length === 0) {
    container.replaceChildren(reportEmpty('No spending this month', 'Accepted expenses will appear here.'));
    return;
  }
  const totalPositive = positive.reduce((sum, item) => sum + item.spendingMinor, 0);
  const rows = positive.slice(0, 7).map((item) =>
    reportRow({
      name: item.categoryName || 'Uncategorized',
      amount: h(
        'span',
        {},
        formatMoney(item.spendingMinor, base),
        h('span', { class: 'muted' }, ` · ${item.sharePct}%`),
      ),
      progressPct: item.sharePct,
      metaLeft: `${item.count} txn${item.count === 1 ? '' : 's'} · avg ${formatMoney(item.averageMinor, base)}`,
      metaRight: reportDelta(
        item.changePct,
        report.previousMonth,
        item.previousSpendingMinor === 0 ? 'New this month' : 'No prior comparison',
      ),
    }),
  );
  const rest = positive.slice(7);
  if (rest.length > 0) {
    const restSpending = rest.reduce((sum, item) => sum + item.spendingMinor, 0);
    const restPrevious = rest.reduce((sum, item) => sum + item.previousSpendingMinor, 0);
    const restCount = rest.reduce((sum, item) => sum + item.count, 0);
    const sharePct = totalPositive > 0 ? Math.round((restSpending / totalPositive) * 1000) / 10 : 0;
    rows.push(
      reportRow({
        name: `Other (${rest.length})`,
        amount: h(
          'span',
          {},
          formatMoney(restSpending, base),
          h('span', { class: 'muted' }, ` · ${sharePct}%`),
        ),
        progressPct: sharePct,
        metaLeft: `${restCount} txn${restCount === 1 ? '' : 's'}`,
        metaRight: reportDelta(
          clientPercentChange(restSpending, restPrevious),
          report.previousMonth,
          'New this month',
        ),
      }),
    );
  }
  container.replaceChildren(...rows);
}

function renderReportMerchants(container, report) {
  const base = report.baseCurrency;
  const merchants = report.merchants.filter((merchant) => merchant.spendingMinor > 0).slice(0, 6);
  if (merchants.length === 0) {
    container.replaceChildren(reportEmpty('No merchants yet', 'Merchant totals appear from accepted expenses.'));
    return;
  }
  container.replaceChildren(
    ...merchants.map((merchant) =>
      reportRow({
        name: merchant.merchant,
        amount: h(
          'span',
          {},
          formatMoney(merchant.spendingMinor, base),
          h('span', { class: 'muted' }, ` · ${merchant.sharePct}%`),
        ),
        progressPct: merchant.sharePct,
        metaLeft: `${merchant.count} txn${merchant.count === 1 ? '' : 's'}`,
      }),
    ),
  );
}

function renderReportDaily(container, report) {
  const base = report.baseCurrency;
  const maxDay = Math.max(0, ...report.daily.map((day) => day.spendingMinor));
  if (maxDay <= 0) {
    container.replaceChildren(
      reportEmpty('No spending this month', 'Daily spending will appear as the month fills in.'),
    );
    return;
  }
  const [year, monthNumber] = report.month.split('-').map(Number);
  const firstWeekday = (new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay() + 6) % 7;
  const children = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((weekday) =>
    h('div', { class: 'calendar-weekday' }, weekday),
  );
  for (let index = 0; index < firstWeekday; index += 1) {
    children.push(h('div', { class: 'calendar-day calendar-day-empty', 'aria-hidden': 'true' }));
  }
  for (const day of report.daily) {
    const spend = day.spendingMinor;
    const intensity =
      spend > 0 ? Math.min(4, Math.max(1, Math.ceil((spend / maxDay) * 4))) : 0;
    const dayNumber = Number(day.date.slice(-2));
    const label = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${day.date}T00:00:00Z`));
    const ariaLabel = `${label}: ${formatMoney(spend, base)}${day.count ? `, ${day.count} transaction${day.count === 1 ? '' : 's'}` : ''}`;
    children.push(
      h(
        'div',
        {
          class: `calendar-day heat-${intensity}`,
          title: ariaLabel,
          'aria-label': ariaLabel,
        },
        h('span', { class: 'calendar-day-num' }, String(dayNumber)),
        spend > 0
          ? h('span', { class: 'calendar-day-amount' }, formatMoney(spend, base, { compact: true }))
          : null,
      ),
    );
  }
  container.replaceChildren(h('div', { class: 'spend-calendar' }, ...children));
}

function shiftMonthKey(month, delta) {
  const [year, monthNumber] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, monthNumber - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function selectedReportMonth() {
  return $('reports-month-btn').dataset.month || currentMonthKey();
}

function syncReportMonthControls(month) {
  $('reports-month-btn').dataset.month = month;
  $('reports-month-label').textContent = formatMonthLong(month);
  $('reports-month-btn').setAttribute('aria-label', `Choose report month: ${formatMonthSelect(month)}`);
  $('reports-current-month').disabled = month === currentMonthKey();
}

function renderReportMonthGrid(year, selectedMonth) {
  $('reports-year-label').textContent = String(year);
  const current = currentMonthKey();
  const shortMonth = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
  const cells = [];
  for (let monthNumber = 1; monthNumber <= 12; monthNumber += 1) {
    const key = `${year}-${String(monthNumber).padStart(2, '0')}`;
    const date = new Date(Date.UTC(year, monthNumber - 1, 1));
    const label = shortMonth.format(date);
    const fullLabel = formatMonthSelect(key);
    const hasData = reportAvailableMonths.has(key);
    const classes = ['month-cell'];
    if (key === selectedMonth) classes.push('month-cell-selected');
    if (key === current) classes.push('month-cell-current');
    cells.push(
      h(
        'button',
        {
          class: classes.join(' '),
          type: 'button',
          'aria-label': `${fullLabel}${hasData ? ', has transactions' : ''}`,
          ...(key === selectedMonth ? { 'aria-pressed': 'true' } : {}),
          ...(key === current ? { title: 'Current month' } : {}),
          on: {
            click: () => {
              setReportMonth(key);
              closeReportMonthPicker();
              $('reports-month-btn').focus();
            },
          },
        },
        h('span', { class: 'month-cell-label' }, label),
        hasData ? h('span', { class: 'month-cell-dot', 'aria-hidden': 'true' }) : null,
      ),
    );
  }
  $('reports-month-grid').replaceChildren(...cells);
}

function openReportMonthPicker() {
  const selected = selectedReportMonth();
  reportPickerYear = Number(selected.slice(0, 4));
  renderReportMonthGrid(reportPickerYear, selected);
  $('reports-month-popover').hidden = false;
  $('reports-month-btn').setAttribute('aria-expanded', 'true');
  $('reports-month-grid').querySelector('.month-cell-selected')?.focus();
}

function closeReportMonthPicker() {
  $('reports-month-popover').hidden = true;
  $('reports-month-btn').setAttribute('aria-expanded', 'false');
}

function setReportMonth(month) {
  syncReportMonthControls(month);
  loadReports();
}

async function loadReports() {
  const month = selectedReportMonth();
  syncReportMonthControls(month);
  const months = Number($('reports-range').value) || 6;
  const requestId = ++reportsRequestId;
  $('reports-summary').replaceChildren(loadingBlock('Loading report…'));
  $('reports-alerts').replaceChildren();
  $('reports-trend').replaceChildren(loadingBlock('Loading chart…'));
  $('reports-budgets').replaceChildren(loadingBlock('Loading…'));
  $('reports-category-chart').replaceChildren(loadingBlock('Loading…'));
  $('reports-daily').replaceChildren(loadingBlock('Loading…'));
  $('reports-merchants').replaceChildren(loadingBlock('Loading…'));
  $('reports-trend-subtitle').textContent = '';
  $('reports-budget-meta').textContent = '';
  $('reports-category-meta').textContent = '';
  $('reports-daily-meta').textContent = '';
  $('reports-merchant-meta').textContent = '';
  $('reports-unconverted').textContent = '';
  try {
    const reportRes = await api(
      `/v1/reports/dashboard?month=${encodeURIComponent(month)}&months=${months}`,
    );
    if (requestId !== reportsRequestId) return;
    renderReports(reportRes.data);
  } catch (err) {
    if (requestId !== reportsRequestId) return;
    $('reports-summary').replaceChildren(errorBlock(err, loadReports));
    $('reports-trend').replaceChildren();
    $('reports-budgets').replaceChildren();
    $('reports-category-chart').replaceChildren();
    $('reports-daily').replaceChildren();
    $('reports-merchants').replaceChildren();
  }
}

function renderReports(report) {
  const base = report.baseCurrency;
  reportAvailableMonths = new Set(report.availableMonths ?? []);
  syncReportMonthControls(report.month);
  if (!$('reports-month-popover').hidden && reportPickerYear !== null) {
    renderReportMonthGrid(reportPickerYear, report.month);
  }
  renderReportStats($('reports-summary'), report);
  renderAlerts($('reports-alerts'), report.alerts, base);

  const firstMonth = report.trend[0]?.month;
  const lastMonth = report.trend[report.trend.length - 1]?.month;
  const hasTrendBudget = report.trend.some((point) => (point.budgetMinor ?? 0) > 0);
  $('reports-trend-title').textContent = hasTrendBudget ? 'Spending vs budget' : 'Spending trend';
  $('reports-budget-legend').hidden = !hasTrendBudget;
  $('reports-trend-subtitle').textContent =
    firstMonth && lastMonth && firstMonth !== lastMonth
      ? `${formatMonthLong(firstMonth)} – ${formatMonthLong(lastMonth)} · ${base}`
      : `${formatMonthLong(lastMonth ?? report.month)} · ${base}`;
  renderTrendChart($('reports-trend'), report.trend, base, { showBudget: hasTrendBudget });

  $('reports-budget-meta').textContent =
    report.summary.budgetCount > 0
      ? `${report.summary.budgetCount} budget${report.summary.budgetCount === 1 ? '' : 's'} · ${report.summary.budgetPercentUsed}% used`
      : 'No budgets set';
  renderReportBudgets($('reports-budgets'), report);

  const categoryCount = report.byCategory.filter((item) => item.spendingMinor > 0).length;
  $('reports-category-meta').textContent =
    categoryCount > 0
      ? `${categoryCount} categor${categoryCount === 1 ? 'y' : 'ies'}`
      : '';
  renderReportCategories($('reports-category-chart'), report);

  const activeDays = report.daily.filter((day) => day.spendingMinor > 0).length;
  const peakDay = Math.max(0, ...report.daily.map((day) => day.spendingMinor));
  $('reports-daily-meta').textContent =
    activeDays > 0
      ? `${activeDays} active day${activeDays === 1 ? '' : 's'} · peak ${formatMoney(peakDay, base)}`
      : '';
  renderReportDaily($('reports-daily'), report);

  $('reports-merchant-meta').textContent =
    report.merchantCount > 0
      ? `${report.merchantCount} merchant${report.merchantCount === 1 ? '' : 's'}`
      : '';
  renderReportMerchants($('reports-merchants'), report);

  $('reports-unconverted').textContent =
    report.unconverted.length > 0
      ? `${report.unconverted.length} foreign-currency transaction(s) were excluded from totals because no manual FX rate was found — add rates in Settings.`
      : '';
}

// ---------------------------------------------------------------------------
// Recurring
// ---------------------------------------------------------------------------

async function loadRecurring({ page = null, resetPage = false, silent = false, limit = null } = {}) {
  const collection = state.recurring;
  if (limit !== null) {
    collection.limit = limit;
    collection.page = 1;
    collection.totalPages = 1;
    collection.total = null;
  } else if (resetPage) {
    collection.page = 1;
    collection.totalPages = 1;
    collection.total = null;
  } else if (page !== null) {
    collection.page = page;
  }
  collection.loading = true;
  const requestId = ++collection.requestId;
  const tbody = $('recurring-body');
  if (!silent) {
    collection.items = [];
    tbody.replaceChildren(loadingRow(7, 'Loading recurring templates…'));
  }
  try {
    const payload = await api(`/v1/recurring?limit=${collection.limit}&page=${collection.page}`);
    if (requestId !== collection.requestId) return;
    collection.items = payload.data;
    collection.page = payload.pagination?.page ?? collection.page;
    collection.totalPages = payload.pagination?.totalPages ?? 1;
    collection.total = payload.pagination?.total ?? null;
    collection.limit = payload.pagination?.limit ?? collection.limit;
    collection.loading = false;
    renderRecurring();
  } catch (err) {
    if (requestId !== collection.requestId) return;
    collection.loading = false;
    tbody.replaceChildren(h('tr', {}, h('td', { colspan: '7' }, errorBlock(err, loadRecurring))));
    $('recurring-count').textContent = '';
    $('recurring-pager').hidden = true;
  }
}

function renderRecurring() {
  const tbody = $('recurring-body');
  const { items } = state.recurring;
  setListCount('recurring-count', state.recurring, items.length);
  renderPager(
    'recurring-pager',
    state.recurring,
    (page) => loadRecurring({ page }),
    (limit) => loadRecurring({ limit, resetPage: true }),
  );
  if (items.length === 0) {
    tbody.replaceChildren(emptyRow(7, 'No recurring templates', 'Add a template for rent, subscriptions, or bills.'));
    return;
  }
  tbody.replaceChildren(
    ...items.map((item) =>
      h(
        'tr',
        {},
        h(
          'td',
          {},
          h('div', { class: 'cell-main' }, item.merchant || humanize(item.type)),
          h('div', { class: 'cell-sub' }, humanize(item.type)),
        ),
        h('td', { class: 'num' }, formatMoney(item.amountMinor, item.currency)),
        h('td', {}, item.category ? categoryName(item.category) : h('span', { class: 'muted' }, '—')),
        h('td', {}, humanize(item.frequency)),
        h('td', { class: 'nowrap' }, formatTransactionDate(item.nextRunAt)),
        h('td', {}, item.active ? pill('active', 'success') : pill('paused', 'neutral')),
        h(
          'td',
          {},
          h(
            'div',
            { class: 'pill-row actions-row' },
            item.active
              ? h(
                  'button',
                  {
                    class: 'btn btn-sm',
                    type: 'button',
                    on: {
                      click: async () => {
                        try {
                          await api(`/v1/recurring/${encodeURIComponent(item.id)}/run`, { method: 'POST' });
                          toast('Occurrence created');
                          await loadRecurring();
                        } catch (err) {
                          toast(formatApiError(err), 'error');
                        }
                      },
                    },
                  },
                  'Run now',
                )
              : null,
            h(
              'button',
              {
                class: 'btn btn-sm',
                type: 'button',
                on: {
                  click: async () => {
                    try {
                      await api(`/v1/recurring/${encodeURIComponent(item.id)}`, {
                        method: 'PATCH',
                        body: { active: !item.active },
                      });
                      toast(item.active ? 'Template paused' : 'Template resumed');
                      await loadRecurring();
                    } catch (err) {
                      toast(formatApiError(err), 'error');
                    }
                  },
                },
              },
              item.active ? 'Pause' : 'Resume',
            ),
            h(
              'button',
              {
                class: 'btn btn-sm btn-danger',
                type: 'button',
                on: {
                  click: async () => {
                    if (!window.confirm('Delete this recurring template? Already-created transactions stay.')) return;
                    try {
                      await api(`/v1/recurring/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
                      toast('Recurring template deleted');
                      await loadRecurring();
                    } catch (err) {
                      toast(formatApiError(err), 'error');
                    }
                  },
                },
              },
              'Delete',
            ),
          ),
        ),
      ),
    ),
  );
}

function openRecurringDialog() {
  $('recurring-error').hidden = true;
  $('recurring-form').reset();
  $('recurring-next-date').value = new Date().toISOString().slice(0, 10);
  $('recurring-currency').value = state.user?.baseCurrency ?? 'INR';
  fillCategorySelect($('recurring-category'), { includeEmpty: true });
  $('recurring-dialog').showModal();
  $('recurring-amount').focus();
}

async function submitRecurring(event) {
  event.preventDefault();
  const form = $('recurring-form');
  if (!form.reportValidity()) return;
  const errorBox = $('recurring-error');
  errorBox.hidden = true;
  const payload = {
    type: $('recurring-type').value,
    amount: $('recurring-amount').value.trim(),
    ...($('recurring-currency').value.trim() ? { currency: $('recurring-currency').value.trim().toUpperCase() } : {}),
    frequency: $('recurring-frequency').value,
    nextRunDate: $('recurring-next-date').value,
    merchant: $('recurring-merchant').value.trim() || null,
    category: $('recurring-category').value || null,
    tags: $('recurring-tags')
      .value.split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    notes: $('recurring-notes').value.trim() || null,
  };
  try {
    await api('/v1/recurring', { method: 'POST', body: payload });
    $('recurring-dialog').close();
    toast('Recurring template created');
    await loadRecurring({ resetPage: true });
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  }
}

async function runDueRecurring() {
  try {
    const result = await api('/v1/recurring/run-due', { method: 'POST' });
    toast(`${result.meta?.created ?? 0} occurrence(s) created`);
    await loadRecurring();
  } catch (err) {
    toast(formatApiError(err), 'error');
  }
}

// ---------------------------------------------------------------------------
// Manual transactions
// ---------------------------------------------------------------------------

function openCreateTransaction() {
  $('transaction-create-error').hidden = true;
  $('transaction-create-form').reset();
  fillCategorySelect($('create-category'), { includeEmpty: true });
  $('create-date').value = new Date().toISOString().slice(0, 10);
  $('create-currency').value = state.user?.baseCurrency ?? 'INR';
  $('transaction-create-dialog').showModal();
  $('create-amount').focus();
}

async function submitCreateTransaction(event) {
  event.preventDefault();
  const form = $('transaction-create-form');
  if (!form.reportValidity()) return;
  const errorBox = $('transaction-create-error');
  errorBox.hidden = true;
  const payload = {
    type: $('create-type').value,
    amount: $('create-amount').value.trim(),
    ...($('create-currency').value.trim() ? { currency: $('create-currency').value.trim().toUpperCase() } : {}),
    transactionDate: $('create-date').value,
    merchant: $('create-merchant').value.trim() || null,
    category: $('create-category').value || null,
    tags: $('create-tags')
      .value.split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    account: $('create-account').value.trim() || null,
    notes: $('create-notes').value.trim() || null,
  };
  try {
    await api('/v1/transactions', { method: 'POST', body: payload });
    $('transaction-create-dialog').close();
    toast('Transaction added');
    if (state.tab === 'transactions') await loadTransactions();
    else if (state.tab === 'overview') await loadOverview();
    else showTab('transactions');
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  }
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

function statusTone(status) {
  if (status === 'connected' || status === 'accepted' || status === 'completed') return 'success';
  if (status === 'idle' || status === 'needs_review' || status === 'warning') return 'warning';
  if (status === 'failed' || status === 'rejected' || status === 'exceeded') return 'danger';
  return 'neutral';
}

function renderAgentConnections() {
  const collection = state.agents;
  const tbody = $('agents-connections-body');
  const meta = collection.meta;
  const connected = meta?.connectedTokens ?? collection.items.filter((item) => item.status === 'connected').length;
  const mcpAgents = meta?.mcpTokens ?? collection.items.filter((item) => item.mcpCalls > 0).length;
  $('agents-summary').replaceChildren(
    ...summaryCards([
      ['Connected agents', `${connected} / ${collection.total ?? collection.items.length}`, 'Tokens used in the last 30 days'],
      ['MCP-active agents', String(mcpAgents), 'Tokens with MCP tool calls'],
      ['MCP endpoint', '/mcp', location.host],
    ]),
  );
  $('agents-connections-meta').textContent = collection.total !== null ? `${collection.total} scoped token${collection.total === 1 ? '' : 's'}` : '';
  setListCount('agents-connections-count', collection, collection.items.length);
  renderPager(
    'agents-connections-pager',
    collection,
    (page) => loadAgents({ page }),
    (limit) => loadAgents({ limit }),
  );
  if (collection.items.length === 0) {
    tbody.replaceChildren(emptyRow(8, 'No agents connected yet', 'Use “Create token” to make a scoped credential, then connect an MCP client.'));
    return;
  }
  tbody.replaceChildren(
    ...collection.items.map((agent) =>
      h(
        'tr',
        {},
        h(
          'td',
          {},
          h('div', { class: 'cell-main' }, agent.name),
          h('div', { class: 'cell-sub mono' }, agent.oauthClientName ? `OAuth · ${agent.oauthClientName}` : `${agent.tokenPrefix}…`),
        ),
        h('td', {}, pill(agent.status === 'connected' ? 'connected' : agent.status === 'idle' ? 'idle' : 'ready', statusTone(agent.status))),
        h(
          'td',
          {},
          h(
            'div',
            { class: 'pill-row' },
            ...(agent.scopes ?? []).map((scope) => pill(scope, scope === 'admin' ? 'warning' : scope === 'delete' ? 'danger' : 'neutral')),
          ),
        ),
        h('td', { class: 'nowrap' }, agent.lastUsedAt ? formatShort(agent.lastUsedAt) : 'Never'),
        h('td', { class: 'num' }, String(agent.mcpCalls ?? 0)),
        h('td', { class: 'num' }, String(agent.apiCalls ?? 0)),
        h('td', { class: 'cell-sub mono', style: { overflowWrap: 'anywhere' } }, agent.lastTool || '—'),
        h(
          'td',
          {},
          h(
            'button',
            {
              class: 'btn btn-sm btn-danger',
              type: 'button',
              on: {
                click: async () => {
                  if (!window.confirm(`Revoke token "${agent.name}"?`)) return;
                  try {
                    await api(`/v1/auth/tokens/${encodeURIComponent(agent.id)}`, { method: 'DELETE' });
                    toast('API token revoked');
                    await loadAgents();
                  } catch (err) {
                    toast(formatApiError(err), 'error');
                  }
                },
              },
            },
            'Revoke',
          ),
        ),
      ),
    ),
  );
}

async function loadAgents({ page = null, limit = null, activityPage = null, activityLimit = null } = {}) {
  const collection = state.agents;
  const activity = state.agentActivity;
  if (limit !== null) {
    collection.limit = limit;
    collection.page = 1;
  } else if (page !== null) {
    collection.page = page;
  }
  if (activityLimit !== null) {
    activity.limit = activityLimit;
    activity.page = 1;
  } else if (activityPage !== null) {
    activity.page = activityPage;
  }
  const requestId = ++collection.requestId;
  const activityRequestId = ++activity.requestId;
  try {
    const [res, activityRes] = await Promise.all([
      api(`/v1/agent/connections?limit=${collection.limit}&page=${collection.page}`),
      api(`/v1/agent/activity?limit=${activity.limit}&page=${activity.page}`),
    ]);
    if (requestId !== collection.requestId) return;
    collection.items = res.data;
    collection.meta = res.meta ?? null;
    collection.page = res.pagination?.page ?? collection.page;
    collection.totalPages = res.pagination?.totalPages ?? 1;
    collection.total = res.pagination?.total ?? null;
    collection.limit = res.pagination?.limit ?? collection.limit;
    $('agents-mcp-url').textContent = `${location.origin}/mcp`;
    renderAgentConnections();
    if (activityRequestId === activity.requestId) {
      activity.items = activityRes.data;
      activity.page = activityRes.pagination?.page ?? activity.page;
      activity.totalPages = activityRes.pagination?.totalPages ?? 1;
      activity.total = activityRes.pagination?.total ?? null;
      activity.limit = activityRes.pagination?.limit ?? activity.limit;
      renderAgentActivity();
    }
  } catch (err) {
    if (requestId !== collection.requestId) return;
    toast(formatApiError(err), 'error');
    $('agents-connections-body').replaceChildren(errorBlock(err, () => loadAgents()));
  }
}

let mcpTestRequestId = 0;
function parseMcpHttpBody(text) {
  const dataLines = text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim());
  return JSON.parse(dataLines.length ? dataLines[dataLines.length - 1] : text);
}

async function callMcp(method, params, token) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch('/mcp', {
    method: 'POST',
    credentials: token ? 'omit' : 'same-origin',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpTestRequestId, method, params }),
  });
  const text = await response.text();
  let body;
  try {
    body = parseMcpHttpBody(text);
  } catch {
    body = null;
  }
  if (!response.ok) {
    const message = body?.error?.message || response.statusText || `HTTP ${response.status}`;
    throw new Error(`${response.status}: ${message}`);
  }
  if (body?.error) throw new Error(body.error.message || 'MCP error');
  return body.result;
}

async function testMcpConnection() {
  const button = $('agents-test-mcp-btn');
  const output = $('agents-mcp-output');
  const token = $('agents-test-token').value.trim();
  button.disabled = true;
  output.textContent = 'Testing MCP connection...';
  try {
    const init = await callMcp(
      'initialize',
      { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 'Outlay Agents UI', version: '1.0.0' } },
      token,
    );
    const tools = await callMcp('tools/list', {}, token);
    const resources = await callMcp('resources/list', {}, token);
    const prompts = await callMcp('prompts/list', {}, token);
    const toolNames = (tools?.tools ?? []).map((tool) => tool.name);
    let overviewCall = 'not run';
    if (toolNames.includes('get_overview')) {
      const result = await callMcp('tools/call', { name: 'get_overview', arguments: {} }, token);
      overviewCall = result?.isError ? 'error' : 'ok';
    }
    const summary = {
      ok: true,
      server: init?.serverInfo ?? null,
      protocolVersion: init?.protocolVersion ?? null,
      auth: token ? 'api-token' : 'session-cookie',
      tools: { count: toolNames.length, names: toolNames },
      resources: (resources?.resources ?? []).length,
      prompts: (prompts?.prompts ?? []).length,
      overviewCall,
    };
    output.textContent = JSON.stringify(summary, null, 2);
    toast('MCP connection verified');
    await loadAgents();
  } catch (err) {
    output.textContent = JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2);
    toast(formatApiError(err), 'error');
  } finally {
    button.disabled = false;
  }
}

async function testOAuthDiscovery() {
  const button = $('agents-test-oauth-btn');
  const output = $('agents-oauth-output');
  const statusPill = $('agents-oauth-status');
  button.disabled = true;
  output.textContent = 'Checking OAuth discovery endpoints...';
  try {
    const paths = ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server'];
    const results = [];
    for (const path of paths) {
      const response = await fetch(path, { headers: { accept: 'application/json' }, credentials: 'omit' });
      const text = await response.text();
      const contentType = response.headers.get('content-type') || '';
      let valid = false;
      let parsed = null;
      if (response.status === 200 && contentType.includes('application/json')) {
        try {
          parsed = JSON.parse(text);
          valid = path.includes('protected-resource')
            ? typeof parsed?.resource === 'string' && Array.isArray(parsed?.authorization_servers) && parsed.authorization_servers.length > 0
            : typeof parsed?.issuer === 'string' &&
              typeof parsed?.authorization_endpoint === 'string' &&
              typeof parsed?.token_endpoint === 'string' &&
              typeof parsed?.registration_endpoint === 'string' &&
              Array.isArray(parsed?.code_challenge_methods_supported) &&
              parsed.code_challenge_methods_supported.includes('S256');
        } catch {
          parsed = null;
        }
      }
      results.push({
        path,
        status: response.status,
        contentType,
        valid,
        ...(parsed ? { issuer: parsed.issuer, resource: parsed.resource } : { body: text.slice(0, 160) }),
      });
    }
    const unauth = await fetch('/mcp', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 'Outlay Agents UI', version: '1.0.0' } },
      }),
    });
    const unauthText = await unauth.text();
    const challengeOk = unauth.status === 401 && Boolean(unauth.headers.get('www-authenticate')?.includes('resource_metadata'));
    const discoveryOk = results.every((item) => item.valid) && challengeOk;
    statusPill.textContent = discoveryOk ? 'Configured' : 'Not configured';
    statusPill.className = `pill ${discoveryOk ? 'pill-success' : 'pill-neutral'}`;
    output.textContent = JSON.stringify(
      {
        oauthDiscovery: results,
        unauthenticatedMcp: {
          status: unauth.status,
          wwwAuthenticate: unauth.headers.get('www-authenticate'),
          body: unauthText.slice(0, 240),
          challengeOk,
        },
        oauthConfigured: discoveryOk,
      },
      null,
      2,
    );
    toast(discoveryOk ? 'OAuth discovery available' : 'OAuth discovery is not configured yet');
  } catch (err) {
    output.textContent = `OAuth discovery test failed: ${err instanceof Error ? err.message : String(err)}`;
    toast('OAuth discovery test failed', 'error');
  } finally {
    button.disabled = false;
  }
}

function renderAgentActivity() {
  const tbody = $('agent-activity-body');
  const collection = state.agentActivity;
  setListCount('agent-activity-count', collection, collection.items.length);
  renderPager(
    'agent-activity-pager',
    collection,
    (page) => loadAgents({ activityPage: page }),
    (limit) => loadAgents({ activityLimit: limit }),
  );
  $('agent-activity-meta').textContent = collection.total !== null ? `${collection.total} event${collection.total === 1 ? '' : 's'}` : '';
  if (collection.items.length === 0) {
    tbody.replaceChildren(emptyRow(7, 'No agent activity yet', 'API token writes and MCP tool calls will appear here.'));
    return;
  }
  tbody.replaceChildren(
    ...collection.items.map((entry) => {
      const target = entry.toolName || [entry.method, entry.path].filter(Boolean).join(' ') || '—';
      return h(
        'tr',
        {},
        h('td', { class: 'nowrap' }, formatFull(entry.createdAt)),
        h('td', {}, pill(entry.interface === 'mcp' ? 'MCP' : 'API', entry.interface === 'mcp' ? 'info' : 'neutral')),
        h('td', { class: 'nowrap' }, entry.action),
        h('td', { class: 'mono cell-sub', style: { overflowWrap: 'anywhere' } }, target),
        h('td', {}, entry.tokenName ?? '—'),
        h(
          'td',
          {},
          pill(
            String(entry.status),
            entry.status < 400 ? 'success' : entry.status < 500 ? 'warning' : 'danger',
          ),
          entry.errorCode ? h('div', { class: 'cell-sub' }, entry.errorCode) : null,
        ),
        h('td', { class: 'num nowrap' }, entry.durationMs === null ? '—' : `${entry.durationMs} ms`),
      );
    }),
  );
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

function adminInviteTone(status) {
  if (status === 'active') return 'success';
  if (status === 'expired') return 'warning';
  if (status === 'revoked') return 'danger';
  return 'neutral';
}

function renderAdminSummary() {
  const overview = state.admin.overview;
  const host = $('admin-summary');
  if (!host) return;
  if (!overview) {
    host.replaceChildren();
    return;
  }
  host.replaceChildren(
    ...summaryCards([
      ['Accounts', String(overview.totalUsers), `${overview.activeUsers} active · ${overview.disabledUsers} disabled`],
      ['Super admins', String(overview.superAdmins), 'Accounts that can manage users and invites'],
      ['Active invites', String(overview.activeInvites), 'Usable signup links'],
      ['Signup mode', overview.signupMode === 'invite' ? 'Invite only' : 'Open', 'Changed below'],
    ]),
  );
}

function renderAdminUsers() {
  const collection = state.admin.users;
  const tbody = $('admin-users-body');
  setListCount('admin-users-count', collection, collection.items.length);
  $('admin-users-meta').textContent =
    collection.total !== null ? `${collection.total} account${collection.total === 1 ? '' : 's'}` : '';
  renderPager('admin-users-pager', collection, (page) => loadAdmin({ usersPage: page }), (limit) => loadAdmin({ usersLimit: limit }));
  if (collection.loading) {
    tbody.replaceChildren(loadingRow(7, 'Loading accounts…'));
    return;
  }
  if (collection.items.length === 0) {
    tbody.replaceChildren(emptyRow(7, 'No accounts match these filters', 'Adjust or clear the filters above.'));
    return;
  }
  tbody.replaceChildren(
    ...collection.items.map((user) => {
      const isSelf = user.id === state.user?.id;
      const disabled = user.status === 'disabled';
      const roleLabel = user.role === 'super_admin' ? 'Super admin' : 'User';
      return h(
        'tr',
        {},
        h(
          'td',
          {},
          h('div', { class: 'cell-main' }, user.email),
          h('div', { class: 'cell-sub' }, `${user.displayName ?? 'No display name'} · ${shortId(user.id)}`),
        ),
        h(
          'td',
          {},
          pill(roleLabel, user.role === 'super_admin' ? 'info' : 'neutral'),
          isSelf ? h('div', { class: 'cell-sub' }, 'You') : null,
        ),
        h('td', {}, pill(disabled ? 'disabled' : 'active', disabled ? 'danger' : 'success')),
        h(
          'td',
          {},
          h('div', { class: 'cell-sub' }, `${user.counts.messages} messages · ${user.counts.transactions} transactions`),
          h('div', { class: 'cell-sub' }, `${user.counts.activeTokens} active tokens`),
        ),
        h('td', { class: 'nowrap muted small' }, user.lastSeenAt ? formatShort(user.lastSeenAt) : 'Never'),
        h('td', { class: 'nowrap muted small' }, formatShort(user.createdAt)),
        h(
          'td',
          {},
          h(
            'div',
            { class: 'pill-row' },
            h(
              'button',
              {
                class: `btn btn-sm${disabled ? '' : ' btn-danger'}`,
                type: 'button',
                disabled: isSelf || null,
                title: isSelf ? 'You cannot disable your own account' : null,
                on: { click: () => toggleAdminUserDisabled(user) },
              },
              disabled ? 'Enable' : 'Disable',
            ),
            h(
              'button',
              {
                class: 'btn btn-sm',
                type: 'button',
                disabled: isSelf || null,
                title: isSelf ? 'You cannot change your own role' : null,
                on: { click: () => toggleAdminUserRole(user) },
              },
              user.role === 'super_admin' ? 'Demote' : 'Promote',
            ),
          ),
        ),
      );
    }),
  );
}

function renderAdminInvites() {
  const collection = state.admin.invites;
  const tbody = $('admin-invites-body');
  setListCount('admin-invites-count', collection, collection.items.length);
  $('admin-invites-meta').textContent =
    collection.total !== null ? `${collection.total} invite${collection.total === 1 ? '' : 's'}` : '';
  renderPager(
    'admin-invites-pager',
    collection,
    (page) => loadAdmin({ invitesPage: page }),
    (limit) => loadAdmin({ invitesLimit: limit }),
  );
  if (collection.loading) {
    tbody.replaceChildren(loadingRow(6, 'Loading invites…'));
    return;
  }
  if (collection.items.length === 0) {
    tbody.replaceChildren(emptyRow(6, 'No invite links yet', 'Create an invite link to onboard someone with controlled access.'));
    return;
  }
  tbody.replaceChildren(
    ...collection.items.map((invite) =>
      h(
        'tr',
        {},
        h(
          'td',
          {},
          h('div', { class: 'cell-main' }, invite.label || 'Invite link'),
          h('div', { class: 'cell-sub mono' }, `${invite.tokenPrefix}…`),
        ),
        h('td', {}, invite.email ?? h('span', { class: 'muted' }, 'Any email')),
        h('td', {}, pill(humanize(invite.status), adminInviteTone(invite.status))),
        h('td', { class: 'num nowrap' }, `${invite.uses} / ${invite.maxUses}`),
        h('td', { class: 'nowrap muted small' }, formatShort(invite.expiresAt)),
        h(
          'td',
          {},
          invite.status === 'active'
            ? h(
                'button',
                {
                  class: 'btn btn-sm btn-danger',
                  type: 'button',
                  on: { click: () => revokeAdminInvite(invite) },
                },
                'Revoke',
              )
            : h('span', { class: 'muted' }, '—'),
        ),
      ),
    ),
  );
}

function renderAdminSettings() {
  const mode = state.admin.settings?.signupMode ?? state.admin.overview?.signupMode ?? 'open';
  const select = $('admin-signup-mode');
  if (select) select.value = mode;
  const badge = $('admin-signup-current');
  if (badge) {
    badge.textContent = mode === 'invite' ? 'Invite only' : 'Open signup';
    badge.className = `pill ${mode === 'invite' ? 'pill-warning' : 'pill-success'}`;
  }
}

function renderAdminAudit() {
  const collection = state.admin.audit;
  const tbody = $('admin-audit-body');
  setListCount('admin-audit-count', collection, collection.items.length);
  $('admin-audit-meta').textContent =
    collection.total !== null ? `${collection.total} event${collection.total === 1 ? '' : 's'}` : '';
  renderPager(
    'admin-audit-pager',
    collection,
    (page) => loadAdmin({ auditPage: page }),
    (limit) => loadAdmin({ auditLimit: limit }),
  );
  if (collection.loading) {
    tbody.replaceChildren(loadingRow(4, 'Loading admin activity…'));
    return;
  }
  if (collection.items.length === 0) {
    tbody.replaceChildren(emptyRow(4, 'No admin activity yet', 'Account, invite, and signup actions will appear here.'));
    return;
  }
  tbody.replaceChildren(
    ...collection.items.map((entry) => {
      const target = entry.targetId ? `${entry.targetType ?? 'resource'} · ${shortId(entry.targetId)}` : '—';
      const detailText = Object.keys(entry.detail ?? {}).length ? JSON.stringify(entry.detail) : null;
      return h(
        'tr',
        {},
        h('td', { class: 'nowrap' }, formatFull(entry.createdAt)),
        h('td', {}, entry.actorEmail),
        h('td', { class: 'nowrap' }, h('span', { class: 'mono small' }, entry.action)),
        h(
          'td',
          {},
          h('div', { class: 'cell-sub' }, target),
          detailText ? h('div', { class: 'cell-sub mono' }, detailText.slice(0, 160)) : null,
        ),
      );
    }),
  );
}

function renderAdmin() {
  renderAdminSummary();
  renderAdminUsers();
  renderAdminInvites();
  renderAdminSettings();
  renderAdminAudit();
}

async function loadAdmin({
  usersPage = null,
  usersLimit = null,
  usersReset = false,
  invitesPage = null,
  invitesLimit = null,
  invitesReset = false,
  auditPage = null,
  auditLimit = null,
  auditReset = false,
} = {}) {
  const admin = state.admin;
  if (usersLimit !== null) {
    admin.users.limit = usersLimit;
    admin.users.page = 1;
  } else if (usersReset) {
    admin.users.page = 1;
  } else if (usersPage !== null) {
    admin.users.page = usersPage;
  }
  if (invitesLimit !== null) {
    admin.invites.limit = invitesLimit;
    admin.invites.page = 1;
  } else if (invitesReset) {
    admin.invites.page = 1;
  } else if (invitesPage !== null) {
    admin.invites.page = invitesPage;
  }
  if (auditLimit !== null) {
    admin.audit.limit = auditLimit;
    admin.audit.page = 1;
  } else if (auditReset) {
    admin.audit.page = 1;
  } else if (auditPage !== null) {
    admin.audit.page = auditPage;
  }
  for (const collection of [admin.users, admin.invites, admin.audit]) collection.loading = true;
  renderAdmin();
  try {
    const userParams = new URLSearchParams({
      limit: String(admin.users.limit),
      page: String(admin.users.page),
    });
    const q = $('admin-users-q')?.value.trim() ?? '';
    const status = $('admin-users-status')?.value ?? '';
    const role = $('admin-users-role')?.value ?? '';
    if (q) userParams.set('q', q);
    if (status) userParams.set('status', status);
    if (role) userParams.set('role', role);
    const [overviewRes, settingsRes, usersRes, invitesRes, auditRes] = await Promise.all([
      api('/v1/admin/overview'),
      api('/v1/admin/settings'),
      api(`/v1/admin/users?${userParams.toString()}`),
      api(`/v1/admin/invites?limit=${admin.invites.limit}&page=${admin.invites.page}`),
      api(`/v1/admin/audit?limit=${admin.audit.limit}&page=${admin.audit.page}`),
    ]);
    admin.overview = overviewRes.data;
    admin.settings = settingsRes.data;
    admin.users.items = usersRes.data;
    admin.users.page = usersRes.pagination?.page ?? admin.users.page;
    admin.users.totalPages = usersRes.pagination?.totalPages ?? 1;
    admin.users.total = usersRes.pagination?.total ?? null;
    admin.users.limit = usersRes.pagination?.limit ?? admin.users.limit;
    admin.invites.items = invitesRes.data;
    admin.invites.page = invitesRes.pagination?.page ?? admin.invites.page;
    admin.invites.totalPages = invitesRes.pagination?.totalPages ?? 1;
    admin.invites.total = invitesRes.pagination?.total ?? null;
    admin.invites.limit = invitesRes.pagination?.limit ?? admin.invites.limit;
    admin.audit.items = auditRes.data;
    admin.audit.page = auditRes.pagination?.page ?? admin.audit.page;
    admin.audit.totalPages = auditRes.pagination?.totalPages ?? 1;
    admin.audit.total = auditRes.pagination?.total ?? null;
    admin.audit.limit = auditRes.pagination?.limit ?? admin.audit.limit;
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) {
      state.user = { ...(state.user ?? {}), role: 'user' };
      renderAccountButton();
      toast('Super admin access required', 'error');
      showTab('overview');
      return;
    }
    toast(formatApiError(err), 'error');
  } finally {
    for (const collection of [admin.users, admin.invites, admin.audit]) collection.loading = false;
  }
  renderAdmin();
}

async function toggleAdminUserDisabled(user) {
  const disabling = user.status !== 'disabled';
  const message = disabling
    ? `Disable ${user.email}? This revokes all sessions, API tokens, and OAuth grants immediately.`
    : `Enable ${user.email}? They can sign in again and create new credentials.`;
  if (!window.confirm(message)) return;
  try {
    await api(`/v1/admin/users/${encodeURIComponent(user.id)}`, {
      method: 'PATCH',
      body: { disabled: disabling },
    });
    toast(disabling ? 'Account disabled and credentials revoked' : 'Account enabled');
    await loadAdmin();
  } catch (err) {
    toast(formatApiError(err), 'error');
  }
}

async function toggleAdminUserRole(user) {
  const promoting = user.role !== 'super_admin';
  const message = promoting
    ? `Promote ${user.email} to super admin? They will be able to manage accounts, invites, and signup settings.`
    : `Demote ${user.email} to a regular user? They will lose admin access immediately.`;
  if (!window.confirm(message)) return;
  try {
    await api(`/v1/admin/users/${encodeURIComponent(user.id)}`, {
      method: 'PATCH',
      body: { role: promoting ? 'super_admin' : 'user' },
    });
    toast(promoting ? 'Super admin promoted' : 'Super admin demoted');
    await loadAdmin();
  } catch (err) {
    toast(formatApiError(err), 'error');
  }
}

async function revokeAdminInvite(invite) {
  if (!window.confirm(`Revoke invite "${invite.label || invite.tokenPrefix}"?`)) return;
  try {
    await api(`/v1/admin/invites/${encodeURIComponent(invite.id)}`, { method: 'DELETE' });
    toast('Invite revoked');
    await loadAdmin();
  } catch (err) {
    toast(formatApiError(err), 'error');
  }
}

function openInviteDialog() {
  $('invite-error').hidden = true;
  $('invite-created').hidden = true;
  $('invite-created').textContent = '';
  $('invite-created-actions').hidden = true;
  $('invite-label').value = '';
  $('invite-email').value = '';
  $('invite-max-uses').value = '1';
  $('invite-expires-days').value = '7';
  lastInviteUrl = '';
  $('invite-dialog').showModal();
  $('invite-label').focus();
}

async function submitInvite(event) {
  event.preventDefault();
  const errorBox = $('invite-error');
  errorBox.hidden = true;
  if (!event.currentTarget.reportValidity()) return;
  const label = $('invite-label').value.trim();
  const email = $('invite-email').value.trim();
  const maxUses = Number($('invite-max-uses').value);
  const expiresInDays = Number($('invite-expires-days').value);
  const body = {
    maxUses,
    expiresInDays,
    ...(label ? { label } : {}),
    ...(email ? { email } : {}),
  };
  try {
    const result = await api('/v1/admin/invites', { method: 'POST', body });
    lastInviteUrl = result.data.inviteUrl;
    const box = $('invite-created');
    box.hidden = false;
    box.textContent = `Copy this invite link now — it will not be shown again:\n${lastInviteUrl}`;
    $('invite-created-actions').hidden = false;
    $('invite-label').value = '';
    $('invite-email').value = '';
    $('invite-max-uses').value = '1';
    $('invite-expires-days').value = '7';
    toast('Invite link created');
    await loadAdmin();
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  }
}

async function copyInviteUrl() {
  if (!lastInviteUrl) return;
  try {
    await navigator.clipboard.writeText(lastInviteUrl);
    toast('Invite link copied');
  } catch {
    toast('Could not copy invite link', 'error');
  }
}

async function submitAdminSignupMode(event) {
  event.preventDefault();
  const errorBox = $('admin-signup-error');
  errorBox.hidden = true;
  try {
    const result = await api('/v1/admin/settings', {
      method: 'PATCH',
      body: { signupMode: $('admin-signup-mode').value },
    });
    state.admin.settings = result.data;
    toast(result.data.signupMode === 'invite' ? 'Signup is now invite-only' : 'Signup is now open');
    await loadAdmin();
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function renderFxRates() {
  const tbody = $('fx-body');
  const { items: rates } = state.fxRates;
  setListCount('fx-count', state.fxRates, rates.length);
  renderPager(
    'fx-pager',
    state.fxRates,
    (page) => loadSettings({ fxPage: page }),
    (limit) => loadSettings({ fxLimit: limit }),
  );
  if (rates.length === 0) {
    tbody.replaceChildren(emptyRow(4, 'No FX rates yet', 'Add a rate to include foreign-currency transactions in budgets and reports.'));
    return;
  }
  tbody.replaceChildren(
    ...rates.map((rate) =>
      h(
        'tr',
        {},
        h('td', {}, h('span', { class: 'cell-main mono' }, rate.quoteCurrency)),
        h('td', { class: 'num' }, String(rate.rate)),
        h('td', { class: 'nowrap' }, rate.effectiveDate.slice(0, 10)),
        h(
          'td',
          {},
          h(
            'button',
            {
              class: 'btn btn-sm btn-danger',
              type: 'button',
              on: {
                click: async () => {
                  try {
                    await api(`/v1/fx-rates/${encodeURIComponent(rate.id)}`, { method: 'DELETE' });
                    toast('FX rate deleted');
                    await loadSettings();
                  } catch (err) {
                    toast(formatApiError(err), 'error');
                  }
                },
              },
            },
            'Delete',
          ),
        ),
      ),
    ),
  );
}

function helpCurlExample() {
  return `curl -X POST "${location.origin}/v1/messages?sync=true" \\
  -H "Authorization: Bearer $OUTLAY_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "sender": "BANK",
    "body": "Your card ending 1234 was charged $45.60 at Whole Foods on 2026-12-30.",
    "timestamp": "2026-12-30T18:22:00Z",
    "location": {
      "latitude": 12.9716,
      "longitude": 77.5946,
      "name": "Whole Foods",
      "city": "Bengaluru"
    }
  }'`;
}

function loadHelp() {
  const origin = location.origin;
  $('help-base-url').textContent = origin;
  $('help-mcp-url').textContent = `${origin}/mcp`;
  $('help-curl').textContent = helpCurlExample();
  $('help-shortcut-target').textContent = SHORTCUT_TARGET_ORIGIN;
  const mismatch = origin !== SHORTCUT_TARGET_ORIGIN;
  const warning = $('help-shortcut-origin-warning');
  warning.hidden = !mismatch;
  warning.textContent = mismatch
    ? `This signed shortcut targets ${SHORTCUT_TARGET_ORIGIN}, not ${origin}. Rebuild it for this deployment before using it.`
    : '';
}

async function loadSettings({ fxPage = null, fxReset = false, fxLimit = null } = {}) {
  const fx = state.fxRates;
  if (fxLimit !== null) {
    fx.limit = fxLimit;
    fx.page = 1;
    fx.totalPages = 1;
    fx.total = null;
  } else if (fxReset) {
    fx.page = 1;
    fx.totalPages = 1;
    fx.total = null;
  } else if (fxPage !== null) {
    fx.page = fxPage;
  }
  const fxRequestId = ++fx.requestId;
  try {
    const [meRes, fxRes] = await Promise.all([
      api('/v1/auth/me'),
      api(`/v1/fx-rates?limit=${fx.limit}&page=${fx.page}`),
    ]);
    state.user = meRes.data;
    renderAccountButton();
    $('profile-email').value = state.user.email;
    $('profile-name').value = state.user.displayName ?? '';
    $('profile-currency').value = state.user.baseCurrency;
    $('fx-base').textContent = `Base currency: ${state.user.baseCurrency}`;
    if (!$('fx-date').value) $('fx-date').value = new Date().toISOString().slice(0, 10);
    if (fxRequestId === fx.requestId) {
      fx.items = fxRes.data;
      fx.page = fxRes.pagination?.page ?? fx.page;
      fx.totalPages = fxRes.pagination?.totalPages ?? 1;
      fx.total = fxRes.pagination?.total ?? null;
      fx.limit = fxRes.pagination?.limit ?? fx.limit;
      renderFxRates();
    }
  } catch (err) {
    toast(formatApiError(err), 'error');
  }
}

async function submitProfile(event) {
  event.preventDefault();
  const errorBox = $('profile-error');
  errorBox.hidden = true;
  const payload = {
    displayName: $('profile-name').value.trim() || null,
    baseCurrency: $('profile-currency').value.trim().toUpperCase(),
  };
  try {
    const result = await api('/v1/auth/me', { method: 'PATCH', body: payload });
    state.user = result.data;
    renderAccountButton();
    toast('Profile updated');
    await loadSettings();
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  }
}

async function submitFx(event) {
  event.preventDefault();
  const errorBox = $('fx-error');
  errorBox.hidden = true;
  const currency = $('fx-currency').value.trim().toUpperCase();
  const rate = Number($('fx-rate').value.trim());
  if (!Number.isFinite(rate) || rate <= 0) {
    errorBox.textContent = 'Rate must be a positive number.';
    errorBox.hidden = false;
    return;
  }
  const body = { rate };
  if ($('fx-date').value) body.effectiveDate = $('fx-date').value;
  try {
    await api(`/v1/fx-rates/${encodeURIComponent(currency)}`, { method: 'PUT', body });
    $('fx-currency').value = '';
    $('fx-rate').value = '';
    toast('FX rate saved');
    await loadSettings({ fxReset: true });
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  }
}

async function submitToken(event) {
  event.preventDefault();
  const errorBox = $('token-error');
  errorBox.hidden = true;
  const name = $('token-name').value.trim();
  if (!name) return;
  const scopes = ['read', 'write', 'delete', 'admin'].filter((scope) => $(`token-scope-${scope}`).checked);
  if (scopes.length === 0) {
    errorBox.textContent = 'Select at least one scope.';
    errorBox.hidden = false;
    return;
  }
  try {
    const result = await api('/v1/auth/tokens', { method: 'POST', body: { name, scopes } });
    $('token-name').value = '';
    $('token-scope-read').checked = true;
    $('token-scope-write').checked = true;
    $('token-scope-delete').checked = false;
    $('token-scope-admin').checked = false;
    const box = $('token-created');
    box.hidden = false;
    box.textContent = `Copy this token now — it will not be shown again:\n${result.data.token}`;
    toast('API token created');
    await loadAgents();
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  }
}

async function bootstrap() {
  renderAccountButton();
  await checkHealth();
  try {
    const me = await api('/v1/auth/me', { silentAuth: true });
    state.user = me.data;
    renderAccountButton();
    await loadCategories({ silent: true });
    document.body.classList.remove('auth-checking');
    showTab(tabFromHash());
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      redirectToLogin({ expired: true });
      return;
    }
    document.body.classList.remove('auth-checking');
    showTab(tabFromHash());
  }
}

// ---------------------------------------------------------------------------
// Wiring & init
// ---------------------------------------------------------------------------

function wireEvents() {
  initNavGroups();
  for (const link of document.querySelectorAll('[data-tab]')) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      showTab(link.dataset.tab);
    });
  }
  window.addEventListener('hashchange', () => showTab(tabFromHash()));

  $('command-trigger').addEventListener('click', openCommandPalette);
  $('command-dialog').addEventListener('close', resetCommandPalette);
  $('command-input').addEventListener('input', handleCommandInput);
  $('command-input').addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveCommandSelection(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveCommandSelection(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runCommandItem(commandPalette.visibleItems[commandPalette.selectedIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeCommandPalette();
    }
  });
  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  $('command-shortcut').textContent = isMac ? '⌘K' : 'Ctrl K';
  document.addEventListener('keydown', (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    if (event.key.toLowerCase() !== 'k') return;
    event.preventDefault();
    if ($('command-dialog').open) closeCommandPalette();
    else openCommandPalette();
  });

  $('ingest-btn').addEventListener('click', openIngestDialog);
  $('ingest-form').addEventListener('submit', submitIngest);
  $('ingest-geolocate').addEventListener('click', locateForIngest);
  for (const id of ['ingest-latitude', 'ingest-longitude']) {
    $(id).addEventListener('input', scheduleIngestLocationPreview);
  }
  $('ingest-dialog').addEventListener('close', () => {
    $('ingest-error').hidden = true;
    clearTimeout(ingestMapTimer);
  });

  $('transaction-edit-form').addEventListener('submit', submitEditTransaction);
  $('transaction-edit-dialog').addEventListener('close', () => {
    $('transaction-edit-error').hidden = true;
    editingTransactionId = null;
  });

  $('account-btn').addEventListener('click', () => {
    if (state.user) showTab('settings');
    else redirectToLogin();
  });

  $('transaction-add-btn').addEventListener('click', openCreateTransaction);
  $('transaction-create-form').addEventListener('submit', submitCreateTransaction);
  $('transaction-create-dialog').addEventListener('close', () => {
    $('transaction-create-error').hidden = true;
  });
  $('budget-add-btn').addEventListener('click', () => openBudgetDialog());
  $('budget-form').addEventListener('submit', submitBudget);
  $('budget-dialog').addEventListener('close', () => {
    $('budget-error').hidden = true;
    editingBudgetId = null;
  });
  $('budgets-refresh').addEventListener('click', () => loadBudgets());
  $('budgets-month').addEventListener('change', () => loadBudgets({ resetPage: true }));
  $('categories-refresh').addEventListener('click', () => loadCategories());
  $('category-add-btn').addEventListener('click', openCategoryDialog);
  $('category-form').addEventListener('submit', submitCategory);
  $('category-dialog').addEventListener('close', () => {
    $('category-error').hidden = true;
  });
  $('reports-refresh').addEventListener('click', () => loadReports());
  $('reports-range').addEventListener('change', () => loadReports());
  $('reports-prev-month').addEventListener('click', () =>
    setReportMonth(shiftMonthKey(selectedReportMonth(), -1)),
  );
  $('reports-next-month').addEventListener('click', () =>
    setReportMonth(shiftMonthKey(selectedReportMonth(), 1)),
  );
  $('reports-current-month').addEventListener('click', () => setReportMonth(currentMonthKey()));
  $('reports-month-btn').addEventListener('click', () => {
    if ($('reports-month-popover').hidden) openReportMonthPicker();
    else closeReportMonthPicker();
  });
  $('reports-year-prev').addEventListener('click', () => {
    if (reportPickerYear === null) return;
    reportPickerYear -= 1;
    renderReportMonthGrid(reportPickerYear, selectedReportMonth());
  });
  $('reports-year-next').addEventListener('click', () => {
    if (reportPickerYear === null) return;
    reportPickerYear += 1;
    renderReportMonthGrid(reportPickerYear, selectedReportMonth());
  });
  document.addEventListener('click', (event) => {
    const popover = $('reports-month-popover');
    if (!popover || popover.hidden) return;
    if (popover.contains(event.target) || $('reports-month-btn').contains(event.target)) return;
    closeReportMonthPicker();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const popover = $('reports-month-popover');
    if (!popover || popover.hidden) return;
    closeReportMonthPicker();
    $('reports-month-btn').focus();
  });
  $('recurring-refresh').addEventListener('click', () => loadRecurring());
  $('recurring-add-btn').addEventListener('click', openRecurringDialog);
  $('recurring-run-due').addEventListener('click', runDueRecurring);
  $('recurring-form').addEventListener('submit', submitRecurring);
  $('recurring-dialog').addEventListener('close', () => {
    $('recurring-error').hidden = true;
  });
  $('help-copy-curl').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(helpCurlExample());
      toast('API example copied');
    } catch {
      toast('Could not copy API example', 'error');
    }
  });
  $('help-open-agents').addEventListener('click', () => showTab('agents'));
  $('help-open-agents-2').addEventListener('click', () => showTab('agents'));
  $('agents-refresh').addEventListener('click', () => loadAgents());
  $('agents-create-token-btn').addEventListener('click', () => {
    $('token-error').hidden = true;
    $('token-created').hidden = true;
    $('token-created').textContent = '';
    $('token-name').value = '';
    $('token-scope-read').checked = true;
    $('token-scope-write').checked = true;
    $('token-scope-delete').checked = false;
    $('token-scope-admin').checked = false;
    $('token-dialog').showModal();
    $('token-name').focus();
  });
  $('agents-copy-url').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(`${location.origin}/mcp`);
      toast('MCP URL copied');
    } catch {
      toast('Could not copy URL', 'error');
    }
  });
  $('agents-test-mcp-btn').addEventListener('click', testMcpConnection);
  $('agents-test-oauth-btn').addEventListener('click', testOAuthDiscovery);
  $('profile-form').addEventListener('submit', submitProfile);
  $('fx-form').addEventListener('submit', submitFx);
  $('token-form').addEventListener('submit', submitToken);
  $('logout-btn').addEventListener('click', logout);

  $('admin-refresh').addEventListener('click', () => loadAdmin());
  $('admin-users-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    loadAdmin({ usersReset: true });
  });
  $('admin-users-clear').addEventListener('click', () => {
    $('admin-users-q').value = '';
    $('admin-users-status').value = '';
    $('admin-users-role').value = '';
    loadAdmin({ usersReset: true });
  });
  for (const id of ['admin-users-status', 'admin-users-role']) {
    $(id).addEventListener('change', () => loadAdmin({ usersReset: true }));
  }
  $('admin-invite-create').addEventListener('click', openInviteDialog);
  $('invite-form').addEventListener('submit', submitInvite);
  $('invite-copy').addEventListener('click', copyInviteUrl);
  $('invite-dialog').addEventListener('close', () => {
    $('invite-error').hidden = true;
  });
  $('admin-signup-form').addEventListener('submit', submitAdminSignupMode);

  $('error-dismiss').addEventListener('click', hideError);

  $('overview-refresh').addEventListener('click', () => loadOverview());
  $('overview-messages-all').addEventListener('click', () => showTab('messages'));
  $('overview-transactions-all').addEventListener('click', () => showTab('transactions'));

  $('messages-refresh').addEventListener('click', () => loadMessages());
  for (const id of ['messages-status', 'messages-outcome', 'messages-from', 'messages-to']) {
    $(id).addEventListener('change', () => loadMessages({ resetPage: true }));
  }
  for (const id of ['messages-sender', 'messages-q']) {
    $(id).addEventListener('input', () => {
      clearTimeout(messagesFilterTimer);
      messagesFilterTimer = setTimeout(() => loadMessages({ resetPage: true }), 350);
    });
    $(id).addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        clearTimeout(messagesFilterTimer);
        loadMessages({ resetPage: true });
      }
    });
  }
  $('messages-clear').addEventListener('click', () => {
    for (const id of ['messages-status', 'messages-outcome', 'messages-from', 'messages-to', 'messages-sender', 'messages-q']) {
      $(id).value = '';
    }
    loadMessages({ resetPage: true });
  });

  $('transactions-refresh').addEventListener('click', () => loadTransactions());
  for (const id of [
    'transactions-status',
    'transactions-type',
    'transactions-currency',
    'transactions-from',
    'transactions-to',
    'transactions-category',
    'transactions-source',
  ]) {
    $(id).addEventListener('change', () => loadTransactions({ resetPage: true }));
  }
  $('transactions-q').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') loadTransactions({ resetPage: true });
  });

  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    for (const button of dialog.querySelectorAll('[data-close]')) {
      button.addEventListener('click', () => dialog.close());
    }
  }

  $('message-dialog').addEventListener('close', () => {
    polling.activeMessageId = null;
    polling.detailSeq++;
    clearTimeout(polling.messageTimer);
    polling.messageTimer = null;
    polling.awaitingCompletion = false;
  });
  $('transaction-dialog').addEventListener('close', () => {
    polling.activeTransactionId = null;
    polling.transactionSeq++;
  });

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (document.querySelector('dialog[open]')) return;
    if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      openIngestDialog();
    }
  });
}

wireEvents();
setDefaultTimestamp();
bootstrap();
