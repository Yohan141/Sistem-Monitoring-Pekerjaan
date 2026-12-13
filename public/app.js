const $ = (id) => document.getElementById(id);
const state = { user: null, page: 'dashboard', units: [], selectedUnit: null, lastUnitList: [], csrfToken: null };
const UNIT_TYPES = ['Protector', 'Motor', 'Pompa'];
const STAGES = [
  ['unit_masuk', 'Unit Masuk'], ['management', 'Management'], ['diva', 'DIVA'], ['dismantling', 'Dismantling'],
  ['preparations', 'Preparations'], ['assembly', 'Assembly'], ['final_test', 'Final Test'], ['shipping', 'Shipping'], ['finished', 'Finished']
];
const STATUS_LABELS = {
  WAITING_MANAGEMENT: ['Menunggu Management', 'amber'],
  RETURNED_FOR_CORRECTION: ['Dikembalikan (Koreksi)', 'red'],
  RETURNED_TO_MANAGEMENT: ['Dikembalikan ke Management', 'red'],
  REJECTED_REWORK: ['Dikembalikan (Rework)', 'red'],
  WAITING_DIVA: ['Menunggu DIVA', 'amber'],
  WAITING_DISMANTLING_RECEIPT: ['Konfirmasi Penerimaan', 'blue'],
  WAITING_QC_BEFORE: ['Menunggu QC Before', 'amber'],
  IN_PROGRESS: ['Sedang Dikerjakan', 'blue'],
  WAITING_QC_AFTER: ['Menunggu QC After', 'amber'],
  WAITING_QC_PARTS: ['Menunggu QC Part', 'amber'],
  COLLECTING_PARTS: ['Pemeriksaan / Input Part', 'blue'],
  WAITING_SUPERVISOR: ['Menunggu Supervisor', 'amber'],
  HOLD: ['HOLD', 'red'],
  FINISHED: ['Finished', 'green'],
  COMPLETED: ['Completed', 'green']
};
const ROLE_OPTIONS = [
  ['admin','Administrator'],['management','Management'],['unit_entry','Petugas Unit Masuk'],['diva','DIVA'],
  ['operator_dismantling','Operator Dismantling'],['supervisor_dismantling','Supervisor Dismantling'],
  ['operator_preparations','Operator Preparations'],['supervisor_preparations','Supervisor Preparations'],
  ['operator_assembly','Operator Assembly'],['supervisor_assembly','Supervisor Assembly'],
  ['operator_final_test','Operator Final Test'],['supervisor_final_test','Supervisor Final Test'],
  ['operator_shipping','Operator Shipping'],['supervisor_shipping','Supervisor Shipping'],['qc','Quality Check']
];
const STAGE_LABEL = Object.fromEntries(STAGES);

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function formatDate(value) {
  if (!value) return '-';
  const parsed = new Date(value.replace(' ', 'T') + (value.includes('Z') ? '' : 'Z'));
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
}
function statusTag(status) {
  const [label, color] = STATUS_LABELS[status] || [status, 'blue'];
  return `<span class="status ${color}">${esc(label)}</span>`;
}
async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  const isFormData = options.body instanceof FormData;
  if (!isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.method && options.method.toUpperCase() !== 'GET') {
    headers.set('X-CSRF-Token', state.csrfToken || '');
  }
  const response = await fetch(url, { ...options, credentials: 'same-origin', headers });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && !url.includes('/auth/login')) {
    showLogin();
    throw new Error('Sesi berakhir. Silakan login kembali.');
  }
  if (!response.ok) throw new Error(data.error || 'Permintaan tidak dapat diproses.');
  return data;
}
function showMessage(message, isError = false) {
  const el = $('globalMessage');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  window.clearTimeout(showMessage.timer);
  showMessage.timer = window.setTimeout(() => el.classList.add('hidden'), 5000);
}
function showLogin() {
  state.user = null;
  state.csrfToken = null;
  $('appView').classList.add('hidden');
  $('loginView').classList.remove('hidden');
}
function showApp(user, csrfToken) {
  state.user = user;
  if (csrfToken) state.csrfToken = csrfToken;
  $('loginView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  $('sidebarName').textContent = user.fullName;
  $('sidebarRole').textContent = user.roleLabel;
  $('userAvatar').textContent = user.fullName.trim().charAt(0).toUpperCase();
  renderNav();
  loadPage('dashboard');
}
function navItems() {
  const u = state.user;
  const items = [{id:'dashboard',label:'Dashboard',icon:'▦'}];
  if (['admin','management','unit_entry','diva','qc','operator','supervisor'].includes(u.role)) items.push({id:'units',label:u.role==='unit_entry'?'Unit Saya':'Monitoring Unit',icon:'▤'});
  if (u.role === 'unit_entry' || u.role === 'admin') items.push({id:'register',label:'Registrasi Unit',icon:'＋'});
  if (u.role === 'diva' || u.role === 'management') items.push({id:'approvals',label:'Menunggu Verifikasi',icon:'◷'});
  if (u.role === 'qc') items.push({id:'qc',label:'Antrian Quality Check',icon:'✓'});
  if (u.role === 'operator') items.push({id:'work',label:'Pekerjaan Divisi',icon:'⚙'});
  if (u.role === 'supervisor') items.push({id:'approvals',label:'Approval Divisi',icon:'☑'},{id:'holds',label:'Keputusan HOLD',icon:'⚑'});
  if (u.role === 'admin' || u.role === 'management') items.push({id:'holds',label:'Monitoring HOLD',icon:'⚑'});
  if (u.role === 'admin') items.push({id:'users',label:'Manajemen Akun',icon:'♙'});
  return items;
}
function renderNav() {
  $('mainNav').innerHTML = navItems().map(item => `<button class="nav-item ${state.page===item.id?'active':''}" data-nav="${item.id}"><span class="nav-icon">${item.icon}</span>${item.label}</button>`).join('');
}
function pageMeta(page) {
  const meta = {
    dashboard: ['Dashboard','Ringkasan perjalanan unit dan tindakan yang membutuhkan perhatian.'],
    units: ['Monitoring Unit','Daftar unit yang dapat diakses oleh akun Anda.'],
    register: ['Registrasi Unit','Buat data unit baru untuk masuk ke proses verifikasi Management.'],
    approvals: ['Menunggu Verifikasi','Daftar unit yang menunggu keputusan akun Anda.'],
    qc: ['Antrian Quality Check','Catat hasil pemeriksaan fisik setelah pemeriksaan dilakukan di lapangan.'],
    work: ['Pekerjaan Divisi','Unit yang sedang berada pada divisi Anda.'],
    holds: ['Monitoring HOLD','Unit yang ditahan dan memerlukan keputusan supervisor.'],
    users: ['Manajemen Akun','Buat akun karyawan dan tentukan hak aksesnya.']
  };
  return meta[page] || meta.dashboard;
}
async function loadPage(page) {
  state.page = page;
  renderNav();
  const [title, subtitle] = pageMeta(page);
  $('breadcrumb').textContent = 'WORKSPACE / ' + title.toUpperCase();
  $('pageTitle').textContent = title;
  $('pageSubtitle').textContent = subtitle;
  const root = $('pageContent');
  root.innerHTML = '<div class="panel empty-state">Memuat data dari server…</div>';
  try {
    if (page === 'dashboard') await renderDashboard(root);
    else if (page === 'register') renderRegistration(root);
    else if (page === 'users') await renderUsers(root);
    else await renderUnitList(root, page);
  } catch (error) {
    root.innerHTML = `<div class="panel notice danger">${esc(error.message)}</div>`;
  }
}
async function renderDashboard(root) {
  const data = await api('/api/dashboard');
  const unitsData = await api('/api/units');
  state.lastUnitList = unitsData.units;
  const s = data.summary;
  root.innerHTML = `
    <div class="metric-grid">
      ${metric('Unit Terpantau',s.total,'Unit dalam cakupan akun')}
      ${metric('Sedang Berjalan',s.inProgress,'Termasuk antrean QC dan verifikasi')}
      ${metric('Menunggu Tindakan',s.pending,'Status menunggu proses')}
      ${metric('HOLD',s.hold,'Menunggu keputusan supervisor')}
    </div>
    <div class="content-grid">
      <section class="panel"><div class="panel-heading"><div><h2>Unit Terbaru</h2><p class="panel-description">Pembaruan terakhir dari server.</p></div><button class="btn secondary" data-nav="units">Lihat Unit</button></div>${unitTable(unitsData.units.slice(0,7))}</section>
      <section class="panel"><div class="panel-heading"><div><h2>Monitoring Tahapan</h2><p class="panel-description">Distribusi unit di setiap tahapan.</p></div></div>
        ${data.stages.map(stage => `<div class="stage-row"><div class="stage-meta"><strong>${esc(stage.label)}</strong><span>${stage.count} unit</span></div><div class="bar"><span style="width:${s.total?Math.min(100,stage.count/s.total*100):0}%"></span></div></div>`).join('')}
        <div class="notice">Perpindahan tahap diproses oleh server setelah seluruh pemeriksaan dan persetujuan yang diwajibkan terpenuhi.</div>
      </section>
    </div>`;
}
function metric(label, value, foot) { return `<div class="metric-card"><div class="metric-label">${esc(label)}</div><div class="metric-value">${Number(value)||0}</div><div class="metric-foot">${esc(foot)}</div></div>`; }
function unitTable(units) {
  if (!units.length) return '<div class="empty-state">Belum ada unit pada daftar ini.</div>';
  return `<div class="table-wrap"><table><thead><tr><th>Jenis / Serial Number</th><th>Series / Type Unit</th><th>Customer</th><th>Tahap Aktif</th><th>Status</th><th></th></tr></thead><tbody>${units.map(u => `<tr>
    <td><button class="unit-link" data-open-unit="${u.id}">${esc(u.jenis_unit || '-')} · ${esc(u.serial_number)}</button><div class="subtext">${esc(u.unit_code || '')} · ${formatDate(u.created_at)}${u.document_path ? ' · PDF' : ''}</div></td>
    <td>${esc(u.series_unit || '-')}<div class="subtext">${esc(u.type_unit || u.model || '-')}</div></td>
    <td>${esc(u.customer || '-')}</td>
    <td>${esc(u.stageLabel || STAGE_LABEL[u.current_stage] || u.current_stage)}</td>
    <td>${statusTag(u.status)}</td>
    <td><button class="btn secondary small-btn" data-open-unit="${u.id}">Detail</button></td>
  </tr>`).join('')}</tbody></table></div>`;
}
async function renderUnitList(root, page) {
  const data = await api('/api/units');
  state.lastUnitList = data.units;
  let list = data.units;
  if (page === 'approvals') {
    if (state.user.role === 'management') list = list.filter(u => u.current_stage === 'management' && ['WAITING_MANAGEMENT','RETURNED_FOR_CORRECTION'].includes(u.status));
    else if (state.user.role === 'diva') list = list.filter(u => u.current_stage === 'diva');
    else if (state.user.role === 'supervisor') list = list.filter(u => u.current_stage === state.user.department && u.status === 'WAITING_SUPERVISOR');
  } else if (page === 'qc') {
    list = list.filter(u => ['dismantling','preparations','assembly','final_test','shipping'].includes(u.current_stage) && ['WAITING_QC_BEFORE','WAITING_QC_AFTER','WAITING_QC_PARTS'].includes(u.status));
  } else if (page === 'work') {
    list = list.filter(u => u.current_stage === state.user.department);
  } else if (page === 'holds') {
    list = list.filter(u => u.status === 'HOLD');
  }
  root.innerHTML = `<section class="panel"><div class="panel-heading"><div><h2>${list.length} unit</h2><p class="panel-description">Klik baris unit untuk melihat detail, dokumen PDF, tindakan, dan audit trail.</p></div><input class="inline-input" id="unitSearch" style="max-width:280px" placeholder="Cari jenis, serial, series, type, customer…"></div><div id="unitTableRoot">${unitTable(list)}</div></section>`;
  $('unitSearch').addEventListener('input', event => {
    const q = event.target.value.toLowerCase();
    $('unitTableRoot').innerHTML = unitTable(list.filter(u => [u.unit_code, u.jenis_unit, u.serial_number, u.series_unit, u.type_unit, u.customer, u.model].some(v => String(v ?? '').toLowerCase().includes(q))));
  });
}
function renderRegistration(root) {
  root.innerHTML = `<section class="panel" style="max-width:760px"><div class="panel-heading"><div><h2>Data Unit Baru</h2><p class="panel-description">Setelah disimpan, unit otomatis masuk antrean verifikasi Management.</p></div></div>
    <form id="registerForm" enctype="multipart/form-data">
      <div class="two-fields">
        <div class="field">
          <label>JENIS UNIT *</label>
          <select name="jenisUnit" required>
            <option value="">-- Pilih Jenis Unit --</option>
            ${UNIT_TYPES.map(type => `<option value="${type}">${type}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>SERIAL NUMBER *</label>
          <input name="serialNumber" required maxlength="100" placeholder="Masukkan Serial Number">
        </div>
      </div>
      <div class="two-fields">
        <div class="field">
          <label>SERIES UNIT *</label>
          <input name="seriesUnit" required maxlength="100" placeholder="Masukkan Series Unit">
        </div>
        <div class="field">
          <label>TYPE UNIT *</label>
          <input name="typeUnit" required maxlength="150" placeholder="Masukkan Type Unit">
        </div>
      </div>
      <div class="field">
        <label>CUSTOMER *</label>
        <input name="customer" required maxlength="150" placeholder="Masukkan nama Customer">
      </div>
      <div class="field">
        <label>UPLOAD DOKUMEN PDF (OPSIONAL)</label>
        <input type="file" name="document" id="documentInput" accept="application/pdf,.pdf">
        <div class="subtext">Format PDF saja (maksimal 10 MB). Kosongkan jika belum ada dokumen.</div>
      </div>
      <div class="notice">Data ini akan menjadi catatan awal. Perubahan status berikutnya dilakukan melalui akun Management, DIVA, operator, QC, dan supervisor sesuai perannya.</div>
      <button class="btn primary" type="submit">Simpan dan Ajukan ke Management</button>
    </form></section>`;
  $('registerForm').addEventListener('submit', submitRegistration);
}
function validatePdfFile(file) {
  if (!file || file.size === 0) return null;
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) return 'Dokumen yang diunggah harus berformat PDF (.pdf).';
  if (file.size > 10 * 1024 * 1024) return 'Ukuran file PDF maksimal 10 MB.';
  return null;
}
async function submitRegistration(event) {
  event.preventDefault();
  const formEl = event.currentTarget;
  const fileInput = formEl.querySelector('[name="document"]');
  const file = fileInput?.files?.[0];
  const fileError = validatePdfFile(file);
  if (fileError) {
    showMessage(fileError, true);
    return;
  }
  const formData = new FormData(formEl);
  if (!file || file.size === 0) {
    formData.delete('document');
  }
  try {
    const result = await api('/api/units', { method: 'POST', body: formData });
    showMessage(result.message);
    await loadPage('units');
  } catch (error) { showMessage(error.message, true); }
}
async function renderUsers(root) {
  const data = await api('/api/users');
  root.innerHTML = `<div class="content-grid">
    <section class="panel"><div class="panel-heading"><div><h2>Buat Akun Karyawan</h2><p class="panel-description">Setiap karyawan harus menggunakan akun individual.</p></div></div>
      <form id="createUserForm"><div class="field"><label>NAMA LENGKAP *</label><input name="fullName" required></div><div class="field"><label>USERNAME *</label><input name="username" required minlength="3" maxlength="40" pattern="[a-z0-9._-]+" placeholder="contoh: operator01"></div><div class="field"><label>ROLE / HAK AKSES *</label><select name="roleKey">${ROLE_OPTIONS.map(([key,label])=>`<option value="${key}">${label}</option>`).join('')}</select></div><div class="field"><label>PASSWORD AWAL *</label><input name="password" type="password" required minlength="10" placeholder="Minimal 10 karakter"></div><button class="btn primary" type="submit">Buat Akun</button></form>
      <div class="notice">Berikan role sesuai pekerjaan. Operator tidak dapat melakukan persetujuan supervisor. QC hanya dapat menginput pemeriksaan QC.</div>
    </section>
    <section class="panel"><div class="panel-heading"><div><h2>Daftar Akun</h2><p class="panel-description">Akun aktif dan nonaktif.</p></div></div>${usersTable(data.users)}</section>
  </div>`;
  $('createUserForm').addEventListener('submit', createUser);
}
function usersTable(users) {
  return `<div class="table-wrap"><table><thead><tr><th>Nama</th><th>Username</th><th>Role</th><th>Status</th><th>Aksi</th></tr></thead><tbody>${users.map(u=>`<tr><td>${esc(u.full_name)}</td><td>${esc(u.username)}</td><td>${esc(u.roleLabel)}</td><td>${u.isActive?'<span class="status green">Aktif</span>':'<span class="status red">Nonaktif</span>'}</td><td><button class="btn ${u.isActive?'danger':'success'} small-btn" data-toggle-user="${u.id}" data-active="${u.isActive?'0':'1'}">${u.isActive?'Nonaktifkan':'Aktifkan'}</button></td></tr>`).join('')}</tbody></table></div>`;
}
async function createUser(event) {
  event.preventDefault();
  const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
  try { const result = await api('/api/users',{method:'POST',body:JSON.stringify(payload)}); showMessage(result.message); await loadPage('users'); }
  catch(error){ showMessage(error.message,true); }
}
async function toggleUser(id, active) {
  try { await api(`/api/users/${id}/active`,{method:'PATCH',body:JSON.stringify({active:active==='1'})}); showMessage('Status akun diperbarui.'); await loadPage('users'); }
  catch(error){ showMessage(error.message,true); }
}
function flowTrack(current) {
  const currentIndex = STAGES.findIndex(([key])=>key===current);
  return `<div class="flow-track">${STAGES.map(([key,label],i)=>`<div class="flow-step ${key==='finished'&&current==='finished'?'done':i<currentIndex?'done':key===current?'current':''}"><strong>${esc(label)}</strong><small>${i<currentIndex?'Selesai':key===current?'Tahap aktif':'Menunggu'}</small></div>`).join('')}</div>`;
}
async function openUnit(id) {
  try {
    const data = await api(`/api/units/${id}`);
    state.selectedUnit = data;
    const {unit, runs, inspections, parts, holds, approvals, events} = data;
    const actions = availableActions(unit);
    const pdfHtml = unit.document_path
      ? `<a class="btn secondary small-btn" href="${esc(unit.document_path)}" target="_blank" rel="noopener">Buka PDF (${esc(unit.document_name || 'Dokumen')})</a>`
      : '<span class="subtext">Tidak ada dokumen PDF awal</span>';
    const html = `
      <section class="panel"><div class="detail-head"><div><div class="detail-code">${esc(unit.jenis_unit || '-')} · ${esc(unit.serial_number)}</div><div class="subtext">${esc(unit.unit_code || '')} · Customer: ${esc(unit.customer || '-')}</div></div>${statusTag(unit.status)}</div>
        <div class="detail-grid">
          <div class="detail-cell"><span>Jenis Unit</span><strong>${esc(unit.jenis_unit || '-')}</strong></div>
          <div class="detail-cell"><span>Serial Number</span><strong>${esc(unit.serial_number || '-')}</strong></div>
          <div class="detail-cell"><span>Series Unit</span><strong>${esc(unit.series_unit || '-')}</strong></div>
          <div class="detail-cell"><span>Type Unit</span><strong>${esc(unit.type_unit || unit.model || '-')}</strong></div>
          <div class="detail-cell"><span>Customer</span><strong>${esc(unit.customer || '-')}</strong></div>
          <div class="detail-cell"><span>Stage aktif</span><strong>${esc(STAGE_LABEL[unit.current_stage]||unit.current_stage)}</strong></div>
          <div class="detail-cell"><span>Dibuat oleh</span><strong>${esc(unit.creator_name||'-')}</strong></div>
          <div class="detail-cell"><span>Waktu registrasi</span><strong>${formatDate(unit.created_at)}</strong></div>
          <div class="detail-cell"><span>Dokumen PDF Awal</span><div>${pdfHtml}</div></div>
        </div>
      </section>
      <section class="panel"><h2>Workflow Unit</h2><p class="panel-description">Tahap sebelumnya tetap tercatat ketika unit menjalani rework.</p><div style="margin-top:14px">${flowTrack(unit.current_stage)}</div></section>
      ${actions.length?`<section class="panel"><div class="panel-heading"><div><h2>Tindakan tersedia</h2><p class="panel-description">Server akan memvalidasi role, tahap, dan status sebelum menyimpan tindakan.</p></div></div><div class="button-row">${actions.map(a=>`<button class="btn ${a.style||'secondary'}" data-action="${a.action}" data-unit="${unit.id}">${esc(a.label)}</button>`).join('')}</div></section>`:`<section class="panel"><div class="notice">Tidak ada tindakan yang tersedia untuk role ini pada tahap dan status sekarang.</div></section>`}
      ${parts.length?partsSection(parts):''}
      <section class="panel"><h2>Riwayat QC</h2>${inspectionTable(inspections)}</section>
      <section class="panel"><h2>Riwayat Persetujuan Supervisor</h2>${approvalTable(approvals)}</section>
      <section class="panel"><h2>Riwayat HOLD</h2>${holdTable(holds)}</section>
      <section class="panel"><h2>Riwayat Aktivitas / Audit Trail</h2>${eventTimeline(events)}</section>
      <section class="panel"><h2>Siklus Pengerjaan</h2>${runTable(runs)}</section>`;
    openModal(`Detail Unit · ${unit.serial_number}`, html, `<button class="btn secondary" data-close-modal>Tutup</button>`);
  } catch(error) { showMessage(error.message,true); }
}
function availableActions(unit) {
  const u=state.user, a=[];
  if (u.role==='management' && unit.current_stage==='management' && unit.status==='WAITING_MANAGEMENT') {
    a.push({action:'management_approve',label:'Approve Penerimaan',style:'success'},{action:'management_return',label:'Kembalikan untuk Koreksi',style:'warning'});
  }
  if (u.role==='unit_entry' && unit.status==='RETURNED_FOR_CORRECTION' && state.user.id===unit.created_by) a.push({action:'unit_entry_resubmit',label:'Kirim Ulang Data',style:'primary'});
  if (u.role==='diva' && unit.current_stage==='diva' && unit.status==='WAITING_DIVA') a.push({action:'diva_approve',label:'Unit Siap Dismantling',style:'success'},{action:'diva_return',label:'Kembalikan ke Management',style:'warning'});
  if (u.role==='operator' && u.department===unit.current_stage) {
    if (unit.current_stage==='dismantling' && unit.status==='WAITING_DISMANTLING_RECEIPT') a.push({action:'confirm_dismantling_receipt',label:'Konfirmasi Unit Diterima',style:'primary'});
    if (unit.current_stage==='preparations' && unit.status==='COLLECTING_PARTS') a.push({action:'save_parts',label:'Input Daftar Part',style:'primary'});
    if (['dismantling','assembly','final_test','shipping'].includes(unit.current_stage) && unit.status==='IN_PROGRESS') a.push({action:'complete_work',label:'Pekerjaan Selesai',style:'success'});
    if (['WAITING_DISMANTLING_RECEIPT','WAITING_QC_BEFORE','IN_PROGRESS','WAITING_QC_AFTER','COLLECTING_PARTS','WAITING_QC_PARTS'].includes(unit.status)) a.push({action:'report_hold',label:'Laporkan HOLD',style:'warning'});
  }
  if (u.role==='qc') {
    if (['dismantling','assembly','final_test','shipping'].includes(unit.current_stage) && unit.status==='WAITING_QC_BEFORE') a.push({action:'qc_before',label:'Input QC Before',style:'primary'});
    if (['dismantling','assembly','final_test','shipping'].includes(unit.current_stage) && unit.status==='WAITING_QC_AFTER') a.push({action:'qc_after',label:'Input QC After',style:'primary'});
    if (unit.current_stage==='preparations' && unit.status==='WAITING_QC_PARTS') a.push({action:'qc_parts',label:'Verifikasi Part Preparations',style:'primary'});
  }
  if (u.role==='supervisor' && u.department===unit.current_stage) {
    if (unit.status==='WAITING_SUPERVISOR') a.push({action:'supervisor_approve',label:'Approve Tahap',style:'success'});
    if (unit.status==='HOLD') a.push({action:'hold_approve',label:'HOLD: Unit Disetujui',style:'success'},{action:'hold_reject',label:'HOLD: Reject & Rework',style:'danger'});
  }
  return a;
}
function partsSection(parts) {
  if(!parts.length) return '<section class="panel"><h2>Daftar Part Preparations</h2><div class="empty-state">Belum ada daftar part untuk siklus ini.</div></section>';
  return `<section class="panel"><h2>Daftar Part Preparations</h2>${partsTable(parts)}</section>`;
}
function partsTable(parts) {
  return `<div class="table-wrap"><table><thead><tr><th>Part</th><th>Status</th><th>Jumlah</th><th>Wajib</th><th>Catatan</th><th>Siklus</th></tr></thead><tbody>${parts.map(p=>`<tr><td>${esc(p.part_name)}</td><td>${partStatus(p.part_status)}</td><td>${p.quantity}</td><td>${p.is_required?'Ya':'Tidak'}</td><td>${esc(p.notes||'-')}</td><td>${p.cycle_no}</td></tr>`).join('')}</tbody></table></div>`;
}
function partStatus(s) { const map={REBUILD:['Rebuild','blue'],NEW:['New','green'],NOT_AVAILABLE:['Tidak Ada','red']}; const [label,color]=map[s]||[s,'blue'];return `<span class="status ${color}">${label}</span>`; }
function inspectionTable(rows) { if(!rows.length)return '<div class="empty-state">Belum ada pemeriksaan QC.</div>';return `<div class="table-wrap"><table><thead><tr><th>Tahap / Siklus</th><th>Jenis</th><th>Hasil</th><th>Inspector</th><th>Temuan</th><th>Waktu</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(STAGE_LABEL[r.stage]||r.stage)} / ${r.cycle_no}</td><td>${esc(r.inspection_type)}</td><td>${r.result==='PASS'?'<span class="status green">PASS</span>':'<span class="status red">ISSUE FOUND</span>'}</td><td>${esc(r.inspector_name)}</td><td>${esc(r.findings||'-')}</td><td>${formatDate(r.inspected_at)}</td></tr>`).join('')}</tbody></table></div>`; }
function approvalTable(rows) { if(!rows.length)return '<div class="empty-state">Belum ada approval.</div>';return `<div class="table-wrap"><table><thead><tr><th>Tahap / Siklus</th><th>Supervisor</th><th>Keputusan</th><th>Catatan</th><th>Waktu</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(STAGE_LABEL[r.stage]||r.stage)} / ${r.cycle_no}</td><td>${esc(r.supervisor_name)}</td><td>${esc(r.decision)}</td><td>${esc(r.notes||'-')}</td><td>${formatDate(r.decided_at)}</td></tr>`).join('')}</tbody></table></div>`; }
function holdTable(rows) { if(!rows.length)return '<div class="empty-state">Belum ada riwayat HOLD.</div>';return `<div class="table-wrap"><table><thead><tr><th>Alasan</th><th>Sumber</th><th>Status</th><th>Pelapor</th><th>Keputusan</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(r.reason)}</td><td>${esc(r.source)}</td><td>${r.status==='OPEN'?'<span class="status red">OPEN</span>':'<span class="status green">CLOSED</span>'}</td><td>${esc(r.reporter_name)}</td><td>${esc(r.decision||'-')} ${r.decider_name?`· ${esc(r.decider_name)}`:''}</td></tr>`).join('')}</tbody></table></div>`; }
function eventTimeline(rows) {
  if (!rows.length) return '<div class="empty-state">Belum ada aktivitas.</div>';
  return `<div class="timeline">${rows.map(r => `
    <div class="timeline-item">
      <strong>${esc(r.actor_name || 'System')} · ${esc(r.event_type)}</strong>
      <p>${esc(r.description)}</p>
      ${r.document_path ? `<p style="margin-top:6px"><a class="btn secondary small-btn" href="${esc(r.document_path)}" target="_blank" rel="noopener">Bukti PDF: ${esc(r.document_name || 'Dokumen.pdf')}</a></p>` : ''}
      <p>${formatDate(r.created_at)}</p>
    </div>
  `).join('')}</div>`;
}
function runTable(rows) { return `<div class="table-wrap"><table><thead><tr><th>Tahap</th><th>Siklus</th><th>Status</th><th>Mulai</th><th>Selesai</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(STAGE_LABEL[r.stage]||r.stage)}</td><td>${r.cycle_no}</td><td>${statusTag(r.status)}</td><td>${formatDate(r.started_at)}</td><td>${formatDate(r.completed_at)}</td></tr>`).join('')}</tbody></table></div>`; }

function openModal(title, body, footer) {
  $('modalTitle').textContent = title;
  $('modalContent').innerHTML = body;
  $('modalFooter').innerHTML = footer;
  $('modalRoot').classList.remove('hidden');
  $('modalRoot').setAttribute('aria-hidden','false');
}
function closeModal() { $('modalRoot').classList.add('hidden');$('modalRoot').setAttribute('aria-hidden','true'); }
function pdfProofField(existingName = '') {
  return `
    <div class="field">
      <label>UPLOAD DOKUMEN BUKTI PDF (OPSIONAL)</label>
      <input type="file" name="document" accept="application/pdf,.pdf">
      <div class="subtext">${existingName ? `Dokumen awal saat ini: ${esc(existingName)} · ` : ''}Lampirkan bukti dokumen PDF untuk tercatat di Audit Trail (maks. 10 MB).</div>
    </div>`;
}
function actionModal(action, unitId) {
  const titleMap = {
    management_approve: 'Approve Penerimaan Unit',
    management_return: 'Kembalikan Data Unit',
    unit_entry_resubmit: 'Kirim Ulang Data Unit',
    diva_approve: 'Verifikasi Kesiapan Dismantling',
    diva_return: 'Kembalikan ke Management',
    confirm_dismantling_receipt: 'Konfirmasi Unit Diterima (Dismantling)',
    save_parts: 'Daftar Part Preparations',
    complete_work: 'Konfirmasi Pekerjaan Selesai',
    report_hold: 'Laporkan HOLD',
    qc_before: 'Input QC Before',
    qc_after: 'Input QC After',
    qc_parts: 'Verifikasi Part Preparations (QC)',
    supervisor_approve: 'Persetujuan Supervisor',
    hold_approve: 'Setujui HOLD',
    hold_reject: 'Reject dan Kembalikan Unit'
  };
  let body = '';
  if (action === 'management_approve') {
    body = `
      <div class="notice">Konfirmasi bahwa data dan fisik unit telah diterima sesuai dokumen awal untuk diteruskan ke tahap DIVA.</div>
      <div class="field"><label>CATATAN PENERIMAAN (OPSIONAL)</label><textarea name="notes" placeholder="Catatan verifikasi Management (opsional)"></textarea></div>
      ${pdfProofField()}`;
  } else if (action === 'diva_approve') {
    body = `
      <div class="notice">Konfirmasi bahwa administrasi/kesiapan DIVA telah selesai dan unit siap masuk ke proses Dismantling.</div>
      <div class="field"><label>CATATAN DIVA (OPSIONAL)</label><textarea name="notes" placeholder="Catatan kesiapan unit dari DIVA (opsional)"></textarea></div>
      ${pdfProofField()}`;
  } else if (action === 'confirm_dismantling_receipt') {
    body = `
      <div class="notice">Konfirmasi bahwa unit telah diterima oleh tim Dismantling dan siap diperiksa pada tahap QC Before.</div>
      <div class="field"><label>CATATAN PENERIMAAN UNIT (OPSIONAL)</label><textarea name="notes" placeholder="Catatan kondisi penerimaan di workshop (opsional)"></textarea></div>
      ${pdfProofField()}`;
  } else if (action === 'complete_work') {
    body = `
      <div class="notice">Konfirmasi bahwa pengerjaan pada tahap ini telah selesai dan siap diperiksa pada tahap QC After.</div>
      <div class="field"><label>CATATAN PEKERJAAN (OPSIONAL)</label><textarea name="notes" placeholder="Ringkasan hasil pengerjaan (opsional)"></textarea></div>
      ${pdfProofField()}`;
  } else if (action === 'qc_before' || action === 'qc_after' || action === 'qc_parts') {
    body = `
      <div class="notice">Pemeriksaan fisik harus dilakukan di lapangan terlebih dahulu. Form ini mencatat hasil pemeriksaan ke sistem.</div>
      <div class="field"><label>HASIL PEMERIKSAAN *</label><select name="result"><option value="PASS">PASS — Tidak ada kendala</option><option value="ISSUE_FOUND">ISSUE FOUND — Ada temuan</option></select></div>
      <div class="field"><label>TEMUAN / CATATAN</label><textarea name="findings" placeholder="Wajib diisi jika hasil ISSUE FOUND"></textarea></div>
      ${pdfProofField()}`;
  } else if (action === 'report_hold' || action === 'management_return' || action === 'diva_return') {
    body = `
      <div class="field"><label>ALASAN *</label><textarea name="reason" required placeholder="Jelaskan alasan tindakan"></textarea></div>
      ${pdfProofField()}`;
  } else if (action === 'hold_approve' || action === 'hold_reject' || action === 'supervisor_approve') {
    body = `
      <div class="notice ${action === 'hold_reject' ? 'warning' : ''}">${action === 'hold_approve' ? 'Supervisor menyatakan unit masih dapat digunakan dan proses dapat dilanjutkan.' : action === 'hold_reject' ? 'Unit akan dikembalikan ke divisi sebelumnya. Riwayat pengerjaan lama tetap disimpan.' : 'Pastikan hasil QC sudah PASS dan pemeriksaan fisik sudah diselesaikan.'}</div>
      <div class="field"><label>CATATAN KEPUTUSAN</label><textarea name="notes" placeholder="Catatan supervisor (opsional)"></textarea></div>
      ${pdfProofField()}`;
  } else if (action === 'unit_entry_resubmit') {
    const u = state.selectedUnit.unit;
    body = `
      <div class="two-fields">
        <div class="field"><label>JENIS UNIT *</label><select name="jenisUnit" required>${UNIT_TYPES.map(t => `<option value="${t}" ${u.jenis_unit === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
        <div class="field"><label>SERIAL NUMBER *</label><input name="serialNumber" value="${esc(u.serial_number)}" required></div>
      </div>
      <div class="two-fields">
        <div class="field"><label>SERIES UNIT *</label><input name="seriesUnit" value="${esc(u.series_unit || '')}" required></div>
        <div class="field"><label>TYPE UNIT *</label><input name="typeUnit" value="${esc(u.type_unit || u.model || '')}" required></div>
      </div>
      <div class="field"><label>CUSTOMER *</label><input name="customer" value="${esc(u.customer || '')}" required></div>
      <div class="field"><label>CATATAN KOREKSI (OPSIONAL)</label><textarea name="notes" placeholder="Catatan perubahan data (opsional)"></textarea></div>
      ${pdfProofField(u.document_name || '')}`;
  } else if (action === 'save_parts') {
    body = `${partsEditor()}${pdfProofField()}`;
  }
  openModal(titleMap[action] || 'Konfirmasi Tindakan', body, `<button class="btn secondary" data-close-modal>Batal</button><button class="btn primary" id="submitActionBtn" data-submit-action="${action}" data-unit="${unitId}">Simpan</button>`);
}
function partsEditor() {
  return `<div class="notice">Isi semua part yang dilepas saat Dismantling. Status yang tersedia: Rebuild, Tidak Ada, atau New. Part wajib yang berstatus Tidak Ada tidak dapat lolos QC Parts.</div>
    <div class="part-edit-row" style="font-size:9px;font-weight:850;color:#7e8b9d"><span>NAMA PART</span><span>STATUS PART</span><span>QTY</span><span>WAJIB</span></div>
    <div id="partRows">${partRow()}</div><button type="button" class="btn secondary small-btn" id="addPartRow">＋ Tambah Part</button>`;
}
function partRow() {
  return `<div class="part-edit-row"><input data-part-name placeholder="Contoh: Thrust Bearing" required><select data-part-status><option value="REBUILD">Rebuild</option><option value="NOT_AVAILABLE">Tidak Ada</option><option value="NEW">New</option></select><input data-part-qty type="number" min="1" value="1"><select data-part-required><option value="1">Ya</option><option value="0">Tidak</option></select></div>`;
}
async function submitAction(action, unitId) {
  const content = $('modalContent');
  const file = content.querySelector('[name="document"]')?.files?.[0];
  const fileError = validatePdfFile(file);
  if (fileError) {
    showMessage(fileError, true);
    return;
  }

  const formData = new FormData();
  formData.append('action', action);

  if (['qc_before', 'qc_after', 'qc_parts'].includes(action)) {
    formData.append('result', content.querySelector('[name=result]').value);
    formData.append('findings', content.querySelector('[name=findings]').value);
  } else if (['report_hold', 'management_return', 'diva_return'].includes(action)) {
    formData.append('reason', content.querySelector('[name=reason]').value);
  } else if (['management_approve', 'diva_approve', 'confirm_dismantling_receipt', 'complete_work', 'hold_approve', 'hold_reject', 'supervisor_approve'].includes(action)) {
    const notesEl = content.querySelector('[name=notes]');
    if (notesEl) formData.append('notes', notesEl.value);
  } else if (action === 'unit_entry_resubmit') {
    formData.append('jenisUnit', content.querySelector('[name=jenisUnit]').value);
    formData.append('serialNumber', content.querySelector('[name=serialNumber]').value);
    formData.append('seriesUnit', content.querySelector('[name=seriesUnit]').value);
    formData.append('typeUnit', content.querySelector('[name=typeUnit]').value);
    formData.append('customer', content.querySelector('[name=customer]').value);
    const notesEl = content.querySelector('[name=notes]');
    if (notesEl) formData.append('notes', notesEl.value);
  } else if (action === 'save_parts') {
    const parts = [...content.querySelectorAll('.part-edit-row')]
      .filter(row => row.querySelector('[data-part-name]'))
      .map(row => ({
        name: row.querySelector('[data-part-name]').value.trim(),
        status: row.querySelector('[data-part-status]').value,
        quantity: Number(row.querySelector('[data-part-qty]').value),
        required: row.querySelector('[data-part-required]').value === '1'
      }));
    formData.append('parts', JSON.stringify(parts));
  }

  if (file && file.size > 0) {
    formData.append('document', file);
  }

  try {
    const result = await api(`/api/units/${unitId}/actions`, { method: 'POST', body: formData });
    closeModal();
    showMessage(result.message);
    await openUnit(unitId);
    await refreshBehindModal();
  } catch (error) {
    showMessage(error.message, true);
  }
}
async function refreshBehindModal() {
  const page=state.page;
  const root=$('pageContent');
  try {
    if(page==='dashboard') await renderDashboard(root);
    else if(page==='units'||page==='approvals'||page==='qc'||page==='work'||page==='holds') await renderUnitList(root,page);
  } catch(error) { showMessage(error.message,true); }
}
async function changePasswordModal() {
  openModal('Ubah Password',`<div class="field"><label>PASSWORD LAMA</label><input name="oldPassword" type="password" required></div><div class="field"><label>PASSWORD BARU (MINIMAL 10 KARAKTER)</label><input name="newPassword" type="password" minlength="10" required></div><div class="field"><label>ULANGI PASSWORD BARU</label><input name="confirmPassword" type="password" minlength="10" required></div>`,`<button class="btn secondary" data-close-modal>Batal</button><button class="btn primary" id="changePasswordSubmit">Ubah Password</button>`);
}
async function handleChangePassword() {
  const oldPassword=$('modalContent').querySelector('[name=oldPassword]').value;
  const newPassword=$('modalContent').querySelector('[name=newPassword]').value;
  const confirmPassword=$('modalContent').querySelector('[name=confirmPassword]').value;
  if(newPassword!==confirmPassword){showMessage('Konfirmasi password baru tidak sama.',true);return;}
  try{const result=await api('/api/auth/change-password',{method:'POST',body:JSON.stringify({oldPassword,newPassword})});closeModal();showMessage(result.message);}
  catch(error){showMessage(error.message,true);}
}

$('loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  $('loginError').textContent='';
  const payload=Object.fromEntries(new FormData(event.currentTarget).entries());
  try { const data=await api('/api/auth/login',{method:'POST',body:JSON.stringify(payload)}); showApp(data.user,data.csrfToken); }
  catch(error){ $('loginError').textContent=error.message; }
});
$('logoutBtn').addEventListener('click',async()=>{try{await api('/api/auth/logout',{method:'POST',body:'{}'});}catch(e){}showLogin();});
$('changePasswordBtn').addEventListener('click',changePasswordModal);
$('mainNav').addEventListener('click',event=>{const button=event.target.closest('[data-nav]');if(button)loadPage(button.dataset.nav);});
$('pageContent').addEventListener('click',async event=>{
  const unitButton=event.target.closest('[data-open-unit]');
  if(unitButton){openUnit(unitButton.dataset.openUnit);return;}
  const navButton=event.target.closest('[data-nav]');
  if(navButton){loadPage(navButton.dataset.nav);return;}
  const toggle=event.target.closest('[data-toggle-user]');
  if(toggle){toggleUser(toggle.dataset.toggleUser,toggle.dataset.active);return;}
});
$('modalRoot').addEventListener('click',event=>{
  if(event.target.closest('[data-close-modal]')){closeModal();return;}
  const submit=event.target.closest('[data-submit-action]');
  if(submit){submitAction(submit.dataset.submitAction,submit.dataset.unit);return;}
  if(event.target.id==='addPartRow'){$('partRows').insertAdjacentHTML('beforeend',partRow());return;}
  if(event.target.id==='changePasswordSubmit'){handleChangePassword();return;}
  const action=event.target.closest('[data-action]');
  if(action){actionModal(action.dataset.action,action.dataset.unit);return;}
});

(async function init(){
  try { const data=await api('/api/auth/me');showApp(data.user,data.csrfToken); }
  catch(error) { showLogin(); }
})();