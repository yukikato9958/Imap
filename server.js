const express = require('express');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const tls = require('tls');
const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const { simpleParser } = require('mailparser');
const { deriveMxCandidates, parseDomainInput, normalizeMxRecords, formatMxRecords } = require('./lib/mx-detect');

const app = express();
const PORT = process.env.PORT || 3000;

/* 16mb: lampiran lokal maks 10 MB terkirim sebagai base64 (+-13,4 MB). */
app.use(express.json({ limit: '16mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const SESSION_SECRET = process.env.SESSION_SECRET;

if (!SESSION_SECRET) {
    throw new Error(
        'SESSION_SECRET belum diatur. Tambahkan SESSION_SECRET di environment variables.'
    );
}

const SESSION_KEY = crypto
    .createHash('sha256')
    .update(SESSION_SECRET)
    .digest();

const SESSION_DURATION = 7 * 24 * 60 * 60 * 1000;

const tlsOptions = {
    rejectUnauthorized: true,
    minDHSize: 512,
    ciphers: 'DEFAULT@SECLEVEL=0'
};

/* Verifikasi sertifikat tetap ketat secara default. Bila server email
   terdeteksi sertifikatnya bermasalah (expired/self-signed/nama beda,
   misalnya gplaystm.com), koneksi dicoba lagi otomatis tanpa verifikasi
   sertifikat untuk akun itu saja (allowInsecureTls di sesi login), atau
   bila penggunanya mencentang opsi manualnya. Koneksi tetap terenkripsi
   TLS, hanya identitas servernya tidak diverifikasi. */
const BAD_CERT_REGEX = /certificate has expired|self[- ]signed certificate|unable to verify the first certificate|does not match certificate's altnames/i;

function isBadCertError(err) {
    return BAD_CERT_REGEX.test(err?.message || '');
}

function tlsOptionsFor(config, servername) {
    return {
        ...tlsOptions,
        rejectUnauthorized: config?.allowInsecureTls !== true,
        ...(servername ? { servername } : {})
    };
}

// ========================================
// CACHE (INBOX + SEARCH + MESSAGE)
// ========================================

const INBOX_CACHE = new Map();
const INBOX_CACHE_TTL = 30 * 1000;
const INBOX_CACHE_MAX = 60;

const MESSAGE_CACHE = new Map();
const MESSAGE_CACHE_TTL = 300000;
const MESSAGE_CACHE_MAX = 100;

const SEARCH_CACHE = new Map();
const SEARCH_CACHE_TTL = 90 * 1000;
const SEARCH_CACHE_MAX = 30;

function getCacheEntry(map, key) {
    const item = map.get(key);
    if (!item) return null;
    if (Date.now() > item.expiresAt) {
        map.delete(key);
        return null;
    }
    map.delete(key);
    map.set(key, item);
    return item.data;
}

function setCacheEntry(map, maxSize, ttl, key, data) {
    map.delete(key);
    while (map.size >= maxSize) {
        map.delete(map.keys().next().value);
    }
    map.set(key, {
        data,
        expiresAt: Date.now() + ttl
    });
}

function getCachedInbox(key) {
    return getCacheEntry(INBOX_CACHE, key);
}

function setCachedInbox(key, data) {
    setCacheEntry(INBOX_CACHE, INBOX_CACHE_MAX, INBOX_CACHE_TTL, key, data);
}

function clearInboxCacheForAccount(config, folder) {
    const prefix = `${config.username}:${config.host}:`;
    for (const key of INBOX_CACHE.keys()) {
        if (key.startsWith(prefix) && (!folder || key.includes(`:${folder}:`))) {
            INBOX_CACHE.delete(key);
        }
    }
}

function getCachedSearch(key) {
    return getCacheEntry(SEARCH_CACHE, key);
}

function setCachedSearch(key, data) {
    setCacheEntry(SEARCH_CACHE, SEARCH_CACHE_MAX, SEARCH_CACHE_TTL, key, data);
}

function getCachedMessage(key) {
    return getCacheEntry(MESSAGE_CACHE, key);
}

function setCachedMessage(key, data) {
    setCacheEntry(MESSAGE_CACHE, MESSAGE_CACHE_MAX, MESSAGE_CACHE_TTL, key, data);
}

// ========================================
// ENCRYPTED SESSION
// ========================================

function createSessionToken(config) {
    const iv = crypto.randomBytes(12);

    const payload = {
        config,
        expiresAt: Date.now() + SESSION_DURATION
    };

    const cipher = crypto.createCipheriv(
        'aes-256-gcm',
        SESSION_KEY,
        iv
    );

    const encrypted = Buffer.concat([
        cipher.update(JSON.stringify(payload), 'utf8'),
        cipher.final()
    ]);

    return [
        'v1',
        iv.toString('hex'),
        cipher.getAuthTag().toString('hex'),
        encrypted.toString('hex')
    ].join('.');
}

function readSessionToken(token) {
    if (!token || typeof token !== 'string') return null;

    try {
        const parts = token.split('.');

        if (parts.length !== 4 || parts[0] !== 'v1') {
            return null;
        }

        const iv = Buffer.from(parts[1], 'hex');
        const tag = Buffer.from(parts[2], 'hex');
        const encrypted = Buffer.from(parts[3], 'hex');

        if (iv.length !== 12 || tag.length !== 16 || !encrypted.length) {
            return null;
        }

        const decipher = crypto.createDecipheriv(
            'aes-256-gcm',
            SESSION_KEY,
            iv
        );

        decipher.setAuthTag(tag);

        const decrypted = Buffer.concat([
            decipher.update(encrypted),
            decipher.final()
        ]);

        const payload = JSON.parse(decrypted.toString('utf8'));

        if (Date.now() > payload.expiresAt) return null;

        const config = payload.config;

        if (!config || !config.host || !config.username || !config.password) {
            return null;
        }

        return config;
    } catch {
        return null;
    }
}

// ========================================
// SESSION HELPER
// ========================================

function getSession(req) {
    const authorization = req.headers.authorization || '';

    const bearer = authorization.startsWith('Bearer ')
        ? authorization.slice(7)
        : null;

    const token =
        req.headers['x-session-id'] ||
        bearer ||
        req.body?.sessionId ||
        req.query?.sessionId;

    return readSessionToken(token);
}

// ========================================
// IMAP CONNECTION POOL
// ========================================

const IMAP_POOL = new Map();

const IMAP_IDLE_TIMEOUT = 5 * 60 * 1000;
const IMAP_POOL_MAX = 20;

function createImapClient(config) {
    const client = new ImapFlow({
        host: config.host,
        port: Number(config.port || 993),
        secure: config.secure !== false,
        auth: {
            user: config.username,
            pass: config.password
        },
        logger: false,
        connectionTimeout: 30000,
        greetingTimeout: 20000,
        socketTimeout: 60000,
        tls: tlsOptionsFor(config, config.tlsServername)
    });

    client.on('error', err => {
        console.error('IMAP:', err.message);
    });

    return client;
}

function getImapPoolKey(config) {
    return crypto.createHash('sha256')
        .update(JSON.stringify({
            host: config.host,
            port: config.port,
            secure: config.secure,
            allowInsecureTls: config.allowInsecureTls === true,
            username: config.username,
            password: config.password
        }))
        .digest('hex');
}

function removeImapConnection(key, entry) {
    if (IMAP_POOL.get(key) === entry) {
        IMAP_POOL.delete(key);
    }
}

async function closeImapConnection(entry) {
    if (!entry || entry.closed || entry.closing) return;

    entry.closing = true;

    try {
        await entry.client.logout();
    } catch {
        try {
            entry.client.close();
        } catch {}
    } finally {
        entry.closed = true;
        entry.closing = false;
    }
}

async function withImapOnce(config, callback) {
    const key = getImapPoolKey(config);

    let entry = IMAP_POOL.get(key);

    if (!entry || entry.closed || entry.closing) {
        const client = createImapClient(config);

        entry = {
            client,
            active: 0,
            lastUsed: Date.now(),
            closed: false,
            closing: false,
            connectPromise: null
        };

        IMAP_POOL.set(key, entry);

        client.on('close', () => {
            entry.closed = true;
            removeImapConnection(key, entry);
        });
    }

    entry.active++;
    entry.lastUsed = Date.now();

    try {
        if (!entry.connectPromise) {
            entry.connectPromise = entry.client.connect()
                .catch(err => {
                    entry.closed = true;
                    removeImapConnection(key, entry);

                    try {
                        entry.client.close();
                    } catch {}

                    throw err;
                });
        }

        await entry.connectPromise;

        if (entry.closed || entry.closing) {
            throw new Error('IMAP connection closed');
        }

        return await callback(entry.client);

    } finally {
        entry.active = Math.max(0, entry.active - 1);
        entry.lastUsed = Date.now();
    }
}

/* Sesi lama bisa tidak membawa tlsServername, jadi operasi IMAP yang
   gagal karena nama sertifikat beda dicoba lagi sekali dengan SNI nama
   sertifikatnya. Bila sertifikatnya memang bermasalah (expired,
   self-signed, atau nama tetap beda), dicoba lagi otomatis tanpa
   verifikasi sertifikat untuk akun ini, supaya semua email seperti
   kasus gplaystm.com tetap bisa masuk. */
async function withImap(config, callback) {
    try {
        return await withImapOnce(config, callback);
    } catch (err) {
        const dnsMatches = /does not match certificate's altnames/i.test(err.message)
            ? [...err.message.matchAll(/DNS:([a-z0-9.-]+)/gi)]
                .map(m => m[1])
                .filter(h => !h.startsWith('*.') && isValidHostname(h))
            : [];
        if (dnsMatches.length && config.tlsServername !== dnsMatches[0]) {
            config.tlsServername = dnsMatches[0];
            try {
                return await withImapOnce(config, callback);
            } catch (retryErr) {
                if (!isBadCertError(retryErr) || config.allowInsecureTls) throw retryErr;
                config.allowInsecureTls = true;
                return withImapOnce(config, callback);
            }
        }
        if (!isBadCertError(err) || config.allowInsecureTls) throw err;
        config.allowInsecureTls = true;
        return withImapOnce(config, callback);
    }
}

const imapCleanupTimer = setInterval(() => {
    const now = Date.now();

    for (const [key, entry] of IMAP_POOL) {
        if (
            entry.active === 0 &&
            !entry.closing &&
            now - entry.lastUsed > IMAP_IDLE_TIMEOUT
        ) {
            removeImapConnection(key, entry);
            closeImapConnection(entry);
        }
    }

    if (IMAP_POOL.size > IMAP_POOL_MAX) {
        const idleEntries = [...IMAP_POOL.entries()]
            .filter(([, entry]) =>
                entry.active === 0 && !entry.closing
            )
            .sort((a, b) => a[1].lastUsed - b[1].lastUsed);

        while (
            IMAP_POOL.size > IMAP_POOL_MAX &&
            idleEntries.length
        ) {
            const [key, entry] = idleEntries.shift();

            removeImapConnection(key, entry);
            closeImapConnection(entry);
        }
    }
}, 60000);

if (imapCleanupTimer.unref) {
    imapCleanupTimer.unref();
}

// ========================================
// HELPERS
// ========================================

function addressList(list = []) {
    return list.map(x => {
        if (x.name && x.address) {
            return `${x.name} <${x.address}>`;
        }

        return x.address || x.name || '';
    }).filter(Boolean).join(', ');
}

function hasAttachmentsInStructure(node) {
    if (!node) return false;
    if (node.disposition && String(node.disposition).toLowerCase() === 'attachment') return true;
    if (node.dispositionParameters && node.dispositionParameters.filename) return true;
    if (Array.isArray(node.childNodes)) {
        return node.childNodes.some(child => hasAttachmentsInStructure(child));
    }
    return false;
}

function formatMessage(message, folder) {
    const envelope = message.envelope || {};
    const flags = Array.from(message.flags || []);

    return {
        uid: message.uid,
        folder,
        from: addressList(envelope.from),
        to: addressList(envelope.to),
        subject: envelope.subject || '(No subject)',
        date: message.internalDate || envelope.date || null,
        flags,
        flagged: flags.includes('\\Flagged'),
        hasAttachments: hasAttachmentsInStructure(message.bodyStructure)
    };
}

function isSelectable(mailbox) {
    return !Array.from(mailbox.flags || []).some(
        flag => String(flag).toLowerCase() === '\\noselect'
    );
}

function sendError(res, err, operation) {
    console.error(operation + ':', err.message, err.code || '', err.responseText || '', err.response || '', err.executedCommand || '');

    const message = err.message || 'Kesalahan tidak diketahui';
    const timeout = /timeout|timed out|ETIMEDOUT/i.test(message);

    res.status(timeout ? 504 : 500).json({
        error: timeout ? 'Koneksi ke server email kehabisan waktu' : operation + ' gagal',
        details: { message }
    });
}

function clearMessageCache(config, folder, uids) {
    for (const uid of uids) {
        const key = [
            config.username,
            config.host,
            folder,
            uid
        ].join(':');

        MESSAGE_CACHE.delete(key);
    }
}

function normalizeFolder(value) {
    return String(value || 'INBOX').trim();
}

// ========================================
// LAMPIRAN
// ========================================

const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_TOTAL_BYTES = 10 * 1024 * 1024;

function sanitizeFilename(value, fallback = 'lampiran') {
    const base = String(value || '')
        .split(/[\\/]/)
        .pop()
        .replace(/[\u0000-\u001f\u007f"]/g, '')
        .trim()
        .slice(0, 180);
    return base || fallback;
}

function sanitizeContentType(value) {
    const type = String(value || '').trim().toLowerCase();
    return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type)
        ? type
        : 'application/octet-stream';
}

/* Lampiran asli email: bagian berdisposisi attachment, atau berkas
   bernama yang bukan gambar inline terkait (related/cid). Indeks di
   daftar inilah yang dipakai klien untuk unduh dan teruskan. */
function realAttachments(parsed) {
    const list = Array.isArray(parsed?.attachments) ? parsed.attachments : [];
    return list.filter(att => {
        const disposition = String(att.contentDisposition || '').toLowerCase();
        if (disposition === 'attachment') return true;
        return Boolean(att.filename) && !att.related;
    });
}

function attachmentMetadata(parsed) {
    return realAttachments(parsed).map((att, index) => ({
        index,
        filename: sanitizeFilename(att.filename, `lampiran-${index + 1}`),
        contentType: sanitizeContentType(att.contentType),
        size: Number(att.size) || (att.content ? att.content.length : 0)
    }));
}

async function fetchParsedMessage(client, folder, uid) {
    const lock = await client.getMailboxLock(folder);
    try {
        const message = await client.fetchOne(uid, { source: true }, { uid: true });
        if (!message || !message.source) {
            const err = new Error('Email tidak ditemukan');
            err.statusCode = 404;
            throw err;
        }
        return await simpleParser(message.source, {
            skipHtmlToText: true,
            skipTextToHtml: true,
            skipImageLinks: true
        });
    } finally {
        lock.release();
    }
}

function attachmentError(message) {
    const err = new Error(message);
    err.statusCode = 400;
    return err;
}

/* Validasi lampiran dari klien dan siapkan untuk nodemailer.
   Isi file tidak pernah dicatat ke log. */
async function prepareSendAttachments(config, body) {
    const local = Array.isArray(body?.attachments) ? body.attachments : [];
    const forwarded = Array.isArray(body?.forwardedAttachments)
        ? body.forwardedAttachments
        : [];

    if (local.length + forwarded.length > MAX_ATTACHMENTS) {
        throw attachmentError(
            `Lampiran maksimal ${MAX_ATTACHMENTS} file. Kurangi dulu sebelum mengirim.`
        );
    }

    const prepared = [];
    let totalBytes = 0;
    const add = item => {
        totalBytes += item.content.length;
        if (totalBytes > MAX_ATTACHMENT_TOTAL_BYTES) {
            throw attachmentError(
                'Total lampiran melebihi 10 MB. Kurangi dulu sebelum mengirim.'
            );
        }
        prepared.push(item);
    };

    for (const item of local) {
        const base64 = String(item?.contentBase64 || '').replace(/\s+/g, '');
        if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1) {
            throw attachmentError('Isi lampiran tidak valid. Lampirkan ulang file tersebut.');
        }
        const content = Buffer.from(base64, 'base64');
        if (!content.length) {
            throw attachmentError('Lampiran kosong tidak bisa dikirim.');
        }
        add({
            filename: sanitizeFilename(item?.filename),
            contentType: sanitizeContentType(item?.contentType),
            content
        });
    }

    if (forwarded.length) {
        const groups = new Map();
        for (const ref of forwarded) {
            const uid = Number(ref?.uid);
            const index = Number(ref?.index);
            const folder = normalizeFolder(ref?.folder);
            if (!Number.isSafeInteger(uid) || uid < 1 ||
                !Number.isSafeInteger(index) || index < 0) {
                throw attachmentError('Referensi lampiran terusan tidak valid.');
            }
            const key = `${folder}::${uid}`;
            if (!groups.has(key)) groups.set(key, { folder, uid, indexes: [] });
            groups.get(key).indexes.push(index);
        }

        await withImap(config, async client => {
            for (const group of groups.values()) {
                const parsed = await fetchParsedMessage(client, group.folder, group.uid);
                const originals = realAttachments(parsed);
                for (const index of group.indexes) {
                    const att = originals[index];
                    if (!att || !att.content) {
                        throw attachmentError(
                            'Lampiran asli tidak ditemukan. Buka emailnya lagi lalu teruskan ulang.'
                        );
                    }
                    add({
                        filename: sanitizeFilename(att.filename, `lampiran-${index + 1}`),
                        contentType: sanitizeContentType(att.contentType),
                        content: att.content
                    });
                }
            }
        });
    }

    return prepared;
}

function getPagination(query) {
    const page = Math.max(
        1,
        Math.floor(Number(query.page) || 1)
    );

    const limit = Math.min(
        100,
        Math.max(1, Math.floor(Number(query.limit) || 50))
    );

    return { page, limit };
}

function paginateMessages(messages, page, limit) {
    const total = messages.length;
    const totalPages = Math.ceil(total / limit);
    const start = (page - 1) * limit;

    return {
        messages: messages.slice(start, start + limit),
        total,
        page,
        limit,
        totalPages,
        hasPrevious: page > 1,
        hasNext: page < totalPages
    };
}

// ========================================
// HEALTH
// ========================================

app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        app: 'Danke Mail',
        cache: MESSAGE_CACHE.size,
        inboxCache: INBOX_CACHE.size,
        searchCache: SEARCH_CACHE.size,
        imapConnections: IMAP_POOL.size
    });
});

app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        app: 'Danke Mail',
        cache: MESSAGE_CACHE.size,
        inboxCache: INBOX_CACHE.size,
        searchCache: SEARCH_CACHE.size,
        imapConnections: IMAP_POOL.size
    });
});

// ========================================
// PROVIDERS & IMAP/SMTP AUTO-DISCOVERY
// ========================================

const AUTODISCOVER_CACHE = new Map();
const AUTODISCOVER_CACHE_TTL = 15 * 60 * 1000;
const AUTODISCOVER_CACHE_MAX = 200;

const AUTODISCOVER_RATE = new Map();
const AUTODISCOVER_RATE_WINDOW = 60 * 1000;
const AUTODISCOVER_RATE_MAX = 30;

const MULTI_PART_TLDS = new Set([
    'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp', 'gr.jp', 'ed.jp', 'ad.jp',
    'co.uk', 'org.uk', 'ac.uk', 'me.uk',
    'com.au', 'net.au', 'org.au',
    'co.id', 'or.id', 'ac.id', 'go.id', 'web.id', 'my.id', 'sch.id',
    'com.br', 'com.cn', 'com.tw', 'com.hk', 'com.sg', 'com.my', 'com.mx', 'com.tr',
    'co.kr', 'co.nz', 'co.za', 'co.in', 'net.in', 'org.in'
]);

const MX_PROVIDER_RULES = [
    {
        pattern: /(^|\.)(google\.com|googlemail\.com)$/i,
        name: 'Google Workspace / Gmail',
        imap: { host: 'imap.gmail.com', port: 993, secure: true },
        smtp: { host: 'smtp.gmail.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(protection\.outlook\.com|eo\.outlook\.com|mail\.outlook\.com)$/i,
        name: 'Microsoft 365 / Outlook',
        imap: { host: 'outlook.office365.com', port: 993, secure: true },
        smtp: { host: 'smtp.office365.com', port: 587, secure: false }
    },
    {
        pattern: /(^|\.)zoho\.eu$/i,
        name: 'Zoho Mail EU',
        imap: { host: 'imap.zoho.eu', port: 993, secure: true },
        smtp: { host: 'smtp.zoho.eu', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)zoho\.in$/i,
        name: 'Zoho Mail IN',
        imap: { host: 'imap.zoho.in', port: 993, secure: true },
        smtp: { host: 'smtp.zoho.in', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)zoho\.jp$/i,
        name: 'Zoho Mail JP',
        imap: { host: 'imap.zoho.jp', port: 993, secure: true },
        smtp: { host: 'smtp.zoho.jp', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)zoho\.com\.au$/i,
        name: 'Zoho Mail AU',
        imap: { host: 'imap.zoho.com.au', port: 993, secure: true },
        smtp: { host: 'smtp.zoho.com.au', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(zoho\.com|zohomail\.com)$/i,
        name: 'Zoho Mail',
        imap: { host: 'imap.zoho.com', port: 993, secure: true },
        smtp: { host: 'smtp.zoho.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)icloud\.com$/i,
        name: 'iCloud Mail',
        imap: { host: 'imap.mail.me.com', port: 993, secure: true },
        smtp: { host: 'smtp.mail.me.com', port: 587, secure: false }
    },
    {
        pattern: /(^|\.)yahoodns\.net$/i,
        name: 'Yahoo Mail',
        imap: { host: 'imap.mail.yahoo.com', port: 993, secure: true },
        smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)messagingengine\.com$/i,
        name: 'Fastmail',
        imap: { host: 'imap.fastmail.com', port: 993, secure: true },
        smtp: { host: 'smtp.fastmail.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(yandex\.net|yandex\.ru)$/i,
        name: 'Yandex Mail',
        imap: { host: 'imap.yandex.com', port: 993, secure: true },
        smtp: { host: 'smtp.yandex.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)mail\.ru$/i,
        name: 'Mail.ru',
        imap: { host: 'imap.mail.ru', port: 993, secure: true },
        smtp: { host: 'smtp.mail.ru', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)migadu\.com$/i,
        name: 'Migadu',
        imap: { host: 'imap.migadu.com', port: 993, secure: true },
        smtp: { host: 'smtp.migadu.com', port: 465, secure: true }
    },
    {
        // Banyak TV kabel Jepang memakai MX bersama ZAQ
        // (mgw1/mgw2.mx.zaq.ne.jp). IMAP bersama mereka imap-f.zaq.ne.jp,
        // sedangkan SMTP berbeda per perusahaan kabel, jadi SMTP hanya
        // diisi untuk domain yang host-nya sudah terkonfirmasi; sisanya
        // dicari lewat kandidat turunan MX + probe.
        pattern: /(^|\.)mx\.zaq\.ne\.jp$/i,
        name: 'ZAQ Mail',
        resolve: (exchange, domain) => {
            if (domain === 'tcn-catv.ne.jp') {
                return {
                    providerName: 'Tokyo Cable Network (TCN) / ZAQ',
                    imap: { host: 'imap.tcn-catv.ne.jp', port: 993, secure: true },
                    smtp: { host: 'po1.tcn-catv.ne.jp', port: 465, secure: true }
                };
            }
            return {
                imap: { host: 'imap-f.zaq.ne.jp', port: 993, secure: true },
                smtp: null
            };
        }
    },
    {
        pattern: /(^|\.)mose-mail\.jp$/i,
        name: 'Mose-Mail',
        imap: { host: 'mbox.mose-mail.jp', port: 993, secure: true },
        smtp: { host: 'mbox.mose-mail.jp', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(cm\.dream\.jp|dream\.jp)$/i,
        name: 'Dream.jp / DTI',
        imap: { host: 'imap2.cm.dream.jp', port: 993, secure: true },
        smtp: { host: 'vsmtp2.cm.dream.jp', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)lolipop\.jp$/i,
        name: 'Lolipop Mail',
        imap: { host: 'imap.lolipop.jp', port: 993, secure: true },
        smtp: { host: 'smtp.lolipop.jp', port: 465, secure: true }
    },
    {
        pattern: /^[a-z0-9-]+\.sakura\.ne\.jp$/i,
        name: 'Sakura Internet',
        resolve: exchange => ({
            imap: { host: exchange, port: 993, secure: true },
            smtp: { host: exchange, port: 587, secure: false }
        })
    },
    {
        pattern: /^sv\d+\.xserver\.jp$/i,
        name: 'Xserver',
        resolve: exchange => ({
            imap: { host: exchange, port: 993, secure: true },
            smtp: { host: exchange, port: 465, secure: true }
        })
    },
    {
        pattern: /^[a-z0-9.-]+\.shared-server\.net$/i,
        name: 'CPI Shared Server',
        resolve: exchange => ({
            imap: { host: exchange, port: 993, secure: true },
            smtp: { host: exchange, port: 465, secure: true }
        })
    },
    {
        pattern: /(^|\.)biglobe\.ne\.jp$/i,
        name: 'BIGLOBE',
        imap: { host: 'mail.biglobe.ne.jp', port: 993, secure: true },
        smtp: { host: 'mail.biglobe.ne.jp', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)ocn\.ne\.jp$/i,
        name: 'OCN',
        imap: { host: 'imap.ocn.ne.jp', port: 993, secure: true },
        smtp: { host: 'smtp.ocn.ne.jp', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)so-net\.ne\.jp$/i,
        name: 'So-net',
        imap: { host: 'imap.so-net.ne.jp', port: 993, secure: true },
        smtp: { host: 'mail.so-net.ne.jp', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)nifty\.com$/i,
        name: '@nifty',
        imap: { host: 'imap.nifty.com', port: 993, secure: true },
        smtp: { host: 'smtp.nifty.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)plala\.or\.jp$/i,
        name: 'Plala',
        imap: { host: 'imap.plala.or.jp', port: 993, secure: true },
        smtp: { host: 'secure.plala.or.jp', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)eonet\.ne\.jp$/i,
        name: 'eo / eonet',
        imap: { host: 'imaps.eonet.ne.jp', port: 993, secure: true },
        smtp: { host: 'smtps.eonet.ne.jp', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)iijmio-mail\.jp$/i,
        name: 'IIJmio Safety Mail',
        imap: { host: 'imap.iijmio-mail.jp', port: 993, secure: true },
        smtp: { host: 'mbox.iijmio-mail.jp', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(kundenserver\.de|ionos\.de)$/i,
        name: 'IONOS / 1&1 DE',
        imap: { host: 'imap.ionos.de', port: 993, secure: true },
        smtp: { host: 'smtp.ionos.de', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(ionos\.com|perfora\.net)$/i,
        name: 'IONOS',
        imap: { host: 'imap.ionos.com', port: 993, secure: true },
        smtp: { host: 'smtp.ionos.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(strato\.de|rzone\.de)$/i,
        name: 'STRATO',
        imap: { host: 'imap.strato.de', port: 993, secure: true },
        smtp: { host: 'smtp.strato.de', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(t-online\.de|magenta\.de)$/i,
        name: 'T-Online / Telekom',
        imap: { host: 'secureimap.t-online.de', port: 993, secure: true },
        smtp: { host: 'securesmtp.t-online.de', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)hostinger\.com$/i,
        name: 'Hostinger Mail',
        imap: { host: 'imap.hostinger.com', port: 993, secure: true },
        smtp: { host: 'smtp.hostinger.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)titan\.email$/i,
        name: 'Titan Email',
        imap: { host: 'imap.titan.email', port: 993, secure: true },
        smtp: { host: 'smtp.titan.email', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)privateemail\.com$/i,
        name: 'Namecheap Private Email',
        imap: { host: 'mail.privateemail.com', port: 993, secure: true },
        smtp: { host: 'mail.privateemail.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)secureserver\.net$/i,
        name: 'GoDaddy Workspace',
        imap: { host: 'imap.secureserver.net', port: 993, secure: true },
        smtp: { host: 'smtpout.secureserver.net', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(ovh\.net|ovh\.ca)$/i,
        name: 'OVH Mail',
        imap: { host: 'ssl0.ovh.net', port: 993, secure: true },
        smtp: { host: 'ssl0.ovh.net', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)emailsrvr\.com$/i,
        name: 'Rackspace Email',
        imap: { host: 'secure.emailsrvr.com', port: 993, secure: true },
        smtp: { host: 'secure.emailsrvr.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)infomaniak\.ch$/i,
        name: 'Infomaniak',
        imap: { host: 'mail.infomaniak.com', port: 993, secure: true },
        smtp: { host: 'mail.infomaniak.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)posteo\.de$/i,
        name: 'Posteo',
        imap: { host: 'posteo.de', port: 993, secure: true },
        smtp: { host: 'posteo.de', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)mailbox\.org$/i,
        name: 'mailbox.org',
        imap: { host: 'imap.mailbox.org', port: 993, secure: true },
        smtp: { host: 'smtp.mailbox.org', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)gandi\.net$/i,
        name: 'Gandi Mail',
        imap: { host: 'mail.gandi.net', port: 993, secure: true },
        smtp: { host: 'mail.gandi.net', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(mxhichina\.com|alibaba-inc\.com)$/i,
        name: 'Alibaba / Aliyun Mail',
        imap: { host: 'imap.qiye.aliyun.com', port: 993, secure: true },
        smtp: { host: 'smtp.qiye.aliyun.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)qq\.com$/i,
        name: 'Tencent Exmail / QQ',
        imap: { host: 'imap.exmail.qq.com', port: 993, secure: true },
        smtp: { host: 'smtp.exmail.qq.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(163\.com|netease\.com)$/i,
        name: 'NetEase Mail',
        imap: { host: 'imap.qiye.163.com', port: 993, secure: true },
        smtp: { host: 'smtp.qiye.163.com', port: 465, secure: true }
    },
    {
        pattern: /(^|\.)(naver\.com|worksmobile\.com)$/i,
        name: 'Naver Mail',
        imap: { host: 'imap.naver.com', port: 993, secure: true },
        smtp: { host: 'smtp.naver.com', port: 465, secure: true }
    }
];

function isValidHostname(host) {
    if (!host || typeof host !== 'string') return false;
    const clean = host.trim().toLowerCase().replace(/\.$/, '');
    if (!clean || clean.length > 253) return false;
    if (net.isIP(clean) !== 0) return false;
    if (
        clean === 'localhost' ||
        clean.endsWith('.localhost') ||
        clean.endsWith('.local') ||
        clean.endsWith('.internal') ||
        clean.endsWith('.lan') ||
        clean.endsWith('.home.arpa')
    ) {
        return false;
    }
    return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(clean);
}

function getBaseDomain(domain) {
    const parts = domain.toLowerCase().split('.').filter(Boolean);
    if (parts.length <= 2) return domain.toLowerCase();
    const lastTwo = parts.slice(-2).join('.');
    if (MULTI_PART_TLDS.has(lastTwo)) {
        return parts.length >= 3 ? parts.slice(-3).join('.') : domain.toLowerCase();
    }
    return lastTwo;
}

function isPrivateIp(ip) {
    if (!ip || typeof ip !== 'string') return true;
    const normalized = ip.toLowerCase().trim();

    if (normalized.startsWith('::ffff:')) {
        return isPrivateIp(normalized.slice(7));
    }

    if (net.isIPv4(normalized)) {
        const parts = normalized.split('.').map(Number);
        if (parts.length !== 4 || parts.some(Number.isNaN)) return true;
        const [a, b] = parts;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        if (a >= 224) return true;
        return false;
    }

    if (net.isIPv6(normalized)) {
        if (normalized === '::' || normalized === '::1') return true;
        if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
        if (/^fe[89ab]/i.test(normalized)) return true;
        if (normalized.startsWith('ff')) return true;
        return false;
    }

    return true;
}

function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout')), ms);
        promise.then(
            val => {
                clearTimeout(timer);
                resolve(val);
            },
            err => {
                clearTimeout(timer);
                reject(err);
            }
        );
    });
}

async function resolvePublicHost(host) {
    const clean = String(host || '').trim().toLowerCase().replace(/\.$/, '');
    if (!isValidHostname(clean)) return false;

    try {
        const records = await withTimeout(dns.lookup(clean, { all: true }), 2500);
        if (!Array.isArray(records) || !records.length) return false;
        return records.every(r => !isPrivateIp(r.address));
    } catch {
        return false;
    }
}

async function lookupSrvForDomain(domain) {
    const queries = [
        { name: `_imaps._tcp.${domain}`, type: 'imap', secure: true, defaultPort: 993 },
        { name: `_imap._tcp.${domain}`, type: 'imap', secure: false, defaultPort: 143 },
        { name: `_submissions._tcp.${domain}`, type: 'smtp', secure: true, defaultPort: 465 },
        { name: `_submission._tcp.${domain}`, type: 'smtp', secure: false, defaultPort: 587 }
    ];

    const settled = await Promise.all(
        queries.map(async q => {
            try {
                const records = await withTimeout(dns.resolveSrv(q.name), 3000);
                const valid = (records || [])
                    .filter(r => r && r.name && r.name !== '.' && isValidHostname(r.name))
                    .sort((a, b) => (a.priority - b.priority) || (b.weight - a.weight));
                if (!valid.length) return null;
                const best = valid[0];
                /* SSRF guard: hanya port email standar yang diterima dari SRV. */
                const allowedPorts = q.type === 'imap' ? [993, 143] : [465, 587];
                const port = allowedPorts.includes(Number(best.port))
                    ? Number(best.port)
                    : q.defaultPort;
                return {
                    type: q.type,
                    host: best.name.toLowerCase().replace(/\.$/, ''),
                    port,
                    secure: q.secure
                };
            } catch {
                return null;
            }
        })
    );

    const imap = settled.find(x => x && x.type === 'imap' && x.secure) ||
        settled.find(x => x && x.type === 'imap') ||
        null;
    const smtp = settled.find(x => x && x.type === 'smtp' && x.secure) ||
        settled.find(x => x && x.type === 'smtp') ||
        null;

    if (!imap && !smtp) return null;
    return {
        imap: imap ? { host: imap.host, port: imap.port, secure: imap.secure } : null,
        smtp: smtp ? { host: smtp.host, port: smtp.port, secure: smtp.secure } : null
    };
}

function parseAutoconfigXml(xml, domain) {
    if (!xml || typeof xml !== 'string' || !xml.includes('<clientConfig')) {
        return null;
    }

    const extractTag = (block, tag) => {
        const match = block.match(new RegExp(`<${tag}[^>]*>([^<]+)<\\/${tag}>`, 'i'));
        return match ? match[1].trim() : '';
    };

    const parseServers = (tagName, serverType, defaultSecurePort, defaultPlainPort) => {
        const regex = new RegExp(
            `<${tagName}[^>]*type=["']${serverType}["'][^>]*>([\\s\\S]*?)<\\/${tagName}>`,
            'gi'
        );
        const list = [];
        let match;
        while ((match = regex.exec(xml)) !== null) {
            const block = match[1];
            const rawHost = extractTag(block, 'hostname')
                .replace(/%EMAILDOMAIN%/gi, domain)
                .toLowerCase()
                .replace(/\.$/, '');
            if (!isValidHostname(rawHost)) continue;

            const socketType = extractTag(block, 'socketType').toUpperCase();
            const secure = socketType === 'SSL';
            const rawPort = Number(extractTag(block, 'port'));
            /* SSRF guard: port dari autoconfig dibatasi port email standar. */
            const allowedPorts = [defaultSecurePort, defaultPlainPort];
            const port = allowedPorts.includes(rawPort)
                ? rawPort
                : (secure ? defaultSecurePort : defaultPlainPort);

            list.push({
                host: rawHost,
                port,
                secure,
                socketType: socketType || (secure ? 'SSL' : 'STARTTLS')
            });
        }

        list.sort((a, b) => {
            if (a.secure !== b.secure) return a.secure ? -1 : 1;
            const aStarttls = a.socketType === 'STARTTLS' ? 0 : 1;
            const bStarttls = b.socketType === 'STARTTLS' ? 0 : 1;
            return aStarttls - bStarttls;
        });

        return list;
    };

    const imaps = parseServers('incomingServer', 'imap', 993, 143);
    const smtps = parseServers('outgoingServer', 'smtp', 465, 587);

    if (!imaps.length && !smtps.length) return null;

    const providerName =
        extractTag(xml, 'displayShortName') ||
        extractTag(xml, 'displayName') ||
        '';

    return {
        providerName,
        imap: imaps[0] ? { host: imaps[0].host, port: imaps[0].port, secure: imaps[0].secure } : null,
        smtp: smtps[0] ? { host: smtps[0].host, port: smtps[0].port, secure: smtps[0].secure } : null,
        candidates: imaps.map(x => ({ host: x.host, port: x.port, secure: x.secure }))
    };
}

async function fetchAutoconfigXml(url, domain, checkPublicHost = false) {
    try {
        if (checkPublicHost) {
            const parsedUrl = new URL(url);
            const ok = await resolvePublicHost(parsedUrl.hostname);
            if (!ok) return null;
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3800);

        try {
            const response = await fetch(url, {
                method: 'GET',
                redirect: checkPublicHost ? 'manual' : 'follow',
                signal: controller.signal,
                headers: { 'User-Agent': 'DankeMail-Autodiscover/1.0' }
            });
            if (!response.ok) return null;
            const text = await response.text();
            return parseAutoconfigXml(text, domain);
        } finally {
            clearTimeout(timer);
        }
    } catch {
        return null;
    }
}

async function lookupAutoconfig(domain, baseDomain, email) {
    const encodedEmail = encodeURIComponent(email || `user@${domain}`);
    const domainUrls = [
        `https://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${encodedEmail}`,
        `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`
    ];
    const ispdbUrls = [
        `https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`
    ];
    if (baseDomain && baseDomain !== domain) {
        ispdbUrls.push(`https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(baseDomain)}`);
    }

    const [domainResults, ispdbResults] = await Promise.all([
        Promise.all(domainUrls.map(url => fetchAutoconfigXml(url, domain, true))),
        Promise.all(ispdbUrls.map(url => fetchAutoconfigXml(url, domain, false)))
    ]);

    const domainMatch = domainResults.find(r => r && r.imap);
    const ispdbMatch = ispdbResults.find(r => r && r.imap);
    const anySmtp =
        domainResults.find(r => r && r.smtp)?.smtp ||
        ispdbResults.find(r => r && r.smtp)?.smtp ||
        null;

    if (domainMatch) {
        return {
            ...domainMatch,
            smtp: domainMatch.smtp || anySmtp,
            source: 'autoconfig',
            sourceLabel: 'Domain Autoconfig'
        };
    }

    if (ispdbMatch) {
        return {
            ...ispdbMatch,
            smtp: ispdbMatch.smtp || anySmtp,
            source: 'ispdb',
            sourceLabel: 'Mozilla ISPDB'
        };
    }

    if (anySmtp) {
        return {
            providerName: '',
            imap: null,
            smtp: anySmtp,
            candidates: [],
            source: 'autoconfig',
            sourceLabel: 'Autoconfig'
        };
    }

    return null;
}

async function lookupMxRecords(domain, baseDomain) {
    const tryMx = async d => {
        try {
            const records = await withTimeout(dns.resolveMx(d), 3000);
            return normalizeMxRecords(
                (records || []).filter(r => r && isValidHostname(r.exchange))
            );
        } catch {
            return [];
        }
    };

    const primary = await tryMx(domain);
    if (primary.length) return { queriedDomain: domain, records: primary };
    if (baseDomain && baseDomain !== domain) {
        const base = await tryMx(baseDomain);
        if (base.length) return { queriedDomain: baseDomain, records: base };
    }
    return { queriedDomain: domain, records: [] };
}

async function lookupMx(domain, baseDomain) {
    const { records } = await lookupMxRecords(domain, baseDomain);
    return records.map(r => r.exchange);
}

function matchMxProvider(mxHosts, domain = '') {
    for (const exchange of mxHosts) {
        for (const rule of MX_PROVIDER_RULES) {
            if (rule.pattern.test(exchange)) {
                const resolved = rule.resolve ? rule.resolve(exchange, domain) : rule;
                return {
                    providerName: resolved.providerName || rule.name,
                    imap: resolved.imap ? { ...resolved.imap } : null,
                    smtp: resolved.smtp ? { ...resolved.smtp } : null,
                    mxHost: exchange
                };
            }
        }
    }
    return null;
}

function extractCertHostnames(cert, originalHost) {
    if (!cert || typeof cert !== 'object') return [];
    const orig = String(originalHost || '').trim().toLowerCase().replace(/\.$/, '');
    const exact = [];
    const wildcardDerived = [];

    const pushEntry = rawName => {
        const clean = String(rawName || '').trim().toLowerCase().replace(/\.$/, '');
        if (!clean) return;
        if (clean.startsWith('*.')) {
            const base = clean.slice(2);
            if (isValidHostname(base)) {
                wildcardDerived.push(base);
                wildcardDerived.push(`mail.${base}`);
            }
        } else if (isValidHostname(clean)) {
            exact.push(clean);
        }
    };

    if (typeof cert.subjectaltname === 'string') {
        for (const part of cert.subjectaltname.split(',')) {
            const trimmed = part.trim();
            if (/^DNS:/i.test(trimmed)) {
                pushEntry(trimmed.slice(4));
            }
        }
    }

    if (cert.subject && typeof cert.subject.CN === 'string') {
        pushEntry(cert.subject.CN);
    }

    const seen = new Set([orig]);
    const result = [];
    for (const h of [...exact, ...wildcardDerived]) {
        if (!h || seen.has(h)) continue;
        seen.add(h);
        result.push(h);
        if (result.length >= 4) break;
    }
    return result;
}

function probeBanner(host, port, secure, bannerRegex, timeoutMs, strictTls = false) {
    return new Promise(resolve => {
        let settled = false;
        let buffer = '';
        let socket;

        const finish = value => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (socket) {
                try {
                    socket.removeAllListeners();
                    socket.on('error', () => {});
                    socket.destroy();
                } catch {}
            }
            resolve(value);
        };

        const timer = setTimeout(() => finish(null), timeoutMs);

        try {
            socket = secure
                ? tls.connect({
                    host,
                    port,
                    servername: host,
                    rejectUnauthorized: Boolean(strictTls),
                    minDHSize: 512,
                    ciphers: 'DEFAULT@SECLEVEL=0'
                })
                : net.createConnection({ host, port });

            socket.setEncoding('utf8');

            socket.on('data', chunk => {
                buffer += chunk;
                const lineBreak = buffer.indexOf('\n');
                const line = (lineBreak >= 0 ? buffer.slice(0, lineBreak) : buffer).trim();
                if (bannerRegex.test(line)) {
                    let certHosts = [];
                    if (secure && !socket.authorized) {
                        try {
                            certHosts = extractCertHostnames(socket.getPeerCertificate(false), host);
                        } catch {}
                    }
                    finish({
                        host,
                        port,
                        secure,
                        tlsAuthorized: secure ? Boolean(socket.authorized) : null,
                        certHosts
                    });
                } else if (lineBreak >= 0 || buffer.length > 512) {
                    finish(null);
                }
            });

            socket.on('error', () => finish(null));
            socket.on('timeout', () => finish(null));
            socket.on('end', () => finish(null));
            socket.on('close', () => finish(null));
        } catch {
            finish(null);
        }
    });
}

async function resolveCertHostOverrides(probedItems, port, bannerRegex, timeoutMs = 4000) {
    const certMap = new Map();
    for (const item of probedItems || []) {
        if (!item || !item.secure || item.tlsAuthorized || !Array.isArray(item.certHosts)) continue;
        for (const certHost of item.certHosts) {
            if (!certMap.has(certHost)) {
                certMap.set(certHost, {
                    certHost,
                    idx: item.idx,
                    resolvedFrom: item.host,
                    kind: item.kind || 'dedicated'
                });
            }
        }
    }

    if (!certMap.size) return [];

    const entries = [...certMap.values()].slice(0, 6);
    const verified = await Promise.all(
        entries.map(async entry => {
            const ok = await resolvePublicHost(entry.certHost);
            if (!ok) return null;
            const res = await probeBanner(entry.certHost, port, true, bannerRegex, timeoutMs, true);
            if (!res || !res.tlsAuthorized) return null;
            return {
                host: res.host,
                port: res.port,
                secure: true,
                tlsAuthorized: true,
                resolvedFrom: entry.resolvedFrom,
                idx: entry.idx,
                kind: 'dedicated'
            };
        })
    );

    return verified.filter(Boolean);
}

function buildImapCandidates(domain, baseDomain, mxHosts) {
    const raw = [
        `imap.${domain}`,
        `imap-f.${domain}`,
        `imaps.${domain}`,
        `mail.${domain}`,
        `imap.mail.${domain}`,
        `secureimap.${domain}`,
        `mbox.${domain}`,
        domain
    ];

    if (baseDomain && baseDomain !== domain) {
        raw.push(
            `imap.${baseDomain}`,
            `imap-f.${baseDomain}`,
            `imaps.${baseDomain}`,
            `mail.${baseDomain}`,
            `imap.mail.${baseDomain}`,
            baseDomain
        );
    }

    // Kandidat turunan MX: pola di sekitar host MX, mis.
    // mgw1.mx.zaq.ne.jp -> imap-f.zaq.ne.jp, imap.mx.zaq.ne.jp.
    raw.push(...deriveMxCandidates(domain, baseDomain, mxHosts, 'imap'));

    const seen = new Set();
    const result = [];
    for (const host of raw) {
        const clean = String(host || '').trim().toLowerCase().replace(/\.$/, '');
        if (!clean || seen.has(clean) || !isValidHostname(clean)) continue;
        seen.add(clean);
        result.push(clean);
        if (result.length >= 24) break;
    }
    return result;
}

function buildSmtpCandidates(domain, baseDomain, detectedImapHost, mxHosts, preferImapHost = false) {
    const dedicated = [];
    const shared = [];

    if (detectedImapHost) {
        const cleanImap = detectedImapHost.toLowerCase().replace(/\.$/, '');
        if (preferImapHost) {
            dedicated.push(cleanImap);
        }
        if (/^secureimap\./i.test(cleanImap)) {
            dedicated.push(cleanImap.replace(/^secureimap\./i, 'securesmtp.'));
        } else if (/^imaps([0-9-]*)\./i.test(cleanImap)) {
            dedicated.push(cleanImap.replace(/^imaps([0-9-]*)\./i, 'smtps$1.'));
            dedicated.push(cleanImap.replace(/^imaps([0-9-]*)\./i, 'smtp$1.'));
            dedicated.push(cleanImap.replace(/^imaps([0-9-]*)\./i, 'smtpa.'));
            dedicated.push(cleanImap.replace(/^imaps([0-9-]*)\./i, 'vsmtp$1.'));
            shared.push(cleanImap.replace(/^imaps([0-9-]*)\./i, 'mail.'));
        } else if (/^imap([0-9-]*)\./i.test(cleanImap)) {
            if (/^imap-f\./i.test(cleanImap)) {
                dedicated.push(cleanImap.replace(/^imap-f\./i, 'po1.'));
                dedicated.push(cleanImap.replace(/^imap-f\./i, 'po.'));
            }
            dedicated.push(cleanImap.replace(/^imap([0-9-]*)\./i, 'smtp$1.'));
            dedicated.push(cleanImap.replace(/^imap([0-9-]*)\./i, 'smtps$1.'));
            dedicated.push(cleanImap.replace(/^imap([0-9-]*)\./i, 'smtpa.'));
            dedicated.push(cleanImap.replace(/^imap([0-9-]*)\./i, 'vsmtp$1.'));
            dedicated.push(cleanImap.replace(/^imap([0-9-]*)\./i, 'smtpout.'));
            shared.push(cleanImap.replace(/^imap([0-9-]*)\./i, 'mail.'));
        }
    }

    dedicated.push(
        `smtp.${domain}`,
        `po1.${domain}`,
        `po.${domain}`,
        `smtps.${domain}`,
        `smtpa.${domain}`,
        `vsmtp.${domain}`,
        `smtp.mail.${domain}`,
        `securesmtp.${domain}`,
        `smtpout.${domain}`
    );

    shared.push(`mail.${domain}`, `mbox.${domain}`);

    if (baseDomain && baseDomain !== domain) {
        dedicated.push(
            `smtp.${baseDomain}`,
            `smtps.${baseDomain}`,
            `smtpa.${baseDomain}`,
            `vsmtp.${baseDomain}`,
            `smtp.mail.${baseDomain}`,
            `securesmtp.${baseDomain}`
        );
        shared.push(`mail.${baseDomain}`, `mbox.${baseDomain}`);
    }

    // Kandidat turunan MX, mis. mgw1.mx.zaq.ne.jp ->
    // po1.<domain>, smtp.mx.zaq.ne.jp, smtpa.zaq.ne.jp.
    dedicated.push(...deriveMxCandidates(domain, baseDomain, mxHosts, 'smtp'));

    if (detectedImapHost) {
        shared.push(detectedImapHost);
    }
    shared.push(domain);
    if (baseDomain && baseDomain !== domain) {
        shared.push(baseDomain);
    }

    const seen = new Set();
    const result = [];
    const addList = (arr, kind) => {
        for (const host of arr) {
            const clean = String(host || '').trim().toLowerCase().replace(/\.$/, '');
            if (!clean || seen.has(clean) || !isValidHostname(clean)) continue;
            seen.add(clean);
            result.push({ host: clean, kind });
            if (result.length >= 24) break;
        }
    };

    addList(dedicated, 'dedicated');
    if (result.length < 24) addList(shared, 'shared');
    return result;
}

async function probeImapCandidates(domain, baseDomain, mxHosts) {
    const candidates = buildImapCandidates(domain, baseDomain, mxHosts);
    const dnsChecks = await Promise.all(
        candidates.map(async (host, idx) => ({
            host,
            idx,
            ok: await resolvePublicHost(host)
        }))
    );
    const validHosts = dnsChecks.filter(x => x.ok);
    if (!validHosts.length) return [];

    const imapBannerRegex = /^\*\s+(OK|PREAUTH)\b/i;

    const tlsResults = await Promise.all(
        validHosts.map(async item => {
            const res = await probeBanner(item.host, 993, true, imapBannerRegex, 4000);
            return res ? { ...res, idx: item.idx } : null;
        })
    );

    const validTls = tlsResults.filter(Boolean);
    if (validTls.length) {
        const certOverrides = await resolveCertHostOverrides(validTls, 993, imapBannerRegex, 4000);
        const combined = [...certOverrides, ...validTls];
        combined.sort((a, b) => {
            if (a.tlsAuthorized !== b.tlsAuthorized) return a.tlsAuthorized ? -1 : 1;
            return a.idx - b.idx;
        });

        const seen = new Set();
        const deduped = [];
        for (const item of combined) {
            const key = `${item.host}:${item.port}:${item.secure}`;
            if (seen.has(key)) continue;
            seen.add(key);
            deduped.push({
                host: item.host,
                port: item.port,
                secure: item.secure,
                tlsAuthorized: item.tlsAuthorized,
                resolvedFrom: item.resolvedFrom || ''
            });
        }
        return deduped;
    }

    const plainResults = await Promise.all(
        validHosts.map(async item => {
            const res = await probeBanner(item.host, 143, false, imapBannerRegex, 3500);
            return res ? { ...res, idx: item.idx } : null;
        })
    );

    return plainResults
        .filter(Boolean)
        .sort((a, b) => a.idx - b.idx)
        .map(({ host, port, secure }) => ({ host, port, secure }));
}

async function probeSmtpCandidates(domain, baseDomain, detectedImapHost, mxHosts, preferImapHost = false) {
    const candidates = buildSmtpCandidates(domain, baseDomain, detectedImapHost, mxHosts, preferImapHost);
    const dnsChecks = await Promise.all(
        candidates.map(async (item, idx) => ({
            host: item.host,
            kind: item.kind,
            idx,
            ok: await resolvePublicHost(item.host)
        }))
    );
    const validHosts = dnsChecks.filter(x => x.ok);
    if (!validHosts.length) {
        return { smtp: null, smtpCandidates: [], smtpSource: '' };
    }

    const smtpBannerRegex = /^220[\s-]/;

    // Probe 465 (SSL/TLS) and 587 (STARTTLS) in parallel for speed
    const [tlsResults, starttlsResults] = await Promise.all([
        Promise.all(
            validHosts.map(async item => {
                const res = await probeBanner(item.host, 465, true, smtpBannerRegex, 4500);
                return res ? { ...res, idx: item.idx, kind: item.kind } : null;
            })
        ),
        Promise.all(
            validHosts.map(async item => {
                const res = await probeBanner(item.host, 587, false, smtpBannerRegex, 4500);
                return res ? { ...res, idx: item.idx, kind: item.kind } : null;
            })
        )
    ]);

    const tlsValid = tlsResults.filter(Boolean);
    const smtpCertOverrides = await resolveCertHostOverrides(tlsValid, 465, smtpBannerRegex, 4000);
    const verified = [...smtpCertOverrides, ...tlsValid, ...starttlsResults.filter(Boolean)];
    if (verified.length) {
        verified.sort((a, b) => {
            // Prefer SSL/TLS 465 with valid cert first, then STARTTLS 587, then unverified 465
            const rank = x => (x.secure && x.tlsAuthorized ? 0 : !x.secure ? 1 : 2);
            if (rank(a) !== rank(b)) return rank(a) - rank(b);
            // Then prefer dedicated smtp.* / cert host over generic shared hosts
            const aDed = a.kind === 'dedicated' ? 0 : 1;
            const bDed = b.kind === 'dedicated' ? 0 : 1;
            if (aDed !== bDed) return aDed - bDed;
            return a.idx - b.idx;
        });

        const seen = new Set();
        const list = [];
        for (const item of verified) {
            const k = `${item.host}:${item.port}:${item.secure}`;
            if (seen.has(k)) continue;
            seen.add(k);
            list.push({ host: item.host, port: item.port, secure: item.secure });
            if (list.length >= 5) break;
        }
        return {
            smtp: list[0],
            smtpCandidates: list,
            smtpSource: smtpCertOverrides.length ? 'Live SMTP Probe (SSL Cert Host)' : 'Live SMTP Probe'
        };
    }

    // DNS-verified fallback (handles cloud hosts like Railway that block outbound 465/587
    // or ISP SMTP servers with slow greetpause delays)
    const fallbackList = [];
    for (const item of validHosts.slice(0, 3)) {
        fallbackList.push({ host: item.host, port: 465, secure: true, inferred: true });
        if (fallbackList.length < 4) {
            fallbackList.push({ host: item.host, port: 587, secure: false, inferred: true });
        }
        if (fallbackList.length >= 4) break;
    }

    return {
        smtp: fallbackList[0] || null,
        smtpCandidates: fallbackList,
        smtpSource: 'DNS Fallback'
    };
}

async function autodiscoverMailConfig(emailInput, force = false) {
    const raw = String(emailInput || '').trim().toLowerCase();
    const at = raw.lastIndexOf('@');
    const domain = at >= 0 ? raw.slice(at + 1) : raw;

    if (!isValidHostname(domain)) {
        return {
            found: false,
            domain: domain || '',
            error: 'Domain email tidak valid.',
            imap: null,
            smtp: null,
            candidates: [],
            smtpCandidates: [],
            mxHosts: [],
            mxProvider: ''
        };
    }

    if (!force) {
        const cached = getCacheEntry(AUTODISCOVER_CACHE, domain);
        if (cached) {
            return { ...cached, cached: true };
        }
    }

    const baseDomain = getBaseDomain(domain);

    const [srvPrimary, srvBase, autoconfig, mxHosts] = await Promise.all([
        lookupSrvForDomain(domain),
        baseDomain !== domain ? lookupSrvForDomain(baseDomain) : Promise.resolve(null),
        lookupAutoconfig(domain, baseDomain, at > 0 ? raw : `user@${domain}`),
        lookupMx(domain, baseDomain)
    ]);

    const srv = (srvPrimary && srvPrimary.imap) ? srvPrimary : (srvBase && srvBase.imap ? srvBase : (srvPrimary || srvBase));
    const mxMatch = matchMxProvider(mxHosts, domain);

    let imap = null;
    let smtp = null;
    let source = null;
    let sourceLabel = '';
    let providerName = '';
    let candidates = [];

    let imapResolvedFrom = '';

    if (autoconfig && autoconfig.source === 'autoconfig' && autoconfig.imap) {
        imap = autoconfig.imap;
        smtp = autoconfig.smtp || srv?.smtp || mxMatch?.smtp || null;
        source = 'autoconfig';
        sourceLabel = autoconfig.sourceLabel;
        providerName = autoconfig.providerName || '';
        candidates = autoconfig.candidates || [imap];
    } else if (srv && srv.imap) {
        imap = srv.imap;
        smtp = srv.smtp || autoconfig?.smtp || mxMatch?.smtp || null;
        source = 'srv';
        sourceLabel = 'DNS SRV (RFC 6186)';
        candidates = [imap];
    } else if (autoconfig && autoconfig.imap) {
        imap = autoconfig.imap;
        smtp = autoconfig.smtp || srv?.smtp || mxMatch?.smtp || null;
        source = autoconfig.source;
        sourceLabel = autoconfig.sourceLabel;
        providerName = autoconfig.providerName || '';
        candidates = autoconfig.candidates || [imap];
    } else if (mxMatch && mxMatch.imap) {
        imap = mxMatch.imap;
        smtp = mxMatch.smtp || srv?.smtp || null;
        source = 'mx';
        sourceLabel = `MX Record (${mxMatch.mxHost})`;
        providerName = mxMatch.providerName || '';
        candidates = [imap];
    } else {
        const probedImaps = await probeImapCandidates(domain, baseDomain, mxHosts);
        if (probedImaps.length) {
            imap = {
                host: probedImaps[0].host,
                port: probedImaps[0].port,
                secure: probedImaps[0].secure
            };
            imapResolvedFrom = probedImaps[0].resolvedFrom || '';
            source = 'probe';
            sourceLabel = imapResolvedFrom
                ? `SSL Cert Host (dari ${imapResolvedFrom})`
                : 'Live IMAP Probe';
            candidates = probedImaps.slice(0, 5).map(c => ({
                host: c.host,
                port: c.port,
                secure: c.secure
            }));
            smtp = srv?.smtp || autoconfig?.smtp || mxMatch?.smtp || null;
        }
    }

    let smtpCandidates = [];
    let smtpSource = '';

    if (smtp && smtp.host) {
        smtpCandidates = [smtp];
        smtpSource = sourceLabel || 'Autoconfig';
    } else {
        const probedSmtp = await probeSmtpCandidates(
            domain,
            baseDomain,
            imap?.host || '',
            mxHosts,
            Boolean(imapResolvedFrom)
        );
        if (probedSmtp && probedSmtp.smtp) {
            smtp = probedSmtp.smtp;
            smtpCandidates = probedSmtp.smtpCandidates || [smtp];
            smtpSource = probedSmtp.smtpSource || '';
        }
    }

    const dedupeList = list => {
        const out = [];
        const seen = new Set();
        for (const c of list || []) {
            if (!c || !c.host) continue;
            const k = `${c.host}:${c.port}:${c.secure}`;
            if (seen.has(k)) continue;
            seen.add(k);
            out.push(c);
        }
        return out;
    };

    const uniqueCandidates = dedupeList(candidates);
    const uniqueSmtpCandidates = dedupeList(smtpCandidates);

    const result = {
        found: Boolean(imap || smtp),
        domain,
        providerName: providerName || mxMatch?.providerName || '',
        source: source || (smtp ? 'smtp-fallback' : 'none'),
        sourceLabel: sourceLabel || smtpSource,
        smtpSource,
        imap,
        smtp,
        candidates: uniqueCandidates,
        smtpCandidates: uniqueSmtpCandidates,
        // Selalu kembalikan MX mentah supaya UI bisa menunjukkan
        // dasar deteksinya, termasuk saat host belum ditemukan.
        mxHosts,
        mxProvider: mxMatch?.providerName || ''
    };

    setCacheEntry(AUTODISCOVER_CACHE, AUTODISCOVER_CACHE_MAX, AUTODISCOVER_CACHE_TTL, domain, result);
    return result;
}

function checkAutodiscoverRateLimit(ip) {
    const now = Date.now();
    const key = ip || 'unknown';
    let entry = AUTODISCOVER_RATE.get(key);
    if (!entry || now > entry.resetAt) {
        entry = { count: 0, resetAt: now + AUTODISCOVER_RATE_WINDOW };
        AUTODISCOVER_RATE.set(key, entry);
    }
    entry.count++;
    if (AUTODISCOVER_RATE.size > 500) {
        for (const [k, v] of AUTODISCOVER_RATE) {
            if (now > v.resetAt) AUTODISCOVER_RATE.delete(k);
        }
    }
    return entry.count <= AUTODISCOVER_RATE_MAX;
}

app.get('/api/providers', (req, res) => {
    res.json({ providers: [] });
});

app.post('/api/autodiscover', async (req, res) => {
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip;
    if (!checkAutodiscoverRateLimit(ip)) {
        return res.status(429).json({
            error: 'Terlalu banyak permintaan deteksi otomatis. Coba lagi sebentar.'
        });
    }

    const { email, domain, force } = req.body || {};
    const target = String(email || domain || '').trim();

    if (!target) {
        return res.status(400).json({
            error: 'Email atau domain diperlukan untuk deteksi otomatis.'
        });
    }

    try {
        const result = await autodiscoverMailConfig(target, Boolean(force));
        res.json(result);
    } catch (err) {
        sendError(res, err, 'Deteksi otomatis IMAP');
    }
});

/*
 * Cek MX ala `dig +short MX <domain>`: balikin record MX lengkap dengan
 * prioritasnya, provider yang dikenali, dan host IMAP/SMTP-nya. Bila
 * provider belum dikenal, kandidat turunan MX di-probe seperti
 * autodiscover supaya host login tetap ketemu.
 */
app.post('/api/mx-lookup', async (req, res) => {
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip;
    if (!checkAutodiscoverRateLimit(ip)) {
        return res.status(429).json({
            error: 'Terlalu banyak permintaan cek MX. Coba lagi sebentar.'
        });
    }

    const domain = parseDomainInput(req.body?.domain || req.body?.email || '');
    if (!domain || !isValidHostname(domain)) {
        return res.status(400).json({
            error: 'Masukkan domain atau alamat email yang valid, misalnya tcn-catv.ne.jp.'
        });
    }

    try {
        const baseDomain = getBaseDomain(domain);
        const { queriedDomain, records } = await lookupMxRecords(domain, baseDomain);
        const mxHosts = records.map(r => r.exchange);
        const match = matchMxProvider(mxHosts, domain);
        let imap = match?.imap || null;
        let smtp = match?.smtp || null;
        let imapCandidates = [];
        let smtpCandidates = [];

        // Provider belum dikenal / rule tidak lengkap: probe kandidat
        // turunan MX supaya panel tetap bisa menampilkan IMAP/SMTP dan
        // tombol Pakai buat login, bukan cuma hasil dig.
        if (mxHosts.length && (!imap || !smtp)) {
            if (!imap) {
                imapCandidates = await probeImapCandidates(domain, baseDomain, mxHosts);
                imap = imapCandidates[0] || null;
            }
            if (!smtp) {
                const probed = await probeSmtpCandidates(
                    domain, baseDomain, imap?.host || '', mxHosts
                );
                smtp = probed.smtp || null;
                smtpCandidates = probed.smtpCandidates || [];
            }
        }

        res.json({
            domain,
            queriedDomain,
            records,
            dig: formatMxRecords(records),
            provider: match?.providerName ||
                (mxHosts.length ? `${getBaseDomain(mxHosts[0])} (belum dikenal)` : null),
            providerKnown: Boolean(match),
            imap,
            smtp,
            imapCandidates,
            smtpCandidates
        });
    } catch (err) {
        sendError(res, err, 'Cek MX');
    }
});

// ========================================
// LOGIN
// ========================================

app.post('/api/login', async (req, res) => {
    const {
        host,
        port,
        secure,
        username,
        password,
        allowInsecureTls
    } = req.body || {};

    if (!host || !username || !password) {
        return res.status(400).json({
            error: 'Host, nama pengguna, dan kata sandi wajib diisi.'
        });
    }

    const config = {
        host: String(host).trim(),
        port: Number(port || 993),
        secure: secure !== false,
        username: String(username).trim(),
        password: String(password),
        allowInsecureTls: allowInsecureTls === true
    };

    if (
        !Number.isInteger(config.port) ||
        config.port < 1 ||
        config.port > 65535
    ) {
        return res.status(400).json({
            error: 'Port IMAP tidak valid.'
        });
    }

    try {
        try {
            await withImap(config, async client => {
                await client.list();
            });
        } catch (err) {
            /* Host IMAP bisa beda nama dengan sertifikatnya (mis. imap.k-crew.co
               sertifikatnya gmoserver.jp, dan nama sertifikat itu sendiri tidak
               bisa dihubungi). Coba lagi ke host yang sama dengan SNI nama
               sertifikatnya, verifikasi TLS tetap ketat. */
            const dnsMatches = /does not match certificate's altnames/i.test(err.message)
                ? [...err.message.matchAll(/DNS:([a-z0-9.-]+)/gi)]
                    .map(m => m[1])
                    .filter(h => !h.startsWith('*.') && isValidHostname(h))
                : [];
            if (!dnsMatches.length) throw err;
            config.tlsServername = dnsMatches[0];
            await withImap(config, async client => {
                await client.list();
            });
        }

        const sessionId = createSessionToken(config);

        res.json({
            success: true,
            sessionId,
            allowInsecureTls: config.allowInsecureTls === true,
            account: {
                username: config.username,
                host: config.host
            }
        });
    } catch (err) {
        console.error('Login:', err.message, err.code || '', err.responseText || '', err.response || '');

        const timeout = /timeout|timed out|ETIMEDOUT/i.test(err.message);
        let friendlyMessage = err.message;

        if (/certificate has expired|self[- ]signed certificate|unable to verify the first certificate/i.test(err.message)) {
            friendlyMessage = `Sertifikat SSL server "${config.host}" bermasalah (${err.message}). Kalau server ini memang punya kamu/provider kamu, coba lagi, atau centang opsi "Tetap masuk walau sertifikat SSL bermasalah" di pengaturan server manual.`;
        } else if (/does not match certificate's altnames/i.test(err.message)) {
            const dnsMatches = [...err.message.matchAll(/DNS:([a-z0-9.-]+)/gi)]
                .map(m => m[1])
                .filter(h => !h.startsWith('*.') && isValidHostname(h));
            if (dnsMatches.length) {
                friendlyMessage = `Sertifikat SSL server terdaftar untuk "${dnsMatches[0]}", bukan "${config.host}". Ganti IMAP Host ke "${dnsMatches[0]}" atau klik Auto Detect.`;
            }
        }

        res.status(timeout ? 504 : 401).json({
            error: timeout ? 'Koneksi IMAP kehabisan waktu' : 'Login IMAP gagal',
            details: { message: friendlyMessage }
        });
    }
});

// ========================================
// FOLDERS
// ========================================

app.get('/api/folders', async (req, res) => {
    const config = getSession(req);

    if (!config) {
        return res.status(401).json({
            error: 'Sesi berakhir. Silakan login ulang.'
        });
    }

    try {
        const folders = await withImap(config, async client => {
            const list = await client.list();
            const result = [];

            for (const f of list) {
                /* Jumlah belum dibaca best-effort per folder: satu folder
                   gagal status tidak menggagalkan daftar folder, lencana
                   klien disembunyikan untuk folder itu (unseen null). */
                let unseen = null;
                if (isSelectable(f)) {
                    try {
                        const status = await client.status(f.path, { unseen: true });
                        unseen = Number.isFinite(Number(status?.unseen))
                            ? Number(status.unseen)
                            : null;
                    } catch {
                        unseen = null;
                    }
                }
                result.push({
                    name: f.name,
                    path: f.path,
                    delimiter: f.delimiter,
                    specialUse: f.specialUse || '',
                    flags: Array.from(f.flags || []),
                    unseen
                });
            }

            return result;
        });

        res.json(folders);
    } catch (err) {
        sendError(res, err, 'Memuat folder');
    }
});

// ========================================
// INBOX / ALL FOLDERS
// PAGINATION (WITH CACHE)
// ========================================

app.get('/api/inbox', async (req, res) => {
    const config = getSession(req);

    if (!config) {
        return res.status(401).json({
            error: 'Sesi berakhir. Silakan login ulang.'
        });
    }

    const folder = normalizeFolder(req.query.folder);
    const { page, limit } = getPagination(req.query);
    const bypassCache = req.query.refresh === '1';
    const cacheKey = `${config.username}:${config.host}:${folder}:${page}:${limit}`;

    if (!bypassCache) {
        const cached = getCachedInbox(cacheKey);
        if (cached) {
            res.set('X-Danke-Inbox-Cache', 'HIT');
            return res.json(cached);
        }
    }

    try {
        const result = await withImap(config, async client => {
            const lock = await client.getMailboxLock(folder);

            try {
                const total = Number(client.mailbox?.exists) || 0;

                if (!total) {
                    return {
                        messages: [],
                        total: 0,
                        page,
                        limit,
                        totalPages: 0,
                        hasPrevious: false,
                        hasNext: false,
                        folder
                    };
                }

                const totalPages = Math.ceil(total / limit);
                const endSeq = total - (page - 1) * limit;

                if (endSeq < 1) {
                    return {
                        messages: [],
                        total,
                        page,
                        limit,
                        totalPages,
                        hasPrevious: page > 1,
                        hasNext: false,
                        folder
                    };
                }

                const startSeq = Math.max(1, endSeq - limit + 1);
                const range = `${startSeq}:${endSeq}`;

                /* Sebagian server IMAP (mis. DTI/zaq) menolak FETCH dengan
                   BODYSTRUCTURE. Coba lagi tanpa itu, lalu paling dasar. */
                let messages;
                try {
                    messages = await client.fetchAll(range, {
                        uid: true, envelope: true, flags: true,
                        internalDate: true, bodyStructure: true
                    });
                } catch {
                    try {
                        messages = await client.fetchAll(range, {
                            uid: true, envelope: true, flags: true,
                            internalDate: true
                        });
                    } catch {
                        messages = await client.fetchAll(range, {
                            uid: true, envelope: true
                        });
                    }
                }

                messages.reverse();

                return {
                    messages: messages.map(m =>
                        formatMessage(m, folder)
                    ),
                    total,
                    page,
                    limit,
                    totalPages,
                    hasPrevious: page > 1,
                    hasNext: page < totalPages,
                    folder
                };
            } finally {
                lock.release();
            }
        });

        setCachedInbox(cacheKey, result);
        res.set('X-Danke-Inbox-Cache', 'MISS');
        res.json(result);
    } catch (err) {
        sendError(res, err, 'Memuat pesan folder');
    }
});

// ========================================
// SEARCH - FAST HEADER SEARCH + OPTIONAL BODY FALLBACK
// ========================================

const MAX_SEARCH_UIDS_PER_FOLDER = 60;
const MAX_SEARCH_FOLDERS = 5;
const MAX_TOTAL_SEARCH_RESULTS = 120;
const SEARCH_TIME_BUDGET_MS = 8500;

function folderSearchPriority(mailbox) {
    const pathUpper = String(mailbox.path || '').toUpperCase();
    const special = String(mailbox.specialUse || '').toLowerCase();
    if (pathUpper === 'INBOX' || special === '\\inbox') return 0;
    if (special === '\\sent' || pathUpper.includes('SENT')) return 1;
    if (special === '\\archive' || pathUpper.includes('ARCHIVE')) return 2;
    if (special === '\\drafts' || pathUpper.includes('DRAFT')) return 4;
    if (special === '\\trash' || pathUpper.includes('TRASH') || special === '\\junk' || pathUpper.includes('SPAM') || pathUpper.includes('JUNK')) return 9;
    return 3;
}

async function searchFolderUids(client, query, includeBody) {
    if (includeBody) {
        return await client.search({ text: query }, { uid: true });
    }
    try {
        return await client.search(
            { or: [{ subject: query }, { from: query }, { to: query }] },
            { uid: true }
        );
    } catch {
        // Some legacy IMAP servers reject nested OR; fall back to subject + from separately
        const [bySubject, byFrom] = await Promise.all([
            client.search({ subject: query }, { uid: true }).catch(() => []),
            client.search({ from: query }, { uid: true }).catch(() => [])
        ]);
        return [...new Set([...(bySubject || []), ...(byFrom || [])])].sort((a, b) => a - b);
    }
}

app.get('/api/search', async (req, res) => {
    const config = getSession(req);

    if (!config) {
        return res.status(401).json({
            error: 'Sesi berakhir. Silakan login ulang.'
        });
    }

    const query = String(req.query.q || '').trim();
    const requestedFolder = String(req.query.folder || 'ALL').trim();
    const includeBody = req.query.includeBody === '1' || req.query.includeBody === 'true';
    const { page, limit } = getPagination(req.query);
    const bypassCache = req.query.refresh === '1';

    if (!query || query.length > 200) {
        return res.status(400).json({
            error: 'Kata kunci pencarian tidak valid'
        });
    }

    const cacheKey = crypto.createHash('sha256')
        .update(JSON.stringify({
            username: config.username,
            host: config.host,
            query: query.toLowerCase(),
            folder: requestedFolder.toUpperCase(),
            includeBody
        }))
        .digest('hex');

    const startedAt = Date.now();

    try {
        let cachedEntry = bypassCache ? null : getCachedSearch(cacheKey);
        let searchMode = includeBody ? 'body' : 'headers';

        if (!cachedEntry) {
            const searchResult = await withImap(config, async client => {
                let folderPaths;

                if (requestedFolder.toUpperCase() === 'ALL') {
                    const mailboxes = await client.list();
                    const selectable = mailboxes.filter(isSelectable);

                    selectable.sort((a, b) =>
                        folderSearchPriority(a) - folderSearchPriority(b)
                    );

                    const primary = selectable.filter(m => folderSearchPriority(m) < 9);
                    const pool = primary.length ? primary : selectable;
                    folderPaths = pool
                        .slice(0, MAX_SEARCH_FOLDERS)
                        .map(mailbox => mailbox.path);
                } else {
                    folderPaths = [requestedFolder];
                }

                const collected = [];
                let usedMode = includeBody ? 'body' : 'headers';

                const runPass = async (foldersToScan, useBody) => {
                    for (const folder of foldersToScan) {
                        if (collected.length >= MAX_TOTAL_SEARCH_RESULTS) break;
                        if (Date.now() - startedAt > SEARCH_TIME_BUDGET_MS && collected.length > 0) break;

                        let lock;
                        try {
                            lock = await client.getMailboxLock(folder);
                            if (!client.mailbox?.exists) continue;

                            const uids = await searchFolderUids(client, query, useBody);
                            if (!uids || !uids.length) continue;

                            const remainingQuota = MAX_TOTAL_SEARCH_RESULTS - collected.length;
                            const takeCount = Math.min(MAX_SEARCH_UIDS_PER_FOLDER, remainingQuota);
                            const recentUids = uids.slice(-takeCount);

                            const messages = await client.fetchAll(
                                recentUids,
                                {
                                    uid: true,
                                    envelope: true,
                                    flags: true,
                                    internalDate: true,
                                    bodyStructure: true
                                },
                                { uid: true }
                            );

                            for (const message of messages) {
                                collected.push(formatMessage(message, folder));
                            }
                        } catch (err) {
                            console.error('Search folder:', folder, err.message);
                        } finally {
                            if (lock) lock.release();
                        }
                    }
                };

                await runPass(folderPaths, includeBody);

                // Automatic fallback: if fast header search returned 0 results and we still have budget,
                // do a quick body search in the primary folder (INBOX or selected folder)
                if (!includeBody && collected.length === 0 && folderPaths.length > 0 && (Date.now() - startedAt) < 4500) {
                    usedMode = 'headers+body';
                    await runPass([folderPaths[0]], true);
                }

                collected.sort((a, b) =>
                    new Date(b.date || 0).getTime() -
                    new Date(a.date || 0).getTime()
                );

                return { items: collected, mode: usedMode };
            });

            cachedEntry = searchResult;
            setCachedSearch(cacheKey, cachedEntry);
        }

        searchMode = cachedEntry.mode || searchMode;

        res.json({
            query,
            folder: requestedFolder,
            searchMode,
            durationMs: Date.now() - startedAt,
            ...paginateMessages(cachedEntry.items || [], page, limit)
        });
    } catch (err) {
        sendError(res, err, 'Pencarian');
    }
});

// ========================================
// OPEN MESSAGE
// ========================================

// ========================================
// SNIPPETS - CUPLIKAN ISI UNTUK DAFTAR
// ========================================

const snippetCache = new Map();
const SNIPPET_CACHE_MAX = 600;

function findTextPart(node, wanted) {
    if (!node) return null;
    if (node.type === wanted && node.part) return node;
    for (const child of node.childNodes || []) {
        const found = findTextPart(child, wanted);
        if (found) return found;
    }
    return null;
}

function cleanSnippet(raw, isHtml) {
    let text = String(raw || '');
    if (isHtml) {
        text = text
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&amp;/gi, '&')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;/g, "'");
    }
    text = text.replace(/\s+/g, ' ').trim();
    return text.length > 140 ? text.slice(0, 140).trimEnd() + '…' : text;
}

app.post('/api/snippets', async (req, res) => {
    const config = getSession(req);
    if (!config) {
        return res.status(401).json({ error: 'Sesi berakhir. Silakan login ulang.' });
    }
    const folder = normalizeFolder(req.body?.folder);
    const uids = [...new Set((Array.isArray(req.body?.uids) ? req.body.uids : [])
        .map(Number).filter(uid => Number.isSafeInteger(uid) && uid > 0))].slice(0, 30);
    if (!uids.length) return res.json({ snippets: {} });

    const snippets = {};
    const missing = [];
    for (const uid of uids) {
        const key = `${config.username}:${config.host}:${folder}:${uid}`;
        if (snippetCache.has(key)) snippets[uid] = snippetCache.get(key);
        else missing.push(uid);
    }
    if (!missing.length) return res.json({ snippets });

    try {
        await withImap(config, async client => {
            const lock = await client.getMailboxLock(folder);
            try {
                for (const uid of missing) {
                    let snippet = '';
                    try {
                        const message = await client.fetchOne(uid, { bodyStructure: true }, { uid: true });
                        const part = findTextPart(message?.bodyStructure, 'text/plain')
                            || findTextPart(message?.bodyStructure, 'text/html');
                        if (part) {
                            const download = await client.download(uid, part.part, { uid: true, maxBytes: 16384 });
                            let raw = '';
                            for await (const chunk of download.content) raw += chunk.toString('utf8');
                            snippet = cleanSnippet(raw, part.type === 'text/html');
                        }
                    } catch { snippet = ''; }
                    snippets[uid] = snippet;
                    const key = `${config.username}:${config.host}:${folder}:${uid}`;
                    if (snippetCache.size >= SNIPPET_CACHE_MAX) snippetCache.delete(snippetCache.keys().next().value);
                    snippetCache.set(key, snippet);
                }
            } finally {
                lock.release();
            }
        });
        res.json({ snippets });
    } catch (err) {
        sendError(res, err, 'Memuat cuplikan isi');
    }
});

app.get('/api/message/:uid', async (req, res) => {
    const config = getSession(req);

    if (!config) {
        return res.status(401).json({
            error: 'Sesi berakhir. Silakan login ulang.'
        });
    }

    const uid = Number(req.params.uid);
    const folder = normalizeFolder(req.query.folder);

    if (!Number.isSafeInteger(uid) || uid < 1) {
        return res.status(400).json({
            error: 'UID pesan tidak valid'
        });
    }

    const cacheKey = [
        config.username,
        config.host,
        folder,
        uid
    ].join(':');

    const cached = getCachedMessage(cacheKey);

    if (cached) {
        res.set('X-Danke-Cache', 'HIT');
        return res.json(cached);
    }

    try {
        const result = await withImap(config, async client => {
            const parsed = await fetchParsedMessage(client, folder, uid);

            const data = {
                uid,
                folder,
                from: parsed.from?.text || '',
                to: parsed.to?.text || '',
                cc: parsed.cc?.text || '',
                subject: parsed.subject || '(No subject)',
                date: parsed.date || null,
                text: parsed.text || '',
                html: parsed.html || '',
                attachments: attachmentMetadata(parsed)
            };

            setCachedMessage(cacheKey, data);

            return data;
        });

        res.set('X-Danke-Cache', 'MISS');
        res.json(result);
    } catch (err) {
        sendError(res, err, 'Memuat pesan');
    }
});

// ========================================
// UNDUH LAMPIRAN
// ========================================

app.get('/api/message/:uid/attachments/:index', async (req, res) => {
    const config = getSession(req);

    if (!config) {
        return res.status(401).json({
            error: 'Sesi berakhir. Silakan login ulang.'
        });
    }

    const uid = Number(req.params.uid);
    const index = Number(req.params.index);
    const folder = normalizeFolder(req.query.folder);

    if (!Number.isSafeInteger(uid) || uid < 1 ||
        !Number.isSafeInteger(index) || index < 0) {
        return res.status(400).json({
            error: 'Lampiran tidak valid'
        });
    }

    try {
        const attachment = await withImap(config, async client => {
            const parsed = await fetchParsedMessage(client, folder, uid);
            return realAttachments(parsed)[index] || null;
        });

        if (!attachment || !attachment.content) {
            return res.status(404).json({
                error: 'Lampiran tidak ditemukan'
            });
        }

        const filename = sanitizeFilename(
            attachment.filename,
            `lampiran-${index + 1}`
        );
        const asciiFallback = filename
            .replace(/[^\x20-\x7e]/g, '_')
            .replace(/"/g, '');

        res.set({
            'Content-Type': sanitizeContentType(attachment.contentType),
            'Content-Length': attachment.content.length,
            'Content-Disposition':
                `attachment; filename="${asciiFallback}"; ` +
                `filename*=UTF-8''${encodeURIComponent(filename)}`,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff'
        });
        res.send(attachment.content);
    } catch (err) {
        if (err.statusCode === 404) {
            return res.status(404).json({ error: err.message });
        }
        sendError(res, err, 'Mengunduh lampiran');
    }
});

// ========================================
// MARK READ / UNREAD / DELETE
// ========================================

app.post('/api/message/action', async (req, res) => {
    const config = getSession(req);

    if (!config) {
        return res.status(401).json({
            error: 'Sesi berakhir. Silakan login ulang.'
        });
    }

    const {
        folder = 'INBOX',
        uids = [],
        action
    } = req.body || {};

    if (!Array.isArray(uids) || !uids.length) {
        return res.status(400).json({
            error: 'Pilih minimal satu email.'
        });
    }

    if (!['read', 'unread', 'delete', 'star', 'unstar', 'archive'].includes(action)) {
        return res.status(400).json({
            error: 'Aksi tidak valid.'
        });
    }

    const validUIDs = [...new Set(
        uids.map(Number).filter(
            uid => Number.isSafeInteger(uid) && uid > 0
        )
    )];

    if (!validUIDs.length) {
        return res.status(400).json({
            error: 'UID email tidak valid.'
        });
    }

    try {
        await withImap(config, async client => {
            if (action === 'delete') {
                const mailboxes = await client.list();

                let trash = mailboxes.find(box =>
                    String(box.specialUse || '').toLowerCase() === '\\trash'
                );

                if (!trash) {
                    const names = [
                        'trash',
                        'deleted',
                        'deleted items',
                        'deleted messages',
                        'bin',
                        'ごみ箱',
                        'ゴミ箱'
                    ];

                    trash = mailboxes.find(box =>
                        names.includes(
                            String(box.path)
                                .split('/')
                                .pop()
                                .toLowerCase()
                        )
                    );
                }

                if (!trash) {
                    throw new Error(
                        'Folder Trash tidak ditemukan. Periksa nama folder Trash di akun email.'
                    );
                }

                const lock = await client.getMailboxLock(folder);

                try {
                    if (folder === trash.path) {
                        await client.messageDelete(
                            validUIDs,
                            { uid: true }
                        );
                    } else {
                        await client.messageMove(
                            validUIDs,
                            trash.path,
                            { uid: true }
                        );
                    }
                } finally {
                    lock.release();
                }

                return;
            }

            if (action === 'archive') {
                const mailboxes = await client.list();
                let archiveBox = mailboxes.find(box =>
                    String(box.specialUse || '').toLowerCase() === '\\archive'
                );
                if (!archiveBox) {
                    const names = ['archive', 'archives', 'all mail', 'arsip', 'アーカイブ'];
                    archiveBox = mailboxes.find(box =>
                        names.includes(String(box.path).split('/').pop().toLowerCase())
                    );
                }
                if (!archiveBox) {
                    throw new Error('Folder Archive tidak ditemukan di akun email ini.');
                }

                const lock = await client.getMailboxLock(folder);
                try {
                    if (folder !== archiveBox.path) {
                        await client.messageMove(validUIDs, archiveBox.path, { uid: true });
                    }
                } finally {
                    lock.release();
                }
                return;
            }

            const lock = await client.getMailboxLock(folder);

            try {
                if (action === 'read') {
                    await client.messageFlagsAdd(
                        validUIDs,
                        ['\\Seen'],
                        { uid: true }
                    );
                } else if (action === 'unread') {
                    await client.messageFlagsRemove(
                        validUIDs,
                        ['\\Seen'],
                        { uid: true }
                    );
                } else if (action === 'star') {
                    await client.messageFlagsAdd(
                        validUIDs,
                        ['\\Flagged'],
                        { uid: true }
                    );
                } else if (action === 'unstar') {
                    await client.messageFlagsRemove(
                        validUIDs,
                        ['\\Flagged'],
                        { uid: true }
                    );
                }
            } finally {
                lock.release();
            }
        });

        clearMessageCache(config, folder, validUIDs);
        clearInboxCacheForAccount(config, folder);

        const actionMessages = {
            read: 'Email ditandai sudah dibaca',
            unread: 'Email ditandai belum dibaca',
            delete: 'Email dipindahkan ke Sampah',
            star: 'Email diberi bintang',
            unstar: 'Bintang dihapus',
            archive: 'Email diarsipkan'
        };

        res.json({
            success: true,
            action,
            count: validUIDs.length,
            message: actionMessages[action] || 'Aksi selesai'
        });

    } catch (err) {
        sendError(res, err, 'Aksi pesan');
    }
});

// ========================================
// SEND EMAIL
// ========================================

app.post('/api/send', async (req, res) => {
    const config = getSession(req);

    if (!config) {
        return res.status(401).json({
            error: 'Sesi berakhir. Silakan login ulang.'
        });
    }

    const {
        to,
        cc,
        bcc,
        subject,
        text,
        html,
        smtpHost,
        smtpPort,
        smtpSecure
    } = req.body || {};

    if (!to || !smtpHost) {
        return res.status(400).json({
            error: 'Penerima dan host SMTP wajib diisi'
        });
    }

    const port = Number(smtpPort || 465);

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return res.status(400).json({
            error: 'Port SMTP tidak valid'
        });
    }

    let attachments;
    try {
        attachments = await prepareSendAttachments(config, req.body || {});
    } catch (err) {
        if (err.statusCode === 400 || err.statusCode === 404) {
            return res.status(err.statusCode).json({ error: err.message });
        }
        return sendError(res, err, 'Menyiapkan lampiran');
    }

    const createTransporter = (servername, insecure) => nodemailer.createTransport({
        host: String(smtpHost).trim(),
        port,
        secure: smtpSecure !== false,
        auth: {
            user: config.username,
            pass: config.password
        },
        connectionTimeout: 30000,
        greetingTimeout: 20000,
        socketTimeout: 60000,
        tls: tlsOptionsFor(insecure ? { ...config, allowInsecureTls: true } : config, servername)
    });

    let transporter = createTransporter();

    try {
        let info;
        try {
            info = await transporter.sendMail({
            from: config.username,
            to,
            cc: cc || undefined,
            bcc: bcc || undefined,
            subject: subject || '',
            text: text || '',
            html: html || undefined,
            attachments: attachments.length ? attachments : undefined
            });
        } catch (err) {
            const dnsMatches = /does not match certificate's altnames/i.test(err.message)
                ? [...err.message.matchAll(/DNS:([a-z0-9.-]+)/gi)]
                    .map(m => m[1])
                    .filter(h => !h.startsWith('*.') && isValidHostname(h))
                : [];
            if (!dnsMatches.length && !isBadCertError(err)) throw err;
            transporter.close();
            transporter = createTransporter(dnsMatches[0], isBadCertError(err) && !dnsMatches.length);
            info = await transporter.sendMail({
                from: config.username,
                to,
                cc: cc || undefined,
                bcc: bcc || undefined,
                subject: subject || '',
                text: text || '',
                html: html || undefined,
                attachments: attachments.length ? attachments : undefined
            });
        }

        res.json({
            success: true,
            messageId: info.messageId
        });
    } catch (err) {
        sendError(res, err, 'Mengirim email');
    } finally {
        transporter.close();
    }
});

// ========================================
// TRANSLATE
// ========================================

function detectSourceLang(text) {
    if (/[\u3040-\u30ff]/.test(text)) return 'ja';
    if (/[\uac00-\ud7af]/.test(text)) return 'ko';
    if (/[\u4e00-\u9fff]/.test(text)) return 'zh';
    if (/[\u0400-\u04ff]/.test(text)) return 'ru';
    if (/[\u0600-\u06ff]/.test(text)) return 'ar';
    return 'en';
}

async function fetchWithTimeout(url, ms) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
        return await fetch(url, { signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function translateLibre(text, targetLang) {
    const base = process.env.LIBRETRANSLATE_URL || 'http://127.0.0.1:5000';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
        const response = await fetch(base + '/translate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ q: text, source: 'auto', target: targetLang, format: 'text' }),
            signal: controller.signal
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!data?.translatedText) throw new Error('Hasil terjemahan kosong');
        const detected = Array.isArray(data.detectedLanguage)
            ? (data.detectedLanguage[0]?.language || 'auto')
            : (data.detectedLanguage?.language || 'auto');
        return { translatedText: data.translatedText, detectedLang: detected };
    } finally {
        clearTimeout(timer);
    }
}

async function translateGoogle(text, targetLang) {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`;
    const response = await fetchWithTimeout(url, 8000);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const translatedText = (data?.[0] || []).map(part => part?.[0] || '').join('');
    if (!translatedText) throw new Error('Hasil terjemahan kosong');
    return { translatedText, detectedLang: data?.[2] || 'auto' };
}

async function translateMyMemory(text, targetLang) {
    const sourceLang = detectSourceLang(text);
    if (sourceLang === targetLang) return { translatedText: text, detectedLang: sourceLang };
    const chunks = [];
    let rest = text;
    while (rest.length > 450) {
        let cut = rest.lastIndexOf('\n', 450);
        if (cut < 200) cut = rest.lastIndexOf(' ', 450);
        if (cut < 200) cut = 450;
        chunks.push(rest.slice(0, cut));
        rest = rest.slice(cut).trimStart();
    }
    if (rest) chunks.push(rest);
    const parts = await Promise.all(chunks.map(async chunk => {
        const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=${encodeURIComponent(sourceLang + '|' + targetLang)}`;
        const response = await fetchWithTimeout(url, 10000);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        const translated = data?.responseData?.translatedText || '';
        if (Number(data?.responseStatus) !== 200 || !translated || /MYMEMORY WARNING/i.test(translated)) {
            throw new Error('Layanan terjemahan cadangan penuh');
        }
        return translated;
    }));
    return { translatedText: parts.join('\n'), detectedLang: sourceLang };
}

app.post('/api/translate', async (req, res) => {
    const config = getSession(req);
    if (!config) {
        return res.status(401).json({ error: 'Sesi berakhir. Silakan login ulang.' });
    }

    const texts = Array.isArray(req.body?.texts)
        ? req.body.texts.slice(0, 200).map(t => String(t || '').slice(0, 2000))
        : null;
    const text = texts || String(req.body?.text || '').trim().slice(0, 20000);
    const targetLang = String(req.body?.targetLang || 'id').trim().slice(0, 10) || 'id';

    if (!texts && !text) {
        return res.json({ translatedText: '' });
    }

    try {
        res.json(await translateLibre(text, targetLang));
    } catch (err) {
        console.error('Terjemahan lokal gagal:', err.message);
        res.status(503).json({ error: 'Mesin terjemahan di server belum siap. Coba lagi sebentar.' });
    }
});

// ========================================
// LOGOUT
// ========================================

app.post('/api/logout', (req, res) => {
    res.json({ success: true });
});

// ========================================
// ERROR HANDLER
// ========================================

app.use((err, req, res, next) => {
    console.error('Server error:', err);

    if (res.headersSent) return next(err);

    res.status(500).json({
        error: 'Terjadi kesalahan di server',
        details: { message: err.message }
    });
});

// ========================================
// START
// ========================================

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Danke Mail running on port ${PORT}`);
});
