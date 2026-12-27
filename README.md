<div align="center">

<a href="https://sanjaynag28-jpg.github.io/CSC-BC-apna-hisaab/">
  <img src="./hero-banner-v2.svg" alt="CSC & BC Apna Hisaab - SQLite Edition" width="100%" />
</a>

<br/><br/>

<a href="https://sanjaynag28-jpg.github.io/CSC-BC-apna-hisaab/"><img src="./download-cta-v2.svg" width="580" alt="Open 1-Click Download Portal" /></a>

<br/>

<sub>🗂️ <a href="https://github.com/sanjaynag28-jpg/CSC-BC-apna-hisaab/releases"><b>All Versions &amp; Releases</b></a> &nbsp;•&nbsp; 📖 <a href="README_SQLITE.md"><b>Detailed SQLite Guide</b></a></sub>

</div>

---

## ⚡ 1-Click Install (Naye PC ke liye)

1. Upar **🌐 OPEN 1-CLICK DOWNLOAD PORTAL** button par click karein (ya [Releases](https://github.com/sanjaynag28-jpg/CSC-BC-apna-hisaab/releases/latest) se **`SETUP.bat`** download karein).
2. Double-click (ya **Run as Administrator**) karke chalayein:
   - Node.js LTS &amp; dependencies verify/install karta hai
   - Local SQLite database (`database/data/cash_management.db`) + tables + starter accounts auto-create karta hai
   - `.env` me unique random `JWT_SECRET` aur Port `4000` configure karta hai
   - Desktop shortcut banata hai aur browser me **`http://localhost:4000`** kholta hai

> [!NOTE]
> **Zero Database Server Required:** Koi Microsoft SQL Server install karne ki zaroorat nahi. App default **`http://localhost:4000`** par chalta hai.

---

## 🔒 Security &amp; Network Notes

- **Loopback Auto-Login:** Local desktop convenience ke liye `ALLOW_LOCAL_AUTO_LOGIN=true` default hai (`localhost` / `127.0.0.1` ke liye; proxied requests par kabhi apply nahi hota). Agar shared/public machine par login screen mandatory rakhni ho to `.env` me `ALLOW_LOCAL_AUTO_LOGIN=false` set karein.
- **Multi-PC LAN Sync &amp; LAN Auto-Update:** Settings → Multi-PC 2-Way LAN Sync se Master aur Agent PCs ko strong 6-digit PIN se connect kar sakte hain. Agent PC par Own PC (`cash_management.db`) aur Shared Master (`master_replica.db`) alag-alag files me isolated rehte hain.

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

Detailed SQLite installation &amp; integrity migration guide ke liye [README_SQLITE.md](README_SQLITE.md) dekhein.
