const fs = require('fs');
const path = require('path');
const { Telegraf, Markup } = require('telegraf');
const { HttpsProxyAgent } = require('https-proxy-agent');

// ==========================================
// 1. تنظیمات دستی و اتصال شبکه
// ==========================================
const BOT_TOKEN = '9283303483:AAEPtqb0mYLlRgktW9TgDnbETFHtjHePFmg';

// اگر با پراکسی هات‌اسپات اجرا می‌کنید:
const MANUAL_PROXY_URL = 'http://192.168.43.1:8080';
// اگر روی سرور بدون پراکسی اجرا می‌کنید، خط بالا را کامنت کنید و خط زیر را باز کنید:
// const MANUAL_PROXY_URL = '';

const LOCAL_CONFIGS_DIR = path.join(__dirname, 'configs');
const PAGE_SIZE = 10;

const OFFLINE_ESSENTIAL_BUTTON_TEXT = '📌 کانفیگ ضروری برای آفلاین';
const REFRESH_BUTTON_TEXT = '🔄 به‌روزرسانی لیست';

const BUTTON_TO_CATEGORY = {
  '🌐 VLESS': 'VLESS',
  '⚡ VMESS': 'VMESS',
  '🛡️ TROJAN': 'TROJAN',
  '🔐 SHADOWSOCKS': 'SHADOWSOCKS',
  '🚀 HYSTERIA': 'HYSTERIA',
  '🌀 TUIC': 'TUIC',
  '📡 MTPROTO': 'MTPROTO',
  '🔢 IP:PORT': 'IP_PORT',
  '🌍 IPv6': 'IPV6',
  '🔒 WS+TLS': 'WS_TLS',
  '📦 سایر موارد': 'OTHER',
};

const botOptions = MANUAL_PROXY_URL
  ? { telegram: { agent: new HttpsProxyAgent(MANUAL_PROXY_URL) } }
  : {};

const bot = new Telegraf(BOT_TOKEN, botOptions);

bot.catch((err, ctx) => {
  console.error(`خطا در پردازش آپدیت (${ctx.updateType}):`, err.message);
});

// ==========================================
// 2. کنترل پیام و محدودیت نرخ (Rate Limit)
// ==========================================
const botStartTime = Math.floor(Date.now() / 1000);
const lastActionAt = new Map();
const COOLDOWN_MS = 3000;

function canHandleUpdate(ctx) {
  const userId = ctx.from?.id;
  if (!userId) return false;

  const eventDate =
    ctx.message?.date ??
    ctx.callbackQuery?.message?.date ??
    Math.floor(Date.now() / 1000);

  if (eventDate < botStartTime) {
    return false;
  }

  const now = Date.now();
  const prev = lastActionAt.get(userId) || 0;
  if (now - prev < COOLDOWN_MS) {
    return false;
  }

  lastActionAt.set(userId, now);
  return true;
}

// ==========================================
// 3. خواندن و دسته‌بندی فقط از فایل‌های لوکال (configs/)
// ==========================================
function tryDecodeBase64Text(rawText) {
  const cleaned = rawText.replace(/\s+/g, '');
  if (cleaned.length < 24 || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
    return rawText;
  }
  try {
    const decoded = Buffer.from(cleaned, 'base64').toString('utf8');
    if (decoded.includes('://')) {
      return decoded;
    }
  } catch (_) {}
  return rawText;
}

function classifyItem(line) {
  const item = line.trim();
  if (!item || item.startsWith('#')) return null;

  const lower = item.toLowerCase();
  if (lower.startsWith('vless://')) return 'VLESS';
  if (lower.startsWith('vmess://')) return 'VMESS';
  if (lower.startsWith('trojan://')) return 'TROJAN';
  if (lower.startsWith('ss://') || lower.startsWith('ssr://')) return 'SHADOWSOCKS';
  if (
    lower.startsWith('hysteria2://') ||
    lower.startsWith('hy2://') ||
    lower.startsWith('hysteria://')
  ) {
    return 'HYSTERIA';
  }
  if (lower.startsWith('tuic://')) return 'TUIC';
  if (lower.startsWith('wireguard://')) return 'WIREGUARD';
  if (lower.includes('t.me/proxy') || lower.includes('tg://proxy')) return 'MTPROTO';
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(item)) return 'IP_PORT';

  return 'OTHER';
}

function readLocalConfigTexts() {
  const texts = [];
  try {
    if (!fs.existsSync(LOCAL_CONFIGS_DIR)) {
      fs.mkdirSync(LOCAL_CONFIGS_DIR, { recursive: true });
      return texts;
    }

    const entries = fs.readdirSync(LOCAL_CONFIGS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!entry.name.toLowerCase().endsWith('.txt')) continue;

      const fullPath = path.join(LOCAL_CONFIGS_DIR, entry.name);
      const content = fs.readFileSync(fullPath, 'utf8');
      if (content && content.trim().length > 0) {
        texts.push({ source: entry.name, text: content });
      }
    }
  } catch (err) {
    console.error('خطا در خواندن فایل‌های محلی:', err.message);
  }
  return texts;
}

function loadAllLocalConfigs() {
  const localItems = readLocalConfigTexts();
  const grouped = {
    ALL_LOCAL: [],
    VLESS: [],
    VMESS: [],
    TROJAN: [],
    SHADOWSOCKS: [],
    HYSTERIA: [],
    TUIC: [],
    WIREGUARD: [],
    MTPROTO: [],
    IP_PORT: [],
    OTHER: [],
    IPV6: [],
    WS_TLS: [],
  };

  const seen = new Set();

  for (const entry of localItems) {
    const decoded = tryDecodeBase64Text(entry.text);
    const lines = decoded.split(/\r?\n/);

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || seen.has(line)) continue;
      seen.add(line);

      grouped.ALL_LOCAL.push(line);

      const category = classifyItem(line);
      if (category && grouped[category]) {
        grouped[category].push(line);
      }

      if (/\[[0-9a-fA-F:]+\]/.test(line)) {
        grouped.IPV6.push(line);
      }
      if (/[?&]type=ws\b/i.test(line) && /[?&]security=tls\b/i.test(line)) {
        grouped.WS_TLS.push(line);
      }
    }
  }

  return grouped;
}

// ==========================================
// 4. قالب‌بندی و ارسال صفحه‌بندی‌شده (۱۰ تایی)
// ==========================================
function getMainKeyboard() {
  return Markup.keyboard([
    [OFFLINE_ESSENTIAL_BUTTON_TEXT],
    ['🌐 VLESS', '⚡ VMESS'],
    ['🛡️ TROJAN', '🔐 SHADOWSOCKS'],
    ['🚀 HYSTERIA', '🌀 TUIC'],
    ['📡 MTPROTO', '🔢 IP:PORT'],
    ['🌍 IPv6', '🔒 WS+TLS'],
    ['📦 سایر موارد'],
    [REFRESH_BUTTON_TEXT],
  ]).resize();
}

function compactConfig(uri) {
  let clean = uri.trim();
  const hashIdx = clean.indexOf('#');
  if (hashIdx !== -1) {
    const base = clean.slice(0, hashIdx);
    const remark = clean.slice(hashIdx + 1, hashIdx + 25);
    clean = remark ? `${base}#${remark}` : base;
  }
  if (clean.length > 320) {
    clean = clean.slice(0, 320);
  }
  clean = clean.replace(/"/g, "'");
  return `"${clean}"`;
}

async function sendConfigBatch(ctx, categoryKey, title, list, offset = 0) {
  if (!list || list.length === 0) {
    await ctx.reply(`در بخش «${title}» کانفیگی در پوشه configs پیدا نشد.`, getMainKeyboard());
    return;
  }

  if (offset >= list.length) {
    await ctx.reply(`کانفیگ بیشتری در بخش «${title}» باقی نمانده است.`, getMainKeyboard());
    return;
  }

  const slice = list.slice(offset, offset + PAGE_SIZE);
  const nextOffset = offset + slice.length;
  const formattedLines = slice
    .map((item, idx) => `${offset + idx + 1}. ${compactConfig(item)}`)
    .join('\n\n');
  const header = `📂 ${title} (${offset + 1} تا ${nextOffset} از ${list.length})\n\n`;
  const body = `${header}${formattedLines}`;

  const hasMore = nextOffset < list.length;
  const inlineExtra = hasMore
    ? Markup.inlineKeyboard([
        [Markup.button.callback('➡️ ۱۰ تای بعدی', `next_${categoryKey}_${nextOffset}`)],
      ])
    : undefined;

  if (body.length <= 4000) {
    if (inlineExtra) {
      await ctx.reply(body, inlineExtra);
    } else {
      await ctx.reply(body, getMainKeyboard());
    }
  } else {
    const half = Math.ceil(slice.length / 2);
    const part1 = slice
      .slice(0, half)
      .map((item, idx) => `${offset + idx + 1}. ${compactConfig(item)}`)
      .join('\n\n');
    const part2 = slice
      .slice(half)
      .map((item, idx) => `${offset + half + idx + 1}. ${compactConfig(item)}`)
      .join('\n\n');

    await ctx.reply(`${header}${part1}`);
    if (inlineExtra) {
      await ctx.reply(part2, inlineExtra);
    } else {
      await ctx.reply(part2, getMainKeyboard());
    }
  }
}

// ==========================================
// 5. هندلرهای ربات و اجرای دائمی
// ==========================================
bot.start(async (ctx) => {
  if (!canHandleUpdate(ctx)) return;

  await ctx.reply(
    'سلام! 👋 یکی از دکمه‌های پایین چت را برای دریافت کانفیگ‌های لوکال انتخاب کنید:',
    getMainKeyboard()
  );
});

bot.on('text', async (ctx) => {
  const text = ctx.message.text?.trim();
  if (!text || text.startsWith('/')) return;

  if (text === OFFLINE_ESSENTIAL_BUTTON_TEXT) {
    if (!canHandleUpdate(ctx)) return;

    const grouped = loadAllLocalConfigs();
    await sendConfigBatch(
      ctx,
      'ALL_LOCAL',
      'کانفیگ ضروری برای آفلاین',
      grouped.ALL_LOCAL,
      0
    );
    return;
  }

  if (text === REFRESH_BUTTON_TEXT) {
    if (!canHandleUpdate(ctx)) return;

    const grouped = loadAllLocalConfigs();
    await ctx.reply(
      `✅ فایل‌های لوکال دوباره خوانده شدند. مجموع کانفیگ‌های یکتا: ${grouped.ALL_LOCAL.length}`,
      getMainKeyboard()
    );
    return;
  }

  const category = BUTTON_TO_CATEGORY[text];
  if (!category) return;

  if (!canHandleUpdate(ctx)) return;

  const grouped = loadAllLocalConfigs();
  const list = grouped[category] || [];
  await sendConfigBatch(ctx, category, category, list, 0);
});

bot.action(/^next_([A-Z0-9_]+)_(\d+)$/, async (ctx) => {
  if (!canHandleUpdate(ctx)) {
    await ctx.answerCbQuery('لطفاً چند ثانیه صبر کنید...').catch(() => {});
    return;
  }

  const categoryKey = ctx.match[1];
  const nextOffset = Number(ctx.match[2]) || 0;

  await ctx.answerCbQuery('در حال ارسال ۱۰ تای بعدی...');

  const grouped = loadAllLocalConfigs();
  const list = grouped[categoryKey] || [];
  const title =
    categoryKey === 'ALL_LOCAL' ? 'کانفیگ ضروری برای آفلاین' : categoryKey;

  await sendConfigBatch(ctx, categoryKey, title, list, nextOffset);
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function launchWithRetry(retries = 5, delayMs = 3000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await bot.launch();
      console.log('ربات با موفقیت فعال شد (حالت کاملاً لوکال)...');
      return;
    } catch (err) {
      console.error(`تلاش ${attempt} از ${retries} ناموفق بود:`, err.message);
      if (attempt < retries) {
        console.log(`تلاش مجدد تا ${delayMs / 1000} ثانیه دیگر...`);
        await sleep(delayMs);
      } else {
        console.error('تمامی تلاش‌ها برای اتصال به تلگرام ناموفق بود.');
      }
    }
  }
}

launchWithRetry();

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));