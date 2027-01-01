const API_KEY_STORAGE = 'cf-expense.apiKey';

const STATUS_TONES = { pending: 'warning', processing: 'info', completed: 'success', failed: 'danger' };
const OUTCOME_TONES = { accepted: 'success', needs_review: 'warning', rejected: 'danger', not_transaction: 'neutral' };
const TYPE_TONES = {
  expense: 'info',
  income: 'success',
  refund: 'warning',
  transfer: 'neutral',
  fee: 'neutral',
  cash_withdrawal: 'neutral',
  unknown: 'neutral',
};
const RUN_TONES = { running: 'info', completed: 'success', failed: 'danger' };
const FIREFLY_SYNC_TONES = { pending: 'warning', synced: 'success', failed: 'danger', skipped: 'neutral' };
const STAGE_LABELS = { decision: 'Decision', classification: 'Classification', extraction: 'Extraction' };
const REJECTING_FLAGS = { amount_missing: true, amount_unparseable: true, amount_zero: true };

const state = {
  tab: 'overview',
  messages: { items: [], nextCursor: null, loading: false, requestId: 0 },
  transactions: { items: [], nextCursor: null, loading: false, requestId: 0 },
  firefly: { instances: [], categoriesInstanceId: null },
};
const PAGE_TITLES = { overview: 'Overview', messages: 'Messages', transactions: 'Transactions', firefly: 'Firefly III' };
let editingTransactionId = null;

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
        ? h('button', { class: 'btn btn-sm', type: 'button', on: { click: openApiKeyDialog } }, 'Enter API key')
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

function getApiKey() {
  try {
    return localStorage.getItem(API_KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

function setApiKey(value) {
  try {
    if (value) localStorage.setItem(API_KEY_STORAGE, value);
    else localStorage.removeItem(API_KEY_STORAGE);
  } catch {
    // Storage unavailable (private mode); key lives for this page only.
  }
}

async function api(path, options = {}) {
  const headers = { accept: 'application/json', ...(options.headers ?? {}) };
  const key = getApiKey();
  if (key) headers['x-api-key'] = key;
  const init = { ...options, headers };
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
    $('auth-banner').hidden = false;
    throw new ApiError(payload?.error?.message ?? 'Unauthorized — enter your API key', 401, payload);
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
    showError('API key required — enter a valid API key to continue.');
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
        h('span', { class: 'amount-value' }, transaction.amount ?? '—'),
        h('span', { class: 'amount-code' }, transaction.currency),
      ),
    ),
    h('td', {}, pillFor(transaction.type, TYPE_TONES)),
    h('td', {}, pillFor(transaction.status, OUTCOME_TONES)),
    h('td', {}, transaction.merchant ? h('span', { class: 'cell-main' }, transaction.merchant) : h('span', { class: 'muted' }, '—')),
    h('td', { class: 'nowrap' }, formatTransactionDate(transaction.transactionDate)),
    h('td', {}, transaction.category ?? h('span', { class: 'muted' }, '—')),
    h('td', { class: 'nowrap num' }, `${Math.round(transaction.confidence * 100)}%`),
  );
}

function renderMessages() {
  const { items, nextCursor, loading } = state.messages;
  const tbody = $('messages-body');
  if (items.length === 0) {
    tbody.replaceChildren(
      loading
        ? loadingRow(6, 'Loading messages…')
        : emptyRow(6, 'No messages yet', 'Use “Ingest SMS” to submit one.'),
    );
  } else {
    tbody.replaceChildren(...items.map(messageRow));
  }
  $('messages-count').textContent = items.length > 0 ? `${items.length} loaded` : '';
  const more = $('messages-more');
  more.hidden = !nextCursor;
  more.disabled = loading;
  more.textContent = loading ? 'Loading…' : 'Load more';
}

function renderTransactions() {
  const { items, nextCursor, loading } = state.transactions;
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
  $('transactions-count').textContent = items.length > 0 ? `${items.length} loaded` : '';
  const more = $('transactions-more');
  more.hidden = !nextCursor;
  more.disabled = loading;
  more.textContent = loading ? 'Loading…' : 'Load more';
}

function messageQueryParams(cursor) {
  const params = new URLSearchParams({ limit: '25' });
  const status = $('messages-status').value;
  const outcome = $('messages-outcome').value;
  if (status) params.set('status', status);
  if (outcome) params.set('outcome', outcome);
  if (cursor) params.set('cursor', cursor);
  return params;
}

async function loadMessages({ append = false, silent = false } = {}) {
  const collection = state.messages;
  if (append && !collection.nextCursor) return;
  const requestId = ++collection.requestId;
  collection.loading = true;
  if (!append && !silent) {
    collection.items = [];
    collection.nextCursor = null;
  }
  renderMessages();

  try {
    const payload = await api(`/v1/messages?${messageQueryParams(append ? collection.nextCursor : null)}`);
    if (requestId !== collection.requestId) return;
    collection.items = append ? [...collection.items, ...payload.data] : payload.data;
    collection.nextCursor = payload.pagination.nextCursor;
    hideError();
    $('auth-banner').hidden = true;
  } catch (err) {
    if (requestId !== collection.requestId) return;
    reportError(err);
    if (!append) {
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

function transactionQueryParams(cursor) {
  const params = new URLSearchParams({ limit: '25' });
  const status = $('transactions-status').value;
  const type = $('transactions-type').value;
  const currency = $('transactions-currency').value.trim().toUpperCase();
  const from = $('transactions-from').value;
  const to = $('transactions-to').value;
  if (status) params.set('status', status);
  if (type) params.set('type', type);
  if (currency) params.set('currency', currency);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (cursor) params.set('cursor', cursor);
  return params;
}

async function loadTransactions({ append = false, silent = false } = {}) {
  const collection = state.transactions;
  if (append && !collection.nextCursor) return;
  const requestId = ++collection.requestId;
  collection.loading = true;
  if (!append && !silent) {
    collection.items = [];
    collection.nextCursor = null;
  }
  renderTransactions();

  try {
    const payload = await api(`/v1/transactions?${transactionQueryParams(append ? collection.nextCursor : null)}`);
    if (requestId !== collection.requestId) return;
    collection.items = append ? [...collection.items, ...payload.data] : payload.data;
    collection.nextCursor = payload.pagination.nextCursor;
    hideError();
    $('auth-banner').hidden = true;
  } catch (err) {
    if (requestId !== collection.requestId) return;
    reportError(err);
    if (!append) {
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
        h('span', { class: 'amount-value' }, transaction.amount ?? '—'),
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
      ['Balance', transaction.balance !== null ? `${transaction.balance} ${transaction.currency}` : '—'],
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
        'button',
        {
          class: 'btn btn-sm',
          type: 'button',
          disabled: active ? true : null,
          on: { click: () => reprocessMessage(detail.id) },
        },
        active ? 'Processing…' : 'Reprocess',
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
  if (transaction.type === 'expense') {
    const sync = transaction.fireflySync;
    const payload = sync?.payload ?? null;
    const syncButton = h(
      'button',
      {
        class: 'btn btn-sm',
        type: 'button',
        on: {
          click: async () => {
            try {
              await api(`/v1/transactions/${encodeURIComponent(transaction.id)}/firefly-sync`, { method: 'POST' });
              toast('Firefly III sync complete');
              await refreshTransactionDetail(transaction.id);
            } catch (err) {
              toast(formatApiError(err), 'error');
            }
          },
        },
      },
      sync ? 'Retry sync' : 'Sync now',
    );
    sections.push(
      h(
        'section',
        { class: 'section' },
        h(
          'div',
          { class: 'section-head' },
          h('h3', { class: 'section-title' }, 'Firefly III sync'),
          h('div', { class: 'pill-row' }, pillFor(sync?.status ?? 'not synced', FIREFLY_SYNC_TONES), syncButton),
        ),
        sync
          ? kvGrid([
              ['Status', humanize(sync.status)],
              ['Firefly transaction', sync.fireflyTransactionId ?? '—'],
              ['Attempts', String(sync.attempts)],
              ['Synced at', sync.syncedAt ? formatFull(sync.syncedAt) : '—'],
              ['Error', sync.error ?? '—'],
            ])
          : h('p', { class: 'muted small' }, 'This accepted expense has not been synced to an active Firefly III instance.'),
        payload
          ? h(
              'div',
              { class: 'section' },
              h('h4', { class: 'section-title' }, 'Posted Firefly III details'),
              kvGrid([
                ['Posted amount', `${payload.amount ?? '—'} ${payload.currency_code ?? ''}`],
                ['Description', payload.description ?? '—'],
                ['Source account', payload.source_name ?? '—'],
                ['Destination', payload.destination_name ?? '—'],
                ['Category', payload.category_name ?? '—'],
                ['Posted date', payload.date ? formatTransactionDate(payload.date) : '—'],
                ['External ID', h('span', { class: 'mono small' }, payload.external_id ?? '—')],
                ['Notes', payload.notes ?? '—'],
              ]),
            )
          : null,
      ),
    );
  }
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

function tabFromHash() {
  const raw = location.hash.replace(/^#\/?/, '').split(/[?/]/)[0];
  return raw === 'messages' || raw === 'transactions' || raw === 'firefly' ? raw : 'overview';
}

function showTab(tab, { reload = true } = {}) {
  const target = tab === 'messages' || tab === 'transactions' || tab === 'firefly' ? tab : 'overview';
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
  const title = PAGE_TITLES[target] ?? 'Overview';
  $('page-context').textContent = title;
  document.title = `${title} · cf-expense`;
  if (reload) {
    if (target === 'overview') loadOverview();
    else if (target === 'messages') loadMessages();
    else if (target === 'transactions') loadTransactions();
    else loadFirefly();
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
  const sub = `${transaction.amount ?? '—'} ${transaction.currency} · ${humanize(transaction.type)}${transaction.category ? ` · ${humanize(transaction.category)}` : ''}`;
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

function renderOverview(data, recentMessages, recentTransactions) {
  const stats = $('overview-stats');
  const m = data.messages;
  const t = data.transactions;
  const firefly = data.firefly;
  const active = firefly.activeInstance;
  const metaParts = (...parts) => h('div', { class: 'stat-meta' }, ...parts.filter(Boolean));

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
      metaParts(h('span', {}, `${t.acceptedExpenses} expenses`), h('span', {}, `${t.acceptedIncome} income`)),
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
    h(
      'button',
      { class: 'stat-card', type: 'button', on: { click: () => showTab('firefly') } },
      h(
        'span',
        { class: 'stat-label' },
        'Firefly III',
        h('span', { class: 'muted' }, active ? 'connected' : 'not connected'),
      ),
      h(
        'span',
        { class: `stat-value${active ? ' stat-name' : ''}` },
        active ? active.name : 'Connect',
      ),
      metaParts(
        active
          ? h('span', {}, `${firefly.syncs.synced} synced · ${firefly.syncs.failed} failed`)
          : h('span', {}, 'Sync expenses and categories'),
        active ? h('span', {}, `${active.categoryCount ?? 0} categories`) : null,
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
}

async function loadOverview() {
  const stats = $('overview-stats');
  stats.replaceChildren(loadingBlock('Loading overview…'));
  $('overview-messages').replaceChildren();
  $('overview-transactions').replaceChildren();
  try {
    const [overview, messages, transactions] = await Promise.all([
      api('/v1/overview'),
      api('/v1/messages?limit=5'),
      api('/v1/transactions?limit=5'),
    ]);
    renderOverview(overview.data, messages.data, transactions.data);
  } catch (err) {
    stats.replaceChildren(errorBlock(err, loadOverview));
    $('overview-messages').replaceChildren();
    $('overview-transactions').replaceChildren();
  }
}

// ---------------------------------------------------------------------------
// Firefly III
// ---------------------------------------------------------------------------

function renderFireflyInstances(instances) {
  const tbody = $('firefly-instances-body');
  if (instances.length === 0) {
    tbody.replaceChildren(
      emptyRow(6, 'No Firefly III instance connected', 'Use “Connect instance” to add one and sync its categories.'),
    );
    return;
  }
  tbody.replaceChildren(
    ...instances.map((instance) => {
      const actionButton = (label, action, tone = '') =>
        h(
          'button',
          {
            class: `btn btn-sm${tone ? ` ${tone}` : ''}`,
            type: 'button',
            on: {
              click: async () => {
                try {
                  await api(`/v1/firefly/instances/${encodeURIComponent(instance.id)}/${action}`, { method: 'POST' });
                  toast(
                    action === 'activate'
                      ? 'Instance activated'
                      : action === 'test'
                        ? 'Connection OK'
                        : 'Categories synced',
                  );
                  await loadFirefly();
                } catch (err) {
                  toast(formatApiError(err), 'error');
                  await loadFirefly();
                }
              },
            },
          },
          label,
        );
      return h(
        'tr',
        {},
        h(
          'td',
          {},
          h('div', { class: 'cell-main' }, instance.name),
          h('div', { class: 'cell-sub mono' }, shortId(instance.id)),
        ),
        h('td', { class: 'mono small' }, instance.baseUrl),
        h('td', {}, instance.sourceAccount),
        h('td', { class: 'num' }, String(instance.categoryCount ?? 0)),
        h(
          'td',
          {},
          h('div', { class: 'pill-row' }, instance.isActive ? pill('active', 'success') : pill('inactive', 'neutral')),
          instance.lastError ? h('div', { class: 'cell-sub danger small' }, instance.lastError) : null,
        ),
        h(
          'td',
          {},
          h(
            'div',
            { class: 'pill-row actions-row' },
            instance.isActive ? null : actionButton('Activate', 'activate'),
            actionButton('Test', 'test'),
            actionButton('Sync categories', 'sync-categories'),
            h(
              'button',
              {
                class: 'btn btn-sm btn-danger',
                type: 'button',
                on: {
                  click: async () => {
                    if (!window.confirm(`Disconnect Firefly III instance “${instance.name}”?`)) return;
                    try {
                      await api(`/v1/firefly/instances/${encodeURIComponent(instance.id)}`, { method: 'DELETE' });
                      toast('Instance removed');
                      await loadFirefly();
                    } catch (err) {
                      toast(formatApiError(err), 'error');
                    }
                  },
                },
              },
              'Disconnect',
            ),
          ),
        ),
      );
    }),
  );
}

async function loadFireflyCategories(instanceId) {
  const section = $('firefly-categories-section');
  if (!instanceId) {
    section.hidden = true;
    return;
  }
  state.firefly.categoriesInstanceId = instanceId;
  section.hidden = false;
  $('firefly-categories-title').textContent = 'Synced categories';
  $('firefly-categories').replaceChildren(loadingBlock('Loading categories…'));
  try {
    const payload = await api(`/v1/firefly/instances/${encodeURIComponent(instanceId)}/categories`);
    if (state.firefly.categoriesInstanceId !== instanceId) return;
    $('firefly-categories-title').textContent = `Synced categories (${payload.data.length})`;
    $('firefly-categories').replaceChildren(
      ...(payload.data.length > 0
        ? payload.data.map((category) => pill(category.name, 'neutral'))
        : [h('span', { class: 'muted small' }, 'No categories returned by Firefly III.')]),
    );
  } catch (err) {
    if (state.firefly.categoriesInstanceId !== instanceId) return;
    $('firefly-categories').replaceChildren(errorBlock(err, () => loadFireflyCategories(instanceId)));
  }
}

async function loadFireflySyncs() {
  const tbody = $('firefly-syncs-body');
  tbody.replaceChildren(loadingRow(6, 'Loading posted transactions…'));
  try {
    const payload = await api('/v1/firefly/syncs');
    if (payload.data.length === 0) {
      tbody.replaceChildren(
        emptyRow(6, 'No posted transactions yet', 'Accepted expenses synced to Firefly III will appear here with their posted details.'),
      );
      return;
    }
    tbody.replaceChildren(
      ...payload.data.map((sync) => {
        const tx = sync.transaction;
        const posted = sync.payload ?? {};
        const title = tx?.merchant || posted.description || shortId(sync.transactionId);
        const sub = tx ? `${humanize(tx.type)} · ${tx.id}` : shortId(sync.transactionId);
        const amount = tx?.amount ?? posted.amount;
        const currency = tx?.currency ?? posted.currency_code;
        const actions = h('div', { class: 'pill-row actions-row' });
        if (tx) {
          actions.append(
            h('button', { class: 'btn btn-sm', type: 'button', on: { click: () => openEditTransaction(tx) } }, 'Edit'),
            h(
              'button',
              { class: 'btn btn-sm btn-danger', type: 'button', on: { click: () => deleteTransaction(tx.id) } },
              'Delete',
            ),
          );
        }
        if (sync.status === 'failed') {
          actions.append(
            h(
              'button',
              {
                class: 'btn btn-sm',
                type: 'button',
                on: {
                  click: async () => {
                    try {
                      await api(`/v1/transactions/${encodeURIComponent(sync.transactionId)}/firefly-sync`, {
                        method: 'POST',
                      });
                      toast('Firefly sync retried');
                      await loadFireflySyncs();
                    } catch (err) {
                      toast(formatApiError(err), 'error');
                    }
                  },
                },
              },
              'Retry',
            ),
          );
        }
        return h(
          'tr',
          {},
          h('td', {}, h('div', { class: 'cell-main' }, title), h('div', { class: 'cell-sub mono' }, sub)),
          h('td', { class: 'mono small' }, sync.fireflyTransactionId ? `#${sync.fireflyTransactionId}` : '—'),
          h('td', { class: 'amount-cell' }, amount ? `${amount} ${currency ?? ''}`.trim() : '—'),
          h(
            'td',
            {},
            h('div', { class: 'pill-row' }, pillFor(sync.status, FIREFLY_SYNC_TONES)),
            sync.error ? h('div', { class: 'cell-sub danger' }, sync.error) : null,
          ),
          h('td', { class: 'nowrap muted small' }, formatShort(sync.updatedAt)),
          h('td', {}, actions),
        );
      }),
    );
  } catch (err) {
    tbody.replaceChildren(h('tr', {}, h('td', { colspan: '6' }, errorBlock(err, () => loadFireflySyncs()))));
  }
}

async function loadFirefly() {
  const tbody = $('firefly-instances-body');
  tbody.replaceChildren(loadingRow(6, 'Loading Firefly III instances…'));
  try {
    const payload = await api('/v1/firefly/instances');
    state.firefly.instances = payload.data;
    renderFireflyInstances(payload.data);
    const active = payload.data.find((instance) => instance.isActive);
    await Promise.all([loadFireflyCategories(active?.id ?? null), loadFireflySyncs()]);
  } catch (err) {
    tbody.replaceChildren(
      h('tr', {}, h('td', { colspan: '6' }, errorBlock(err, () => loadFirefly()))),
    );
    $('firefly-categories-section').hidden = true;
  }
}

function openEditTransaction(transaction) {
  editingTransactionId = transaction.id;
  $('transaction-edit-error').hidden = true;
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
  };
  const submitButton = $('transaction-edit-submit');
  const originalLabel = submitButton.textContent;
  submitButton.disabled = true;
  submitButton.textContent = 'Saving…';
  try {
    const result = await api(`/v1/transactions/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload });
    $('transaction-edit-dialog').close();
    const sync = result.data.fireflySync;
    if (sync?.status === 'failed') toast('Saved locally — Firefly III sync failed', 'error');
    else if (sync?.status === 'synced') toast('Transaction updated and synced to Firefly III');
    else toast('Transaction updated');
    if ($('transaction-dialog').open) await refreshTransactionDetail(id);
    if (state.tab === 'firefly') await loadFirefly();
    else if (state.tab === 'transactions') await loadTransactions();
    else if (state.tab === 'overview') await loadOverview();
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
  if (
    !window.confirm(
      'Delete this transaction? If it was posted to Firefly III, the Firefly entry will be deleted too.',
    )
  ) {
    return;
  }
  try {
    const result = await api(`/v1/transactions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast(result.data?.fireflyDeleted ? 'Deleted locally and in Firefly III' : 'Transaction deleted');
    if ($('transaction-dialog').open) $('transaction-dialog').close();
    if (state.tab === 'firefly') await loadFirefly();
    else if (state.tab === 'transactions') await loadTransactions();
    else if (state.tab === 'overview') await loadOverview();
    else await loadMessages();
  } catch (err) {
    toast(formatApiError(err), 'error');
  }
}

function openFireflyDialog() {
  $('firefly-error').hidden = true;
  $('firefly-dialog').showModal();
  $('firefly-name').focus();
}

async function submitFirefly(event) {
  event.preventDefault();
  const form = $('firefly-form');
  if (!form.reportValidity()) return;
  const errorBox = $('firefly-error');
  errorBox.hidden = true;
  const submitButton = $('firefly-submit');
  const originalLabel = submitButton.textContent;
  submitButton.disabled = true;
  submitButton.textContent = 'Connecting…';
  try {
    const payload = await api('/v1/firefly/instances', {
      method: 'POST',
      body: {
        name: $('firefly-name').value.trim(),
        baseUrl: $('firefly-base-url').value.trim(),
        token: $('firefly-token').value.trim(),
        sourceAccount: $('firefly-source-account').value.trim(),
      },
    });
    $('firefly-dialog').close();
    form.reset();
    toast(`Connected — ${payload.meta?.categoriesSynced ?? 0} categories synced`);
    await loadFirefly();
  } catch (err) {
    errorBox.textContent = formatApiError(err);
    errorBox.hidden = false;
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = originalLabel;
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

function openIngestDialog() {
  $('ingest-error').hidden = true;
  setDefaultTimestamp();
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
  const metadata = {};
  const location = $('ingest-location').value.trim();
  if (location) metadata.location = location;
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
// API key dialog
// ---------------------------------------------------------------------------

function openApiKeyDialog() {
  $('api-key-input').value = getApiKey();
  $('api-key-dialog').showModal();
  $('api-key-input').focus();
}

// ---------------------------------------------------------------------------
// Wiring & init
// ---------------------------------------------------------------------------

function wireEvents() {
  for (const link of document.querySelectorAll('[data-tab]')) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      showTab(link.dataset.tab);
    });
  }
  window.addEventListener('hashchange', () => showTab(tabFromHash()));

  $('ingest-btn').addEventListener('click', openIngestDialog);
  $('ingest-form').addEventListener('submit', submitIngest);
  $('ingest-dialog').addEventListener('close', () => {
    $('ingest-error').hidden = true;
  });

  $('firefly-refresh').addEventListener('click', () => loadFirefly());
  $('firefly-add-btn').addEventListener('click', openFireflyDialog);
  $('firefly-form').addEventListener('submit', submitFirefly);
  $('firefly-dialog').addEventListener('close', () => {
    $('firefly-error').hidden = true;
  });
  $('transaction-edit-form').addEventListener('submit', submitEditTransaction);
  $('transaction-edit-dialog').addEventListener('close', () => {
    $('transaction-edit-error').hidden = true;
    editingTransactionId = null;
  });

  $('api-key-btn').addEventListener('click', openApiKeyDialog);
  $('auth-banner-btn').addEventListener('click', openApiKeyDialog);
  $('api-key-form').addEventListener('submit', (event) => {
    event.preventDefault();
    setApiKey($('api-key-input').value.trim());
    $('api-key-dialog').close();
    $('auth-banner').hidden = true;
    toast('API key saved');
    showTab(state.tab);
  });
  $('api-key-clear').addEventListener('click', () => {
    setApiKey('');
    $('api-key-input').value = '';
    $('api-key-dialog').close();
    toast('API key cleared');
    showTab(state.tab);
  });

  $('error-dismiss').addEventListener('click', hideError);

  $('overview-refresh').addEventListener('click', () => loadOverview());
  $('overview-messages-all').addEventListener('click', () => showTab('messages'));
  $('overview-transactions-all').addEventListener('click', () => showTab('transactions'));

  $('messages-refresh').addEventListener('click', () => loadMessages());
  $('messages-status').addEventListener('change', () => loadMessages());
  $('messages-outcome').addEventListener('change', () => loadMessages());
  $('messages-more').addEventListener('click', () => loadMessages({ append: true }));

  $('transactions-refresh').addEventListener('click', () => loadTransactions());
  for (const id of [
    'transactions-status',
    'transactions-type',
    'transactions-currency',
    'transactions-from',
    'transactions-to',
  ]) {
    $(id).addEventListener('change', () => loadTransactions());
  }
  $('transactions-more').addEventListener('click', () => loadTransactions({ append: true }));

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
showTab(tabFromHash());
checkHealth();
