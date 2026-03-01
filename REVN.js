/* ═══════════════════════════════
   REVN  ·  JavaScript principal
═══════════════════════════════ */

// ── DB: localStorage (caché) + Firebase (nube) ──
const DB = {
  get(k) {
    try { return JSON.parse(localStorage.getItem('revn_'+k) ?? 'null'); } catch { return null; }
  },
  set(k, v) {
    localStorage.setItem('revn_meta_'+k, Date.now());
    localStorage.setItem('revn_'+k, JSON.stringify(v));
    // Subir a Firestore via REST si hay sesión activa
    if (window._fbReady && window._fbUID && window._fbSetDocRest) {
      window._fbSetDocRest(`users/${window._fbUID}/data/${k}`, {
        v: JSON.stringify(v), t: Date.now()
      }).catch(() => {});
    }
  },
  def(k, d) {
    if (DB.get(k) === null) DB.set(k, d);
    return DB.get(k);
  }
};

// ── FIREBASE ──
window._fbReady = false;
window._fbUID   = null;

// ── FIREBASE CONFIG ──
const FB_API_KEY   = "AIzaSyBxjzUleUbOZh9xhxW52Lkxc3r3ERUv6yU";
const FB_PROJECT   = "revn-7e453";
const FB_AUTH_URL  = `https://identitytoolkit.googleapis.com/v1/accounts`;
const FB_DB_URL    = `https://firestore.googleapis.com/v1/projects/${FB_PROJECT}/databases/(default)/documents`;

// Auth con REST API — funciona en web y APK sin problemas
window._fbReady = false;
window._fbUID   = null;

// Guardar/leer token localmente
function saveAuthToken(data) {
  localStorage.setItem('revn_auth', JSON.stringify({
    idToken:      data.idToken,
    refreshToken: data.refreshToken,
    uid:          data.localId,
    email:        data.email,
    displayName:  data.displayName || data.email?.split('@')[0] || 'Usuario',
    expiresAt:    Date.now() + parseInt(data.expiresIn||3600) * 1000
  }));
}

function getAuthToken() {
  try { return JSON.parse(localStorage.getItem('revn_auth') || 'null'); } catch { return null; }
}

function clearAuthToken() {
  localStorage.removeItem('revn_auth');
}

async function refreshIdToken(refreshToken) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `https://securetoken.googleapis.com/v1/token?key=${FB_API_KEY}`, true);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.timeout = 10000;
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        if (data.id_token) {
          const auth = getAuthToken();
          if (auth) {
            auth.idToken   = data.id_token;
            auth.expiresAt = Date.now() + parseInt(data.expires_in||3600)*1000;
            localStorage.setItem('revn_auth', JSON.stringify(auth));
          }
          resolve(data.id_token);
        } else resolve(null);
      } catch(e) { resolve(null); }
    };
    xhr.onerror = () => resolve(null);
    xhr.ontimeout = () => resolve(null);
    xhr.send(JSON.stringify({ grant_type: 'refresh_token', refresh_token: refreshToken }));
  });
}

async function getValidToken() {
  const auth = getAuthToken(); if (!auth) return null;
  if (Date.now() < auth.expiresAt - 60000) return auth.idToken;
  return await refreshIdToken(auth.refreshToken);
}

async function fetchFirebaseProfile(idToken) {
  try {
    let data;
    if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
      const { CapacitorHttp } = window.Capacitor.Plugins;
      if (CapacitorHttp) {
        const res = await CapacitorHttp.post({
          url: `${FB_AUTH_URL}:lookup?key=${FB_API_KEY}`,
          headers: { 'Content-Type': 'application/json' },
          data: { idToken }
        });
        data = res.data;
      }
    } else {
      const res = await fetch(`${FB_AUTH_URL}:lookup?key=${FB_API_KEY}`, {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ idToken })
      });
      data = await res.json();
    }
    if (data && data.users && data.users[0]) {
      const u = data.users[0];
      const auth = getAuthToken();
      if (auth) {
        auth.displayName = u.displayName || auth.displayName;
        auth.email = u.email || auth.email;
        localStorage.setItem('revn_auth', JSON.stringify(auth));
      }
      return u;
    }
  } catch(e) { console.warn('Profile fetch error:', e); }
  return null;
}

async function initFirebase() {
  setSyncStatus('connecting');

  // Helper: usa CapacitorHttp en APK, fetch normal en web
  async function httpPost(url, body) {
    if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
      const { CapacitorHttp } = window.Capacitor.Plugins;
      if (CapacitorHttp) {
        const res = await CapacitorHttp.post({
          url,
          headers: { 'Content-Type': 'application/json' },
          data: body
        });
        return res.data;
      }
    }
    // Fallback web
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return res.json();
  }

  // Firestore helpers usando REST
  window._fbSetDocRest = async (path, data) => {
    const token = await getValidToken(); if (!token) return;
    const fields = {};
    Object.entries(data).forEach(([k,v]) => {
      if (typeof v === 'string')  fields[k] = { stringValue: v };
      else if (typeof v === 'number') fields[k] = { integerValue: String(v) };
      else fields[k] = { stringValue: String(v) };
    });
    const url = `${FB_DB_URL}/${path}?updateMask.fieldPaths=${Object.keys(data).join('&updateMask.fieldPaths=')}`;
    const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };
    try {
      if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
        const { CapacitorHttp } = window.Capacitor.Plugins;
        if (CapacitorHttp) { await CapacitorHttp.patch({ url, headers, data: { fields } }); return; }
      }
      await fetch(url, { method: 'PATCH', headers, body: JSON.stringify({ fields }) });
    } catch(e) {}
  };

  window._fbGetDocs = async (collPath) => {
    const token = await getValidToken(); if (!token) return [];
    const url = `${FB_DB_URL}/${collPath}`;
    const headers = { 'Authorization': `Bearer ${token}` };
    try {
      let data;
      if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
        const { CapacitorHttp } = window.Capacitor.Plugins;
        if (CapacitorHttp) {
          const res = await CapacitorHttp.get({ url, headers });
          data = res.data;
        }
      }
      if (!data) {
        const res = await fetch(url, { headers });
        data = await res.json();
      }
      if (!data.documents) return [];
      return data.documents.map(doc => {
        const id = doc.name.split('/').pop();
        const fields = {};
        Object.entries(doc.fields||{}).forEach(([k,v]) => {
          fields[k] = v.stringValue ?? v.integerValue ?? v.booleanValue ?? null;
        });
        return { id, ...fields };
      });
    } catch { return []; }
  };

  // Override DB.set to use REST
  const _origSet2 = DB.set.bind({});
  DB.set = function(k, v) {
    localStorage.setItem('revn_meta_' + k, Date.now());
    localStorage.setItem('revn_' + k, JSON.stringify(v));
    const auth = getAuthToken();
    if (auth?.uid) {
      window._fbSetDocRest(`users/${auth.uid}/data/${k}`, {
        v: JSON.stringify(v),
        t: Date.now()
      }).catch(()=>{});
    }
  };

  window._fbSignIn = async (email, pass) => {
    try {
      const data = await httpPost(`${FB_AUTH_URL}:signInWithPassword?key=${FB_API_KEY}`, {
        email, password: pass, returnSecureToken: true
      });
      if (data.error) {
        const msg = data.error.message || '';
        if (msg.includes('INVALID_PASSWORD') || msg.includes('EMAIL_NOT_FOUND') || msg.includes('INVALID_LOGIN_CREDENTIALS') || msg.includes('INVALID_EMAIL')) {
          showToast('Email o contraseña incorrectos');
        } else {
          showToast('Error: ' + msg);
        }
        return;
      }
      saveAuthToken(data);
      try {
        const profile = await fetchFirebaseProfile(data.idToken);
        if (profile && profile.displayName) data.displayName = profile.displayName;
        saveAuthToken(data);
      } catch(e) {}
      onUserLoggedIn(data);
    } catch(e) {
      showToast('Sin conexión: ' + e.message);
    }
  };

  window._fbRegister = async (name, email, pass) => {
    try {
      // 1. Crear cuenta
      const res  = await fetch(`${FB_AUTH_URL}:signUp?key=${FB_API_KEY}`, {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ email, password: pass, returnSecureToken: true })
      });
      const data = await res.json();
      if (data.error) {
        const msg = data.error.message;
        if (msg.includes('EMAIL_EXISTS')) { showToast('Ese email ya está registrado'); }
        else if (msg.includes('WEAK_PASSWORD')) { showToast('La contraseña debe tener al menos 6 caracteres'); }
        else { showToast('Error: ' + msg); }
        return;
      }
      // 2. Actualizar nombre
      await fetch(`${FB_AUTH_URL}:update?key=${FB_API_KEY}`, {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ idToken: data.idToken, displayName: name, returnSecureToken: true })
      });
      data.displayName = name;
      saveAuthToken(data);
      onUserLoggedIn(data);
      showToast('✅ Cuenta creada');
    } catch(e) { showToast('Sin conexión'); }
  };

  window._fbSignOut = () => {
    clearAuthToken();
    window._fbReady = false;
    window._fbUID   = null;
    showLoginScreen();
  };

  // Comprobar sesión guardada
  const savedAuth = getAuthToken();
  if (savedAuth) {
    const token = await getValidToken();
    if (token) {
      // Refrescar perfil para obtener displayName actualizado
      const profile = await fetchFirebaseProfile(token);
      if (profile && profile.displayName) {
        savedAuth.displayName = profile.displayName;
        savedAuth.email = profile.email || savedAuth.email;
        localStorage.setItem('revn_auth', JSON.stringify(savedAuth));
      }
      onUserLoggedIn(savedAuth);
      return;
    }
  }
  showLoginScreen();
}

async function onUserLoggedIn(userData) {
  hideLoginScreen();
  window._fbUID   = userData.localId || userData.uid;
  window._fbReady = true;

  const displayName = userData.displayName || userData.email?.split('@')[0] || 'Usuario';

  updateUserUI({
    displayName,
    email: userData.email,
    uid: window._fbUID
  });

  // Actualizar también el saludo del home directamente
  const homeUserEl = document.getElementById('home-user');
  if (homeUserEl && displayName !== 'Usuario') homeUserEl.textContent = displayName;

  setSyncStatus('syncing');

  // Esperar a que _fbGetDocs esté disponible (por si initFirebase aún carga)
  let retries = 0;
  while (!window._fbGetDocs && retries < 20) {
    await new Promise(r => setTimeout(r, 200));
    retries++;
  }
  if (!window._fbGetDocs) {
    setSyncStatus('error');
    showToast('Error de conexión con la nube');
    return;
  }

  // Sincronizar datos con REST
  try {
    const docs = await window._fbGetDocs(`users/${window._fbUID}/data`);
    // Siempre aplicar datos de la nube si existen (la nube es la fuente de verdad)
    if (docs.length > 0) {
      docs.forEach(d => {
        if (d.v) {
          localStorage.setItem('revn_' + d.id, d.v);
          localStorage.setItem('revn_meta_' + d.id, d.t || Date.now());
        }
      });
      migrateSchedule();
      loadTheme();
      updateHomeStats();
      renderHomeNext();
      renderHomeExtras();
      updateFocusXP();
      const p = document.querySelector('.page.active');
      if (p) {
        const pg = p.id.replace('page-','');
        if (pg==='notes')    renderNotes();
        if (pg==='grades')   renderSubjects();
        if (pg==='calendar') renderCalendar();
        if (pg==='workouts') renderRoutines();
        if (pg==='habits')   { renderHabits(); renderHabitStats(); }
        if (pg==='budget')   renderBudget();
        if (pg==='tasks')    renderTasks();
        if (pg==='weight')   renderWeight();
      }
    }

    // Subir datos locales
    const allKeys = Object.keys(localStorage)
      .filter(k => k.startsWith('revn_') && !k.startsWith('revn_meta_') && !k.startsWith('revn_auth') && k !== 'revn_uid')
      .map(k => k.replace('revn_',''));

    for (const key of allKeys) {
      const val = localStorage.getItem('revn_' + key);
      const t   = parseInt(localStorage.getItem('revn_meta_' + key) || '0');
      if (val) {
        await window._fbSetDocRest(`users/${window._fbUID}/data/${key}`, {
          v: val, t: t || Date.now()
        }).catch(()=>{});
      }
    }

    setSyncStatus('ok');
    const name = userData.displayName || userData.email?.split('@')[0] || 'Usuario';

    // Refresco completo de toda la UI con los datos recién bajados
    loadTheme();
    updateHomeStats();
    renderHomeNext();
    renderHomeExtras();
    updateFocusXP();
    renderTasks();

    // Actualizar nombre en home y sidebar
    const homeU = document.getElementById('home-user');
    if (homeU) homeU.textContent = name;
    updateUserUI({ displayName: name, email: userData.email });

    // Refrescar página activa
    const p = document.querySelector('.page.active');
    if (p) {
      const pg = p.id.replace('page-','');
      if (pg==='notes')    renderNotes();
      if (pg==='grades')   renderSubjects();
      if (pg==='calendar') renderCalendar();
      if (pg==='workouts') renderRoutines();
      if (pg==='habits')   { renderHabits(); renderHabitStats(); }
      if (pg==='budget')   { renderBudget(); setTimeout(renderBudgetChart,100); }
      if (pg==='tasks')    renderTasks();
      if (pg==='weight')   renderWeight();
      if (pg==='home')     { updateHomeStats(); renderHomeNext(); renderHomeExtras(); }
    }

    showToast('☁️ ' + name + ' · Sincronizado');
  } catch(e) {
    setSyncStatus('error');
    showToast('❌ Error sync: ' + e.message);
    console.warn('Sync error:', e);
  }
}

function showLoginScreen() {
  const el = document.getElementById('login-screen');
  if (el) el.style.display = 'flex';
}

function hideLoginScreen() {
  const el = document.getElementById('login-screen');
  if (el) el.style.display = 'none';
}

function updateUserUI(user) {
  const name = user.displayName || user.email?.split('@')[0] || 'Usuario';
  const initial = name[0].toUpperCase();

  // Sidebar avatar
  const av = document.getElementById('sb-user-av');
  if (av) av.textContent = initial;
  const nm = document.getElementById('sb-user-name');
  if (nm) nm.textContent = name;
  const sub = document.getElementById('sb-user-sub');
  if (sub) sub.textContent = user.email || '';

  // Settings card
  const uav   = document.getElementById('google-user-av');
  const uname = document.getElementById('google-user-name');
  const uemail= document.getElementById('google-user-email');
  if (uav)   uav.textContent   = initial;
  if (uname) uname.textContent = name;
  if (uemail)uemail.textContent= user.email || '';

  // Home greeting
  const homeUser = document.getElementById('home-user');
  if (homeUser) homeUser.textContent = name;
}

function doLogin() {
  const email = document.getElementById('login-email')?.value.trim();
  const pass  = document.getElementById('login-pass')?.value;
  if (!email || !pass) { showToast('Rellena email y contraseña'); return; }
  if (!window._fbSignIn) {
    // Firebase todavía cargando, reintentar
    showToast('Conectando...');
    setTimeout(doLogin, 1500);
    return;
  }
  const btn = document.getElementById('login-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Entrando...'; }
  window._fbSignIn(email, pass).finally(() => {
    if (btn) { btn.disabled = false; btn.textContent = 'Entrar'; }
  });
}

function doRegister() {
  const name  = document.getElementById('reg-name')?.value.trim();
  const email = document.getElementById('reg-email')?.value.trim();
  const pass  = document.getElementById('reg-pass')?.value;
  const pass2 = document.getElementById('reg-pass2')?.value;
  if (!name || !email || !pass) { showToast('Rellena todos los campos'); return; }
  if (pass !== pass2) { showToast('Las contraseñas no coinciden'); return; }
  if (window._fbRegister) window._fbRegister(name, email, pass);
}

function showLoginTab(tab) {
  const login = document.getElementById('login-tab');
  const reg   = document.getElementById('reg-tab');
  const btnL  = document.getElementById('tab-login-btn');
  const btnR  = document.getElementById('tab-reg-btn');
  if (tab === 'login') {
    login.style.display = 'block'; reg.style.display = 'none';
    btnL.classList.add('tab-active'); btnR.classList.remove('tab-active');
  } else {
    login.style.display = 'none'; reg.style.display = 'block';
    btnL.classList.remove('tab-active'); btnR.classList.add('tab-active');
  }
}

function authSignOut() {
  if (!confirm('¿Cerrar sesión?')) return;
  if (window._fbSignOut) window._fbSignOut();
}

function setSyncStatus(state) {
  const styles = {
    connecting: { bg:'#fbbf24', title:'Conectando...'},
    syncing:    { bg:'#60a5fa', title:'Sincronizando...'},
    ok:         { bg:'#6ee7b7', title:'Sincronizado ☁️'},
    error:      { bg:'#fca5a5', title:'Sin conexión (datos locales)'},
  };
  const s = styles[state] || styles.error;
  ['sync-dot','sync-dot-settings'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.style.background = s.bg; el.title = s.title; }
  });
  // Show UID
  if (state === 'ok' && window._fbUID) {
    const uidEl = document.getElementById('uid-display');
    if (uidEl) uidEl.textContent = window._fbUID;
  }
}

// Parche DB.set para guardar timestamp local
const _origSet = DB.set.bind(DB);
DB.set = function(k, v) {
  localStorage.setItem('revn_meta_' + k, Date.now());
  _origSet(k, v);
};

// ── ESTADO ──
const S = {
  page: 'home',
  calYear: new Date().getFullYear(), calMonth: new Date().getMonth(), calSel: null,
  schedDay: new Date().toISOString().slice(0,10),
  schedDay: (new Date().getDay() || 7),
  routineId: null, subjId: null, noteId: null,
  noteColor: '#1a1a24',
  blkColor:  '#6ee7b7',
  blkColors: ['#6ee7b7','#818cf8','#f472b6','#fbbf24','#7dd3fc','#fb923c'],
  noteColors:['#1a1a24','#172217','#171722','#221717','#221722','#222017','#172222']
};
const genId = () => Date.now().toString(36) + Math.random().toString(36).slice(2,5);

// ══════════════════════════
// NAVEGACIÓN + TRANSICIONES
// ══════════════════════════
const TITLES = { home:'Inicio', workouts:'Entrenamientos', schedule:'Horario',
  grades:'Notas', calendar:'Calendario', notes:'Notas', profile:'Perfil',
  settings:'Ajustes', outfit:'Outfit del día', habits:'Hábitos', budget:'Presupuesto', stats:'Estadísticas', capsules:'Cápsulas del tiempo', focus:'Modo Enfoque', tasks:'Tareas', weight:'Peso corporal', 'active-workout':'Entrenando 💪' };

function navTo(page) {
  const prev = document.querySelector('.page.active');
  const next = document.getElementById('page-' + page);
  if (!next || prev === next) return;

  // Animación de salida
  if (prev) {
    prev.style.animation = 'page-out .18s ease forwards';
    setTimeout(() => {
      prev.classList.remove('active');
      prev.style.animation = '';
      next.classList.add('active');
      next.style.animation = 'page-in .2s ease forwards';
    }, 160);
  } else {
    next.classList.add('active');
  }

  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  const titleEl = document.getElementById('page-title');
  if (titleEl) titleEl.textContent = TITLES[page] || page;
  S.page = page;

  if (page === 'workouts') renderRoutines();
  if (page === 'schedule') renderSchedule();
  if (page === 'grades')   renderSubjects();
  if (page === 'calendar') renderCalendar();
  if (page === 'notes')    renderNotes();
  if (page === 'profile')  renderProfile();
  if (page === 'outfit')   renderOutfits();
  if (page === 'home')     { updateHomeStats(); renderHomeNext(); renderHomeExtras(); }
  // habits and budget handled above with stats
  if (page === 'stats')    renderStats();
  if (page === 'capsules') renderCapsules();
  if (page === 'focus')    { renderFocus(); renderFocusHistory(); }
  if (page === 'heatmap')  { renderHeatmap(); }
  if (page === 'tasks')    renderTasks();
  if (page === 'weight')   { const wd=document.getElementById('weight-date-in');if(wd)wd.value=new Date().toISOString().slice(0,10); renderWeight(); setTimeout(()=>renderWeightChart(DB.def('weight_log',[]).sort((a,b)=>a.date.localeCompare(b.date))),100); }
  if (page === 'habits')   { renderHabits(); renderHabitStats(); }
  if (page === 'budget')   { renderBudget(); setTimeout(renderBudgetChart, 100); }
}

function openSidebar()  { document.getElementById('sidebar').classList.add('open'); document.getElementById('sb-overlay').classList.add('open'); }
function closeSidebar() { document.getElementById('sidebar').classList.remove('open'); document.getElementById('sb-overlay').classList.remove('open'); }
function openModal(id)  { const el = document.getElementById(id); if(el) el.classList.add('open'); }
function closeModal(id) { const el = document.getElementById(id); if(el) el.classList.remove('open'); }
function bgClose(e, id) { if (e.target.id === id) closeModal(id); }

// ══════════════════════════
// TOAST
// ══════════════════════════
let _toastT;
function showToast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg; t.classList.add('on');
  clearTimeout(_toastT);
  _toastT = setTimeout(() => t.classList.remove('on'), 2400);
}

// ══════════════════════════
// MODO CLARO / OSCURO
// ══════════════════════════
function applyLightMode(on) {
  document.body.classList.toggle('light', on);
  DB.set('light_mode', on);
  const btn = document.getElementById('light-toggle');
  if (btn) btn.textContent = on ? '☀️ Modo claro' : '🌙 Modo oscuro';
}
function toggleLight() {
  applyLightMode(!document.body.classList.contains('light'));
}

// ══════════════════════════
// RACHA DE DÍAS ACTIVOS
// ══════════════════════════
function markActiveToday() {
  const today = new Date().toISOString().slice(0,10);
  const days = DB.def('active_days', []);
  if (!days.includes(today)) { days.push(today); DB.set('active_days', days); }
}

function calcStreak() {
  const days = DB.def('active_days', []).sort();
  if (!days.length) return 0;
  let streak = 0;
  const today = new Date();
  for (let i = 0; i <= 365; i++) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const ds = d.toISOString().slice(0,10);
    if (days.includes(ds)) streak++;
    else if (i > 0) break;
  }
  return streak;
}

// ══════════════════════════
// NOTIFICACIONES
// ══════════════════════════
async function requestNotifications() {
  if (!('Notification' in window)) { showToast('Este navegador no soporta notificaciones'); return; }
  const perm = await Notification.requestPermission();
  if (perm === 'granted') {
    DB.set('notif_enabled', true);
    showToast('✅ Notificaciones activadas');
    scheduleNotifications();
    document.getElementById('notif-status').textContent = '✅ Activadas';
  } else {
    showToast('Permiso denegado');
    document.getElementById('notif-status').textContent = '❌ Denegadas';
  }
}

function scheduleNotifications() {
  if (!DB.get('notif_enabled') || Notification.permission !== 'granted') return;
  const now = new Date();
  const events = DB.def('events', []);
  const today = now.toISOString().slice(0,10);
  events.filter(e => e.date === today && e.time).forEach(ev => {
    const [h, m] = ev.time.split(':').map(Number);
    const evDate = new Date(now);
    evDate.setHours(h, m, 0, 0);
    const diff = evDate - now - 15 * 60 * 1000; // 15 min antes
    if (diff > 0) {
      setTimeout(() => {
        new Notification('REVN — Evento próximo', {
          body: `${ev.name} en 15 minutos (${ev.time})`,
          icon: '📅'
        });
      }, diff);
    }
  });
}

// ══════════════════════════
// CLIMA
// ══════════════════════════
const WEATHER = {
  Clear:{ ico:'☀️', desc:'Soleado', bg:'sun' }, Clouds:{ ico:'⛅', desc:'Nublado', bg:'clouds' },
  Rain:{ ico:'🌧️', desc:'Lluvia', bg:'rain' }, Drizzle:{ ico:'🌦️', desc:'Llovizna', bg:'rain' },
  Thunderstorm:{ ico:'⛈️', desc:'Tormenta', bg:'storm' }, Snow:{ ico:'🌨️', desc:'Nieve', bg:'clouds' },
  Mist:{ ico:'🌫️', desc:'Niebla', bg:'clouds' }, Fog:{ ico:'🌫️', desc:'Niebla', bg:'clouds' },
  sun:{ ico:'☀️', desc:'Soleado', bg:'sun' }, clouds:{ ico:'⛅', desc:'Nublado', bg:'clouds' },
  rain:{ ico:'🌧️', desc:'Lluvia', bg:'rain' }, storm:{ ico:'⛈️', desc:'Tormenta', bg:'storm' },
  night:{ ico:'🌙', desc:'Noche', bg:'night' }
};

function setWeatherUI(ico, temp, desc, city) {
  const set = (id, val) => { const el = document.getElementById(id); if(el) el.textContent = val; };
  set('tb-wico', ico); set('tb-wtemp', temp);
  set('wc-ico', ico);  set('wc-temp', temp); set('wc-desc', desc); set('wc-city', city);
}

function applyBg(bg) {
  const wbg = document.getElementById('wbg'); if (!wbg) return;
  DB.set('last_bg', bg);
  wbg.innerHTML = '';
  const h = new Date().getHours();
  const night = h < 6 || h >= 21;
  const eff = (bg === 'sun' && night) ? 'night' : bg;
  if (eff === 'sun') {
    wbg.innerHTML = '<div class="w-sun"></div>';
  } else if (eff === 'clouds') {
    [0,1,2,3].forEach(i => { const c=document.createElement('div'); c.className='w-cloud'; c.style.cssText=`width:${170+i*55}px;height:${52+i*14}px;top:${8+i*8}%;animation-duration:${30+i*10}s;animation-delay:${-i*8}s;`; wbg.appendChild(c); });
  } else if (eff === 'rain') {
    [0,1,2].forEach(i=>{ const c=document.createElement('div');c.className='w-cloud';c.style.cssText=`width:${200+i*60}px;height:${55+i*10}px;top:${3+i*6}%;animation-duration:${25+i*8}s;animation-delay:${-i*6}s;`;wbg.appendChild(c);});
    for(let i=0;i<22;i++){const r=document.createElement('div');r.className='w-rain';r.style.cssText=`left:${Math.random()*100}%;height:${14+Math.random()*18}px;animation-duration:${0.45+Math.random()*0.5}s;animation-delay:${-(Math.random())}s;`;wbg.appendChild(r);}
  } else if (eff === 'storm') {
    wbg.innerHTML='<div class="w-lightning"></div>';
    for(let i=0;i<26;i++){const r=document.createElement('div');r.className='w-rain';r.style.cssText=`left:${Math.random()*100}%;height:${16+Math.random()*22}px;animation-duration:${0.3+Math.random()*0.28}s;animation-delay:${-(Math.random()*0.6)}s;`;wbg.appendChild(r);}
  } else if (eff === 'night') {
    for(let i=0;i<38;i++){const s=document.createElement('div');s.className='w-star';s.style.cssText=`left:${Math.random()*100}%;top:${Math.random()*65}%;width:${1+Math.random()*2.2}px;height:${1+Math.random()*2.2}px;animation-duration:${2+Math.random()*3}s;animation-delay:${-(Math.random()*3)}s;`;wbg.appendChild(s);}
  }
}

function weatherByTime() {
  const h = new Date().getHours();
  if (h < 6 || h >= 21) return { ico:'🌙', desc:'Noche', bg:'night' };
  if (h < 12) return { ico:'☀️', desc:'Mañana', bg:'sun' };
  if (h < 19) return { ico:'⛅', desc:'Tarde', bg:'clouds' };
  return { ico:'🌇', desc:'Atardecer', bg:'clouds' };
}

async function getWeather() {
  try {
    const mode = DB.get('weather_mode') || 'auto';
    if (mode !== 'auto') { const w=WEATHER[mode]||WEATHER.sun; setWeatherUI(w.ico,'--',w.desc,''); applyBg(w.bg); return; }
    const apiKey = (DB.get('ow_api')||'').trim();
    if (!navigator.geolocation) { const w=weatherByTime(); setWeatherUI(w.ico,'--',w.desc,''); applyBg(w.bg); return; }
    navigator.geolocation.getCurrentPosition(async pos => {
      try {
        const { latitude: lat, longitude: lon } = pos.coords;
        const h = new Date().getHours(); const night = h < 6 || h >= 21;
        if (apiKey) {
          const res = await fetch(`https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&appid=${apiKey}&units=metric&lang=es`);
          if (res.ok) { const d=await res.json(); const cond=night?'night':d.weather[0].main; const w=WEATHER[cond]||WEATHER.Clouds; setWeatherUI(w.ico,Math.round(d.main.temp)+'°C',d.weather[0].description,d.name); applyBg(night?'night':w.bg); return; }
        }
        const meteoRes = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current_weather=true`);
        if (!meteoRes.ok) throw new Error();
        const md = await meteoRes.json();
        const temp = Math.round(md.current_weather.temperature) + '°C';
        const wmo = md.current_weather.weathercode;
        let cond = night?'night':wmo<=1?'Clear':wmo<=3?'Clouds':wmo<=67?'Rain':wmo<=77?'Snow':'Thunderstorm';
        const w = WEATHER[cond] || WEATHER.Clouds;
        let city = '';
        try { const g=await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json`); const gd=await g.json(); city=gd.address?.city||gd.address?.town||gd.address?.village||''; } catch(_){}
        setWeatherUI(w.ico, temp, w.desc, city); applyBg(night?'night':w.bg);
      } catch(e) { const w=weatherByTime(); setWeatherUI(w.ico,'--',w.desc,''); applyBg(w.bg); }
    }, () => { const w=weatherByTime(); setWeatherUI(w.ico,'--',w.desc,''); applyBg(w.bg); }, { timeout:8000 });
  } catch(e) { const w=weatherByTime(); setWeatherUI(w.ico,'--',w.desc,''); applyBg(w.bg); }
}

function changeWeatherMode() { const s=document.getElementById('weather-mode'); if(s) DB.set('weather_mode',s.value); getWeather(); }
function saveOwApi() { const e=document.getElementById('owapi'); if(e) DB.set('ow_api',e.value.trim()); }

// ══════════════════════════
// HOME
// ══════════════════════════
function updateHomeStats() {
  try {
    const set = (id,v) => { const el=document.getElementById(id); if(el) el.textContent=v; };
    set('stat-routines', DB.def('routines',[]).length);
    set('stat-notes',    DB.def('notes',[]).length);
    set('stat-events',   DB.def('events',[]).filter(e=>e.date===new Date().toISOString().slice(0,10)).length);
    set('stat-subjects', DB.def('subjects',[]).length);
    // Hábitos completados hoy
    const todayH = new Date().toISOString().slice(0,10);
    const habitsToday = DB.def('habits',[]).filter(h => (h.log||[]).includes(todayH)).length;
    const habitsTotal = DB.def('habits',[]).length;
    set('stat-habits', `${habitsToday}/${habitsTotal}`);
    // Racha
    const streak = calcStreak();
    set('stat-streak', streak);
    // Nombre
    const p = (DB.def('profiles',[{name:''}]))[DB.def('current_profile',0)] || {};
    set('home-user', p.name || '');
    // Hora
    const now=new Date(), days=['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
    set('home-day', `${days[now.getDay()]} · ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`);
  } catch(e) {}
}

// Próximo evento del día en home
function renderHomeNext() {
  const el = document.getElementById('home-next');
  if (!el) return;
  const today = new Date().toISOString().slice(0,10);
  const now = new Date();
  const nowMin = now.getHours()*60 + now.getMinutes();
  const events = DB.def('events',[])
    .filter(e => e.date === today && e.time)
    .sort((a,b) => a.time.localeCompare(b.time));
  const next = events.find(e => { const [h,m]=e.time.split(':').map(Number); return h*60+m > nowMin; });

  // Recap semanal (domingo)
  const isSunday = now.getDay() === 0;
  const recapHtml = isSunday ? renderWeekRecap() : '';

  if (!next && !recapHtml) { el.innerHTML=''; return; }

  el.innerHTML = `
    ${next ? `<div class="next-ev-card" onclick="navTo('calendar')">
      <div class="nec-label">PRÓXIMO EVENTO</div>
      <div class="nec-row">
        <div class="nec-dot" style="background:${next.color||'#6ee7b7'}"></div>
        <div class="nec-name">${esc(next.name)}</div>
        <div class="nec-time">${next.time}</div>
      </div>
    </div>` : ''}
    ${recapHtml}
  `;
}

// ══════════════════════════
// RECAP SEMANAL
// ══════════════════════════
function renderWeekRecap() {
  const now = new Date();
  // Lunes de esta semana
  const monday = new Date(now);
  monday.setDate(now.getDate() - (now.getDay() === 0 ? 6 : now.getDay() - 1));
  monday.setHours(0,0,0,0);
  const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);

  const fmt = d => d.toISOString().slice(0,10);
  const days = Array.from({length:7}, (_,i) => { const d=new Date(monday); d.setDate(monday.getDate()+i); return fmt(d); });

  const events = DB.def('events',[]).filter(e => days.includes(e.date));
  const activeDays = DB.def('active_days',[]).filter(d => days.includes(d));
  const subjects = DB.def('subjects',[]);
  const grades = DB.def('grades',{});
  const allGrades = subjects.flatMap(s => grades[s.id]||[]);
  const weekGrades = allGrades.filter(g => g.date && days.includes(g.date));

  return `<div class="recap-card" onclick="openModal('modal-recap')">
    <div class="recap-head">📊 Recap semanal</div>
    <div class="recap-row"><span>🔥 Días activos</span><span>${activeDays.length}/7</span></div>
    <div class="recap-row"><span>📅 Eventos</span><span>${events.length}</span></div>
    ${weekGrades.length ? `<div class="recap-row"><span>📚 Notas añadidas</span><span>${weekGrades.length}</span></div>` : ''}
    <div style="font-size:11px;color:var(--txt3);margin-top:6px">Toca para ver el resumen completo</div>
  </div>`;
}

function openRecapModal() {
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - (now.getDay() === 0 ? 6 : now.getDay() - 1));
  const days = Array.from({length:7}, (_,i) => { const d=new Date(monday); d.setDate(monday.getDate()+i); return d.toISOString().slice(0,10); });
  const DNAMES = ['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'];

  const events = DB.def('events',[]).filter(e => days.includes(e.date));
  const activeDays = DB.def('active_days',[]).filter(d => days.includes(d));
  const subjects = DB.def('subjects',[]);
  const grades = DB.def('grades',{});
  const streak = calcStreak();

  const el = document.getElementById('recap-content');
  if (!el) return;
  el.innerHTML = `
    <div style="text-align:center;margin-bottom:16px">
      <div style="font-size:42px;margin-bottom:6px">📊</div>
      <div style="font-family:'Syne',sans-serif;font-size:16px;font-weight:800">Semana del ${new Date(monday).getDate()}/${monday.getMonth()+1}</div>
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px">
      <div class="recap-stat"><div class="rs-n">${activeDays.length}/7</div><div class="rs-l">Días activos</div></div>
      <div class="recap-stat"><div class="rs-n">${streak}🔥</div><div class="rs-l">Racha actual</div></div>
      <div class="recap-stat"><div class="rs-n">${events.length}</div><div class="rs-l">Eventos</div></div>
      <div class="recap-stat"><div class="rs-n">${subjects.length}</div><div class="rs-l">Asignaturas</div></div>
    </div>

    <div style="font-size:12px;font-weight:700;color:var(--txt3);text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px">Actividad por día</div>
    <div style="display:flex;gap:5px;margin-bottom:14px">
      ${days.map((d,i) => `<div style="flex:1;text-align:center">
        <div style="font-size:9px;color:var(--txt3);margin-bottom:3px">${DNAMES[i]}</div>
        <div style="width:100%;height:28px;border-radius:6px;background:${activeDays.includes(d)?'var(--acc)':'var(--s2)'}"></div>
      </div>`).join('')}
    </div>

    ${subjects.length ? `
      <div style="font-size:12px;font-weight:700;color:var(--txt3);text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px">Medias por asignatura</div>
      ${subjects.map(s => { const sg=grades[s.id]||[]; const avg=calcAvg(sg); return avg!==null?`
        <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.04)">
          <div style="font-size:14px">${esc(s.name)}</div>
          <div style="font-weight:700;color:${avg>=7?'var(--acc)':avg>=5?'#fbbf24':'#fca5a5'}">${avg.toFixed(2)}</div>
        </div>`:''}).join('')}
    ` : ''}

    ${events.length ? `
      <div style="font-size:12px;font-weight:700;color:var(--txt3);text-transform:uppercase;letter-spacing:.5px;margin:14px 0 8px">Eventos de la semana</div>
      ${events.sort((a,b)=>a.date.localeCompare(b.date)).map(e=>`
        <div style="display:flex;align-items:center;gap:9px;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.04)">
          <div style="width:8px;height:8px;border-radius:50%;background:${e.color};flex-shrink:0"></div>
          <div style="flex:1;font-size:13px">${esc(e.name)}</div>
          <div style="font-size:11px;color:var(--txt3)">${new Date(e.date+'T12:00').getDate()}/${new Date(e.date+'T12:00').getMonth()+1}</div>
        </div>`).join('')}
    ` : ''}
  `;
  openModal('modal-recap');
}

// ══════════════════════════
// GRÁFICA DE NOTAS
// ══════════════════════════
function renderGradesChart(subjId) {
  const grades = (DB.def('grades',{})[subjId] || []).slice(-10);
  if (!grades.length) return '';
  const max = 10, w = 260, h = 80, pad = 20;
  const pts = grades.map((g,i) => {
    const x = pad + (i / Math.max(grades.length-1,1)) * (w - pad*2);
    const y = h - pad - (g.score / max) * (h - pad*2);
    return { x, y, g };
  });
  const path = pts.map((p,i) => `${i===0?'M':'L'}${p.x},${p.y}`).join(' ');
  const dots = pts.map(p => `<circle cx="${p.x}" cy="${p.y}" r="4" fill="var(--acc)" stroke="var(--s1)" stroke-width="2"/>`).join('');
  const labels = pts.map(p => `<text x="${p.x}" y="${p.y-8}" font-size="9" fill="var(--txt3)" text-anchor="middle">${p.g.score}</text>`).join('');
  return `<svg width="100%" viewBox="0 0 ${w} ${h}" style="overflow:visible;margin:10px 0">
    <defs><linearGradient id="lg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--acc)" stop-opacity=".3"/><stop offset="100%" stop-color="var(--acc)" stop-opacity="0"/></linearGradient></defs>
    <path d="${path} L${pts[pts.length-1].x},${h-pad} L${pts[0].x},${h-pad} Z" fill="url(#lg)"/>
    <path d="${path}" fill="none" stroke="var(--acc)" stroke-width="2" stroke-linejoin="round"/>
    ${dots}${labels}
    <line x1="${pad}" y1="${h - pad - (5/max)*(h-pad*2)}" x2="${w-pad}" y2="${h - pad - (5/max)*(h-pad*2)}" stroke="rgba(252,165,165,.3)" stroke-width="1" stroke-dasharray="3,3"/>
  </svg>`;
}

// ══════════════════════════
// NOTAS DE ASIGNATURA
// ══════════════════════════
function renderSubjects() {
  const subjects = DB.def('subjects',[]);
  const grades   = DB.def('grades',{});
  const el = document.getElementById('subjects-list');
  if (!el) return;
  if (!subjects.length) { el.innerHTML='<div class="empty"><div class="e-ic">📚</div><div class="e-tx">Sin asignaturas. ¡Añade una!</div></div>'; return; }
  el.innerHTML = subjects.map(s => {
    const sg  = grades[s.id] || [];
    const avg = calcAvg(sg);
    const target = s.target || null;
    const pct = (target && avg !== null) ? Math.min(avg / target * 100, 100) : null;
    const diff = (target && avg !== null) ? (avg - target).toFixed(2) : null;
    return `<div class="subj-c">
      <div class="subj-hdr">
        <div><div class="subj-nm">${esc(s.name)}</div><div style="font-size:12px;color:var(--txt3)">${sg.length} nota${sg.length!==1?'s':''}</div></div>
        <div style="display:flex;align-items:center;gap:8px">
          <div class="subj-avg">${avg!==null?avg.toFixed(2):'--'}</div>
          <button class="icon-btn" title="Objetivo" onclick="openSetTarget('${s.id}')">🎯</button>
          <button class="icon-btn" onclick="openAddGrade('${s.id}')">＋</button>
          <button class="icon-btn" onclick="delSubject('${s.id}')">🗑️</button>
        </div>
      </div>
      ${target ? `<div style="padding:0 14px 10px">
        <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--txt3);margin-bottom:5px">
          <span>🎯 Objetivo: <strong style="color:var(--txt)">${target}</strong></span>
          <span style="color:${diff>=0?'var(--acc)':'#fca5a5'}">${diff>=0?'✓ Conseguido':'Faltan '+Math.abs(diff)+" pts"}</span>
        </div>
        <div style="height:5px;background:var(--s3);border-radius:3px;overflow:hidden">
          <div style="height:100%;width:${pct}%;background:${pct>=100?'var(--acc)':'#fbbf24'};border-radius:3px;transition:width .5s"></div>
        </div>
      </div>` : ''}
      ${sg.length >= 2 ? `<div style="padding:0 14px 4px">${renderGradesChart(s.id)}</div>` : ''}
      ${sg.map(g=>`
        <div class="grade-row">
          <div class="gr-nm">${esc(g.name)}</div>
          <div class="gr-wt">${g.weight||100}%</div>
          <div class="gr-sc ${g.score>=7?'g':g.score>=5?'m':'b'}">${g.score}</div>
          <button class="icon-btn" style="font-size:14px;padding:3px" onclick="delGrade('${s.id}','${g.id}')">✕</button>
        </div>`).join('')}
    </div>`;
  }).join('');
}

function calcAvg(grades) {
  if(!grades.length) return null;
  let tw=0,sw=0;
  grades.forEach(g=>{const w=parseFloat(g.weight)||100;sw+=g.score*w;tw+=w;});
  return tw?sw/tw:null;
}
function saveSubject() {
  const el=document.getElementById('new-subj-name'); if(!el) return;
  const name=el.value.trim(); if(!name){showToast('Escribe el nombre');return;}
  const subjects=DB.def('subjects',[]); subjects.push({id:genId(),name}); DB.set('subjects',subjects);
  el.value=''; closeModal('modal-subject'); renderSubjects(); updateHomeStats(); showToast('✅ Asignatura creada');
}
function openAddGrade(id) {
  S.subjId=id;
  ['grade-name','grade-score','grade-exam-date'].forEach(gid=>{const el=document.getElementById(gid);if(el)el.value='';});
  const wEl=document.getElementById('grade-weight'); if(wEl) wEl.value='100';
  openModal('modal-grade');
}
function saveGrade() {
  const nameEl=document.getElementById('grade-name'), scoreEl=document.getElementById('grade-score');
  if(!nameEl||!scoreEl) return;
  const name=nameEl.value.trim(), score=parseFloat(scoreEl.value);
  if(!name||isNaN(score)){showToast('Rellena nombre y nota');return;}
  const grades=DB.def('grades',{});
  if(!grades[S.subjId]) grades[S.subjId]=[];
  grades[S.subjId].push({id:genId(),name,score,weight:parseFloat(document.getElementById('grade-weight')?.value)||100,date:new Date().toISOString().slice(0,10)});
  DB.set('grades',grades); closeModal('modal-grade'); renderSubjects(); showToast('✅ Nota guardada');
}
function delGrade(sid,gid) { const g=DB.def('grades',{}); g[sid]=(g[sid]||[]).filter(x=>x.id!==gid); DB.set('grades',g); renderSubjects(); showToast('Nota eliminada'); }
function delSubject(id) {
  if(!confirm('¿Eliminar asignatura y sus notas?')) return;
  DB.set('subjects',DB.def('subjects',[]).filter(s=>s.id!==id));
  const g=DB.def('grades',{}); delete g[id]; DB.set('grades',g);
  renderSubjects(); updateHomeStats(); showToast('Asignatura eliminada');
}

// ══════════════════════════
// ENTRENAMIENTOS
// ══════════════════════════
function renderRoutines() {
  const routines=DB.def('routines',[]); const el=document.getElementById('routines-list'); if(!el) return;
  if(!routines.length){el.innerHTML='<div class="empty"><div class="e-ic">🏋️</div><div class="e-tx">Sin rutinas. ¡Crea una!</div></div>';return;}
  el.innerHTML=routines.map(r=>`
    <div class="routine-c">
      <div class="r-hdr" onclick="openRoutine('${r.id}')">
        <div><div class="r-name">${esc(r.name)}</div><div class="r-meta">${r.exercises?.length||0} ejercicio${(r.exercises?.length||0)!==1?'s':''}</div></div>
        <div class="r-badge">${r.exercises?.length||0} 💪</div>
      </div>
      ${r.exercises?.length?`<div class="ex-list">${r.exercises.slice(0,3).map(ex=>`
        <div class="ex-row">
          <div class="ex-name">${esc(ex.name)}</div>
          <div class="ex-tags"><span class="ex-tag hl">${ex.sets}×${ex.reps}</span><span class="ex-tag">${ex.weight}kg</span>${ex.rest?`<span class="ex-tag">${ex.rest}s</span>`:''}</div>
          <button class="icon-btn" onclick="event.stopPropagation();showHistory('${r.id}','${ex.id}','${esc(ex.name)}')">📈</button>
        </div>`).join('')}${r.exercises.length>3?`<div style="padding:8px 14px;font-size:12px;color:var(--txt3)">+${r.exercises.length-3} más…</div>`:''}</div>`:''}
    </div>`).join('');
}
function openRoutine(id) {
  S.routineId=id; const r=DB.def('routines',[]).find(x=>x.id===id); if(!r) return;
  const t=document.getElementById('rd-title'); if(t) t.textContent=r.name;
  renderRdEx(r); openModal('modal-routine');
}
function renderRdEx(r) {
  const el=document.getElementById('rd-ex'); if(!el) return;
  if(!r.exercises?.length){el.innerHTML='<div style="color:var(--txt3);font-size:13px;text-align:center;padding:14px">Sin ejercicios aún</div>';return;}
  el.innerHTML=r.exercises.map(ex=>`<div class="list-row">
    <div class="lr-main"><div class="lr-name">${esc(ex.name)}</div><div class="lr-sub">${ex.sets}s × ${ex.reps}r · ${ex.weight}kg${ex.rest?` · ${ex.rest}s`:''}${ex.note?` · ${esc(ex.note)}`:''}</div></div>
    <div class="lr-actions"><button class="icon-btn" onclick="showHistory('${r.id}','${ex.id}','${esc(ex.name)}')">📈</button><button class="icon-btn" onclick="delEx('${r.id}','${ex.id}')">🗑️</button></div>
  </div>`).join('');
}
function addEx() {
  const nameEl=document.getElementById('ex-name'); if(!nameEl) return;
  const name=nameEl.value.trim(); if(!name){showToast('Escribe el nombre del ejercicio');return;}
  const routines=DB.def('routines',[]); const idx=routines.findIndex(x=>x.id===S.routineId); if(idx<0) return;
  const ex={id:genId(),name,sets:parseInt(document.getElementById('ex-sets')?.value)||3,reps:parseInt(document.getElementById('ex-reps')?.value)||10,weight:parseFloat(document.getElementById('ex-weight')?.value)||0,rest:parseInt(document.getElementById('ex-rest')?.value)||90,note:document.getElementById('ex-note')?.value||''};
  if(!routines[idx].exercises) routines[idx].exercises=[];
  routines[idx].exercises.push(ex);
  const exDB=DB.def('exercise_db',[]); if(!exDB.includes(name)){exDB.push(name);DB.set('exercise_db',exDB);}
  const hist=DB.def('ex_history',{}); const key=name.toLowerCase(); if(!hist[key]) hist[key]=[];
  hist[key].push({date:new Date().toLocaleDateString('es'),sets:ex.sets,reps:ex.reps,weight:ex.weight});
  DB.set('ex_history',hist); DB.set('routines',routines);
  renderRdEx(routines[idx]);
  ['ex-name','ex-sets','ex-reps','ex-weight','ex-rest','ex-note'].forEach(id=>{const e=document.getElementById(id);if(e)e.value='';});
  const d=document.getElementById('ac-drop'); if(d) d.style.display='none';
  showToast('✅ Ejercicio añadido'); renderRoutines();
}
function delEx(rid,eid) {
  const r=DB.def('routines',[]).find(x=>x.id===rid); if(!r) return;
  r.exercises=r.exercises.filter(e=>e.id!==eid); DB.set('routines',DB.def('routines',[])); renderRdEx(r); renderRoutines(); showToast('Eliminado');
}
function deleteRoutine() {
  if(!confirm('¿Eliminar esta rutina?')) return;
  DB.set('routines',DB.def('routines',[]).filter(r=>r.id!==S.routineId));
  closeModal('modal-routine'); renderRoutines(); updateHomeStats(); showToast('Rutina eliminada');
}
function saveNewRoutine() {
  const n=document.getElementById('new-r-name'); if(!n) return;
  const name=n.value.trim(); if(!name){showToast('Escribe un nombre');return;}
  const r=DB.def('routines',[]); r.push({id:genId(),name,note:document.getElementById('new-r-note')?.value||'',exercises:[],createdAt:Date.now()});
  DB.set('routines',r); n.value=''; const nt=document.getElementById('new-r-note'); if(nt) nt.value='';
  closeModal('modal-new-routine'); renderRoutines(); updateHomeStats(); showToast('✅ Rutina creada');
}
function showAC() {
  const inp=document.getElementById('ex-name'),drop=document.getElementById('ac-drop'); if(!inp||!drop) return;
  const val=inp.value.toLowerCase(); if(!val){drop.style.display='none';return;}
  const m=DB.def('exercise_db',[]).filter(e=>e.toLowerCase().includes(val));
  if(!m.length){drop.style.display='none';return;}
  drop.innerHTML=m.map(x=>`<div class="ac-opt" onclick="pickAC('${esc(x)}')">${esc(x)}</div>`).join(''); drop.style.display='block';
}
function pickAC(v) { const e=document.getElementById('ex-name');if(e)e.value=v; const d=document.getElementById('ac-drop');if(d)d.style.display='none'; }
function showHistory(rid,eid,name) {
  const hist=DB.def('ex_history',{}); const entries=(hist[name.toLowerCase()]||[]).slice(-10).reverse();
  const t=document.getElementById('hist-title'); if(t) t.textContent='📈 '+name;
  const l=document.getElementById('hist-list'); if(l) l.innerHTML=entries.length?entries.map(e=>`<div class="hist-row"><div class="hist-d">${e.date}</div><div class="hist-v">${e.sets}×${e.reps} · ${e.weight}kg</div></div>`).join(''):'<div class="empty"><div class="e-tx">Sin historial aún</div></div>';
  openModal('modal-history');
}

// ══════════════════════════
// HORARIO (con edición)
// ══════════════════════════
const DAYS=['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'];
function renderSchedule() {
  renderWeekStrip(); renderTimeline();
  ['copy-from','copy-to'].forEach(id=>{const el=document.getElementById(id);if(el)el.innerHTML=DAYS.map((d,i)=>`<option value="${i+1}">${d}</option>`).join('');});
}
function renderWeekStrip() {
  const el=document.getElementById('week-row'); if(!el) return;
  const now=new Date(); const todayDow=now.getDay()||7;
  el.innerHTML=DAYS.map((d,i)=>{
    const dow=i+1;
    const dt=new Date(now); dt.setDate(now.getDate()+(dow-todayDow));
    const ds=dt.toISOString().slice(0,10);
    return`<div class="day-btn ${S.schedDay===ds?'active':''}" onclick="pickDay('${ds}')">
      <div class="d-label">${d}</div>
      <div class="d-num">${dt.getDate()}</div>
    </div>`;
  }).join('');
}
function pickDay(ds){S.schedDay=ds;renderWeekStrip();renderTimeline();}
function renderTimeline() {
  const el=document.getElementById('timeline'); if(!el) return;
  const sched=DB.def('schedule',{});
  const blocks=(sched[S.schedDay]||[]).sort((a,b)=>a.start.localeCompare(b.start));
  // Mostrar fecha encima del timeline
  const dateHdr=document.getElementById('tl-date-hdr');
  if(dateHdr&&S.schedDay){const d=new Date(S.schedDay+'T12:00');dateHdr.textContent=d.toLocaleDateString('es',{weekday:'long',day:'numeric',month:'long'});}
  if(!blocks.length){el.innerHTML='<div class="empty"><div class="e-ic">🕐</div><div class="e-tx">Sin bloques. Pulsa + Bloque</div></div>';return;}
  el.innerHTML='';
  for(let h=6;h<=23;h++){
    const bih=blocks.filter(b=>parseInt(b.start.split(':')[0])===h);
    const row=document.createElement('div');row.className='tl-r';
    row.innerHTML=`<div class="tl-h">${h}h</div><div class="tl-c">${bih.map(b=>`
      <div class="blk" style="background:${b.color}1a;color:${b.color}">
        <div onclick="openEditBlock('${S.schedDay}','${b.id}')"><div class="blk-name">${esc(b.name)}</div><div class="blk-time">${b.start}–${b.end}</div></div>
        <span style="font-size:14px;cursor:pointer;opacity:.6;padding:0 6px" onclick="askDelBlock('${S.schedDay}','${b.id}')">✕</span>
      </div>`).join('')}</div>`;
    el.appendChild(row);
  }
}
function openAddBlock(){renderColorRow('blk-colors',S.blkColors,'blkColor');document.getElementById('blk-edit-id').value='';['blk-name','blk-start','blk-end'].forEach(id=>{const e=document.getElementById(id);if(e)e.value=id.includes('start')?'08:00':id.includes('end')?'09:00':'';});openModal('modal-block');}
function openEditBlock(ds,id){
  const sched=DB.def('schedule',{});const b=(sched[ds]||[]).find(x=>x.id===id);if(!b)return;
  S.schedDay=ds;
  document.getElementById('blk-edit-id').value=id;
  document.getElementById('blk-name').value=b.name;
  document.getElementById('blk-start').value=b.start;
  document.getElementById('blk-end').value=b.end;
  S.blkColor=b.color;
  renderColorRow('blk-colors',S.blkColors,'blkColor');
  openModal('modal-block');
}
function renderColorRow(elId,colors,key){const el=document.getElementById(elId);if(!el)return;el.innerHTML=colors.map(c=>`<div class="c-dot ${S[key]===c?'active':''}" style="background:${c}" onclick="pickColor('${c}','${elId}','${key}')"></div>`).join('');}
function pickColor(c,elId,key){S[key]=c;renderColorRow(elId,elId==='blk-colors'?S.blkColors:S.noteColors,key);}
function saveBlock(){
  const name=document.getElementById('blk-name')?.value.trim(),start=document.getElementById('blk-start')?.value,end=document.getElementById('blk-end')?.value;
  if(!name||!start||!end){showToast('Rellena todos los campos');return;}
  const sched=DB.def('schedule',{});if(!sched[S.schedDay])sched[S.schedDay]=[];
  const editId=document.getElementById('blk-edit-id')?.value;
  if(editId){const idx=sched[S.schedDay].findIndex(b=>b.id===editId);if(idx>=0){sched[S.schedDay][idx]={...sched[S.schedDay][idx],name,start,end,color:S.blkColor};}}
  else{sched[S.schedDay].push({id:genId(),name,start,end,color:S.blkColor});}
  // Guardar también día de semana para el home (compatibilidad)
  DB.set('schedule',sched);document.getElementById('blk-name').value='';closeModal('modal-block');renderSchedule();showToast('✅ Bloque guardado');
}
function askDelBlock(ds,id){if(!confirm('¿Eliminar este bloque?'))return;const s=DB.def('schedule',{});s[ds]=(s[ds]||[]).filter(b=>b.id!==id);DB.set('schedule',s);renderSchedule();showToast('Bloque eliminado');}
function copyDay(){
  const fromDow=parseInt(document.getElementById('copy-from')?.value||0);
  const toDow=parseInt(document.getElementById('copy-to')?.value||0);
  if(fromDow===toDow){showToast('Elige días distintos');return;}
  // Calcular fechas de esta semana
  const now=new Date(); const todayDow=now.getDay()||7;
  const fromDt=new Date(now); fromDt.setDate(now.getDate()+(fromDow-todayDow));
  const toDt=new Date(now);   toDt.setDate(now.getDate()+(toDow-todayDow));
  const fromDs=fromDt.toISOString().slice(0,10);
  const toDs=toDt.toISOString().slice(0,10);
  const s=DB.def('schedule',{});
  s[toDs]=JSON.parse(JSON.stringify(s[fromDs]||[])).map(b=>({...b,id:genId()}));
  DB.set('schedule',s);showToast(`✅ Copiado a ${DAYS[toDow-1]}`);renderSchedule();
}

// ══════════════════════════
// NOTAS (por días)
// ══════════════════════════
const NOTE_COLS=['#1a1a24','#172217','#171722','#221717','#221722','#222017','#172222'];

function renderNotes() {
  const notes = DB.def('notes',[]);
  const q = (document.getElementById('note-search')?.value||'').toLowerCase();

  // Agrupar por fecha
  let list = notes.filter(n=>!q||(n.title+' '+n.body).toLowerCase().includes(q));
  list = [...list.filter(n=>n.pinned), ...list.filter(n=>!n.pinned)];

  const el = document.getElementById('notes-grid'); if(!el) return;
  if(!list.length){el.innerHTML='<div class="empty" style="grid-column:1/-1"><div class="e-ic">📝</div><div class="e-tx">Sin notas. ¡Crea una!</div></div>';return;}

  // Agrupar por día
  const byDay = {};
  list.forEach(n => {
    const d = new Date(n.createdAt).toLocaleDateString('es',{weekday:'long',day:'numeric',month:'long'});
    if(!byDay[d]) byDay[d]=[];
    byDay[d].push(n);
  });

  el.style.display = 'block';
  el.innerHTML = Object.entries(byDay).map(([day, ns]) => `
    <div style="margin-bottom:4px;padding:0 14px">
      <div style="font-size:11px;color:var(--txt3);font-weight:700;text-transform:uppercase;letter-spacing:.5px;padding:8px 0 6px">${day}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        ${ns.map(n=>`
          <div class="note-c ${n.pinned?'pinned':''}" style="background:${n.color||'#1a1a24'}" onclick="openEditNote('${n.id}')">
            ${n.title?`<div class="note-title">${esc(n.title)}</div>`:''}
            <div class="note-body">${esc(n.body||'')}</div>
            <div class="note-footer">
              <div class="note-date">${new Date(n.createdAt).toLocaleTimeString('es',{hour:'2-digit',minute:'2-digit'})}</div>
              <div class="note-acts">
                <button class="icon-btn" style="font-size:14px;padding:3px" onclick="event.stopPropagation();togglePin('${n.id}')">${n.pinned?'📌':'📍'}</button>
                <button class="icon-btn" style="font-size:14px;padding:3px" onclick="event.stopPropagation();delNote('${n.id}')">🗑️</button>
              </div>
            </div>
          </div>`).join('')}
      </div>
    </div>`).join('');
}

function renderNotePicker(){const el=document.getElementById('nc-picker');if(!el)return;el.innerHTML=NOTE_COLS.map(c=>`<div class="nc-col ${S.noteColor===c?'sel':''}" style="background:${c};border:1.5px solid rgba(255,255,255,.15)" onclick="pickNoteColor('${c}')"></div>`).join('');}
function pickNoteColor(c){S.noteColor=c;renderNotePicker();}
function openNewNote(){S.noteId=null;S.noteColor=NOTE_COLS[0];const t=document.getElementById('note-modal-t');if(t)t.textContent='Nueva nota';const e=document.getElementById('note-edit-id');if(e)e.value='';['note-title-in','note-body-in'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});const p=document.getElementById('note-pinned');if(p)p.checked=false;renderNotePicker();openModal('modal-note');}
function openEditNote(id){const n=DB.def('notes',[]).find(x=>x.id===id);if(!n)return;S.noteId=id;S.noteColor=n.color||NOTE_COLS[0];const t=document.getElementById('note-modal-t');if(t)t.textContent='Editar nota';const e=document.getElementById('note-edit-id');if(e)e.value=id;const ti=document.getElementById('note-title-in');if(ti)ti.value=n.title||'';const bi=document.getElementById('note-body-in');if(bi)bi.value=n.body||'';const pi=document.getElementById('note-pinned');if(pi)pi.checked=!!n.pinned;renderNotePicker();openModal('modal-note');}
function saveNote(){const notes=DB.def('notes',[]);const id=document.getElementById('note-edit-id')?.value||'';const data={title:document.getElementById('note-title-in')?.value.trim()||'',body:document.getElementById('note-body-in')?.value.trim()||'',color:S.noteColor,pinned:!!(document.getElementById('note-pinned')?.checked),updatedAt:Date.now()};if(id){const idx=notes.findIndex(n=>n.id===id);if(idx>=0)Object.assign(notes[idx],data);}else{notes.push({id:genId(),createdAt:Date.now(),...data});}DB.set('notes',notes);closeModal('modal-note');renderNotes();updateHomeStats();showToast('✅ Nota guardada');}
function togglePin(id){const notes=DB.def('notes',[]);const n=notes.find(x=>x.id===id);if(!n)return;n.pinned=!n.pinned;DB.set('notes',notes);renderNotes();showToast(n.pinned?'📌 Fijada':'Desfijada');}
function delNote(id){DB.set('notes',DB.def('notes',[]).filter(n=>n.id!==id));renderNotes();updateHomeStats();showToast('Nota eliminada');}

// ══════════════════════════
// CALENDARIO
// ══════════════════════════
const MONTHS=['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
function renderCalendar(){
  const t=document.getElementById('cal-month');if(t)t.textContent=`${MONTHS[S.calMonth]} ${S.calYear}`;
  const events=DB.def('events',[]);const evMap={};events.forEach(e=>{if(!evMap[e.date])evMap[e.date]=[];evMap[e.date].push(e);});
  const first=new Date(S.calYear,S.calMonth,1);const startDow=first.getDay()||7;const dim=new Date(S.calYear,S.calMonth+1,0).getDate();const todayStr=new Date().toISOString().slice(0,10);
  const grid=document.getElementById('cal-grid');if(!grid)return;
  grid.innerHTML=['L','M','X','J','V','S','D'].map(d=>`<div class="cal-head">${d}</div>`).join('');
  for(let i=1;i<startDow;i++)grid.innerHTML+=`<div class="cal-day other-m"></div>`;
  const sessions   = DB.def('routine_sessions',[]);
  const habits      = DB.def('habits',[]);
  const schedule    = DB.def('schedule',{});
  for(let d=1;d<=dim;d++){
    const ds=`${S.calYear}-${String(S.calMonth+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const dow = new Date(ds+'T12:00').getDay(); // 0=sun
    const hasSchedule = (schedule[ds]||[]).length > 0;
    const hasRoutine  = sessions.some(s=>s.date===ds);
    const hasHabit    = habits.some(h=>(h.log||[]).includes(ds));
    const cls=['cal-day',ds===todayStr?'today':'',ds===S.calSel?'selected':'',evMap[ds]?'has-ev':''].filter(Boolean).join(' ');
    const outfitDot = hasOutfit(ds)?'<span class="outfit-dot">👔</span>':'';
    const dots = `${hasSchedule?'<span class="cal-dot sched"></span>':''}${hasRoutine?'<span class="cal-dot routine"></span>':''}${hasHabit?'<span class="cal-dot habit"></span>':''}`;
    grid.innerHTML+=`<div class="${cls}" onclick="pickCalDay('${ds}')">${d}${outfitDot}${dots}</div>`;
  }
  renderEvList(S.calSel||todayStr);
}
function pickCalDay(ds){S.calSel=ds;renderCalendar();}
function renderEvList(ds){
  const events  = DB.def('events',[]).filter(e=>e.date===ds);
  const d       = new Date(ds+'T12:00:00');
  const dayOfWeek = ['domingo','lunes','martes','miercoles','jueves','viernes','sabado'][d.getDay()];
  const lbl = document.getElementById('ev-date-lbl');
  if(lbl) lbl.textContent=`${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;
  const el = document.getElementById('ev-list'); if(!el) return;

  let html = '';

  // Outfit
  const outfit = DB.def('outfits',[]).find(o=>o.date===ds);
  if(outfit) html+=`<div class="ev-item" style="cursor:pointer" onclick="openOutfitView('${outfit.id}')"><img src="${outfit.img}" style="width:40px;height:40px;border-radius:8px;object-fit:cover;flex-shrink:0"><div style="flex:1"><div class="ev-nm">👔 Outfit del día</div>${outfit.desc?`<div class="ev-tm">${esc(outfit.desc)}</div>`:''}</div></div>`;

  // Eventos
  if(events.length) {
    html += `<div style="font-size:10px;color:var(--txt3);font-weight:700;text-transform:uppercase;letter-spacing:.5px;padding:8px 0 4px">Eventos</div>`;
    html += events.map(e=>`<div class="ev-item"><div class="ev-dot" style="background:${e.color}"></div><div style="flex:1"><div class="ev-nm">${esc(e.name)}</div>${e.time?`<div class="ev-tm">${e.time}</div>`:''}</div><button class="icon-btn" style="padding:4px;font-size:14px" onclick="delEvent('${e.id}')">✕</button></div>`).join('');
  }

  // Horario del día — clave es la fecha exacta (YYYY-MM-DD)
  const schedule = DB.def('schedule',{});
  const blocks   = (schedule[ds]||[]).sort((a,b)=>a.start.localeCompare(b.start));
  if(blocks.length) {
    html += `<div style="font-size:10px;color:var(--txt3);font-weight:700;text-transform:uppercase;letter-spacing:.5px;padding:8px 0 4px">Horario</div>`;
    html += blocks.map(b=>`<div class="ev-item"><div class="ev-dot" style="background:${b.color||'var(--acc)'}"></div><div style="flex:1"><div class="ev-nm">${esc(b.name)}</div><div class="ev-tm">${b.start} – ${b.end}</div></div></div>`).join('');
  }

  // Rutinas del día (sesiones registradas)
  const sessions = DB.def('routine_sessions',[]).filter(s=>s.date===ds);
  if(sessions.length) {
    const routines = DB.def('routines',[]);
    html += `<div style="font-size:10px;color:var(--txt3);font-weight:700;text-transform:uppercase;letter-spacing:.5px;padding:8px 0 4px">Entrenamientos</div>`;
    html += sessions.map(s=>{
      const r = routines.find(x=>x.id===s.routineId);
      return `<div class="ev-item"><div class="ev-dot" style="background:#fb923c"></div><div style="flex:1"><div class="ev-nm">🏋️ ${r?esc(r.name):'Entreno'}</div><div class="ev-tm">RPE ${s.rpe} · +${s.xp} XP</div></div></div>`;
    }).join('');
  }

  // Hábitos completados ese día
  const habits = DB.def('habits',[]).filter(h=>(h.log||[]).includes(ds));
  if(habits.length) {
    html += `<div style="font-size:10px;color:var(--txt3);font-weight:700;text-transform:uppercase;letter-spacing:.5px;padding:8px 0 4px">Hábitos completados</div>`;
    html += habits.map(h=>`<div class="ev-item"><div class="ev-dot" style="background:var(--acc)"></div><div class="ev-nm">✅ ${esc(h.name)}</div></div>`).join('');
  }

  if(!html) html = '<div class="empty" style="padding:14px"><div class="e-tx">Sin actividad este día</div></div>';
  el.innerHTML = html;
}
function calPrev(){S.calMonth--;if(S.calMonth<0){S.calMonth=11;S.calYear--;}renderCalendar();}
function calNext(){S.calMonth++;if(S.calMonth>11){S.calMonth=0;S.calYear++;}renderCalendar();}
function openAddEvent(){const d=document.getElementById('ev-date-in');if(d)d.value=S.calSel||new Date().toISOString().slice(0,10);['ev-name-in','ev-time-in'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});openModal('modal-event');}
function saveEvent(){const n=document.getElementById('ev-name-in'),dt=document.getElementById('ev-date-in');if(!n||!dt)return;const name=n.value.trim(),date=dt.value;if(!name||!date){showToast('Rellena nombre y fecha');return;}const events=DB.def('events',[]);events.push({id:genId(),name,date,time:document.getElementById('ev-time-in')?.value||'',color:document.getElementById('ev-color-in')?.value||'#6ee7b7'});DB.set('events',events);closeModal('modal-event');renderCalendar();updateHomeStats();showToast('✅ Evento guardado');}
function delEvent(id){DB.set('events',DB.def('events',[]).filter(e=>e.id!==id));renderCalendar();updateHomeStats();showToast('Evento eliminado');}

// ══════════════════════════
// PERFIL
// ══════════════════════════
function renderProfile(){
  const profiles=DB.def('profiles',[{name:'Usuario'}]);const ci=DB.def('current_profile',0);
  const strip=document.getElementById('ustrip');if(!strip)return;
  strip.innerHTML=profiles.map((p,i)=>`<div class="uchip ${i===ci?'active':''}" onclick="switchProfile(${i})"><div class="uchip-av">${p.name?p.name[0].toUpperCase():'?'}</div><div class="uchip-nm">${esc((p.name||'').split(' ')[0]||'Usuario')}</div></div>`).join('')+`<div class="uchip uchip-add" onclick="openModal('modal-profile-new')"><div class="uchip-av">＋</div><div class="uchip-nm">Nuevo</div></div>`;
  const p=profiles[ci]||{};const set=(id,v)=>{const el=document.getElementById(id);if(el){if(el.tagName==='INPUT'||el.tagName==='SELECT')el.value=v||'';else el.textContent=v||'';}};
  set('prof-av',p.name?p.name[0].toUpperCase():'?');set('prof-name',p.name||'Sin nombre');set('prof-meta',[p.age?`${p.age} años`:'',p.sex||'',p.weight?`${p.weight}kg`:'',p.height?`${p.height}cm`:''].filter(Boolean).join(' · ')||'Sin datos');
  set('pf-name',p.name);set('pf-age',p.age);set('pf-sex',p.sex);set('pf-weight',p.weight);set('pf-height',p.height);
  set('sb-user-name',p.name||'Usuario');set('sb-user-sub',p.weight&&p.height?`IMC: ${calcIMC(p.weight,p.height).toFixed(1)}`:'–');
  const sbAv=document.getElementById('sb-user-av');if(sbAv)sbAv.textContent=p.name?p.name[0].toUpperCase():'?';
  updateIMC();
}
function switchProfile(idx){DB.set('current_profile',idx);renderProfile();updateHomeStats();}
function createProfile(){const el=document.getElementById('new-profile-name');if(!el)return;const name=el.value.trim();if(!name){showToast('Escribe un nombre');return;}const profiles=DB.def('profiles',[]);profiles.push({name});DB.set('profiles',profiles);DB.set('current_profile',profiles.length-1);el.value='';closeModal('modal-profile-new');renderProfile();showToast('✅ Perfil creado');}
function saveProfile(){const profiles=DB.def('profiles',[]);const ci=DB.def('current_profile',0);if(!profiles[ci])profiles[ci]={};profiles[ci].name=document.getElementById('pf-name')?.value.trim()||'';profiles[ci].age=parseInt(document.getElementById('pf-age')?.value)||null;profiles[ci].sex=document.getElementById('pf-sex')?.value||'';profiles[ci].weight=parseFloat(document.getElementById('pf-weight')?.value)||null;profiles[ci].height=parseFloat(document.getElementById('pf-height')?.value)||null;DB.set('profiles',profiles);renderProfile();updateHomeStats();showToast('✅ Perfil guardado');}
function calcIMC(w,h){return w/Math.pow(h/100,2);}
function updateIMC(){const w=parseFloat(document.getElementById('pf-weight')?.value);const h=parseFloat(document.getElementById('pf-height')?.value);const valEl=document.getElementById('imc-val');const catEl=document.getElementById('imc-cat');if(!w||!h){if(valEl)valEl.textContent='--';if(catEl)catEl.textContent='Introduce tus datos';return;}const v=calcIMC(w,h);if(valEl)valEl.textContent=v.toFixed(1);let cat,color;if(v<18.5){cat='Bajo peso';color='#7dd3fc';}else if(v<25){cat='Peso normal ✓';color='#4ade80';}else if(v<30){cat='Sobrepeso';color='#fbbf24';}else{cat='Obesidad';color='#fca5a5';}if(catEl){catEl.textContent=cat;catEl.style.color=color;}}

// ══════════════════════════
// OUTFIT
// ══════════════════════════
function renderOutfits(){const outfits=DB.def('outfits',[]);const el=document.getElementById('outfits-list');if(!el)return;const today=new Date().toISOString().slice(0,10);const todayOutfit=outfits.find(o=>o.date===today);const todayEl=document.getElementById('today-outfit');if(todayEl){if(todayOutfit){todayEl.innerHTML=`<div style="position:relative;display:inline-block;width:100%"><img src="${todayOutfit.img}" style="width:100%;border-radius:var(--r2);max-height:280px;object-fit:cover"><div style="position:absolute;bottom:10px;left:10px;background:rgba(0,0,0,.6);border-radius:8px;padding:5px 10px;font-size:12px;font-weight:600">${todayOutfit.desc||'Outfit de hoy'}</div><button class="btn btn-red btn-sm" style="position:absolute;top:8px;right:8px" onclick="delOutfit('${todayOutfit.id}')">✕</button></div>`;}else{todayEl.innerHTML=`<div class="outfit-empty" onclick="openAddOutfit()"><div style="font-size:44px;margin-bottom:8px">👔</div><div style="font-size:13px;color:var(--txt3)">Toca para añadir el outfit de hoy</div></div>`;}}const hist=outfits.filter(o=>o.date!==today).sort((a,b)=>b.date.localeCompare(a.date));el.innerHTML=hist.length?hist.map(o=>{const d=new Date(o.date+'T12:00');return`<div class="outfit-thumb" onclick="openOutfitView('${o.id}')"><img src="${o.img}" style="width:100%;height:140px;object-fit:cover;border-radius:var(--r)"><div style="font-size:11px;color:var(--txt3);margin-top:5px;text-align:center">${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}</div>${o.desc?`<div style="font-size:11px;color:var(--txt2);text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(o.desc)}</div>`:''}</div>`;}).join(''):'<div class="empty" style="grid-column:1/-1"><div class="e-tx">Sin outfits anteriores</div></div>';}
function openAddOutfit(){const today=new Date().toISOString().slice(0,10);const d=document.getElementById('outfit-date');if(d)d.value=today;const dc=document.getElementById('outfit-desc');if(dc)dc.value='';const p=document.getElementById('outfit-preview');if(p)p.style.display='none';S.outfitImgData=null;openModal('modal-outfit');}
function previewOutfit(e){const file=e.target.files?.[0];if(!file)return;const r=new FileReader();r.onload=ev=>{S.outfitImgData=ev.target.result;const p=document.getElementById('outfit-preview');if(p){p.src=ev.target.result;p.style.display='block';}};r.readAsDataURL(file);}
function saveOutfit(){if(!S.outfitImgData){showToast('Selecciona una foto');return;}const date=document.getElementById('outfit-date')?.value||new Date().toISOString().slice(0,10);const desc=document.getElementById('outfit-desc')?.value.trim()||'';const outfits=DB.def('outfits',[]);const ex=outfits.findIndex(o=>o.date===date);if(ex>=0)outfits.splice(ex,1);outfits.push({id:genId(),date,desc,img:S.outfitImgData});DB.set('outfits',outfits);S.outfitImgData=null;closeModal('modal-outfit');renderOutfits();showToast('✅ Outfit guardado');}
function delOutfit(id){if(!confirm('¿Eliminar este outfit?'))return;DB.set('outfits',DB.def('outfits',[]).filter(o=>o.id!==id));renderOutfits();showToast('Outfit eliminado');}
function openOutfitView(id){const o=DB.def('outfits',[]).find(x=>x.id===id);if(!o)return;const d=new Date(o.date+'T12:00');const vI=document.getElementById('view-outfit-img');const vD=document.getElementById('view-outfit-date');const vDc=document.getElementById('view-outfit-desc');if(vI)vI.src=o.img;if(vD)vD.textContent=`${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;if(vDc)vDc.textContent=o.desc||'';S.viewOutfitId=id;openModal('modal-outfit-view');}
function hasOutfit(ds){return DB.def('outfits',[]).some(o=>o.date===ds);}

// ══════════════════════════
// TEMA
// ══════════════════════════
function setTheme(el,cls){document.querySelectorAll('.th-opt').forEach(t=>t.classList.remove('active'));el.classList.add('active');document.body.className=(document.body.classList.contains('light')?'light ':'')+cls;DB.set('theme',cls);const lb=DB.get('last_bg')||'sun';applyBg(lb);showToast('✅ Tema aplicado');}
function loadTheme(){const t=DB.get('theme');if(t!==null){const lightOn=DB.get('light_mode');document.body.className=(lightOn?'light ':'')+t;document.querySelectorAll('.th-opt').forEach(el=>el.classList.toggle('active',el.dataset.theme===t));}const lightOn=DB.get('light_mode');if(lightOn){document.body.classList.add('light');const btn=document.getElementById('light-toggle');if(btn)btn.textContent='☀️ Modo claro';}}

// ══════════════════════════
// EXPORT / IMPORT
// ══════════════════════════
function exportData(){const data={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('revn_'))data[k]=localStorage.getItem(k);}const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));a.download=`revn_${new Date().toISOString().slice(0,10)}.json`;a.click();showToast('✅ Datos exportados');}
function importData(e){const file=e.target.files?.[0];if(!file)return;const r=new FileReader();r.onload=ev=>{try{const data=JSON.parse(ev.target.result);Object.entries(data).forEach(([k,v])=>localStorage.setItem(k,v));showToast('✅ Importado');setTimeout(()=>location.reload(),800);}catch{showToast('❌ Archivo inválido');}};r.readAsText(file);}
function clearData(){if(!confirm('¿Borrar TODOS los datos? No se puede deshacer.'))return;for(let i=localStorage.length-1;i>=0;i--){const k=localStorage.key(i);if(k.startsWith('revn_'))localStorage.removeItem(k);}showToast('Datos borrados');setTimeout(()=>location.reload(),600);}

// ══════════════════════════
// UTILIDADES
// ══════════════════════════
function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}

// ══════════════════════════
// INIT
// ══════════════════════════
window.addEventListener('DOMContentLoaded', () => {
  loadTheme();
  DB.def('profiles',[{name:'Usuario'}]);
  markActiveToday();

  const owapi=DB.get('ow_api');const owapiEl=document.getElementById('owapi');if(owapiEl&&owapi)owapiEl.value=owapi;
  const wmode=DB.get('weather_mode')||'auto';const wmodeEl=document.getElementById('weather-mode');if(wmodeEl)wmodeEl.value=wmode;

  // Estado notificaciones
  const notifEl=document.getElementById('notif-status');
  if(notifEl){if(!('Notification' in window))notifEl.textContent='No soportado';else if(Notification.permission==='granted')notifEl.textContent='✅ Activadas';else if(Notification.permission==='denied')notifEl.textContent='❌ Denegadas';else notifEl.textContent='Sin activar';}

  updateHomeStats();
  renderHomeNext();
  renderHomeExtras();
  updateFocusXP();
  getWeather();
  // Cargar frase guardada en settings input
  const fraseSettingEl = document.getElementById('frase-setting-input');
  if (fraseSettingEl) fraseSettingEl.value = DB.get('frase') || '';
  scheduleAllNotifications();
  scheduleNextDayNotifs();
  updateNotifUI();
  setInterval(updateHomeStats, 60000);
  setInterval(renderHomeNext, 60000);

  document.addEventListener('click', e => { if(!e.target.closest('.ac-wrap')){const ac=document.getElementById('ac-drop');if(ac)ac.style.display='none';} });

  // Migrar horario antiguo si es necesario
  migrateSchedule();
  // Pantalla de carga
  showSplash();
  setTimeout(hideSplash, 1800);
  // Iniciar Firebase en background
  initFirebase();
  // Render tasks badge
  renderTasks();
});

// ══════════════════════════
// HÁBITOS
// ══════════════════════════
function renderHabits() {
  const habits = DB.def('habits', []);
  const today = new Date().toISOString().slice(0,10);
  const el = document.getElementById('habits-list');
  if (!el) return;
  if (!habits.length) {
    el.innerHTML = '<div class="empty"><div class="e-ic">✅</div><div class="e-tx">Sin hábitos. ¡Añade uno!</div></div>';
    return;
  }
  el.innerHTML = habits.map(h => {
    const streak = calcHabitStreak(h);
    const doneToday = (h.log || []).includes(today);
    // Fecha de inicio real
    const startDate = h.startDate || (h.log?.slice().sort()[0]) || new Date(h.createdAt).toISOString().slice(0,10);
    const daysSince = Math.max(1, Math.floor((new Date() - new Date(startDate+'T12:00')) / 86400000) + 1);
    const startFmt  = new Date(startDate+'T12:00').toLocaleDateString('es',{day:'numeric',month:'short',year:'numeric'});
    // Si hay startDate manual, la "racha total" es daysSince (llevas X días con este hábito)
    // La racha de log es streak (días consecutivos marcados recientemente)
    const streakLabel = h.startDate
      ? `📅 ${daysSince} días desde ${startFmt} · 🔥 ${streak} racha`
      : `🔥 ${streak} días seguidos · desde ${startFmt}`;
    return `<div class="habit-row ${doneToday ? 'done' : ''}">
      <div class="habit-check" onclick="toggleHabit('${h.id}')">
        <div class="hc-box ${doneToday ? 'checked' : ''}">${doneToday ? '✓' : ''}</div>
      </div>
      <div class="habit-info" onclick="toggleHabit('${h.id}')">
        <div class="habit-name">${esc(h.name)}</div>
        <div class="habit-streak">${streakLabel}</div>
      </div>
      <div class="habit-week">
        ${getLast7(h).map(d => `<div class="hw-dot ${d ? 'done' : ''}"></div>`).join('')}
      </div>
      <button class="icon-btn" onclick="openEditHabit('${h.id}')">✏️</button>
      <button class="icon-btn" onclick="delHabit('${h.id}')">🗑️</button>
    </div>
    <div style="display:flex;align-items:center;gap:8px;padding:4px 14px 10px;background:var(--s1);border-radius:0 0 12px 12px;margin-top:-8px;margin-bottom:8px">
      <span style="font-size:11px;color:var(--txt3)">🔔 Recordatorio:</span>
      <input type="time" id="habit-notif-${h.id}" value="${h.notifTime||''}" style="background:var(--s2);border:none;border-radius:6px;padding:3px 8px;font-size:12px;color:var(--txt);font-family:DM Sans,sans-serif;flex:1" onchange="saveHabitNotifTime('${h.id}')">
    </div>`;
  }).join('');
}

function getLast7(h) {
  const log = h.log || [];
  return Array.from({length:7}, (_,i) => {
    const d = new Date(); d.setDate(d.getDate() - (6-i));
    return log.includes(d.toISOString().slice(0,10));
  });
}

function calcHabitStreak(h) {
  const log = (h.log || []).sort();
  let streak = 0;
  const today = new Date();
  for (let i = 0; i <= 365; i++) {
    const d = new Date(today); d.setDate(today.getDate() - i);
    if (log.includes(d.toISOString().slice(0,10))) streak++;
    else if (i > 0) break;
  }
  return streak;
}

function toggleHabit(id) {
  const habits = DB.def('habits', []);
  const h = habits.find(x => x.id === id); if (!h) return;
  const today = new Date().toISOString().slice(0,10);
  if (!h.log) h.log = [];
  if (h.log.includes(today)) h.log = h.log.filter(d => d !== today);
  else h.log.push(today);
  DB.set('habits', habits);
  renderHabits(); updateHomeStats();
}

function saveHabit() {
  const el = document.getElementById('habit-name-in'); if (!el) return;
  const name = el.value.trim(); if (!name) { showToast('Escribe un nombre'); return; }
  const habits = DB.def('habits', []);
  habits.push({ id: genId(), name, log: [], createdAt: Date.now() });
  DB.set('habits', habits);
  el.value = '';
  closeModal('modal-habit'); renderHabits(); updateHomeStats(); showToast('✅ Hábito creado');
}

function delHabit(id) {
  if (!confirm('¿Eliminar este hábito?')) return;
  DB.set('habits', DB.def('habits', []).filter(h => h.id !== id));
  renderHabits(); updateHomeStats(); showToast('Hábito eliminado');
}

function openEditHabit(id) {
  const h = DB.def('habits',[]).find(x=>x.id===id); if(!h) return;
  S.editHabitId = id;
  const nameEl = document.getElementById('edit-habit-name'); if(nameEl) nameEl.value = h.name;
  const dateEl = document.getElementById('edit-habit-start');
  if(dateEl) {
    const startDate = h.startDate || (h.log?.sort()[0]) || new Date(h.createdAt).toISOString().slice(0,10);
    dateEl.value = startDate;
  }
  openModal('modal-edit-habit');
}

function saveEditHabit() {
  const name  = document.getElementById('edit-habit-name')?.value.trim();
  const start = document.getElementById('edit-habit-start')?.value;
  if (!name) { showToast('Escribe un nombre'); return; }
  const habits = DB.def('habits',[]);
  const idx = habits.findIndex(h=>h.id===S.editHabitId);
  if (idx>=0) {
    habits[idx].name = name;
    if (start) habits[idx].startDate = start;
  }
  DB.set('habits', habits);
  closeModal('modal-edit-habit'); renderHabits(); showToast('✅ Hábito actualizado');
}

// ══════════════════════════
// PRESUPUESTO
// ══════════════════════════
const BUDGET_CATS = ['🍔 Comida','🚗 Transporte','🎮 Ocio','👕 Ropa','📚 Estudios','💊 Salud','🏠 Casa','📱 Tecnología','💰 Otros'];

function renderBudget() {
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  const budget = DB.def('budget', {});
  const monthData = budget[monthKey] || { income: 0, expenses: [] };

  const totalExp = monthData.expenses.reduce((s, e) => s + e.amount, 0);
  const balance = monthData.income - totalExp;

  // Resumen
  const balEl = document.getElementById('budget-balance');
  const incEl = document.getElementById('budget-income-val');
  const expEl = document.getElementById('budget-exp-val');
  if (balEl) { balEl.textContent = balance.toFixed(2) + '€'; balEl.style.color = balance >= 0 ? 'var(--acc)' : '#fca5a5'; }
  if (incEl) incEl.textContent = monthData.income.toFixed(2) + '€';
  if (expEl) expEl.textContent = totalExp.toFixed(2) + '€';

  // Barra de gasto
  const barEl = document.getElementById('budget-bar-fill');
  if (barEl) {
    const pct = monthData.income > 0 ? Math.min(totalExp / monthData.income * 100, 100) : 0;
    barEl.style.width = pct + '%';
    barEl.style.background = pct > 90 ? '#fca5a5' : pct > 70 ? '#fbbf24' : 'var(--acc)';
  }

  // Por categoría
  const catMap = {};
  monthData.expenses.forEach(e => { if (!catMap[e.cat]) catMap[e.cat] = 0; catMap[e.cat] += e.amount; });
  const catEl = document.getElementById('budget-cats');
  if (catEl) {
    const cats = Object.entries(catMap).sort((a,b) => b[1]-a[1]);
    catEl.innerHTML = cats.length ? cats.map(([cat, amt]) => {
      const pct = totalExp > 0 ? (amt/totalExp*100).toFixed(0) : 0;
      return `<div class="bcat-row">
        <div class="bcat-name">${cat}</div>
        <div class="bcat-bar"><div class="bcat-fill" style="width:${pct}%"></div></div>
        <div class="bcat-amt">${amt.toFixed(2)}€</div>
      </div>`;
    }).join('') : '<div style="color:var(--txt3);font-size:13px;text-align:center;padding:10px">Sin gastos este mes</div>';
  }

  // Lista de gastos
  const listEl = document.getElementById('budget-exp-list');
  if (listEl) {
    const sorted = [...monthData.expenses].sort((a,b) => b.date.localeCompare(a.date));
    listEl.innerHTML = sorted.length ? sorted.map(e => `
      <div class="exp-row">
        <div class="exp-cat">${e.cat.split(' ')[0]}</div>
        <div class="exp-info">
          <div class="exp-name">${esc(e.name)}</div>
          <div class="exp-date">${new Date(e.date+'T12:00').toLocaleDateString('es',{day:'numeric',month:'short'})}</div>
        </div>
        <div class="exp-amt">-${e.amount.toFixed(2)}€</div>
        <button class="icon-btn" style="font-size:14px;padding:3px" onclick="delExpense('${monthKey}','${e.id}')">✕</button>
      </div>`).join('') : '<div class="empty" style="padding:16px"><div class="e-tx">Sin gastos registrados</div></div>';
  }

  // Selector mes
  const monthEl = document.getElementById('budget-month-lbl');
  const MONTHS_SHORT = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  if (monthEl) monthEl.textContent = `${MONTHS_SHORT[now.getMonth()]} ${now.getFullYear()}`;

  // Inputs
  const incInput = document.getElementById('budget-income-in');
  if (incInput) incInput.value = monthData.income || '';
}

function saveIncome() {
  const v = parseFloat(document.getElementById('budget-income-in')?.value);
  if (isNaN(v)) return;
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  const budget = DB.def('budget', {});
  if (!budget[monthKey]) budget[monthKey] = { income: 0, expenses: [] };
  budget[monthKey].income = v;
  DB.set('budget', budget);
  renderBudget(); showToast('✅ Ingresos guardados');
}

function openAddExpense() {
  ['exp-name-in','exp-amount-in'].forEach(id => { const e = document.getElementById(id); if(e) e.value=''; });
  const catSel = document.getElementById('exp-cat-in');
  if (catSel) catSel.innerHTML = BUDGET_CATS.map(c => `<option value="${c}">${c}</option>`).join('');
  const dateEl = document.getElementById('exp-date-in');
  if (dateEl) dateEl.value = new Date().toISOString().slice(0,10);
  openModal('modal-expense');
}

function saveExpense() {
  const name = document.getElementById('exp-name-in')?.value.trim();
  const amount = parseFloat(document.getElementById('exp-amount-in')?.value);
  const cat = document.getElementById('exp-cat-in')?.value;
  const date = document.getElementById('exp-date-in')?.value;
  if (!name || isNaN(amount) || amount <= 0) { showToast('Rellena nombre y cantidad'); return; }
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  const budget = DB.def('budget', {});
  if (!budget[monthKey]) budget[monthKey] = { income: 0, expenses: [] };
  budget[monthKey].expenses.push({ id: genId(), name, amount, cat: cat || BUDGET_CATS[0], date: date || now.toISOString().slice(0,10) });
  DB.set('budget', budget);
  closeModal('modal-expense'); renderBudget(); setTimeout(renderBudgetChart,100); showToast('✅ Gasto añadido');
}

function delExpense(monthKey, id) {
  const budget = DB.def('budget', {});
  if (budget[monthKey]) budget[monthKey].expenses = budget[monthKey].expenses.filter(e => e.id !== id);
  DB.set('budget', budget); renderBudget(); setTimeout(renderBudgetChart,100); showToast('Gasto eliminado');
}

// ══════════════════════════
// ESTADÍSTICAS DE USO
// ══════════════════════════
function renderStats() {
  const el = document.getElementById('stats-content'); if (!el) return;
  const activeDays = DB.def('active_days', []);
  const routines = DB.def('routines', []);
  const notes = DB.def('notes', []);
  const events = DB.def('events', []);
  const subjects = DB.def('subjects', []);
  const grades = DB.def('grades', {});
  const habits = DB.def('habits', []);
  const budget = DB.def('budget', {});
  const exHist = DB.def('ex_history', {});
  const totalEx = Object.values(exHist).reduce((s, arr) => s + arr.length, 0);
  const totalGrades = Object.values(grades).reduce((s, arr) => s + arr.length, 0);
  const totalExpenses = Object.values(budget).reduce((s, m) => s + (m.expenses?.length || 0), 0);
  const streak = calcStreak();
  const habitsCompleted = habits.reduce((s, h) => s + (h.log?.length || 0), 0);
  const firstDay = activeDays.sort()[0];
  const daysSince = firstDay ? Math.floor((Date.now() - new Date(firstDay)) / 86400000) + 1 : 0;

  el.innerHTML = `
    <div style="text-align:center;padding:16px 0 20px">
      <div style="font-size:48px;margin-bottom:8px">📊</div>
      <div style="font-family:'Syne',sans-serif;font-size:18px;font-weight:800">Tu actividad en REVN</div>
      <div style="font-size:13px;color:var(--txt3);margin-top:4px">${daysSince} días desde que empezaste</div>
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:16px">
      <div class="recap-stat"><div class="rs-n">${activeDays.length}</div><div class="rs-l">Días activos</div></div>
      <div class="recap-stat"><div class="rs-n">${streak}🔥</div><div class="rs-l">Racha actual</div></div>
      <div class="recap-stat"><div class="rs-n">${notes.length}</div><div class="rs-l">Notas escritas</div></div>
      <div class="recap-stat"><div class="rs-n">${events.length}</div><div class="rs-l">Eventos creados</div></div>
      <div class="recap-stat"><div class="rs-n">${totalEx}</div><div class="rs-l">Series registradas</div></div>
      <div class="recap-stat"><div class="rs-n">${totalGrades}</div><div class="rs-l">Notas académicas</div></div>
      <div class="recap-stat"><div class="rs-n">${habitsCompleted}</div><div class="rs-l">Hábitos completados</div></div>
      <div class="recap-stat"><div class="rs-n">${totalExpenses}</div><div class="rs-l">Gastos registrados</div></div>
    </div>

    <div style="font-size:12px;font-weight:700;color:var(--txt3);text-transform:uppercase;letter-spacing:.5px;margin-bottom:10px">Actividad últimas 4 semanas</div>
    <div style="display:grid;grid-template-columns:repeat(28,1fr);gap:2px;margin-bottom:16px">
      ${Array.from({length:28}, (_,i) => {
        const d = new Date(); d.setDate(d.getDate() - (27-i));
        const ds = d.toISOString().slice(0,10);
        const active = activeDays.includes(ds);
        return `<div style="aspect-ratio:1;border-radius:2px;background:${active?'var(--acc)':'var(--s2)'}"></div>`;
      }).join('')}
    </div>

    ${habits.length ? `
      <div style="font-size:12px;font-weight:700;color:var(--txt3);text-transform:uppercase;letter-spacing:.5px;margin-bottom:10px">Hábitos</div>
      ${habits.map(h => {
        const s = calcHabitStreak(h);
        const total = h.log?.length || 0;
        return `<div style="display:flex;align-items:center;justify-content:space-between;padding:9px 0;border-bottom:1px solid rgba(255,255,255,.04)">
          <div style="font-size:14px">${esc(h.name)}</div>
          <div style="display:flex;gap:10px;align-items:center">
            <div style="font-size:12px;color:var(--txt3)">${total} veces</div>
            <div style="font-weight:700;color:var(--acc)">🔥${s}</div>
          </div>
        </div>`;
      }).join('')}
    ` : ''}
  `;
}

// ══════════════════════════
// MEDIA GLOBAL ASIGNATURAS
// ══════════════════════════
function calcGlobalAvg() {
  const subjects = DB.def('subjects', []);
  const grades = DB.def('grades', {});
  const avgs = subjects.map(s => calcAvg(grades[s.id] || [])).filter(v => v !== null);
  if (!avgs.length) return null;
  return avgs.reduce((a, b) => a + b, 0) / avgs.length;
}

// ══════════════════════════
// FRASE + CONTADOR HOME
// ══════════════════════════
function renderHomeExtras() {
  // Frase personalizable
  const frase = DB.get('frase') || '';
  const fraseEl = document.getElementById('home-frase');
  if (fraseEl) fraseEl.textContent = frase;

  // Contador próximo evento importante
  const events = DB.def('events', []);
  const today = new Date().toISOString().slice(0,10);
  const future = events
    .filter(e => e.date > today)
    .sort((a, b) => a.date.localeCompare(b.date));
  const next = future[0];
  const cntEl = document.getElementById('home-countdown');
  if (cntEl) {
    if (next) {
      const days = Math.ceil((new Date(next.date+'T12:00') - new Date()) / 86400000);
      cntEl.innerHTML = `<div class="countdown-card">
        <div class="cd-days">${days}</div>
        <div class="cd-label">días para</div>
        <div class="cd-event">${esc(next.name)}</div>
      </div>`;
    } else {
      cntEl.innerHTML = '';
    }
  }

  // Media global eliminada del home
  const avgEl = document.getElementById('home-global-avg');
  if (avgEl) avgEl.innerHTML = '';

  // Horario de hoy en home
  const schedEl = document.getElementById('home-schedule-today');
  if (schedEl) {
    const schedule = DB.def('schedule',{});
    const todayKey = new Date().toISOString().slice(0,10);
    const blocks   = (schedule[todayKey]||[]).sort((a,b)=>a.start.localeCompare(b.start));
    const nowTime  = new Date().toTimeString().slice(0,5);
    if (blocks.length) {
      const upcoming = blocks.filter(b=>b.start >= nowTime).slice(0,3);
      if (upcoming.length) {
        schedEl.innerHTML = `<div style="background:var(--s1);border-radius:var(--r2);padding:12px">
          <div style="font-size:10px;color:var(--txt3);font-weight:700;text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px">Horario de hoy</div>
          ${upcoming.map(b=>`<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
            <div style="width:3px;height:28px;background:${b.color||'var(--acc)'};border-radius:2px;flex-shrink:0"></div>
            <div><div style="font-size:13px;font-weight:600">${esc(b.name)}</div><div style="font-size:11px;color:var(--txt3)">${b.start} – ${b.end}</div></div>
          </div>`).join('')}
        </div>`;
      } else {
        schedEl.innerHTML = '';
      }
    } else {
      schedEl.innerHTML = '';
    }
  }
}

function saveFrase() {
  const el = document.getElementById('frase-input'); if (!el) return;
  DB.set('frase', el.value.trim());
  closeModal('modal-frase');
  renderHomeExtras();
  showToast('✅ Frase guardada');
}

// ══════════════════════════
// EXÁMENES → CALENDARIO (al guardar nota académica)
// ══════════════════════════
function saveGradeWithExam() {
  const nameEl = document.getElementById('grade-name');
  const scoreEl = document.getElementById('grade-score');
  if (!nameEl || !scoreEl) return;
  const name = nameEl.value.trim(), score = parseFloat(scoreEl.value);
  if (!name || isNaN(score)) { showToast('Rellena nombre y nota'); return; }
  const grades = DB.def('grades', {});
  if (!grades[S.subjId]) grades[S.subjId] = [];
  const gradeId = genId();
  grades[S.subjId].push({ id: gradeId, name, score, weight: parseFloat(document.getElementById('grade-weight')?.value) || 100, date: new Date().toISOString().slice(0,10) });
  DB.set('grades', grades);

  // Si tiene fecha de examen, añadir al calendario
  const examDate = document.getElementById('grade-exam-date')?.value;
  if (examDate) {
    const subj = DB.def('subjects', []).find(s => s.id === S.subjId);
    const events = DB.def('events', []);
    events.push({ id: genId(), name: `📚 Examen: ${subj?.name || ''} — ${name}`, date: examDate, time: '', color: '#818cf8' });
    DB.set('events', events);
    showToast('✅ Nota y examen guardados');
  } else {
    showToast('✅ Nota guardada');
  }
  closeModal('modal-grade'); renderSubjects(); renderHomeExtras();
}

// ══════════════════════════════════════
// 1. CÁPSULAS DEL TIEMPO
// ══════════════════════════════════════
function renderCapsules() {
  const caps = DB.def('capsules', []);
  const el = document.getElementById('capsules-list'); if (!el) return;
  const now = new Date();
  if (!caps.length) {
    el.innerHTML = '<div class="empty"><div class="e-ic">🔒</div><div class="e-tx">Sin cápsulas. ¡Crea una!</div></div>';
    return;
  }
  el.innerHTML = caps.sort((a,b) => a.unlockDate.localeCompare(b.unlockDate)).map(c => {
    const unlock = new Date(c.unlockDate + 'T00:00:00');
    const locked = now < unlock;
    const diff = Math.ceil((unlock - now) / 86400000);
    return `<div class="capsule-card ${locked ? 'locked' : 'unlocked'}" onclick="${locked ? '' : `openCapsule('${c.id}')`}">
      <div class="cap-icon">${locked ? '🔒' : '💌'}</div>
      <div class="cap-info">
        <div class="cap-title">${esc(c.title || 'Cápsula del tiempo')}</div>
        ${locked
          ? `<div class="cap-sub">Se abre en <strong>${diff} día${diff!==1?'s':''}</strong> · ${new Date(c.unlockDate+'T12:00').toLocaleDateString('es',{day:'numeric',month:'long',year:'numeric'})}</div>
             <div class="cap-countdown">${formatCountdown(unlock - now)}</div>`
          : `<div class="cap-sub" style="color:var(--acc)">✨ ¡Ya puedes leerla! · Creada el ${new Date(c.createdAt).toLocaleDateString('es')}</div>`
        }
      </div>
      <button class="icon-btn" onclick="event.stopPropagation();delCapsule('${c.id}')">🗑️</button>
    </div>`;
  }).join('');
}

function formatCountdown(ms) {
  if (ms <= 0) return '';
  const d = Math.floor(ms/86400000);
  const h = Math.floor((ms%86400000)/3600000);
  const m = Math.floor((ms%3600000)/60000);
  if (d > 0) return `${d}d ${h}h restantes`;
  if (h > 0) return `${h}h ${m}min restantes`;
  return `${m} minutos restantes`;
}

function saveCapsule() {
  const title = document.getElementById('cap-title-in')?.value.trim();
  const body  = document.getElementById('cap-body-in')?.value.trim();
  const date  = document.getElementById('cap-date-in')?.value;
  if (!body || !date) { showToast('Escribe el mensaje y la fecha'); return; }
  if (date <= new Date().toISOString().slice(0,10)) { showToast('La fecha debe ser futura'); return; }
  const caps = DB.def('capsules', []);
  caps.push({ id: genId(), title: title || 'Cápsula del tiempo', body, unlockDate: date, createdAt: Date.now() });
  DB.set('capsules', caps);
  ['cap-title-in','cap-body-in','cap-date-in'].forEach(id => { const e=document.getElementById(id); if(e) e.value=''; });
  closeModal('modal-capsule'); renderCapsules(); showToast('🔒 Cápsula creada');
}

function openCapsule(id) {
  const c = DB.def('capsules',[]).find(x=>x.id===id); if(!c) return;
  const now = new Date();
  if (now < new Date(c.unlockDate+'T00:00:00')) { showToast('Todavía no puedes leerla 🔒'); return; }
  document.getElementById('cap-view-title').textContent = c.title || 'Cápsula del tiempo';
  document.getElementById('cap-view-date').textContent  = `Creada el ${new Date(c.createdAt).toLocaleDateString('es',{day:'numeric',month:'long',year:'numeric'})}`;
  document.getElementById('cap-view-body').textContent  = c.body;
  openModal('modal-capsule-view');
}

function delCapsule(id) {
  if (!confirm('¿Eliminar esta cápsula?')) return;
  DB.set('capsules', DB.def('capsules',[]).filter(c=>c.id!==id));
  renderCapsules(); showToast('Cápsula eliminada');
}

// ══════════════════════════════════════
// 2. MODO ENFOQUE + XP
// ══════════════════════════════════════
let focusInterval = null;
let focusStart = null;
let focusRunning = false;

function renderFocus() {
  updateFocusXP();
  renderFocusTimer();
}

function updateFocusXP() {
  const xp    = DB.def('focus_xp', 0);
  const level = Math.floor(xp / 100) + 1;
  const pct   = xp % 100;
  const set = (id,v) => { const e=document.getElementById(id); if(e) e.textContent=v; };
  set('focus-level',  `Nivel ${level}`);
  set('focus-xp-val', `${xp} XP`);
  const bar = document.getElementById('focus-xp-bar');
  if (bar) bar.style.width = pct + '%';
  // Sidebar XP
  set('sb-xp-level', `Nv.${level}`);
  set('sb-xp-val',   `${xp} XP`);
  const sbBar = document.getElementById('sb-xp-bar');
  if (sbBar) sbBar.style.width = pct + '%';
}

function renderFocusTimer() {
  const elapsed = focusRunning ? Math.floor((Date.now() - focusStart) / 1000) : (DB.get('focus_session_elapsed') || 0);
  const h = Math.floor(elapsed/3600);
  const m = Math.floor((elapsed%3600)/60);
  const s = elapsed%60;
  const el = document.getElementById('focus-timer');
  if (el) el.textContent = `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
}

function toggleFocus() {
  if (!focusRunning) {
    // Iniciar
    focusRunning = true;
    focusStart = Date.now() - (DB.get('focus_session_elapsed') || 0) * 1000;
    focusInterval = setInterval(() => {
      renderFocusTimer();
      DB.set('focus_session_elapsed', Math.floor((Date.now() - focusStart)/1000));
    }, 1000);
    document.getElementById('focus-btn').textContent = '⏸ Pausar';
    document.getElementById('focus-status').textContent = 'En modo enfoque...';
    document.body.classList.add('focus-mode');
  } else {
    // Pausar
    focusRunning = false;
    clearInterval(focusInterval);
    document.getElementById('focus-btn').textContent = '▶ Continuar';
    document.getElementById('focus-status').textContent = 'Pausado';
  }
}

function endFocus() {
  const elapsed = DB.get('focus_session_elapsed') || 0;
  if (elapsed < 60) { showToast('Mínimo 1 minuto para ganar XP'); return; }
  const xpGained = Math.floor(elapsed / 60) * 2; // 2 XP por minuto
  const xp = DB.def('focus_xp', 0) + xpGained;
  DB.set('focus_xp', xp);
  DB.set('focus_session_elapsed', 0);
  DB.set('focus_sessions', DB.def('focus_sessions',[]).concat({
    date: new Date().toISOString().slice(0,10),
    duration: elapsed,
    xp: xpGained
  }));
  focusRunning = false;
  clearInterval(focusInterval);
  focusStart = null;
  document.getElementById('focus-btn').textContent = '▶ Iniciar';
  document.getElementById('focus-status').textContent = 'Listo para enfocarte';
  document.body.classList.remove('focus-mode');
  updateFocusXP();
  renderFocusTimer();
  // Marcar día activo
  markActiveToday();
  showToast(`✅ +${xpGained} XP ganados · ${Math.floor(elapsed/60)} minutos`);
}

function resetFocus() {
  if (!confirm('¿Resetear el cronómetro?')) return;
  focusRunning = false;
  clearInterval(focusInterval);
  focusStart = null;
  DB.set('focus_session_elapsed', 0);
  document.getElementById('focus-btn').textContent = '▶ Iniciar';
  document.getElementById('focus-status').textContent = 'Listo para enfocarte';
  document.body.classList.remove('focus-mode');
  renderFocusTimer();
}

// ══════════════════════════════════════
// 3. RPE + PERSONAL BEST en Entrenamientos
// ══════════════════════════════════════
function openRPE(routineId) {
  S.rpeRoutineId = routineId;
  const rpe = document.getElementById('rpe-slider');
  if (rpe) rpe.value = 7;
  updateRPELabel();
  openModal('modal-rpe');
}

function updateRPELabel() {
  const val = parseInt(document.getElementById('rpe-slider')?.value || 7);
  const labels = {1:'Muy fácil',2:'Fácil',3:'Moderado',4:'Un poco duro',5:'Duro',6:'Duro+',7:'Muy duro',8:'Extremo',9:'Al límite',10:'Máximo esfuerzo'};
  const colors = {1:'#6ee7b7',2:'#6ee7b7',3:'#a3e635',4:'#fbbf24',5:'#fbbf24',6:'#fb923c',7:'#fb923c',8:'#fca5a5',9:'#fca5a5',10:'#fca5a5'};
  const lbl = document.getElementById('rpe-label');
  const num = document.getElementById('rpe-num');
  if (lbl) { lbl.textContent = labels[val]; lbl.style.color = colors[val]; }
  if (num) { num.textContent = val; num.style.color = colors[val]; }
}

function saveRPE() {
  const val = parseInt(document.getElementById('rpe-slider')?.value || 7);
  const xpGained = val * 5; // más RPE = más XP
  const xp = DB.def('focus_xp', 0) + xpGained;
  DB.set('focus_xp', xp);
  // Guardar en historial de la rutina
  const sessions = DB.def('routine_sessions', []);
  sessions.push({ routineId: S.rpeRoutineId, date: new Date().toISOString().slice(0,10), rpe: val, xp: xpGained });
  DB.set('routine_sessions', sessions);
  markActiveToday();
  closeModal('modal-rpe');
  updateFocusXP();
  showToast(`💪 RPE ${val} · +${xpGained} XP`);
}

function getPersonalBest(exName) {
  const hist = DB.def('ex_history', {});
  const entries = hist[exName.toLowerCase()] || [];
  if (!entries.length) return null;
  return Math.max(...entries.map(e => e.weight || 0));
}

// ══════════════════════════════════════
// 4. HEATMAP DE VIDA (365 días)
// ══════════════════════════════════════
function renderHeatmap() {
  const el = document.getElementById('heatmap-grid'); if (!el) return;

  const activeDays  = DB.def('active_days', []);
  const sessions    = DB.def('focus_sessions', []).map(s => s.date);
  const expenses    = Object.values(DB.def('budget',{})).flatMap(m => (m.expenses||[]).map(e => e.date));
  const routineSess = DB.def('routine_sessions',[]).map(s => s.date);

  // Construir mapa de intensidad por día
  const scoreMap = {};
  const addScore = (dates, pts) => dates.forEach(d => { scoreMap[d] = (scoreMap[d]||0) + pts; });
  addScore(activeDays,  1);
  addScore(sessions,    2);
  addScore(expenses,    1);
  addScore(routineSess, 2);

  const today = new Date();
  const days  = [];
  for (let i = 364; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    days.push(d.toISOString().slice(0,10));
  }

  // Agrupar por semanas para el grid
  const MONTHS_S = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];

  // Calcular offset: empezar en lunes
  const firstDay = new Date(days[0]);
  const offset = (firstDay.getDay() + 6) % 7; // 0=lun

  const cells = Array(offset).fill(null).concat(days);

  // Colores según score
  const getColor = (score) => {
    if (!score) return 'var(--s2)';
    if (score <= 1) return 'rgba(110,231,183,0.25)';
    if (score <= 2) return 'rgba(110,231,183,0.50)';
    if (score <= 4) return 'rgba(110,231,183,0.75)';
    return 'var(--acc)';
  };

  // Etiquetas de mes
  const monthLabels = {};
  days.forEach((d,i) => {
    const date = new Date(d);
    if (date.getDate() === 1 || i === 0) {
      const weekIdx = Math.floor((i + offset) / 7);
      monthLabels[weekIdx] = MONTHS_S[date.getMonth()];
    }
  });
  const totalWeeks = Math.ceil(cells.length / 7);

  // Render etiquetas mes
  const monthRow = document.getElementById('heatmap-months');
  if (monthRow) {
    monthRow.innerHTML = Array.from({length: totalWeeks}, (_,i) =>
      `<div style="width:14px;font-size:9px;color:var(--txt3);text-align:center">${monthLabels[i]||''}</div>`
    ).join('');
  }

  // Render grid (columnas = semanas)
  el.innerHTML = '';
  el.style.display = 'grid';
  el.style.gridTemplateColumns = `repeat(${totalWeeks}, 14px)`;
  el.style.gridTemplateRows = 'repeat(7, 14px)';
  el.style.gridAutoFlow = 'column';
  el.style.gap = '2px';

  cells.forEach(d => {
    const div = document.createElement('div');
    div.style.cssText = `width:14px;height:14px;border-radius:3px;background:${d ? getColor(scoreMap[d]||0) : 'transparent'};cursor:${d?'pointer':'default'}`;
    if (d) {
      const score = scoreMap[d] || 0;
      div.title = `${d} · ${score} actividad${score!==1?'es':''}`;
    }
    el.appendChild(div);
  });

  // Stats del heatmap
  const activeCt = days.filter(d => scoreMap[d]).length;
  const maxStreak = calcStreak();
  const set = (id,v) => { const e=document.getElementById(id); if(e) e.textContent=v; };
  set('hm-active',  activeCt);
  set('hm-streak',  maxStreak);
  set('hm-total',   Object.values(scoreMap).reduce((a,b)=>a+b,0));
}

// ══════════════════════════════════════
// 5. NOTA OBJETIVO POR ASIGNATURA
// ══════════════════════════════════════
function openSetTarget(subjId) {
  S.targetSubjId = subjId;
  const subjects = DB.def('subjects',[]);
  const s = subjects.find(x=>x.id===subjId); if(!s) return;
  document.getElementById('target-subj-name').textContent = s.name;
  const inp = document.getElementById('target-score-in');
  if (inp) inp.value = s.target || '';
  openModal('modal-target');
}

function saveTarget() {
  const val = parseFloat(document.getElementById('target-score-in')?.value);
  if (isNaN(val) || val < 0 || val > 10) { showToast('Introduce una nota entre 0 y 10'); return; }
  const subjects = DB.def('subjects',[]);
  const idx = subjects.findIndex(s=>s.id===S.targetSubjId);
  if (idx>=0) subjects[idx].target = val;
  DB.set('subjects', subjects);
  closeModal('modal-target'); renderSubjects(); showToast(`🎯 Objetivo: ${val}`);
}

// ══════════════════════════════════════
// TAREAS CON PRIORIDAD
// ══════════════════════════════════════
function renderTasks() {
  const tasks = DB.def('tasks', []);
  const el    = document.getElementById('tasks-list'); if (!el) return;
  const filter = S.taskFilter || 'all';
  const today  = new Date().toISOString().slice(0,10);

  let filtered = tasks;
  if (filter === 'pending')   filtered = tasks.filter(t => !t.done);
  if (filter === 'done')      filtered = tasks.filter(t => t.done);
  if (filter === 'today')     filtered = tasks.filter(t => t.dueDate === today);
  if (filter === 'high')      filtered = tasks.filter(t => t.priority === 'alta' && !t.done);

  // Ordenar: primero por prioridad, luego por fecha
  const prioOrder = { alta: 0, media: 1, baja: 2 };
  filtered = [...filtered].sort((a,b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    const po = (prioOrder[a.priority]||1) - (prioOrder[b.priority]||1);
    if (po !== 0) return po;
    if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
    return 0;
  });

  if (!filtered.length) {
    el.innerHTML = '<div class="empty"><div class="e-ic">✅</div><div class="e-tx">Sin tareas aquí</div></div>';
    return;
  }

  const prioColors = { alta: '#fca5a5', media: '#fbbf24', baja: '#6ee7b7' };
  const prioLabels = { alta: '🔴 Alta', media: '🟡 Media', baja: '🟢 Baja' };

  el.innerHTML = filtered.map(t => {
    const overdue = t.dueDate && t.dueDate < today && !t.done;
    const dueFmt  = t.dueDate ? new Date(t.dueDate+'T12:00').toLocaleDateString('es',{day:'numeric',month:'short'}) : '';
    return `<div class="task-row ${t.done ? 'task-done' : ''}" style="border-left:3px solid ${prioColors[t.priority]||'var(--s3)'}">
      <div class="task-check" onclick="toggleTask('${t.id}')">
        <div class="tc-box ${t.done?'checked':''}">${t.done?'✓':''}</div>
      </div>
      <div class="task-info" style="flex:1">
        <div class="task-name ${t.done?'task-crossed':''}">${esc(t.name)}</div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:3px;flex-wrap:wrap">
          <span style="font-size:10px;color:${prioColors[t.priority]||'var(--txt3)'};">${prioLabels[t.priority]||''}</span>
          ${t.dueDate ? `<span style="font-size:10px;color:${overdue?'#fca5a5':'var(--txt3)'}">📅 ${dueFmt}${overdue?' · Vencida':''}</span>` : ''}
          ${t.category ? `<span style="font-size:10px;color:var(--txt3)">· ${t.category}</span>` : ''}
        </div>
      </div>
      <button class="icon-btn" onclick="delTask('${t.id}')">🗑️</button>
    </div>`;
  }).join('');

  // Contador en badge
  const pending = tasks.filter(t => !t.done).length;
  const badge = document.getElementById('tasks-badge');
  if (badge) { badge.textContent = pending || ''; badge.style.display = pending ? 'flex' : 'none'; }

  // Stats
  const done  = tasks.filter(t=>t.done).length;
  const total = tasks.length;
  const s = (id,v) => { const e=document.getElementById(id); if(e) e.textContent=v; };
  s('tasks-pending-ct', tasks.filter(t=>!t.done).length);
  s('tasks-done-ct',    done);
  s('tasks-total-ct',   total);
}

function toggleTask(id) {
  const tasks = DB.def('tasks', []);
  const t = tasks.find(x=>x.id===id); if(!t) return;
  t.done = !t.done;
  t.doneAt = t.done ? Date.now() : null;
  DB.set('tasks', tasks);
  renderTasks();
  if (t.done) showToast('✅ Tarea completada');
}

function saveTask() {
  const name  = document.getElementById('task-name-in')?.value.trim();
  const prio  = document.getElementById('task-prio-in')?.value || 'media';
  const date  = document.getElementById('task-date-in')?.value || '';
  const cat   = document.getElementById('task-cat-in')?.value.trim() || '';
  if (!name) { showToast('Escribe el nombre de la tarea'); return; }
  const tasks = DB.def('tasks', []);
  tasks.push({ id: genId(), name, priority: prio, dueDate: date, category: cat, done: false, createdAt: Date.now() });
  DB.set('tasks', tasks);
  ['task-name-in','task-date-in','task-cat-in'].forEach(id => { const e=document.getElementById(id); if(e) e.value=''; });
  closeModal('modal-task'); renderTasks(); showToast('✅ Tarea añadida');
}

function delTask(id) {
  if (!confirm('¿Eliminar tarea?')) return;
  DB.set('tasks', DB.def('tasks',[]).filter(t=>t.id!==id));
  renderTasks(); showToast('Tarea eliminada');
}

function setTaskFilter(f) {
  S.taskFilter = f;
  document.querySelectorAll('.task-filter-btn').forEach(b => b.classList.toggle('active', b.dataset.f===f));
  renderTasks();
}

function clearDoneTasks() {
  if (!confirm('¿Borrar todas las tareas completadas?')) return;
  DB.set('tasks', DB.def('tasks',[]).filter(t=>!t.done));
  renderTasks(); showToast('🗑️ Completadas eliminadas');
}

// ══════════════════════════════════════
// ESTADÍSTICAS DE HÁBITOS
// ══════════════════════════════════════
function renderHabitStats() {
  const habits = DB.def('habits', []);
  const el = document.getElementById('habit-stats-list'); if (!el) return;
  if (!habits.length) { el.innerHTML = '<div class="empty"><div class="e-tx">Sin hábitos aún</div></div>'; return; }

  el.innerHTML = habits.map(h => {
    const log = h.log || [];
    const startDate = h.startDate || (log.sort()[0]) || new Date(h.createdAt).toISOString().slice(0,10);
    const totalDays = Math.max(1, Math.floor((new Date() - new Date(startDate+'T12:00')) / 86400000) + 1);
    const completedDays = log.length;
    const pct = Math.round(completedDays / totalDays * 100);
    const streak = calcHabitStreak(h);

    // Mejor racha histórica
    let bestStreak = 0, cur = 0;
    const sortedLog = [...log].sort();
    for (let i = 0; i < sortedLog.length; i++) {
      if (i===0) { cur=1; }
      else {
        const prev = new Date(sortedLog[i-1]+'T12:00');
        const curr = new Date(sortedLog[i]+'T12:00');
        const diff = Math.round((curr-prev)/86400000);
        cur = diff===1 ? cur+1 : 1;
      }
      bestStreak = Math.max(bestStreak, cur);
    }

    return `<div class="card" style="margin-bottom:10px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <div style="font-weight:700;font-size:15px">${esc(h.name)}</div>
        <div style="font-size:12px;color:var(--acc);font-weight:700">${pct}%</div>
      </div>
      <div style="height:5px;background:var(--s2);border-radius:3px;overflow:hidden;margin-bottom:10px">
        <div style="height:100%;width:${pct}%;background:var(--acc);border-radius:3px;transition:width .5s"></div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;text-align:center">
        <div style="background:var(--s2);border-radius:8px;padding:8px">
          <div style="font-size:18px;font-weight:800;color:var(--acc)">${streak}🔥</div>
          <div style="font-size:10px;color:var(--txt3)">Racha actual</div>
        </div>
        <div style="background:var(--s2);border-radius:8px;padding:8px">
          <div style="font-size:18px;font-weight:800;color:#fbbf24">${bestStreak}⭐</div>
          <div style="font-size:10px;color:var(--txt3)">Mejor racha</div>
        </div>
        <div style="background:var(--s2);border-radius:8px;padding:8px">
          <div style="font-size:18px;font-weight:800">${completedDays}</div>
          <div style="font-size:10px;color:var(--txt3)">Días completados</div>
        </div>
      </div>
    </div>`;
  }).join('');
}

// ══════════════════════════════════════
// GRÁFICA PRESUPUESTO MENSUAL
// ══════════════════════════════════════
function renderBudgetChart() {
  const canvas = document.getElementById('budget-chart'); if (!canvas) return;
  const budget = DB.def('budget', {});
  const ctx = canvas.getContext('2d');
  const W = canvas.width = canvas.offsetWidth || 300;
  const H = canvas.height = 140;
  ctx.clearRect(0,0,W,H);

  // Últimos 6 meses
  const months = [];
  const now = new Date();
  for (let i=5; i>=0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth()-i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    const MONTHS_S = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
    months.push({ key, label: MONTHS_S[d.getMonth()], data: budget[key] || {income:0,expenses:[]} });
  }

  const incomes  = months.map(m => m.data.income || 0);
  const expenses = months.map(m => m.data.expenses.reduce((s,e)=>s+e.amount,0));
  const maxVal   = Math.max(...incomes, ...expenses, 1);

  const pad   = { l:30, r:10, t:15, b:25 };
  const chartW = W - pad.l - pad.r;
  const chartH = H - pad.t - pad.b;
  const barW   = chartW / months.length;

  // Grid lines
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  for (let i=0;i<=4;i++) {
    const y = pad.t + chartH * (1 - i/4);
    ctx.beginPath(); ctx.moveTo(pad.l,y); ctx.lineTo(W-pad.r,y); ctx.stroke();
  }

  // Bars
  months.forEach((m, i) => {
    const x = pad.l + i * barW;
    const incH = (incomes[i]/maxVal) * chartH;
    const expH = (expenses[i]/maxVal) * chartH;
    const bw   = barW * 0.35;

    // Ingreso bar
    ctx.fillStyle = 'rgba(110,231,183,0.7)';
    ctx.beginPath();
    ctx.roundRect(x + barW*0.05, pad.t + chartH - incH, bw, incH, [3,3,0,0]);
    ctx.fill();

    // Gasto bar
    ctx.fillStyle = 'rgba(252,165,165,0.7)';
    ctx.beginPath();
    ctx.roundRect(x + barW*0.5, pad.t + chartH - expH, bw, expH, [3,3,0,0]);
    ctx.fill();

    // Label mes
    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(m.label, x + barW/2, H - 6);
  });

  // Leyenda
  ctx.font = '9px sans-serif';
  ctx.fillStyle = 'rgba(110,231,183,0.8)'; ctx.fillRect(pad.l, 4, 8, 8);
  ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillText('Ingresos', pad.l+11, 12);
  ctx.fillStyle = 'rgba(252,165,165,0.8)'; ctx.fillRect(pad.l+70, 4, 8, 8);
  ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillText('Gastos', pad.l+81, 12);
}

// ══════════════════════════════════════
// HISTORIAL SESIONES ENFOQUE
// ══════════════════════════════════════
function renderFocusHistory() {
  const sessions = DB.def('focus_sessions', []).slice(-10).reverse();
  const el = document.getElementById('focus-history'); if (!el) return;
  if (!sessions.length) { el.innerHTML = '<div class="empty" style="padding:12px"><div class="e-tx">Sin sesiones aún</div></div>'; return; }
  el.innerHTML = sessions.map(s => {
    const mins = Math.floor(s.duration/60);
    const date = new Date(s.date+'T12:00').toLocaleDateString('es',{weekday:'short',day:'numeric',month:'short'});
    return `<div style="display:flex;align-items:center;gap:10px;padding:10px;background:var(--s1);border-radius:10px;margin-bottom:7px">
      <div style="font-size:24px">🧠</div>
      <div style="flex:1">
        <div style="font-size:13px;font-weight:600">${mins} minutos de enfoque</div>
        <div style="font-size:11px;color:var(--txt3)">${date}</div>
      </div>
      <div style="font-size:12px;color:var(--acc);font-weight:700">+${s.xp} XP</div>
    </div>`;
  }).join('');
}

// ══════════════════════════════════════
// EXPORTAR / BACKUP DE DATOS
// ══════════════════════════════════════
function exportData() {
  const data = {};
  const keys = ['notes','events','grades','subjects','routines','habits','budget','tasks','capsules','profiles','frase','schedule','outfits','focus_xp','focus_sessions','routine_sessions','active_days'];
  keys.forEach(k => { const v = DB.get(k); if (v !== null) data[k] = v; });
  data._exportDate = new Date().toISOString();
  data._version = '1.0';
  const blob = new Blob([JSON.stringify(data, null, 2)], {type:'application/json'});
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = `REVN_backup_${new Date().toISOString().slice(0,10)}.json`;
  a.click(); URL.revokeObjectURL(url);
  showToast('📦 Backup descargado');
}

function importData(input) {
  const file = input.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const data = JSON.parse(e.target.result);
      if (!data._version) { showToast('Archivo no válido'); return; }
      if (!confirm(`¿Restaurar backup del ${data._exportDate?.slice(0,10)||'?'}? Se sobreescribirán tus datos actuales.`)) return;
      const keys = ['notes','events','grades','subjects','routines','habits','budget','tasks','capsules','profiles','frase','schedule','outfits','focus_xp','focus_sessions','routine_sessions','active_days'];
      keys.forEach(k => { if (data[k] !== undefined) DB.set(k, data[k]); });
      showToast('✅ Datos restaurados');
      setTimeout(() => location.reload(), 1000);
    } catch { showToast('Error al leer el archivo'); }
  };
  reader.readAsText(file);
}

// ══════════════════════════════════════
// PANTALLA DE CARGA
// ══════════════════════════════════════
function showSplash() {
  const el = document.getElementById('splash'); if (el) el.style.display = 'flex';
}
function hideSplash() {
  const el = document.getElementById('splash'); if (!el) return;
  el.style.opacity = '0';
  setTimeout(() => { el.style.display = 'none'; }, 400);
}

// ══════════════════════════════════════
// PESO CORPORAL
// ══════════════════════════════════════
function renderWeight() {
  const entries = DB.def('weight_log', []).sort((a,b)=>a.date.localeCompare(b.date));
  const el = document.getElementById('weight-list'); if (!el) return;

  // Stats
  if (entries.length) {
    const latest = entries[entries.length-1];
    const first  = entries[0];
    const diff   = (latest.weight - first.weight).toFixed(1);
    const diffSign = diff > 0 ? '+' : '';
    const set = (id,v) => { const e=document.getElementById(id); if(e) e.textContent=v; };
    set('weight-current', latest.weight + ' kg');
    set('weight-diff', `${diffSign}${diff} kg desde el inicio`);
    set('weight-entries-ct', entries.length + ' registros');

    // Goal
    const goal = DB.get('weight_goal');
    const goalEl = document.getElementById('weight-goal-display');
    if (goalEl && goal) {
      const toGoal = (latest.weight - goal).toFixed(1);
      goalEl.textContent = toGoal > 0 ? `Faltan ${toGoal} kg para tu objetivo (${goal} kg)` : `✅ Objetivo alcanzado (${goal} kg)`;
      goalEl.style.color = toGoal <= 0 ? 'var(--acc)' : 'var(--txt3)';
    }
  }

  // Mini gráfica canvas
  renderWeightChart(entries);

  // Lista
  const listEl = document.getElementById('weight-entries');
  if (listEl) {
    const recent = [...entries].reverse().slice(0,15);
    listEl.innerHTML = recent.length ? recent.map((e,i,arr) => {
      const prev = arr[i+1];
      const delta = prev ? (e.weight - prev.weight).toFixed(1) : null;
      const arrow = delta === null ? '' : delta > 0 ? `<span style="color:#fca5a5;font-size:11px">▲${delta}</span>` : delta < 0 ? `<span style="color:var(--acc);font-size:11px">▼${Math.abs(delta)}</span>` : `<span style="color:var(--txt3);font-size:11px">—</span>`;
      const dateFmt = new Date(e.date+'T12:00').toLocaleDateString('es',{weekday:'short',day:'numeric',month:'short'});
      return `<div style="display:flex;align-items:center;gap:10px;padding:10px;background:var(--s1);border-radius:10px;margin-bottom:6px">
        <div style="flex:1">
          <div style="font-size:15px;font-weight:700">${e.weight} kg ${arrow}</div>
          <div style="font-size:11px;color:var(--txt3)">${dateFmt}${e.note?` · ${esc(e.note)}`:''}</div>
        </div>
        <button class="icon-btn" style="font-size:13px" onclick="delWeight('${e.id}')">✕</button>
      </div>`;
    }).join('') : '<div class="empty" style="padding:16px"><div class="e-tx">Sin registros aún</div></div>';
  }
}

function renderWeightChart(entries) {
  const canvas = document.getElementById('weight-chart'); if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W   = canvas.width = canvas.offsetWidth || 300;
  const H   = canvas.height = 120;
  ctx.clearRect(0,0,W,H);
  if (entries.length < 2) return;

  const recent = entries.slice(-20);
  const weights = recent.map(e => e.weight);
  const minW = Math.min(...weights) - 1;
  const maxW = Math.max(...weights) + 1;
  const pad  = { l:30, r:10, t:10, b:20 };
  const chartW = W - pad.l - pad.r;
  const chartH = H - pad.t - pad.b;

  // Grid
  ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth=1;
  for(let i=0;i<=3;i++){
    const y=pad.t+chartH*(1-i/3);
    ctx.beginPath();ctx.moveTo(pad.l,y);ctx.lineTo(W-pad.r,y);ctx.stroke();
    const val = (minW + (maxW-minW)*(i/3)).toFixed(1);
    ctx.fillStyle='rgba(255,255,255,0.3)';ctx.font='8px sans-serif';ctx.textAlign='right';
    ctx.fillText(val+'kg',pad.l-3,y+3);
  }

  // Area fill
  const pts = recent.map((e,i)=>({
    x: pad.l + (i/(recent.length-1))*chartW,
    y: pad.t + chartH*(1-(e.weight-minW)/(maxW-minW))
  }));
  ctx.beginPath();
  ctx.moveTo(pts[0].x, H-pad.b);
  pts.forEach(p=>ctx.lineTo(p.x,p.y));
  ctx.lineTo(pts[pts.length-1].x, H-pad.b);
  ctx.closePath();
  const grad=ctx.createLinearGradient(0,pad.t,0,H-pad.b);
  grad.addColorStop(0,'rgba(110,231,183,0.3)');
  grad.addColorStop(1,'rgba(110,231,183,0.02)');
  ctx.fillStyle=grad; ctx.fill();

  // Line
  ctx.beginPath();ctx.strokeStyle='rgba(110,231,183,0.9)';ctx.lineWidth=2;ctx.lineJoin='round';
  pts.forEach((p,i)=>i===0?ctx.moveTo(p.x,p.y):ctx.lineTo(p.x,p.y));
  ctx.stroke();

  // Dots
  pts.forEach(p=>{
    ctx.beginPath();ctx.arc(p.x,p.y,3,0,Math.PI*2);
    ctx.fillStyle='#6ee7b7';ctx.fill();
  });
}

function saveWeight() {
  const w = parseFloat(document.getElementById('weight-val-in')?.value);
  const note = document.getElementById('weight-note-in')?.value.trim()||'';
  const date = document.getElementById('weight-date-in')?.value || new Date().toISOString().slice(0,10);
  if (isNaN(w)||w<=0) { showToast('Introduce tu peso'); return; }
  const log = DB.def('weight_log',[]);
  // Replace if same date
  const idx = log.findIndex(e=>e.date===date);
  if (idx>=0) log[idx] = {...log[idx], weight:w, note};
  else log.push({id:genId(), weight:w, date, note, createdAt:Date.now()});
  DB.set('weight_log', log);
  ['weight-val-in','weight-note-in'].forEach(id=>{const e=document.getElementById(id);if(e)e.value='';});
  const dateEl=document.getElementById('weight-date-in');if(dateEl)dateEl.value=new Date().toISOString().slice(0,10);
  closeModal('modal-weight'); renderWeight(); markActiveToday(); showToast('✅ Peso guardado');
}

function saveWeightGoal() {
  const g = parseFloat(document.getElementById('weight-goal-in')?.value);
  if (isNaN(g)||g<=0) { showToast('Introduce un peso objetivo'); return; }
  DB.set('weight_goal', g);
  renderWeight(); showToast(`🎯 Objetivo: ${g} kg`);
}

function delWeight(id) {
  DB.set('weight_log', DB.def('weight_log',[]).filter(e=>e.id!==id));
  renderWeight(); showToast('Registro eliminado');
}

// ══════════════════════════════════════
// NOTIFICACIONES AVANZADAS
// ══════════════════════════════════════
function scheduleAllNotifications() {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;

  const now   = new Date();
  const today = now.toISOString().slice(0,10);

  // 1. Tareas con fecha límite — notif el día anterior a las 20:00
  const tasks = DB.def('tasks',[]).filter(t=>!t.done && t.dueDate);
  tasks.forEach(t => {
    const due     = new Date(t.dueDate+'T20:00:00');
    const dayBefore = new Date(due); dayBefore.setDate(due.getDate()-1);
    const diff    = dayBefore - now;
    if (diff > 0 && diff < 86400000) { // dentro de las próximas 24h
      setTimeout(() => {
        new Notification('REVN — Tarea pendiente ⚠️', {
          body: `"${t.name}" vence mañana`,
          icon: '/icon-192.png',
          tag: 'task-'+t.id
        });
      }, diff);
    }
    // También el mismo día a las 9:00
    const sameDay = new Date(t.dueDate+'T09:00:00');
    const diffSame = sameDay - now;
    if (diffSame > 0 && diffSame < 86400000) {
      setTimeout(() => {
        new Notification('REVN — Tarea para hoy 📋', {
          body: `"${t.name}" vence hoy`,
          icon: '/icon-192.png',
          tag: 'task-today-'+t.id
        });
      }, diffSame);
    }
  });

  // 2. Eventos de hoy con hora
  const events = DB.def('events',[]).filter(e=>e.date===today && e.time);
  events.forEach(ev => {
    const [h,m] = ev.time.split(':').map(Number);
    const evDate = new Date(now); evDate.setHours(h,m,0,0);
    const diff15 = evDate - now - 15*60*1000;
    if (diff15 > 0) {
      setTimeout(() => {
        new Notification('REVN — Evento en 15 min 📅', {
          body: `${ev.name} a las ${ev.time}`,
          icon: '/icon-192.png',
          tag: 'ev-'+ev.id
        });
      }, diff15);
    }
  });

  // 3. Hábitos — a la hora configurada
  const habits = DB.def('habits',[]);
  habits.forEach(h => {
    if (!h.notifTime) return;
    const [hh,mm] = h.notifTime.split(':').map(Number);
    const notifDate = new Date(now); notifDate.setHours(hh,mm,0,0);
    const diff = notifDate - now;
    const todayDone = (h.log||[]).includes(today);
    if (diff > 0 && diff < 86400000 && !todayDone) {
      setTimeout(() => {
        new Notification('REVN — Hábito pendiente ✅', {
          body: `¿Ya has hecho "${h.name}" hoy?`,
          icon: '/icon-192.png',
          tag: 'habit-'+h.id
        });
      }, diff);
    }
  });
}

async function requestNotifPermission() {
  if (!('Notification' in window)) { showToast('Notificaciones no soportadas'); return; }
  const perm = await Notification.requestPermission();
  if (perm === 'granted') {
    DB.set('notif_enabled', true);
    scheduleAllNotifications();
    showToast('✅ Notificaciones activadas');
    updateNotifUI();
  } else {
    showToast('Permiso denegado');
  }
}

function updateNotifUI() {
  const el = document.getElementById('notif-status');
  if (!el) return;
  if (!('Notification' in window)) { el.textContent='No soportado'; return; }
  if (Notification.permission==='granted') el.textContent='✅ Activadas';
  else if (Notification.permission==='denied') el.textContent='❌ Denegadas';
  else el.textContent='Sin activar';
}

function saveHabitNotifTime(id) {
  const timeEl = document.getElementById('habit-notif-'+id);
  if (!timeEl) return;
  const habits = DB.def('habits',[]);
  const idx = habits.findIndex(h=>h.id===id);
  if (idx>=0) habits[idx].notifTime = timeEl.value || null;
  DB.set('habits', habits);
  if (timeEl.value) {
    showToast(`🔔 Recordatorio a las ${timeEl.value}`);
    scheduleAllNotifications();
  } else {
    showToast('Recordatorio eliminado');
  }
}

// Reprogramar cada día a medianoche
function scheduleNextDayNotifs() {
  const now = new Date();
  const midnight = new Date(now); midnight.setDate(midnight.getDate()+1); midnight.setHours(0,1,0,0);
  setTimeout(() => {
    scheduleAllNotifications();
    scheduleNextDayNotifs();
  }, midnight - now);
}

// ══════════════════════════════════════
// ENTRENAMIENTO ACTIVO
// ══════════════════════════════════════
let workoutInterval = null;
let workoutStart    = null;

function startWorkout(routineId) {
  if (workoutInterval) {
    if (!confirm('Ya tienes un entrenamiento activo. ¿Empezar otro?')) return;
    clearInterval(workoutInterval);
  }
  const routines = DB.def('routines', []);
  const r = routines.find(x => x.id === routineId);
  if (!r) return;
  workoutStart = Date.now();
  DB.set('active_workout', { routineId, startTime: workoutStart });
  closeModal('modal-routine');
  navTo('active-workout');
  renderActiveWorkout(r);
  workoutInterval = setInterval(() => updateWorkoutTimer(), 1000);
}

function renderActiveWorkout(r) {
  const nameEl = document.getElementById('aw-name'); if(nameEl) nameEl.textContent = r.name;
  const exEl   = document.getElementById('aw-exercises'); if(!exEl) return;
  exEl.innerHTML = r.exercises.map((ex, i) => `
    <div class="aw-ex" id="aw-ex-${ex.id}">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
        <div class="aw-ex-num">${i+1}</div>
        <div style="flex:1">
          <div style="font-size:15px;font-weight:700">${esc(ex.name)}</div>
          <div style="font-size:12px;color:var(--txt3)">${ex.sets} series × ${ex.reps} reps · ${ex.weight}kg</div>
        </div>
        <div id="aw-done-${ex.id}" style="font-size:20px">⬜</div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${Array.from({length:ex.sets},(_,s)=>`
          <button class="aw-set-btn" id="aw-set-${ex.id}-${s}" onclick="markSet('${ex.id}',${s},${ex.sets})">
            Serie ${s+1}
          </button>`).join('')}
      </div>
    </div>`).join('');
}

const _awSets = {};
function markSet(exId, setIdx, totalSets) {
  if (!_awSets[exId]) _awSets[exId] = new Set();
  _awSets[exId].add(setIdx);
  const btn = document.getElementById(`aw-set-${exId}-${setIdx}`);
  if (btn) { btn.classList.add('done'); btn.textContent = `✓ Serie ${setIdx+1}`; }
  if (_awSets[exId].size >= totalSets) {
    const doneIco = document.getElementById(`aw-done-${exId}`);
    if (doneIco) doneIco.textContent = '✅';
    const row = document.getElementById(`aw-ex-${exId}`);
    if (row) row.style.opacity = '.6';
  }
}

function updateWorkoutTimer() {
  const elapsed = Math.floor((Date.now() - workoutStart) / 1000);
  const h = Math.floor(elapsed/3600);
  const m = Math.floor((elapsed%3600)/60);
  const s = elapsed%60;
  const el = document.getElementById('aw-timer');
  if (el) el.textContent = h>0
    ? `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`
    : `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
}

function finishWorkout() {
  const aw = DB.get('active_workout'); if (!aw) return;
  const elapsed = Math.floor((Date.now() - workoutStart) / 1000);
  clearInterval(workoutInterval); workoutInterval = null;
  S.rpeRoutineId = aw.routineId;
  DB.set('active_workout', null);
  // Guardar sesión con fecha de hoy
  const today = new Date().toISOString().slice(0,10);
  const sessions = DB.def('routine_sessions', []);
  sessions.push({ routineId: aw.routineId, date: today, duration: elapsed, xp: 0 });
  DB.set('routine_sessions', sessions);
  markActiveToday();
  navTo('workouts');
  openRPE(aw.routineId);
}

function cancelWorkout() {
  if (!confirm('¿Cancelar el entrenamiento?')) return;
  clearInterval(workoutInterval); workoutInterval = null;
  DB.set('active_workout', null);
  navTo('workouts');
}

// ══════════════════════════════════════
// MIGRACIÓN: horario de claves numéricas a fechas
// ══════════════════════════════════════
function migrateSchedule() {
  const sched = DB.def('schedule', {});
  const keys  = Object.keys(sched);
  // Si todas las claves ya son fechas ISO, no hay nada que migrar
  const hasNumericKeys = keys.some(k => /^[1-7]$/.test(k));
  if (!hasNumericKeys) return;

  // Calcular fechas de la semana actual para cada día numérico
  const now      = new Date();
  const todayDow = now.getDay() || 7; // 1=lun..7=dom
  const newSched = { ...sched };

  for (let dow = 1; dow <= 7; dow++) {
    const key = String(dow);
    if (!sched[key] || !sched[key].length) continue;
    // Calcular la fecha de este día en la semana actual
    const dt = new Date(now);
    dt.setDate(now.getDate() + (dow - todayDow));
    const ds = dt.toISOString().slice(0,10);
    // Solo migrar si no existe ya esa fecha
    if (!newSched[ds]) {
      newSched[ds] = sched[key];
    }
    delete newSched[key];
  }

  DB.set('schedule', newSched);
  console.log('✅ Horario migrado a fechas exactas');
}
