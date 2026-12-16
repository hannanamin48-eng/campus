'use strict';

(() => {
  if (window.__eventIntelBooted) return;
  window.__eventIntelBooted = true;

  const $ = id => document.getElementById(id);
const qsa = selector => Array.from(document.querySelectorAll(selector));

const config = (window.EVENTINTEL_CONFIG && typeof window.EVENTINTEL_CONFIG === 'object')
    ? window.EVENTINTEL_CONFIG : {};

const apiMeta = document.querySelector('meta[name="eventintel-api"]');

const rawApiUrl = 'http://localhost:8080/api';
const API = new URL(rawApiUrl, document.baseURI).toString().replace(/\/$/, '');

const PUBLIC_PATHS = new Set(['/login', '/register', '/public-events', '/auth/config', '/auth/google', '/auth/otp/request', '/auth/otp/verify']);

const UNSCOPED_PATHS = new Set(['/login', '/logout', '/change-password', '/me', '/register', '/public-events', '/events', '/auth/config', '/auth/google', '/auth/otp/request', '/auth/otp/verify']);

  const state = {
    token: null,
    me: null,
    eventId: null,
    events: [],
    activeEvent: null,
    sessions: [],
    members: [],
    delegates: [],
    leads: [],
    stats: null,
    polls: [],
    activePoll: null,
    currentPass: null,
    pendingPass: null,
    roiData: null,
    page: null,
    workspaceGeneration: 0,
    liveRefs: [],
    rtdb: null,
    charts: {},
    calendar: null,
    liveTimer: null,
    liveRunning: false,
    lastNetworkRefresh: 0,
    lastScans: new Map(),
    scanBusy: { checkin: false, lead: false },
    authConfig: { googleClientId: '', emailOtp: false },
    authConfigLoaded: false,
    googleRendered: false,
    googleScriptPromise: null,
    otpChallengeId: null,
    otpResendAt: 0,
    otpResendTimer: null,
    sessionDetailsRequest: 0,
    sessionDetailsId: null,
    networkingData: null,
    networkFilter: 'all',
    networkQuery: ''
  };

  const camera = {
    scanner: null,
    mode: null,
    starting: false,
    startPromise: null,
    stopRequested: false,
    generation: 0
  };

  const tabs = [
    { id: 'dash', label: 'Dashboard', icon: 'OV', section: 'Overview', roles: ['organizer'], live: true },
    { id: 'events', label: 'Event workspaces', icon: 'EV', section: 'Workspaces', roles: ['organizer'] },
    { id: 'register', label: 'Register delegate', icon: 'REG', section: 'Delegates', roles: ['organizer'] },
    { id: 'delegates', label: 'Delegate directory', icon: 'DIR', section: 'Delegates', roles: ['organizer'] },
    { id: 'checkin', label: 'Session check-in', icon: 'QR', section: 'Attendance', roles: ['organizer', 'speaker'], live: true },
    { id: 'leads', label: 'Scan leads', icon: 'CRM', section: 'Sponsor', roles: ['sponsor'], live: true },
    { id: 'myLeads', label: 'Captured leads', icon: 'LEAD', section: 'Sponsor', roles: ['sponsor'] },
    { id: 'schedule', label: 'Schedule', icon: 'CAL', section: 'Event', roles: ['organizer', 'sponsor', 'speaker', 'delegate'] },
    { id: 'poll', label: 'Live poll', icon: 'POLL', section: 'Engagement', roles: ['organizer', 'sponsor', 'speaker', 'delegate'], live: true },
    { id: 'networking', label: 'Networking', icon: 'NET', section: 'Community', roles: ['organizer', 'sponsor', 'speaker', 'delegate'] },
    { id: 'myPass', label: 'My digital pass', icon: 'PASS', section: 'Delegate', roles: ['delegate'] },
    { id: 'roi', label: 'ROI report', icon: 'ROI', section: 'Analytics', roles: ['organizer', 'sponsor'] }
  ];

  class ApiError extends Error {
    constructor(message, status, data) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.data = data || {};
    }
  }

  function readStorage(key) {
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      if (value === null || value === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (_) {}
  }

  function storedUser() {
    try {
      const value = JSON.parse(readStorage('ei_me') || 'null');
      return value && typeof value === 'object' ? value : null;
    } catch (_) {
      return null;
    }
  }

  function persistSession() {
    writeStorage('ei_tok', state.token);
    writeStorage('ei_me', state.me ? JSON.stringify(state.me) : null);
  }

  function scopedRequest(path, method, body) {
    if (!state.token || PUBLIC_PATHS.has(path) || UNSCOPED_PATHS.has(path) || !state.eventId) {
      return { path, body };
    }
    if (method === 'GET' || method === 'DELETE') {
      return { path: path + (path.includes('?') ? '&' : '?') + 'event_id=' + encodeURIComponent(state.eventId), body };
    }
    return { path, body: Object.assign({}, body || {}, { event_id: state.eventId }) };
  }

  async function api(path, method = 'GET', body = null, options = {}) {
    const scoped = scopedRequest(path, method, body);
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15000);
    const externalAbort = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', externalAbort, { once: true });
    }

    const headers = { Accept: 'application/json' };
    if (scoped.body !== null) headers['Content-Type'] = 'application/json';
    if (state.token && !PUBLIC_PATHS.has(path)) headers.Authorization = 'Bearer ' + state.token;

    try {
      const response = await fetch(API + scoped.path, {
        method,
        headers,
        body: scoped.body === null ? null : JSON.stringify(scoped.body),
        signal: controller.signal,
        credentials: 'omit'
      });
      const raw = await response.text();
      let data = null;
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch (_) {
          data = null;
        }
      }
      if (!response.ok) {
        const message = data && data.error ? data.error : 'Request failed with HTTP ' + response.status + '.';
        throw new ApiError(message, response.status, data || {});
      }
      return data;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (timedOut) throw new Error('The request timed out. Check the PHP server and try again.');
      if (error.name === 'AbortError') throw error;
      throw new Error('Cannot reach the EventIntel API. Start Apache/PHP and verify the API URL.');
    } finally {
      clearTimeout(timeout);
      if (options.signal) options.signal.removeEventListener('abort', externalAbort);
    }
  }

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
  }

  function fmt(value) {
    return Number(value || 0).toLocaleString('en-PK', { maximumFractionDigits: 2 });
  }

  function money(value) {
    return 'PKR ' + fmt(value);
  }

  function percent(value) {
    return Number(value || 0).toFixed(1) + '%';
  }

  function initials(name) {
    return String(name || '?').trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  }

  function roleLabel(role) {
    return String(role || '').replace(/\b\w/g, letter => letter.toUpperCase());
  }

  function formatDate(value) {
    if (!value) return '—';
    const date = new Date(String(value).slice(0, 10) + 'T00:00:00');
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString('en-PK', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function formatDateTime(value) {
    if (!value) return '—';
    const date = new Date(String(value).replace(' ', 'T'));
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('en-PK', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function formatTime(value) {
    if (!value) return '—';
    const date = new Date(String(value).replace(' ', 'T'));
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function toast(message, type = 'info') {
    const wrap = $('toastWrap');
    if (!wrap) return;
    const item = document.createElement('div');
    item.className = 'toast ' + type;
    item.textContent = message;
    wrap.prepend(item);
    setTimeout(() => item.remove(), 4500);
  }

  function setMessage(id, message, type = '') {
    const element = $(id);
    if (!element) return;
    element.textContent = message;
    element.className = element.className.replace(/text-(success|danger|warning)/g, '').trim();
    if (type) element.classList.add('text-' + type);
  }

  function setSync(label, mode = '') {
    const element = $('syncStatus');
    if (!element) return;
    element.textContent = label;
    element.classList.remove('online', 'offline', 'connecting');
    if (mode) element.classList.add(mode);
  }

  function tableState(tbody, columns, message, isError = false) {
    if (!tbody) return;
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = columns;
    cell.className = isError ? 'text-danger' : 'empty-state';
    cell.style.padding = '24px';
    cell.textContent = message;
    row.appendChild(cell);
    tbody.replaceChildren(row);
  }

  function defaultPage() {
    return { organizer: 'dash', sponsor: 'leads', speaker: 'schedule', delegate: 'myPass' }[state.me?.role] || 'schedule';
  }

  function visibleTabs() {
    return tabs.filter(tab => tab.roles.includes(state.me?.role));
  }

  function allowedPage(page) {
    return page === 'account' || visibleTabs().some(tab => tab.id === page);
  }

  function initExternalServices() {
    const firebaseConfig = config.firebase || {};
    if (window.firebase && firebaseConfig.apiKey && firebaseConfig.databaseURL && firebaseConfig.projectId) {
      try {
        if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
        state.rtdb = firebase.database();
      } catch (error) {
        console.warn('Firebase is unavailable; REST live refresh remains active.', error);
      }
    }
    const emailjsConfig = config.emailjs || {};
    if (window.emailjs && emailjsConfig.publicKey) {
      try {
        emailjs.init({ publicKey: emailjsConfig.publicKey });
      } catch (error) {
        console.warn('EmailJS configuration could not be initialized.', error);
      }
    }
  }

  const NAV_ICONS = {
    dash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>',
    events: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',
    register: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/></svg>',
    delegates: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    checkin: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v3h-3M14 20h6"/></svg>',
    leads: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>',
    myLeads: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
    schedule: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
    poll: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>',
    networking: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>',
    myPass: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>',
    roi: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>'
  };

  function buildSidebar() {
    const sections = [...new Set(visibleTabs().map(tab => tab.section))];
    const nav = $('sideNav');
    nav.replaceChildren();
    sections.forEach(section => {
      const label = document.createElement('div');
      label.className = 'nav-section-label';
      label.textContent = section;
      nav.appendChild(label);
      visibleTabs().filter(tab => tab.section === section).forEach(tab => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'nav-btn';
        button.dataset.page = tab.id;
        const icon = document.createElement('span');
        icon.className = 'nav-icon';
        icon.innerHTML = NAV_ICONS[tab.id] || '';
        const text = document.createElement('span');
        text.className = 'nav-label';
        text.textContent = tab.label;
        button.append(icon, text);
        if (tab.live) {
          const badge = document.createElement('span');
          badge.className = 'nav-badge';
          badge.textContent = 'LIVE';
          button.appendChild(badge);
        }
        button.addEventListener('click', () => {
          showPage(tab.id);
          closeSidebar();
        });
        nav.appendChild(button);
      });
    });
  }

  function updateUserInterface() {
    $('uInitials').textContent = initials(state.me.name);
    $('uName').textContent = state.me.name;
    $('uRole').textContent = roleLabel(state.me.role);
    $('topRolePill').textContent = roleLabel(state.me.role);
    $('topRolePill').className = 'role-pill ' + state.me.role;
    $('schedActions').classList.toggle('dn', state.me.role !== 'organizer');
    $('pollAdminCard').classList.toggle('dn', state.me.role !== 'organizer');
    const hasPassword = state.me.has_password !== false;
    $('currentPasswordRow').classList.toggle('dn', !hasPassword);
    $('currentPassword').required = hasPassword;
    $('passwordlessNotice').classList.toggle('dn', hasPassword);
  }

  function openSidebar() {
    $('sidebar').classList.add('open');
    $('sideBackdrop').classList.add('show');
  }

  function closeSidebar() {
    $('sidebar').classList.remove('open');
    $('sideBackdrop').classList.remove('show');
  }

  async function showPage(page) {
    if (!state.eventId && page !== 'events' && page !== 'account') page = 'events';
    if (!allowedPage(page)) page = defaultPage();
    await stopCamera();
    state.page = page;
    qsa('.page').forEach(element => element.classList.toggle('active', element.id === 'p-' + page));
    qsa('.nav-btn').forEach(button => button.classList.toggle('active', button.dataset.page === page));
    const tab = visibleTabs().find(item => item.id === page);
    $('topTitle').textContent = page === 'account' ? 'Account Security' : tab ? tab.label : 'EventIntel';

    if (page === 'events') loadEvents().catch(showModuleError);
    if (page === 'delegates') {
      loadDelegates().catch(showModuleError);
      loadEmailLogs().catch(() => {});
    }
    if (page === 'checkin') loadScanLog().catch(() => {});
    if (page === 'myLeads') loadLeads().catch(showModuleError);
    if (page === 'schedule') {
      renderSchedule();
      if (state.calendar) requestAnimationFrame(() => state.calendar.updateSize());
    }
    if (page === 'poll') loadPolls().catch(showModuleError);
    if (page === 'networking') loadNetworking().catch(showModuleError);
    if (page === 'myPass') loadMyPass().catch(showModuleError);
    if (page === 'roi') configureRoiPage();
  }

  function showModuleError(error) {
    if (error?.status === 401) {
      logout();
      return;
    }
    toast(error.message || 'This module could not be loaded.', 'error');
  }

  async function startApp(preferredPage = null) {
    if (state.liveTimer) clearInterval(state.liveTimer);
    state.liveTimer = null;
    $('loginScreen').classList.add('dn');
    $('app').classList.remove('dn');
    buildSidebar();
    updateUserInterface();
    setSync('Connecting', 'connecting');

    try {
      const events = await api('/events');
      state.events = Array.isArray(events) ? events : [];
      if (!state.events.length) {
        if (state.me.role !== 'organizer') throw new Error('No active event membership is available for this account.');
        state.eventId = null;
        state.activeEvent = null;
        buildWorkspaceSelect();
        await loadEvents();
        await showPage('events');
        setSync('Workspace setup', 'online');
        return;
      }
      const savedEvent = Number(readStorage('ei_event'));
      const pendingEvent = state.pendingPass?.event?.id;
      state.eventId = state.events.some(event => Number(event.id) === pendingEvent) ? Number(pendingEvent)
        : state.events.some(event => Number(event.id) === savedEvent) ? savedEvent
          : Number(state.events[0].id);
      await loadWorkspace(preferredPage || (state.pendingPass ? 'myPass' : null));
      if (state.pendingPass) {
        sendConfirmation(state.pendingPass);
        state.pendingPass = null;
      }
      state.liveTimer = setInterval(refreshLive, 5000);
    } catch (error) {
      if (error?.status === 401) {
        logout();
      } else {
        setSync('Connection error', 'offline');
        toast(error.message, 'error');
        $('app').classList.add('dn');
        $('loginScreen').classList.remove('dn');
        setMessage('loginErr', error.message, 'danger');
      }
    }
  }

  async function loadWorkspace(preferredPage = null) {
    await stopCamera();
    detachRealtime();
    destroyVisualizations();
    state.workspaceGeneration += 1;
    state.activeEvent = state.events.find(event => Number(event.id) === Number(state.eventId)) || null;
    state.sessions = [];
    state.members = [];
    state.stats = null;
    state.activePoll = null;
    state.currentPass = null;
    writeStorage('ei_event', String(state.eventId));
    buildWorkspaceSelect();

    const results = await Promise.allSettled([loadSessions(), loadStats({ silent: true })]);
    const failed = results.find(result => result.status === 'rejected');
    if (failed && failed.reason?.status !== 401) throw failed.reason;
    if (failed?.reason?.status === 401) throw failed.reason;

    buildSessionSelect();
    renderSchedule();
    ensureAttendanceChart();
    ensureHeatmapChart();
    renderHeatmap(state.stats);
    startRealtime();
    if (state.me.role === 'organizer') {
      await loadMembers().catch(error => {
        if (error?.status !== 401) console.warn('Workspace members could not be loaded.', error);
      });
      buildSpeakerSelect();
    }
    await showPage(preferredPage || state.page || defaultPage());
  }

  async function switchWorkspace(eventId) {
    if (!state.events.some(event => Number(event.id) === Number(eventId))) return;
    if (Number(eventId) === Number(state.eventId)) return;
    state.eventId = Number(eventId);
    await loadWorkspace(state.page);
    toast('Workspace switched to ' + (state.activeEvent?.name || 'the selected event') + '.', 'success');
  }

  function buildWorkspaceSelect() {
    const select = $('workspaceSelect');
    select.replaceChildren();
    state.events.forEach(event => {
      const option = document.createElement('option');
      option.value = event.id;
      option.textContent = event.name + ' · ' + formatDate(event.event_date);
      option.selected = Number(event.id) === Number(state.eventId);
      select.appendChild(option);
    });
    select.disabled = state.events.length < 2;
  }

  function destroyVisualizations() {
    Object.values(state.charts).forEach(chart => {
      try { chart.destroy(); } catch (_) {}
    });
    state.charts = {};
    if (state.calendar) {
      try { state.calendar.destroy(); } catch (_) {}
      state.calendar = null;
    }
  }

  function detachRealtime() {
    state.liveRefs.forEach(reference => {
      try { reference.off(); } catch (_) {}
    });
    state.liveRefs = [];
  }

  function publishClientRealtime(path, data) {
    if (!state.rtdb || !path) return;
    try {
      state.rtdb.ref(path).set(data).catch(() => {});
    } catch (_) {}
  }

  function startRealtime() {
    if (!state.rtdb || !state.eventId) {
      setSync('Live · REST', 'online');
      return;
    }
    const root = 'events/' + encodeURIComponent(state.eventId);
    try {
      const attendance = state.rtdb.ref(root + '/attendance');
      attendance.on('value', snapshot => {
        const values = snapshot.val() || {};
        if (state.sessions.length) {
          state.sessions.forEach(session => {
            if (values[session.id] !== undefined) session.checkin_count = Number(values[session.id] || 0);
          });
          if (state.charts.att) {
            state.charts.att.data.datasets[0].data = state.sessions.map(session => Number(values[session.id] || 0));
            state.charts.att.update();
          }
          if (state.page === 'schedule') renderSessionTable();
        }
        if (state.page === 'dash') loadStats({ silent: true }).catch(() => {});
      });
      state.liveRefs.push(attendance);

      const flow = state.rtdb.ref(root + '/flow').limitToLast(14);
      flow.on('value', snapshot => {
        const values = snapshot.val();
        if (!values) return;
        const items = Array.isArray(values) ? values.filter(Boolean) : Object.values(values);
        items.sort((a, b) => Number(b.time || 0) - Number(a.time || 0));
        if (state.page === 'dash') {
          renderFlow(items.map(item => ({ name: item.name, session: item.session, checked_at: item.checked_at || Number(item.time || Date.now()) })));
        }
        if (state.page === 'checkin') loadScanLog({ silent: true }).catch(() => {});
      });
      state.liveRefs.push(flow);

      const polls = state.rtdb.ref(root + '/polls');
      polls.on('value', snapshot => {
        const values = snapshot.val() || {};
        const candidates = Object.values(values).filter(item => item && item.id);
        if (!candidates.length) return;
        const current = candidates.find(item => Number(item.id) === Number(state.activePoll?.id) && item.is_active)
          || candidates.find(item => item.is_active)
          || candidates.find(item => Number(item.id) === Number(state.activePoll?.id));
        if (!current) return;
        if (!state.activePoll || Number(current.id) !== Number(state.activePoll.id) || Boolean(current.is_active) !== Boolean(state.activePoll.is_active)) {
          loadPolls({ silent: true }).catch(() => {});
        } else {
          updatePollVisuals(current);
        }
      });
      state.liveRefs.push(polls);

      const networking = state.rtdb.ref(root + '/networking');
      networking.on('value', snapshot => {
        const value = snapshot.val();
        if (!value) return;
        if (typeof value.total_connections === 'number' && $('kConnections')) {
          $('kConnections').textContent = fmt(value.total_connections);
        }
        if (state.page === 'networking') {
          loadNetworking({ silent: true }).catch(() => {});
        }
      });
      state.liveRefs.push(networking);

      if (state.me.role === 'sponsor') {
        const leads = state.rtdb.ref(root + '/leads/' + state.me.id);
        leads.on('value', snapshot => {
          const value = snapshot.val();
          if (!value) return;
          $('kLeads').textContent = fmt(value.count);
          $('kLeads2').textContent = fmt(value.count);
          loadStats({ silent: true }).catch(() => {});
        });
        state.liveRefs.push(leads);
      }
      setSync('Live · Firebase + REST', 'online');
    } catch (error) {
      console.warn('Realtime listeners could not be started; REST polling remains active.', error);
      setSync('Live · REST', 'online');
    }
  }

  async function refreshLive() {
    if (!state.token || !state.eventId || state.liveRunning || document.hidden) return;
    const requestToken = state.token;
    state.liveRunning = true;
    try {
      await loadStats({ silent: true });
      if (state.page === 'poll') await loadPolls({ silent: true });
      if (state.page === 'checkin') await loadScanLog({ silent: true });
      if (state.page === 'myPass') await loadMyPass({ silent: true });
      if (state.page === 'networking' && Date.now() - state.lastNetworkRefresh > 10000) {
        state.lastNetworkRefresh = Date.now();
        await loadNetworking({ silent: true });
      }
    } catch (error) {
      if (error?.status === 401 && state.token === requestToken) logout();
      else if (error?.status !== 401) setSync('Reconnecting', 'connecting');
    } finally {
      state.liveRunning = false;
    }
  }

  async function logout() {
    const token = state.token;
    await stopCamera();
    detachRealtime();
    if (state.liveTimer) clearInterval(state.liveTimer);
    state.liveTimer = null;
    destroyVisualizations();
    const detailsModal = $('sessionDetailsModal');
    if (detailsModal && window.bootstrap?.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(detailsModal).hide();
    }
    if (token) {
      try { await api('/logout', 'POST'); } catch (_) {}
    }
    state.token = null;
    state.me = null;
    state.eventId = null;
    state.events = [];
    state.activeEvent = null;
    state.sessions = [];
    state.members = [];
    state.delegates = [];
    state.leads = [];
    state.stats = null;
    state.polls = [];
    state.activePoll = null;
    state.currentPass = null;
    state.pendingPass = null;
    state.page = null;
    persistSession();
    writeStorage('ei_event', null);
    $('app').classList.add('dn');
    $('loginScreen').classList.remove('dn');
    $('passwordForm').reset();
    clearOtpChallenge();
    $('otpRequestForm').reset();
    setMessage('otpErr', '');
    setMessage('passwordMsg', '');
    setMessage('loginErr', '');
    await loadPublicEvents();
    toast('Signed out securely.', 'info');
  }

  function setAuthTab(tab) {
    const panels = { login: 'loginPanel', register: 'registerPanel', otp: 'otpPanel' };
    Object.entries(panels).forEach(([name, id]) => {
      const selected = name === tab;
      $(name + 'Tab').classList.toggle('active', selected);
      $(name + 'Tab').setAttribute('aria-selected', String(selected));
      $(id).classList.toggle('dn', !selected);
    });
    setMessage('loginErr', '');
    setMessage('publicRegErr', '');
    setMessage('otpErr', '');
  }

  async function loadPublicEvents() {
    const selects = [$('pubEvent'), $('otpEvent'), $('googleEvent')].filter(Boolean);
    const previous = new Map(selects.map(select => [select, select.value]));
    selects.forEach(select => select.replaceChildren());
    const setOptions = (events, emptyLabel) => {
      selects.forEach(select => {
        if (!events.length) {
          const option = document.createElement('option');
          option.value = '';
          option.textContent = emptyLabel;
          select.appendChild(option);
          return;
        }
        events.forEach(event => {
          const option = document.createElement('option');
          option.value = event.id;
          option.textContent = event.name + ' · ' + formatDate(event.event_date) + (event.venue ? ' · ' + event.venue : '');
          option.selected = String(event.id) === previous.get(select);
          select.appendChild(option);
        });
        if (!select.value) select.selectedIndex = 0;
      });
    };
    try {
      setOptions(await api('/public-events'), 'No active events are open for registration');
    } catch (error) {
      setOptions([], 'Events could not be loaded');
      if (!$('loginScreen').classList.contains('dn')) setMessage('publicRegErr', error.message, 'danger');
    }
  }

  function renderIntegrationStatus() {
    const container = $('integrationStatus');
    if (!container) return;
    const firebase = config.firebase || {};
    const emailjsConfig = config.emailjs || {};
    const firebaseReady = Boolean(window.firebase && firebase.apiKey && firebase.databaseURL && firebase.projectId);
    const emailjsReady = Boolean(window.emailjs && emailjsConfig.publicKey && emailjsConfig.serviceId);
    const items = [
      { label: 'Firebase live updates', ready: firebaseReady, detail: firebaseReady ? 'connected; REST polling remains available' : 'not configured; REST polling is active' },
      { label: 'EmailJS notifications', ready: emailjsReady, detail: emailjsReady ? 'confirmation/reminder delivery enabled' : 'not configured; digital passes still work' },
      { label: 'Google Sign-in', ready: Boolean(state.authConfig.googleClientId), detail: state.authConfig.googleClientId ? 'configured' : 'not configured on the server' },
      { label: 'Email code sign-in', ready: Boolean(state.authConfig.emailOtp), detail: state.authConfig.emailOtp ? 'configured' : 'not configured on the server' }
    ];
    container.replaceChildren();
    items.forEach(item => {
      const row = document.createElement('div');
      row.className = 'integration-item ' + (item.ready ? 'ready' : 'off');
      const name = document.createElement('strong');
      name.textContent = item.label;
      const detail = document.createElement('span');
      detail.textContent = item.detail;
      row.append(name, detail);
      container.appendChild(row);
    });
  }

  async function loadAuthConfig() {
    try {
      const result = await api('/auth/config');
      state.authConfig = {
        googleClientId: String(result?.google_client_id || ''),
        emailOtp: Boolean(result?.email_otp)
      };
    } catch (error) {
      state.authConfig = { googleClientId: '', emailOtp: false };
      console.warn('Authentication provider configuration could not be loaded.', error);
    }
    state.authConfigLoaded = true;
    renderIntegrationStatus();
    await renderGoogleAuthentication();
  }

  function ensureGoogleServices() {
    if (window.google?.accounts?.id) return Promise.resolve();
    if (state.googleScriptPromise) return state.googleScriptPromise;
    state.googleScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      const timeout = setTimeout(() => {
        script.remove();
        reject(new Error('Google Sign-in could not be loaded. Check your connection and try again.'));
      }, 12000);
      script.onload = () => {
        clearTimeout(timeout);
        resolve();
      };
      script.onerror = () => {
        clearTimeout(timeout);
        script.remove();
        reject(new Error('Google Sign-in could not be loaded. Check your connection and try again.'));
      };
      document.head.appendChild(script);
    });
    return state.googleScriptPromise;
  }

  async function renderGoogleAuthentication() {
    const container = $('googleButton');
    const eventWrap = $('googleEventWrap');
    if (!container || !state.authConfigLoaded) return;
    const available = Boolean(state.authConfig.googleClientId);
    container.classList.toggle('dn', !available);
    if (eventWrap) eventWrap.classList.toggle('dn', !available);
    if (!available || state.googleRendered) return;
    try {
      await ensureGoogleServices();
      window.google.accounts.id.initialize({
        client_id: state.authConfig.googleClientId,
        callback: handleGoogleCredential,
        auto_select: false,
        cancel_callback: () => setMessage('loginErr', '')
      });
      window.google.accounts.id.renderButton(container, {
        theme: 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'rectangular',
        logo_alignment: 'left'
      });
      state.googleRendered = true;
    } catch (error) {
      container.classList.add('dn');
      if (eventWrap) eventWrap.classList.add('dn');
      setMessage('loginErr', error.message, 'warning');
    }
  }

  async function completeAuth(result) {
    if (!result?.token || !result?.user) throw new Error('The authentication response was incomplete. Please try again.');
    state.token = result.token;
    state.me = result.user;
    if (result.event?.id) state.eventId = Number(result.event.id);
    state.pendingPass = result.pass_code && result.event ? {
      pass_code: result.pass_code,
      name: result.user.name,
      email: result.user.email,
      company: result.delegate?.company || '',
      phone: result.delegate?.phone || '',
      designation: result.delegate?.designation || '',
      event: result.event
    } : null;
    persistSession();
    if (state.eventId) writeStorage('ei_event', String(state.eventId));
    clearOtpChallenge();
    $('lPass').value = '';
    $('publicRegisterForm').reset();
    $('otpRequestForm').reset();
    await startApp(state.pendingPass ? 'myPass' : null);
  }

  async function handleGoogleCredential(response) {
    if (!response?.credential) {
      setMessage('loginErr', 'Google did not return an ID token. Please try again.', 'danger');
      return;
    }
    const eventId = Number($('googleEvent').value);
    setMessage('loginErr', 'Verifying Google account…');
    try {
      const result = await api('/auth/google', 'POST', {
        credential: response.credential,
        ...(eventId ? { event_id: eventId } : {})
      });
      await completeAuth(result);
    } catch (error) {
      setMessage('loginErr', error.message, 'danger');
    }
  }

  function clearOtpResendTimer() {
    if (state.otpResendTimer) clearTimeout(state.otpResendTimer);
    state.otpResendTimer = null;
  }

  function updateOtpResendButton() {
    const button = $('otpResendBtn');
    if (!button) return;
    const seconds = Math.max(0, Math.ceil((state.otpResendAt - Date.now()) / 1000));
    button.disabled = seconds > 0;
    button.textContent = seconds > 0 ? 'Resend in ' + seconds + 's' : 'Resend code';
  }

  function startOtpResendTimer() {
    clearOtpResendTimer();
    updateOtpResendButton();
    if (state.otpResendAt <= Date.now()) return;
    state.otpResendTimer = setTimeout(() => {
      state.otpResendTimer = null;
      if (state.otpChallengeId) startOtpResendTimer();
    }, Math.min(1000, state.otpResendAt - Date.now()));
  }

  function showOtpVerification(result) {
    state.otpChallengeId = result.challenge_id;
    state.otpResendAt = Date.now() + Math.max(1, Number(result.resend_after || 60)) * 1000;
    $('otpRequestPanel').classList.add('dn');
    $('otpVerifyPanel').classList.remove('dn');
    setMessage('otpErr', result.message || 'If the address can receive mail, a code has been sent.', 'success');
    startOtpResendTimer();
    $('otpCode').focus();
  }

  function clearOtpChallenge() {
    clearOtpResendTimer();
    state.otpChallengeId = null;
    state.otpResendAt = 0;
    if (!$('otpRequestPanel')) return;
    $('otpRequestPanel').classList.remove('dn');
    $('otpVerifyPanel').classList.add('dn');
    $('otpCode').value = '';
    $('otpResendBtn').textContent = 'Resend code';
    $('otpResendBtn').disabled = false;
  }

  async function sendOtpRequest() {
    const button = $('otpRequestBtn');
    const email = $('otpEmail').value.trim();
    const eventId = Number($('otpEvent').value);
    if (!email) {
      setMessage('otpErr', 'Enter the email address for your account.', 'danger');
      return;
    }
    if (!eventId) {
      setMessage('otpErr', 'Select an active event before requesting a code.', 'danger');
      return;
    }
    button.disabled = true;
    setMessage('otpErr', 'Sending a one-time code…');
    try {
      const result = await api('/auth/otp/request', 'POST', {
        email,
        event_id: eventId,
        name: $('otpName').value.trim(),
        company: $('otpCompany').value.trim(),
        phone: $('otpPhone').value.trim(),
        designation: $('otpDesignation').value.trim()
      });
      showOtpVerification(result);
    } catch (error) {
      setMessage('otpErr', error.message, 'danger');
    } finally {
      button.disabled = false;
    }
  }

  async function verifyOtpCode(event) {
    event.preventDefault();
    const challengeId = state.otpChallengeId;
    const code = $('otpCode').value.trim();
    if (!challengeId) {
      setMessage('otpErr', 'Request a new code before verifying.', 'danger');
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setMessage('otpErr', 'Enter the six-digit code from your email.', 'danger');
      return;
    }
    const button = $('otpVerifyBtn');
    button.disabled = true;
    setMessage('otpErr', 'Verifying code…');
    try {
      const result = await api('/auth/otp/verify', 'POST', { challenge_id: challengeId, code });
      await completeAuth(result);
    } catch (error) {
      setMessage('otpErr', error.message, 'danger');
      $('otpCode').select();
    } finally {
      button.disabled = false;
    }
  }

  function bindAuthentication() {
    $('loginTab').addEventListener('click', () => setAuthTab('login'));
    $('registerTab').addEventListener('click', () => setAuthTab('register'));
    $('otpTab').addEventListener('click', () => setAuthTab('otp'));
    $('otpRequestForm').addEventListener('submit', event => {
      event.preventDefault();
      sendOtpRequest().catch(showModuleError);
    });
    $('otpVerifyForm').addEventListener('submit', verifyOtpCode);
    $('otpResendBtn').addEventListener('click', () => sendOtpRequest().catch(showModuleError));
    $('otpEditBtn').addEventListener('click', () => {
      clearOtpChallenge();
      setMessage('otpErr', '');
      $('otpEmail').focus();
    });
    const demoWrap = $('demoCardsWrap');
    if (demoWrap && config.showDemoCredentials === true) {
      demoWrap.classList.remove('dn');
      demoWrap.innerHTML = '<div class="demo-title">Local development demo accounts</div>'
        + [['Organizer', 'org@eventintel.pk'], ['Sponsor', 'sponsor@eventintel.pk'], ['Speaker', 'speaker@eventintel.pk'], ['Delegate', 'delegate@eventintel.pk']]
          .map(([role, email]) => `<div class="demo-row"><span>${role}</span><span>${email}</span><button class="demo-btn" type="button" data-email="${email}">Use</button></div>`).join('');
      qsa('.demo-btn').forEach(button => button.addEventListener('click', () => {
        setAuthTab('login');
        $('lEmail').value = button.dataset.email;
        $('lPass').focus();
      }));
    }

    $('loginForm').addEventListener('submit', async event => {
      event.preventDefault();
      const button = $('loginForm').querySelector('button[type="submit"]');
      button.disabled = true;
      setMessage('loginErr', '');
      try {
        const result = await api('/login', 'POST', { email: $('lEmail').value.trim(), password: $('lPass').value });
        state.token = result.token;
        state.me = result.user;
        persistSession();
        $('lPass').value = '';
        await startApp();
      } catch (error) {
        setMessage('loginErr', error.message, 'danger');
      } finally {
        button.disabled = false;
      }
    });

    $('publicRegisterForm').addEventListener('submit', async event => {
      event.preventDefault();
      const button = $('publicRegisterForm').querySelector('button[type="submit"]');
      button.disabled = true;
      setMessage('publicRegErr', '');
      try {
        const eventId = Number($('pubEvent').value);
        if (!eventId) throw new Error('Select an active event before registering.');
        const registration = {
          event_id: eventId,
          name: $('pubName').value.trim(),
          email: $('pubEmail').value.trim(),
          company: $('pubCompany').value.trim(),
          phone: $('pubPhone').value.trim(),
          designation: $('pubDesignation').value.trim(),
          password: $('pubPassword').value
        };
        const result = await api('/register', 'POST', registration);
        state.token = result.token;
        state.me = result.user;
        state.eventId = Number(result.event.id);
        state.pendingPass = {
          pass_code: result.pass_code,
          name: result.user.name,
          email: result.user.email,
          company: registration.company,
          phone: registration.phone,
          designation: registration.designation,
          event: result.event
        };
        persistSession();
        writeStorage('ei_event', String(state.eventId));
        $('publicRegisterForm').reset();
        await startApp('myPass');
      } catch (error) {
        setMessage('publicRegErr', error.message, 'danger');
      } finally {
        button.disabled = false;
      }
    });

    $('logoutBtn').addEventListener('click', logout);
    $('menuBtn').addEventListener('click', openSidebar);
    $('sideBackdrop').addEventListener('click', closeSidebar);
    $('accountBtn').addEventListener('click', () => showPage('account'));
    $('workspaceSelect').addEventListener('change', event => switchWorkspace(event.target.value).catch(showModuleError));
    $('refreshDashBtn').addEventListener('click', () => loadStats().then(() => toast('Live metrics refreshed.', 'success')).catch(showModuleError));
  }

  function ensureAttendanceChart() {
    if (!window.Chart || state.charts.att || !$('attChart')) return;
    const sessions = Array.isArray(state.stats?.sessions) ? state.stats.sessions : [];
    Chart.defaults.color = '#94a3b8';
    Chart.defaults.borderColor = 'rgba(148,163,184,0.12)';
    state.charts.att = new Chart($('attChart'), {
      type: 'bar',
      data: {
        labels: sessions.map(session => session.title),
        datasets: [{
          label: 'Verified check-ins',
          data: sessions.map(session => session.checkin_count),
          backgroundColor: 'rgba(99,102,241,.78)',
          borderColor: '#6366f1',
          borderWidth: 1,
          borderRadius: 6
        }]
      },
      options: {
        responsive: true,
        animation: { duration: 500 },
        plugins: { legend: { display: false } },
        scales: { y: { beginAtZero: true, ticks: { precision: 0, stepSize: 1 } } }
      }
    });
  }

  function heatmapColor(pct) {
    if (pct >= 61) return 'rgba(16, 185, 129, 0.85)';
    if (pct >= 26) return 'rgba(139, 92, 246, 0.85)';
    return 'rgba(99, 102, 241, 0.65)';
  }

  function ensureHeatmapChart() {
    if (!window.Chart || state.charts.heatmap || !$('heatmapChart')) return;
    state.charts.heatmap = new Chart($('heatmapChart'), {
      type: 'bubble',
      data: {
        datasets: [{
          label: 'Session engagement',
          data: [],
          backgroundColor: [],
          borderColor: '#e2e8f0',
          borderWidth: 1
        }]
      },
      options: {
        responsive: true,
        animation: { duration: 450 },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: ctx => {
                const raw = ctx.raw || {};
                return `${raw.title || 'Session'}: ${raw.checkins || 0}/${raw.capacity || 0} check-ins (${raw.occupancy || 0}% capacity, score ${raw.y || 0}%)`;
              }
            }
          }
        },
        scales: {
          x: {
            ticks: {
              callback: value => {
                const hm = state.stats?.heatmap || [];
                const item = hm[value - 1];
                return item ? (item.title.length > 14 ? item.title.slice(0, 14) + '…' : item.title) : '';
              },
              stepSize: 1
            },
            min: 0
          },
          y: {
            beginAtZero: true,
            max: 110,
            title: { display: true, text: 'Engagement Score (%)' }
          }
        }
      }
    });
  }

  function renderHeatmap(stats) {
    const items = Array.isArray(stats?.heatmap) ? stats.heatmap : [];
    const matrix = $('heatmapMatrix');
    if (matrix) {
      if (!items.length) {
        matrix.innerHTML = '<div class="empty-state">No sessions available for heatmap analysis.</div>';
      } else {
        matrix.innerHTML = items.map(item => {
          const level = item.occupancy_pct >= 61 ? 'high' : item.occupancy_pct >= 26 ? 'mid' : 'low';
          return `<div class="hm-cell ${level}">
            <div class="hm-top"><strong>${escapeHTML(item.title)}</strong><span>${escapeHTML(item.start_time)}–${escapeHTML(item.end_time)}</span></div>
            <div class="hm-meta">${escapeHTML(item.track || 'General')} · ${escapeHTML(item.room || 'Main Hall')}</div>
            <div class="hm-stats">
              <span><b>${fmt(item.checkins)}</b>/${fmt(item.capacity)} check-ins</span>
              <span><b>${percent(item.occupancy_pct)}</b> occupancy</span>
              <span><b>${percent(item.engagement_score)}</b> score</span>
            </div>
          </div>`;
        }).join('');
      }
    }
    if (state.charts.heatmap) {
      const points = items.map((item, idx) => ({
        x: idx + 1,
        y: Number(item.engagement_score || 0),
        r: Math.max(7, Math.min(24, 6 + Number(item.checkins || 0) * 3)),
        title: item.title,
        checkins: item.checkins,
        capacity: item.capacity,
        occupancy: item.occupancy_pct
      }));
      state.charts.heatmap.options.scales.x.max = Math.max(2, items.length + 1);
      state.charts.heatmap.data.datasets[0].data = points;
      state.charts.heatmap.data.datasets[0].backgroundColor = items.map(item => heatmapColor(Number(item.occupancy_pct || 0)));
      state.charts.heatmap.update();
    }
  }

  function ensurePollChart() {
    if (!window.Chart || state.charts.poll || !$('pollChart')) return;
    state.charts.poll = new Chart($('pollChart'), {
      type: 'bar',
      data: { labels: [], datasets: [{ label: 'Votes', data: [], backgroundColor: ['#5b8af5', '#a371f7', '#3fb950', '#d29922', '#f85149', '#58a6ff'], borderRadius: 6 }] },
      options: {
        indexAxis: 'y',
        responsive: true,
        animation: { duration: 450 },
        plugins: { legend: { display: false } },
        scales: { x: { beginAtZero: true, ticks: { precision: 0, stepSize: 1 } } }
      }
    });
  }

  async function loadStats(options = {}) {
    try {
      const stats = await api('/stats');
      state.stats = stats;
      $('kTotal').textContent = fmt(stats.checkins);
      $('kReg').textContent = fmt(stats.registered);
      $('kAttRate').textContent = percent(stats.attendance_rate);
      $('kLeads').textContent = fmt(stats.leads);
      $('kLeads2').textContent = fmt(stats.leads);
      $('kConnections').textContent = fmt(stats.connections);
      $('dashSessionCheckins').textContent = fmt(stats.session_checkins);
      $('dashVotes').textContent = fmt(stats.poll_votes);
      $('leadPipeline').textContent = stats.sponsor ? money(stats.sponsor.pipeline_value) : '—';

      if (state.charts.att && Array.isArray(stats.sessions)) {
        state.charts.att.data.labels = stats.sessions.map(session => session.title);
        state.charts.att.data.datasets[0].data = stats.sessions.map(session => session.checkin_count);
        state.charts.att.update();
      }
      renderHeatmap(stats);
      renderFlow(stats.recent_checkins || []);

      if (state.me.role === 'organizer' && stats.event) {
        $('dashRevenue').textContent = money(stats.event.revenue);
        $('dashCost').textContent = money(stats.event.cost);
        $('dashRoi').textContent = percent(stats.event.roi_pct);
        $('dashSponsorInvestment').textContent = money(stats.event.sponsor_investment);
        const details = [
          ['Event date', formatDate(stats.event.event_date)],
          ['Venue', stats.event.venue || 'To be announced'],
          ['Status', roleLabel(stats.event.status)],
          ['Reporting workspace', stats.event.name]
        ];
        $('dashEventDetails').innerHTML = details.map(([label, value]) => '<div class="roi-row mb1"><span>' + escapeHTML(label) + '</span><strong>' + escapeHTML(value) + '</strong></div>').join('');
      }
      setSync(state.rtdb ? 'Live · Firebase + REST' : 'Live · REST', 'online');
      return stats;
    } catch (error) {
      if (!options.silent) setSync('Connection error', 'offline');
      throw error;
    }
  }

  function renderFlow(items) {
    const feed = $('flowFeed');
    if (!feed) return;
    if (!items.length) {
      feed.innerHTML = '<div class="empty-state" style="padding:24px">Waiting for verified check-in scans.</div>';
      return;
    }
    feed.innerHTML = items.slice(0, 14).map(item => `
      <div class="flow-entry">
        <div class="chip-avatar" style="width:28px;height:28px;font-size:10px">${escapeHTML(initials(item.name))}</div>
        <div><div class="flow-name">${escapeHTML(item.name)}</div><div class="flow-sess">${escapeHTML(item.session)}</div></div>
        <div class="flow-time">${escapeHTML(formatTime(item.checked_at || item.time))}</div>
      </div>`).join('');
  }

  async function loadEvents() {
    const events = await api('/events');
    state.events = Array.isArray(events) ? events : [];
    buildWorkspaceSelect();
    const wrap = $('eventListWrap');
    if (!state.events.length) {
      wrap.innerHTML = '<div class="card empty-state">No event workspaces found. Create the first workspace to begin.</div>';
      $('memberForm').querySelectorAll('input, select, button').forEach(control => { control.disabled = true; });
      $('refreshTeamBtn').disabled = true;
      $('teamEventName').textContent = 'Create an event workspace first.';
      tableState($('memberTbody'), 5, 'No workspace selected.');
      return;
    }
    wrap.innerHTML = state.events.map(event => `
      <div class="card card-hover">
        <div class="flex justify-between align-center mb2"><span class="status-pill">${escapeHTML(roleLabel(event.status))}</span><span class="card-sub">${escapeHTML(formatDate(event.event_date))}</span></div>
        <div class="card-title mb1">${escapeHTML(event.name)}</div>
        <div class="card-sub mb2">${escapeHTML(event.venue || 'Venue to be announced')}</div>
        <div class="card-sub mb3">${escapeHTML(event.description || 'No event description supplied.')}</div>
        <div class="flex gap1 flex-wrap">
          <button class="btn btn-outline btn-sm" data-event-action="open" data-id="${Number(event.id)}">Open workspace</button>
          <button class="btn btn-ghost btn-sm" data-event-action="edit" data-id="${Number(event.id)}">Edit</button>
        </div>
      </div>`).join('');
    qsa('[data-event-action]').forEach(button => button.addEventListener('click', async () => {
      const id = Number(button.dataset.id);
      if (button.dataset.eventAction === 'open') {
        await switchWorkspace(id);
        showPage('schedule');
      } else {
        openEventForm(state.events.find(event => Number(event.id) === id));
      }
    }));
    const noWorkspace = !state.eventId;
    $('memberForm').querySelectorAll('input, select, button').forEach(control => { control.disabled = noWorkspace; });
    $('refreshTeamBtn').disabled = noWorkspace;
    $('teamEventName').textContent = noWorkspace ? 'Create or select an event workspace first.' : state.activeEvent?.name || 'Selected event workspace';
    if (noWorkspace) {
      $('memberCredential').classList.add('dn');
      tableState($('memberTbody'), 5, 'Create an event workspace to add team members.');
    }
  }

  function openEventForm(event = null) {
    $('eventForm').reset();
    $('evId').value = event ? event.id : '';
    $('evName').value = event?.name || '';
    $('evDate').value = event?.event_date || '';
    $('evVenue').value = event?.venue || '';
    $('evStatus').value = event?.status || 'active';
    $('evDescription').value = event?.description || '';
    $('evRev').value = event?.total_revenue ?? 2500000;
    $('evCost').value = event?.total_cost ?? 1200000;
    $('eventFormTitle').textContent = event ? 'Edit event workspace' : 'Create event workspace';
    $('deleteEventBtn').classList.toggle('dn', !event);
    $('eventFormCard').classList.remove('dn');
    $('eventFormCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function closeEventForm() {
    $('eventFormCard').classList.add('dn');
    $('eventForm').reset();
  }

  async function saveEvent(event) {
    event.preventDefault();
    const id = Number($('evId').value);
    const payload = {
      name: $('evName').value.trim(),
      event_date: $('evDate').value,
      venue: $('evVenue').value.trim(),
      status: $('evStatus').value,
      description: $('evDescription').value.trim(),
      total_revenue: Number($('evRev').value || 0),
      total_cost: Number($('evCost').value || 0)
    };
    const result = id ? await api('/events/' + id, 'PUT', payload) : await api('/events', 'POST', payload);
    await loadEvents();
    closeEventForm();
    const targetId = id || result.id;
    if (state.eventId !== Number(targetId)) {
      state.eventId = Number(targetId);
      await loadWorkspace(state.page);
    }
    toast(id ? 'Event workspace updated.' : 'Event workspace created.', 'success');
  }

  async function deleteEvent() {
    const id = Number($('evId').value);
    if (!id) return;
    if (!window.confirm('Delete this workspace and all related sessions, delegates, leads and polls? This cannot be undone.')) return;
    await api('/events/' + id, 'DELETE');
    closeEventForm();
    if (Number(state.eventId) === id) {
      state.events = state.events.filter(event => Number(event.id) !== id);
      if (!state.events.length) {
        state.eventId = null;
        state.activeEvent = null;
        writeStorage('ei_event', null);
        toast('Workspace deleted. Create another event to continue.', 'info');
        await loadEvents();
        return;
      }
      state.eventId = Number(state.events[0].id);
      await loadWorkspace('events');
    } else {
      await loadEvents();
    }
    toast('Event workspace deleted.', 'success');
  }

  async function loadMembers() {
    if (!state.eventId) return [];
    const members = await api('/events/' + state.eventId + '/members');
    state.members = Array.isArray(members) ? members : [];
    $('teamEventName').textContent = state.activeEvent?.name || 'Selected event workspace';
    const tbody = $('memberTbody');
    if (!state.members.length) {
      tableState(tbody, 5, 'No workspace members found.');
      return state.members;
    }
    tbody.innerHTML = state.members.map(member => `
      <tr>
        <td><div class="delegate-chip"><div class="chip-avatar">${escapeHTML(initials(member.name))}</div><div><div class="chip-name">${escapeHTML(member.name)}</div></div></div></td>
        <td>${escapeHTML(member.email)}</td>
        <td><span class="role-pill ${escapeHTML(member.role)}">${escapeHTML(roleLabel(member.role))}</span></td>
        <td>${escapeHTML(member.company || '—')}</td>
        <td><span class="status-pill">${escapeHTML(roleLabel(member.status))}</span></td>
      </tr>`).join('');
    return state.members;
  }

  async function addMember(event) {
    event.preventDefault();
    const email = $('memberEmail').value.trim();
    const result = await api('/events/' + state.eventId + '/members', 'POST', {
      name: $('memberName').value.trim(),
      email,
      role: $('memberRole').value
    });
    $('memberForm').reset();
    const credential = $('memberCredential');
    if (result.temporary_password) {
      credential.textContent = 'Temporary password for ' + email + ': ' + result.temporary_password + '. Share it securely and ask the member to change it after signing in.';
      credential.classList.remove('dn');
    } else {
      credential.textContent = 'Existing account added to this workspace. No new password was generated.';
      credential.classList.remove('dn');
    }
    await loadMembers();
    buildSpeakerSelect();
    toast('Workspace member added.', 'success');
  }

  function bindWorkspaceManagement() {
    $('newEventBtn').addEventListener('click', () => openEventForm());
    $('cancelEventBtn').addEventListener('click', closeEventForm);
    $('eventForm').addEventListener('submit', event => saveEvent(event).catch(showModuleError));
    $('deleteEventBtn').addEventListener('click', () => deleteEvent().catch(showModuleError));
    $('refreshTeamBtn').addEventListener('click', () => loadMembers().then(buildSpeakerSelect).catch(showModuleError));
    $('memberForm').addEventListener('submit', event => addMember(event).catch(showModuleError));
  }

  function buildSpeakerSelect() {
    const select = $('sSpeakerId');
    const current = select.value;
    select.replaceChildren();
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = 'No account assignment';
    select.appendChild(empty);
    state.members.filter(member => member.role === 'speaker' && member.status === 'active').forEach(member => {
      const option = document.createElement('option');
      option.value = member.user_id;
      option.textContent = member.name + ' · ' + member.email;
      select.appendChild(option);
    });
    if ([...select.options].some(option => option.value === current)) select.value = current;
  }

  async function loadDelegates() {
    const delegates = await api('/delegates');
    state.delegates = Array.isArray(delegates) ? delegates : [];
    const tbody = $('delTbody');
    if (!state.delegates.length) {
      tableState(tbody, 7, 'No delegates are registered for this workspace.');
      return;
    }
    tbody.innerHTML = state.delegates.map(delegate => `
      <tr>
        <td><div class="delegate-chip"><div class="chip-avatar">${escapeHTML(initials(delegate.name))}</div><div><div class="chip-name">${escapeHTML(delegate.name)}</div><div class="chip-sub">${escapeHTML(delegate.email)}</div></div></div></td>
        <td>${escapeHTML(delegate.company || '—')}</td>
        <td>${escapeHTML(delegate.phone || '—')}</td>
        <td>${escapeHTML(delegate.designation || '—')}</td>
        <td><span class="mono">${escapeHTML(delegate.pass_code)}</span></td>
        <td>${escapeHTML(formatDate(delegate.created_at))}</td>
        <td><button class="btn btn-outline btn-sm" data-reminder-id="${Number(delegate.id)}">Send reminder</button></td>
      </tr>`).join('');
    qsa('[data-reminder-id]').forEach(button => button.addEventListener('click', () => sendReminder(state.delegates.find(delegate => Number(delegate.id) === Number(button.dataset.reminderId)), button)));
  }

  function eventForPass() {
    return state.activeEvent || state.stats?.event || { name: 'EventIntel Event', event_date: '', venue: '' };
  }

  function renderQr(container, code) {
    if (container.dataset.qrCode === String(code) && container.firstElementChild) return;
    container.replaceChildren();
    container.dataset.qrCode = String(code);
    if (!window.QRCode) {
      container.textContent = 'QR library unavailable';
      return;
    }
    new QRCode(container, {
      text: String(code),
      width: 180,
      height: 180,
      colorDark: '#0d1117',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.M
    });
  }

  function renderPass(pass) {
    const event = pass.event || eventForPass();
    state.currentPass = Object.assign({}, pass, { event });
    $('pcEvent').textContent = event.name + (event.venue ? ' · ' + event.venue : '');
    $('pcName').textContent = pass.name;
    $('pcCompany').textContent = pass.company || '';
    $('pcCode').textContent = pass.pass_code;
    renderQr($('pcQR'), pass.pass_code);
    $('regPassWrap').classList.remove('dn');
    $('regPlaceholder').classList.add('dn');
  }

  async function registerDelegate(event) {
    event.preventDefault();
    const button = $('regForm').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await api('/delegates', 'POST', {
        name: $('rName').value.trim(),
        email: $('rEmail').value.trim(),
        company: $('rCompany').value.trim(),
        phone: $('rPhone').value.trim(),
        designation: $('rDesig').value.trim()
      });
      renderPass(result);
      $('regForm').reset();
      const credential = $('regCredential');
      if (result.temporary_password) {
        credential.textContent = 'New delegate account password: ' + result.temporary_password + '. Share it securely; the delegate should change it after signing in.';
        credential.classList.remove('dn');
      } else {
        credential.classList.add('dn');
      }
      sendConfirmation(result);
      await Promise.allSettled([loadDelegates(), loadStats({ silent: true })]);
      toast('Delegate registered. Pass ' + result.pass_code + ' is ready.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  function emailConfigured(templateId) {
    const emailjsConfig = config.emailjs || {};
    return Boolean(window.emailjs && emailjsConfig.publicKey && emailjsConfig.serviceId && templateId);
  }

  async function sendConfirmation(pass) {
    const emailjsConfig = config.emailjs || {};
    if (!emailConfigured(emailjsConfig.templateId)) {
      toast('EmailJS is not configured, so the confirmation email was not sent. The digital pass is still ready.', 'warning');
      return;
    }
    const event = pass.event || eventForPass();
    try {
      await emailjs.send(emailjsConfig.serviceId, emailjsConfig.templateId, {
        to_email: pass.email,
        to_name: pass.name,
        pass_code: pass.pass_code,
        event_name: event.name,
        event_date: event.event_date,
        venue: event.venue || '',
        company: pass.company || ''
      });
      api('/email/log', 'POST', { type: 'confirmation', status: 'sent', recipient: pass.email, delegate_id: pass.id || null }).catch(() => {});
      if (state.page === 'delegates') loadEmailLogs().catch(() => {});
      toast('Registration confirmation email sent to ' + pass.email + '.', 'success');
    } catch (error) {
      console.warn('Confirmation email failed.', error);
      api('/email/log', 'POST', { type: 'confirmation', status: 'failed', recipient: pass.email, delegate_id: pass.id || null }).catch(() => {});
      if (state.page === 'delegates') loadEmailLogs().catch(() => {});
      toast('The pass was created, but the confirmation email could not be sent.', 'warning');
    }
  }

  async function sendReminder(delegate, button) {
    if (!delegate) return;
    const emailjsConfig = config.emailjs || {};
    if (!emailConfigured(emailjsConfig.reminderTemplateId)) {
      toast('Configure the EmailJS reminder template to send event reminders.', 'warning');
      return;
    }
    button.disabled = true;
    const event = eventForPass();
    try {
      await emailjs.send(emailjsConfig.serviceId, emailjsConfig.reminderTemplateId, {
        to_email: delegate.email,
        to_name: delegate.name,
        pass_code: delegate.pass_code,
        event_name: event.name,
        event_date: event.event_date,
        venue: event.venue || ''
      });
      await api('/email/log', 'POST', { type: 'reminder', status: 'sent', recipient: delegate.email, delegate_id: delegate.id }).catch(() => {});
      loadEmailLogs().catch(() => {});
      toast('Event reminder sent to ' + delegate.email + '.', 'success');
    } catch (error) {
      console.warn('Reminder email failed.', error);
      await api('/email/log', 'POST', { type: 'reminder', status: 'failed', recipient: delegate.email, delegate_id: delegate.id }).catch(() => {});
      loadEmailLogs().catch(() => {});
      toast('Reminder email could not be sent to ' + delegate.email + '.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function sendAllReminders() {
    const emailjsConfig = config.emailjs || {};
    if (!emailConfigured(emailjsConfig.reminderTemplateId)) {
      toast('Configure the EmailJS reminder template in config.js before sending reminders.', 'warning');
      return;
    }
    const button = $('sendAllRemindersBtn');
    button.disabled = true;
    try {
      const data = await api('/reminders');
      const recipients = data.recipients || [];
      if (!recipients.length) {
        toast('No registered delegates to remind in this workspace.', 'info');
        return;
      }
      const event = eventForPass();
      let sent = 0;
      let failed = 0;
      for (const delegate of recipients) {
        try {
          await emailjs.send(emailjsConfig.serviceId, emailjsConfig.reminderTemplateId, {
            to_email: delegate.email,
            to_name: delegate.name,
            pass_code: delegate.pass_code,
            event_name: event.name,
            event_date: event.event_date,
            venue: event.venue || ''
          });
          sent += 1;
        } catch (_) {
          failed += 1;
        }
      }
      await api('/reminders/log', 'POST', { sent_count: sent, failed_count: failed }).catch(() => {});
      await loadEmailLogs().catch(() => {});
      toast(`Reminders processed: ${sent} sent, ${failed} failed.`, failed > 0 ? 'warning' : 'success');
    } catch (error) {
      toast(error.message || 'Could not process event reminders.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function loadEmailLogs() {
    const tbody = $('emailLogsTbody');
    if (!tbody || state.me?.role !== 'organizer') return;
    try {
      const logs = await api('/email/logs');
      if (!logs.length) {
        tableState(tbody, 4, 'No email delivery logs recorded yet.');
        return;
      }
      tbody.innerHTML = logs.map(log => `
        <tr>
          <td><span class="role-pill">${escapeHTML(roleLabel(log.type))}</span></td>
          <td>${escapeHTML(log.recipient)}</td>
          <td><span class="status-pill ${log.status === 'failed' ? 'text-danger' : ''}">${escapeHTML(roleLabel(log.status))}</span></td>
          <td>${escapeHTML(formatDateTime(log.sent_at))}</td>
        </tr>`).join('');
    } catch (_) {
      tableState(tbody, 4, 'Email logs unavailable.');
    }
  }

  function qrImage(container) {
    const canvas = container.querySelector('canvas');
    if (canvas) return canvas.toDataURL('image/png');
    const image = container.querySelector('img');
    return image?.src || '';
  }

  async function downloadPassPdf(pass) {
    if (!window.jspdf?.jsPDF) throw new Error('The PDF library is unavailable.');
    const source = state.page === 'register' ? $('pcQR') : $('mpQR');
    const image = qrImage(source);
    if (!image) throw new Error('Generate the QR pass before downloading the PDF.');
    const event = pass.event || eventForPass();
    const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a6', orientation: 'landscape' });
    doc.setProperties({ title: 'EventIntel Delegate Pass', subject: event.name, author: 'EventIntel' });
    doc.setFillColor(13, 17, 23);
    doc.rect(0, 0, 148, 105, 'F');
    doc.setFillColor(91, 138, 245);
    doc.rect(0, 0, 148, 5, 'F');
    doc.setTextColor(230, 237, 243);
    doc.setFontSize(15);
    doc.setFont(undefined, 'bold');
    doc.text('EventIntel Delegate Pass', 74, 18, { align: 'center' });
    doc.setFontSize(8);
    doc.setFont(undefined, 'normal');
    doc.setTextColor(125, 133, 144);
    doc.text(doc.splitTextToSize(event.name + (event.venue ? ' · ' + event.venue : ''), 125), 74, 26, { align: 'center' });
    doc.setTextColor(230, 237, 243);
    doc.setFontSize(12);
    doc.setFont(undefined, 'bold');
    doc.text(doc.splitTextToSize(pass.name, 78), 20, 48, { align: 'left' });
    doc.setFontSize(8);
    doc.setFont(undefined, 'normal');
    doc.setTextColor(125, 133, 144);
    doc.text(doc.splitTextToSize([pass.company, pass.designation, event.event_date].filter(Boolean).join(' · '), 78), 20, 61, { align: 'left' });
    doc.addImage(image, 'PNG', 105, 32, 34, 34);
    doc.setTextColor(91, 138, 245);
    doc.setFontSize(12);
    doc.setFont(undefined, 'bold');
    doc.text(pass.pass_code, 20, 82);
    doc.setFontSize(7);
    doc.setTextColor(125, 133, 144);
    doc.setFont(undefined, 'normal');
    doc.text('Present this QR code for session check-in and sponsor contact exchange.', 20, 93);
    doc.save('EventIntel_Pass_' + String(pass.pass_code).replace(/[^a-z0-9_-]/gi, '') + '.pdf');
  }

  function csvSafe(value) {
    const text = String(value ?? '');
    return /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  }

  function downloadCsv(rows, filename) {
    const csv = '\uFEFF' + rows.map(row => row.map(value => '"' + csvSafe(value).replace(/"/g, '""') + '"').join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function bindDelegateTools() {
    $('regForm').addEventListener('submit', registerDelegate);
    $('downloadPassBtn').addEventListener('click', () => downloadPassPdf(state.currentPass).catch(error => toast(error.message, 'error')));
    $('goRegisterBtn').addEventListener('click', () => showPage('register'));
    $('sendAllRemindersBtn').addEventListener('click', () => sendAllReminders().catch(showModuleError));
    $('refreshEmailLogsBtn').addEventListener('click', () => loadEmailLogs().catch(showModuleError));
    $('exportDelBtn').addEventListener('click', async () => {
      try {
        const delegates = await api('/delegates');
        downloadCsv([
          ['Name', 'Email', 'Company', 'Phone', 'Designation', 'Pass code', 'Registered'],
          ...delegates.map(delegate => [delegate.name, delegate.email, delegate.company, delegate.phone, delegate.designation, delegate.pass_code, delegate.created_at])
        ], 'EventIntel_Delegates_' + state.eventId + '.csv');
        toast('Delegate CSV downloaded.', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  }

  async function loadSessions() {
    const sessions = await api('/sessions');
    state.sessions = Array.isArray(sessions) ? sessions : [];
    buildSessionSelect();
    renderSchedule();
    return state.sessions;
  }

  function buildSessionSelect() {
    const select = $('scanSess');
    const previous = select.value;
    select.replaceChildren();
    const available = state.sessions.filter(session => session.can_checkin !== false);
    if (!available.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = state.me?.role === 'speaker' ? 'No assigned sessions available' : 'No sessions available';
      select.appendChild(option);
      return;
    }
    available.forEach(session => {
      const option = document.createElement('option');
      option.value = session.id;
      option.textContent = session.title + ' · ' + (session.start_time || '').slice(0, 5) + ' · ' + (session.room || 'Main hall');
      option.selected = String(session.id) === previous;
      select.appendChild(option);
    });
  }

  function renderSchedule() {
    if (!window.FullCalendar || !$('calendar')) return;
    if (state.calendar) {
      try { state.calendar.destroy(); } catch (_) {}
    }
    const eventDate = state.activeEvent?.event_date || new Date().toISOString().slice(0, 10);
    state.calendar = new FullCalendar.Calendar($('calendar'), {
      initialView: 'timeGridDay',
      initialDate: eventDate,
      headerToolbar: { left: 'prev,next today', center: 'title', right: 'timeGridDay,listDay' },
      allDaySlot: false,
      slotMinTime: '07:00:00',
      slotMaxTime: '20:00:00',
      height: 460,
      nowIndicator: true,
      eventTimeFormat: { hour: '2-digit', minute: '2-digit', hour12: true },
      events: state.sessions.map(session => ({
        id: String(session.id),
        title: session.title + (session.room ? ' · ' + session.room : ''),
        start: eventDate + 'T' + session.start_time,
        end: eventDate + 'T' + session.end_time,
        extendedProps: { sessionId: session.id }
      })),
      eventClick: info => {
        const sessionId = Number(info.event.extendedProps.sessionId);
        if (sessionId) openSessionDetails(sessionId).catch(showModuleError);
      }
    });
    state.calendar.render();
    renderSessionTable();
  }

  function renderSessionTable() {
    const tbody = $('sessionTbody');
    if (!state.sessions.length) {
      tableState(tbody, 6, 'No sessions have been added to this workspace.');
      return;
    }
    tbody.innerHTML = state.sessions.map(session => `
      <tr>
        <td><button class="session-title-btn" type="button" data-session-action="details" data-id="${Number(session.id)}" aria-label="View details for ${escapeHTML(session.title)}">${escapeHTML(session.title)}</button><div class="chip-sub">${escapeHTML(session.track || 'General track')}</div></td>
        <td>${escapeHTML(String(session.start_time).slice(0, 5))}–${escapeHTML(String(session.end_time).slice(0, 5))}</td>
        <td>${escapeHTML(session.speaker_name || '—')}</td>
        <td>${escapeHTML(session.room || '—')}</td>
        <td>${fmt(session.checkin_count)} / ${fmt(session.capacity)}</td>
        <td><div class="flex gap1 flex-wrap">
          ${session.can_checkin ? '<button class="btn btn-outline btn-sm" data-session-action="attendance" data-id="' + Number(session.id) + '">Attendance</button>' : ''}
          ${state.me.role === 'organizer' ? '<button class="btn btn-ghost btn-sm" data-session-action="edit" data-id="' + Number(session.id) + '">Edit</button>' : ''}
        </div></td>
      </tr>`).join('');
    qsa('[data-session-action]').forEach(button => button.addEventListener('click', () => {
      const id = Number(button.dataset.id);
      if (button.dataset.sessionAction === 'details') openSessionDetails(id).catch(showModuleError);
      else if (button.dataset.sessionAction === 'edit') openSessionForm(state.sessions.find(session => Number(session.id) === id));
      else viewSessionAttendance(id).catch(showModuleError);
    }));
  }

  function openSessionForm(session = null) {
    $('sessionForm').reset();
    $('sId').value = session?.id || '';
    $('sTitle').value = session?.title || '';
    $('sSpeaker').value = session?.speaker_name || '';
    buildSpeakerSelect();
    $('sSpeakerId').value = session?.speaker_id || '';
    $('sStart').value = session ? String(session.start_time).slice(0, 5) : '09:00';
    $('sEnd').value = session ? String(session.end_time).slice(0, 5) : '10:00';
    $('sCap').value = session?.capacity || 150;
    $('sRoom').value = session?.room || '';
    $('sTrack').value = session?.track || '';
    $('sDescription').value = session?.description || '';
    $('sessionFormTitle').textContent = session ? 'Edit conference session' : 'Add conference session';
    $('deleteSessionBtn').classList.toggle('dn', !session);
    $('sessionFormCard').classList.remove('dn');
    $('sessionFormCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function closeSessionForm() {
    $('sessionFormCard').classList.add('dn');
    $('sessionForm').reset();
  }

  async function saveSession(event) {
    event.preventDefault();
    const id = Number($('sId').value);
    const payload = {
      title: $('sTitle').value.trim(),
      speaker_name: $('sSpeaker').value.trim(),
      speaker_id: Number($('sSpeakerId').value) || null,
      start_time: $('sStart').value,
      end_time: $('sEnd').value,
      capacity: Number($('sCap').value),
      room: $('sRoom').value.trim(),
      track: $('sTrack').value.trim(),
      description: $('sDescription').value.trim()
    };
    if (id) await api('/sessions/' + id, 'PUT', payload);
    else await api('/sessions', 'POST', payload);
    closeSessionForm();
    await Promise.allSettled([loadSessions(), loadStats({ silent: true })]);
    toast(id ? 'Session updated.' : 'Session added.', 'success');
  }

  async function deleteSession() {
    const id = Number($('sId').value);
    if (!id) return;
    if (!window.confirm('Delete this session and its check-in records?')) return;
    await api('/sessions/' + id, 'DELETE');
    closeSessionForm();
    await Promise.allSettled([loadSessions(), loadStats({ silent: true })]);
    toast('Session deleted.', 'success');
  }

  async function openSessionDetails(id) {
    if (!window.bootstrap?.Modal) throw new Error('Session details could not open because Bootstrap did not load.');
    const modalElement = $('sessionDetailsModal');
    const modal = window.bootstrap.Modal.getOrCreateInstance(modalElement);
    const sessionId = Number(id);
    if (!sessionId) throw new Error('Invalid session selected.');
    const request = ++state.sessionDetailsRequest;
    state.sessionDetailsId = sessionId;
    $('sessionDetailsLoading').classList.remove('dn');
    $('sessionDetailsError').classList.add('dn');
    $('sessionDetailsContent').classList.add('dn');
    $('sessionDetailsAttendanceBtn').classList.add('dn');
    modal.show();
    try {
      const data = await api('/sessions/' + sessionId);
      if (request !== state.sessionDetailsRequest) return;
      renderSessionDetails(data, sessionId);
    } catch (error) {
      if (request !== state.sessionDetailsRequest) return;
      if (error?.status === 401) {
        modal.hide();
        logout();
        return;
      }
      $('sessionDetailsLoading').classList.add('dn');
      $('sessionDetailsErrorText').textContent = error.message || 'Session details could not be loaded. Please try again.';
      $('sessionDetailsError').classList.remove('dn');
    }
  }

  function renderSessionDetails(data, fallbackId) {
    const session = data.session || {};
    const event = data.event || {};
    const speaker = data.speaker;
    const attendance = data.attendance || {};
    const speakerName = speaker?.name || session.speaker_name || '';
    const clock = value => value ? String(value).slice(0, 5) : '—';
    $('sdTitle').textContent = session.title || 'Session details';
    $('sdTrack').textContent = session.track || 'General track';
    $('sdEvent').textContent = [event.name, event.venue].filter(Boolean).join(' · ') || 'Event workspace';
    $('sdDescription').textContent = session.description || 'No description has been provided for this session.';
    $('sdDate').textContent = formatDate(session.date || event.event_date);
    $('sdStart').textContent = clock(session.start_time);
    $('sdEnd').textContent = clock(session.end_time);
    $('sdRoom').textContent = session.room || 'Not assigned';
    $('sdCapacity').textContent = fmt(session.capacity) + ' attendees';
    $('sdSpeakerName').textContent = speakerName || 'No speaker assigned';
    $('sdSpeakerAvatar').textContent = speakerName ? initials(speakerName) : '—';
    $('sdSpeakerMeta').textContent = [speaker?.designation, speaker?.company].filter(Boolean).join(' · ')
      || (speaker?.account_assigned ? 'Assigned speaker account' : speakerName ? 'Speaker listing' : 'Speaker details have not been assigned.');
    const speakerContact = [speaker?.email, speaker?.website].filter(Boolean).join(' · ');
    $('sdSpeakerContact').textContent = speakerContact;
    $('sdSpeakerContact').classList.toggle('dn', !speakerContact);
    $('sdSpeakerBio').textContent = speaker?.bio || '';
    $('sdSpeakerBio').classList.toggle('dn', !speaker?.bio);
    $('sdRegistered').textContent = fmt(attendance.registered_attendees);
    $('sdCheckins').textContent = fmt(attendance.actual_checkins);
    $('sdAttendanceRate').textContent = percent(attendance.attendance_rate);
    $('sdRemaining').textContent = fmt(attendance.remaining_capacity);
    $('sessionDetailsAttendanceBtn').classList.toggle('dn', !session.can_checkin);
    state.sessionDetailsId = Number(session.id) || fallbackId;
    $('sessionDetailsLoading').classList.add('dn');
    $('sessionDetailsError').classList.add('dn');
    $('sessionDetailsContent').classList.remove('dn');
  }

  async function viewSessionAttendance(id) {
    const result = await api('/sessions/' + id + '/checkins');
    $('sessionAttendanceTitle').textContent = result.session.title + ' · verified attendance';
    const tbody = $('sessionAttendanceTbody');
    if (!result.checkins.length) {
      tableState(tbody, 4, 'No verified check-ins for this session yet.');
    } else {
      tbody.innerHTML = result.checkins.map(checkin => `
        <tr><td>${escapeHTML(checkin.name)}</td><td>${escapeHTML(checkin.company || '—')}</td><td><span class="mono">${escapeHTML(checkin.pass_code)}</span></td><td>${escapeHTML(formatDateTime(checkin.checked_at))}</td></tr>`).join('');
    }
    $('sessionAttendanceCard').classList.remove('dn');
    $('sessionAttendanceCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function bindSchedule() {
    $('newSessionBtn').addEventListener('click', () => openSessionForm());
    $('cancelSessionBtn').addEventListener('click', closeSessionForm);
    $('sessionForm').addEventListener('submit', event => saveSession(event).catch(showModuleError));
    $('deleteSessionBtn').addEventListener('click', () => deleteSession().catch(showModuleError));
    $('closeAttendanceBtn').addEventListener('click', () => $('sessionAttendanceCard').classList.add('dn'));
    $('scanSess').addEventListener('change', () => loadScanLog().catch(() => {}));
    $('sessionDetailsModal').addEventListener('hidden.bs.modal', () => {
      state.sessionDetailsRequest += 1;
      state.sessionDetailsId = null;
    });
    $('sessionDetailsRetry').addEventListener('click', () => {
      if (state.sessionDetailsId) openSessionDetails(state.sessionDetailsId).catch(showModuleError);
    });
    $('sessionDetailsAttendanceBtn').addEventListener('click', () => {
      const id = state.sessionDetailsId;
      window.bootstrap.Modal.getOrCreateInstance($('sessionDetailsModal')).hide();
      if (id) viewSessionAttendance(id).catch(showModuleError);
    });
  }

  function appendScanLog(name, detail, ok) {
    const log = $('scanLog');
    const empty = log.querySelector('.empty-state');
    if (empty) empty.remove();
    const item = document.createElement('div');
    item.className = 'scan-entry';
    const dot = document.createElement('div');
    dot.className = 'scan-dot ' + (ok ? 'ok' : 'err');
    const copy = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'fw6';
    title.textContent = name;
    const subtitle = document.createElement('div');
    subtitle.className = 'chip-sub';
    subtitle.textContent = detail;
    copy.append(title, subtitle);
    const time = document.createElement('div');
    time.className = 'scan-time';
    time.textContent = formatTime(new Date().toISOString());
    item.append(dot, copy, time);
    log.prepend(item);
    while (log.children.length > 30) log.lastElementChild.remove();
  }

  async function loadScanLog(options = {}) {
    const sessionId = Number($('scanSess').value);
    if (!sessionId) {
      $('scanLog').innerHTML = '<div class="empty-state" style="padding:28px">No assigned session is available for check-in.</div>';
      return;
    }
    try {
      const result = await api('/sessions/' + sessionId + '/checkins');
      if (Number($('scanSess').value) !== sessionId) return;
      if (!result.checkins.length) {
        $('scanLog').innerHTML = '<div class="empty-state" style="padding:28px">No scans in this session yet.</div>';
        return;
      }
      $('scanLog').innerHTML = result.checkins.map(checkin => `
        <div class="scan-entry"><div class="scan-dot ok"></div><div><div class="fw6">${escapeHTML(checkin.name)}</div><div class="chip-sub">${escapeHTML(checkin.pass_code)}</div></div><div class="scan-time">${escapeHTML(formatTime(checkin.checked_at))}</div></div>`).join('');
    } catch (error) {
      if (!options.silent) throw error;
    }
  }

  async function handleScan(rawCode, mode, generation = state.workspaceGeneration) {
    if (state.scanBusy[mode]) return;
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code) return;
    const key = mode + ':' + code;
    const now = Date.now();
    if (now - (state.lastScans.get(key) || 0) < 2200) return;
    state.lastScans.set(key, now);
    state.scanBusy[mode] = true;
    const eventId = state.eventId;
    const messageId = mode === 'checkin' ? 'scanMsg' : 'leadMsg';
    setMessage(messageId, 'Verifying pass…');

    try {
      let result;
      if (mode === 'checkin') {
        const sessionId = Number($('scanSess').value);
        if (!sessionId) throw new Error('Select an assigned session before checking in a delegate.');
        result = await api('/checkin', 'POST', { pass_code: code, session_id: sessionId });
        if (state.eventId !== eventId || generation !== state.workspaceGeneration) return;
        appendScanLog(result.name, result.session, true);
        setMessage(messageId, result.name + ' checked in to ' + result.session + '.', 'success');
        const session = state.sessions.find(item => Number(item.id) === Number(result.session_id));
        if (session) session.checkin_count = Number(session.checkin_count || 0) + 1;
        renderSessionTable();
        playBeep();
        const attMap = {};
        state.sessions.forEach(item => { attMap[item.id] = Number(item.checkin_count || 0); });
        publishClientRealtime('events/' + eventId + '/attendance', attMap);
        publishClientRealtime('events/' + eventId + '/flow/' + Date.now(), {
          session_id: result.session_id,
          name: result.name,
          session: result.session,
          time: Date.now(),
          checked_at: result.checked_at
        });
      } else {
        result = await api('/lead', 'POST', { pass_code: code, notes: $('leadNotes').value.trim() });
        if (state.eventId !== eventId || generation !== state.workspaceGeneration) return;
        setMessage(messageId, 'Lead captured: ' + result.name + (result.company ? ' · ' + result.company : ''), 'success');
        $('leadManualForm').reset();
        playBeep();
        publishClientRealtime('events/' + eventId + '/leads/' + state.me.id, { count: Number(state.stats?.leads || 0) + 1 });
      }
      if (mode === 'checkin') $('manualCode').value = '';
      await Promise.allSettled([loadStats({ silent: true }), mode === 'lead' ? loadLeads({ silent: true }) : loadScanLog({ silent: true })]);
    } catch (error) {
      if (state.eventId !== eventId) return;
      const duplicate = Boolean(error.data?.already_checked_in);
      const detail = duplicate && error.data?.checked_at ? 'Already checked in at ' + formatDateTime(error.data.checked_at) : error.message;
      setMessage(messageId, detail, duplicate ? 'warning' : 'danger');
      if (mode === 'checkin') appendScanLog(error.data?.name || code, detail, false);
      toast(error.message, duplicate ? 'warning' : 'error');
    } finally {
      state.scanBusy[mode] = false;
    }
  }

  function setCameraStatus(active, mode) {
    if (mode === 'checkin' && $('camStatus')) {
      $('camStatus').textContent = active ? 'Camera active' : 'Camera off';
      $('camStatus').className = 'cam-status ' + (active ? 'on' : 'off');
    }
  }

  async function startCamera(mode) {
    if (!window.Html5Qrcode) throw new Error('The QR scanner library is unavailable.');
    if (camera.scanner && camera.mode === mode && !camera.starting) return;
    if (camera.starting) return;
    await stopCamera();
    camera.stopRequested = false;
    camera.starting = true;
    const generation = ++camera.generation;
    const elementId = mode === 'checkin' ? 'reader-checkin' : 'reader-lead';
    const instance = new Html5Qrcode(elementId, { verbose: false });
    camera.scanner = instance;
    camera.mode = mode;
    $('camOn').disabled = true;
    $('leadCamOn').disabled = true;
    camera.startPromise = (async () => {
      try {
        await instance.start({ facingMode: 'environment' }, { fps: 10, qrbox: { width: 220, height: 220 } }, decodedText => {
          handleScan(decodedText, mode, generation).catch(() => {});
        });
        if (camera.stopRequested || generation !== camera.generation) {
          try { await instance.stop(); } catch (_) {}
          return;
        }
        setCameraStatus(true, mode);
        toast(mode === 'checkin' ? 'Check-in camera started.' : 'Lead camera started.', 'success');
      } catch (error) {
        console.warn('Camera start failed.', error);
        if (camera.scanner === instance) {
          camera.scanner = null;
          camera.mode = null;
          try { instance.clear(); } catch (_) {}
        }
        toast('Camera access failed. Allow camera permission and use localhost or HTTPS, or enter the pass code manually.', 'warning');
      } finally {
        if (generation === camera.generation) {
          camera.starting = false;
          $('camOn').disabled = false;
          $('leadCamOn').disabled = false;
        }
        if (!camera.stopRequested && generation !== camera.generation) {
          try { await instance.stop(); } catch (_) {}
        }
      }
    })();
    await camera.startPromise;
  }

  async function stopCamera() {
    const previousMode = camera.mode;
    camera.generation += 1;
    camera.stopRequested = true;
    if (camera.startPromise) {
      try { await camera.startPromise; } catch (_) {}
    }
    const instance = camera.scanner;
    camera.scanner = null;
    camera.mode = null;
    camera.starting = false;
    camera.startPromise = null;
    $('camOn').disabled = false;
    $('leadCamOn').disabled = false;
    setCameraStatus(false, previousMode || 'checkin');
    if (instance) {
      try { await instance.stop(); } catch (_) {}
      try { instance.clear(); } catch (_) {}
    }
  }

  function playBeep() {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      const context = new AudioContextClass();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.frequency.value = 880;
      gain.gain.setValueAtTime(0.15, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.2);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.2);
      oscillator.onended = () => context.close();
    } catch (_) {}
  }

  function bindCheckin() {
    $('manualForm').addEventListener('submit', event => {
      event.preventDefault();
      handleScan($('manualCode').value, 'checkin');
    });
    $('camOn').addEventListener('click', () => startCamera('checkin').catch(error => toast(error.message, 'error')));
    $('camOff').addEventListener('click', stopCamera);
    $('leadManualForm').addEventListener('submit', event => {
      event.preventDefault();
      handleScan($('leadCode').value, 'lead');
    });
    $('leadCamOn').addEventListener('click', () => startCamera('lead').catch(error => toast(error.message, 'error')));
    $('leadCamOff').addEventListener('click', stopCamera);
    $('goMyLeadsBtn').addEventListener('click', () => showPage('myLeads'));
    $('goSponsorRoiBtn').addEventListener('click', () => showPage('roi'));
  }

  async function loadLeads(options = {}) {
    try {
      const leads = await api('/leads');
      state.leads = Array.isArray(leads) ? leads : [];
      const tbody = $('leadsTbody');
      if (!state.leads.length) {
        tableState(tbody, 6, 'No qualified leads have been captured yet.');
        return;
      }
      tbody.innerHTML = state.leads.map(lead => `
        <tr>
          <td><div class="delegate-chip"><div class="chip-avatar">${escapeHTML(initials(lead.name))}</div><div><div class="chip-name">${escapeHTML(lead.name)}</div><div class="chip-sub">${escapeHTML(lead.email)}</div></div></div></td>
          <td>${escapeHTML(lead.company || '—')}<div class="chip-sub">${escapeHTML(lead.designation || '')}</div></td>
          <td>${escapeHTML(lead.phone || '—')}</td>
          <td>${escapeHTML(lead.notes || '—')}</td>
          <td>${escapeHTML(lead.sponsor_name || '—')}</td>
          <td>${escapeHTML(formatDateTime(lead.captured_at))}</td>
        </tr>`).join('');
    } catch (error) {
      if (!options.silent) throw error;
    }
  }

  function bindLeads() {
    $('exportLeadsBtn').addEventListener('click', async () => {
      try {
        const leads = await api('/leads');
        downloadCsv([
          ['Name', 'Email', 'Company', 'Designation', 'Phone', 'Pass code', 'Notes', 'Sponsor', 'Captured'],
          ...leads.map(lead => [lead.name, lead.email, lead.company, lead.designation, lead.phone, lead.pass_code, lead.notes, lead.sponsor_name, lead.captured_at])
        ], 'EventIntel_Leads_' + state.eventId + '.csv');
        toast('Lead CSV downloaded.', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  }

  async function loadPolls(options = {}) {
    try {
      const polls = await api('/polls');
      state.polls = Array.isArray(polls) ? polls : [];
      state.activePoll = state.polls.find(poll => poll.is_active) || state.polls[0] || null;
      renderPoll();
    } catch (error) {
      if (!options.silent) throw error;
    }
  }

  function renderPoll() {
    ensurePollChart();
    const poll = state.activePoll;
    $('pollAdminCard').classList.toggle('dn', state.me.role !== 'organizer');
    if (!poll) {
      $('pollQ').textContent = 'No audience poll has been published.';
      $('pollStatus').textContent = 'Not started';
      $('pollHint').textContent = state.me.role === 'organizer' ? 'Create a poll to start live audience engagement.' : 'Results will appear when the organizer publishes a poll.';
      $('pollOpts').innerHTML = '<div class="empty-state">No poll options available.</div>';
      $('pollManageActions').classList.add('dn');
      $('pollTotal').textContent = '0 votes';
      if (state.charts.poll) {
        state.charts.poll.data.labels = [];
        state.charts.poll.data.datasets[0].data = [];
        state.charts.poll.update();
      }
      return;
    }
    $('pollQ').textContent = poll.question;
    $('pollStatus').textContent = poll.is_active ? 'Live' : 'Closed';
    $('pollHint').textContent = poll.my_vote ? 'Your recorded vote: ' + poll.my_vote : poll.is_active ? 'Select one option. Each account can vote once.' : 'Voting is closed. Final results are shown below.';
    $('pollTotal').textContent = fmt(poll.total_votes) + (Number(poll.total_votes) === 1 ? ' vote' : ' votes');
    $('pollManageActions').classList.toggle('dn', !(poll.can_manage && poll.is_active));
    $('pollOpts').innerHTML = poll.options.map(option => {
      const count = Number(poll.votes?.[option] || 0);
      const percentage = poll.total_votes ? Math.round(count / poll.total_votes * 100) : 0;
      const voted = poll.my_vote === option;
      const disabled = !poll.is_active || Boolean(poll.my_vote);
      return `<button type="button" class="poll-btn ${voted ? 'voted' : ''}" data-poll-option="${escapeHTML(option)}" ${disabled ? 'disabled' : ''}>
        <span class="poll-bar" style="width:${percentage}%"></span><span class="poll-label">${escapeHTML(option)}</span><span class="poll-pct">${fmt(count)} · ${percentage}%</span>
      </button>`;
    }).join('');
    qsa('[data-poll-option]').forEach(button => button.addEventListener('click', () => votePoll(button.dataset.pollOption, button)));
    updatePollChart(poll);
  }

  function updatePollChart(poll) {
    if (!state.charts.poll) return;
    state.charts.poll.data.labels = poll.options || [];
    state.charts.poll.data.datasets[0].data = (poll.options || []).map(option => Number(poll.votes?.[option] || 0));
    state.charts.poll.update();
  }

  function updatePollVisuals(poll) {
    if (!state.activePoll || Number(poll.id) !== Number(state.activePoll.id)) return;
    state.activePoll = Object.assign({}, state.activePoll, poll);
    $('pollTotal').textContent = fmt(poll.total_votes) + (Number(poll.total_votes) === 1 ? ' vote' : ' votes');
    qsa('[data-poll-option]').forEach(button => {
      const option = button.dataset.pollOption;
      const count = Number(poll.votes?.[option] || 0);
      const percentage = poll.total_votes ? Math.round(count / poll.total_votes * 100) : 0;
      button.querySelector('.poll-bar').style.width = percentage + '%';
      button.querySelector('.poll-pct').textContent = fmt(count) + ' · ' + percentage + '%';
    });
    updatePollChart(poll);
  }

  async function votePoll(option, button) {
    if (!state.activePoll || button.disabled) return;
    button.disabled = true;
    try {
      const result = await api('/polls/vote', 'POST', { poll_id: state.activePoll.id, option });
      state.activePoll = Object.assign({}, state.activePoll, result.poll, { my_vote: option });
      renderPoll();
      publishClientRealtime('events/' + state.eventId + '/polls/' + state.activePoll.id, result.poll);
      toast('Your vote was recorded.', 'success');
      loadPolls({ silent: true });
    } catch (error) {
      button.disabled = false;
      toast(error.message, 'error');
      loadPolls({ silent: true });
    }
  }

  async function createPoll(event) {
    event.preventDefault();
    const options = qsa('.poll-option-input').map(input => input.value.trim()).filter(Boolean);
    await api('/polls', 'POST', { question: $('pollQuestion').value.trim(), options });
    $('pollForm').reset();
    await loadPolls();
    if (state.activePoll) {
      publishClientRealtime('events/' + state.eventId + '/polls/' + state.activePoll.id, state.activePoll);
    }
    toast('Live poll published.', 'success');
  }

  async function togglePoll() {
    if (!state.activePoll) return;
    const pollId = state.activePoll.id;
    await api('/polls/' + pollId, 'PUT', { is_active: false });
    await loadPolls();
    if (state.activePoll) {
      publishClientRealtime('events/' + state.eventId + '/polls/' + pollId, state.activePoll);
    }
    toast('Poll closed. Final results remain available.', 'success');
  }

  function bindPolls() {
    $('pollForm').addEventListener('submit', event => createPoll(event).catch(showModuleError));
    $('togglePollBtn').addEventListener('click', () => togglePoll().catch(showModuleError));
  }

  async function loadNetworking(options = {}) {
    try {
      const data = await api('/networking');
      state.networkingData = data;
      renderNetworking();
    } catch (error) {
      if (!options.silent) throw error;
    }
  }

  function renderNetworking() {
    const data = state.networkingData;
    if (!data) return;
    const requests = data.requests || [];
    $('incomingRequestsCard').classList.toggle('dn', requests.length === 0);
    $('incomingRequests').innerHTML = requests.map(request => `
      <div class="networking-card">
        <div class="chip-avatar">${escapeHTML(initials(request.name))}</div>
        <div style="flex:1"><div class="chip-name">${escapeHTML(request.name)}</div><div class="chip-sub">${escapeHTML(request.email)}</div><div class="card-sub mt1">${escapeHTML(request.note || 'No note supplied.')}</div></div>
        <div class="flex gap1"><button class="btn btn-success btn-sm" data-request-action="accept" data-id="${Number(request.id)}">Accept</button><button class="btn btn-ghost btn-sm" data-request-action="decline" data-id="${Number(request.id)}">Decline</button></div>
      </div>`).join('');
    qsa('[data-request-action]').forEach(button => button.addEventListener('click', () => respondNetworking(Number(button.dataset.id), button.dataset.requestAction, button)));

    if ($('networkSummary')) {
      $('networkSummary').textContent = `${fmt(data.total_connections || 0)} active connections in this workspace · ${fmt(requests.length)} incoming requests`;
    }

    const filter = state.networkFilter || 'all';
    const query = (state.networkQuery || '').toLowerCase();
    const participants = (data.participants || []).filter(p => {
      const status = p.connection_status || 'none';
      if (filter === 'connected' && status !== 'connected') return false;
      if (filter === 'pending' && status !== 'pending') return false;
      if (filter === 'discover' && status !== 'none' && status !== 'declined') return false;
      if (!query) return true;
      return `${p.name} ${p.email} ${p.company || ''} ${p.role}`.toLowerCase().includes(query);
    });

    $('networkingList').innerHTML = participants.length ? participants.map(participant => {
      const status = participant.connection_status || 'none';
      const direction = participant.connection_direction || '';
      let action = '';
      if (status === 'none' || status === 'declined') {
        action = '<button class="btn btn-outline btn-sm" data-connect-id="' + Number(participant.id) + '">Connect</button>';
      } else if (status === 'pending' && direction === 'incoming' && participant.connection_id) {
        action = `<div class="flex gap1"><button class="btn btn-success btn-sm" data-card-resp="accept" data-id="${Number(participant.connection_id)}">Accept</button><button class="btn btn-ghost btn-sm" data-card-resp="decline" data-id="${Number(participant.connection_id)}">Decline</button></div>`;
      } else if (status === 'pending') {
        action = '<span class="status-pill">Request sent</span>';
      } else {
        action = '<span class="status-pill live">Connected</span>';
      }
      return `<div class="networking-card">
        <div class="chip-avatar">${escapeHTML(initials(participant.name))}</div>
        <div style="flex:1">
          <div class="chip-name">${escapeHTML(participant.name)}</div>
          <div class="chip-sub">${escapeHTML(participant.email)}</div>
          <span class="role-pill ${escapeHTML(participant.role)}">${escapeHTML(roleLabel(participant.role))}</span>
          ${participant.company ? '<div class="card-sub mt1">' + escapeHTML(participant.company) + '</div>' : ''}
          ${status === 'connected' && participant.connection_note ? '<div class="chip-sub mt1">' + escapeHTML(participant.connection_note) + '</div>' : ''}
        </div>
        <div>${action}</div>
      </div>`;
    }).join('') : '<div class="card empty-state">No participants match this filter in the current workspace.</div>';
    qsa('[data-connect-id]').forEach(button => button.addEventListener('click', () => connectParticipant(Number(button.dataset.connectId), button)));
    qsa('[data-card-resp]').forEach(button => button.addEventListener('click', () => respondNetworking(Number(button.dataset.id), button.dataset.cardResp, button)));
  }

  async function connectParticipant(userId, button) {
    button.disabled = true;
    try {
      await api('/networking/connect', 'POST', { receiver_id: userId, note: $('networkNote').value.trim() });
      toast('Networking invitation sent.', 'success');
      await loadNetworking();
      publishClientRealtime('events/' + state.eventId + '/networking', { updated_at: Date.now(), total_connections: state.networkingData?.total_connections || 0 });
      loadStats({ silent: true }).catch(() => {});
    } catch (error) {
      toast(error.message, 'error');
      button.disabled = false;
    }
  }

  async function respondNetworking(id, action, button) {
    button.disabled = true;
    try {
      await api('/networking/' + id, 'PUT', { action });
      toast(action === 'accept' ? 'Connection invitation accepted.' : 'Connection invitation declined.', 'success');
      await loadNetworking();
      publishClientRealtime('events/' + state.eventId + '/networking', { updated_at: Date.now(), total_connections: state.networkingData?.total_connections || 0 });
      loadStats({ silent: true }).catch(() => {});
    } catch (error) {
      toast(error.message, 'error');
      button.disabled = false;
    }
  }

  function bindNetworking() {
    $('refreshNetworkBtn').addEventListener('click', () => loadNetworking().catch(showModuleError));
    qsa('[data-net-filter]').forEach(button => button.addEventListener('click', () => {
      state.networkFilter = button.dataset.netFilter;
      qsa('[data-net-filter]').forEach(b => {
        b.classList.toggle('btn-primary', b === button);
        b.classList.toggle('btn-ghost', b !== button);
      });
      renderNetworking();
    }));
    if ($('networkSearch')) {
      $('networkSearch').addEventListener('input', event => {
        state.networkQuery = event.target.value;
        renderNetworking();
      });
    }
  }

  async function loadMyPass(options = {}) {
    try {
      const pass = await api('/my-pass');
      state.currentPass = pass;
      $('mpEvent').textContent = pass.event.name + (pass.event.venue ? ' · ' + pass.event.venue : '');
      $('mpName').textContent = pass.name;
      $('mpCompany').textContent = pass.company || '';
      $('mpDesig').textContent = [pass.designation, pass.event.event_date].filter(Boolean).join(' · ');
      $('mpCode').textContent = pass.pass_code;
      renderQr($('mpQR'), pass.pass_code);
      const attended = pass.attended || [];
      $('myAttendedList').innerHTML = attended.length
        ? attended.map(item => '<div class="flow-entry"><div class="scan-dot ok"></div><div><div class="flow-name">' + escapeHTML(item.title) + '</div><div class="flow-sess">' + escapeHTML([item.speaker_name, item.room].filter(Boolean).join(' · ')) + '</div></div><div class="flow-time">' + escapeHTML(formatTime(item.checked_at)) + '</div></div>').join('')
        : 'No checked-in sessions yet.';
    } catch (error) {
      if (!options.silent) throw error;
    }
  }

  function bindPass() {
    $('downloadMyPass').addEventListener('click', () => {
      if (!state.currentPass) return toast('Your pass is still loading.', 'warning');
      downloadPassPdf(state.currentPass).catch(error => toast(error.message, 'error'));
    });
  }

  function configureRoiPage() {
    const sponsor = state.me.role === 'sponsor';
    $('roiTitle').textContent = sponsor ? 'Sponsor Value Report' : 'Event ROI Report';
    $('roiSubtitle').textContent = sponsor ? 'Lead pipeline, sponsorship investment and cost per qualified lead.' : 'Event revenue, cost, attendance and sponsor engagement performance.';
    $('sponsorPackageCard').classList.toggle('dn', !sponsor);
    $('organizerRoiDetails').classList.toggle('dn', sponsor);
    $('reportFormulaTitle').textContent = sponsor ? 'Sponsor ROI Model' : 'Organizer Event ROI Model';
    $('reportFormula').textContent = sponsor
      ? 'Sponsor ROI = (qualified lead pipeline value - sponsorship investment) / sponsorship investment.'
      : 'Event ROI = (event revenue - total event cost) / total event cost.';
    $('prROILabel').textContent = sponsor ? 'Estimated sponsor ROI' : 'Event ROI';
    $('prCPLLabel').textContent = sponsor ? 'Cost per lead (PKR)' : 'Sponsor investment / lead (PKR)';
    $('roiBtn').textContent = sponsor ? 'Generate sponsor value PDF' : 'Generate event ROI PDF';
    if (sponsor && state.stats?.sponsor) {
      $('packageName').value = state.stats.sponsor.package_name || 'Corporate Sponsor';
      $('packageInvestment').value = state.stats.sponsor.investment || 0;
      $('packageLeadValue').value = state.stats.sponsor.value_per_lead || 0;
    }
  }

  async function saveSponsorPackage(event) {
    event.preventDefault();
    await api('/sponsor-package', 'PUT', {
      package_name: $('packageName').value.trim(),
      investment: Number($('packageInvestment').value || 0),
      value_per_lead: Number($('packageLeadValue').value || 0)
    });
    await loadStats({ silent: true });
    configureRoiPage();
    toast('Sponsor package assumptions saved.', 'success');
  }

  function renderRoiPreview(stats) {
    const sponsor = state.me.role === 'sponsor';
    const roi = sponsor ? stats.sponsor?.roi_pct || 0 : stats.event?.roi_pct || 0;
    const cpl = sponsor ? stats.sponsor?.cost_per_lead : stats.leads > 0 ? Number(stats.event?.sponsor_investment || 0) / stats.leads : null;
    $('prROI').textContent = percent(roi);
    $('prCPL').textContent = cpl === null || cpl === undefined ? 'N/A' : money(cpl);
    $('prAtt').textContent = percent(stats.attendance_rate);
    $('prLeads').textContent = fmt(stats.leads);
    $('prReg').textContent = fmt(stats.registered);
    $('prRevenue').textContent = money(stats.event?.revenue);
    $('prEventCost').textContent = money(stats.event?.cost);
    $('roiPreview').classList.remove('dn');
    $('roiPlaceholder').classList.add('dn');
    return { sponsor, roi, cpl };
  }

  async function generateRoiReport() {
    const button = $('roiBtn');
    button.disabled = true;
    try {
      const stats = await loadStats({ silent: true });
      const values = renderRoiPreview(stats);
      if (!window.jspdf?.jsPDF) throw new Error('The PDF library is unavailable.');
      const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
      const event = stats.event;
      const sponsor = stats.sponsor;
      doc.setProperties({ title: values.sponsor ? 'EventIntel Sponsor Value Report' : 'EventIntel Event ROI Report', subject: event.name, author: 'EventIntel' });
      doc.setFillColor(91, 138, 245);
      doc.rect(0, 0, 210, 42, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(22);
      doc.setFont(undefined, 'bold');
      doc.text('EventIntel', 14, 19);
      doc.setFontSize(11);
      doc.setFont(undefined, 'normal');
      doc.text(values.sponsor ? 'Sponsor Value & Lead Performance Report' : 'Corporate Event ROI Report', 14, 29);
      doc.setFontSize(8);
      doc.text('Generated ' + new Date().toLocaleString('en-PK'), 14, 37);

      doc.setTextColor(13, 17, 23);
      doc.setFontSize(13);
      doc.setFont(undefined, 'bold');
      doc.text('Event overview', 14, 56);
      doc.setFont(undefined, 'normal');
      doc.setFontSize(10);
      doc.setTextColor(50, 60, 80);
      doc.text('Event: ' + event.name, 14, 65);
      doc.text('Date: ' + formatDate(event.event_date) + '    Venue: ' + (event.venue || 'To be announced'), 14, 73);
      doc.text('Reporting account: ' + state.me.name + ' (' + roleLabel(state.me.role) + ')', 14, 81);

      const drawRows = (title, rows, startY) => {
        doc.setTextColor(13, 17, 23);
        doc.setFontSize(12);
        doc.setFont(undefined, 'bold');
        doc.text(title, 14, startY);
        rows.forEach(([label, value], index) => {
          const y = startY + 11 + index * 10;
          if (index % 2 === 0) {
            doc.setFillColor(243, 246, 255);
            doc.rect(14, y - 6, 182, 9, 'F');
          }
          doc.setFont(undefined, 'normal');
          doc.setFontSize(9.5);
          doc.setTextColor(50, 60, 80);
          doc.text(label, 18, y);
          doc.setFont(undefined, 'bold');
          doc.setTextColor(91, 138, 245);
          doc.text(String(value), 192, y, { align: 'right' });
        });
        return startY + 14 + rows.length * 10;
      };

      let y = drawRows('Delegate engagement & attendance', [
        ['Registered delegates', fmt(stats.registered)],
        ['Distinct delegates attended', fmt(stats.checkins)],
        ['Verified session check-ins', fmt(stats.session_checkins)],
        ['Attendance rate', percent(stats.attendance_rate)],
        ['Networking connections', fmt(stats.connections)],
        ['Audience poll votes', fmt(stats.poll_votes)]
      ], 101);

      if (values.sponsor) {
        y = drawRows('Sponsor lead value model', [
          ['Package', sponsor?.package_name || 'Corporate Sponsor'],
          ['Sponsorship investment', money(sponsor?.investment)],
          ['Value per qualified lead', money(sponsor?.value_per_lead)],
          ['Qualified leads captured', fmt(stats.leads)],
          ['Lead pipeline value', money(sponsor?.pipeline_value)],
          ['Cost per qualified lead', values.cpl === null ? 'N/A' : money(values.cpl)],
          ['Estimated sponsor ROI', percent(values.roi)]
        ], y + 10);
      } else {
        y = drawRows('Event financial performance', [
          ['Event revenue', money(event.revenue)],
          ['Total event cost', money(event.cost)],
          ['Net event return', money(Number(event.revenue) - Number(event.cost))],
          ['Sponsor investment', money(event.sponsor_investment)],
          ['Qualified sponsor leads', fmt(stats.leads)],
          ['Sponsor investment per lead', values.cpl === null ? 'N/A' : money(values.cpl)],
          ['Event ROI', percent(values.roi)]
        ], y + 10);
      }

      doc.setFontSize(8);
      doc.setFont(undefined, 'normal');
      doc.setTextColor(125, 133, 144);
      doc.text('EventIntel · Corporate Event ROI & Delegate Engagement', 105, 285, { align: 'center' });
      doc.save('EventIntel_' + (values.sponsor ? 'Sponsor_Value_' : 'Event_ROI_') + state.eventId + '.pdf');
      state.roiData = { stats, values };
      toast('ROI report generated and downloaded.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  function bindRoi() {
    $('sponsorPackageForm').addEventListener('submit', event => saveSponsorPackage(event).catch(showModuleError));
    $('roiBtn').addEventListener('click', generateRoiReport);
  }

  async function changePassword(event) {
    event.preventDefault();
    if ($('newPassword').value !== $('confirmPassword').value) {
      setMessage('passwordMsg', 'New password and confirmation do not match.', 'danger');
      return;
    }
    const button = $('passwordForm').querySelector('button[type="submit"]');
    button.disabled = true;
    setMessage('passwordMsg', 'Updating password…');
    try {
      const result = await api('/change-password', 'POST', {
        current_password: $('currentPassword').value,
        new_password: $('newPassword').value
      });
      state.token = result.token;
      state.me.has_password = true;
      persistSession();
      updateUserInterface();
      $('passwordForm').reset();
      setMessage('passwordMsg', 'Password updated. Your active session token was rotated.', 'success');
      toast('Password updated successfully.', 'success');
    } catch (error) {
      setMessage('passwordMsg', error.message, 'danger');
    } finally {
      button.disabled = false;
    }
  }

  function bindAccount() {
    $('passwordForm').addEventListener('submit', changePassword);
  }

  async function boot() {
    initExternalServices();
    bindAuthentication();
    bindWorkspaceManagement();
    bindDelegateTools();
    bindSchedule();
    bindCheckin();
    bindLeads();
    bindPolls();
    bindNetworking();
    bindPass();
    bindRoi();
    bindAccount();
    await Promise.all([loadPublicEvents(), loadAuthConfig()]);

    const token = readStorage('ei_tok');
    const user = storedUser();
    if (!token || !user) return;
    state.token = token;
    try {
      state.me = await api('/me');
      persistSession();
      await startApp();
    } catch (error) {
      state.token = null;
      state.me = null;
      persistSession();
      if (error?.status !== 401) setMessage('loginErr', 'Saved session could not be verified. Please sign in again.', 'warning');
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    boot().catch(error => {
      console.error(error);
      setMessage('loginErr', error.message || 'EventIntel could not start.', 'danger');
    });
  });
})();
