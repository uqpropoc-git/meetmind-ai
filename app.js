/**
 * ============================================================================
 * MEETMIND AI - FRONTEND PWA APPLICATION ENGINE
 * Fitur: API Bridge, IndexedDB Offline Draft, Web Audio Compressor & Chunker,
 *        Interactive Transcript & Speaker Editor, AI Minutes & PDF Exporter
 * ============================================================================
 */

const STATE = {
  gasUrl: localStorage.getItem('meetmind_gas_url') || '',
  token: sessionStorage.getItem('meetmind_token') || '',
  user: JSON.parse(sessionStorage.getItem('meetmind_user') || 'null'),
  currentRoute: 'dashboard',
  activeMeetingId: null,
  activeMeetingData: null,
  idleSecondsLeft: 600, // 10 menit idle timeout (Bab 15.1 PRD)
  idleInterval: null,
  deferredPrompt: null,
  audioBlobUrl: null
};

// ============================================================================
// 1. INITIALIZATION & PWA LIFECYCLE
// ============================================================================
document.addEventListener('DOMContentLoaded', () => {
  lucide.createIcons();
  registerServiceWorker();
  setupNetworkListeners();
  setupIdleTracker();
  bindAuthEvents();

  document.getElementById('gasUrlInput').value = STATE.gasUrl;

  if (STATE.token && STATE.user) {
    enterAppShell();
  }
});

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(err => console.warn('SW gagal:', err));
  }
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    STATE.deferredPrompt = e;
    const btn = document.getElementById('installPwaBtn');
    if (btn) {
      btn.classList.remove('hidden');
      btn.onclick = async () => {
        STATE.deferredPrompt.prompt();
        await STATE.deferredPrompt.userChoice;
        STATE.deferredPrompt = null;
        btn.classList.add('hidden');
      };
    }
  });
}

function setupNetworkListeners() {
  const updateStatus = () => {
    const online = navigator.onLine;
    const banner = document.getElementById('offlineBanner');
    const badge = document.getElementById('connectionBadge');
    if (online) {
      banner.classList.add('hidden');
      badge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/30';
      badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span> Online';
    } else {
      banner.classList.remove('hidden');
      badge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-400 border border-amber-500/30';
      badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span> Offline Draft';
    }
  };
  window.addEventListener('online', updateStatus);
  window.addEventListener('offline', updateStatus);
  updateStatus();
}

// ============================================================================
// 2. IDLE SESSION TIMEOUT (10 MENIT - BAB 15.1 PRD)
// ============================================================================
function setupIdleTracker() {
  const resetTimer = () => { STATE.idleSecondsLeft = 600; };
  ['mousemove', 'keydown', 'click', 'touchstart'].forEach(evt =>
    document.addEventListener(evt, resetTimer, { passive: true })
  );

  STATE.idleInterval = setInterval(() => {
    if (!STATE.token) return;
    STATE.idleSecondsLeft--;
    const mins = String(Math.floor(STATE.idleSecondsLeft / 60)).padStart(2, '0');
    const secs = String(STATE.idleSecondsLeft % 60).padStart(2, '0');
    const el = document.getElementById('idleTimerDisplay');
    if (el) el.textContent = `${mins}:${secs}`;

    if (STATE.idleSecondsLeft <= 0) {
      performLogout(true);
    }
  }, 1000);
}

// ============================================================================
// 3. INDEXEDDB OFFLINE DRAFT STORAGE (BAB 13.1 PRD)
// ============================================================================
const OfflineDB = {
  dbName: 'MeetMindOfflineDB',
  version: 1,
  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, this.version);
      req.onupgradeneeded = e => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('drafts')) {
          db.createObjectStore('drafts', { keyPath: 'meeting_id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },
  async saveDraft(meetingId, data) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', 'readwrite');
      tx.objectStore('drafts').put({ meeting_id: meetingId, payload: data, saved_at: new Date().toISOString() });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  },
  async getDraft(meetingId) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', 'readonly');
      const req = tx.objectStore('drafts').get(meetingId);
      req.onsuccess = () => resolve(req.result ? req.result.payload : null);
      req.onerror = () => reject(req.error);
    });
  },
  async clearAll() {
    const db = await this.open();
    const tx = db.transaction('drafts', 'readwrite');
    tx.objectStore('drafts').clear();
  }
};

// ============================================================================
// 4. API BRIDGE (GITHUB PAGES <-> GOOGLE APPS SCRIPT + SANDBOX FALLBACK)
// ============================================================================
async function apiCall(action, data = {}) {
  // Jika GAS URL belum dikonfigurasi, gunakan Sandbox Mode lokal agar aplikasi tetap fungsional
  if (!STATE.gasUrl) {
    return sandboxApiHandler(action, data);
  }

  if (!navigator.onLine) {
    throw new Error('Koneksi internet terputus. Operasi ini membutuhkan koneksi ke server.');
  }

  const res = await fetch(STATE.gasUrl, {
    method: 'POST',
    // Gunakan text/plain agar browser tidak memicu preflight OPTIONS CORS ke GAS
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action,
      token: STATE.token,
      request_id: 'REQ-' + Date.now(),
      data
    })
  });

  const json = await res.json();
  if (json.code === 'SESSION_EXPIRED') {
    performLogout(true);
    throw new Error(json.message);
  }
  if (!json.success) {
    throw new Error(json.message || 'Permintaan gagal diproses.');
  }
  return json;
}

// Sandbox Storage untuk pengujian langsung di GitHub Pages tanpa setup GAS terlebih dahulu
function sandboxApiHandler(action, data) {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      const db = JSON.parse(localStorage.getItem('meetmind_sandbox_db') || '{"meetings":[],"details":{}}');

      if (action === 'auth.login') {
        if (data.username && data.password) {
          resolve({
            success: true,
            data: {
              token: 'SANDBOX-TOKEN-' + Date.now(),
              user: { user_id: 'USR-001', username: data.username, full_name: 'Luky Galih (Sandbox Admin)', role_id: 'ROLE_SUPERADMIN' }
            }
          });
        } else {
          reject(new Error('Username/password wajib diisi'));
        }
        return;
      }

      if (action === 'dashboard.stats') {
        resolve({
          success: true,
          data: {
            total_meetings: db.meetings.length,
            total_audio_minutes: db.meetings.length * 45,
            total_transcript_segments: db.meetings.length * 12,
            total_minutes: db.meetings.filter(m => m.status === 'Reviewing' || m.status === 'Completed').length,
            approved_minutes: db.meetings.filter(m => m.status === 'Completed').length,
            open_action_items: db.meetings.length * 2,
            estimated_hours_saved: (db.meetings.length * 2.5).toFixed(1),
            recent_meetings: db.meetings.slice(-5).reverse()
          }
        });
        return;
      }

      if (action === 'meeting.list') {
        resolve({ success: true, data: { meetings: [...db.meetings].reverse() } });
        return;
      }

      if (action === 'meeting.create') {
        const id = `MTG-${(data.meeting_date || '2026-12-15').replace(/-/g, '')}-${String(db.meetings.length + 1).padStart(3, '0')}`;
        const mtg = { meeting_id: id, ...data, status: 'Draft', created_at: new Date().toISOString() };
        db.meetings.push(mtg);
        db.details[id] = { meeting: mtg, transcripts: [], speakers: [], minutes: null, approvals: [] };
        localStorage.setItem('meetmind_sandbox_db', JSON.stringify(db));
        resolve({ success: true, message: 'Meeting dibuat (Sandbox)', data: { meeting_id: id } });
        return;
      }

      if (action === 'meeting.detail') {
        const det = db.details[data.meeting_id];
        if (!det) return reject(new Error('Meeting tidak ditemukan'));
        resolve({ success: true, data: det });
        return;
      }

      if (action === 'audio.uploadChunk') {
        const det = db.details[data.meeting_id];
        if (det) {
          det.meeting.status = 'Uploaded';
          const mIdx = db.meetings.findIndex(m => m.meeting_id === data.meeting_id);
          if (mIdx >= 0) db.meetings[mIdx].status = 'Uploaded';
          localStorage.setItem('meetmind_sandbox_db', JSON.stringify(db));
        }
        resolve({ success: true, message: `Segmen ${data.segment_number}/${data.total_segments} tersimpan.` });
        return;
      }

      if (action === 'transcription.start') {
        const det = db.details[data.meeting_id];
        det.speakers = [
          { raw_label: 'Speaker 1', display_name: det.meeting.chairman || 'Pimpinan Rapat', role_title: 'Ketua' },
          { raw_label: 'Speaker 2', display_name: 'Koordinator Operasional', role_title: 'Peserta' }
        ];
        det.transcripts = [
          { transcript_id: 'TRN-1', speaker_id: 'Speaker 1', start_time: '00:00:00', end_time: '00:00:22', transcript_text: 'Selamat pagi, agenda rapat hari ini adalah evaluasi kesiapan infrastruktur dan penetapan jadwal implementasi sistem baru.', confidence: 0.96 },
          { transcript_id: 'TRN-2', speaker_id: 'Speaker 2', start_time: '00:00:23', end_time: '00:00:51', transcript_text: 'Selamat pagi. Progres integrasi backend dan pengujian jaringan sudah mencapai 90 persen, namun masih perlu finalisasi SOP keamanan akses.', confidence: 0.94 },
          { transcript_id: 'TRN-3', speaker_id: 'Speaker 1', start_time: '00:00:52', end_time: '00:01:18', transcript_text: 'Baik, diputuskan bahwa Go-Live dilaksanakan Senin pekan depan. Tolong tim IT selesaikan dokumen SOP keamanan maksimal hari Kamis pukul 16.00.', confidence: 0.98 }
        ];
        det.meeting.status = 'Transcribed';
        const mIdx = db.meetings.findIndex(m => m.meeting_id === data.meeting_id);
        if (mIdx >= 0) db.meetings[mIdx].status = 'Transcribed';
        localStorage.setItem('meetmind_sandbox_db', JSON.stringify(db));
        resolve({ success: true, message: 'Transkripsi STT selesai' });
        return;
      }

      if (action === 'transcription.update') {
        const det = db.details[data.meeting_id];
        det.transcripts = data.segments;
        det.speakers = data.speakers;
        localStorage.setItem('meetmind_sandbox_db', JSON.stringify(db));
        resolve({ success: true, message: 'Transkrip diperbarui' });
        return;
      }

      if (action === 'minutes.generate') {
        const det = db.details[data.meeting_id];
        det.minutes = {
          meeting_info: {
            title: det.meeting.meeting_title,
            date: det.meeting.meeting_date,
            location: det.meeting.location,
            chairperson: det.meeting.chairman,
            secretary: det.meeting.secretary
          },
          executive_summary: 'Rapat mengevaluasi kesiapan infrastruktur yang telah mencapai 90% dan menetapkan jadwal Go-Live sistem pada Senin pekan depan dengan syarat penyelesaian SOP keamanan.',
          agenda: [det.meeting.agenda || 'Evaluasi Infrastruktur & Jadwal Go-Live'],
          discussions: det.transcripts.map(t => `[${t.start_time}] ${t.speaker_id}: ${t.transcript_text}`),
          decisions: ['Pelaksanaan Go-Live sistem baru ditetapkan pada hari Senin pekan depan [00:00:52].'],
          proposals: ['Tidak disebutkan'],
          open_issues: ['Finalisasi SOP keamanan akses sebelum peluncuran [00:00:23].'],
          action_items: [
            { task: 'Menyelesaikan dokumen SOP keamanan akses', owner: 'Tim IT', deadline: 'Hari Kamis pukul 16.00', source_timestamp: '00:00:52', status: 'Open' }
          ],
          conclusion: 'Seluruh peserta rapat menyepakati target penyelesaian dokumen keamanan dan jadwal peluncuran.',
          verification_notes: ['Harap verifikasi nama PIC spesifik pada bagian Tim IT sebelum pengesahan.']
        };
        det.meeting.status = 'Reviewing';
        const mIdx = db.meetings.findIndex(m => m.meeting_id === data.meeting_id);
        if (mIdx >= 0) db.meetings[mIdx].status = 'Reviewing';
        localStorage.setItem('meetmind_sandbox_db', JSON.stringify(db));
        resolve({ success: true, message: 'Risalah AI berhasil disusun' });
        return;
      }

      if (action === 'minutes.update') {
        const det = db.details[data.meeting_id];
        det.minutes = data.minutes_json;
        localStorage.setItem('meetmind_sandbox_db', JSON.stringify(db));
        resolve({ success: true, message: 'Draft risalah disimpan' });
        return;
      }

      if (action === 'minutes.approve') {
        const det = db.details[data.meeting_id];
        const status = data.decision === 'Approved' ? 'Completed' : 'Revision';
        det.meeting.status = status;
        det.approvals.push({ action: data.decision, notes: data.notes, timestamp: new Date().toISOString() });
        const mIdx = db.meetings.findIndex(m => m.meeting_id === data.meeting_id);
        if (mIdx >= 0) db.meetings[mIdx].status = status;
        localStorage.setItem('meetmind_sandbox_db', JSON.stringify(db));
        resolve({ success: true, message: `Status diperbarui: ${status}` });
        return;
      }

      resolve({ success: true, data: { users: [{ user_id: 'USR-001', username: 'admin', full_name: 'Administrator Utama', email: 'admin@meetmind.local', role_id: 'ROLE_SUPERADMIN', is_active: true }] } });
    }, 350);
  });
}

// ============================================================================
// 5. AUTHENTICATION & NAVIGATION
// ============================================================================
function bindAuthEvents() {
  document.getElementById('toggleGasConfigBtn').onclick = () => {
    document.getElementById('gasConfigBox').classList.toggle('hidden');
  };

  document.getElementById('loginForm').onsubmit = async e => {
    e.preventDefault();
    const btn = document.getElementById('loginSubmitBtn');
    const urlVal = document.getElementById('gasUrlInput').value.trim();
    STATE.gasUrl = urlVal;
    localStorage.setItem('meetmind_gas_url', urlVal);

    btn.disabled = true;
    btn.innerHTML = '<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i> Mengautentikasi...';
    lucide.createIcons();

    try {
      const res = await apiCall('auth.login', {
        username: document.getElementById('loginUsername').value.trim(),
        password: document.getElementById('loginPassword').value
      });
      STATE.token = res.data.token;
      STATE.user = res.data.user;
      sessionStorage.setItem('meetmind_token', STATE.token);
      sessionStorage.setItem('meetmind_user', JSON.stringify(STATE.user));
      enterAppShell();
    } catch (err) {
      Swal.fire({ icon: 'error', title: 'Login Gagal', text: err.message, background: '#0f172a', color: '#fff' });
    } finally {
      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="log-in" class="w-4 h-4"></i> Masuk ke Workspace';
      lucide.createIcons();
    }
  };

  document.getElementById('logoutBtn').onclick = () => performLogout(false);

  document.querySelectorAll('.nav-btn, .mob-nav-btn').forEach(btn => {
    btn.onclick = () => navigateTo(btn.dataset.route);
  });
}

function enterAppShell() {
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  document.getElementById('sidebarUserName').textContent = STATE.user.full_name;
  document.getElementById('sidebarUserRole').textContent = STATE.user.role_id.replace('ROLE_', '');

  // Sembunyikan menu User Management untuk non-admin (validasi tetap di backend)
  if (!['ROLE_SUPERADMIN', 'ROLE_ADMIN'].includes(STATE.user.role_id)) {
    document.getElementById('navUsersBtn').classList.add('hidden');
  }

  navigateTo('dashboard');
}

async function performLogout(isTimeout = false) {
  if (STATE.token && navigator.onLine) {
    try { await apiCall('auth.logout', {}); } catch (e) {}
  }
  STATE.token = '';
  STATE.user = null;
  sessionStorage.clear();
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('loginView').classList.remove('hidden');

  if (isTimeout) {
    Swal.fire({
      icon: 'warning',
      title: 'Sesi Berakhir (Idle 10 Menit)',
      text: 'Demi keamanan dokumen rapat, sesi Anda telah otomatis ditutup.',
      background: '#0f172a',
      color: '#fff'
    });
  }
}

function navigateTo(route, params = {}) {
  STATE.currentRoute = route;
  if (params.meetingId) STATE.activeMeetingId = params.meetingId;

  // Update active nav styling
  document.querySelectorAll('.nav-btn').forEach(b => {
    const active = b.dataset.route === route;
    b.className = active
      ? 'nav-btn w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium bg-turquoise-500/15 text-turquoise-400'
      : 'nav-btn w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-300 hover:bg-navy-800';
  });
  document.querySelectorAll('.mob-nav-btn').forEach(b => {
    b.classList.toggle('text-turquoise-400', b.dataset.route === route);
    b.classList.toggle('text-slate-400', b.dataset.route !== route);
  });

  const titles = {
    dashboard: ['Dashboard Analitik', 'Statistik operasional rapat, durasi audio & efisiensi AI'],
    meetings: ['Daftar & Arsip Meeting', 'Kelola seluruh jadwal, rekaman, transkrip & status risalah'],
    create: ['Buat Meeting Baru', 'Inisiasi metadata rapat sebelum mengunggah rekaman audio'],
    workspace: ['Workspace Transkrip & Risalah', 'Upload audio, kompresi, koreksi transkrip, AI minutes & approval'],
    users: ['Manajemen Pengguna & Role', 'Kontrol akses berbasis peran (RBAC)'],
    settings: ['Pengaturan Sistem & PWA', 'Konfigurasi koneksi backend, retensi cache lokal & profil']
  };

  document.getElementById('pageTitle').textContent = titles[route][0];
  document.getElementById('pageSubtitle').textContent = titles[route][1];

  const container = document.getElementById('viewContainer');
  container.innerHTML = `<div class="flex items-center justify-center py-20 text-turquoise-400"><i data-lucide="loader-2" class="w-8 h-8 animate-spin"></i></div>`;
  lucide.createIcons();

  if (route === 'dashboard') renderDashboard();
  else if (route === 'meetings') renderMeetingsList();
  else if (route === 'create') renderCreateMeeting();
  else if (route === 'workspace') renderWorkspace();
  else if (route === 'users') renderUsersManagement();
  else if (route === 'settings') renderSettings();
}

// ============================================================================
// 6. VIEW: DASHBOARD ANALYTICS (BAB 17 PRD)
// ============================================================================
async function renderDashboard() {
  const container = document.getElementById('viewContainer');
  try {
    const res = await apiCall('dashboard.stats');
    const s = res.data;

    container.innerHTML = `
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div class="glass-card p-5 rounded-2xl">
          <div class="flex items-center justify-between text-slate-400 text-xs mb-2">
            <span>Total Meeting</span><i data-lucide="calendar" class="w-4 h-4 text-turquoise-400"></i>
          </div>
          <div class="text-2xl font-bold text-white">${s.total_meetings}</div>
          <div class="text-[11px] text-slate-400 mt-1">${s.approved_minutes} risalah disetujui</div>
        </div>
        <div class="glass-card p-5 rounded-2xl">
          <div class="flex items-center justify-between text-slate-400 text-xs mb-2">
            <span>Durasi Audio Diproses</span><i data-lucide="clock" class="w-4 h-4 text-turquoise-400"></i>
          </div>
          <div class="text-2xl font-bold text-white">${s.total_audio_minutes} <span class="text-sm font-normal text-slate-400">mnt</span></div>
          <div class="text-[11px] text-emerald-400 mt-1">Profil Opus 16kHz Mono</div>
        </div>
        <div class="glass-card p-5 rounded-2xl">
          <div class="flex items-center justify-between text-slate-400 text-xs mb-2">
            <span>Action Items Terbuka</span><i data-lucide="check-square" class="w-4 h-4 text-amber-400"></i>
          </div>
          <div class="text-2xl font-bold text-white">${s.open_action_items}</div>
          <div class="text-[11px] text-slate-400 mt-1">Tindak lanjut teridentifikasi</div>
        </div>
        <div class="glass-card p-5 rounded-2xl">
          <div class="flex items-center justify-between text-slate-400 text-xs mb-2">
            <span>Estimasi Waktu Dihemat</span><i data-lucide="sparkles" class="w-4 h-4 text-turquoise-400"></i>
          </div>
          <div class="text-2xl font-bold text-turquoise-400">${s.estimated_hours_saved} <span class="text-sm font-normal text-slate-400">jam</span></div>
          <div class="text-[11px] text-slate-400 mt-1">Dibandingkan transkrip manual</div>
        </div>
      </div>

      <div class="glass-card rounded-2xl p-6">
        <div class="flex items-center justify-between mb-4">
          <h3 class="font-bold text-white flex items-center gap-2">
            <i data-lucide="history" class="w-4 h-4 text-turquoise-400"></i> Meeting Terbaru
          </h3>
          <button onclick="navigateTo('meetings')" class="text-xs text-turquoise-400 hover:underline">Lihat Semua →</button>
        </div>
        ${s.recent_meetings.length === 0 ? `
          <div class="text-center py-10 text-slate-400 text-sm">
            Belum ada data meeting. Klik <b>Meeting Baru</b> untuk memulai siklus kerja.
          </div>
        ` : `
          <div class="overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead class="text-xs uppercase text-slate-400 border-b border-slate-800">
                <tr>
                  <th class="py-3 px-2">ID Meeting</th>
                  <th class="py-3 px-2">Judul Rapat</th>
                  <th class="py-3 px-2">Tanggal</th>
                  <th class="py-3 px-2">Status</th>
                  <th class="py-3 px-2 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-800/60">
                ${s.recent_meetings.map(m => `
                  <tr class="hover:bg-navy-800/40">
                    <td class="py-3 px-2 font-mono text-xs text-turquoise-400">${m.meeting_id}</td>
                    <td class="py-3 px-2 font-medium text-white">${escapeHtml(m.meeting_title)}</td>
                    <td class="py-3 px-2 text-slate-400 text-xs">${m.meeting_date}</td>
                    <td class="py-3 px-2">${renderStatusBadge(m.status)}</td>
                    <td class="py-3 px-2 text-right">
                      <button onclick="navigateTo('workspace', { meetingId: '${m.meeting_id}' })"
                        class="px-3 py-1.5 rounded-lg bg-turquoise-500/15 text-turquoise-400 hover:bg-turquoise-500 hover:text-navy-950 text-xs font-semibold transition">
                        Buka Workspace
                      </button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    `;
    lucide.createIcons();
  } catch (err) {
    container.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm">${err.message}</div>`;
  }
}

// ============================================================================
// 7. VIEW: MEETINGS LIST & ARCHIVE
// ============================================================================
async function renderMeetingsList() {
  const container = document.getElementById('viewContainer');
  try {
    const res = await apiCall('meeting.list');
    const meetings = res.data.meetings;

    container.innerHTML = `
      <div class="glass-card rounded-2xl p-6 space-y-4">
        <div class="flex flex-col sm:flex-row gap-3 justify-between">
          <input type="text" id="searchMeetingInput" placeholder="Cari judul, ID meeting, atau pimpinan rapat..."
            class="w-full sm:w-80 px-4 py-2 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none" />
          <select id="filterStatusSelect" class="px-4 py-2 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none">
            <option value="">Semua Status</option>
            <option value="Draft">Draft</option>
            <option value="Uploaded">Uploaded</option>
            <option value="Transcribed">Transcribed</option>
            <option value="Reviewing">Reviewing</option>
            <option value="Completed">Completed (Approved)</option>
          </select>
        </div>

        <div id="meetingsTableWrapper" class="overflow-x-auto">
          ${buildMeetingsTable(meetings)}
        </div>
      </div>
    `;
    lucide.createIcons();

    const applyFilter = () => {
      const q = document.getElementById('searchMeetingInput').value.toLowerCase();
      const st = document.getElementById('filterStatusSelect').value;
      const filtered = meetings.filter(m =>
        (!st || m.status === st) &&
        (String(m.meeting_title).toLowerCase().includes(q) || String(m.meeting_id).toLowerCase().includes(q))
      );
      document.getElementById('meetingsTableWrapper').innerHTML = buildMeetingsTable(filtered);
      lucide.createIcons();
    };

    document.getElementById('searchMeetingInput').oninput = applyFilter;
    document.getElementById('filterStatusSelect').onchange = applyFilter;
  } catch (err) {
    container.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 text-rose-300 text-sm">${err.message}</div>`;
  }
}

function buildMeetingsTable(list) {
  if (!list.length) return `<div class="text-center py-10 text-slate-400 text-sm">Tidak ada meeting yang sesuai filter.</div>`;
  return `
    <table class="w-full text-left text-sm">
      <thead class="text-xs uppercase text-slate-400 border-b border-slate-800">
        <tr>
          <th class="py-3 px-2">ID</th>
          <th class="py-3 px-2">Judul & Agenda</th>
          <th class="py-3 px-2">Waktu & Lokasi</th>
          <th class="py-3 px-2">Pimpinan / Notulis</th>
          <th class="py-3 px-2">Status</th>
          <th class="py-3 px-2 text-right">Aksi</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-slate-800/60">
        ${list.map(m => `
          <tr class="hover:bg-navy-800/40">
            <td class="py-3 px-2 font-mono text-xs text-turquoise-400">${m.meeting_id}</td>
            <td class="py-3 px-2">
              <div class="font-semibold text-white">${escapeHtml(m.meeting_title)}</div>
              <div class="text-xs text-slate-400 truncate max-w-xs">${escapeHtml(m.agenda || '-')}</div>
            </td>
            <td class="py-3 px-2 text-xs text-slate-300">${m.meeting_date}<br><span class="text-slate-500">${escapeHtml(m.location || '-')}</span></td>
            <td class="py-3 px-2 text-xs text-slate-300">${escapeHtml(m.chairman || '-')}<br><span class="text-slate-500">Notulis: ${escapeHtml(m.secretary || '-')}</span></td>
            <td class="py-3 px-2">${renderStatusBadge(m.status)}</td>
            <td class="py-3 px-2 text-right">
              <button onclick="navigateTo('workspace', { meetingId: '${m.meeting_id}' })"
                class="px-3 py-1.5 rounded-lg bg-turquoise-500 text-navy-950 font-bold text-xs hover:bg-turquoise-400 transition">
                Kelola
              </button>
            </td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

// ============================================================================
// 8. VIEW: CREATE MEETING
// ============================================================================
function renderCreateMeeting() {
  const today = new Date().toISOString().slice(0, 10);
  const container = document.getElementById('viewContainer');
  container.innerHTML = `
    <div class="glass-card rounded-2xl p-6 max-w-3xl mx-auto">
      <h3 class="text-base font-bold text-white mb-4 flex items-center gap-2">
        <i data-lucide="file-plus" class="w-5 h-5 text-turquoise-400"></i> Form Metadata Rapat
      </h3>
      <form id="createMeetingForm" class="space-y-4">
        <div>
          <label class="block text-xs font-semibold text-slate-400 mb-1">Judul Rapat *</label>
          <input type="text" name="meeting_title" required placeholder="Contoh: Rapat Evaluasi Operasional & Proyek Q4"
            class="w-full px-4 py-2.5 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none" />
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label class="block text-xs font-semibold text-slate-400 mb-1">Tanggal *</label>
            <input type="date" name="meeting_date" required value="${today}"
              class="w-full px-4 py-2.5 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-400 mb-1">Jam Mulai</label>
            <input type="time" name="start_time" value="09:00"
              class="w-full px-4 py-2.5 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-400 mb-1">Jam Selesai</label>
            <input type="time" name="end_time" value="11:00"
              class="w-full px-4 py-2.5 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none" />
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label class="block text-xs font-semibold text-slate-400 mb-1">Lokasi / Ruang</label>
            <input type="text" name="location" placeholder="Ruang Rapat Utama / Zoom"
              class="w-full px-4 py-2.5 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-400 mb-1">Pimpinan Rapat</label>
            <input type="text" name="chairman" value="${escapeHtml(STATE.user.full_name)}"
              class="w-full px-4 py-2.5 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-400 mb-1">Notulis</label>
            <input type="text" name="secretary" value="${escapeHtml(STATE.user.full_name)}"
              class="w-full px-4 py-2.5 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none" />
          </div>
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-400 mb-1">Agenda Rapat</label>
          <textarea name="agenda" rows="2" placeholder="1. Pembukaan&#10;2. Review Progres&#10;3. Penetapan Tindak Lanjut"
            class="w-full px-4 py-2.5 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none"></textarea>
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-400 mb-1">Daftar Peserta (pisahkan dengan koma)</label>
          <input type="text" name="participants_raw" placeholder="Budi Santoso, Siti Aminah, Andi Pratama"
            class="w-full px-4 py-2.5 rounded-xl bg-navy-950 border border-slate-700 text-sm text-white focus:border-turquoise-400 focus:outline-none" />
        </div>
        <div class="pt-2 flex justify-end gap-3">
          <button type="button" onclick="navigateTo('meetings')" class="px-4 py-2.5 rounded-xl bg-navy-800 text-slate-300 text-xs font-semibold">Batal</button>
          <button type="submit" class="px-6 py-2.5 rounded-xl bg-turquoise-500 hover:bg-turquoise-400 text-navy-950 font-bold text-xs flex items-center gap-2">
            <i data-lucide="arrow-right" class="w-4 h-4"></i> Simpan & Lanjut Upload Audio
          </button>
        </div>
      </form>
    </div>
  `;
  lucide.createIcons();

  document.getElementById('createMeetingForm').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = Object.fromEntries(fd.entries());
    payload.participants = (payload.participants_raw || '').split(',').map(s => s.trim()).filter(Boolean);

    try {
      const res = await apiCall('meeting.create', payload);
      navigateTo('workspace', { meetingId: res.data.meeting_id });
    } catch (err) {
      Swal.fire({ icon: 'error', title: 'Gagal', text: err.message, background: '#0f172a', color: '#fff' });
    }
  };
}

// ============================================================================
// 9. VIEW: WORKSPACE (AUDIO COMPRESSION, CHUNK UPLOAD, STT, MINUTES, PDF)
// ============================================================================
async function renderWorkspace() {
  const container = document.getElementById('viewContainer');

  if (!STATE.activeMeetingId) {
    const listRes = await apiCall('meeting.list');
    if (listRes.data.meetings.length === 0) {
      container.innerHTML = `
        <div class="glass-card rounded-2xl p-10 text-center space-y-4">
          <p class="text-slate-300 text-sm">Belum ada meeting aktif. Silakan buat meeting terlebih dahulu.</p>
          <button onclick="navigateTo('create')" class="px-5 py-2.5 rounded-xl bg-turquoise-500 text-navy-950 font-bold text-xs">Buat Meeting Baru</button>
        </div>`;
      return;
    }
    STATE.activeMeetingId = listRes.data.meetings[0].meeting_id;
  }

  try {
    const res = await apiCall('meeting.detail', { meeting_id: STATE.activeMeetingId });
    STATE.activeMeetingData = res.data;
    const { meeting, transcripts, speakers, minutes, approvals } = res.data;

    // Cek apakah ada draft lokal di IndexedDB yang lebih baru
    const localDraft = await OfflineDB.getDraft(meeting.meeting_id);

    container.innerHTML = `
      <!-- HEADER METADATA MEETING -->
      <div class="glass-card rounded-2xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div class="flex items-center gap-2.5 mb-1">
            <span class="font-mono text-xs px-2.5 py-0.5 rounded bg-turquoise-500/15 text-turquoise-400 border border-turquoise-500/30">${meeting.meeting_id}</span>
            ${renderStatusBadge(meeting.status)}
          </div>
          <h3 class="text-lg font-bold text-white">${escapeHtml(meeting.meeting_title)}</h3>
          <p class="text-xs text-slate-400 mt-0.5">${meeting.meeting_date} • ${escapeHtml(meeting.location || '-')} • Pimpinan: ${escapeHtml(meeting.chairman || '-')}</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button onclick="exportMinutesToPDF()" class="px-3.5 py-2 rounded-xl bg-navy-800 hover:bg-navy-700 text-white text-xs font-semibold flex items-center gap-1.5 border border-slate-700">
            <i data-lucide="file-down" class="w-4 h-4 text-turquoise-400"></i> Export PDF
          </button>
          <button onclick="exportMinutesToJSON()" class="px-3.5 py-2 rounded-xl bg-navy-800 hover:bg-navy-700 text-slate-300 text-xs font-semibold flex items-center gap-1.5 border border-slate-700">
            <i data-lucide="braces" class="w-4 h-4"></i> JSON
          </button>
        </div>
      </div>

      <!-- STEP 1: AUDIO UPLOAD, CLIENT-SIDE COMPRESSION & CHUNKING (BAB 6 PRD) -->
      <div class="glass-card rounded-2xl p-6 space-y-4">
        <div class="flex items-center justify-between">
          <h4 class="font-bold text-white text-sm flex items-center gap-2">
            <span class="w-6 h-6 rounded-full bg-turquoise-500 text-navy-950 font-bold text-xs flex items-center justify-center">1</span>
            Upload, Kompresi Browser (16kHz Mono) & Chunking Audio
          </h4>
          <span class="text-[11px] text-slate-400">MP3, WAV, M4A, OGG, WebM</span>
        </div>

        <div class="p-3 rounded-xl bg-navy-950/80 border border-slate-800 text-xs text-slate-300 flex items-start gap-2.5">
          <i data-lucide="shield-check" class="w-4 h-4 text-turquoise-400 shrink-0 mt-0.5"></i>
          <span><b>Persetujuan Rekaman (Bab 15.4):</b> Pastikan Anda berwenang memproses rekaman ini dan peserta rapat telah diinformasikan bahwa audio diproses menggunakan layanan AI eksternal.</span>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
          <label class="border-2 border-dashed border-slate-700 hover:border-turquoise-400 rounded-2xl p-6 text-center cursor-pointer transition bg-navy-950/50">
            <input type="file" id="audioFileInput" accept="audio/*" class="hidden" />
            <i data-lucide="upload-cloud" class="w-8 h-8 text-turquoise-400 mx-auto mb-2"></i>
            <div class="text-sm font-semibold text-white">Pilih atau Seret File Rekaman Rapat</div>
            <div class="text-xs text-slate-400 mt-1">Otomatis dikompresi ke profil suara 16kHz Mono & dipecah per segmen</div>
          </label>

          <div id="audioAnalysisPanel" class="p-4 rounded-xl bg-navy-950 border border-slate-800 space-y-2.5 text-xs">
            <div class="text-slate-400">Belum ada file dipilih. Anda juga dapat langsung menjalankan simulasi STT jika sedang menguji alur.</div>
          </div>
        </div>

        <div id="uploadProgressBox" class="hidden space-y-2">
          <div class="flex justify-between text-xs">
            <span id="uploadProgressLabel" class="text-turquoise-400 font-medium">Memproses audio...</span>
            <span id="uploadProgressPct" class="font-mono text-white">0%</span>
          </div>
          <div class="w-full h-2 bg-navy-950 rounded-full overflow-hidden">
            <div id="uploadProgressBar" class="h-full bg-turquoise-500 transition-all duration-300" style="width: 0%"></div>
          </div>
        </div>

        <div class="flex flex-wrap gap-3 pt-1">
          <button id="startUploadBtn" disabled class="px-4 py-2 rounded-xl bg-turquoise-500 disabled:opacity-40 text-navy-950 font-bold text-xs flex items-center gap-1.5">
            <i data-lucide="cloud-upload" class="w-4 h-4"></i> Kompres & Unggah ke Drive
          </button>
          <button id="runSttBtn" class="px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-bold text-xs flex items-center gap-1.5">
            <i data-lucide="cpu" class="w-4 h-4"></i> Jalankan Speech-to-Text (STT)
          </button>
        </div>
      </div>

      <!-- STEP 2: EDITOR TRANSKRIP & MANAJEMEN SPEAKER (BAB 7.3 PRD) -->
      <div class="glass-card rounded-2xl p-6 space-y-4">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h4 class="font-bold text-white text-sm flex items-center gap-2">
            <span class="w-6 h-6 rounded-full bg-turquoise-500 text-navy-950 font-bold text-xs flex items-center justify-center">2</span>
            Editor Transkrip & Pemetaan Pembicara (Verifikasi Manusia)
          </h4>
          <div class="flex gap-2">
            <button id="saveTranscriptBtn" class="px-3.5 py-1.5 rounded-xl bg-navy-800 hover:bg-navy-700 text-turquoise-400 border border-turquoise-500/30 text-xs font-semibold">
              Simpan Koreksi Transkrip
            </button>
            <button id="generateMinutesBtn" class="px-4 py-1.5 rounded-xl bg-turquoise-500 hover:bg-turquoise-400 text-navy-950 font-bold text-xs flex items-center gap-1.5">
              <i data-lucide="sparkles" class="w-3.5 h-3.5"></i> Susun Risalah AI
            </button>
          </div>
        </div>

        ${STATE.audioBlobUrl ? `<audio id="workspaceAudioPlayer" controls src="${STATE.audioBlobUrl}" class="w-full h-10 rounded-lg"></audio>` : ''}

        <!-- Speaker Mapping -->
        ${speakers.length > 0 ? `
          <div class="p-3 rounded-xl bg-navy-950 border border-slate-800">
            <div class="text-[11px] font-semibold uppercase text-slate-400 mb-2">Pemetaan Nama Pembicara</div>
            <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
              ${speakers.map((sp, idx) => `
                <div class="flex items-center gap-2 bg-navy-900 p-2 rounded-lg border border-slate-800">
                  <span class="text-[11px] font-mono text-turquoise-400 shrink-0">${sp.raw_label}:</span>
                  <input type="text" data-spk-idx="${idx}" value="${escapeHtml(sp.display_name)}"
                    class="spk-name-input w-full bg-transparent text-xs text-white focus:outline-none border-b border-slate-700 focus:border-turquoise-400" />
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <!-- Transcript Segments -->
        <div id="transcriptSegmentsList" class="space-y-2.5 max-h-96 overflow-y-auto scrollbar-thin pr-1">
          ${transcripts.length === 0 ? `
            <div class="text-center py-8 text-slate-400 text-xs">Belum ada segmen transkrip. Unggah audio lalu klik <b>Jalankan Speech-to-Text (STT)</b>.</div>
          ` : transcripts.map((t, idx) => `
            <div class="p-3 rounded-xl bg-navy-950/90 border border-slate-800 hover:border-slate-700 transition space-y-1.5">
              <div class="flex items-center justify-between text-[11px]">
                <div class="flex items-center gap-2">
                  <button onclick="seekAudio('${t.start_time}')" class="font-mono px-2 py-0.5 rounded bg-navy-800 text-turquoise-400 hover:bg-turquoise-500 hover:text-navy-950 transition" title="Putar dari timestamp ini">
                    ▶ ${t.start_time} - ${t.end_time}
                  </button>
                  <select data-trn-idx="${idx}" class="trn-spk-select bg-navy-900 border border-slate-700 rounded px-2 py-0.5 text-slate-200 text-[11px]">
                    ${(speakers.length ? speakers : [{ raw_label: 'Speaker 1' }, { raw_label: 'Speaker 2' }]).map(s =>
                      `<option value="${s.raw_label}" ${t.speaker_id === s.raw_label ? 'selected' : ''}>${s.raw_label}</option>`
                    ).join('')}
                  </select>
                </div>
                <span class="text-slate-500">Conf: ${Math.round((Number(t.confidence) || 0.9) * 100)}%</span>
              </div>
              <textarea data-trn-idx="${idx}" rows="2"
                class="trn-text-input w-full bg-navy-900/60 border border-slate-800 rounded-lg p-2 text-xs text-slate-100 focus:border-turquoise-400 focus:outline-none">${escapeHtml(t.transcript_text)}</textarea>
            </div>
          `).join('')}
        </div>
      </div>

      <!-- STEP 3: EDITOR RISALAH AI & WORKFLOW APPROVAL (BAB 8 & 9 PRD) -->
      <div class="glass-card rounded-2xl p-6 space-y-5">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 class="font-bold text-white text-sm flex items-center gap-2">
              <span class="w-6 h-6 rounded-full bg-turquoise-500 text-navy-950 font-bold text-xs flex items-center justify-center">3</span>
              Editor Risalah Rapat Terstruktur & Pengesahan
            </h4>
            ${localDraft ? `<span class="text-[11px] text-amber-400">Draft offline lokal tersedia di IndexedDB</span>` : ''}
          </div>
          ${minutes ? `
            <div class="flex flex-wrap gap-2">
              <button id="saveOfflineDraftBtn" class="px-3 py-1.5 rounded-xl bg-navy-800 text-slate-300 border border-slate-700 text-xs font-semibold">
                Simpan Draft Offline
              </button>
              <button id="saveMinutesServerBtn" class="px-3.5 py-1.5 rounded-xl bg-turquoise-500/20 text-turquoise-400 border border-turquoise-500/40 text-xs font-semibold">
                Simpan Perubahan ke Server
              </button>
            </div>
          ` : ''}
        </div>

        ${!minutes ? `
          <div class="text-center py-10 text-slate-400 text-xs">
            Risalah belum dibuat. Setelah transkrip diverifikasi, klik <b>Susun Risalah AI</b> di atas.
          </div>
        ` : renderMinutesEditorForm(minutes, meeting.status, approvals)}
      </div>
    `;

    lucide.createIcons();
    bindWorkspaceHandlers(meeting, transcripts, speakers, minutes);
  } catch (err) {
    container.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 text-rose-300 text-sm">${err.message}</div>`;
  }
}

function renderMinutesEditorForm(m, status, approvals) {
  const isLocked = status === 'Completed';
  const disAttr = isLocked ? 'disabled' : '';

  return `
    <div class="space-y-4 text-xs">
      ${isLocked ? `
        <div class="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 flex items-center gap-2">
          <i data-lucide="lock" class="w-4 h-4"></i> Dokumen risalah ini telah berstatus <b>APPROVED / FINAL</b> dan terkunci dari pengeditan.
        </div>
      ` : ''}

      <div>
        <label class="block font-semibold text-turquoise-400 mb-1">1. Ringkasan Eksekutif</label>
        <textarea id="minExecSummary" rows="3" ${disAttr}
          class="w-full p-3 rounded-xl bg-navy-950 border border-slate-800 text-slate-100 focus:border-turquoise-400 focus:outline-none">${escapeHtml(m.executive_summary || '')}</textarea>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label class="block font-semibold text-turquoise-400 mb-1">2. Keputusan Rapat (Satu baris per poin)</label>
          <textarea id="minDecisions" rows="4" ${disAttr}
            class="w-full p-3 rounded-xl bg-navy-950 border border-slate-800 text-slate-100 focus:border-turquoise-400 focus:outline-none">${escapeHtml((m.decisions || []).join('\n'))}</textarea>
        </div>
        <div>
          <label class="block font-semibold text-amber-400 mb-1">3. Usulan & Isu Terbuka</label>
          <textarea id="minOpenIssues" rows="4" ${disAttr}
            class="w-full p-3 rounded-xl bg-navy-950 border border-slate-800 text-slate-100 focus:border-turquoise-400 focus:outline-none">${escapeHtml([...(m.proposals || []), ...(m.open_issues || [])].join('\n'))}</textarea>
        </div>
      </div>

      <div>
        <label class="block font-semibold text-turquoise-400 mb-1.5">4. Daftar Tindak Lanjut (Action Items)</label>
        <div class="overflow-x-auto rounded-xl border border-slate-800">
          <table class="w-full text-left text-xs">
            <thead class="bg-navy-950 text-slate-400">
              <tr>
                <th class="p-2.5">Tugas / Action Item</th>
                <th class="p-2.5">PIC</th>
                <th class="p-2.5">Deadline</th>
                <th class="p-2.5">Timestamp</th>
              </tr>
            </thead>
            <tbody id="actionItemsTableBody" class="divide-y divide-slate-800 bg-navy-900/40">
              ${(m.action_items || []).map((a, i) => `
                <tr>
                  <td class="p-2"><input type="text" ${disAttr} data-act-field="task" data-idx="${i}" value="${escapeHtml(a.task)}" class="w-full bg-transparent text-white focus:outline-none" /></td>
                  <td class="p-2"><input type="text" ${disAttr} data-act-field="owner" data-idx="${i}" value="${escapeHtml(a.owner)}" class="w-full bg-transparent text-turquoise-300 focus:outline-none" /></td>
                  <td class="p-2"><input type="text" ${disAttr} data-act-field="deadline" data-idx="${i}" value="${escapeHtml(a.deadline)}" class="w-full bg-transparent text-slate-300 focus:outline-none" /></td>
                  <td class="p-2 font-mono text-slate-400">${escapeHtml(a.source_timestamp || '-')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <label class="block font-semibold text-turquoise-400 mb-1">5. Kesimpulan & Penutup</label>
        <textarea id="minConclusion" rows="2" ${disAttr}
          class="w-full p-3 rounded-xl bg-navy-950 border border-slate-800 text-slate-100 focus:border-turquoise-400 focus:outline-none">${escapeHtml(m.conclusion || '')}</textarea>
      </div>

      ${(m.verification_notes && m.verification_notes.length) ? `
        <div class="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300">
          <div class="font-bold mb-1">Catatan Verifikasi AI (Harap Diperiksa Notulis):</div>
          <ul class="list-disc list-inside space-y-0.5">
            ${m.verification_notes.map(n => `<li>${escapeHtml(n)}</li>`).join('')}
          </ul>
        </div>
      ` : ''}

      <!-- PANEL APPROVAL PIMPINAN / APPROVER -->
      ${!isLocked ? `
        <div class="pt-4 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3">
          <input type="text" id="approvalNotesInput" placeholder="Catatan review / alasan revisi (opsional)..."
            class="w-full sm:flex-1 px-3.5 py-2 rounded-xl bg-navy-950 border border-slate-700 text-xs text-white" />
          <div class="flex gap-2 w-full sm:w-auto justify-end">
            <button id="requestRevisionBtn" class="px-4 py-2 rounded-xl bg-amber-500/20 text-amber-300 border border-amber-500/30 font-semibold text-xs">
              Minta Revisi
            </button>
            <button id="approveMinutesBtn" class="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-navy-950 font-bold text-xs flex items-center gap-1.5">
              <i data-lucide="check-circle-2" class="w-4 h-4"></i> Setujui & Finalisasi
            </button>
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

// ============================================================================
// 10. CLIENT-SIDE AUDIO ENGINE (WEB AUDIO API RESAMPLER 16KHZ MONO + CHUNKER)
// ============================================================================
function bindWorkspaceHandlers(meeting, transcripts, speakers, minutes) {
  let selectedFile = null;
  let processedChunks = [];

  const fileInput = document.getElementById('audioFileInput');
  const startUploadBtn = document.getElementById('startUploadBtn');

  fileInput.onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    selectedFile = file;

    // Validasi tipe audio (Bab 6.1 PRD)
    if (!file.type.startsWith('audio/') && !file.name.match(/\.(mp3|wav|m4a|aac|ogg|webm)$/i)) {
      Swal.fire({ icon: 'error', title: 'Format Tidak Didukung', text: 'Gunakan format MP3, WAV, M4A, AAC, OGG, atau WebM.', background: '#0f172a', color: '#fff' });
      return;
    }

    if (STATE.audioBlobUrl) URL.revokeObjectURL(STATE.audioBlobUrl);
    STATE.audioBlobUrl = URL.createObjectURL(file);

    const sizeMB = (file.size / (1024 * 1024)).toFixed(2);
    const panel = document.getElementById('audioAnalysisPanel');
    panel.innerHTML = `
      <div class="flex justify-between"><span class="text-slate-400">Nama File:</span><span class="text-white font-semibold truncate max-w-[200px]">${escapeHtml(file.name)}</span></div>
      <div class="flex justify-between"><span class="text-slate-400">Ukuran Asli:</span><span class="text-white font-mono">${sizeMB} MB</span></div>
      <div class="flex justify-between"><span class="text-slate-400">Target Kompresi:</span><span class="text-turquoise-400 font-mono">16 kHz Mono WAV/WebM (Segmentasi 5 mnt)</span></div>
      <div class="text-[11px] text-emerald-400 pt-1">✓ Siap dikompresi & diunggah bertahap</div>
    `;
    startUploadBtn.disabled = false;
  };

  startUploadBtn.onclick = async () => {
    if (!selectedFile) return;
    const progressBox = document.getElementById('uploadProgressBox');
    const progressLabel = document.getElementById('uploadProgressLabel');
    const progressPct = document.getElementById('uploadProgressPct');
    const progressBar = document.getElementById('uploadProgressBar');

    progressBox.classList.remove('hidden');
    startUploadBtn.disabled = true;

    try {
      progressLabel.textContent = 'Mengoptimalkan & memecah segmen audio di browser...';
      progressBar.style.width = '20%';
      progressPct.textContent = '20%';

      // Proses kompresi & chunking via Web Audio API dengan fallback aman jika file > 80MB di RAM mobile
      processedChunks = await compressAndChunkAudio(selectedFile, 300); // 300 detik (5 menit) per segmen

      const total = processedChunks.length;
      for (let i = 0; i < total; i++) {
        const pct = Math.round(25 + ((i + 1) / total) * 75);
        progressLabel.textContent = `Mengunggah segmen ${i + 1} dari ${total} ke Google Drive...`;
        progressBar.style.width = pct + '%';
        progressPct.textContent = pct + '%';

        const base64Data = await blobToBase64(processedChunks[i].blob);
        await apiCall('audio.uploadChunk', {
          meeting_id: meeting.meeting_id,
          file_name: selectedFile.name,
          mime_type: processedChunks[i].blob.type,
          segment_number: i + 1,
          total_segments: total,
          offset_sec: processedChunks[i].offsetSec,
          base64_data: base64Data,
          original_size: selectedFile.size,
          compressed_size: processedChunks.reduce((acc, c) => acc + c.blob.size, 0),
          duration: processedChunks.reduce((acc, c) => acc + c.durationSec, 0),
          is_compressed: processedChunks[i].isCompressed
        });
      }

      Swal.fire({ icon: 'success', title: 'Upload Selesai', text: `${total} segmen audio tersimpan di Google Drive.`, background: '#0f172a', color: '#fff' });
      renderWorkspace();
    } catch (err) {
      Swal.fire({ icon: 'error', title: 'Upload Gagal', text: err.message, background: '#0f172a', color: '#fff' });
      startUploadBtn.disabled = false;
    }
  };

  document.getElementById('runSttBtn').onclick = async () => {
    const btn = document.getElementById('runSttBtn');
    btn.disabled = true;
    btn.innerHTML = '<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i> Memproses STT...';
    lucide.createIcons();

    try {
      const res = await apiCall('transcription.start', { meeting_id: meeting.meeting_id });
      Swal.fire({ icon: 'success', title: 'Transkripsi Selesai', text: res.message, background: '#0f172a', color: '#fff' });
      renderWorkspace();
    } catch (err) {
      Swal.fire({ icon: 'error', title: 'STT Gagal', text: err.message, background: '#0f172a', color: '#fff' });
      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="cpu" class="w-4 h-4"></i> Jalankan Speech-to-Text (STT)';
      lucide.createIcons();
    }
  };

  document.getElementById('saveTranscriptBtn').onclick = async () => {
    const updatedSpeakers = speakers.map((s, idx) => {
      const inp = document.querySelector(`.spk-name-input[data-spk-idx="${idx}"]`);
      return { ...s, display_name: inp ? inp.value.trim() : s.display_name };
    });

    const updatedSegments = transcripts.map((t, idx) => {
      const spkSel = document.querySelector(`.trn-spk-select[data-trn-idx="${idx}"]`);
      const txtInp = document.querySelector(`.trn-text-input[data-trn-idx="${idx}"]`);
      return {
        ...t,
        speaker_id: spkSel ? spkSel.value : t.speaker_id,
        transcript_text: txtInp ? txtInp.value : t.transcript_text
      };
    });

    try {
      await apiCall('transcription.update', {
        meeting_id: meeting.meeting_id,
        speakers: updatedSpeakers,
        segments: updatedSegments
      });
      Swal.fire({ icon: 'success', title: 'Tersimpan', text: 'Koreksi transkrip & nama speaker diperbarui.', timer: 1500, showConfirmButton: false, background: '#0f172a', color: '#fff' });
    } catch (err) {
      Swal.fire({ icon: 'error', title: 'Gagal', text: err.message, background: '#0f172a', color: '#fff' });
    }
  };

  document.getElementById('generateMinutesBtn').onclick = async () => {
    const btn = document.getElementById('generateMinutesBtn');
    btn.disabled = true;
    btn.innerHTML = '<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i> Menyusun Risalah...';
    lucide.createIcons();

    try {
      const res = await apiCall('minutes.generate', { meeting_id: meeting.meeting_id });
      Swal.fire({ icon: 'success', title: 'Risalah AI Siap', text: res.message, background: '#0f172a', color: '#fff' });
      renderWorkspace();
    } catch (err) {
      Swal.fire({ icon: 'error', title: 'Gagal Menyusun Risalah', text: err.message, background: '#0f172a', color: '#fff' });
      btn.disabled = false;
    }
  };

  if (minutes) {
    const collectEditedMinutes = () => {
      const edited = JSON.parse(JSON.stringify(minutes));
      edited.executive_summary = document.getElementById('minExecSummary').value;
      edited.decisions = document.getElementById('minDecisions').value.split('\n').map(s => s.trim()).filter(Boolean);
      edited.open_issues = document.getElementById('minOpenIssues').value.split('\n').map(s => s.trim()).filter(Boolean);
      edited.conclusion = document.getElementById('minConclusion').value;

      document.querySelectorAll('#actionItemsTableBody input').forEach(inp => {
        const idx = Number(inp.dataset.idx);
        const field = inp.dataset.actField;
        if (edited.action_items[idx]) edited.action_items[idx][field] = inp.value;
      });
      return edited;
    };

    const saveOfflineBtn = document.getElementById('saveOfflineDraftBtn');
    if (saveOfflineBtn) {
      saveOfflineBtn.onclick = async () => {
        await OfflineDB.saveDraft(meeting.meeting_id, collectEditedMinutes());
        Swal.fire({ icon: 'success', title: 'Draft Offline Tersimpan', text: 'Disimpan aman di IndexedDB perangkat.', timer: 1500, showConfirmButton: false, background: '#0f172a', color: '#fff' });
      };
    }

    const saveServerBtn = document.getElementById('saveMinutesServerBtn');
    if (saveServerBtn) {
      saveServerBtn.onclick = async () => {
        try {
          await apiCall('minutes.update', { meeting_id: meeting.meeting_id, minutes_json: collectEditedMinutes() });
          Swal.fire({ icon: 'success', title: 'Tersimpan ke Server', timer: 1500, showConfirmButton: false, background: '#0f172a', color: '#fff' });
        } catch (err) {
          Swal.fire({ icon: 'error', title: 'Gagal', text: err.message, background: '#0f172a', color: '#fff' });
        }
      };
    }

    const approveBtn = document.getElementById('approveMinutesBtn');
    if (approveBtn) {
      approveBtn.onclick = async () => {
        const notes = document.getElementById('approvalNotesInput').value;
        try {
          await apiCall('minutes.approve', { meeting_id: meeting.meeting_id, decision: 'Approved', notes });
          Swal.fire({ icon: 'success', title: 'Risalah Disetujui & Dikunci', background: '#0f172a', color: '#fff' });
          renderWorkspace();
        } catch (err) {
          Swal.fire({ icon: 'error', title: 'Gagal', text: err.message, background: '#0f172a', color: '#fff' });
        }
      };
    }

    const revBtn = document.getElementById('requestRevisionBtn');
    if (revBtn) {
      revBtn.onclick = async () => {
        const notes = document.getElementById('approvalNotesInput').value;
        try {
          await apiCall('minutes.approve', { meeting_id: meeting.meeting_id, decision: 'Revision', notes });
          Swal.fire({ icon: 'info', title: 'Dikembalikan untuk Revisi', background: '#0f172a', color: '#fff' });
          renderWorkspace();
        } catch (err) {
          Swal.fire({ icon: 'error', title: 'Gagal', text: err.message, background: '#0f172a', color: '#fff' });
        }
      };
    }
  }
}

/**
 * Kompresi & Pemotongan Audio ke 16kHz Mono menggunakan Web Audio API
 * (Fallback otomatis ke binary chunking jika file terlalu besar untuk RAM perangkat)
 */
async function compressAndChunkAudio(file, segmentSec = 300) {
  // Fallback perangkat RAM terbatas (> 45MB langsung pecah binary 4MB per chunk tanpa decode penuh)
  if (file.size > 45 * 1024 * 1024) {
    const chunkSize = 4 * 1024 * 1024;
    const chunks = [];
    let offset = 0;
    let idx = 0;
    while (offset < file.size) {
      const slice = file.slice(offset, offset + chunkSize);
      chunks.push({ blob: slice, offsetSec: idx * segmentSec, durationSec: segmentSec, isCompressed: false });
      offset += chunkSize;
      idx++;
    }
    return chunks;
  }

  const arrayBuffer = await file.arrayBuffer();
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);

  const targetSampleRate = 16000; // 16kHz optimal untuk STT (Bab 6.3 PRD)
  const totalDuration = audioBuffer.duration;
  const overlapSec = 1.5; // Overlap 1.5 detik menjaga konteks batas segmen (Bab 6.5 PRD)
  const chunks = [];

  for (let start = 0; start < totalDuration; start += segmentSec) {
    const end = Math.min(totalDuration, start + segmentSec + (start + segmentSec < totalDuration ? overlapSec : 0));
    const segDuration = end - start;
    const frameCount = Math.ceil(segDuration * targetSampleRate);

    const offlineCtx = new OfflineAudioContext(1, frameCount, targetSampleRate);
    const source = offlineCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(offlineCtx.destination);
    source.start(0, start, segDuration);

    const renderedBuffer = await offlineCtx.startRendering();
    const wavBlob = encodeMonoWav(renderedBuffer);
    chunks.push({
      blob: wavBlob,
      offsetSec: Math.floor(start),
      durationSec: Math.round(segDuration),
      isCompressed: true
    });
  }

  return chunks;
}

function encodeMonoWav(audioBuffer) {
  const samples = audioBuffer.getChannelData(0);
  const sampleRate = audioBuffer.sampleRate;
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function seekAudio(timestampStr) {
  const player = document.getElementById('workspaceAudioPlayer');
  if (!player) return;
  const parts = timestampStr.split(':').map(Number);
  const sec = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : 0;
  player.currentTime = sec;
  player.play();
}

// ============================================================================
// 11. EXPORT PDF RESMI DENGAN WATERMARK DRAFT (BAB 16 PRD)
// ============================================================================
function exportMinutesToPDF() {
  if (!STATE.activeMeetingData || !STATE.activeMeetingData.minutes) {
    Swal.fire({ icon: 'warning', title: 'Risalah Belum Tersedia', text: 'Susun risalah AI terlebih dahulu sebelum mengekspor PDF.', background: '#0f172a', color: '#fff' });
    return;
  }

  const { meeting, minutes } = STATE.activeMeetingData;
  const isDraft = meeting.status !== 'Completed';

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; color: #1e293b; padding: 32px; position: relative; line-height: 1.5;">
      ${isDraft ? `<div style="position: fixed; top: 40%; left: 20%; font-size: 72px; color: rgba(220, 38, 38, 0.12); transform: rotate(-30deg); font-weight: bold; pointer-events: none;">DRAFT - BELUM DISAHKAN</div>` : ''}
      
      <div style="border-bottom: 3px solid #0f172a; padding-bottom: 12px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center;">
        <div>
          <div style="font-size: 18px; font-weight: bold; color: #0f172a;">RISALAH RAPAT RESMI</div>
          <div style="font-size: 11px; color: #64748b;">Dokumen No: ${meeting.meeting_id} • Status: ${meeting.status.toUpperCase()}</div>
        </div>
        <div style="font-size: 12px; font-weight: bold; color: #0d9488;">MEETMIND AI</div>
      </div>

      <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 12px;">
        <tr><td style="padding: 5px; width: 140px; font-weight: bold;">Judul Rapat</td><td style="padding: 5px;">: ${escapeHtml(meeting.meeting_title)}</td></tr>
        <tr><td style="padding: 5px; font-weight: bold;">Tanggal / Waktu</td><td style="padding: 5px;">: ${meeting.meeting_date} (${meeting.start_time || '-'} - ${meeting.end_time || '-'})</td></tr>
        <tr><td style="padding: 5px; font-weight: bold;">Lokasi</td><td style="padding: 5px;">: ${escapeHtml(meeting.location || '-')}</td></tr>
        <tr><td style="padding: 5px; font-weight: bold;">Pimpinan Rapat</td><td style="padding: 5px;">: ${escapeHtml(meeting.chairman || '-')}</td></tr>
        <tr><td style="padding: 5px; font-weight: bold;">Notulis</td><td style="padding: 5px;">: ${escapeHtml(meeting.secretary || '-')}</td></tr>
      </table>

      <h3 style="font-size: 13px; background: #f1f5f9; padding: 6px 10px; border-left: 4px solid #0d9488;">1. RINGKASAN EKSEKUTIF</h3>
      <p style="font-size: 12px; margin-bottom: 16px;">${escapeHtml(minutes.executive_summary || '-')}</p>

      <h3 style="font-size: 13px; background: #f1f5f9; padding: 6px 10px; border-left: 4px solid #0d9488;">2. KEPUTUSAN RAPAT</h3>
      <ul style="font-size: 12px; margin-bottom: 16px;">
        ${(minutes.decisions || []).map(d => `<li>${escapeHtml(d)}</li>`).join('') || '<li>Tidak disebutkan</li>'}
      </ul>

      <h3 style="font-size: 13px; background: #f1f5f9; padding: 6px 10px; border-left: 4px solid #0d9488;">3. DAFTAR TINDAK LANJUT (ACTION ITEMS)</h3>
      <table style="width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 18px;" border="1" bordercolor="#cbd5e1">
        <thead style="background: #0f172a; color: #fff;">
          <tr>
            <th style="padding: 6px;">Tugas</th>
            <th style="padding: 6px;">PIC</th>
            <th style="padding: 6px;">Deadline</th>
            <th style="padding: 6px;">Ref</th>
          </tr>
        </thead>
        <tbody>
          ${(minutes.action_items || []).map(a => `
            <tr>
              <td style="padding: 6px;">${escapeHtml(a.task)}</td>
              <td style="padding: 6px;">${escapeHtml(a.owner)}</td>
              <td style="padding: 6px;">${escapeHtml(a.deadline)}</td>
              <td style="padding: 6px;">${escapeHtml(a.source_timestamp || '-')}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      <h3 style="font-size: 13px; background: #f1f5f9; padding: 6px 10px; border-left: 4px solid #0d9488;">4. KESIMPULAN</h3>
      <p style="font-size: 12px; margin-bottom: 28px;">${escapeHtml(minutes.conclusion || '-')}</p>

      <table style="width: 100%; font-size: 12px; text-align: center; margin-top: 30px;">
        <tr>
          <td style="width: 50%;">Disusun oleh (Notulis),<br><br><br><br><b>${escapeHtml(meeting.secretary || '-')}</b></td>
          <td style="width: 50%;">Disetujui oleh (Pimpinan Rapat),<br><br><br><br><b>${escapeHtml(meeting.chairman || '-')}</b></td>
        </tr>
      </table>
    </div>
  `;

  const el = document.createElement('div');
  el.innerHTML = htmlContent;
  html2pdf().set({
    margin: 10,
    filename: `${meeting.meeting_id}_Risalah_Rapat.pdf`,
    image: { type: 'jpeg', quality: 0.98 },
    html2canvas: { scale: 2 },
    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
  }).from(el).save();
}

function exportMinutesToJSON() {
  if (!STATE.activeMeetingData) return;
  const blob = new Blob([JSON.stringify(STATE.activeMeetingData, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${STATE.activeMeetingId}_data.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// ============================================================================
// 12. VIEW: USER MANAGEMENT & SETTINGS
// ============================================================================
async function renderUsersManagement() {
  const container = document.getElementById('viewContainer');
  try {
    const res = await apiCall('user.list');
    const users = res.data.users;

    container.innerHTML = `
      <div class="glass-card rounded-2xl p-6 space-y-5">
        <div class="flex items-center justify-between">
          <h3 class="font-bold text-white text-sm">Daftar Pengguna & Hak Akses</h3>
          <button id="addNewUserBtn" class="px-3.5 py-2 rounded-xl bg-turquoise-500 text-navy-950 font-bold text-xs flex items-center gap-1.5">
            <i data-lucide="user-plus" class="w-4 h-4"></i> Tambah Pengguna
          </button>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-xs">
            <thead class="text-slate-400 border-b border-slate-800 uppercase">
              <tr>
                <th class="py-3 px-2">ID</th>
                <th class="py-3 px-2">Nama Lengkap</th>
                <th class="py-3 px-2">Username</th>
                <th class="py-3 px-2">Role</th>
                <th class="py-3 px-2">Status</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-800">
              ${users.map(u => `
                <tr>
                  <td class="py-3 px-2 font-mono text-turquoise-400">${u.user_id}</td>
                  <td class="py-3 px-2 font-semibold text-white">${escapeHtml(u.full_name)}</td>
                  <td class="py-3 px-2 text-slate-300">${escapeHtml(u.username)}</td>
                  <td class="py-3 px-2"><span class="px-2 py-0.5 rounded bg-navy-800 text-turquoise-300 font-mono">${u.role_id}</span></td>
                  <td class="py-3 px-2">${u.is_active ? '<span class="text-emerald-400">Aktif</span>' : '<span class="text-rose-400">Nonaktif</span>'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
    lucide.createIcons();

    document.getElementById('addNewUserBtn').onclick = async () => {
      const { value: formValues } = await Swal.fire({
        title: 'Tambah Pengguna Baru',
        background: '#0f172a',
        color: '#fff',
        html: `
          <input id="swal-fullname" class="swal2-input text-sm" placeholder="Nama Lengkap">
          <input id="swal-username" class="swal2-input text-sm" placeholder="Username">
          <input id="swal-password" type="password" class="swal2-input text-sm" placeholder="Password Awal">
          <select id="swal-role" class="swal2-input text-sm bg-slate-800 text-white">
            <option value="ROLE_NOTULIS">Notulis</option>
            <option value="ROLE_APPROVER">Pimpinan / Approver</option>
            <option value="ROLE_ADMIN">Admin</option>
            <option value="ROLE_VIEWER">Viewer</option>
          </select>
        `,
        focusConfirm: false,
        preConfirm: () => ({
          full_name: document.getElementById('swal-fullname').value,
          username: document.getElementById('swal-username').value,
          password: document.getElementById('swal-password').value,
          role_id: document.getElementById('swal-role').value,
          email: ''
        })
      });

      if (formValues && formValues.username) {
        await apiCall('user.create', formValues);
        renderUsersManagement();
      }
    };
  } catch (err) {
    container.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 text-rose-300 text-sm">${err.message}</div>`;
  }
}

function renderSettings() {
  const container = document.getElementById('viewContainer');
  container.innerHTML = `
    <div class="glass-card rounded-2xl p-6 max-w-2xl space-y-5 text-xs">
      <h3 class="font-bold text-white text-sm">Konfigurasi Koneksi & Keamanan Perangkat (Bab 13.2 PRD)</h3>
      <div>
        <label class="block text-slate-400 mb-1">Google Apps Script Web App URL</label>
        <input type="url" id="settingsGasUrl" value="${escapeHtml(STATE.gasUrl)}" placeholder="https://script.google.com/macros/s/.../exec"
          class="w-full px-4 py-2.5 rounded-xl bg-navy-950 border border-slate-700 text-white" />
      </div>
      <div class="flex flex-wrap gap-3">
        <button id="saveSettingsBtn" class="px-4 py-2 rounded-xl bg-turquoise-500 text-navy-950 font-bold">Simpan Konfigurasi</button>
        <button id="clearOfflineCacheBtn" class="px-4 py-2 rounded-xl bg-rose-500/20 text-rose-300 border border-rose-500/30 font-semibold">
          Hapus Semua Draft Offline (IndexedDB)
        </button>
      </div>
    </div>
  `;

  document.getElementById('saveSettingsBtn').onclick = () => {
    const val = document.getElementById('settingsGasUrl').value.trim();
    STATE.gasUrl = val;
    localStorage.setItem('meetmind_gas_url', val);
    Swal.fire({ icon: 'success', title: 'Konfigurasi Disimpan', timer: 1200, showConfirmButton: false, background: '#0f172a', color: '#fff' });
  };

  document.getElementById('clearOfflineCacheBtn').onclick = async () => {
    await OfflineDB.clearAll();
    Swal.fire({ icon: 'success', title: 'Data Lokal Dibersihkan', text: 'Seluruh draft offline pada perangkat bersama telah dihapus.', background: '#0f172a', color: '#fff' });
  };
}

// ============================================================================
// 13. UI HELPERS
// ============================================================================
function renderStatusBadge(status) {
  const map = {
    Draft: 'bg-slate-700/60 text-slate-300',
    Uploaded: 'bg-sky-500/20 text-sky-300 border border-sky-500/30',
    Transcribing: 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30',
    Transcribed: 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30',
    Analyzing: 'bg-purple-500/20 text-purple-300 border border-purple-500/30',
    Reviewing: 'bg-amber-500/20 text-amber-300 border border-amber-500/30',
    Revision: 'bg-orange-500/20 text-orange-300 border border-orange-500/30',
    Completed: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30',
    Failed: 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
  };
  const cls = map[status] || map.Draft;
  return `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${cls}">${status}</span>`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}