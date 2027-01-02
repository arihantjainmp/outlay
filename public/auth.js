const page = document.body.dataset.authPage;
const form = document.getElementById('auth-form');
const errorBox = document.getElementById('auth-error');
const submitButton = document.getElementById('auth-submit');
const notice = document.getElementById('auth-notice');
const params = new URLSearchParams(location.search);

function safeNext(raw) {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  if (raw.startsWith('/login') || raw.startsWith('/signup')) return '/';
  return raw;
}

const next = safeNext(params.get('next'));
const inviteToken = page === 'signup' ? (params.get('invite')?.trim() ?? '') : '';

function withNext(path) {
  return next === '/' ? path : `${path}?next=${encodeURIComponent(next)}`;
}

for (const id of ['auth-switch-link', 'auth-signup-link']) {
  const link = document.getElementById(id);
  if (link) link.href = withNext(link.getAttribute('href'));
}

function showNotice(text, tone = 'warning') {
  if (!notice) return;
  notice.textContent = text;
  notice.className = `banner auth-notice banner-${tone}`;
  notice.hidden = false;
}

function showError(text) {
  errorBox.textContent = text;
  errorBox.hidden = false;
}

function clearError() {
  errorBox.hidden = true;
  errorBox.textContent = '';
}

function errorMessage(payload, fallback) {
  const error = payload?.error;
  const lines = [error?.message ?? fallback];
  if (Array.isArray(error?.details)) {
    for (const detail of error.details.slice(0, 4)) {
      lines.push(`• ${detail.path ? `${detail.path}: ` : ''}${detail.message}`);
    }
  }
  return lines.join('\n');
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      ...options,
      headers: { accept: 'application/json', ...(options.headers ?? {}) },
    });
  } catch {
    throw new Error('Network error — is the Worker running?');
  }
  let payload = null;
  if ((res.headers.get('content-type') ?? '').includes('application/json')) {
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
  }
  if (!res.ok) throw new Error(errorMessage(payload, `Request failed (${res.status})`));
  return payload;
}

if (params.get('logged_out') === '1') showNotice('You have been signed out.', 'info');
if (params.get('reason') === 'session') showNotice('Your session expired. Sign in again.', 'warning');

async function loadAuthConfig() {
  if (page !== 'signup') return;
  if (inviteToken) showNotice('You are signing up with an invite link.', 'info');
  try {
    const payload = await api('/v1/auth/config');
    const signupMode = payload?.data?.signupMode ?? 'open';
    if (signupMode === 'invite' && !inviteToken) {
      showNotice('Signup is invite-only. Ask an administrator for an invite link.', 'warning');
      submitButton.disabled = true;
      submitButton.textContent = 'Invite required';
    }
  } catch {
    // Keep the open signup form usable if the config endpoint is unreachable.
  }
}

async function redirectIfSignedIn() {
  try {
    await api('/v1/auth/me');
    location.replace(next);
  } catch {
    // No current session — show the form.
  }
}

async function submit(event) {
  event.preventDefault();
  clearError();
  if (!form.reportValidity()) return;

  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  let body;
  if (page === 'signup') {
    const confirmPassword = document.getElementById('auth-confirm-password').value;
    if (password !== confirmPassword) {
      showError('Passwords do not match.');
      document.getElementById('auth-confirm-password').focus();
      return;
    }
    const displayName = document.getElementById('auth-name').value.trim();
    const baseCurrency = document.getElementById('auth-currency').value.trim().toUpperCase();
    body = {
      email,
      password,
      ...(displayName ? { displayName } : {}),
      ...(baseCurrency ? { baseCurrency } : {}),
      ...(inviteToken ? { inviteToken } : {}),
    };
  } else {
    body = { email, password };
  }

  const original = submitButton.textContent;
  submitButton.disabled = true;
  submitButton.textContent = page === 'signup' ? 'Creating account…' : 'Signing in…';
  try {
    await api(page === 'signup' ? '/v1/auth/register' : '/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    location.replace(next);
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Something went wrong');
    submitButton.disabled = false;
    submitButton.textContent = original;
  }
}

form.addEventListener('submit', submit);
loadAuthConfig();
redirectIfSignedIn();
