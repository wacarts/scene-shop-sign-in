'use strict';
(() => {
  const config = window.SHOP_CONFIG;
  const demo = new URLSearchParams(location.search).has('demo');
  const $ = (id) => document.getElementById(id);

  /* ---------- Saved on this iPad ---------- */

  const prefix = demo ? 'sceneShopDemo.' : 'sceneShop.';
  const load = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(prefix + key)) ?? fallback; } catch { return fallback; }
  };
  const save = (key, value) => localStorage.setItem(prefix + key, JSON.stringify(value));

  let connection = load('connection', null);  // { url, passcode, device }
  let active = load('active', []);            // who the sheet says is in the shop
  let equipment = load('equipment', []);
  let queue = load('queue', []);              // entries the sheet has not confirmed yet
  let rejected = load('rejected', []);        // entries the sheet refused
  let scriptOld = false;                      // the Google script needs updating
  let problem = '';                           // '', 'offline', 'auth' or 'server'

  /* ---------- Talking to the Google Sheet ---------- */

  async function call(conn, body) {
    if (demo) return demoServer(body);
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 45000);
    try {
      // A plain-text body avoids a CORS preflight, which Apps Script cannot answer.
      const res = await fetch(conn.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...body, passcode: conn.passcode }),
        signal: stop.signal
      });
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function accept(reply) {
    scriptOld = !(reply.version >= 2);
    active = reply.active;
    if (reply.equipment.length) equipment = reply.equipment;
    save('active', active);
    save('equipment', equipment);
  }

  let running = false;
  let again = false;
  let retry;

  // Sends waiting entries in order, then refreshes. One run at a time.
  async function sync() {
    if (!connection) return;
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        let sent = false;
        while (queue.length) {
          const entry = queue[0];
          const reply = await call(connection, entry);
          if (!reply.ok && reply.code !== 'invalid') throw reply;
          if (reply.ok) accept(reply);
          else { rejected.push({ entry, message: reply.message }); save('rejected', rejected); }
          queue.shift();
          save('queue', queue);
          sent = reply.ok;
          problem = '';
          render();
        }
        if (!sent) {
          const reply = await call(connection, { action: 'state' });
          if (!reply.ok) throw reply;
          accept(reply);
        }
        problem = '';
      } while (again);
    } catch (err) {
      problem = err.code === 'auth' || err.code === 'server' ? err.code : 'offline';
    } finally {
      running = false;
      render();
      // Asked to sync during a failed try: go again now. Otherwise keep
      // retrying while anything is waiting to be sent.
      clearTimeout(retry);
      if (problem && again) retry = setTimeout(sync, 1000);
      else if (problem && queue.length) retry = setTimeout(sync, 15000);
    }
  }

  // Returns false if the iPad could not store the entry.
  function enqueue(entry) {
    queue.push(entry);
    try {
      save('queue', queue);
    } catch {
      queue.pop();
      return false;
    }
    render();
    sync();
    return true;
  }

  // The sheet's list, adjusted for entries still waiting to be sent.
  function inShop() {
    let list = active.slice();
    for (const e of queue) {
      if (e.action === 'signIn' && !list.some((v) => v.id === e.visit.id)) {
        list.push({ id: e.visit.id, name: e.visit.name, equipment: e.visit.equipment.join(', '), at: e.visit.at });
      }
      if (e.action === 'change') {
        list = list.map((v) => v.id !== e.id ? v : { ...v, equipment: e.equipment.join(', '), certified: true });
      }
      if (e.action === 'signOut') list = list.filter((v) => v.id !== e.id);
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }

  /* ---------- Screens ---------- */

  function show(id) {
    for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id;
    $('foot').hidden = id !== 'home';
    window.scrollTo(0, 0);
  }

  function since(iso) {
    const d = new Date(iso);
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString()
      ? time : d.toLocaleDateString([], { weekday: 'short' }) + ' ' + time;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(text, label, action, extra = '') {
    const b = el('button', `btn ${extra}`, text);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.onclick = action;
    return b;
  }

  function person(v, buttons) {
    const row = el('li');
    const text = el('div');
    text.append(el('p', 'who', v.name), el('p', 'what', `${v.equipment}. In since ${since(v.at)}`));
    if (v.certified === false) text.append(el('p', 'flag', 'Not certified or signed'));
    const actions = el('div', 'row-actions');
    actions.append(...buttons);
    row.append(text, actions);
    return row;
  }

  function render() {
    const list = inShop();
    $('count').textContent = list.length ? `(${list.length})` : '';
    $('empty').hidden = list.length > 0;
    $('active').replaceChildren(...list.map((v) => person(v, [
      v.certified === false
        ? button('Certify', `Certify ${v.name}`, () => openForm('change', v), 'btn-main')
        : button('Add tools', `Add tools for ${v.name}`, () => openForm('change', v)),
      button('Sign out', `Sign out ${v.name}`, () => askSignOut(v, false))
    ])));
    $('admin-empty').hidden = list.length > 0;
    $('admin-active').replaceChildren(...list.map((v) => person(v, [
      button('Sign out', `Admin sign out ${v.name}`, () => askSignOut(v, true))
    ])));

    const n = queue.length;
    const waiting = `${n} ${n === 1 ? 'entry' : 'entries'} saved on this iPad`;
    let status = '';
    if (demo) status = 'Demo: nothing is sent to a sheet';
    else if (rejected.length) status = 'An entry was not recorded. Staff: open Staff setup';
    else if (problem === 'auth') status = 'Staff: the passcode has changed. Reconnect this iPad';
    else if (problem === 'server') status = `The Google Sheet has a problem. ${n ? waiting : 'Tell shop staff'}`;
    else if (problem) status = n ? `No connection. ${waiting}` : 'No connection. Entries will be saved here and sent later';
    else if (scriptOld) status = 'Staff: update the Google script. Reasons are not being recorded';
    else if (n) status = 'Saving…';
    $('sync').textContent = status;
    $('sync').classList.toggle('warn', demo || Boolean(rejected.length || problem || scriptOld));
  }

  let toastTimer;
  function toast(text) {
    $('toast').textContent = text;
    $('toast').classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('show'), 4500);
  }

  /* ---------- Signing out ---------- */

  let leaving = null;
  let leavingByAdmin = false;

  function askSignOut(visit, byAdmin) {
    leaving = visit;
    leavingByAdmin = byAdmin;
    $('confirm-title').textContent = `Sign out ${visit.name}?`;
    $('confirm-text').textContent = byAdmin
      ? `This will be recorded as signed out by ${admin.name}.`
      : 'Put tools away and clean your work area before you go.';
    $('confirm-no').textContent = byAdmin ? 'Cancel' : 'Not me';
    $('confirm-error').textContent = '';
    $('confirm').showModal();
  }

  $('confirm-no').onclick = () => $('confirm').close();
  $('confirm-yes').onclick = async () => {
    const visit = leaving;
    const entry = { id: visit.id, at: new Date().toISOString() };
    if (leavingByAdmin) {
      const error = await adminCall({ action: 'adminSignOut', ...entry }, $('confirm-yes'));
      if (error) { $('confirm-error').textContent = error; return; }
      $('confirm').close();
      toast(`${visit.name} is signed out.`);
      return;
    }
    $('confirm').close();
    const ok = enqueue({ action: 'signOut', ...entry });
    toast(ok ? `${visit.name} is signed out.` : 'This iPad is out of storage. Tell shop staff.');
  };

  /* ---------- Admin ---------- */

  // Held in memory only, and forgotten on leaving the admin screen or going idle.
  let admin = null;   // { name, pin }

  // Admin actions need a live connection, because the sheet checks the PIN each
  // time. Returns '' on success or the message to show.
  async function adminCall(body, busy, who = admin) {
    if (!who) return 'The admin screen locked. Go back and enter the PIN again.';
    busy.disabled = true;
    try {
      const reply = await call(connection, { ...body, pin: who.pin, adminName: who.name });
      if (!reply.ok) return reply.code === 'auth' ? 'The iPad passcode has changed. Reconnect this iPad.' : reply.message;
      accept(reply);
      render();
      sync();
      return '';
    } catch {
      return 'Could not reach the sheet. Admin actions need a connection. Check the Wi-Fi and try again.';
    } finally {
      busy.disabled = false;
    }
  }

  function showAdmin() {
    $('unlock').hidden = Boolean(admin);
    $('panel').hidden = !admin;
    show('admin');
    render();
  }

  $('admin-open').onclick = () => {
    $('unlock').reset();
    $('a-error').textContent = demo ? 'Demo: the PIN is 1234.' : '';
    showAdmin();
  };
  $('unlock-back').onclick = goHome;
  $('lock').onclick = goHome;
  $('admin-start').onclick = () => openForm('admin');
  $('unlock').addEventListener('submit', async (e) => {
    e.preventDefault();
    const who = { name: $('a-name').value.trim(), pin: $('a-pin').value.trim() };
    if (!who.name || !who.pin) { $('a-error').textContent = 'Enter your name and the admin PIN.'; return; }
    const error = await adminCall({ action: 'adminUnlock' }, $('unlock').querySelector('[type=submit]'), who);
    if ($('admin').hidden) return;   // they left while it was checking
    $('a-error').textContent = error;
    $('a-pin').value = '';
    if (error) return;
    document.activeElement.blur();
    admin = who;
    showAdmin();
  });

  /* ---------- Signature pad ---------- */

  const pad = $('pad');
  const ink = pad.getContext('2d');
  let strokes = [];   // points are fractions of the pad, so rotating keeps the signature
  let stroke = null;

  function drawPad() {
    const box = pad.getBoundingClientRect();
    if (!box.width) return;
    const scale = window.devicePixelRatio || 1;
    pad.width = box.width * scale;
    pad.height = box.height * scale;
    paint(ink, pad.width, pad.height, 3 * scale);
  }

  function paint(ctx, w, h, thickness) {
    ctx.lineWidth = thickness;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = '#1d1b1c';
    for (const points of strokes) {
      ctx.beginPath();
      ctx.moveTo(points[0][0] * w, points[0][1] * h);
      for (const [x, y] of points) ctx.lineTo(x * w, y * h);
      ctx.stroke();
    }
  }

  const point = (e) => {
    const box = pad.getBoundingClientRect();
    return [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
  };
  pad.addEventListener('pointerdown', (e) => {
    if (stroke) return;             // ignore a resting palm or second finger
    e.preventDefault();
    if (document.activeElement) document.activeElement.blur();
    pad.setPointerCapture(e.pointerId);
    stroke = { id: e.pointerId, points: [point(e)] };
    strokes.push(stroke.points);
    drawPad();
  });
  pad.addEventListener('pointermove', (e) => {
    if (!stroke || e.pointerId !== stroke.id) return;
    stroke.points.push(point(e));
    drawPad();
  });
  for (const type of ['pointerup', 'pointercancel']) {
    pad.addEventListener(type, (e) => {
      if (stroke && e.pointerId === stroke.id) { stroke = null; setError('f-sign', ''); }
    });
  }
  window.addEventListener('resize', drawPad);
  $('clear').onclick = () => { strokes = []; stroke = null; drawPad(); };

  // A stray tap is not a signature: require some actual drawn length.
  function signed() {
    let length = 0;
    for (const p of strokes) {
      for (let i = 1; i < p.length; i++) length += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    }
    return length > 0.15;
  }

  function signatureImage() {
    const box = pad.getBoundingClientRect();
    const out = document.createElement('canvas');
    out.width = 800;
    out.height = Math.round(800 * box.height / box.width);
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, out.width, out.height);
    paint(ctx, out.width, out.height, 3);
    return out.toDataURL('image/png');
  }

  /* ---------- Signing in ---------- */

  // Tools already on the record come first, in the same order the sheet keeps them.
  const chosen = () => {
    const checked = [...document.querySelectorAll('#equipment input:checked')].map((i) => i.value);
    return [...locked, ...checked.filter((t) => !locked.includes(t))];
  };
  const trainingText = (tools) =>
    config.trainingStatement.replace('{equipment}', () => tools.length ? tools.join(', ') : 'none selected yet');

  function setError(fieldset, message) {
    $(fieldset).querySelector('.error').textContent = message;
  }

  const newId = () =>
    [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

  // mode: 'self' signs yourself in, 'change' adds tools to (or certifies) a visit
  // already in the shop, 'admin' signs someone else in without certifying.
  let mode = 'self';
  let editing = null;   // the visit being changed
  let locked = [];      // tools already certified, which stay on the record
  let formId = '';      // one ID per form, so trying again cannot make two records

  // Radio tiles share a group, so choosing one clears the other.
  function tile(type, name, checked = false, disabled = false) {
    const label = el('label', 'tool');
    const box = el('input');
    box.type = type;
    box.name = type === 'radio' ? 'reason' : '';
    box.value = name;
    box.checked = checked;
    box.disabled = disabled;
    label.append(box, el('span', '', name));
    return label;
  }

  function openForm(newMode, visit = null) {
    mode = newMode;
    editing = visit;
    formId = newId();
    $('toast').classList.remove('show');
    const current = visit ? visit.equipment.split(', ') : [];
    const certifying = mode === 'change' && visit.certified === false;
    locked = mode === 'change' && !certifying ? current : [];

    $('form').reset();
    for (const f of ['f-who', 'f-reason', 'f-equipment', 'f-certify', 'f-sign']) setError(f, '');
    $('form-error').textContent = '';
    $('form-title').textContent = mode === 'admin' ? 'Sign someone in'
      : certifying ? `Certify: ${visit.name}`
      : mode === 'change' ? `Add tools: ${visit.name}` : 'Sign in';
    $('submit').textContent = certifying ? 'Certify' : mode === 'change' ? 'Save changes' : 'Sign in';
    $('f-who').querySelector('legend').textContent = mode === 'admin' ? 'Who are they?' : 'Who are you?';
    $('f-equipment').querySelector('legend').textContent = mode === 'admin' ? 'What will they use?' : 'What will you use?';
    $('tools-hint').textContent = mode === 'admin' ? 'Tap everything they plan to use.'
      : certifying ? 'An admin chose these for you. Remove any you will not use or have not been trained on.'
      : mode === 'change' ? 'Tap what you want to add. Tools you already signed for stay on your record.'
      : 'Tap everything you plan to use.';
    $('f-who').hidden = $('f-reason').hidden = mode === 'change';
    $('f-certify').hidden = $('f-sign').hidden = mode === 'admin';
    $('admin-note').hidden = mode !== 'admin';

    $('reasons').replaceChildren(...config.reasons.map((name) => tile('radio', name)));
    const tiles = [...new Set([...equipment, ...current])];
    $('equipment').replaceChildren(...tiles.map((name) =>
      tile('checkbox', name, current.includes(name), locked.includes(name))));
    $('trained-text').textContent = trainingText(chosen());
    $('safety-text').textContent = config.safetyStatement;
    strokes = [];
    stroke = null;
    show('form-view');
    drawPad();
    sync();
  }

  $('equipment').addEventListener('change', () => {
    // The training certification names the tools, so changing them needs a new check.
    $('trained').checked = false;
    $('trained-text').textContent = trainingText(chosen());
    setError('f-equipment', '');
  });
  $('f-reason').addEventListener('change', () => setError('f-reason', ''));
  $('f-who').addEventListener('input', () => setError('f-who', ''));
  $('f-certify').addEventListener('change', () => setError('f-certify', ''));

  $('start').onclick = () => openForm('self');
  $('cancel').onclick = () => { if (mode === 'admin' && admin) showAdmin(); else goHome(); };

  function goHome() {
    admin = null;
    $('unlock').reset();
    $('form').reset();
    strokes = [];
    stroke = null;
    if ($('confirm').open) $('confirm').close();
    show(connection || demo ? 'home' : 'setup');
    render();
  }

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('name').value.trim().replace(/\s+/g, ' ');
    const picked = document.querySelector('#reasons input:checked');
    const reason = picked ? picked.value : '';
    const tools = chosen();
    const trained = $('trained').checked;
    const safety = $('safety').checked;

    const errors = {
      'f-who': mode === 'change' ? ''
        : !name ? (mode === 'admin' ? 'Enter their full name.' : 'Enter your full name.') : '',
      'f-reason': mode === 'change' || reason ? '' : 'Choose one reason.',
      'f-equipment': tools.length > locked.length ? ''
        : locked.length ? 'Choose at least one tool to add.' : 'Choose at least one item.',
      'f-certify': mode === 'admin' || (trained && safety) ? ''
        : !trained && !safety ? 'Check both boxes to use the shop.'
        : !trained ? 'Check the training box. If you have not been trained on a tool, remove it above and see shop staff.'
        : 'Check the safety box to use the shop.',
      'f-sign': mode === 'admin' || signed() ? '' : 'Sign your name in the box.'
    };
    for (const f in errors) setError(f, errors[f]);
    const first = Object.keys(errors).find((f) => errors[f]);
    if (first) { $(first).scrollIntoView({ block: 'center' }); return; }

    const at = new Date().toISOString();
    const device = connection.device;

    if (mode === 'admin') {
      const id = formId;
      const error = await adminCall(
        { action: 'adminSignIn', visit: { id, name, reason, equipment: tools, at, device } }, $('submit'));
      if (id !== formId || $('form-view').hidden) return;   // the form was closed meanwhile
      $('form-error').textContent = error;
      if (error) return;
      document.activeElement.blur();
      showAdmin();
      toast(`${name} is signed in, but still needs to certify and sign.`);
      return;
    }

    const certification = {
      equipment: tools, trained, safety,
      trainingStatement: trainingText(tools),
      safetyStatement: config.safetyStatement,
      signature: signatureImage(),
      at, device
    };
    const ok = enqueue(mode === 'change'
      ? { action: 'change', id: editing.id, changeId: formId, name: editing.name, ...certification }
      : { action: 'signIn', visit: { id: formId, name, reason, ...certification } });
    if (!ok) { $('form-error').textContent = 'This iPad is out of storage, so nothing was recorded. Tell shop staff.'; return; }
    const message = mode === 'change' ? `${editing.name}'s record is updated. Work safely.` : `${name} is signed in. Work safely.`;
    document.activeElement.blur();
    goHome();
    toast(message);
  });

  /* ---------- Staff setup ---------- */

  function openSetup() {
    $('s-url').value = connection ? connection.url : config.apiUrl;
    $('s-code').value = '';
    $('s-device').value = connection ? connection.device : '';
    $('s-error').textContent = '';
    $('setup-back').hidden = !connection;
    const box = $('rejected');
    box.replaceChildren();
    if (rejected.length) {
      const list = el('ul');
      for (const r of rejected) {
        const what = r.entry.action === 'signIn' ? `Sign-in: ${r.entry.visit.name}`
          : r.entry.action === 'change' ? `Tools change: ${r.entry.name}` : 'Sign-out';
        const when = new Date(r.entry.action === 'signIn' ? r.entry.visit.at : r.entry.at).toLocaleString();
        list.append(el('li', '', `${what}, ${when}. ${r.message}`));
      }
      const dismiss = el('button', 'btn', 'I have noted these. Remove them');
      dismiss.type = 'button';
      dismiss.onclick = () => { rejected = []; save('rejected', rejected); box.replaceChildren(); render(); };
      box.append(el('h2', '', 'Entries the sheet refused'), list, dismiss);
    }
    show('setup');
  }

  $('staff').onclick = openSetup;
  $('setup-back').onclick = goHome;

  // Nothing is saved unless the sheet accepts the passcode, so a visitor
  // poking at this screen cannot disconnect the iPad.
  $('setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const conn = {
      url: $('s-url').value.trim(),
      passcode: $('s-code').value.trim(),
      device: $('s-device').value.trim() || 'iPad'
    };
    const fail = (text) => { $('s-error').textContent = text; };
    if (!/^https:\/\/script\.google\.com\/\S+\/exec$/.test(conn.url)) {
      return fail('The web app URL should start with https://script.google.com/ and end with /exec.');
    }
    if (!conn.passcode) return fail('Enter the passcode. In the sheet, choose Scene Shop, then Show iPad passcode and admin PIN.');
    const button = e.submitter || $('setup-form').querySelector('[type=submit]');
    button.disabled = true;
    fail('');
    try {
      const reply = await call(conn, { action: 'state' });
      if (!reply.ok) return fail(reply.code === 'auth' ? 'That passcode is not right.' : `The sheet answered: ${reply.message}`);
      connection = conn;
      save('connection', connection);
      accept(reply);
      problem = '';
      goHome();
      sync();
    } catch {
      fail('Could not reach the sheet. Check the Wi-Fi and the URL, and that the web app is deployed with access set to Anyone.');
    } finally {
      button.disabled = false;
    }
  });

  /* ---------- Demo (add ?demo to the address) ---------- */

  function demoServer(body) {
    let list = load('server', []);
    if (body.action.startsWith('admin') && body.pin !== '1234') {
      return { ok: false, code: 'admin', message: 'That admin PIN is not right. In the demo it is 1234.' };
    }
    if (body.action === 'signIn' || body.action === 'adminSignIn') {
      const v = body.visit;
      list.push({ id: v.id, name: v.name, equipment: v.equipment.join(', '), at: v.at, certified: body.action === 'signIn' });
    }
    if (body.action === 'change') {
      list = list.map((v) => v.id !== body.id ? v : { ...v, equipment: body.equipment.join(', '), certified: true });
    }
    if (body.action === 'signOut' || body.action === 'adminSignOut') list = list.filter((v) => v.id !== body.id);
    save('server', list);
    return {
      ok: true, version: 2, active: list,
      equipment: ['Table saw', 'Screwdrivers / drills', 'Miter (chop) saw', 'Band saw', 'Circular saw',
        'Jigsaw', 'Drill press', 'Router', 'Sander', 'Pneumatic nailer / stapler', 'Hand tools']
    };
  }

  /* ---------- Start ---------- */

  let idle;
  function touched() {
    clearTimeout(idle);
    idle = setTimeout(goHome, config.idleSeconds * 1000);
  }
  for (const type of ['pointerdown', 'keydown', 'input']) document.addEventListener(type, touched, true);
  touched();

  const refresh = () => { if (!document.hidden) sync(); };
  setInterval(refresh, 120000);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('online', refresh);

  if (demo) connection = { url: '', passcode: '', device: 'Demo' };
  if (connection) goHome(); else openSetup();
  sync();

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
