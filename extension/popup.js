const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

let state = {
  stopped: false,
  settings: { serverUrl: '', extensionToken: '' },
  pending: [],
  success: 0,
  failed: 0,
};

async function loadSettings() {
  const response = await chrome.runtime.sendMessage({ type: 'get-settings' });
  if (response?.ok) state.settings = response.settings;
  $('#serverUrl').value = state.settings.serverUrl || '';
  $('#extensionToken').value = state.settings.extensionToken || '';
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function toContent(message) {
  const tab = await activeTab();
  return chrome.tabs.sendMessage(tab.id, message);
}

function logLine(text, kind = '') {
  const log = $('#log');
  const line = document.createElement('p');
  line.className = 'log__line' + (kind ? ` log__line--${kind}` : '');
  line.textContent = text;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

function setStep(name, status) {
  $$('#steps li').forEach((li) => {
    li.classList.remove('active', 'done', 'error');
    const step = li.dataset.step;
    if (status === 'error' && step === name) li.classList.add('error');
    else if (step === name) li.classList.add('active');
  });
}

function markDoneSteps(upTo) {
  const order = ['open', 'phone', 'code', 'signin', 'password', 'done'];
  const idx = order.indexOf(upTo);
  $$('#steps li').forEach((li) => {
    const i = order.indexOf(li.dataset.step);
    if (i < idx) li.classList.add('done');
  });
}

function showState(id) {
  ['notReady', 'ready', 'running', 'finished'].forEach((s) => {
    $(`#${s}`).classList.toggle('hidden', s !== id);
  });
}

async function init() {
  try {
    await loadSettings();
  } catch (error) {
    showState('notReady');
    $('#notReadyText').textContent = `Could not load settings: ${error.message}`;
    return;
  }

  let tab;
  try {
    tab = await activeTab();
  } catch (error) {
    showState('notReady');
    $('#notReadyText').textContent = `Could not read the active tab: ${error.message}`;
    return;
  }

  const url = tab?.url || '';
  if (!/^https:\/\/datamoll\.com\/product-orders/i.test(url)) {
    $('#notReadyText').textContent = 'You need to be on the Datamoll orders page for this to work.';
    $('#redirectBtn').classList.remove('hidden');
    showState('notReady');
    return;
  }

  let ping;
  try {
    ping = await toContent({ type: 'ping' });
  } catch (error) {
    ping = null;
  }

  if (!ping?.ok) {
    $('#notReadyText').textContent = 'Reload the Datamoll orders page so the extension can inject, then open this popup again.';
    $('#redirectBtn').classList.add('hidden');
    showState('notReady');
    return;
  }
  if (!ping.loginCodeButtons) {
    $('#notReadyText').textContent = 'No "Get sign-in code" buttons found on this page.';
    $('#redirectBtn').classList.add('hidden');
    showState('notReady');
    return;
  }

  $('#redirectBtn').classList.add('hidden');
  showState('ready');
}

$('#settingsToggle').addEventListener('click', () => {
  $('#settingsPanel').classList.toggle('hidden');
});

$('#saveSettings').addEventListener('click', async () => {
  state.settings = {
    serverUrl: $('#serverUrl').value.trim(),
    extensionToken: $('#extensionToken').value.trim(),
  };
  const response = await chrome.runtime.sendMessage({ type: 'save-settings', settings: state.settings });
  const msg = $('#settingsMsg');
  if (response?.ok) {
    msg.textContent = 'Settings saved.';
    msg.className = 'msg msg--ok';
  } else {
    msg.textContent = response?.error || 'Failed to save.';
    msg.className = 'msg msg--err';
  }
  setTimeout(() => { msg.textContent = ''; }, 2500);
});

$('#testConnection').addEventListener('click', async () => {
  const msg = $('#settingsMsg');
  try {
    const response = await chrome.runtime.sendMessage({ type: 'api-logged-numbers' });
    if (response?.ok) {
      msg.textContent = `Connected. ${response.numbers?.length || 0} account(s) in DB.`;
      msg.className = 'msg msg--ok';
    } else {
      msg.textContent = response?.error || 'Connection failed.';
      msg.className = 'msg msg--err';
    }
  } catch (error) {
    msg.textContent = error.message;
    msg.className = 'msg msg--err';
  }
});

$('#startBtn').addEventListener('click', () => run());

$('#stopBtn').addEventListener('click', () => {
  state.stopped = true;
});

$('#restartBtn').addEventListener('click', () => init());

$('#redirectBtn').addEventListener('click', async () => {
  const tab = await activeTab();
  if (tab?.id) {
    chrome.tabs.update(tab.id, { url: 'https://datamoll.com/product-orders' });
    window.close();
  }
});

async function run() {
  state.stopped = false;
  state.success = 0;
  state.failed = 0;
  $('#log').innerHTML = '';

  const ordersResp = await toContent({ type: 'get-orders' });
  if (!ordersResp?.ok) {
    logLine('Could not read orders from page.', 'err');
    return;
  }

  const loggedResp = await chrome.runtime.sendMessage({ type: 'api-logged-numbers' });
  const logged = new Set(loggedResp?.numbers || []);

  const pending = [];
  let totalAll = 0;
  let totalUnrequested = 0;
  for (const order of ordersResp.orders) {
    for (const account of order.accounts) {
      totalAll += 1;
      if (account.used) continue;
      totalUnrequested += 1;
      if (logged.has(account.phone)) continue;
      pending.push({ orderId: order.orderId, label: order.label, phone: account.phone, position: totalAll });
    }
  }

  state.pending = pending;
  $('#totalAvailable').textContent = totalUnrequested;
  $('#totalCount').textContent = totalAll;

  if (!pending.length) {
    showState('finished');
    $('#successCount').textContent = 0;
    $('#failedCount').textContent = 0;
    return;
  }

  showState('running');

  for (let i = 0; i < pending.length; i++) {
    if (state.stopped) break;
    const item = pending[i];
    $('#currentIndex').textContent = item.position;
    $('#currentPhone').textContent = item.phone;
    $$('#steps li').forEach((li) => li.classList.remove('active', 'done', 'error'));

    try {
      const accountStartedAt = Date.now();
      await processAccount(item);
      state.success += 1;
      logLine(`✓ ${item.phone} logged in (${((Date.now() - accountStartedAt) / 1000).toFixed(1)}s)`, 'ok');
    } catch (error) {
      state.failed += 1;
      logLine(`✗ ${item.phone}: ${error.message}`, 'err');
    }
  }

  $('#successCount').textContent = state.success;
  $('#failedCount').textContent = state.failed;
  showState('finished');
}

async function processAccount(item) {
  markDoneSteps('open');
  setStep('open');
  const opened = await toContent({ type: 'open-modal', orderId: item.orderId });
  if (!opened?.ok) throw new Error('Could not open order modal.');

  await waitForModal();

  const selected = await toContent({ type: 'select-account', phone: item.phone });
  if (selected?.result !== 'ok') throw new Error(`Account not selectable: ${selected?.result}`);

  if (state.stopped) throw new Error('Stopped.');

  // Datamoll: press "Get the code" first (it starts watching for the code),
  // then trigger Telegram's sign-in. In the other order the code never reaches it.
  markDoneSteps('phone');
  setStep('phone');
  await toContent({ type: 'click-act' });
  await sleep(1200);

  // Request the code from Telegram on a session we then reuse for SignIn.
  markDoneSteps('code');
  setStep('code');
  const startResp = await chrome.runtime.sendMessage({
    type: 'api-login-start',
    phoneNumber: item.phone,
  });
  if (!startResp?.ok) throw new Error(startResp?.error || 'login-start failed.');

  markDoneSteps('signin');
  setStep('signin');
  const revealed = await waitForCode();
  if (!revealed?.code) throw new Error('Datamoll never showed a login code.');

  const finishResp = await chrome.runtime.sendMessage({
    type: 'api-login-finish',
    payload: {
      phoneNumber: item.phone,
      phoneCodeHash: startResp.phoneCodeHash,
      code: revealed.code,
      password: revealed.password,
    },
  });
  if (!finishResp?.ok) throw new Error(finishResp?.error || 'login-finish failed.');

  markDoneSteps('password');
  setStep('done');
  markDoneSteps('done');

  await toContent({ type: 'close-modal' });
  await sleep(600);
}

async function waitForModal(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const resp = await toContent({ type: 'get-act-state' });
    if (resp?.state) return true;
    await sleep(300);
  }
  return false;
}

async function waitUntilArmed(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const resp = await toContent({ type: 'get-act-state' });
    if (resp?.state?.armed) return true;
    await sleep(400);
  }
  return false;
}

async function waitForCode(timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  let revealed = false;
  while (Date.now() < deadline) {
    const resp = await toContent({ type: 'get-act-state' });
    const s = resp?.state;
    if (s?.code) return { code: s.code, password: s.password };
    if (s?.armed && /show|asking/i.test(s.label || '') && !revealed) {
      await toContent({ type: 'click-act' });
      revealed = true;
    }
    await sleep(800);
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

init();
