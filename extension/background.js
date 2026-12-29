const SETTINGS_KEY = 'datamoll_settings';

async function getSettings() {
  const stored = await chrome.storage.sync.get(SETTINGS_KEY);
  return stored[SETTINGS_KEY] || { serverUrl: '', extensionToken: '' };
}

async function saveSettings(settings) {
  await chrome.storage.sync.set({ [SETTINGS_KEY]: settings });
}

async function apiFetch(path, { method = 'GET', body = null } = {}) {
  const settings = await getSettings();
  if (!settings.serverUrl) throw new Error('Server URL is not configured. Open extension settings.');

  const url = settings.serverUrl.replace(/\/+$/, '') + path;
  const headers = { 'Content-Type': 'application/json' };
  if (settings.extensionToken) headers['X-Extension-Token'] = settings.extensionToken;

  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }

  if (!response.ok) {
    const message = (data && (data.message || data.error)) || `HTTP ${response.status}`;
    throw new Error(message);
  }
  return data;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'get-settings':
          sendResponse({ ok: true, settings: await getSettings() });
          break;
        case 'save-settings':
          await saveSettings(message.settings || {});
          sendResponse({ ok: true });
          break;
        case 'api-logged-numbers':
          sendResponse(await apiFetch('/api/datamoll/logged-numbers'));
          break;
        case 'api-login-start':
          sendResponse(await apiFetch('/api/datamoll/login-start', {
            method: 'POST',
            body: { phoneNumber: message.phoneNumber },
          }));
          break;
        case 'api-login-finish':
          sendResponse(await apiFetch('/api/datamoll/login-finish', {
            method: 'POST',
            body: message.payload,
          }));
          break;
        default:
          sendResponse({ ok: false, error: 'unknown_message' });
      }
    } catch (error) {
      sendResponse({ ok: false, error: error.message });
    }
  })();
  return true;
});
