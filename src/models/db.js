import mongoose from 'mongoose';

const { Schema } = mongoose;

const adminSchema = new Schema(
  {
    userId: { type: String, default: null, unique: true, sparse: true },
    username: { type: String, default: null, unique: true, sparse: true },
  },
  { timestamps: true }
);
export const Admin = mongoose.model('Admin', adminSchema);

const accountSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    username: { type: String, default: null },
    userId: { type: String, default: null },
    session: { type: String, default: null },
    password: { type: String, default: null },
    source: { type: String, enum: ['maxtg', 'elitetg', 'manual', 'datamoll'], default: 'manual' },
    provider: { type: String, default: null },
    purchaseId: { type: String, default: null },
    country: { type: String, default: null },
    status: { type: String, enum: ['active', 'needs_relogin', 'limited', 'banned', 'paused'], default: 'active' },
    outreachOnHold: { type: Boolean, default: false },
    masterSchedule: {
      enabled: { type: Boolean, default: false },
      expiresAt: { type: Date, default: null },
      slots: [
        {
          time: { type: String, required: true },
          leadId: { type: String, required: true },
          target: { type: String, default: null },
        },
      ],
    },
    health: {
      status: { type: String, enum: ['unchecked', 'good', 'bad'], default: 'unchecked' },
      locked: { type: Boolean, default: false },
      reason: { type: String, default: null },
      checkedAt: { type: Date, default: null },
      lastSuccessAt: { type: Date, default: null },
      lastProxyExitIp: { type: String, default: null },
      restrictionType: { type: String, enum: ['temporary', 'permanent', 'unverified', null], default: null },
      restrictedUntil: { type: Date, default: null },
    },
    outreach: {
      dailyLimit: { type: Number, default: null },
      sentToday: { type: Number, default: 0 },
      sentTotal: { type: Number, default: 0 },
      windowStartedAt: { type: Date, default: null },
      lastSentAt: { type: Date, default: null },
      risky: { type: Boolean, default: false },
    },
    proxy: {
      bound: { type: Boolean, default: false },
      proxyKey: { type: String, default: null },
      host: { type: String, default: null },
      port: { type: Number, default: null },
      username: { type: String, default: null },
      password: { type: String, default: null },
      country: { type: String, default: null },
      boundAt: { type: Date, default: null },
    },
    lastCodeMessageId: { type: Number, default: null },
    lastCodeAt: { type: Date, default: null },
  },
  { timestamps: true }
);
accountSchema.index({ source: 1 });
accountSchema.index({ country: 1, status: 1 });
accountSchema.index({ 'proxy.proxyKey': 1 });
export const Account = mongoose.model('Account', accountSchema);

const purchaseSchema = new Schema(
  {
    provider: { type: String, enum: ['maxtg', 'elitetg'], required: true },
    batchId: { type: String, default: null, index: true },
    phone: { type: String, required: true },
    country: { type: String, required: true },
    hash_code: { type: String, required: true },
    price: { type: String, required: true },
    wallet: { type: Number, required: true },
    server: { type: String, required: true },
    api_responses: [
      {
        action: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
        request_params: Schema.Types.Mixed,
        response: Schema.Types.Mixed,
      },
    ],
    telegram: {
      phone_code_hash: { type: String, default: null },
      code: { type: String, default: null },
      session_string: { type: String, default: null },
      user_id: { type: String, default: null },
      username: { type: String, default: null },
      password: { type: String, default: null },
      status: {
        type: String,
        enum: ['pending', 'code_sent', 'code_received', 'logged_in', 'failed'],
        default: 'pending',
      },
      error: { type: String, default: null },
    },
  },
  { collection: 'purchases', timestamps: true }
);
purchaseSchema.index({ provider: 1, 'telegram.status': 1 });
export const Purchase = mongoose.model('Purchase', purchaseSchema);

const purchaseOrderSchema = new Schema(
  {
    requested: [
      {
        country: { type: String, required: true },
        quantity: { type: Number, required: true },
      },
    ],
    allocation: [
      {
        provider: { type: String, required: true },
        country: { type: String, required: true },
        quantity: { type: Number, required: true },
        unitPrice: { type: Number, required: true },
        totalCost: { type: Number, required: true },
      },
    ],
    totalCost: { type: Number, default: 0 },
    autoProvider: { type: Boolean, default: true },
    forcedProvider: { type: String, default: null },
    status: {
      type: String,
      enum: ['quoted', 'awaiting_funds', 'running', 'completed', 'partial', 'failed', 'cancelled'],
      default: 'quoted',
    },
    startedBy: { type: String, default: null },
    results: [
      {
        provider: { type: String, default: null },
        country: { type: String, default: null },
        phone: { type: String, default: null },
        purchaseId: { type: String, default: null },
        accountId: { type: String, default: null },
        status: { type: String, default: 'pending' },
        error: { type: String, default: null },
      },
    ],
    attempts: { type: Number, default: 0 },
    notes: { type: String, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
export const PurchaseOrder = mongoose.model('PurchaseOrder', purchaseOrderSchema);

const providerConfigSchema = new Schema(
  {
    provider: { type: String, enum: ['maxtg', 'elitetg'], required: true, unique: true },
    apiKey: { type: String, default: null },
    enabled: { type: Boolean, default: true },
    lastBalance: { type: Number, default: null },
    lastBalanceAt: { type: Date, default: null },
  },
  { timestamps: true }
);
export const ProviderConfig = mongoose.model('ProviderConfig', providerConfigSchema);

const leadSchema = new Schema(
  {
    identifier: { type: String, default: null },
    type: { type: String, enum: ['username', 'id', 'phone'], default: 'username' },
    // Import fields (from leads CSV)
    platform: { type: String, default: null },
    handle: { type: String, default: null },
    audience: { type: Number, default: null },
    language: { type: String, default: 'English' },
    country: { type: String, default: null },
    link: { type: String, default: null },
    channelId: { type: String, default: null },
    startPageLink: { type: String, default: null },
    variant: { type: String, default: null },
    niche: { type: String, default: null },
    channelName: { type: String, default: null },
    scheduleType: { type: String, enum: ['automatic', 'master'], default: null },
    telegramPeerType: { type: String, enum: ['user', 'channel', 'chat'], default: null },
    telegramUserId: { type: String, default: null },
    telegramAccessHash: { type: String, default: null },
    manualScheduleOnly: { type: Boolean, default: false },
    suppressFollowUps: { type: Boolean, default: false },
    // Outreach tracking
    status: {
      type: String,
      enum: ['new', 'scheduled', 'sent', 'delivered', 'replied', 'handed_over', 'do_not_contact', 'no_response', 'failed', 'excluded'],
      default: 'new',
    },
    assignedAccountId: { type: String, default: null },
    sequenceStep: { type: Number, default: 0 }, // 0=unsent, 1=msg1, 2=followup1, 3=followup2
    scheduledAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    delivered: { type: Boolean, default: null },
    followup1SentAt: { type: Date, default: null },
    followup2SentAt: { type: Date, default: null },
    ignoredAt: { type: Date, default: null },
    // Reply tracking (watermarks make detection durable across restarts)
    lastOutboundMessageId: { type: Number, default: null },
    lastIncomingMessageId: { type: Number, default: null },
    lastIncomingAt: { type: Date, default: null },
    replyReceivedAt: { type: Date, default: null },
    replyText: { type: String, default: null },
    replyClass: { type: String, default: null }, // 'positive' | 'neutral' | 'stop'
    positiveReply: { type: Boolean, default: false },
    handedOver: { type: Boolean, default: false },
    handoverPending: { type: Boolean, default: false },
    handedOverTo: { type: String, default: null },
    sentByAccountId: { type: String, default: null },
    lastMessageText: { type: String, default: null },
    notes: { type: String, default: null },
  },
  { timestamps: true }
);
leadSchema.index({ status: 1 });
leadSchema.index({ sentAt: 1 });
leadSchema.index({ replyReceivedAt: 1 });
leadSchema.index({ ignoredAt: 1, replyReceivedAt: 1 });
leadSchema.index({ channelId: 1 }, { unique: true, partialFilterExpression: { channelId: { $type: 'string' } } });
leadSchema.index({ handle: 1 }, { unique: true, partialFilterExpression: { handle: { $type: 'string' } } });
export const Lead = mongoose.model('Lead', leadSchema);

// ---------------------------------------------------------------------------
// Outreach message variants. Previously hardcoded in outreachTemplates.js;
// now editable from the dashboard. `text` is the message copy with [field] /
// {field} placeholders; `requiredFields` are the lead fields it needs.
// ---------------------------------------------------------------------------
const variantSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    label: { type: String, default: '' },
    text: { type: String, required: true },
    requiredFields: { type: [String], default: [] },
    order: { type: Number, default: 0 },
  },
  { timestamps: true }
);
export const Variant = mongoose.model('Variant', variantSchema);

// ---------------------------------------------------------------------------
// Stored conversations (read-only archive of each bot account's private chats
// with leads + SpamBot). Populated by conversationSyncWorker so the dashboard
// never has to hit Telegram on every click.
// ---------------------------------------------------------------------------
const conversationSchema = new Schema(
  {
    accountId: { type: String, required: true, index: true },
    peerId: { type: String, required: true },
    accessHash: { type: String, default: null },
    username: { type: String, default: null },
    fullName: { type: String, default: null },
    isSpambot: { type: Boolean, default: false },
    leadId: { type: String, default: null, index: true },
    lastMessageAt: { type: Date, default: null },
    lastMessagePreview: { type: String, default: null },
    lastMessageDirection: { type: String, enum: ['incoming', 'outgoing'], default: null },
    unreadCount: { type: Number, default: 0 },
    readOutboxMaxId: { type: Number, default: 0 },
    blocked: { type: Boolean, default: false },
    syncedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
conversationSchema.index({ accountId: 1, peerId: 1 }, { unique: true });
export const Conversation = mongoose.model('Conversation', conversationSchema);

const conversationMessageSchema = new Schema(
  {
    conversationId: { type: Schema.Types.ObjectId, required: true, ref: 'Conversation', index: true },
    telegramMessageId: { type: Number, required: true },
    direction: { type: String, enum: ['incoming', 'outgoing'], required: true },
    kind: { type: String, enum: ['text', 'photo', 'video', 'audio', 'voice', 'document'], required: true },
    text: { type: String, default: null },
    caption: { type: String, default: null },
    previewText: { type: String, default: null },
    sentAt: { type: Date, default: null },
    isRead: { type: Boolean, default: true },
    replyToMessageId: { type: Number, default: null },
    mediaUrl: { type: String, default: null },
    mimeType: { type: String, default: null },
    fileName: { type: String, default: null },
  },
  { timestamps: false }
);
conversationMessageSchema.index({ conversationId: 1, telegramMessageId: 1 }, { unique: true });
export const ConversationMessage = mongoose.model('ConversationMessage', conversationMessageSchema);

const sendJobSchema = new Schema(
  {
    cycleId: { type: String, required: true, index: true },
    accountId: { type: String, required: true },
    leadId: { type: String, required: true },
    country: { type: String, default: null },
    scheduleType: { type: String, enum: ['automatic', 'master'], default: 'automatic' },
    scheduledAt: { type: Date, required: true, index: true },
    status: {
      type: String,
      enum: ['pending', 'sent', 'skipped', 'failed', 'rescheduled'],
      default: 'pending',
    },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: null },
    sentAt: { type: Date, default: null },
  },
  { timestamps: true }
);
sendJobSchema.index({ status: 1, scheduledAt: 1 });
export const SendJob = mongoose.model('SendJob', sendJobSchema);

const settingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    outreach: {
      defaultDailyLimit: { type: Number, default: 3 },
      riskThresholdAbove: { type: Number, default: 5 },
    },
    scheduler: {
      cycleHours: { type: Number, default: 24 },
      lastCycleAt: { type: Date, default: null },
      lastTickAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);
export const Settings = mongoose.model('Settings', settingsSchema);

const schedulerStateSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'outreach' },
    currentCycleId: { type: String, default: null },
    lastPlannedDefaultDailyLimit: { type: Number, default: null },
    cycleStartedAt: { type: Date, default: null },
    lastTickAt: { type: Date, default: null },
    lockOwner: { type: String, default: null },
    lockExpiresAt: { type: Date, default: null },
    lastBootAt: { type: Date, default: null },
    lastShutdownAt: { type: Date, default: null },
    outreachEnabled: { type: Boolean, default: false },
    masterSchedulerEnabled: { type: Boolean, default: false },
    // Distinguishes an automatic pause (all accounts restricted, resumes by
    // itself when one recovers) from a manual stop (stays stopped).
    outreachAutoPaused: { type: Boolean, default: false },
    autoPausedAt: { type: Date, default: null },
    autoPausedReason: { type: String, default: null },
  },
  { timestamps: true }
);
export const SchedulerState = mongoose.model('SchedulerState', schedulerStateSchema);

const proxySchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    host: { type: String, required: true },
    port: { type: Number, required: true },
    username: { type: String, default: null },
    password: { type: String, default: null },
    country: { type: String, default: null },
    source: { type: String, enum: ['file', 'manual', 'api'], default: 'manual' },
    active: { type: Boolean, default: true },
    // Liveness tracking. `failStreak` counts consecutive failed probes so a
    // single network blip never condemns a healthy proxy.
    health: {
      status: { type: String, enum: ['unknown', 'good', 'bad'], default: 'unknown' },
      failStreak: { type: Number, default: 0 },
      lastCheckedAt: { type: Date, default: null },
      lastOkAt: { type: Date, default: null },
      lastError: { type: String, default: null },
      lastLatencyMs: { type: Number, default: null },
      exitIp: { type: String, default: null },
      badSince: { type: Date, default: null },
    },
  },
  { timestamps: true }
);
proxySchema.index({ active: 1, country: 1 });
proxySchema.index({ 'health.status': 1 });
export const Proxy = mongoose.model('Proxy', proxySchema);

export const DB_NAME = process.env.MONGODB_DB_NAME || 'affiwise_outreach_bot';

export async function connectDB() {
  mongoose.set('runValidators', true);
  const serverSelectionTimeoutMS = Math.max(5_000, Number(process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS || 20_000));
  const connectTimeoutMS = Math.max(5_000, Number(process.env.MONGO_CONNECT_TIMEOUT_MS || 20_000));
  const socketTimeoutMS = Math.max(5_000, Number(process.env.MONGO_SOCKET_TIMEOUT_MS || 120_000));
  const heartbeatFrequencyMS = Math.max(5_000, Number(process.env.MONGO_HEARTBEAT_FREQUENCY_MS || 10_000));
  console.log('[DB] connecting');
  await mongoose.connect(process.env.MONGODB_URI, {
    dbName: DB_NAME,
    serverSelectionTimeoutMS,
    connectTimeoutMS,
    socketTimeoutMS,
    heartbeatFrequencyMS,
  });
  console.log('[DB] connected');
  return mongoose.connection;
}
