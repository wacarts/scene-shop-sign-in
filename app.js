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
    active = reply.active;
    if (reply.equipment.length) equipment = reply.equipment;
    save('active', active);
    save('equipment', equipment);
  }

  let running = false;
  let again = false;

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
      if (e.action === 'signOut') list = list.filter((v) => v.id !== e.id);
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }

  /* ---------- Screens ---------- */

  function show(id) {
    for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id;
    $('staff').hidden = id !== 'home';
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

  function render() {
    const list = inShop();
    $('count').textContent = list.length ? `(${list.length})` : '';
    $('empty').hidden = list.length > 0;
    $('active').replaceChildren(...list.map((v) => {
      const row = el('li');
      const text = el('div');
      text.append(el('p', 'who', v.name), el('p', 'what', `${v.equipment}. In since ${since(v.at)}`));
      const out = el('button', 'btn', 'Sign out');
      out.type = 'button';
      out.setAttribute('aria-label', `Sign out ${v.name}`);
      out.onclick = () => askSignOut(v);
      row.append(text, out);
      return row;
    }));

    const n = queue.length;
    const waiting = `${n} ${n === 1 ? 'entry' : 'entries'} saved on this iPad`;
    let status = '';
    if (demo) status = 'Demo: nothing is sent to a sheet';
    else if (rejected.length) status = 'An entry was not recorded. Staff: open Staff setup';
    else if (problem === 'auth') status = 'Staff: the passcode has changed. Reconnect this iPad';
    else if (problem === 'server') status = `The Google Sheet has a problem. ${n ? waiting : 'Tell shop staff'}`;
    else if (problem) status = n ? `No connection. ${waiting}` : 'No connection. Entries will be saved here and sent later';
    else if (n) status = 'Saving…';
    $('sync').textContent = status;
    $('sync').classList.toggle('warn', demo || Boolean(rejected.length || problem));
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

  function askSignOut(visit) {
    leaving = visit;
    $('confirm-title').textContent = `Sign out ${visit.name}?`;
    $('confirm-text').textContent = 'Put tools away and clean your work area before you go.';
    $('confirm').showModal();
  }

  $('confirm-no').onclick = () => $('confirm').close();
  $('confirm-yes').onclick = () => {
    $('confirm').close();
    const ok = enqueue({ action: 'signOut', id: leaving.id, at: new Date().toISOString() });
    toast(ok ? `${leaving.name} is signed out.` : 'This iPad is out of storage. Tell shop staff.');
  };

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

  const chosen = () => [...document.querySelectorAll('#equipment input:checked')].map((i) => i.value);
  const trainingText = (tools) =>
    config.trainingStatement.replace('{equipment}', () => tools.length ? tools.join(', ') : 'none selected yet');

  function setError(fieldset, message) {
    $(fieldset).querySelector('.error').textContent = message;
  }

  function openForm() {
    $('form').reset();
    for (const f of ['f-who', 'f-equipment', 'f-certify', 'f-sign']) setError(f, '');
    $('equipment').replaceChildren(...equipment.map((name) => {
      const label = el('label', 'tool');
      const box = el('input');
      box.type = 'checkbox';
      box.value = name;
      label.append(box, el('span', '', name));
      return label;
    }));
    $('trained-text').textContent = trainingText([]);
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
  $('f-who').addEventListener('input', () => setError('f-who', ''));
  $('f-certify').addEventListener('change', () => setError('f-certify', ''));

  $('start').onclick = openForm;
  $('cancel').onclick = goHome;

  function goHome() {
    $('form').reset();
    strokes = [];
    stroke = null;
    if ($('confirm').open) $('confirm').close();
    show(connection || demo ? 'home' : 'setup');
    render();
  }

  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('name').value.trim().replace(/\s+/g, ' ');
    const email = $('email').value.trim();
    const tools = chosen();
    const trained = $('trained').checked;
    const safety = $('safety').checked;

    const errors = {
      'f-who': !name ? 'Enter your full name.'
        : !/^\S+@\S+\.\S+$/.test(email) ? 'Enter your email address.' : '',
      'f-equipment': tools.length ? '' : 'Choose at least one item.',
      'f-certify': trained && safety ? ''
        : !trained && !safety ? 'Check both boxes to use the shop.'
        : !trained ? 'Check the training box. If you have not been trained on a tool, remove it above and see shop staff.'
        : 'Check the safety box to use the shop.',
      'f-sign': signed() ? '' : 'Sign your name in the box.'
    };
    for (const f in errors) setError(f, errors[f]);
    const first = Object.keys(errors).find((f) => errors[f]);
    if (first) { $(first).scrollIntoView({ block: 'center' }); return; }

    const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const ok = enqueue({
      action: 'signIn',
      visit: {
        id, name, email, equipment: tools, trained, safety,
        trainingStatement: trainingText(tools),
        safetyStatement: config.safetyStatement,
        signature: signatureImage(),
        at: new Date().toISOString(),
        device: connection ? connection.device : 'Demo'
      }
    });
    if (!ok) { setError('f-sign', 'This iPad is out of storage, so you are not signed in. Tell shop staff.'); return; }
    document.activeElement.blur();
    goHome();
    toast(`${name} is signed in. Work safely.`);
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
        const what = r.entry.action === 'signIn' ? `Sign-in: ${r.entry.visit.name}` : 'Sign-out';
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
    if (!conn.passcode) return fail('Enter the passcode. In the sheet, choose Scene Shop, then Show iPad passcode.');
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
    if (body.action === 'signIn') {
      const v = body.visit;
      list.push({ id: v.id, name: v.name, equipment: v.equipment.join(', '), at: v.at });
    }
    if (body.action === 'signOut') list = list.filter((v) => v.id !== body.id);
    save('server', list);
    return {
      ok: true, active: list,
      equipment: ['Table saw', 'Shop saw', 'Screwdrivers / drills', 'Miter (chop) saw', 'Band saw', 'Circular saw',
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
