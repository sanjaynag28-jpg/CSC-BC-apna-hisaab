# Remaining Project Bug and Security Report

Date: 2026-12-06
Branch: sqlite
Version checked: 1.0.128
Status: Remaining open items after fixes already applied

## Executive Summary

- **Resolved since the earlier report:** package version metadata, SQLite/port documentation, and weak LAN sync PIN handling.
- **Remaining open items:** 1 security configuration issue and 9 production dependency vulnerabilities.
- Automated tests: **64 passed, 0 failed**
- Live health: **PASS**
- Live SQLite integrity: **PASS**
- Foreign-key violations: **0**

## 1. Medium - Loopback Auto-Login is Enabled by Default

### Problem

Loopback auto-login is enabled unless `.env` explicitly contains:

```text
ALLOW_LOCAL_AUTO_LOGIN=false
```

The live server reported loopback auto-login active for `UserID 1`.

### Security Impact

- Browser or HTTP requests classified as loopback can bypass normal login.
- This is suitable only for a trusted desktop-only installation.
- It is unsafe for a shared workstation or a server that can be reached through a LAN/proxy setup.

### Evidence

- [.env.example](.env.example)
- [middleware/auth.js](middleware/auth.js)
- Live startup logs confirmed: `Loopback auto-login active (UserID 1)`

### Required Fix

Choose a secure default for the installation model:

- Set `ALLOW_LOCAL_AUTO_LOGIN=false` for shared, public, or network-exposed deployments.
- Alternatively, change the application default to false and require a separate trusted mode opt-in.
- Add installer behavior that asks the user explicitly before enabling loopback auto-login.
- Make sure installer/generated `.env` files do not silently enable it.

## 2. Medium - Production Dependency Audit Has 9 Moderate Vulnerabilities

### Problem

`npm audit --omit=dev --audit-level=moderate` reports **9 moderate vulnerabilities**:

- `glob` <= 14.0.5: absolute ignore-pattern bypass advisory.
- `minimatch` 7.0.0-11.0.7: denial-of-service and escaping advisories.
- `uuid` < 11.1.1: missing buffer bounds check.

The vulnerable packages are pulled through `exceljs`, `archiver`, ZIP streaming, and archive/glob dependencies.

### Security Impact

- Excel import/export and archive processing may expose denial-of-service or parsing risks.
- The exact exploitability depends on which Excel/archive features are exposed to untrusted files.
- The audit's `npm audit fix --force` suggestion proposes breaking upgrades and requires compatibility testing.

### Evidence

- [package.json](package.json)
- [package-lock.json](package-lock.json)
- NPM audit command: `npm audit --omit=dev --audit-level=moderate`

### Required Fix

1. Check whether newer compatible versions of `exceljs` and `archiver` are available.
2. Upgrade dependencies without changing unrelated packages.
3. Run all Excel import/export tests and archive/download tests.
4. Run `npm audit --omit=dev --audit-level=moderate` again.
5. If direct upgrades cannot resolve transitive advisories, replace vulnerable archive/Excel packages or isolate untrusted file processing.

## Verification of Previously Fixed Items

The following items from the earlier report are no longer open:

- Package metadata now consistently reports `1.0.128`.
- Main [README.md](README.md) now describes SQLite and port `4000`.
- The live LAN sync PIN was replaced with a random 6-digit PIN.
- Weak-PIN validation was added in [routes/sync.js](routes/sync.js).
- Live database integrity and foreign-key checks pass.
