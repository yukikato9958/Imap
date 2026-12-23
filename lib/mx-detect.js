'use strict';

/*
 * Turunan kandidat IMAP/SMTP dari record MX.
 *
 * MX hanya memberi tahu server penerima email, bukan host IMAP/SMTP.
 * Untuk provider yang belum dikenal, pola host di sekitar MX dan domain
 * email dipakai sebagai kandidat, lalu server mem-probe kandidat itu
 * (banner + sertifikat) sebelum memilih. Modul ini murni: tanpa DNS,
 * tanpa jaringan, supaya gampang diuji.
 */

const MULTI_PART_TLDS = new Set([
    'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp', 'gr.jp', 'ed.jp', 'ad.jp',
    'co.uk', 'org.uk', 'ac.uk', 'me.uk',
    'com.au', 'net.au', 'org.au',
    'co.id', 'or.id', 'ac.id', 'go.id', 'web.id', 'my.id', 'sch.id',
    'com.br', 'com.cn', 'com.tw', 'com.hk', 'com.sg', 'com.my', 'com.mx', 'com.tr',
    'co.kr', 'co.nz', 'co.za', 'co.in', 'net.in', 'org.in'
]);

const IMAP_PREFIXES = ['imap', 'imap-f', 'imaps', 'mail', 'mbox', 'secureimap'];
const SMTP_PREFIXES = ['smtp', 'smtpa', 'smtps', 'po1', 'po', 'mail', 'mbox', 'vsmtp', 'securesmtp'];

function cleanHost(host) {
    return String(host || '').trim().toLowerCase().replace(/\.$/, '');
}

function getBaseDomain(domain) {
    const clean = cleanHost(domain);
    const parts = clean.split('.').filter(Boolean);
    if (parts.length <= 2) return clean;
    const lastTwo = parts.slice(-2).join('.');
    if (MULTI_PART_TLDS.has(lastTwo)) {
        return parts.length >= 3 ? parts.slice(-3).join('.') : clean;
    }
    return lastTwo;
}

/*
 * Domain induk dari host MX, dari yang paling spesifik ke base domain.
 * mgw1.mx.zaq.ne.jp -> ['mx.zaq.ne.jp', 'zaq.ne.jp']
 * mx1.example.co.jp -> ['example.co.jp']
 */
function parentDomains(host) {
    const clean = cleanHost(host);
    const base = getBaseDomain(clean);
    const parts = clean.split('.').filter(Boolean);
    const baseParts = base.split('.').length;
    const parents = [];
    for (let i = 1; i + baseParts <= parts.length; i++) {
        parents.push(parts.slice(i).join('.'));
    }
    if (!parents.includes(base)) parents.push(base);
    return parents;
}

/*
 * Label pertama host MX sering membawa nomor/pola server, misalnya
 * mx1, mail2, mgw1. Turunkan padanan IMAP/SMTP bernomor yang sama.
 */
function numberedSiblings(host, kind) {
    const clean = cleanHost(host);
    const parts = clean.split('.');
    if (parts.length < 3) return [];
    const first = parts[0];
    const parent = parts.slice(1).join('.');
    const match = first.match(/^(mx|mgw|mail|smtp|smtpa|imap|pop|po)(\d*)$/);
    if (!match) return [];
    const num = match[2] || '';
    const stems = kind === 'imap'
        ? ['imap', 'mail', 'mbox']
        : ['smtp', 'smtpa', 'mail', 'po'];
    return stems.map(stem => `${stem}${num}.${parent}`);
}

/*
 * Kandidat host dari MX + domain email, terurut dari yang paling
 * mungkin. Pemanggil tetap wajib memverifikasi (DNS/probe) sebelum
 * memakai kandidat ini sebagai host login.
 */
function deriveMxCandidates(domain, baseDomain, mxHosts, kind) {
    const cleanDomain = cleanHost(domain);
    const cleanBase = cleanHost(baseDomain) || getBaseDomain(cleanDomain);
    const prefixes = kind === 'imap' ? IMAP_PREFIXES : SMTP_PREFIXES;
    const out = [];
    const seen = new Set();
    const push = host => {
        const clean = cleanHost(host);
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        out.push(clean);
    };

    const hosts = (mxHosts || []).map(cleanHost).filter(Boolean).slice(0, 3);

    // Pola khas ISP Jepang di domain email sendiri: po1.<domain> untuk
    // SMTP (mis. po1.tcn-catv.ne.jp), imap.<domain> untuk IMAP.
    if (kind === 'smtp') {
        push(`po1.${cleanDomain}`);
        push(`po.${cleanDomain}`);
        if (cleanBase !== cleanDomain) {
            push(`po1.${cleanBase}`);
            push(`po.${cleanBase}`);
        }
    }

    for (const mx of hosts) {
        // Host MX itu sendiri kadang juga melayani IMAP/SMTP.
        push(mx);
        for (const sibling of numberedSiblings(mx, kind)) push(sibling);
        for (const parent of parentDomains(mx)) {
            for (const prefix of prefixes) {
                push(`${prefix}.${parent}`);
            }
        }
    }

    return out;
}

module.exports = {
    MULTI_PART_TLDS,
    IMAP_PREFIXES,
    SMTP_PREFIXES,
    cleanHost,
    getBaseDomain,
    parentDomains,
    numberedSiblings,
    deriveMxCandidates
};
