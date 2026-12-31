const assert = require('node:assert/strict');
const test = require('node:test');

const {
    PAGE_KEYS,
    DEFAULT_STAFF_PERMISSIONS,
    discoverSidebarPageKeys,
    resolveStaffPermissions,
    normalizePermissions
} = require('../utils/pagePermissions');

test('unset Staff permissions allow every sidebar page', () => {
    assert.deepEqual(DEFAULT_STAFF_PERMISSIONS, PAGE_KEYS);
    assert.deepEqual(resolveStaffPermissions(null), PAGE_KEYS);
    assert.deepEqual(resolveStaffPermissions(undefined), PAGE_KEYS);
});

test('explicit Staff permissions, including an empty list, remain restrictive', () => {
    assert.deepEqual(resolveStaffPermissions([]), []);
    assert.deepEqual(resolveStaffPermissions(['dashboard', 'accounts']), ['dashboard', 'accounts']);
});

test('backend PAGE_KEYS stays in sync with sidebar nav items in public/index.html', () => {
    const discovered = discoverSidebarPageKeys();
    assert.deepEqual(discovered, PAGE_KEYS);
    assert.ok(PAGE_KEYS.includes('online-requests'));
    assert.ok(PAGE_KEYS.includes('ucl-report'));
    assert.ok(PAGE_KEYS.includes('tolls'));
    assert.deepEqual(normalizePermissions(['dashboard', 'ucl-report', 'invalid-key']), ['dashboard', 'ucl-report']);
});
