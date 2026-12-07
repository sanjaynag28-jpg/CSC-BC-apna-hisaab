# 📌 CASH MANAGEMENT SYSTEM - PROJECT CODING & UI RULES

## 1. 🔤 TYPOGRAPHY / FONT MANDATE (STRICT RULE - DO NOT CHANGE)
* **PRIMARY & DEFAULT FONT:** **`Segoe UI`**
* **MANDATE:**
  - Pure project me sirf aur sirf **`Segoe UI`** font hi use hoga.
  - Kisi bhi component, modal, table, card, button, receipt ya print document me **koi aur font (jaise Inter, Roboto, Arial, Poppins etc.) primary nahi lagana hai**.
  - Font Stack definition:
    ```css
    font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, "Helvetica Neue", Arial, sans-serif;
    ```
  - User strictly instructed: *"ha yahi font sab jagah use karo isko defolt rakho iske alawa koi aur use nahi hoga ye kahi par likh kar rakh lo , aap baar baar kahi na kahi badal dete ho"*.
  - Any future AI agent or developer MUST respect this rule and NEVER change the default font from `Segoe UI`.

## 2. 🧾 RECEIPT & PRINT INTEGRITY
* Screen preview receipt size can be large for visual readability (`zoom: 1.25` on screen).
* Print templates in `universalPrint` MUST maintain standard paper geometry:
  - Thermal: 72mm width on 80mm roll, zero page margin, `zoom: 1 !important`.
  - A4 / A4 Half: Standard page formatting with exact borders.

## 3. 🎯 MODAL & AUTO-FILL INTEGRITY
* Auto-fill chip (`#bcPhoneChip`, `#cscPhoneChip`, `#bpPhoneChip`) must ALWAYS sit on its own dedicated line (`.autofill-chip-banner`) ABOVE the input fields.
* Never place auto-fill chips inside label headers where they could push inputs down or break horizontal column alignment.

## 4. 🧩 MODULE ISOLATION MAP (UPDATE SAFETY)
Ek feature ka update doosre feature ka code na tode. Har cheez apne module me rahegi:

| Module | Owner files | Rule |
|---|---|---|
| Startup / PC-on boot | `scripts/silent-launch.ps1`, `utils/open_browser.ps1`, `utils/windows_autostart.js`, `utils/startupStatus.js`, `public/startup-wait.html`, `server-supervisor.bat`, `start-hidden.vbs`, `open-app.vbs` | Boot/progress changes sirf in files me. Har launcher `-WindowStyle Hidden` ya VBS `Run ..., 0` use karega - koi visible CMD/PowerShell window nahi. |
| LAN Sync | `utils/lanSync.js`, `routes/sync.js`, `public/js/lan-sync.js`, `utils/requestContext.js`, `middleware/auth.js` (sync user context) | Sync protocol/queue changes sirf yahan. UI badge `public/js/lan-sync.js` me. |
| License | `utils/licenseManager.js`, `routes/license.js`, `public/js/license-ui.js`, `config/licenses.json`, `scripts/license_control_wizard.ps1`, `LICENSE_MASTER_WIZARD.bat`, `ADMIN_CONTROL_PANEL.bat` | License text/config save me U+FFFD (broken character) kabhi save nahi hoga. `config/licenses.json` live file hai - delete nahi karna. |
| Auto Update | `utils/autoUpdater.js`, `public/js/update-wizard.js`, `version.json`, `package.json` | Release/version changes sirf yahan. `critical` default `false` rahega. |
| UI Shell / Screens | `public/index.html` (shell only), `public/app.js` (core app), `public/js/*` (feature modules), `public/style.css` | Naya feature apni alag `public/js/<feature>.js` file me. `index.html` me sirf script tag add karo. |
| Backend routes / DB | `routes/*.js`, `database/`, `middleware/`, `utils/` | Route apne hi file me. Cross-module DB change se pehle `npm test` zaroor chalao. |

**Golden rule:** Kisi bhi module ko chhedne ke baad `npm test` chalana compulsory hai. `backups/app.js.golden.bak` ko kabhi delete/overwrite nahi karna.
