function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isVisible(el) {
  if (!el) return false;
  return el.getClientRects().length > 0;
}

function q(selector, scope) {
  const root = scope || document;
  const all = [...root.querySelectorAll(selector)];
  return all.find(isVisible) || null;
}

function modalRoot() {
  const act = q('[data-lc-act]');
  if (act) return act.closest('.pf-modal') || act.closest('.pf-modal__dialog') || act.parentElement;
  const accs = q('.pf-lc-accs');
  if (accs) return accs.closest('.pf-modal') || accs.parentElement;
  return null;
}

function readActState() {
  const btn = q('[data-lc-act]') || q('.pf-modal__foot .pf-btn--primary');
  if (!btn) return null;
  const sub = q('[data-lc-sub]')?.textContent || '';
  const cells = q('.pf-lc-code__cells, [data-lc-cells]');
  const codeText = (cells?.textContent || '').replace(/\s+/g, '');
  const passBlock = q('.pf-lc-pass, [data-lc-pass]');
  const passVisible = passBlock && getComputedStyle(passBlock).display !== 'none';
  const passValueEl = passBlock?.querySelector('[data-lc-pass-value], .pf-lc-pass__v, .pf-lc-pass__value');
  const password = passVisible && passValueEl ? passValueEl.textContent.trim() : null;
  return {
    label: (btn.textContent || '').trim(),
    armed: /open telegram/i.test(sub),
    code: /^\d{4,7}$/.test(codeText) ? codeText : null,
    password: password || null,
  };
}

function clickButton(btn) {
  if (!btn) return false;
  try { btn.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
  try { btn.focus?.({ preventScroll: true }); } catch (_) {}
  const events = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  for (const type of events) {
    btn.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  }
  if (typeof btn.click === 'function') btn.click();
  return true;
}

function clickOrderModal(orderId) {
  const btn = document.querySelector(`[data-login-code][data-order-id="${CSS.escape(orderId)}"]`);
  if (!btn) return false;
  return clickButton(btn);
}

function readModalAccounts() {
  const list = q('.pf-lc-accs');
  const rows = [...(list || document).querySelectorAll('.pf-lc-acc')].filter(isVisible);
  if (!rows.length) return null;
  return rows.map((row) => {
    const phone = (row.querySelector('.pf-lc-acc__phone')?.textContent || '').trim();
    const note = (row.querySelector('.pf-lc-acc__note')?.textContent || '').trim();
    return { phone, used: row.disabled === true || /already/i.test(note) };
  });
}

function closeModal() {
  const root = modalRoot();
  if (!root) return;
  const candidates = [
    root.querySelector('[data-lc-close]'),
    root.querySelector('.pf-modal__close, .pf-modal__x, [aria-label="Close"], [aria-label="close"]'),
    [...root.querySelectorAll('button')].find((b) => /signed in|close|done|finish/i.test(b.textContent || '')),
  ];
  const target = candidates.find((el) => el && isVisible(el));
  if (target) { clickButton(target); return; }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
}

function setNativeValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function selectAccount(phone) {
  const input = q('.pf-lc-accs__q');
  const norm = (s) => String(s || '').replace(/\D/g, '');
  const target = norm(phone);

  const findBtn = () => [...document.querySelectorAll('.pf-lc-acc')].filter(isVisible).find(
    (el) => !el.disabled && norm(el.querySelector('.pf-lc-acc__phone')?.textContent) === target
  );

  const clearSearch = () => { if (input) setNativeValue(input, ''); };

  if (!input && !findBtn()) return 'no_modal';

  let match = findBtn();
  if (match) { clickButton(match); clearSearch(); return 'ok'; }

  if (input) {
    for (const query of [phone, target]) {
      setNativeValue(input, query);
      for (let i = 0; i < 15; i++) {
        await sleep(120);
        match = findBtn();
        if (match) { clickButton(match); clearSearch(); return 'ok'; }
      }
    }
  }
  return 'not_found';
}

function clickAct() {
  const btn = q('[data-lc-act]') || q('.pf-modal__foot .pf-btn--primary');
  if (btn) clickButton(btn);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'ping': {
          const onOrdersPage = /\/product-orders/i.test(location.pathname);
          const loginCodeButtons = document.querySelectorAll('[data-login-code]').length;
          sendResponse({ ok: true, onOrdersPage, loginCodeButtons });
          break;
        }
        case 'get-orders': {
          const buttons = [...document.querySelectorAll('[data-login-code]')];
          const orders = [];
          for (const el of buttons) {
            const orderId = el.dataset.orderId;
            const label = el.dataset.orderLabel || orderId;
            let accounts = [];
            try { accounts = JSON.parse(el.dataset.lcAccounts || '[]'); } catch (_) {}
            if (!Array.isArray(accounts)) accounts = [];
            if (!accounts.length) {
              clickButton(el);
              let modalAccounts = null;
              for (let i = 0; i < 30; i++) {
                await sleep(150);
                modalAccounts = readModalAccounts();
                if (modalAccounts) break;
              }
              if (modalAccounts) accounts = modalAccounts;
              closeModal();
              await sleep(400);
            }
            orders.push({ orderId, label, accounts });
          }
          sendResponse({ ok: true, orders });
          break;
        }
        case 'open-modal': {
          const opened = clickOrderModal(message.orderId);
          sendResponse({ ok: opened });
          break;
        }
        case 'select-account': {
          sendResponse({ ok: true, result: await selectAccount(message.phone) });
          break;
        }
        case 'get-act-state': {
          sendResponse({ ok: true, state: readActState() });
          break;
        }
        case 'click-act': {
          clickAct();
          sendResponse({ ok: true });
          break;
        }
        case 'close-modal': {
          closeModal();
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'unknown_message' });
      }
    } catch (error) {
      sendResponse({ ok: false, error: error.message });
    }
  })();
  return true;
});
