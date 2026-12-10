// ============================================================================
// CSC & BC Apna Hisaab — Offline Splash Guard Service Worker
// ZERO browser cache: this Service Worker does NOT use the Cache API. It never
// stores any file locally. When localhost:4000 is booting/restarting and Chrome
// hits ERR_CONNECTION_REFUSED, navigation requests display an inline offline
// splash screen instead of "This site can't be reached" and auto-reload once ready!
// ============================================================================

const SPLASH_URL = '/startup-wait.html';

// ZERO browser cache: this Service Worker intentionally does NOT use the Cache API.
// It never stores any file locally. When the server is unreachable it simply
// returns an inline offline-splash HTML so the browser never shows ERR_CONNECTION_REFUSED.

self.addEventListener('install', (event) => {
    // Nothing to cache. Skip waiting and take control immediately.
    event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
    // Clean up any legacy caches left by older versions so no cached copy survives.
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    // Intercept ONLY top-level browser page navigations when network fails;
    // never intercept or cache /api/*, app.js, CSS, or static assets.
    if (req.mode !== 'navigate') return;

    event.respondWith(
        fetch(req).catch(async () => {
            // Network failed — return inline offline-splash HTML (never read from cache).
            return new Response(
                `<!doctype html>
                <html lang="hi">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>Apna Hisaab - Server Start</title>
                    <style>
                        * { box-sizing: border-box; }
                        body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px; background: #020617; color: #e2e8f0; font-family: Arial, sans-serif; text-align: center; }
                        main { width: min(560px, 100%); padding: 30px 26px; border: 1px solid #1e293b; border-radius: 18px; background: #0f172a; box-shadow: 0 20px 60px #0008; }
                        h1 { margin: 0 0 12px; font-size: clamp(20px, 4vw, 28px); }
                        #detail { min-height: 44px; margin: 0 0 20px; color: #cbd5e1; line-height: 1.5; }
                        .track { height: 10px; overflow: hidden; border-radius: 99px; background: #1e293b; }
                        .fill { width: 32%; height: 100%; border-radius: inherit; background: #38bdf8; }
                        .indeterminate { animation: move 1.2s ease-in-out infinite alternate; }
                        .determinate, .complete { transition: width .35s ease; }
                        .complete { background: #10b981; }
                        @keyframes move { from { transform: translateX(-8%); } to { transform: translateX(215%); } }
                        .meta { display: flex; justify-content: space-between; gap: 12px; margin-top: 10px; color: #94a3b8; font-size: 13px; }
                        button { margin-top: 22px; padding: 10px 16px; border: 1px solid #334155; border-radius: 9px; background: #1e293b; color: #e2e8f0; font-weight: 700; cursor: pointer; }
                    </style>
                </head>
                <body>
                    <main aria-live="polite">
                        <h1>Apna Hisaab Server Start Ho Raha Hai...</h1>
                        <p id="detail">Server se connection ka intezar hai. Progress yahan dikhegi; page khud retry karega.</p>
                        <div class="track" role="progressbar" aria-label="Server startup progress">
                            <div id="fill" class="fill indeterminate"></div>
                        </div>
                        <div class="meta"><span id="progressText">Server response ka wait...</span><span id="attemptText">Check 0</span><span id="elapsedText">0s</span></div>
                        <button type="button" onclick="window.retryServerCheck()">Abhi dobara check karein</button>
                    </main>
                    <script>
                        (function () {
                            var startedAt = Date.now();
                            var attempts = 0;
                            var ready = false;
                            var checking = false;
                            var timer = null;
                            var fill = document.getElementById('fill');
                            var detail = document.getElementById('detail');
                            var progressText = document.getElementById('progressText');
                            var attemptText = document.getElementById('attemptText');
                            var elapsedText = document.getElementById('elapsedText');
                            function updateElapsed() {
                                elapsedText.textContent = Math.floor((Date.now() - startedAt) / 1000) + 's';
                            }
                            function pollServer() {
                                if (ready || checking) return;
                                checking = true;
                                attempts += 1;
                                attemptText.textContent = 'Check ' + attempts;
                                fetch('/api/health?t=' + Date.now(), { cache: 'no-store' })
                                    .then(function (response) {
                                        return response.json().catch(function () { return {}; })
                                            .then(function (status) { return { response: response, status: status }; });
                                    })
                                    .then(function (result) {
                                        var status = result.status || {};
                                        var percent = Number(status.progressPct);
                                        if (result.response.ok && status.success) {
                                            ready = true;
                                            fill.className = 'fill complete';
                                            fill.style.width = '100%';
                                            progressText.textContent = 'Server ready: 100%';
                                            detail.textContent = 'Server live ho gaya; app khul rahi hai...';
                                            setTimeout(function () { location.reload(); }, 600);
                                            return;
                                        }
                                        if (Number.isFinite(percent) && percent > 0) {
                                            percent = Math.max(0, Math.min(99, Math.round(percent)));
                                            fill.className = 'fill determinate';
                                            fill.style.width = percent + '%';
                                            progressText.textContent = 'Server boot: ' + percent + '%'
                                                + (status.step ? ' · Step ' + status.step : '');
                                        } else {
                                            fill.className = 'fill indeterminate';
                                            progressText.textContent = 'Server response ka wait...';
                                        }
                                        detail.textContent = status.detail || 'Server abhi start ho raha hai; agla check automatic hoga.';
                                    })
                                    .catch(function () {
                                        fill.className = 'fill indeterminate';
                                        progressText.textContent = 'Connection ka wait...';
                                        detail.textContent = 'Server restart ho raha hai. Connection milte hi page khud refresh hoga.';
                                    })
                                    .finally(function () {
                                        checking = false;
                                        if (!ready) timer = setTimeout(pollServer, 1200);
                                    });
                            }
                            window.retryServerCheck = function () {
                                if (timer) clearTimeout(timer);
                                pollServer();
                            };
                            setInterval(updateElapsed, 1000);
                            pollServer();
                        }());
                    </script>
                </body>
                </html>`,
                { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
            );
        })
    );
});
