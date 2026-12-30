let csrfToken = '';
let currentPage = 1;
let totalPages = 1;
let eligibleCount = 0;
let currentSection = 'all';
let stagedPreviewToken = '';
let convertTargetLeadId = null;

const SECTIONS = [
  { id: 'all', label: 'All Leads' },
  { id: 'imported', label: 'Imported' },
  { id: 'messages_sent', label: 'Messages Sent' },
  { id: 'replies', label: 'Replies' },
  { id: 'interested_submitted', label: 'Interested & Submitted' },
  { id: 'converted', label: 'Converted' },
  { id: 'opted_out', label: 'Opted Out' }
];

function showMessage(text, isError = false, targetId = 'action-message') {
  const el = document.getElementById(targetId);
  el.className = isError ? 'error-text' : 'success-text';
  el.textContent = text;
}

function createTextCell(text, className = '') {
  const td = document.createElement('td');
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

function formatDate(val) {
  if (!val) return '-';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

function renderStatusCounts(counts) {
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

function renderSectionTabs(sectionCounts = {}) {
  const bar = document.getElementById('section-tabs');
  bar.innerHTML = '';

  for (const sec of SECTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tab-btn${sec.id === currentSection ? ' active' : ''}`;
    const cnt = sectionCounts[sec.id] ?? 0;
    btn.textContent = `${sec.label} (${cnt})`;
    btn.addEventListener('click', () => {
      currentSection = sec.id;
      currentPage = 1;
      syncSectionFilters();
      loadCurrentSection();
    });
    bar.appendChild(btn);
  }
}

function syncSectionFilters() {
  const sub = document.getElementById('sub-filter');
  const batchSel = document.getElementById('batch-filter');
  sub.innerHTML = '';
  sub.classList.add('hidden');
  batchSel.classList.add('hidden');

  if (currentSection === 'all') {
    sub.classList.remove('hidden');
    for (const [val, label] of [
      ['', 'All Statuses'],
      ['pending', 'Pending'],
      ['sent', 'Sent'],
      ['interested', 'Interested'],
      ['submitted', 'Submitted'],
      ['not_interested', 'Not Interested'],
      ['opted_out', 'Opted Out']
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      sub.appendChild(opt);
    }
  } else if (currentSection === 'messages_sent') {
    sub.classList.remove('hidden');
    for (const [val, label] of [
      ['', 'All Delivery Statuses'],
      ['sent', 'Sent'],
      ['delivered', 'Delivered'],
      ['read', 'Read'],
      ['failed', 'Failed']
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      sub.appendChild(opt);
    }
  } else if (currentSection === 'replies') {
    sub.classList.remove('hidden');
    for (const [val, label] of [
      ['', 'All Replies'],
      ['yes', 'Yes'],
      ['no', 'No'],
      ['stop', 'STOP'],
      ['flow', 'Flow'],
      ['other', 'Other Text']
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      sub.appendChild(opt);
    }
  } else if (currentSection === 'imported') {
    batchSel.classList.remove('hidden');
  }
}

function renderReportTable(section, rows) {
  const thead = document.getElementById('report-thead');
  const tbody = document.getElementById('leads-tbody');
  thead.innerHTML = '';
  tbody.innerHTML = '';

  const headerRow = document.createElement('tr');
  let headers;
  if (section === 'messages_sent') {
    headers = ['Lead', 'Phone', 'Type', 'Delivery Status', 'Failure Reason', 'Sent At'];
  } else if (section === 'replies') {
    headers = ['Lead', 'Phone', 'Lead Status', 'Reply Category', 'Reply Text', 'Received At'];
  } else if (section === 'converted') {
    headers = ['Name', 'Phone', 'Status', 'Categories', 'Converted At', 'By', 'Note', 'Actions'];
  } else {
    headers = ['Name', 'Phone', 'Source / Segment', 'Status', 'Opted In', 'Categories', 'Delivery / Error', 'Actions'];
  }

  for (const h of headers) {
    const th = document.createElement('th');
    th.textContent = h;
    headerRow.appendChild(th);
  }
  thead.appendChild(headerRow);

  if (rows.length === 0) {
    const tr = document.createElement('tr');
    const td = createTextCell('No records found.');
    td.colSpan = headers.length;
    td.style.color = '#6b7280';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const row of rows) {
    const tr = document.createElement('tr');

    if (section === 'messages_sent') {
      tr.appendChild(createTextCell(row.lead_name || '-'));
      tr.appendChild(createTextCell(row.lead_phone || '-'));
      tr.appendChild(createTextCell(row.message_type));
      tr.appendChild(createTextCell(row.delivery_status));
      const errText = [row.error_code ? `[${row.error_code}]` : '', row.error_message || '']
        .filter(Boolean)
        .join(' ');
      tr.appendChild(createTextCell(errText || '-', errText ? 'error-text' : ''));
      tr.appendChild(createTextCell(formatDate(row.created_at)));
      tbody.appendChild(tr);
      continue;
    }

    if (section === 'replies') {
      tr.appendChild(createTextCell(row.lead_name || '-'));
      tr.appendChild(createTextCell(row.lead_phone || '-'));
      tr.appendChild(createTextCell(row.lead_status || '-'));
      tr.appendChild(createTextCell(row.reply_category || 'other'));
      tr.appendChild(createTextCell(row.reply_text || '-'));
      tr.appendChild(createTextCell(formatDate(row.created_at)));
      tbody.appendChild(tr);
      continue;
    }

    if (section === 'converted') {
      tr.appendChild(createTextCell(row.name));
      tr.appendChild(createTextCell(row.phone));
      const statusTd = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = `pill ${row.status}`;
      pill.textContent = row.status;
      statusTd.appendChild(pill);
      tr.appendChild(statusTd);
      tr.appendChild(createTextCell(row.categories_display || '-'));
      tr.appendChild(createTextCell(formatDate(row.converted_at)));
      tr.appendChild(createTextCell(row.converted_by_username || '-'));
      tr.appendChild(createTextCell(row.converted_note || '-'));

      const actionTd = document.createElement('td');
      const editConvBtn = document.createElement('button');
      editConvBtn.type = 'button';
      editConvBtn.className = 'secondary sm';
      editConvBtn.textContent = 'Edit Note';
      editConvBtn.addEventListener('click', () => openConvertModal(row));
      actionTd.appendChild(editConvBtn);
      tr.appendChild(actionTd);
      tbody.appendChild(tr);
      continue;
    }

    // Lead-based sections: all, imported, interested_submitted, opted_out
    tr.appendChild(createTextCell(row.name));
    tr.appendChild(createTextCell(row.phone));
    tr.appendChild(
      createTextCell([row.source || '-', row.segment || 'dormant'].join(' / '))
    );

    const statusTd = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = `pill ${row.status}`;
    pill.textContent = row.status;
    statusTd.appendChild(pill);
    if (row.converted_at) {
      const convPill = document.createElement('span');
      convPill.className = 'pill converted';
      convPill.style.marginLeft = '4px';
      convPill.textContent = 'converted';
      statusTd.appendChild(convPill);
    }
    tr.appendChild(statusTd);

    tr.appendChild(createTextCell(row.opted_in ? 'Yes' : 'No'));
    tr.appendChild(createTextCell(row.categories_display || '-'));

    const errParts = [];
    if (row.error_code) errParts.push(`[${row.error_code}]`);
    if (row.error_message) errParts.push(row.error_message);
    const deliv = row.delivery_status || '-';
    const delivText = errParts.length > 0 ? `${deliv} (${errParts.join(' ')})` : deliv;
    tr.appendChild(createTextCell(delivText, errParts.length > 0 ? 'error-text' : ''));

    const actionTd = document.createElement('td');
    const btnRow = document.createElement('div');
    btnRow.className = 'row';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'secondary sm';
    resetBtn.textContent = 'Reset';
    if (row.status === 'opted_out' || !row.opted_in) {
      resetBtn.disabled = true;
      resetBtn.title = 'Cannot reset an opted-out lead';
    } else {
      resetBtn.addEventListener('click', () => handleResetLead(row.id, row.name));
    }

    const convertBtn = document.createElement('button');
    convertBtn.type = 'button';
    convertBtn.className = 'sm';
    convertBtn.textContent = row.converted_at ? 'Converted' : 'Convert';
    convertBtn.addEventListener('click', () => openConvertModal(row));

    btnRow.appendChild(resetBtn);
    btnRow.appendChild(convertBtn);
    actionTd.appendChild(btnRow);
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

function getActiveFilterParams() {
  const params = new URLSearchParams({
    page: String(currentPage),
    limit: '20'
  });
  const search = document.getElementById('search-input').value.trim();
  const from = document.getElementById('date-from').value;
  const to = document.getElementById('date-to').value;
  const sub = document.getElementById('sub-filter').value;
  const batchId = document.getElementById('batch-filter').value;

  if (search) params.set('search', search);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (sub) params.set('subFilter', sub);
  if (currentSection === 'imported' && batchId) params.set('batchId', batchId);
  return params;
}

async function loadSummaryAndCounts() {
  const res = await apiFetch('/api/leads?page=1&limit=1');
  if (res.ok) {
    const data = await res.json();
    eligibleCount = data.eligibleForCampaign || 0;
    document.getElementById('campaign-btn').textContent = `Send Campaign (${eligibleCount})`;
    renderStatusCounts(data.counts);
  }
}

async function loadCurrentSection() {
  await loadSummaryAndCounts();
  const params = getActiveFilterParams();
  const res = await apiFetch(`/api/reports/${currentSection}?${params.toString()}`);
  const data = await res.json();
  if (!res.ok) {
    showMessage(data.error || 'Failed to load report', true);
    return;
  }

  totalPages = data.pagination.totalPages || 1;
  renderSectionTabs(data.sectionCounts);
  renderReportTable(currentSection, data.rows);

  document.getElementById('pagination-info').textContent =
    `Page ${data.pagination.page} of ${totalPages} (${data.pagination.total} records)`;
  document.getElementById('prev-page-btn').disabled = currentPage <= 1;
  document.getElementById('next-page-btn').disabled = currentPage >= totalPages;
}

async function loadImportBatches() {
  const res = await apiFetch('/api/leads/import/batches');
  const data = await res.json();
  if (!res.ok) return;

  const batchSel = document.getElementById('batch-filter');
  const prevVal = batchSel.value;
  batchSel.innerHTML = '';
  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = 'All Import Batches';
  batchSel.appendChild(allOpt);

  const tbody = document.getElementById('import-history-tbody');
  tbody.innerHTML = '';

  for (const b of data.batches) {
    const opt = document.createElement('option');
    opt.value = String(b.id);
    opt.textContent = `#${b.id} - ${b.filename} (${b.imported_count})`;
    batchSel.appendChild(opt);

    const tr = document.createElement('tr');
    tr.appendChild(createTextCell(`#${b.id}`));
    tr.appendChild(createTextCell(b.filename));
    tr.appendChild(createTextCell(formatDate(b.created_on)));
    tr.appendChild(createTextCell(b.uploaded_by_username || '-'));
    tr.appendChild(createTextCell(String(b.imported_count)));
    tr.appendChild(createTextCell(String(b.duplicate_count)));
    tr.appendChild(createTextCell(String(b.invalid_count)));

    const actTd = document.createElement('td');
    const rowBtns = document.createElement('div');
    rowBtns.className = 'row';

    const viewBtn = document.createElement('button');
    viewBtn.type = 'button';
    viewBtn.className = 'secondary sm';
    viewBtn.textContent = 'View Leads';
    viewBtn.addEventListener('click', () => {
      currentSection = 'imported';
      currentPage = 1;
      syncSectionFilters();
      document.getElementById('batch-filter').value = String(b.id);
      loadCurrentSection();
    });
    rowBtns.appendChild(viewBtn);

    if (b.duplicate_count > 0 || b.invalid_count > 0) {
      const errLink = document.createElement('a');
      errLink.href = `/api/leads/import/batches/${b.id}/errors`;
      errLink.textContent = 'Error CSV';
      errLink.style.fontSize = '0.8rem';
      rowBtns.appendChild(errLink);
    }

    actTd.appendChild(rowBtns);
    tr.appendChild(actTd);
    tbody.appendChild(tr);
  }

  if (prevVal) batchSel.value = prevVal;
}

async function handleResetLead(id, name) {
  const res = await apiFetch(`/api/leads/${id}/reset`, { method: 'POST' });
  const data = await res.json();
  if (!res.ok) {
    showMessage(data.error || 'Reset failed', true);
    return;
  }
  showMessage(`Lead "${name}" reset to pending.`);
  await loadCurrentSection();
}

function openConvertModal(lead) {
  convertTargetLeadId = lead.id;
  document.getElementById('convert-lead-label').textContent = `${lead.name} (${lead.phone})`;
  const defaultDate = lead.converted_at
    ? new Date(lead.converted_at).toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  document.getElementById('convert-date').value = defaultDate;
  document.getElementById('convert-note').value = lead.converted_note || '';
  document.getElementById('convert-modal').classList.remove('hidden');
}

document.getElementById('convert-cancel-btn').addEventListener('click', () => {
  convertTargetLeadId = null;
  document.getElementById('convert-modal').classList.add('hidden');
});

document.getElementById('convert-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!convertTargetLeadId) return;
  const converted_at = document.getElementById('convert-date').value;
  const note = document.getElementById('convert-note').value;

  const res = await apiFetch(`/api/leads/${convertTargetLeadId}/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ converted_at, note })
  });
  const data = await res.json();
  if (!res.ok) {
    showMessage(data.error || 'Conversion failed', true);
    return;
  }
  document.getElementById('convert-modal').classList.add('hidden');
  convertTargetLeadId = null;
  showMessage('Lead marked as converted.');
  await loadCurrentSection();
});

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
  await loadCurrentSection();
});

document.getElementById('download-template-btn').addEventListener('click', () => {
  window.location.href = '/api/leads/import/template';
});

document.getElementById('toggle-history-btn').addEventListener('click', async () => {
  const box = document.getElementById('import-history-box');
  box.classList.toggle('hidden');
  if (!box.classList.contains('hidden')) {
    await loadImportBatches();
  }
});

document.getElementById('import-preview-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('import-file-input');
  if (!input.files || input.files.length === 0) return;

  const formData = new FormData();
  formData.append('file', input.files[0]);

  const res = await apiFetch('/api/leads/import/preview', {
    method: 'POST',
    body: formData
  });
  const data = await res.json();
  if (!res.ok) {
    showMessage(data.error || 'Preview failed', true, 'import-message');
    return;
  }

  stagedPreviewToken = data.previewToken;
  const s = data.summary;
  document.getElementById('import-preview-summary').textContent =
    `${data.filename}: ${s.totalRows} rows — ${s.newCount} new, ${s.duplicateCount} duplicate, ${s.invalidCount} invalid`;
  document.getElementById('confirm-import-btn').disabled = s.newCount === 0;

  const tbody = document.getElementById('import-preview-tbody');
  tbody.innerHTML = '';
  for (const row of data.rows) {
    const tr = document.createElement('tr');
    tr.appendChild(createTextCell(String(row.rowNumber)));
    tr.appendChild(createTextCell(row.rawName || '-'));
    tr.appendChild(createTextCell(row.rawPhone || '-'));
    tr.appendChild(createTextCell(row.normalizedPhone || '-'));
    tr.appendChild(createTextCell(row.optedIn ? 'Yes' : 'No'));
    tr.appendChild(createTextCell(row.segment || 'dormant'));

    const clsTd = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = `pill ${row.classification}`;
    pill.textContent = row.classification;
    clsTd.appendChild(pill);
    tr.appendChild(clsTd);

    tr.appendChild(createTextCell(row.reason || ''));
    tbody.appendChild(tr);
  }

  document.getElementById('import-preview-box').classList.remove('hidden');
  showMessage('Preview ready. Review rows before saving.', false, 'import-message');
});

document.getElementById('cancel-import-btn').addEventListener('click', () => {
  stagedPreviewToken = '';
  document.getElementById('import-preview-box').classList.add('hidden');
  document.getElementById('import-file-input').value = '';
});

document.getElementById('confirm-import-btn').addEventListener('click', async () => {
  if (!stagedPreviewToken) return;
  const res = await apiFetch('/api/leads/import/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ previewToken: stagedPreviewToken })
  });
  const data = await res.json();
  if (!res.ok) {
    showMessage(data.error || 'Import failed', true, 'import-message');
    return;
  }

  stagedPreviewToken = '';
  document.getElementById('import-preview-box').classList.add('hidden');
  document.getElementById('import-file-input').value = '';
  showMessage(
    `Batch #${data.batchId} saved: ${data.summary.importedCount} imported, ${data.summary.duplicateCount} duplicate, ${data.summary.invalidCount} invalid.`,
    false,
    'import-message'
  );
  await loadImportBatches();
  await loadCurrentSection();
});

document.getElementById('export-csv-btn').addEventListener('click', () => {
  const params = getActiveFilterParams();
  params.delete('page');
  params.delete('limit');
  window.location.href = `/api/reports/${currentSection}/export?${params.toString()}`;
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
  await loadCurrentSection();
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  await apiFetch('/api/auth/logout', { method: 'POST' });
  window.location.href = '/login.html';
});

document.getElementById('filter-btn').addEventListener('click', () => {
  currentPage = 1;
  loadCurrentSection();
});

document.getElementById('refresh-btn').addEventListener('click', () => loadCurrentSection());

document.getElementById('prev-page-btn').addEventListener('click', () => {
  if (currentPage > 1) {
    currentPage -= 1;
    loadCurrentSection();
  }
});

document.getElementById('next-page-btn').addEventListener('click', () => {
  if (currentPage < totalPages) {
    currentPage += 1;
    loadCurrentSection();
  }
});

(async () => {
  await loadAuth();
  syncSectionFilters();
  await loadImportBatches();
  await loadCurrentSection();
})();
