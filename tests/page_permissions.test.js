const assert = require('node:assert/strict');
const test = require('node:test');

const {
    PAGE_KEYS,
    DEFAULT_STAFF_PERMISSIONS,
    resolveStaffPermissions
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
