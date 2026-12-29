let csrfToken = '';
let currentPage = 1;
let totalPages = 1;
let eligibleCount = 0;

function showMessage(text, isError = false) {
  const el = document.getElementById('action-message');
  el.className = isError ? 'error-text' : 'success-text';
  el.textContent = text;
}

function createTextCell(text) {
  const td = document.createElement('td');
  td.textContent = text;
  return td;
}

function renderCounts(counts) {
  const container = document.getElementById('status-counts');
  container.innerHTML = '';

  const items = [
    ['Total', counts.total],
    ['Pending', counts.pending],
    ['Sent', counts.sent],
    ['Interested', counts.interested],
    ['Submitted', counts.submitted],
    ['Not Interested', counts.not_interested],
    ['Opted Out', counts.opted_out]
  ];

  for (const [label, value] of items) {
    const card = document.createElement('div');
    card.className = 'stat-card';

    const lbl = document.createElement('div');
    lbl.className = 'stat-label';
    lbl.textContent = label;

    const val = document.createElement('div');
    val.className = 'stat-value';
    val.textContent = String(value ?? 0);

    card.appendChild(lbl);
    card.appendChild(val);
    container.appendChild(card);
  }
}

function renderLeads(leads) {
  const tbody = document.getElementById('leads-tbody');
  tbody.innerHTML = '';

  if (leads.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 8;
    td.textContent = 'No leads found.';
    td.style.color = '#6b7280';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const lead of leads) {
    const tr = document.createElement('tr');

    tr.appendChild(createTextCell(lead.name));
    tr.appendChild(createTextCell(lead.phone));

    const statusTd = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = `pill ${lead.status}`;
    pill.textContent = lead.status;
    statusTd.appendChild(pill);
    tr.appendChild(statusTd);

    tr.appendChild(createTextCell(lead.opted_in ? 'Yes' : 'No'));
    tr.appendChild(createTextCell(lead.categories.length > 0 ? lead.categories.join(', ') : '-'));
    tr.appendChild(createTextCell(lead.delivery_status || '-'));

    const errParts = [];
    if (lead.error_code) errParts.push(`[${lead.error_code}]`);
    if (lead.error_message) errParts.push(lead.error_message);
    const errTd = createTextCell(errParts.length > 0 ? errParts.join(' ') : '-');
    if (errParts.length > 0) errTd.className = 'error-text';
    tr.appendChild(errTd);

    const actionTd = document.createElement('td');
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'secondary';
    resetBtn.textContent = 'Reset';
    if (lead.status === 'opted_out' || !lead.opted_in) {
      resetBtn.disabled = true;
      resetBtn.title = 'Cannot reset an opted-out lead';
    } else {
      resetBtn.addEventListener('click', () => handleResetLead(lead.id, lead.name));
    }
    actionTd.appendChild(resetBtn);
    tr.appendChild(actionTd);

    tbody.appendChild(tr);
  }
}

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.method && options.method !== 'GET') {
    headers['X-CSRF-Token'] = csrfToken;
  }
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    window.location.href = '/login.html';
    throw new Error('Unauthorized');
  }
  return res;
}

async function loadAuth() {
  const res = await apiFetch('/api/auth/me');
  const data = await res.json();
  csrfToken = data.csrfToken;
  document.getElementById('user-label').textContent = `Signed in as ${data.user}`;
  const badge = document.getElementById('dry-run-badge');
  if (data.dryRun) {
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

async function loadLeads() {
  const status = document.getElementById('status-filter').value;
  const search = document.getElementById('search-input').value.trim();

  const params = new URLSearchParams({
    page: String(currentPage),
    limit: '20'
  });
  if (status) params.set('status', status);
  if (search) params.set('search', search);

  const res = await apiFetch(`/api/leads?${params.toString()}`);
  const data = await res.json();
  if (!res.ok) {
    showMessage(data.error || 'Failed to load leads', true);
    return;
  }

  eligibleCount = data.eligibleForCampaign || 0;
  totalPages = data.pagination.totalPages || 1;

  const campaignBtn = document.getElementById('campaign-btn');
  campaignBtn.textContent = `Send Campaign (${eligibleCount})`;

  renderCounts(data.counts);
  renderLeads(data.leads);

  document.getElementById('pagination-info').textContent =
    `Page ${data.pagination.page} of ${totalPages} (${data.pagination.total} leads)`;
  document.getElementById('prev-page-btn').disabled = currentPage <= 1;
  document.getElementById('next-page-btn').disabled = currentPage >= totalPages;
}

async function handleResetLead(id, name) {
  const res = await apiFetch(`/api/leads/${id}/reset`, { method: 'POST' });
  const data = await res.json();
  if (!res.ok) {
    showMessage(data.error || 'Reset failed', true);
    return;
  }
  showMessage(`Lead "${name}" reset to pending.`);
  await loadLeads();
}

document.getElementById('add-lead-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('lead-name').value;
  const phone = document.getElementById('lead-phone').value;

  const res = await apiFetch('/api/leads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, phone })
  });
  const data = await res.json();
  if (!res.ok) {
    showMessage(data.error || 'Failed to add lead', true);
    return;
  }
  document.getElementById('lead-name').value = '';
  document.getElementById('lead-phone').value = '';
  showMessage(`Added lead "${data.name}" (${data.phone}).`);
  currentPage = 1;
  await loadLeads();
});

document.getElementById('campaign-btn').addEventListener('click', async () => {
  const confirmed = window.confirm(
    `Send reactivation campaign to ${eligibleCount} opted-in pending lead(s)?`
  );
  if (!confirmed) return;

  const res = await apiFetch('/api/leads/campaign', { method: 'POST' });
  const data = await res.json();
  if (!res.ok) {
    showMessage(data.error || 'Campaign failed', true);
    return;
  }
  showMessage(
    `Campaign finished${data.dryRun ? ' (DRY RUN)' : ''}: sent=${data.sent}, failed=${data.failed}.`
  );
  await loadLeads();
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  await apiFetch('/api/auth/logout', { method: 'POST' });
  window.location.href = '/login.html';
});

document.getElementById('filter-btn').addEventListener('click', () => {
  currentPage = 1;
  loadLeads();
});

document.getElementById('refresh-btn').addEventListener('click', () => loadLeads());

document.getElementById('prev-page-btn').addEventListener('click', () => {
  if (currentPage > 1) {
    currentPage -= 1;
    loadLeads();
  }
});

document.getElementById('next-page-btn').addEventListener('click', () => {
  if (currentPage < totalPages) {
    currentPage += 1;
    loadLeads();
  }
});

(async () => {
  await loadAuth();
  await loadLeads();
})();
