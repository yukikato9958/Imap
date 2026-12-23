'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    getBaseDomain,
    parentDomains,
    deriveMxCandidates,
    parseDomainInput,
    normalizeMxRecords,
    formatMxRecords
} = require('../lib/mx-detect');

test('base domain menangani TLD multi-bagian Jepang', () => {
    assert.equal(getBaseDomain('mgw1.mx.zaq.ne.jp'), 'zaq.ne.jp');
    assert.equal(getBaseDomain('imap.tcn-catv.ne.jp'), 'tcn-catv.ne.jp');
    assert.equal(getBaseDomain('mx.example.com'), 'example.com');
});

test('parentDomains berhenti di base domain', () => {
    assert.deepEqual(parentDomains('mgw1.mx.zaq.ne.jp'), ['mx.zaq.ne.jp', 'zaq.ne.jp']);
    assert.deepEqual(parentDomains('mx1.example.co.jp'), ['example.co.jp']);
});

test('MX ZAQ menurunkan kandidat IMAP bersama ZAQ', () => {
    const candidates = deriveMxCandidates(
        'tcn-catv.ne.jp',
        'tcn-catv.ne.jp',
        ['mgw1.mx.zaq.ne.jp', 'mgw2.mx.zaq.ne.jp'],
        'imap'
    );
    assert.ok(candidates.includes('imap-f.zaq.ne.jp'));
    assert.ok(candidates.includes('imap.mx.zaq.ne.jp'));
    assert.ok(candidates.includes('mgw1.mx.zaq.ne.jp'));
});

test('MX ZAQ menurunkan kandidat SMTP po1 domain email', () => {
    const candidates = deriveMxCandidates(
        'tcn-catv.ne.jp',
        'tcn-catv.ne.jp',
        ['mgw1.mx.zaq.ne.jp', 'mgw2.mx.zaq.ne.jp'],
        'smtp'
    );
    assert.equal(candidates[0], 'po1.tcn-catv.ne.jp');
    assert.ok(candidates.includes('smtpa.zaq.ne.jp'));
    assert.ok(candidates.includes('smtp.mx.zaq.ne.jp'));
});

test('MX bernomor menurunkan sibling bernomor sama', () => {
    const imap = deriveMxCandidates('example.com', 'example.com', ['mx1.example.net'], 'imap');
    const smtp = deriveMxCandidates('example.com', 'example.com', ['mx1.example.net'], 'smtp');
    assert.ok(imap.includes('imap1.example.net'));
    assert.ok(smtp.includes('smtp1.example.net'));
});

test('kandidat tidak duplikat', () => {
    const candidates = deriveMxCandidates(
        'example.com',
        'example.com',
        ['mx.example.com', 'mx.example.com'],
        'imap'
    );
    assert.equal(new Set(candidates).size, candidates.length);
});

test('parseDomainInput mengambil domain dari email dan URL', () => {
    assert.equal(parseDomainInput('nama@tcn-catv.ne.jp'), 'tcn-catv.ne.jp');
    assert.equal(parseDomainInput('https://tcn-catv.ne.jp/path?x=1'), 'tcn-catv.ne.jp');
    assert.equal(parseDomainInput('  TCN-CATV.NE.JP. '), 'tcn-catv.ne.jp');
    assert.equal(parseDomainInput(''), '');
});

test('formatMxRecords persis format dig +short MX', () => {
    const lines = formatMxRecords([
        { priority: 10, exchange: 'mgw2.mx.zaq.ne.jp.' },
        { priority: 10, exchange: 'mgw1.mx.zaq.ne.jp' },
        { priority: 20, exchange: 'mgw1.mx.zaq.ne.jp' }
    ]);
    assert.deepEqual(lines, [
        '10 mgw1.mx.zaq.ne.jp.',
        '10 mgw2.mx.zaq.ne.jp.'
    ]);
});

test('normalizeMxRecords membuang record tidak valid dan mengurutkan prioritas', () => {
    const records = normalizeMxRecords([
        { priority: 30, exchange: 'mx3.example.com' },
        { priority: 'x', exchange: 'mx-bad.example.com' },
        { priority: 10, exchange: '' },
        { priority: 10, exchange: 'mx1.example.com' },
        null
    ]);
    assert.deepEqual(records, [
        { priority: 10, exchange: 'mx1.example.com' },
        { priority: 30, exchange: 'mx3.example.com' }
    ]);
});
