# CSC & BC Apna Hisaab — SQLite Edition (Zero-Install)

Complete local-first **Cash Management, BC/AEPS Banking, CSC Services, Bill Payments, Khatabook, Customer 360 & Invoicing** software built with Node.js, Express, and embedded **SQLite** (`database/data/cash_management.db`).

> **Zero Database Server Required:** Koi Microsoft SQL Server install karne ki zaroorat nahi. App default **`http://localhost:4000`** par chalta hai.

---

## ⚡ 1-Click Install (Naye PC ke liye)

1. GitHub Releases se **`SETUP.bat`** (ya **`INSTALL_SQLITE.bat`**) download karein:
   - `https://github.com/sanjaynag28-jpg/CSC-BC-apna-hisaab/releases/latest`
2. Double-click (ya **Run as Administrator**) karke chalayein:
   - Node.js LTS & dependencies verify/install karta hai
   - Local SQLite database (`database/data/cash_management.db`) + tables + starter accounts auto-create karta hai
   - `.env` me unique random `JWT_SECRET` aur Port `4000` configure karta hai
   - Desktop shortcut banata hai aur browser me **`http://localhost:4000`** kholta hai

---

## 🔒 Security & Network Notes

- **Loopback Auto-Login:** Local desktop convenience ke liye `ALLOW_LOCAL_AUTO_LOGIN=true` default hai (`localhost` / `127.0.0.1` ke liye; proxied requests par kabhi apply nahi hota). Agar shared/public machine par login screen mandatory rakhni ho to `.env` me `ALLOW_LOCAL_AUTO_LOGIN=false` set karein.
- **Multi-PC LAN Sync & LAN Auto-Update:** Settings → Multi-PC 2-Way LAN Sync se Master aur Agent PCs ko strong 6-digit PIN se connect kar sakte hain. Agent PC par Own PC (`cash_management.db`) aur Shared Master (`master_replica.db`) alag-alag files me isolated rehte hain.

---

## 🛠️ Useful Commands

```powershell
# Server start karein (Port 4000)
npm start

# Automated tests chalayein
npm test

# Accounting & DB invariants verify karein
npm run verify
```

Detailed SQLite installation & integrity migration guide ke liye [README_SQLITE.md](README_SQLITE.md) dekhein.
