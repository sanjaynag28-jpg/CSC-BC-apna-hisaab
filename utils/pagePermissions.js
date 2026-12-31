'use strict';

/**
 * Shared Staff / LAN-Agent sidebar-page permission matrix.
 *
 * Page keys MUST stay in sync with:
 *   - public/index.html  (nav-<key>)
 *   - public/auth.js     (CM_PAGE_KEYS / CM_PAGE_LABELS)
 *
 * Rules:
 *   - SuperAdmin / ShopOwner : all pages (this module is only used for Role === 'Staff').
 *   - Staff with PermissionsJson === null / undefined (legacy accounts) : all sidebar pages.
 *   - Staff with PermissionsJson === '[]' : nothing allowed (explicitly cleared).
 */

const fs = require('fs');
const path = require('path');

const BASE_PAGE_KEYS = [
    'dashboard',
    'bc',
    'transactions',
    'accounts',
    'parties',
    'customers',
    'billing',
    'khatabook',
    'documents',
    'csc',
    'billpayments',
    'ucl',
    'ucl-report',
    'pac',
    'tolls',
    'budgets',
    'bills',
    'reports',
    'categories',
    'recyclebin',
    'history',
    'online-requests',
    'settings'
];

function discoverSidebarPageKeys() {
    const keys = BASE_PAGE_KEYS.slice();
    try {
        const indexPath = path.join(__dirname, '..', 'public', 'index.html');
        const html = fs.readFileSync(indexPath, 'utf8');
        const re = /class="[^"]*\bnav-item\b[^"]*"[^>]*\bid="nav-([a-z0-9][a-z0-9_-]{0,40})"/gi;
        const reAlt = /\bid="nav-([a-z0-9][a-z0-9_-]{0,40})"[^>]*class="[^"]*\bnav-item\b[^"]*"/gi;
        const found = [];
        let m;
        while ((m = re.exec(html)) !== null) found.push(String(m[1]).toLowerCase());
        while ((m = reAlt.exec(html)) !== null) found.push(String(m[1]).toLowerCase());
        for (const key of found) {
            if (!key || keys.includes(key)) continue;
            const settingsIdx = keys.indexOf('settings');
            if (settingsIdx >= 0) keys.splice(settingsIdx, 0, key);
            else keys.push(key);
        }
    } catch (_) { }
    return keys;
}

const PAGE_KEYS = discoverSidebarPageKeys();

// An unset permission list means all pages; an explicit saved list applies restrictions.
const DEFAULT_STAFF_PERMISSIONS = PAGE_KEYS.slice();

// In pages ke liye permission na ho to GET bhi poora band (private admin data).
const PRIVATE_FULL_BLOCK_PAGES = new Set(['recyclebin', 'history']);

// API prefix -> page key. More specific prefixes pehle.
const API_PAGE_MAP = [
    ['/bill-payments', 'billpayments'],
    ['/service', 'csc'],
    ['/csc', 'csc'],
    ['/invoices', 'billing'],
    ['/khatabook', 'khatabook'],
    ['/documents', 'documents'],
    ['/transactions', 'transactions'],
    ['/recurring', 'transactions'],
    ['/parties', 'parties'],
    ['/customers', 'customers'],
    ['/accounts', 'accounts'],
    ['/categories', 'categories'],
    ['/budgets', 'budgets'],
    ['/bills', 'bills'],
    ['/reports', 'reports'],
    ['/bc', 'bc'],
    ['/ucl-report', 'ucl-report'],
    ['/ucl', 'ucl'],
    ['/pac', 'pac'],
    ['/recyclebin', 'recyclebin'],
    ['/history', 'history'],
    ['/online-requests', 'online-requests'],
    ['/settings', 'settings'],
    ['/system', 'settings'],
    ['/license', 'settings'],
    ['/sync', 'settings'],
    ['/database', 'settings'],
    ['/admin', 'settings']
];

function normalizeApiPath(rawPath) {
    let clean = String(rawPath || '').split('?')[0].replace(/\/+/g, '/').replace(/\/+$/, '').toLowerCase();
    if (clean === '/api') clean = '/';
    else if (clean.startsWith('/api/')) clean = clean.slice(4);
    return clean || '/';
}

/**
 * null  -> legacy / not provided (caller decides default)
 * []    -> explicitly no permissions
 * [..]  -> validated page keys only
 */
function normalizePermissions(input) {
    if (input === null || input === undefined) return null;

    let raw = input;
    if (typeof raw === 'string') {
        const s = raw.trim();
        if (!s) return [];
        try {
            raw = JSON.parse(s);
        } catch (_) {
            return [];
        }
    }

    if (!Array.isArray(raw)) return [];

    const seen = new Set();
    const out = [];
    for (const item of raw) {
        const key = String(item || '').trim().toLowerCase();
        if (PAGE_KEYS.includes(key) && !seen.has(key)) {
            seen.add(key);
            out.push(key);
        }
    }
    return out;
}

/** null/undefined -> DEFAULT_STAFF_PERMISSIONS, [] stays [] */
function resolveStaffPermissions(input) {
    const norm = normalizePermissions(input);
    if (norm === null) return DEFAULT_STAFF_PERMISSIONS.slice();
    return norm;
}

function pageForApiPath(rawPath) {
    const p = normalizeApiPath(rawPath);
    for (const [prefix, page] of API_PAGE_MAP) {
        if (p === prefix || p.startsWith(prefix + '/')) return page;
    }
    return null;
}

module.exports = {
    PAGE_KEYS,
    DEFAULT_STAFF_PERMISSIONS,
    PRIVATE_FULL_BLOCK_PAGES,
    API_PAGE_MAP,
    discoverSidebarPageKeys,
    normalizeApiPath,
    normalizePermissions,
    resolveStaffPermissions,
    pageForApiPath
};
