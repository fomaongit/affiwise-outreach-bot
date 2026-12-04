import { Markup, Telegraf } from 'telegraf';
import { config } from '../config.js';
import {
  getBotStartupErrorReason,
  getBotStartupHttpStatus,
  launchBotWithRetry,
} from './startupRetry.js';
import { Account, Admin } from '../models/db.js';
import {
  abortLogin,
  beginLogin,
  botAccountsKeyboard,
  backHomeKeyboard,
  dashboardButton,
  handleCancel,
  handleSkipPassword,
  handleTextMessage,
  homeKeyboard,
  renderHome,
  safeEdit,
  welcomeText,
} from './loginHandlers.js';
import { getOverview, listAccounts } from '../services/accountService.js';
import { proxyPoolSummary } from '../services/proxyService.js';
import { retrieveLoginCode } from '../services/codeRetrieval.js';
import { parseLeadCsv } from '../services/leadImport.js';
import { importLeadRows } from '../services/leadImportService.js';

let botInstance = null;
let cancelBotLaunchRetry = null;
let botLaunchStopped = false;

async function isAdmin(userId, username) {
  const id = String(userId || '');
  if (id && config.adminIds.includes(id)) return true;
  const uname = String(username || '').replace(/^@/, '').toLowerCase();
  if (uname && config.adminUsernames.includes(uname)) return true;
  const query = id ? { $or: [{ userId: id }, uname ? { username: uname } : {}] } : uname ? { username: uname } : null;
  if (!query) return false;
  const admin = await Admin.findOne(query).lean();
  return Boolean(admin);
}


export async function seedAdmins() {
  for (const userId of config.adminIds) {
    await Admin.updateOne({ userId }, { $setOnInsert: { userId } }, { upsert: true }).catch(() => {});
  }
  for (const username of config.adminUsernames) {
    await Admin.updateOne(
      { username },
      { $setOnInsert: { username } },
      { upsert: true }
    ).catch(() => {});
  }
}

export function createBot() {
  if (botInstance) return botInstance;
  if (!config.botToken) throw new Error('BOT_TOKEN is required.');

  const bot = new Telegraf(config.botToken);
  bot.catch((error) => console.error('[BOT] error:', error?.message || error));

  bot.use(async (ctx, next) => {
    if (!ctx.from) return next();
    if (!(await isAdmin(ctx.from.id, ctx.from.username))) {
      return ctx.reply('You are not authorized to use this bot.').catch(() => {});
    }
    return next();
  });

  bot.start(async (ctx) => {
    await ctx.reply(welcomeText(ctx.from), homeKeyboard()).catch(() => {});
  });

  bot.action('menu_home', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    await abortLogin(ctx.from?.id);
    await renderHome(ctx).catch(() => {});
  });

  bot.action('menu_bot_accounts', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    await safeEdit(ctx, 'Bot accounts', botAccountsKeyboard());
  });

  bot.action('menu_dashboard_missing', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    await safeEdit(
      ctx,
      'Set WEBAPP_URL (or RENDER_EXTERNAL_URL on Render) to the public HTTPS URL of this app to open the dashboard mini app.',
      backHomeKeyboard()
    );
  });

  bot.action('menu_add_account', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    return beginLogin(ctx);
  });

  // Get code — inline-only. Reads the freshest Telegram login code for an
  // already-logged-in account from its 777000 service chat, plus its 2FA password.
  bot.action('menu_get_code', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const accounts = await Account.find({ session: { $nin: [null, ''] } })
      .select('number username')
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    if (!accounts.length) {
      return safeEdit(ctx, 'No logged-in accounts yet. Use "Add account" first.', backHomeKeyboard());
    }
    const rows = accounts.map((account) => [
      Markup.button.callback(`${account.number}${account.username ? ` (@${account.username})` : ''}`, `code_acct:${account._id}`),
    ]);
    rows.push([Markup.button.callback('Back', 'menu_home')]);
    return safeEdit(ctx, 'Pick an account:', Markup.inlineKeyboard(rows));
  });

  bot.action(/^code_acct:(.+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const id = ctx.match[1];
    const account = await Account.findById(id).select('number username password').lean();
    if (!account) {
      return safeEdit(ctx, 'Account not found.', Markup.inlineKeyboard([[Markup.button.callback('Back', 'menu_get_code')]]));
    }
    const text = [
      `Account: ${account.number}${account.username ? ` (@${account.username})` : ''}`,
      '',
      'Start a Telegram login on another device with this number, then tap "Get code".',
    ].join('\n');
    return safeEdit(
      ctx,
      text,
      Markup.inlineKeyboard([
        [Markup.button.callback('Get code', `code_fetch:${id}`)],
        [Markup.button.callback('Back', 'menu_get_code')],
      ])
    );
  });

  bot.action(/^code_fetch:(.+)$/, async (ctx) => {
    await ctx.answerCbQuery('Listening…').catch(() => {});
    const id = ctx.match[1];
    const account = await Account.findById(id).lean();
    if (!account?.session) {
      return safeEdit(ctx, 'Account not found / missing session.', Markup.inlineKeyboard([[Markup.button.callback('Back', 'menu_get_code')]]));
    }

    await safeEdit(ctx, `Listening for a fresh Telegram login code…\n\nPhone: ${account.number}`);
    const result = await retrieveLoginCode(account);

    const lines = [`${account.number}${account.username ? ` (@${account.username})` : ''}`];
    if (result.code) {
      lines.push(`Login code: ${result.code}`);
    } else if (result.reason === 'timeout') {
      lines.push('No new code yet. Request the code on the other device and try again.');
    } else {
      lines.push(`Could not read the code (${result.reason}).`);
    }
    const password = account.password && account.password !== 'skip' ? account.password : null;
    lines.push(`2FA password: ${password || 'none'}`);

    return safeEdit(ctx, lines.join('\n'), Markup.inlineKeyboard([[Markup.button.callback('Back', 'menu_get_code')]]));
  });

  bot.action('cancel_login', async (ctx) => handleCancel(ctx));
  bot.action('skip_password', async (ctx) => handleSkipPassword(ctx));

  bot.action('menu_list_accounts', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const { items, total } = await listAccounts({ limit: 10 });
    const lines = [`Accounts: ${total}`];
    items.forEach((account, index) => {
      lines.push(`${index + 1}. ${account.number} | ${account.username ? '@' + account.username : 'n/a'} | ${account.country || '??'} | ${account.status}`);
    });
    await safeEdit(ctx, lines.join('\n'), backHomeKeyboard());
  });

  bot.action('menu_stats', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const overview = await getOverview();
    const lines = [
      `Total accounts: ${overview.quantity.total}`,
      `By status: ${overview.quantity.byStatus.map((row) => `${row.status} ${row.count}`).join(', ') || 'none'}`,
      `Proxies: ${overview.proxies.count} (${overview.proxies.used}/${overview.proxies.capacity} slots used)`,
      `Providers: ${overview.providers.map((provider) => `${provider.label} ${provider.keySet ? provider.maskedKey : 'no key'}`).join(' | ')}`,
      `Daily limit default: ${overview.settings.outreach.defaultDailyLimit}`,
    ];
    await safeEdit(ctx, lines.join('\n'), backHomeKeyboard());
  });

  bot.action('menu_proxies', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const summary = await proxyPoolSummary();
    const lines = [
      `Proxy pool: ${summary.count} (source: ${summary.source || 'none'})`,
      `Capacity: ${summary.capacity}, used: ${summary.used}, remaining: ${summary.remaining}`,
      summary.error ? `Error: ${summary.error}` : 'Add proxies.txt or set PROXY_SELLER_API_KEY.',
    ];
    await safeEdit(ctx, lines.join('\n'), backHomeKeyboard());
  });

  bot.action('menu_buy_info', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const dashboard = dashboardButton('Buy in dashboard');
    const rows = dashboard
      ? [[dashboard], [Markup.button.callback('Back', 'menu_home')]]
      : [[Markup.button.callback('Back', 'menu_home')]];
    const text = dashboard
      ? 'Account purchasing lives in the mini app.'
      : 'Set WEBAPP_URL (or RENDER_EXTERNAL_URL on Render) to enable the purchase dashboard.';
    await safeEdit(ctx, text, Markup.inlineKeyboard(rows));
  });

  // CSV lead upload via bot — send a .csv file to import leads.
  bot.on('document', async (ctx) => {
    const doc = ctx.message?.document;
    if (!doc) return;
    const fileName = String(doc.file_name || '').toLowerCase();
    if (!fileName.endsWith('.csv')) {
      return ctx.reply('Please send a .csv file to import leads.').catch(() => {});
    }
    try {
      const fileLink = await ctx.telegram.getFileLink(doc.file_id);
      const response = await fetch(fileLink);
      const text = await response.text();

      const rows = parseLeadCsv(text);
      if (!rows.length) return ctx.reply('CSV looks empty.').catch(() => {});
      const result = await importLeadRows(rows);
      await ctx.reply(
        `Imported ${result.inserted} new lead(s). ${result.duplicates} duplicate(s) skipped.`
        + (result.skipped ? ` ${result.skipped} row(s) skipped because no Telegram contact username was found.` : '')
        + (result.variantUnrecognized ? ` ${result.variantUnrecognized} unknown variant(s) left for automatic assignment.` : '')
      ).catch(() => {});
    } catch (error) {
      console.error('[BOT] CSV import failed:', error.message);
      await ctx.reply(`Import failed: ${error.message}`).catch(() => {});
    }
  });

  bot.on('text', async (ctx) => handleTextMessage(ctx));

  botInstance = bot;
  return bot;
}

export async function startBot() {
  const bot = createBot();
  cancelBotLaunchRetry?.();
  cancelBotLaunchRetry = null;
  botLaunchStopped = false;
  const apiMethodByError = new WeakMap();
  const originalCallApi = bot.telegram.callApi.bind(bot.telegram);
  bot.telegram.callApi = async (method, payload, options) => {
    if (botLaunchStopped) {
      throw Object.assign(new Error('Bot startup stopped'), { name: 'AbortError' });
    }
    try {
      return await originalCallApi(method, payload, options);
    } catch (error) {
      if (error && typeof error === 'object') apiMethodByError.set(error, method);
      throw error;
    }
  };
  const originalStartPolling = bot.startPolling.bind(bot);
  bot.startPolling = (...args) => (
    botLaunchStopped ? Promise.resolve() : originalStartPolling(...args)
  );

  cancelBotLaunchRetry = launchBotWithRetry({
    launch: async (attempt) => {
      console.log(`[BOT] launching (long-polling, attempt ${attempt})...`);
      await bot.launch();
    },
    onRetry: (error, { attempt, delayMs }) => {
      const method = apiMethodByError.get(error) || 'startup';
      const reason = getBotStartupErrorReason(error);
      console.warn(`[BOT] ${method} failed (${reason}); retrying startup in ${delayMs}ms.`);
    },
    onPermanentFailure: (error, attempt) => {
      const method = apiMethodByError.get(error) || 'startup';
      const status = getBotStartupHttpStatus(error);
      const reason = getBotStartupErrorReason(error);
      const hint = status === 401
        ? ' Check BOT_TOKEN.'
        : status === 409
          ? ' Another process may already be polling this bot token.'
          : '';
      console.error(`[BOT] launch stopped at ${method} (${reason}) after ${attempt} attempt(s).${hint}`);
    },
    isStopped: () => botLaunchStopped,
  });

  return bot;
}

export function stopBot(reason) {
  botLaunchStopped = true;
  cancelBotLaunchRetry?.();
  cancelBotLaunchRetry = null;
  if (botInstance?.polling || botInstance?.webhookServer) botInstance.stop(reason);
}

export function getBot() {
  return botInstance;
}
