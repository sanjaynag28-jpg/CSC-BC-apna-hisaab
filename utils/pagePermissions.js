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
 *   - Staff with PermissionsJson === null / undefined (legacy accounts) : default staff pages.
 *   - Staff with PermissionsJson === '[]' : nothing allowed (explicitly cleared).
 */

const PAGE_KEYS = [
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
    'pac',
    'tolls',
    'budgets',
    'bills',
    'reports',
    'categories',
    'recyclebin',
    'history',
    'settings'
];

// Naya Staff default: Dashboard + daily entry pages. Masters/Admin locked.
const DEFAULT_STAFF_PERMISSIONS = [
    'dashboard',
    'bc',
    'transactions',
    'customers',
    'billing',
    'khatabook',
    'documents',
    'csc',
    'billpayments',
    'ucl',
    'pac',
    'tolls',
    'bills'
];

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
    ['/parties', 'parties'],
    ['/customers', 'customers'],
    ['/accounts', 'accounts'],
    ['/categories', 'categories'],
    ['/budgets', 'budgets'],
    ['/bills', 'bills'],
    ['/reports', 'reports'],
    ['/bc', 'bc'],
    ['/ucl', 'ucl'],
    ['/pac', 'pac'],
    ['/recyclebin', 'recyclebin'],
    ['/history', 'history'],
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
    normalizeApiPath,
    normalizePermissions,
    resolveStaffPermissions,
    pageForApiPath
};
