import { Markup } from 'telegraf';
import { Api } from 'telegram/tl/index.js';
import { config } from '../config.js';
import { Account } from '../models/db.js';
import { createClient, sendCodeWithRetry } from '../helpers/telegram.js';
import { pickProxyForNewAccount, reassignUnboundAccounts } from '../services/proxyService.js';
import { configureAccountProfile } from '../services/profileSetup.js';
import { countryCodeFromPhoneNumber } from '../services/phoneCountry.js';

const userSessions = new Map();
const authClients = new Map();

function getSession(userId) {
  return userSessions.get(String(userId));
}
function setSession(userId, value) {
  userSessions.set(String(userId), value);
}
function clearSession(userId) {
  userSessions.delete(String(userId));
}
function getAuthClient(userId) {
  return authClients.get(String(userId)) || null;
}
function setAuthClient(userId, client) {
  authClients.set(String(userId), client);
}
function clearAuthClient(userId) {
  authClients.delete(String(userId));
}

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function welcomeText(from) {
  const handle = from?.username ? `@${from.username}` : (from?.first_name || 'there');
  return `Hey ${handle}, welcome to Affiwise Outreach Bot`;
}

export function dashboardButton(label = 'Open the dashboard') {
  if (!config.webAppUrl) return null;
  return Markup.button.webApp(label, config.webAppUrl);
}

export function homeKeyboard() {
  const dashboard = dashboardButton();
  const rows = [];
  if (dashboard) rows.push([dashboard]);
  else rows.push([Markup.button.callback('Open the dashboard', 'menu_dashboard_missing')]);
  rows.push([Markup.button.callback('BotAccounts', 'menu_bot_accounts')]);
  return Markup.inlineKeyboard(rows);
}

export function backHomeKeyboard() {
  return Markup.inlineKeyboard([[Markup.button.callback('Back', 'menu_home')]]);
}

export function botAccountsKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('Add account', 'menu_add_account')],
    [Markup.button.callback('Get code', 'menu_get_code')],
    [Markup.button.callback('Accounts', 'menu_list_accounts')],
    [Markup.button.callback('Stats', 'menu_stats')],
    [Markup.button.callback('Proxies', 'menu_proxies')],
    [Markup.button.callback('Buy accounts', 'menu_buy_info')],
    [Markup.button.callback('Back', 'menu_home')],
  ]);
}

export function mainMenuKeyboard() {
  return botAccountsKeyboard();
}

// Button presses update the current page in place; only text input produces a new reply.
export async function safeEdit(ctx, text, extra = {}) {
  const payload = { disable_web_page_preview: true, ...extra };
  try {
    await ctx.editMessageText(text, payload);
  } catch (error) {
    const description = String(error?.description || error?.message || '');
    if (description.includes('message is not modified')) return;
    await ctx.reply(text, payload).catch(() => {});
  }
}

export async function renderHome(ctx) {
  await safeEdit(ctx, welcomeText(ctx.from), homeKeyboard());
}

export async function renderMenu(ctx, text = 'Bot accounts') {
  await safeEdit(ctx, text, botAccountsKeyboard());
}

export async function beginLogin(ctx) {
  setSession(ctx.from.id, { step: 'awaiting_number', data: {} });
  await safeEdit(
    ctx,
    'Send the phone number with country code.\nExample: +1234567890',
    Markup.inlineKeyboard([
      [Markup.button.callback('Cancel', 'cancel_login')],
      [Markup.button.callback('Back', 'menu_home')],
    ])
  );
}

export async function abortLogin(userId) {
  const id = String(userId || '');
  const client = id ? getAuthClient(id) : null;
  clearSession(id);
  clearAuthClient(id);
  try {
    await client?.disconnect();
  } catch {}
}

export async function handleCancel(ctx) {
  await abortLogin(ctx.from?.id);
  await ctx.answerCbQuery().catch(() => {});
  await renderHome(ctx);
}

export async function handleTextMessage(ctx) {
  const session = getSession(ctx.from?.id);
  if (!session) return;
  if (session.step === 'awaiting_number') return handlePhoneNumber(ctx, session);
  if (session.step === 'awaiting_code') return handleVerificationCode(ctx, session);
  if (session.step === 'awaiting_password') return handlePassword(ctx, session);
}

async function handlePhoneNumber(ctx, session) {
  const phone = String(ctx.message.text || '').trim();
  const userId = String(ctx.from?.id || '');

  const existing = await Account.findOne({ number: phone }).lean();
  if (existing?.session) {
    clearSession(userId);
    return ctx.reply(
      `This account is already logged in (${existing.username ? '@' + existing.username : existing.number}). Remove it before re-login.`,
      { ...backHomeKeyboard() }
    );
  }

  await ctx.reply('Sending verification code...');
  let client = createClient('', null);
  if (userId) setAuthClient(userId, client);

  try {
    await withTimeout(client.connect(), 45000, 'login_connect_timeout');
    const result = await withTimeout(sendCodeWithRetry(client, phone), 45000, 'login_send_code_timeout');
    if (!result.success) throw new Error(result.error);

    if (result.client && result.client !== client) {
      try {
        await client.disconnect();
      } catch {}
      client = result.client;
      if (userId) setAuthClient(userId, client);
    }

    session.data = { ...session.data, phoneNumber: phone, phoneCodeHash: result.phoneCodeHash };
    session.step = 'awaiting_code';
    setSession(userId, session);

    await ctx.reply(
      'Code sent. Enter the verification code:',
      Markup.inlineKeyboard([
        [Markup.button.callback('Cancel', 'cancel_login')],
        [Markup.button.callback('Back', 'menu_home')],
      ])
    );
  } catch (error) {
    clearSession(userId);
    clearAuthClient(userId);
    try {
      await client?.disconnect();
    } catch {}
    await ctx.reply(`Failed: ${error.message}`, backHomeKeyboard());
  }
}

async function handleVerificationCode(ctx, session) {
  const code = String(ctx.message.text || '').trim();
  const userId = String(ctx.from?.id || '');
  session.data.phoneCode = code;
  session.step = 'awaiting_password';
  setSession(userId, session);
  await ctx.reply(
    'Enter the account password, or tap Skip if there is none:',
    Markup.inlineKeyboard([
      [Markup.button.callback('Skip', 'skip_password')],
      [Markup.button.callback('Cancel', 'cancel_login')],
      [Markup.button.callback('Back', 'menu_home')],
    ])
  );
}

export async function handleSkipPassword(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const session = getSession(ctx.from?.id);
  if (!session) return;
  session.data.password = 'skip';
  setSession(ctx.from.id, session);
  await completeLogin(ctx, session, { viaInput: false });
}

async function handlePassword(ctx, session) {
  session.data.password = String(ctx.message.text || '').trim();
  setSession(ctx.from.id, session);
  await completeLogin(ctx, session, { viaInput: true });
}

async function completeLogin(ctx, session, { viaInput = true } = {}) {
  const respond = viaInput
    ? (text, extra) => ctx.reply(text, extra)
    : (text, extra) => safeEdit(ctx, text, extra);
  const { phoneNumber, phoneCodeHash, phoneCode, password } = session.data;
  const userId = String(ctx.from?.id || '');
  const client = getAuthClient(userId);
  if (!client) {
    clearSession(userId);
    return respond('Session expired. Start again.', backHomeKeyboard());
  }

  await respond('Logging in...');
  if (!client.connected) await withTimeout(client.connect(), 45000, 'login_connect_timeout');

  try {
    await client.invoke(new Api.auth.SignIn({ phoneNumber, phoneCodeHash, phoneCode: phoneCode }));
  } catch (error) {
    if (error?.code === 401 && error?.errorMessage === 'SESSION_PASSWORD_NEEDED') {
      if (password === 'skip') {
        clearSession(userId);
        clearAuthClient(userId);
        try {
          await client.disconnect();
        } catch {}
        return respond('This account requires a password. Start over and enter it.', backHomeKeyboard());
      }
      try {
        const passwordInfo = await client.invoke(new Api.account.GetPassword());
        const { computeCheck } = await import('telegram/Password.js');
        const passwordHash = await computeCheck(passwordInfo, password);
        await client.invoke(new Api.auth.CheckPassword({ password: passwordHash }));
      } catch (passwordError) {
        if (passwordError?.errorMessage === 'PASSWORD_HASH_INVALID') {
          clearSession(userId);
          clearAuthClient(userId);
          try {
            await client.disconnect();
          } catch {}
          return respond('Wrong password. Start over.', backHomeKeyboard());
        }
        throw passwordError;
      }
    } else {
      throw error;
    }
  }

  await saveNewAccount(ctx, phoneNumber, client, password, respond).catch(() => {});
}

async function saveNewAccount(ctx, phoneNumber, client, password, respond = (text, extra) => ctx.reply(text, extra)) {
  clearSession(ctx.from.id);
  const me = await client.getMe();
  const sessionString = client.session.save();

  // Configure the account's public profile (name, username, avatar) while still connected.
  const profile = await configureAccountProfile(client).catch((error) => ({
    name: false, username: null, avatar: false, deletedPhotos: 0, error: error.message,
  }));

  try {
    await client.disconnect();
  } catch {}
  clearAuthClient(String(ctx.from?.id || ''));

  const existing = await Account.findOne({ number: phoneNumber }).lean();
  if (existing?.session) {
    return respond('This account is already logged in.', backHomeKeyboard());
  }

  // Manual login: derive the country from the phone number so the account
  // gets a country-matched proxy when available.
  const phoneCountry = countryCodeFromPhoneNumber(phoneNumber);
  const { proxy } = await pickProxyForNewAccount({ preferredCountry: phoneCountry });
  const proxyData = proxy
    ? { bound: true, proxyKey: proxy.key, host: proxy.host, port: proxy.port, username: proxy.username, password: proxy.password, country: proxy.country, boundAt: new Date() }
    : undefined;

  const account = await Account.create({
    number: phoneNumber,
    username: profile.username || me.username || null,
    userId: me.id?.toString() || null,
    session: sessionString,
    password: password || 'skip',
    source: 'manual',
    country: phoneCountry || proxy?.country || null,
    status: 'active',
    health: { status: 'unchecked', locked: false },
    ...(proxyData ? { proxy: proxyData } : {}),
  });
  await reassignUnboundAccounts().catch((error) => {
    console.error('[PROXY] failed to assign available slots after account add:', error.message);
  });

  const lines = [
    'Account added.',
    `Username: ${account.username ? '@' + account.username : 'N/A'}`,
    `Phone: ${phoneNumber}`,
    `Password: ${password}`,
    `Proxy: ${account.proxy?.bound ? `${account.proxy.host}:${account.proxy.port}` : 'not assigned'}`,
  ];
  if (profile.username) lines.push(`Name set to ${profile.name ? 'James | Affiwise' : 'unchanged'}, avatar ${profile.avatar ? 'set' : 'not set'}.`);
  if (profile.error) lines.push(`Profile setup note: ${profile.error}`);
  await respond(lines.join('\n'), botAccountsKeyboard()).catch(() => {});
}
