/* ============================================================================
   TOLLS SUITE — Complete Multi-Tab Workspace (14 Tools, 100% Local / Offline)
   ============================================================================ */
(function () {
    'use strict';

    const TOLL_CATEGORIES = [
        {
            id: 'pdf',
            label: '📄 PDF TOOLS',
            tools: [
                { id: 'pdf_create', icon: '📄', name: 'PDF CREATE', help: 'Title aur text enter karke seedha A4 PDF banayein aur download karein.' },
                { id: 'pdf_merge', icon: '🔗', name: 'PDF MERGE', help: 'Ek se zyada PDF files chunein, order check karein, aur Merge par click karein.' },
                { id: 'pdf_compress', icon: '📦', name: 'PDF COMPRESS', help: 'PDF file select karein aur size kam karne ke liye quality mode chun kar Compress karein.' },
                { id: 'pdf_to_jpeg', icon: '🖼️', name: 'PDF TO JPEG', help: 'PDF ke har page ko high-quality JPEG image mein convert aur download karein.' },
                { id: 'page_to_pdf', icon: '📑', name: 'PAGE TO PDF', help: 'PDF mein se sirf chune hue pages (jaise 1,3,5-7) nikaal kar naya PDF banayein.' },
                { id: 'image_to_pdf', icon: '🖼️', name: 'IMAGE TO PDF', help: 'Images ya PDFs upload karke Smart Compiler mein rearrange aur compile karein.' }
            ]
        },
        {
            id: 'photo',
            label: '🖼️ Photo Tool',
            tools: [
                { id: 'photo_print', icon: '🖨️', name: 'PHOTO PRINT', help: 'Passport photos upload ya Ctrl+V paste karein, layout chunein (3×7, 6×7, 1×7) aur print karein.' },
                { id: 'aadhaar_print', icon: '🪪', name: 'ADHAAR PRINT', help: 'eAadhaar PDF (password ke saath) ya photo upload karke Front+Back A4 print nikaalein.' },
                { id: 'whatsapp_print', icon: '🖼️', name: 'WHATSAPP PRINT', help: 'Front aur Back photos upload karke rotate, crop, colour adjust, combine, download ya print karein.' },
                { id: 'id_print', icon: '🪪', name: 'ID PRINT', help: 'ID Card Print Studio Pro mein Front/Back scan upload karke margins aur filters ke saath print karein.' }
            ]
        },
        {
            id: 'pwd',
            label: '🔑 Password Finder',
            tools: [
                { id: 'aadhaar_pwd', icon: '🔑', name: 'AADHAAR PWD', help: 'Protected Aadhaar PDF ka password (Name ke 4 letters + Birth Year) auto-find aur unlock karein.' },
                { id: 'pan_pwd', icon: '🆔', name: 'PAN PWD', help: 'Protected PAN Card PDF ka password (DDMMYYYY) smart search se find aur unlock karein.' }
            ]
        },
        {
            id: 'pac',
            label: '📋 PAC CODE',
            tools: [
                { id: 'pac_code', icon: '📋', name: 'PAC CODE', help: 'Apne local SQLite PAC stock se agla Available PAC ek click mein copy aur Used mark karein.' }
            ]
        },
        {
            id: 'agri',
            label: '🌾 AGRI CARD',
            tools: [
                { id: 'agri_card', icon: '🌾', name: 'AGRI STACK CARD', help: 'Farmer PDF ya details bhar kar Front & Back Agri Stack PVC Card print karein.' }
            ]
        }
    ];

    const ALL_TOOLS = {};
    TOLL_CATEGORIES.forEach(c => c.tools.forEach(t => { ALL_TOOLS[t.id] = t; }));
    const DISABLED_TOLL_TOOLS = new Set(['pac_code']);

    const state = {
        initialized: false,
        sidebarCollapsed: false,
        collapsedCats: TOLL_CATEGORIES.reduce((collapsed, category) => {
            collapsed[category.id] = true;
            return collapsed;
        }, {}),
        openTabs: [],
        activeTab: null,
        // Tool states
        pdfCreateTitle: 'Document',
        pdfCreateContent: '',
        pdfCreateName: '',
        pdfCreateSize: 'a4',
        pdfCreateOrient: 'p',
        pdfCreateFontSize: 11,
        pdfCreateAlign: 'left',
        pdfCreateImages: [],
        mergeFiles: [],
        mergeOutName: 'Merged_Document',
        compressFile: null,
        compressPages: 0,
        compressQual: 65,
        compressScale: 1.4,
        compressResult: null,
        pdfToJpegFile: null,
        pdfToJpegPages: 0,
        pdfToJpegScale: 2.0,
        pdfToJpegFmt: 'jpeg',
        pdfToJpegImages: [],
        extractFile: null,
        extractTotalPages: 0,
        extractSelected: new Set(),
        extractThumbs: [],
        extractRangeStr: '',
        extractOutName: 'Extracted_Pages',
        scMode: 'original',
        scOrient: 'auto',
        scMargin: 10,
        scOutName: 'Compiled_Document',
        scPages: [],
        ppLayout: '21',
        ppCopies: 3,
        ppSlots: [],
        ppSelectedIdx: null,
        apImage: null,
        apCrop: null,
        apZoom: 1,
        apPreset: '',
        wpFront: { src: null, originalSrc: null, angle: 0, brightness: 100, contrast: 100, saturation: 100, cropSelection: null, cropMode: false, cropStart: null },
        wpBack: { src: null, originalSrc: null, angle: 0, brightness: 100, contrast: 100, saturation: 100, cropSelection: null, cropMode: false, cropStart: null },
        wpLayout: 'left-right',
        wpGap: 10,
        wpCombinedDataUrl: null,
        wpCombinedBytes: 0,
        wpSizeMode: 'original',
        wpCustomKb: 500,
        pwdStopFlag: false,
        pacSubTab: 'dashboard',
        pacData: [],
        pacStats: { available: 0, hold: 0, total: 0, used: 0 },
        pacLastFetched: null,
        pacUseHoldFirst: false,
        pacSearchUsed: '',
        pacStartUsed: '',
        pacEndUsed: '',
        pacSearchHold: '',
        pacSearchAdded: '',
        pacFilterAdded: 'all',
        pacRevealedIds: new Set(),
        pacSelectedIds: new Set(),
        pacVisibleIds: [],
        pacSoundVol: parseFloat(localStorage.getItem('pac_sound_vol') ?? '0.6'),
        pacSoundMuted: localStorage.getItem('pac_sound_muted') === '1'
    };

    function escTolls(v) {
        if (v === null || v === undefined) return '';
        return String(v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    const loadedScripts = new Set();
    function loadScriptOnce(url) {
        if (loadedScripts.has(url)) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = url;
            s.onload = () => { loadedScripts.add(url); resolve(); };
            s.onerror = () => reject(new Error('Library load failed (check internet): ' + url));
            document.head.appendChild(s);
        });
    }

    async function ensureLibs(names) {
        const tasks = [];
        if (names.includes('jspdf') && !window.jspdf) {
            tasks.push(loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'));
        }
        if (names.includes('pdflib') && !window.PDFLib) {
            tasks.push(loadScriptOnce('https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js'));
        }
        if (names.includes('pdfjs') && !window.pdfjsLib) {
            const pdfCdns = [
                {
                    lib: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
                    worker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
                },
                {
                    lib: 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js',
                    worker: 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js'
                },
                {
                    lib: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
                    worker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js'
                }
            ];
            tasks.push((async () => {
                let lastErr = null;
                for (const cdn of pdfCdns) {
                    try {
                        await loadScriptOnce(cdn.lib);
                        if (window.pdfjsLib) {
                            window.pdfjsLib.GlobalWorkerOptions.workerSrc = cdn.worker;
                            return;
                        }
                    } catch (e) {
                        lastErr = e;
                    }
                }
                throw lastErr || new Error('PDF.js library load nahi ho saki');
            })());
        }
        await Promise.all(tasks);
    }

    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
    }

    function fileToDataUrl(file) {
        return new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = () => reject(new Error('File read error'));
            r.readAsDataURL(file);
        });
    }

    function renderShell() {
        const root = document.getElementById('page-tolls');
        if (!root) return;

        root.innerHTML = `
            <div class="tolls-topbar">
                <div class="tolls-topbar-left">
                    <button type="button" class="tolls-sidebar-toggle" id="tollsSidebarToggleBtn" title="Toggle Tools Sidebar">◀</button>
                    <div class="tolls-brand-title">🔧 Tolls</div>
                </div>
                <div class="tolls-topbar-right">
                    <span class="tolls-pill-badge">⚡ 14 Tools Ready (Local Offline)</span>
                    <button type="button" class="tolls-top-btn" onclick="TollsApp.closeAllTabs()">✕ Close Tabs</button>
                </div>
            </div>
            <div class="tolls-body">
                <aside class="tolls-sidebar ${state.sidebarCollapsed ? 'collapsed' : ''}" id="tollsSidebar">
                    <div class="tolls-sidebar-hdr">📂 TOOLS</div>
                    <div id="tollsSidebarList"></div>
                </aside>
                <div class="tolls-main-col">
                    <div class="tolls-tabbar">
                        <button type="button" class="tolls-tab-nav" onclick="document.getElementById('tollsTabsScroll').scrollBy({left:-160,behavior:'smooth'})">◀</button>
                        <div class="tolls-tabs-scroll" id="tollsTabsScroll"></div>
                        <button type="button" class="tolls-tab-nav" onclick="document.getElementById('tollsTabsScroll').scrollBy({left:160,behavior:'smooth'})">▶</button>
                        <button type="button" class="tolls-close-all-btn" onclick="TollsApp.closeAllTabs()">✕ All</button>
                    </div>
                    <div class="tolls-tool-hdr">
                        <h5 id="tollsActiveTitle">🔧 TOOLS</h5>
                        <button type="button" class="tolls-help-btn" onclick="TollsApp.showHelp()">❓ How to use / कैसे यूज़ करें?</button>
                    </div>
                    <div class="tolls-workspace" id="tollsWorkspace"></div>
                </div>
            </div>
        `;

        document.getElementById('tollsSidebarToggleBtn').onclick = () => {
            state.sidebarCollapsed = !state.sidebarCollapsed;
            document.getElementById('tollsSidebar').classList.toggle('collapsed', state.sidebarCollapsed);
            document.getElementById('tollsSidebarToggleBtn').textContent = state.sidebarCollapsed ? '▶' : '◀';
        };

        renderSidebar();
        renderTabs();
        renderActiveWorkspace();
    }

    function renderSidebar() {
        const container = document.getElementById('tollsSidebarList');
        if (!container) return;
        container.innerHTML = TOLL_CATEGORIES.map(cat => {
            const isClosed = !!state.collapsedCats[cat.id];
            return `
                <div class="tolls-cat-group">
                    <button type="button" class="tolls-cat-btn" onclick="TollsApp.toggleCat('${cat.id}')">
                        <span>${escTolls(cat.label)}</span>
                        <span>${isClosed ? '▶' : '▼'}</span>
                    </button>
                    <div class="tolls-cat-items ${isClosed ? 'closed' : ''}">
                        ${cat.tools.map(t => `
                            <button type="button" class="tolls-tool-btn ${state.activeTab === t.id ? 'active' : ''}" ${DISABLED_TOLL_TOOLS.has(t.id) ? 'disabled aria-disabled="true" title="Temporarily disabled in Tolls"' : ''} onclick="TollsApp.openTool('${t.id}')">
                                <span>${t.icon}</span>
                                <span>${escTolls(t.name)}</span>
                            </button>
                        `).join('')}
                    </div>
                </div>
            `;
        }).join('');
    }

    function renderTabs() {
        const wrap = document.getElementById('tollsTabsScroll');
        if (!wrap) return;
        const tabbar = wrap.closest('.tolls-tabbar');
        if (tabbar) tabbar.style.display = state.openTabs.length ? '' : 'none';
        wrap.innerHTML = state.openTabs.map(id => {
            const t = ALL_TOOLS[id];
            if (!t) return '';
            return `
                <div class="tolls-tab ${state.activeTab === id ? 'active' : ''}" onclick="TollsApp.openTool('${id}')">
                    <span>${t.icon} ${escTolls(t.name)}</span>
                    <button type="button" class="tolls-tab-close" onclick="event.stopPropagation(); TollsApp.closeTab('${id}')">✕</button>
                </div>
            `;
        }).join('');
    }

    function renderActiveWorkspace() {
        const ws = document.getElementById('tollsWorkspace');
        const titleEl = document.getElementById('tollsActiveTitle');
        if (ws) ws.onpaste = null;
        if (!ws || !titleEl) return;

        const t = ALL_TOOLS[state.activeTab];
        if (!t) {
            titleEl.textContent = '🔧 TOLLS WORKSPACE';
            ws.className = 'tolls-workspace';
            ws.innerHTML = `
                <div style="text-align:center;padding:56px 20px;color:#64748b;">
                    <div style="font-size:44px;margin-bottom:10px;">🧰</div>
                    <h3 style="margin:0 0 6px;color:#0f172a;">Koi Tool Khula Nahi Hai</h3>
                    <p style="font-size:13px;">Left sidebar mein se kisi bhi tool par click karke kaam shuru karein.</p>
                </div>
            `;
            return;
        }

        titleEl.textContent = `${t.icon} ${t.name}`;
        ws.className = (t.id === 'id_print' || t.id === 'agri_card') ? 'tolls-workspace no-pad' : 'tolls-workspace';

        const renderers = {
            pdf_create: renderPdfCreate,
            pdf_merge: renderPdfMerge,
            pdf_compress: renderPdfCompress,
            pdf_to_jpeg: renderPdfToJpeg,
            page_to_pdf: renderPageToPdf,
            image_to_pdf: renderImageToPdf,
            photo_print: renderPhotoPrint,
            aadhaar_print: renderAadhaarPrint,
            whatsapp_print: renderWhatsappPrint,
            id_print: () => { ws.innerHTML = `<iframe src="id-card-print.html" style="width:100%;height:100%;border:none;display:block;"></iframe>`; },
            agri_card: () => { ws.innerHTML = `<iframe src="/agri-card-tool.html" style="width:100%;height:100%;border:none;display:block;"></iframe>`; },
            aadhaar_pwd: () => renderPwdFinder(ws, 'aadhaar'),
            pan_pwd: () => renderPwdFinder(ws, 'pan'),
            pac_code: renderPacCodeTool
        };
        (renderers[t.id] || (() => {}))(ws);
    }

    // ------------------------------------------------------------------------
    // SHARED PDF UTILITIES
    // ------------------------------------------------------------------------
    function formatBytes(bytes) {
        const b = Number(bytes) || 0;
        if (b < 1024) return `${b} B`;
        if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
        return `${(b / (1024 * 1024)).toFixed(2)} MB`;
    }

    function bindDropzone(el, onFiles) {
        if (!el) return;
        el.ondragover = (e) => { e.preventDefault(); el.classList.add('dragover'); };
        el.ondragleave = () => el.classList.remove('dragover');
        el.ondrop = (e) => {
            e.preventDefault();
            el.classList.remove('dragover');
            const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
            if (files.length) onFiles(files);
        };
    }

    function showPdfPasswordModal(label = 'PDF', isWrong = false) {
        return new Promise((resolve) => {
            const old = document.getElementById('tollsPdfPwdModal');
            if (old) old.remove();

            const overlay = document.createElement('div');
            overlay.id = 'tollsPdfPwdModal';
            overlay.className = 'tolls-pwd-backdrop';
            overlay.innerHTML = `
                <div class="tolls-pwd-card" role="dialog" aria-modal="true" aria-label="PDF Password">
                    <h3 class="tolls-pwd-title">🔒 PDF Password Enter Karein</h3>
                    <p class="tolls-pwd-sub">
                        <b>${escTolls(label)}</b> password-protected hai.<br>
                        eAadhaar ke liye: Name ke pehle 4 CAPITAL akshar + Birth Year (jaise <code>AMIT1995</code>).
                    </p>
                    ${isWrong ? `<div class="tolls-pwd-err">❌ Galat password! Dobara sahi password daalein.</div>` : ''}
                    <div class="tolls-pwd-input-wrap">
                        <input type="password" id="tollsPdfPwdInput" placeholder="Password daalein..." autocomplete="off" />
                        <button type="button" class="tolls-pwd-eye" id="tollsPdfPwdEye" title="Show/Hide Password">👁️</button>
                    </div>
                    <div class="tolls-pwd-actions">
                        <button type="button" class="tolls-btn tolls-btn-gray" id="tollsPdfPwdCancel">Cancel</button>
                        <button type="button" class="tolls-btn tolls-btn-orange" id="tollsPdfPwdSubmit">🔓 Unlock PDF</button>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);

            const input = document.getElementById('tollsPdfPwdInput');
            const eye = document.getElementById('tollsPdfPwdEye');
            const cancelBtn = document.getElementById('tollsPdfPwdCancel');
            const submitBtn = document.getElementById('tollsPdfPwdSubmit');

            const cleanup = (val) => {
                document.removeEventListener('keydown', onKey);
                overlay.remove();
                resolve(val);
            };
            const onKey = (e) => {
                if (e.key === 'Escape') cleanup(null);
                else if (e.key === 'Enter') {
                    e.preventDefault();
                    const v = (input.value || '').trim();
                    if (v) cleanup(v);
                }
            };
            document.addEventListener('keydown', onKey);

            eye.onclick = () => {
                input.type = input.type === 'password' ? 'text' : 'password';
                eye.textContent = input.type === 'password' ? '👁️' : '🙈';
                input.focus();
            };
            cancelBtn.onclick = () => cleanup(null);
            overlay.onclick = (e) => { if (e.target === overlay) cleanup(null); };
            submitBtn.onclick = () => {
                const v = (input.value || '').trim();
                if (!v) {
                    input.focus();
                    return;
                }
                cleanup(v);
            };
            setTimeout(() => { if (input) input.focus(); }, 30);
        });
    }

    function showAadhaarPdfPasswordModal(_label = 'eAadhaar PDF', isWrong = false) {
        return new Promise((resolve) => {
            const old = document.getElementById('tollsAadhaarPdfPwdModal');
            if (old) old.remove();

            const overlay = document.createElement('div');
            overlay.id = 'tollsAadhaarPdfPwdModal';
            overlay.className = 'tolls-pwd-backdrop ap-pwd-backdrop';
            overlay.innerHTML = `
                <div class="ap-pwd-card" role="dialog" aria-modal="true" aria-label="PDF Password Dalein">
                    <div class="ap-pwd-icon">🔐</div>
                    <h3 class="ap-pwd-title">PDF Password Dalein</h3>
                    <p class="ap-pwd-sub">
                        Yeh PDF password protected hai.<br>
                        eAadhaar ka default password hota hai:
                    </p>
                    <div class="ap-pwd-hint">
                        <div>🔑 <b>Format:</b> Naam ke pehle 4 CAPITAL letters + Janam Saal</div>
                        <div>📌 <b>Example:</b> Rahul Kumar → <b>RAHU1990</b></div>
                        <div>📌 <b>Example:</b> Priya Sharma → <b>PRIY2001</b></div>
                    </div>
                    ${isWrong ? '<div class="ap-pwd-error" role="alert">❌ Galat password. Dobara try karein.</div>' : ''}
                    <input type="text" id="tollsAadhaarPdfPwdInput" placeholder="Password yahan dalein" autocomplete="off" autocapitalize="characters" spellcheck="false" />
                    <div class="ap-pwd-actions">
                        <button type="button" class="ap-pwd-cancel" id="tollsAadhaarPdfPwdCancel">Raddh Karein</button>
                        <button type="button" class="ap-pwd-submit" id="tollsAadhaarPdfPwdSubmit">🔓 Kholein</button>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);

            const input = document.getElementById('tollsAadhaarPdfPwdInput');
            const cancelBtn = document.getElementById('tollsAadhaarPdfPwdCancel');
            const submitBtn = document.getElementById('tollsAadhaarPdfPwdSubmit');
            const cleanup = (value) => {
                document.removeEventListener('keydown', onKey);
                overlay.remove();
                resolve(value);
            };
            input.addEventListener('input', () => {
                const value = input.value;
                const cursor = input.selectionStart;
                const uppercase = value.toUpperCase();
                if (value !== uppercase) {
                    input.value = uppercase;
                    if (cursor !== null) {
                        const nextCursor = value.slice(0, cursor).toUpperCase().length;
                        input.setSelectionRange(nextCursor, nextCursor);
                    }
                }
            });
            const submit = () => {
                const value = (input.value || '').trim().toUpperCase();
                if (!value) {
                    input.focus();
                    return;
                }
                cleanup(value);
            };
            const onKey = (event) => {
                if (event.key === 'Escape') cleanup(null);
                else if (event.key === 'Enter') {
                    event.preventDefault();
                    submit();
                }
            };
            document.addEventListener('keydown', onKey);
            cancelBtn.onclick = () => cleanup(null);
            submitBtn.onclick = submit;
            overlay.onclick = (event) => {
                if (event.target === overlay) cleanup(null);
            };
            setTimeout(() => input.focus(), 30);
        });
    }

    function isPdfPasswordError(err) {
        if (!err) return false;
        return err.name === 'PasswordException' || /password/i.test(String(err.message || ''));
    }

    async function loadPdfJsWithRetry(buf, label = 'PDF', passwordPrompt = showPdfPasswordModal) {
        await ensureLibs(['pdfjs']);
        let useDisableWorker = false;
        const openDoc = async (password) => {
            const opts = { data: buf.slice(0) };
            if (password) opts.password = password;
            if (useDisableWorker) opts.disableWorker = true;
            return await window.pdfjsLib.getDocument(opts).promise;
        };

        try {
            return await openDoc();
        } catch (err) {
            if (!isPdfPasswordError(err)) {
                // Retry once without web worker (in case CDN worker script failed/blocked)
                useDisableWorker = true;
                try {
                    return await openDoc();
                } catch (err2) {
                    if (!isPdfPasswordError(err2)) throw err2;
                }
            }
            let isWrong = false;
            while (true) {
                const pwd = await passwordPrompt(label, isWrong);
                if (!pwd) return null;
                try {
                    return await openDoc(pwd);
                } catch (pErr) {
                    if (!isPdfPasswordError(pErr) && !useDisableWorker) {
                        useDisableWorker = true;
                        try {
                            return await openDoc(pwd);
                        } catch (pErr2) {
                            if (!isPdfPasswordError(pErr2)) throw pErr2;
                        }
                    }
                    isWrong = true;
                }
            }
        }
    }

    function transformImageToDataUrl(src, { rot = 0, format = 'JPEG', quality = 0.92, maxDim = 0 }) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
                let w = img.naturalWidth || 800;
                let h = img.naturalHeight || 600;
                if (maxDim > 0 && Math.max(w, h) > maxDim) {
                    const s = maxDim / Math.max(w, h);
                    w = Math.round(w * s);
                    h = Math.round(h * s);
                }
                const swap = rot === 90 || rot === 270;
                const cvs = document.createElement('canvas');
                cvs.width = swap ? h : w;
                cvs.height = swap ? w : h;
                const ctx = cvs.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, cvs.width, cvs.height);
                ctx.save();
                ctx.translate(cvs.width / 2, cvs.height / 2);
                ctx.rotate((rot * Math.PI) / 180);
                ctx.drawImage(img, -w / 2, -h / 2, w, h);
                ctx.restore();
                const mime = format === 'PNG' ? 'image/png' : 'image/jpeg';
                resolve({ dataUrl: cvs.toDataURL(mime, quality), width: cvs.width, height: cvs.height });
            };
            img.onerror = () => reject(new Error('Image load failed'));
            img.src = src;
        });
    }

    // ------------------------------------------------------------------------
    // 1. PDF CREATE (Pro Document Builder + Live Preview)
    // ------------------------------------------------------------------------
    function updatePdfCreateLivePreview() {
        const titleEl = document.getElementById('tPdfTitle');
        const contEl = document.getElementById('tPdfContent');
        const pTitle = document.getElementById('tPdfPrevTitle');
        const pBody = document.getElementById('tPdfPrevBody');
        const pPaper = document.getElementById('tPdfPrevPaper');
        const stats = document.getElementById('tPdfCreateStats');
        if (!titleEl || !contEl) return;
        const txt = contEl.value || '';
        const words = txt.trim() ? txt.trim().split(/\s+/).length : 0;
        if (stats) stats.textContent = `Words: ${words} · Chars: ${txt.length} · Size: ${state.pdfCreateSize.toUpperCase()} (${state.pdfCreateOrient === 'l' ? 'Landscape' : 'Portrait'})`;
        if (pTitle) pTitle.textContent = titleEl.value.trim() || 'Document';
        if (pBody) {
            pBody.textContent = txt || 'Yahan aapke PDF document ka live preview dikhega...';
            pBody.style.fontSize = Math.max(9, state.pdfCreateFontSize - 1) + 'px';
            pBody.style.textAlign = state.pdfCreateAlign;
            pBody.style.opacity = txt ? '1' : '0.45';
        }
        if (pPaper) {
            pPaper.className = 'pdf-a4-paper' + (state.pdfCreateOrient === 'l' ? ' landscape' : '');
        }
    }

    async function buildCreatedPdfDoc() {
        await ensureLibs(['jspdf']);
        const { jsPDF } = window.jspdf;
        const title = (state.pdfCreateTitle || '').trim() || 'Document';
        const content = state.pdfCreateContent || '';
        const doc = new jsPDF({ orientation: state.pdfCreateOrient, unit: 'mm', format: state.pdfCreateSize });
        const pageW = doc.internal.pageSize.getWidth();
        const pageH = doc.internal.pageSize.getHeight();
        const margin = 15;
        const maxW = pageW - margin * 2;
        doc.setFontSize(Math.min(22, state.pdfCreateFontSize + 5));
        doc.setFont('helvetica', 'bold');
        const titleX = state.pdfCreateAlign === 'center' ? pageW / 2 : margin;
        doc.text(title, titleX, 20, { align: state.pdfCreateAlign === 'center' ? 'center' : 'left' });
        doc.setDrawColor(203, 213, 225);
        doc.line(margin, 24, pageW - margin, 24);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(state.pdfCreateFontSize);
        let y = 32;
        const lineH = Math.max(5, Math.round(state.pdfCreateFontSize * 0.52));
        const lines = doc.splitTextToSize(content, maxW);
        for (const line of lines) {
            if (y > pageH - 18) { doc.addPage(); y = 18; }
            const lx = state.pdfCreateAlign === 'center' ? pageW / 2 : margin;
            doc.text(line, lx, y, { align: state.pdfCreateAlign === 'center' ? 'center' : 'left', maxWidth: maxW });
            y += lineH;
        }
        for (const rawImgSrc of state.pdfCreateImages) {
            const isPng = /^data:image\/png/i.test(rawImgSrc);
            const norm = isPng ? null : await transformImageToDataUrl(rawImgSrc, { rot: 0, format: 'JPEG', quality: 0.92, maxDim: 1600 });
            const imgSrc = norm ? norm.dataUrl : rawImgSrc;
            const props = doc.getImageProperties(imgSrc);
            const fmt = isPng ? 'PNG' : 'JPEG';
            const imgW = Math.min(maxW, 120);
            const imgH = imgW * ((props.height || 100) / (props.width || 100));
            if (y + imgH > pageH - 15) { doc.addPage(); y = 18; }
            doc.addImage(imgSrc, fmt, margin, y + 4, imgW, Math.min(imgH, pageH - 30));
            y += imgH + 10;
        }
        return { doc, fname: ((state.pdfCreateName || '').trim() || title).replace(/\.pdf$/i, '') + '.pdf' };
    }

    function renderPdfCreate(ws) {
        ws.innerHTML = `
            <div class="pdf-studio-wrap pdf-two-col">
                <div class="pdf-card">
                    <div class="pdf-row-2">
                        <div class="tolls-form-group">
                            <label class="tolls-form-label">Document Title</label>
                            <input type="text" id="tPdfTitle" value="${escTolls(state.pdfCreateTitle)}" />
                        </div>
                        <div class="tolls-form-group">
                            <label class="tolls-form-label">File name (optional)</label>
                            <input type="text" id="tPdfName" value="${escTolls(state.pdfCreateName)}" placeholder="Document" />
                        </div>
                    </div>
                    <div class="pdf-row-4">
                        <div class="tolls-form-group">
                            <label class="tolls-form-label">Page Size</label>
                            <select id="tPdfSize">
                                <option value="a4" ${state.pdfCreateSize === 'a4' ? 'selected' : ''}>A4</option>
                                <option value="letter" ${state.pdfCreateSize === 'letter' ? 'selected' : ''}>Letter</option>
                                <option value="legal" ${state.pdfCreateSize === 'legal' ? 'selected' : ''}>Legal</option>
                            </select>
                        </div>
                        <div class="tolls-form-group">
                            <label class="tolls-form-label">Orientation</label>
                            <select id="tPdfOrient">
                                <option value="p" ${state.pdfCreateOrient === 'p' ? 'selected' : ''}>Portrait</option>
                                <option value="l" ${state.pdfCreateOrient === 'l' ? 'selected' : ''}>Landscape</option>
                            </select>
                        </div>
                        <div class="tolls-form-group">
                            <label class="tolls-form-label">Font Size</label>
                            <select id="tPdfFont">
                                <option value="10" ${state.pdfCreateFontSize === 10 ? 'selected' : ''}>10 pt</option>
                                <option value="11" ${state.pdfCreateFontSize === 11 ? 'selected' : ''}>11 pt</option>
                                <option value="12" ${state.pdfCreateFontSize === 12 ? 'selected' : ''}>12 pt</option>
                                <option value="14" ${state.pdfCreateFontSize === 14 ? 'selected' : ''}>14 pt</option>
                            </select>
                        </div>
                        <div class="tolls-form-group">
                            <label class="tolls-form-label">Align</label>
                            <select id="tPdfAlign">
                                <option value="left" ${state.pdfCreateAlign === 'left' ? 'selected' : ''}>Left</option>
                                <option value="center" ${state.pdfCreateAlign === 'center' ? 'selected' : ''}>Center</option>
                            </select>
                        </div>
                    </div>
                    <div class="tolls-form-group">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                            <label class="tolls-form-label" style="margin:0;">Content</label>
                            <span id="tPdfCreateStats" style="font-size:11px;color:#64748b;font-weight:600;"></span>
                        </div>
                        <textarea id="tPdfContent" rows="9" placeholder="Enter text to create PDF...">${escTolls(state.pdfCreateContent)}</textarea>
                    </div>
                    <div class="tolls-form-group">
                        <label class="tolls-form-label">Attach Images (optional)</label>
                        <div class="tolls-dropzone" style="padding:8px 12px;">
                            <label class="tolls-btn tolls-btn-gray" style="padding:5px 10px;font-size:12px;">🖼️ Add Image<input type="file" id="tPdfImgIn" accept="image/*" multiple hidden></label>
                            <span style="font-size:12px;color:#64748b;">${state.pdfCreateImages.length ? state.pdfCreateImages.length + ' image(s) attached' : 'No image attached'}</span>
                        </div>
                        ${state.pdfCreateImages.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
                            ${state.pdfCreateImages.map((im, i) => `<div style="position:relative;border:1px solid #cbd5e1;border-radius:6px;padding:2px;background:#fff;">
                                <img src="${im}" style="width:52px;height:52px;object-fit:cover;border-radius:4px;display:block;" />
                                <button type="button" onclick="TollsApp.removePdfCreateImg(${i})" style="position:absolute;top:-5px;right:-5px;width:18px;height:18px;border-radius:50%;border:none;background:#dc2626;color:#fff;font-size:10px;cursor:pointer;">✕</button>
                            </div>`).join('')}
                        </div>` : ''}
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button type="button" class="tolls-btn tolls-btn-blue" id="tPdfCreateBtn">📄 Create &amp; Download PDF</button>
                        <button type="button" class="tolls-btn tolls-btn-green" id="tPdfPreviewBtn">👁️ Print / Preview PDF</button>
                        <button type="button" class="tolls-btn tolls-btn-gray" onclick="TollsApp.resetPdfCreate()">🧹 Reset</button>
                    </div>
                </div>
                <div class="pdf-card">
                    <div style="font-size:12.5px;font-weight:700;color:#334155;margin-bottom:10px;">Live Page Preview</div>
                    <div class="pdf-create-preview">
                        <div class="pdf-a4-paper" id="tPdfPrevPaper">
                            <div id="tPdfPrevTitle" style="font-size:16px;font-weight:700;border-bottom:1px solid #cbd5e1;padding-bottom:6px;margin-bottom:10px;color:#0f172a;"></div>
                            <div id="tPdfPrevBody" style="white-space:pre-wrap;line-height:1.5;color:#1e293b;"></div>
                            ${state.pdfCreateImages.map(im => `<img src="${im}" style="max-width:100%;margin-top:10px;border-radius:4px;" />`).join('')}
                        </div>
                    </div>
                </div>
            </div>
        `;

        document.getElementById('tPdfTitle').oninput = (e) => { state.pdfCreateTitle = e.target.value; updatePdfCreateLivePreview(); };
        document.getElementById('tPdfName').oninput = (e) => { state.pdfCreateName = e.target.value; };
        document.getElementById('tPdfContent').oninput = (e) => { state.pdfCreateContent = e.target.value; updatePdfCreateLivePreview(); };
        document.getElementById('tPdfSize').onchange = (e) => { state.pdfCreateSize = e.target.value; updatePdfCreateLivePreview(); };
        document.getElementById('tPdfOrient').onchange = (e) => { state.pdfCreateOrient = e.target.value; updatePdfCreateLivePreview(); };
        document.getElementById('tPdfFont').onchange = (e) => { state.pdfCreateFontSize = parseInt(e.target.value, 10) || 11; updatePdfCreateLivePreview(); };
        document.getElementById('tPdfAlign').onchange = (e) => { state.pdfCreateAlign = e.target.value; updatePdfCreateLivePreview(); };
        document.getElementById('tPdfImgIn').onchange = async (e) => {
            const files = Array.from(e.target.files || []);
            for (const f of files) state.pdfCreateImages.push(await fileToDataUrl(f));
            e.target.value = '';
            renderPdfCreate(ws);
        };
        document.getElementById('tPdfCreateBtn').onclick = async () => {
            const btn = document.getElementById('tPdfCreateBtn');
            btn.disabled = true;
            try {
                const { doc, fname } = await buildCreatedPdfDoc();
                doc.save(fname);
            } catch (e) {
                alert(e.message);
            } finally {
                btn.disabled = false;
            }
        };
        document.getElementById('tPdfPreviewBtn').onclick = async () => {
            const btn = document.getElementById('tPdfPreviewBtn');
            btn.disabled = true;
            try {
                const { doc } = await buildCreatedPdfDoc();
                const url = URL.createObjectURL(doc.output('blob'));
                window.open(url, '_blank');
            } catch (e) {
                alert(e.message);
            } finally {
                btn.disabled = false;
            }
        };
        updatePdfCreateLivePreview();
    }

    // ------------------------------------------------------------------------
    // 2. PDF MERGE (Reorder, Page Count, Drag & Drop)
    // ------------------------------------------------------------------------
    async function addMergeFiles(files, ws) {
        const pdfFiles = files.filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
        if (!pdfFiles.length) return;
        await ensureLibs(['pdflib']);
        for (const f of pdfFiles) {
            let pageCount = 0;
            let encrypted = false;
            try {
                const doc = await window.PDFLib.PDFDocument.load(await f.arrayBuffer());
                pageCount = doc.getPageCount();
            } catch (_) {
                encrypted = true;
            }
            state.mergeFiles.push({ file: f, name: f.name, size: f.size, pageCount, encrypted });
        }
        renderPdfMerge(ws);
    }

    function renderPdfMerge(ws) {
        const totalBytes = state.mergeFiles.reduce((s, f) => s + (f.size || 0), 0);
        const totalPages = state.mergeFiles.reduce((s, f) => s + (f.pageCount || 0), 0);
        ws.innerHTML = `
            <div class="pdf-studio-wrap pdf-card" style="max-width:780px;">
                <div class="tolls-form-group">
                    <label class="tolls-form-label">Select or Drag &amp; Drop PDF files to merge</label>
                    <div class="tolls-dropzone" id="tMergeDrop">
                        <div style="display:flex;align-items:center;gap:12px;">
                            <label class="tolls-btn tolls-btn-blue">Choose files<input type="file" id="tMergeInput" accept="application/pdf" multiple hidden></label>
                            <span style="font-size:12.5px;color:#64748b;">${state.mergeFiles.length ? `${state.mergeFiles.length} PDF(s) added` : 'Click or drop PDF files here'}</span>
                        </div>
                        <span class="pdf-badge">${totalPages} Total Pages · ${formatBytes(totalBytes)}</span>
                    </div>
                </div>
                <div id="tMergeList" style="margin-bottom:14px;">
                    ${state.mergeFiles.map((f, i) => `
                        <div class="pdf-file-row">
                            <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                                <span style="font-weight:800;color:#2563eb;">#${i + 1}</span>
                                <span style="font-weight:600;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escTolls(f.name)}</span>
                                <span class="pdf-badge ${f.encrypted ? 'warn' : ''}">${f.encrypted ? '🔒 Locked' : `${f.pageCount} pg`}</span>
                                <span style="font-size:11.5px;color:#64748b;">${formatBytes(f.size)}</span>
                            </div>
                            <div style="display:flex;gap:4px;flex-shrink:0;">
                                <button type="button" class="tolls-btn tolls-btn-gray" style="padding:4px 8px;font-size:11px;" ${i === 0 ? 'disabled' : ''} onclick="TollsApp.moveMergeFile(${i}, -1)" title="Move Up">▲</button>
                                <button type="button" class="tolls-btn tolls-btn-gray" style="padding:4px 8px;font-size:11px;" ${i === state.mergeFiles.length - 1 ? 'disabled' : ''} onclick="TollsApp.moveMergeFile(${i}, 1)" title="Move Down">▼</button>
                                <button type="button" class="tolls-btn tolls-btn-red" style="padding:4px 8px;font-size:11px;" onclick="TollsApp.removeMergeFile(${i})" title="Remove">✕</button>
                            </div>
                        </div>
                    `).join('')}
                </div>
                <div class="pdf-row-2" style="align-items:end;">
                    <div class="tolls-form-group" style="margin:0;">
                        <label class="tolls-form-label">Output File Name</label>
                        <input type="text" id="tMergeOutName" value="${escTolls(state.mergeOutName)}" placeholder="Merged_Document" />
                    </div>
                    <div style="display:flex;gap:8px;">
                        <button type="button" class="tolls-btn tolls-btn-blue" style="flex:1;" id="tMergeBtn" ${state.mergeFiles.length < 2 ? 'disabled' : ''}>🔗 Merge ${state.mergeFiles.length} PDFs</button>
                        ${state.mergeFiles.length ? `<button type="button" class="tolls-btn tolls-btn-gray" onclick="TollsApp.clearMergeFiles()">🧹 Clear</button>` : ''}
                    </div>
                </div>
            </div>
        `;
        bindDropzone(document.getElementById('tMergeDrop'), (files) => addMergeFiles(files, ws));
        document.getElementById('tMergeInput').onchange = (e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            addMergeFiles(files, ws);
        };
        document.getElementById('tMergeOutName').oninput = (e) => { state.mergeOutName = e.target.value; };
        document.getElementById('tMergeBtn').onclick = async () => {
            const btn = document.getElementById('tMergeBtn');
            btn.disabled = true;
            btn.textContent = '⏳ Merging...';
            try {
                await ensureLibs(['pdflib']);
                const merged = await window.PDFLib.PDFDocument.create();
                for (const item of state.mergeFiles) {
                    const bytes = await item.file.arrayBuffer();
                    let pdf;
                    try {
                        pdf = await window.PDFLib.PDFDocument.load(bytes);
                    } catch (_) {
                        pdf = await window.PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
                    }
                    const pages = await merged.copyPages(pdf, pdf.getPageIndices());
                    pages.forEach(p => merged.addPage(p));
                }
                const out = await merged.save();
                const outName = (state.mergeOutName.trim() || 'Merged_Document').replace(/\.pdf$/i, '') + '.pdf';
                downloadBlob(new Blob([out], { type: 'application/pdf' }), outName);
            } catch (e) {
                alert('Merge error: ' + e.message);
            } finally {
                renderPdfMerge(ws);
            }
        };
    }

    // ------------------------------------------------------------------------
    // 3. PDF COMPRESS (Presets, Progress, Re-download & Size Check)
    // ------------------------------------------------------------------------
    async function selectCompressFile(f, ws) {
        if (!f) return;
        if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name || '')) {
            return alert('Kripya valid PDF file select karein.');
        }
        state.compressFile = f;
        state.compressResult = null;
        state.compressPages = 0;
        try {
            const doc = await loadPdfJsWithRetry(await f.arrayBuffer(), f.name);
            if (doc) state.compressPages = doc.numPages;
        } catch (_) { }
        renderPdfCompress(ws);
    }

    function renderPdfCompress(ws) {
        const res = state.compressResult;
        ws.innerHTML = `
            <div class="pdf-studio-wrap pdf-card" style="max-width:780px;">
                <div class="tolls-form-group">
                    <label class="tolls-form-label">Select or Drag &amp; Drop PDF to compress</label>
                    <div class="tolls-dropzone" id="tCompDrop">
                        <div style="display:flex;align-items:center;gap:12px;">
                            <label class="tolls-btn tolls-btn-blue">Choose file<input type="file" id="tCompInput" accept="application/pdf" hidden></label>
                            <span style="font-size:12.5px;color:#334155;">${state.compressFile ? `<b>${escTolls(state.compressFile.name)}</b>` : 'No file chosen'}</span>
                        </div>
                        ${state.compressFile ? `<span class="pdf-badge">${formatBytes(state.compressFile.size)}${state.compressPages ? ` · ${state.compressPages} pages` : ''}</span>` : ''}
                    </div>
                </div>
                <div class="tolls-form-group">
                    <label class="tolls-form-label">Compression Preset</label>
                    <div class="pdf-preset-row">
                        <button type="button" class="pdf-preset-btn ${state.compressQual >= 80 ? 'active' : ''}" onclick="TollsApp.setCompressPreset(85, 1.6)">🟢 High Quality (85%)</button>
                        <button type="button" class="pdf-preset-btn ${state.compressQual >= 55 && state.compressQual < 80 ? 'active' : ''}" onclick="TollsApp.setCompressPreset(65, 1.4)">🟡 Balanced (65%)</button>
                        <button type="button" class="pdf-preset-btn ${state.compressQual < 55 ? 'active' : ''}" onclick="TollsApp.setCompressPreset(40, 1.15)">🔴 Max Compress (40%)</button>
                    </div>
                    <label class="tolls-form-label">Custom JPEG Quality: <span id="tCompQualLbl">${state.compressQual}%</span> · Render Scale: ${state.compressScale}x</label>
                    <input type="range" id="tCompQual" min="20" max="92" value="${state.compressQual}" style="width:100%;" oninput="document.getElementById('tCompQualLbl').textContent=this.value+'%'">
                </div>
                <div id="tCompProgWrap" style="display:none;">
                    <div id="tCompProgTxt" style="font-size:12px;font-weight:700;color:#2563eb;">Processing...</div>
                    <div class="pdf-progress-wrap"><div class="pdf-progress-bar" id="tCompProgBar" style="width:0%;"></div></div>
                </div>
                ${res ? `
                    <div class="pdf-result-box">
                        <div style="font-size:13px;color:#166534;">
                            <b>✅ Compression Complete:</b> ${formatBytes(res.oldSize)} → <b>${formatBytes(res.newSize)}</b>
                            <span class="pdf-badge" style="margin-left:6px;background:${res.savedPct > 0 ? '#dcfce7;color:#15803d;' : '#fef3c7;color:#b45309;'}">${res.savedPct > 0 ? `${res.savedPct}% Reduced` : 'Already Optimized'}</span>
                        </div>
                        <button type="button" class="tolls-btn tolls-btn-green" onclick="TollsApp.downloadCompressedPdf()">⬇️ Download Again</button>
                    </div>
                ` : ''}
                <button type="button" class="tolls-btn tolls-btn-blue" style="width:100%;" id="tCompBtn" ${state.compressFile ? '' : 'disabled'}>📦 Compress PDF</button>
            </div>
        `;
        bindDropzone(document.getElementById('tCompDrop'), (files) => selectCompressFile(files[0], ws));
        document.getElementById('tCompInput').onchange = (e) => {
            const f = e.target.files && e.target.files[0];
            e.target.value = '';
            selectCompressFile(f, ws);
        };
        document.getElementById('tCompQual').onchange = (e) => { state.compressQual = parseInt(e.target.value, 10) || 65; };
        document.getElementById('tCompBtn').onclick = async () => {
            const btn = document.getElementById('tCompBtn');
            const progWrap = document.getElementById('tCompProgWrap');
            const progTxt = document.getElementById('tCompProgTxt');
            const progBar = document.getElementById('tCompProgBar');
            btn.disabled = true;
            btn.textContent = '⏳ Compressing...';
            progWrap.style.display = 'block';
            try {
                await ensureLibs(['pdfjs', 'jspdf']);
                state.compressQual = Number(document.getElementById('tCompQual').value) || 65;
                const qual = state.compressQual / 100;
                const buf = await state.compressFile.arrayBuffer();
                const doc = await loadPdfJsWithRetry(buf, state.compressFile.name);
                if (!doc) { renderPdfCompress(ws); return; }
                const { jsPDF } = window.jspdf;
                let outPdf = null;
                for (let p = 1; p <= doc.numPages; p++) {
                    progTxt.textContent = `Compressing page ${p} of ${doc.numPages}...`;
                    progBar.style.width = Math.round((p / doc.numPages) * 100) + '%';
                    const page = await doc.getPage(p);
                    const vp = page.getViewport({ scale: state.compressScale });
                    const canvas = document.createElement('canvas');
                    canvas.width = vp.width;
                    canvas.height = vp.height;
                    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
                    const jpg = canvas.toDataURL('image/jpeg', qual);
                    const orient = vp.width > vp.height ? 'l' : 'p';
                    const wMm = vp.width * 0.2645;
                    const hMm = vp.height * 0.2645;
                    if (!outPdf) outPdf = new jsPDF({ orientation: orient, unit: 'mm', format: [wMm, hMm] });
                    else outPdf.addPage([wMm, hMm], orient);
                    outPdf.addImage(jpg, 'JPEG', 0, 0, wMm, hMm);
                }
                const blob = outPdf.output('blob');
                const savedPct = Math.round((1 - blob.size / state.compressFile.size) * 100);
                const filename = state.compressFile.name.replace(/\.pdf$/i, '_compressed.pdf');
                state.compressResult = { oldSize: state.compressFile.size, newSize: blob.size, savedPct, blob, filename };
                downloadBlob(blob, filename);
            } catch (e) {
                alert('Compress error: ' + e.message);
            } finally {
                renderPdfCompress(ws);
            }
        };
    }

    // ------------------------------------------------------------------------
    // 4. PDF TO JPEG / PNG (DPI Selector, Progress, Download All & Print All)
    // ------------------------------------------------------------------------
    async function selectPdfToJpegFile(f, ws) {
        if (!f) return;
        if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name || '')) {
            return alert('Kripya valid PDF file select karein.');
        }
        state.pdfToJpegFile = f;
        state.pdfToJpegImages = [];
        state.pdfToJpegPages = 0;
        try {
            const doc = await loadPdfJsWithRetry(await f.arrayBuffer(), f.name);
            if (doc) state.pdfToJpegPages = doc.numPages;
        } catch (_) { }
        renderPdfToJpeg(ws);
    }

    function renderPdfToJpeg(ws) {
        const ext = state.pdfToJpegFmt === 'png' ? 'png' : 'jpg';
        ws.innerHTML = `
            <div class="pdf-studio-wrap pdf-card" style="max-width:960px;">
                <div class="tolls-form-group">
                    <label class="tolls-form-label">Select or Drag &amp; Drop PDF to convert</label>
                    <div class="tolls-dropzone" id="tP2JDrop">
                        <div style="display:flex;align-items:center;gap:12px;">
                            <label class="tolls-btn tolls-btn-blue">Choose file<input type="file" id="tP2JInput" accept="application/pdf" hidden></label>
                            <span style="font-size:12.5px;color:#334155;">${state.pdfToJpegFile ? `<b>${escTolls(state.pdfToJpegFile.name)}</b>` : 'No file chosen'}</span>
                        </div>
                        ${state.pdfToJpegFile ? `<span class="pdf-badge">${formatBytes(state.pdfToJpegFile.size)}${state.pdfToJpegPages ? ` · ${state.pdfToJpegPages} pages` : ''}</span>` : ''}
                    </div>
                </div>
                <div class="pdf-row-2" style="align-items:end;margin-bottom:12px;">
                    <div class="pdf-row-2">
                        <div class="tolls-form-group" style="margin:0;">
                            <label class="tolls-form-label">Resolution (DPI)</label>
                            <select id="tP2JScale">
                                <option value="1.5" ${state.pdfToJpegScale === 1.5 ? 'selected' : ''}>Standard (1.5×)</option>
                                <option value="2.0" ${state.pdfToJpegScale === 2.0 ? 'selected' : ''}>HD Print (2.0×)</option>
                                <option value="3.0" ${state.pdfToJpegScale === 3.0 ? 'selected' : ''}>Ultra Sharp (3.0×)</option>
                            </select>
                        </div>
                        <div class="tolls-form-group" style="margin:0;">
                            <label class="tolls-form-label">Format</label>
                            <select id="tP2JFmt">
                                <option value="jpeg" ${state.pdfToJpegFmt === 'jpeg' ? 'selected' : ''}>JPEG (.jpg)</option>
                                <option value="png" ${state.pdfToJpegFmt === 'png' ? 'selected' : ''}>PNG (.png)</option>
                            </select>
                        </div>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button type="button" class="tolls-btn tolls-btn-blue" style="flex:1;" id="tP2JBtn" ${state.pdfToJpegFile ? '' : 'disabled'}>🖼️ Convert to ${state.pdfToJpegFmt.toUpperCase()}</button>
                        ${state.pdfToJpegImages.length ? `
                            <button type="button" class="tolls-btn tolls-btn-green" onclick="TollsApp.downloadAllJpegs()">⬇️ Download All (${state.pdfToJpegImages.length})</button>
                            <button type="button" class="tolls-btn tolls-btn-gray" onclick="TollsApp.printAllJpegs()">🖨️ Print All</button>
                        ` : ''}
                    </div>
                </div>
                <div id="tP2JProgWrap" style="display:none;">
                    <div id="tP2JProgTxt" style="font-size:12px;font-weight:700;color:#2563eb;">Rendering...</div>
                    <div class="pdf-progress-wrap"><div class="pdf-progress-bar" id="tP2JProgBar" style="width:0%;"></div></div>
                </div>
                <div id="tP2JOut" class="sc-pages-grid" style="margin-top:10px;">
                    ${state.pdfToJpegImages.map((item, i) => `
                        <div class="sc-page-card">
                            <img src="${item.src}" alt="Page ${i + 1}" />
                            <div style="font-size:11px;color:#475569;font-weight:600;">Page ${i + 1} · ${item.w}×${item.h}</div>
                            <a href="${item.src}" download="${escTolls(item.name || `Page_${i + 1}.${ext}`)}" class="tolls-btn tolls-btn-blue" style="padding:5px 8px;font-size:11px;text-decoration:none;">⬇️ Page ${i + 1}</a>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
        bindDropzone(document.getElementById('tP2JDrop'), (files) => selectPdfToJpegFile(files[0], ws));
        document.getElementById('tP2JInput').onchange = (e) => {
            const f = e.target.files && e.target.files[0];
            e.target.value = '';
            selectPdfToJpegFile(f, ws);
        };
        document.getElementById('tP2JScale').onchange = (e) => { state.pdfToJpegScale = parseFloat(e.target.value) || 2.0; };
        document.getElementById('tP2JFmt').onchange = (e) => { state.pdfToJpegFmt = e.target.value; renderPdfToJpeg(ws); };
        document.getElementById('tP2JBtn').onclick = async () => {
            const btn = document.getElementById('tP2JBtn');
            const progWrap = document.getElementById('tP2JProgWrap');
            const progTxt = document.getElementById('tP2JProgTxt');
            const progBar = document.getElementById('tP2JProgBar');
            btn.disabled = true;
            btn.textContent = '⏳ Converting...';
            progWrap.style.display = 'block';
            try {
                const buf = await state.pdfToJpegFile.arrayBuffer();
                const doc = await loadPdfJsWithRetry(buf, state.pdfToJpegFile.name);
                if (!doc) { renderPdfToJpeg(ws); return; }
                const mime = state.pdfToJpegFmt === 'png' ? 'image/png' : 'image/jpeg';
                const fExt = state.pdfToJpegFmt === 'png' ? 'png' : 'jpg';
                const base = state.pdfToJpegFile.name.replace(/\.pdf$/i, '');
                const imgs = [];
                for (let p = 1; p <= doc.numPages; p++) {
                    progTxt.textContent = `Rendering page ${p} of ${doc.numPages}...`;
                    progBar.style.width = Math.round((p / doc.numPages) * 100) + '%';
                    const page = await doc.getPage(p);
                    const vp = page.getViewport({ scale: state.pdfToJpegScale });
                    const canvas = document.createElement('canvas');
                    canvas.width = vp.width;
                    canvas.height = vp.height;
                    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
                    imgs.push({
                        src: canvas.toDataURL(mime, 0.92),
                        w: Math.round(vp.width),
                        h: Math.round(vp.height),
                        name: `${base}_Page_${p}.${fExt}`
                    });
                }
                state.pdfToJpegImages = imgs;
                renderPdfToJpeg(ws);
            } catch (e) {
                alert('Convert error: ' + e.message);
                renderPdfToJpeg(ws);
            }
        };
    }

    // ------------------------------------------------------------------------
    // 5. PAGE TO PDF (Visual Page Picker + Range Sync)
    // ------------------------------------------------------------------------
    async function selectExtractPdfFile(f, ws) {
        if (!f) return;
        if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name || '')) {
            return alert('Kripya valid PDF file select karein.');
        }
        state.extractFile = f;
        state.extractThumbs = [];
        state.extractSelected = new Set();
        state.extractTotalPages = 0;
        state.extractRangeStr = '';
        renderPageToPdf(ws);
        try {
            const doc = await loadPdfJsWithRetry(await f.arrayBuffer(), f.name);
            if (!doc) return;
            state.extractTotalPages = doc.numPages;
            const limitThumbs = Math.min(doc.numPages, 40);
            for (let p = 1; p <= limitThumbs; p++) {
                const page = await doc.getPage(p);
                const vp = page.getViewport({ scale: 0.45 });
                const c = document.createElement('canvas');
                c.width = vp.width; c.height = vp.height;
                await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
                state.extractThumbs.push({ page: p, src: c.toDataURL('image/jpeg', 0.78) });
            }
            renderPageToPdf(ws);
        } catch (e) {
            alert('PDF load error: ' + e.message);
        }
    }

    function parsePageSpec(spec, maxP) {
        const indices = [];
        const seen = new Set();
        String(spec || '').split(',').forEach(part => {
            const p = part.trim();
            if (!p) return;
            if (p.includes('-')) {
                const [a, b] = p.split('-').map(n => parseInt(n, 10));
                if (!isNaN(a) && !isNaN(b)) {
                    const step = a <= b ? 1 : -1;
                    for (let i = a; step > 0 ? i <= b : i >= b; i += step) {
                        if (i >= 1 && i <= maxP && !seen.has(i - 1)) { seen.add(i - 1); indices.push(i - 1); }
                    }
                }
            } else {
                const n = parseInt(p, 10);
                if (n >= 1 && n <= maxP && !seen.has(n - 1)) { seen.add(n - 1); indices.push(n - 1); }
            }
        });
        return indices;
    }

    function syncExtractRangeFromSet() {
        const sorted = Array.from(state.extractSelected).sort((a, b) => a - b);
        const ranges = [];
        for (let i = 0; i < sorted.length; i++) {
            const start = sorted[i];
            while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++;
            const end = sorted[i];
            ranges.push(start === end ? String(start) : `${start}-${end}`);
        }
        state.extractRangeStr = ranges.join(', ');
    }

    function renderPageToPdf(ws) {
        const nPages = state.extractTotalPages;
        ws.innerHTML = `
            <div class="pdf-studio-wrap pdf-card" style="max-width:920px;">
                <div class="tolls-form-group">
                    <label class="tolls-form-label">Select or Drag &amp; Drop PDF</label>
                    <div class="tolls-dropzone" id="tExtDrop">
                        <div style="display:flex;align-items:center;gap:12px;">
                            <label class="tolls-btn tolls-btn-blue">Choose file<input type="file" id="tExtInput" accept="application/pdf" hidden></label>
                            <span style="font-size:12.5px;color:#334155;">${state.extractFile ? `<b>${escTolls(state.extractFile.name)}</b>` : 'No file chosen'}</span>
                        </div>
                        ${nPages ? `<span class="pdf-badge">Total Pages: ${nPages} · Selected: ${state.extractSelected.size}</span>` : ''}
                    </div>
                </div>
                <div class="pdf-row-2" style="align-items:end;">
                    <div class="tolls-form-group">
                        <label class="tolls-form-label">Page numbers to extract</label>
                        <input type="text" id="tExtRange" value="${escTolls(state.extractRangeStr)}" placeholder="e.g. 1,3,5-7" />
                        <div style="font-size:11.5px;color:#64748b;margin-top:4px;">Type numbers/ranges OR click page thumbnails below</div>
                    </div>
                    <div class="tolls-form-group">
                        <label class="tolls-form-label">Output File Name</label>
                        <input type="text" id="tExtOutName" value="${escTolls(state.extractOutName)}" placeholder="Extracted_Pages" />
                    </div>
                </div>
                ${nPages ? `
                    <div class="pdf-preset-row">
                        <button type="button" class="pdf-preset-btn" onclick="TollsApp.selectExtractPreset('all')">Select All (${nPages})</button>
                        <button type="button" class="pdf-preset-btn" onclick="TollsApp.selectExtractPreset('odd')">Odd Pages</button>
                        <button type="button" class="pdf-preset-btn" onclick="TollsApp.selectExtractPreset('even')">Even Pages</button>
                        <button type="button" class="pdf-preset-btn" onclick="TollsApp.selectExtractPreset('clear')">Clear Selection</button>
                    </div>
                ` : ''}
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button type="button" class="tolls-btn tolls-btn-blue" id="tExtBtn" ${state.extractFile ? '' : 'disabled'}>📑 Extract Selected Pages</button>
                </div>
                ${state.extractThumbs.length ? `
                    <div class="pdf-thumb-grid">
                        ${state.extractThumbs.map(t => `
                            <div class="pdf-thumb-card ${state.extractSelected.has(t.page) ? 'selected' : ''}" onclick="TollsApp.toggleExtractPage(${t.page})">
                                <img src="${t.src}" alt="Page ${t.page}" />
                                <div style="font-size:11.5px;font-weight:700;margin-top:4px;color:${state.extractSelected.has(t.page) ? '#1d4ed8' : '#334155'};">${state.extractSelected.has(t.page) ? '☑' : '☐'} Page ${t.page}</div>
                            </div>
                        `).join('')}
                    </div>
                ` : ''}
            </div>
        `;
        bindDropzone(document.getElementById('tExtDrop'), (files) => selectExtractPdfFile(files[0], ws));
        document.getElementById('tExtInput').onchange = (e) => {
            const f = e.target.files && e.target.files[0];
            e.target.value = '';
            selectExtractPdfFile(f, ws);
        };
        document.getElementById('tExtRange').oninput = (e) => {
            state.extractRangeStr = e.target.value;
            if (state.extractTotalPages > 0) {
                const picked = new Set(parsePageSpec(state.extractRangeStr, state.extractTotalPages).map(i => i + 1));
                state.extractSelected = picked;
                document.querySelectorAll('#tExtDrop ~ * .pdf-thumb-card, .pdf-thumb-card').forEach((card, idx) => {
                    const pNum = state.extractThumbs[idx]?.page;
                    if (!pNum) return;
                    const isSel = picked.has(pNum);
                    card.classList.toggle('selected', isSel);
                    const lbl = card.querySelector('div');
                    if (lbl) {
                        lbl.textContent = `${isSel ? '☑' : '☐'} Page ${pNum}`;
                        lbl.style.color = isSel ? '#1d4ed8' : '#334155';
                    }
                });
                const badge = document.querySelector('#tExtDrop .pdf-badge');
                if (badge) badge.textContent = `Total Pages: ${state.extractTotalPages} · Selected: ${picked.size}`;
            }
        };
        document.getElementById('tExtOutName').oninput = (e) => { state.extractOutName = e.target.value; };
        document.getElementById('tExtBtn').onclick = async () => {
            const btn = document.getElementById('tExtBtn');
            btn.disabled = true;
            try {
                await ensureLibs(['pdflib']);
                const spec = document.getElementById('tExtRange').value.trim();
                const bytes = await state.extractFile.arrayBuffer();
                let src;
                try {
                    src = await window.PDFLib.PDFDocument.load(bytes);
                } catch (_) {
                    src = await window.PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
                }
                const maxP = src.getPageCount();
                const indices = parsePageSpec(spec, maxP);
                if (!indices.length) return alert('Valid page numbers daalein ya pages click karein (1 se ' + maxP + ')');
                const out = await window.PDFLib.PDFDocument.create();
                const copied = await out.copyPages(src, indices);
                copied.forEach(pg => out.addPage(pg));
                const outName = (state.extractOutName.trim() || 'Extracted_Pages').replace(/\.pdf$/i, '') + '.pdf';
                downloadBlob(new Blob([await out.save()], { type: 'application/pdf' }), outName);
            } catch (e) {
                alert('Extract error: ' + e.message);
            } finally {
                btn.disabled = false;
            }
        };
    }

    // ------------------------------------------------------------------------
    // 6. IMAGE TO PDF (Smart Compiler Pro)
    // ------------------------------------------------------------------------
    async function addSmartCompilerFiles(files, ws) {
        for (const f of files) {
            if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')) {
                const doc = await loadPdfJsWithRetry(await f.arrayBuffer(), f.name);
                if (!doc) continue;
                for (let p = 1; p <= doc.numPages; p++) {
                    const page = await doc.getPage(p);
                    const vp = page.getViewport({ scale: 1.8 });
                    const c = document.createElement('canvas');
                    c.width = vp.width; c.height = vp.height;
                    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
                    state.scPages.push({ src: c.toDataURL('image/jpeg', 0.94), rot: 0, name: `${f.name} p.${p}` });
                }
            } else if (/^image\//i.test(f.type) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || '')) {
                const src = await fileToDataUrl(f);
                state.scPages.push({ src, rot: 0, name: f.name });
            }
        }
        renderImageToPdf(ws);
    }

    function renderImageToPdf(ws) {
        const modeDesc = {
            original: '✓ 100% original resolution & aspect ratio',
            compress: '⚡ Optimized size (max 1400px, 72% JPEG)',
            dpi: '🖨️ Print ready (150 DPI A4 standardized)'
        };
        ws.innerHTML = `
            <div class="sc-top-row">
                <div>
                    <h2 style="margin:0 0 4px;font-size:20px;font-weight:800;">Smart Compiler</h2>
                    <div style="font-size:12.5px;color:#64748b;">Upload, rotate, rearrange, and compile PDFs/Images.</div>
                </div>
                <div class="sc-quality-card">
                    <div style="font-size:11.5px;font-weight:800;color:#4f46e5;">Quality Mode:</div>
                    <div class="sc-seg-group">
                        <button type="button" class="sc-seg-btn ${state.scMode === 'original' ? 'active' : ''}" onclick="TollsApp.setScMode('original')">Original</button>
                        <button type="button" class="sc-seg-btn ${state.scMode === 'compress' ? 'active' : ''}" onclick="TollsApp.setScMode('compress')">Compress</button>
                        <button type="button" class="sc-seg-btn ${state.scMode === 'dpi' ? 'active' : ''}" onclick="TollsApp.setScMode('dpi')">DPI</button>
                    </div>
                    <div style="font-size:11.5px;color:#16a34a;font-weight:700;">${modeDesc[state.scMode]}</div>
                </div>
                <label class="sc-add-zone" id="tScDrop">
                    <span style="font-size:22px;">➕</span>
                    <strong style="font-size:13px;color:#dc2626;">Add PDFs / Images</strong>
                    <span style="font-size:11px;color:#64748b;">Drag &amp; drop or click (PDF, PNG, JPG)</span>
                    <input type="file" id="tScInput" accept="application/pdf,image/*" multiple hidden />
                </label>
            </div>
            <div class="pdf-stats-bar">
                <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                    <strong style="font-size:13px;">TOTAL PAGES: ${state.scPages.length}</strong>
                    <select id="tScOrient" style="width:auto!important;min-height:30px!important;padding:3px 8px!important;font-size:12px;" onchange="TollsApp.setScOrient(this.value)">
                        <option value="auto" ${state.scOrient === 'auto' ? 'selected' : ''}>Page: Auto Orientation</option>
                        <option value="p" ${state.scOrient === 'p' ? 'selected' : ''}>Page: A4 Portrait</option>
                        <option value="l" ${state.scOrient === 'l' ? 'selected' : ''}>Page: A4 Landscape</option>
                    </select>
                    <select id="tScMargin" style="width:auto!important;min-height:30px!important;padding:3px 8px!important;font-size:12px;" onchange="TollsApp.setScMargin(this.value)">
                        <option value="10" ${state.scMargin === 10 ? 'selected' : ''}>Margin: 10mm</option>
                        <option value="4" ${state.scMargin === 4 ? 'selected' : ''}>Margin: Narrow (4mm)</option>
                        <option value="0" ${state.scMargin === 0 ? 'selected' : ''}>Margin: Full Bleed (0mm)</option>
                    </select>
                    <input type="text" id="tScOutName" value="${escTolls(state.scOutName)}" placeholder="Output name" style="width:155px!important;min-height:30px!important;padding:3px 8px!important;font-size:12px;" />
                </div>
                ${state.scPages.length ? `<div style="display:flex;gap:8px;">
                    <button type="button" class="tolls-btn tolls-btn-gray" onclick="TollsApp.clearScPages()">🧹 Clear</button>
                    <button type="button" class="tolls-btn tolls-btn-blue" id="tScCompileBtn">📄 Compile &amp; Download PDF</button>
                </div>` : ''}
            </div>
            ${state.scPages.length === 0 ? `
                <div style="border:2px dashed #cbd5e1;border-radius:12px;padding:48px 20px;text-align:center;color:#64748b;background:#f8fafc;">
                    <div style="font-size:38px;margin-bottom:8px;">📄</div>
                    <h5 style="margin:0 0 4px;font-size:15px;color:#0f172a;">No pages added yet.</h5>
                    <div style="font-size:12.5px;">Click or drag files onto 'Add PDFs / Images' above to get started.</div>
                </div>
            ` : `
                <div class="sc-pages-grid">
                    ${state.scPages.map((pg, i) => `
                        <div class="sc-page-card">
                            <img src="${pg.src}" style="transform:rotate(${pg.rot || 0}deg);" alt="Page ${i + 1}" />
                            <div style="font-size:11px;font-weight:700;">Page ${i + 1}${pg.rot ? ` (${pg.rot}°)` : ''}</div>
                            <div style="display:flex;gap:4px;justify-content:center;">
                                <button type="button" class="tolls-btn tolls-btn-gray" style="padding:3px 7px;font-size:11px;" ${i === 0 ? 'disabled' : ''} onclick="TollsApp.moveScPage(${i}, -1)" title="Move Left">◀</button>
                                <button type="button" class="tolls-btn tolls-btn-gray" style="padding:3px 7px;font-size:11px;" ${i === state.scPages.length - 1 ? 'disabled' : ''} onclick="TollsApp.moveScPage(${i}, 1)" title="Move Right">▶</button>
                                <button type="button" class="tolls-btn tolls-btn-blue" style="padding:3px 7px;font-size:11px;" onclick="TollsApp.rotateScPage(${i})" title="Rotate 90°">↻</button>
                                <button type="button" class="tolls-btn tolls-btn-red" style="padding:3px 7px;font-size:11px;" onclick="TollsApp.removeScPage(${i})" title="Delete">✕</button>
                            </div>
                        </div>
                    `).join('')}
                </div>
            `}
        `;

        bindDropzone(document.getElementById('tScDrop'), (files) => addSmartCompilerFiles(files, ws));
        document.getElementById('tScInput').onchange = async (e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            if (files.length) await addSmartCompilerFiles(files, ws);
        };
        document.getElementById('tScOutName').oninput = (e) => { state.scOutName = e.target.value; };

        const compileBtn = document.getElementById('tScCompileBtn');
        if (compileBtn) {
            compileBtn.onclick = async () => {
                compileBtn.disabled = true;
                compileBtn.textContent = '⏳ Compiling...';
                try {
                    await ensureLibs(['jspdf']);
                    const { jsPDF } = window.jspdf;
                    let doc = null;
                    const margin = Number(state.scMargin) || 0;
                    const qual = state.scMode === 'compress' ? 0.72 : (state.scMode === 'dpi' ? 0.85 : 0.95);
                    const maxDim = state.scMode === 'compress' ? 1400 : (state.scMode === 'dpi' ? 1754 : 0);

                    for (let i = 0; i < state.scPages.length; i++) {
                        const pg = state.scPages[i];
                        const needsPng = state.scMode === 'original' && /^data:image\/png/i.test(pg.src);
                        const fmt = needsPng ? 'PNG' : 'JPEG';
                        const imgData = (pg.rot || maxDim > 0 || !needsPng)
                            ? await transformImageToDataUrl(pg.src, { rot: pg.rot || 0, format: fmt, quality: qual, maxDim })
                            : await transformImageToDataUrl(pg.src, { rot: 0, format: 'PNG', quality: 1, maxDim: 0 });
                        const orient = state.scOrient === 'auto' ? (imgData.width > imgData.height ? 'l' : 'p') : state.scOrient;
                        if (!doc) doc = new jsPDF({ orientation: orient, unit: 'mm', format: 'a4' });
                        else doc.addPage('a4', orient);
                        const pageW = doc.internal.pageSize.getWidth();
                        const pageH = doc.internal.pageSize.getHeight();
                        const maxW = pageW - margin * 2;
                        const maxH = pageH - margin * 2;
                        const ratio = Math.min(maxW / imgData.width, maxH / imgData.height);
                        const w = imgData.width * ratio;
                        const h = imgData.height * ratio;
                        const x = margin + (maxW - w) / 2;
                        const y = margin + (maxH - h) / 2;
                        doc.addImage(imgData.dataUrl, fmt, x, y, w, h, undefined, state.scMode === 'compress' ? 'FAST' : 'MEDIUM');
                    }
                    const outName = (state.scOutName.trim() || 'Compiled_Document').replace(/\.pdf$/i, '') + '.pdf';
                    doc.save(outName);
                } catch (e) {
                    alert(e.message);
                } finally {
                    compileBtn.disabled = false;
                    compileBtn.textContent = '📄 Compile & Download PDF';
                }
            };
        }
    }

    // ------------------------------------------------------------------------
    // 7. PHOTO PRINT
    // ------------------------------------------------------------------------
    function maxPhotoSlots() {
        return state.ppLayout === '42' ? 42 : (state.ppLayout === '7' ? 7 : 21);
    }

    function normalizePhotoItem(item) {
        if (!item) return null;
        if (typeof item === 'string') return { src: item, bri: 100, con: 100, rot: 0 };
        return { src: item.src, bri: item.bri ?? 100, con: item.con ?? 100, rot: item.rot ?? 0 };
    }

    function addPhotosToSlots(sources, copies) {
        const total = maxPhotoSlots();
        const nCopies = Math.max(1, parseInt(copies, 10) || 1);
        let cursor = (state.ppSelectedIdx !== null && state.ppSelectedIdx >= 0 && state.ppSelectedIdx < total)
            ? state.ppSelectedIdx
            : 0;
        for (const rawSrc of sources) {
            const item = normalizePhotoItem(rawSrc);
            if (!item) continue;
            let placed = 0;
            // First place at selected slot if empty (or overwrite selected slot for first copy)
            if (state.ppSelectedIdx !== null && cursor === state.ppSelectedIdx && placed === 0) {
                state.ppSlots[cursor] = { ...item };
                placed++;
                cursor++;
            }
            for (; cursor < total && placed < nCopies; cursor++) {
                if (!state.ppSlots[cursor]) {
                    state.ppSlots[cursor] = { ...item };
                    placed++;
                }
            }
            // If we reached end before placing all copies, wrap to earlier empty slots
            for (let i = 0; i < total && placed < nCopies; i++) {
                if (!state.ppSlots[i]) {
                    state.ppSlots[i] = { ...item };
                    placed++;
                }
            }
        }
        state.ppSelectedIdx = null;
    }

    function renderPhotoPrint(ws) {
        const layoutClass = state.ppLayout === '42' ? 'pp-layout-42' : (state.ppLayout === '7' ? 'pp-layout-7' : 'pp-layout-21');
        const totalSlots = maxPhotoSlots();
        const filledCount = state.ppSlots.slice(0, totalSlots).filter(Boolean).length;
        const slotsHtml = Array.from({ length: totalSlots }, (_, idx) => {
            const item = normalizePhotoItem(state.ppSlots[idx]);
            const selClass = state.ppSelectedIdx === idx ? ' selected' : '';
            const filterCss = item ? `brightness(${item.bri}%) contrast(${item.con}%)` : 'none';
            const rotCss = item && item.rot ? `transform:rotate(${item.rot}deg);` : '';
            return `
                <div class="pp-slot${selClass}" onclick="TollsApp.selectPhotoSlot(${idx})" ondblclick="TollsApp.removePhotoSlot(${idx})" title="Click to select · Dbl-click to remove">
                    ${item ? `<img src="${item.src}" style="filter:${filterCss};${rotCss}" alt="Photo" />
                        <div class="pp-slot-actions">
                            <button type="button" class="pp-slot-mini" onclick="event.stopPropagation();TollsApp.editPhotoSlot(${idx})" title="Edit">✏️</button>
                            <button type="button" class="pp-slot-mini" onclick="event.stopPropagation();TollsApp.removePhotoSlot(${idx})" title="Delete">✕</button>
                        </div>` : ''}
                </div>
            `;
        }).join('');

        const editItem = state.ppEditingIdx !== undefined && state.ppEditingIdx !== null
            ? normalizePhotoItem(state.ppSlots[state.ppEditingIdx])
            : null;
        const editModalHtml = editItem ? `
            <div id="tPpEditModal" style="position:fixed;inset:0;background:rgba(15,23,42,0.55);z-index:9999;display:flex;align-items:center;justify-content:center;">
                <div style="background:#fff;border-radius:10px;padding:16px 18px;width:320px;box-shadow:0 12px 32px rgba(0,0,0,0.22);">
                    <div style="font-weight:700;font-size:14px;margin-bottom:10px;">✏️ Edit Photo (Slot #${state.ppEditingIdx + 1})</div>
                    <div style="text-align:center;background:#f8fafc;padding:10px;border-radius:8px;margin-bottom:10px;">
                        <img id="tPpEditPreview" src="${editItem.src}" style="width:100px;height:128px;object-fit:cover;border:1px solid #cbd5e1;filter:brightness(${editItem.bri}%) contrast(${editItem.con}%);transform:rotate(${editItem.rot}deg);" />
                    </div>
                    <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Brightness: <span id="tPpBriVal">${editItem.bri}%</span></label>
                    <input type="range" id="tPpBriRange" min="50" max="200" value="${editItem.bri}" style="width:100%;margin-bottom:8px;" />
                    <label style="font-size:12px;font-weight:600;display:block;margin-bottom:4px;">Contrast: <span id="tPpConVal">${editItem.con}%</span></label>
                    <input type="range" id="tPpConRange" min="50" max="200" value="${editItem.con}" style="width:100%;margin-bottom:10px;" />
                    <div style="display:flex;gap:8px;justify-content:space-between;align-items:center;">
                        <button type="button" class="tolls-btn tolls-btn-gray" onclick="TollsApp.rotateEditingPhoto()">↻ Rotate 90°</button>
                        <div style="display:flex;gap:6px;">
                            <button type="button" class="tolls-btn tolls-btn-gray" onclick="TollsApp.closeEditPhoto()">Cancel</button>
                            <button type="button" class="tolls-btn tolls-btn-blue" onclick="TollsApp.applyEditPhoto()">Apply Changes</button>
                        </div>
                    </div>
                </div>
            </div>
        ` : '';

        ws.innerHTML = `
            <div class="pp-split">
                <div class="pp-controls">
                    <div class="tolls-form-group">
                        <label class="tolls-form-label">Photos Upload:</label>
                        <div class="tolls-dropzone" style="padding:10px 12px;border:1px dashed #94a3b8;text-align:left;display:flex;align-items:center;gap:10px;">
                            <label class="tolls-btn tolls-btn-blue" style="padding:6px 12px;font-size:13px;">Choose files<input type="file" id="tPpInput" accept="image/*" multiple hidden></label>
                            <span style="font-size:13px;color:#475569;">${filledCount ? filledCount + ' photo(s)' : 'No file chosen'}</span>
                        </div>
                    </div>
                    <div class="tolls-form-group">
                        <label class="tolls-form-label">Sheet Layout:</label>
                        <select id="tPpLayout">
                            <option value="21" ${state.ppLayout === '21' ? 'selected' : ''}>21 Photos (3×7)</option>
                            <option value="42" ${state.ppLayout === '42' ? 'selected' : ''}>42 Photos (6×7)</option>
                            <option value="7" ${state.ppLayout === '7' ? 'selected' : ''}>1*7=7 Photo</option>
                        </select>
                    </div>
                    <div class="tolls-form-group">
                        <label class="tolls-form-label">Copies per photo:</label>
                        <div style="display:flex;gap:8px;align-items:center;">
                            <input type="number" id="tPpCopies" value="${state.ppCopies}" min="1" placeholder="e.g. 3" />
                            <button type="button" class="tolls-btn tolls-btn-green" style="white-space:nowrap;padding:7px 14px;background:#28a745;" onclick="TollsApp.autoFillPhotos()">Auto Fill</button>
                        </div>
                    </div>
                    <div class="pp-btn-row">
                        <button type="button" class="tolls-btn tolls-btn-blue" style="padding:7px 14px;background:#007bff;" onclick="TollsApp.printPhotoSheet()">🖨 Print</button>
                        <button type="button" class="tolls-btn tolls-btn-red" style="padding:7px 14px;background:#dc3545;" onclick="TollsApp.clearPhotoSheet()">🧹 Clear All</button>
                    </div>
                    <div id="tPpPasteBox" tabindex="0" class="pp-paste-box">
                        Upload / Paste (Ctrl+V)
                    </div>
                    <div style="font-size:12px;color:#475569;margin-top:8px;line-height:1.45;">
                        📌 Click to select · Hover ✕ to delete · ✏️ Edit · Dbl-click box to remove
                    </div>
                </div>
                <div class="pp-sheet-wrap">
                    <div class="pp-a4-sheet ${layoutClass}" id="tPpSheet">
                        ${slotsHtml}
                    </div>
                </div>
            </div>
            ${editModalHtml}
        `;

        document.getElementById('tPpLayout').onchange = (e) => {
            state.ppLayout = e.target.value;
            renderPhotoPrint(ws);
        };
        document.getElementById('tPpCopies').onchange = (e) => {
            state.ppCopies = Math.max(1, parseInt(e.target.value, 10) || 1);
        };
        document.getElementById('tPpInput').onchange = async (e) => {
            const files = Array.from(e.target.files || []);
            const copies = Math.max(1, parseInt(document.getElementById('tPpCopies').value, 10) || 1);
            state.ppCopies = copies;
            const srcs = [];
            for (const f of files) srcs.push(await fileToDataUrl(f));
            addPhotosToSlots(srcs, copies);
            e.target.value = '';
            renderPhotoPrint(ws);
        };
        const handlePaste = async (e) => {
            const items = e.clipboardData && e.clipboardData.items;
            if (!items) return;
            for (const it of items) {
                if (it.type.startsWith('image/')) {
                    e.preventDefault();
                    const copies = Math.max(1, parseInt(document.getElementById('tPpCopies')?.value, 10) || state.ppCopies || 1);
                    state.ppCopies = copies;
                    const src = await fileToDataUrl(it.getAsFile());
                    addPhotosToSlots([src], copies);
                    renderPhotoPrint(ws);
                    break;
                }
            }
        };
        document.getElementById('tPpPasteBox').onpaste = handlePaste;
        ws.onpaste = handlePaste;

        if (editItem) {
            const briR = document.getElementById('tPpBriRange');
            const conR = document.getElementById('tPpConRange');
            const prevImg = document.getElementById('tPpEditPreview');
            const updateEditPrev = () => {
                document.getElementById('tPpBriVal').textContent = briR.value + '%';
                document.getElementById('tPpConVal').textContent = conR.value + '%';
                prevImg.style.filter = `brightness(${briR.value}%) contrast(${conR.value}%)`;
                prevImg.style.transform = `rotate(${state.ppEditRot || 0}deg)`;
            };
            briR.oninput = updateEditPrev;
            conR.oninput = updateEditPrev;
        }

        // 1x7 layout landscape hai: khadi (portrait) photo ko 90° ghuma kar dikhao
        if (state.ppLayout === '7') {
            ws.querySelectorAll('.pp-slot img').forEach((img) => {
                if (img.style.transform) return;
                const probe = new Image();
                probe.onload = () => {
                    if (probe.naturalHeight > probe.naturalWidth) img.classList.add('pp-rot-p');
                };
                probe.src = img.src;
            });
        }
    }

    // ------------------------------------------------------------------------
    // 8. ADHAAR PRINT (Orange Upload Card + Aadhaar Print Studio)
    // ------------------------------------------------------------------------
    async function renderApPdfPage(pageNum) {
        if (!state.apPdfDoc) return;
        const pNum = Math.max(1, Math.min(state.apPdfDoc.numPages || 1, pageNum || 1));
        const page = await state.apPdfDoc.getPage(pNum);
        const baseViewport = page.getViewport({ scale: 1 });
        const maxPixels = 12000000;
        const printScale = Math.min(
            300 / 72,
            Math.sqrt(maxPixels / (baseViewport.width * baseViewport.height))
        );
        const vp = page.getViewport({ scale: printScale });
        const c = document.createElement('canvas');
        c.width = Math.ceil(vp.width);
        c.height = Math.ceil(vp.height);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        state.apPageNum = pNum;
        state.apTotalPages = state.apPdfDoc.numPages || 1;
        state.apImage = c.toDataURL('image/png');
    }

    async function loadApFile(f, ws) {
        if (!f) return;
        const statusEl = document.getElementById('tApLoadStatus');
        if (statusEl) statusEl.textContent = '⏳ File load ho rahi hai, kripya intezaar karein...';
        try {
            const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
            state.apPdfDoc = null;
            state.apPageNum = 1;
            state.apTotalPages = 1;
            if (isPdf) {
                const buf = await f.arrayBuffer();
                const doc = await loadPdfJsWithRetry(buf, f.name || 'eAadhaar PDF', showAadhaarPdfPasswordModal);
                if (!doc) {
                    if (statusEl) statusEl.textContent = '';
                    return;
                }
                state.apPdfDoc = doc;
                await renderApPdfPage(1);
            } else {
                state.apImage = await fileToDataUrl(f);
            }
            state.apPreset = '';
            state.apCrop = null;
            state.apZoom = 1;
            state.apCroppedDataUrl = null;
            state.apCroppedW = 0;
            state.apCroppedH = 0;
            state.apCroppedKb = 0;
            state.apFormat = state.apFormat || 'png';
            state.apPrintSize = state.apPrintSize || 'original';
            renderAadhaarPrint(ws);
        } catch (err) {
            console.error('[Aadhaar Print Load Error]:', err);
            if (statusEl) statusEl.textContent = '';
            alert('❌ PDF/Image load error: ' + (err && err.message ? err.message : 'File open nahi ho saki'));
        }
    }

    function updateApBoxAndCoords() {
        const img = document.getElementById('tApImg');
        const box = document.getElementById('tApCropBox');
        if (!img || !box) return;
        const c = state.apCrop;
        if (!c || c.w <= 0 || c.h <= 0) {
            box.style.display = 'none';
            ['X', 'Y', 'W', 'H'].forEach(k => {
                const el = document.getElementById('tApSel' + k);
                if (el) el.textContent = '-';
            });
            return;
        }
        box.style.display = 'block';
        box.style.left = (c.x * 100) + '%';
        box.style.top = (c.y * 100) + '%';
        box.style.width = (c.w * 100) + '%';
        box.style.height = (c.h * 100) + '%';
        const displayedSize = img.getBoundingClientRect();
        if (displayedSize.width && displayedSize.height) {
            const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
            setTxt('tApSelX', Math.round(c.x * displayedSize.width));
            setTxt('tApSelY', Math.round(c.y * displayedSize.height));
            setTxt('tApSelW', Math.round(c.w * displayedSize.width));
            setTxt('tApSelH', Math.round(c.h * displayedSize.height));
        }
    }

    function applyApZoom(preserveCenter = false) {
        const stage = document.getElementById('tApCanvasStage');
        const img = document.getElementById('tApImg');
        const imgBox = document.getElementById('tApImgBox');
        if (!stage || !img || !imgBox || !img.naturalWidth) return;

        const oldRect = img.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        const centerX = oldRect.width
            ? Math.max(0, Math.min(1, (stage.clientWidth / 2 - (oldRect.left - stageRect.left)) / oldRect.width))
            : 0.5;
        const centerY = oldRect.height
            ? Math.max(0, Math.min(1, (stage.clientHeight / 2 - (oldRect.top - stageRect.top)) / oldRect.height))
            : 0.5;

        imgBox.style.width = `${Math.round((state.apZoom || 1) * 100)}%`;
        const zoomLabel = document.getElementById('tApZoomValue');
        if (zoomLabel) zoomLabel.textContent = `${Math.round((state.apZoom || 1) * 100)}%`;
        const zoomOutButton = document.getElementById('tApZoomOut');
        const zoomInButton = document.getElementById('tApZoomIn');
        if (zoomOutButton) zoomOutButton.disabled = state.apZoom <= 0.5;
        if (zoomInButton) zoomInButton.disabled = state.apZoom >= 3;

        if (preserveCenter) {
            const newRect = img.getBoundingClientRect();
            stage.scrollLeft = Math.max(0, centerX * newRect.width - stage.clientWidth / 2);
            stage.scrollTop = Math.max(0, centerY * newRect.height - stage.clientHeight / 2);
        }
        updateApBoxAndCoords();
    }

    function renderAadhaarPrint(ws) {
        if (!state.apImage) {
            ws.innerHTML = `
                <div class="ap-upload-card" id="tApDropCard">
                    <div style="font-size:64px;margin-bottom:16px;line-height:1.5;">📄</div>
                    <h2 class="ap-upload-title">eAadhaar PDF ya Image Upload Karein</h2>
                    <p style="font-size:15px;color:#475569;margin:0 0 16px;line-height:1.5;">
                        PDF, JPG, PNG ya koi bhi image format drag &amp; drop karein<br>ya neeche button click karein
                    </p>
                    <label class="ap-upload-btn">📂 File Choose Karein
                        <input type="file" id="tApInput" accept="application/pdf,.pdf,image/*" hidden />
                    </label>
                    <div class="ap-loading-msg" id="tApLoadStatus"></div>
                </div>
            `;
            const dropCard = document.getElementById('tApDropCard');
            const input = document.getElementById('tApInput');
            input.onchange = (e) => {
                const file = e.target.files && e.target.files[0];
                e.target.value = '';
                loadApFile(file, ws);
            };
            dropCard.ondragover = (e) => { e.preventDefault(); dropCard.classList.add('dragover'); };
            dropCard.ondragleave = () => dropCard.classList.remove('dragover');
            dropCard.ondrop = (e) => {
                e.preventDefault();
                dropCard.classList.remove('dragover');
                if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
                    loadApFile(e.dataTransfer.files[0], ws);
                }
            };
            return;
        }

        const fmt = state.apFormat || 'png';
        const pSize = state.apPrintSize || 'original';
        ws.innerHTML = `
            <div class="ap-stage-wrap">
                <div class="ap-canvas-col">
                    <div class="ap-canvas-banner">
                        <span>✂️ AREA SELECT KAREIN — MOUSE SE DRAG KAREIN</span>
                        <div class="ap-zoom-controls" role="group" aria-label="Preview zoom">
                            <button type="button" class="ap-zoom-btn" id="tApZoomOut" aria-label="Zoom out" title="Zoom out" onclick="TollsApp.zoomAp(-0.25)">−</button>
                            <span id="tApZoomValue">${Math.round((state.apZoom || 1) * 100)}%</span>
                            <button type="button" class="ap-zoom-btn" id="tApZoomIn" aria-label="Zoom in" title="Zoom in" onclick="TollsApp.zoomAp(0.25)">+</button>
                            <button type="button" class="ap-zoom-fit" onclick="TollsApp.fitApZoom()">Fit Width</button>
                        </div>
                        ${(state.apTotalPages || 1) > 1 ? `
                            <span style="display:inline-flex;align-items:center;gap:6px;">
                                <button type="button" class="ap-btn-outline" style="padding:2px 8px;font-size:11px;" onclick="TollsApp.setApPage(${(state.apPageNum || 1) - 1})" ${(state.apPageNum || 1) <= 1 ? 'disabled' : ''}>◀</button>
                                <span>Page ${state.apPageNum || 1}/${state.apTotalPages}</span>
                                <button type="button" class="ap-btn-outline" style="padding:2px 8px;font-size:11px;" onclick="TollsApp.setApPage(${(state.apPageNum || 1) + 1})" ${(state.apPageNum || 1) >= state.apTotalPages ? 'disabled' : ''}>▶</button>
                            </span>
                        ` : ''}
                    </div>
                    <div class="ap-canvas-stage" id="tApCanvasStage">
                        <div class="ap-img-box" id="tApImgBox">
                            <img id="tApImg" src="${state.apImage}" alt="Aadhaar Preview" />
                            <div class="ap-crop-box" id="tApCropBox">
                                <div class="ap-crop-handle nw" data-dir="nw"></div>
                                <div class="ap-crop-handle ne" data-dir="ne"></div>
                                <div class="ap-crop-handle sw" data-dir="sw"></div>
                                <div class="ap-crop-handle se" data-dir="se"></div>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="ap-sidebar">
                    <div class="ap-side-sec">
                        <h4 class="ap-side-h4">📐 SELECTION</h4>
                        <div class="ap-xywh-grid">
                            <div class="ap-xywh-cell"><span>X:</span><span id="tApSelX">-</span></div>
                            <div class="ap-xywh-cell"><span>Y:</span><span id="tApSelY">-</span></div>
                            <div class="ap-xywh-cell"><span>W:</span><span id="tApSelW">-</span></div>
                            <div class="ap-xywh-cell"><span>H:</span><span id="tApSelH">-</span></div>
                        </div>
                    </div>
                    <div class="ap-side-sec">
                        <h4 class="ap-side-h4">⚡ QUICK PRESETS</h4>
                        <div class="ap-preset-grid">
                            <button type="button" class="ap-preset-btn ${state.apPreset === 'front' ? 'active' : ''}" onclick="TollsApp.setApPreset('front')">🪪 Front</button>
                            <button type="button" class="ap-preset-btn ${state.apPreset === 'back' ? 'active' : ''}" onclick="TollsApp.setApPreset('back')">🔄 Back</button>
                            <button type="button" class="ap-preset-btn ${state.apPreset === 'top' ? 'active' : ''}" onclick="TollsApp.setApPreset('top')">⬆️ Top</button>
                            <button type="button" class="ap-preset-btn ${state.apPreset === 'full' ? 'active' : ''}" onclick="TollsApp.setApPreset('full')">📋 Full</button>
                        </div>
                    </div>
                    <div class="ap-side-sec">
                        <h4 class="ap-side-h4">🎯 ACTIONS</h4>
                        <div class="ap-act-stack">
                            <button type="button" class="ap-btn-orange" onclick="TollsApp.cropApSelection()">✂️ Crop Karein</button>
                            <button type="button" class="ap-btn-outline" onclick="TollsApp.clearApSelection()">🔄 Reset</button>
                            <button type="button" class="ap-btn-newfile" onclick="TollsApp.resetAp()">+ Nayi File</button>
                        </div>
                    </div>
                    ${state.apCroppedDataUrl ? `
                        <div class="ap-side-sec">
                            <h4 class="ap-side-h4">✅ CROPPED PREVIEW</h4>
                            <div class="ap-preview-box">
                                <img id="tApCroppedPreview" src="${state.apCroppedDataUrl}" alt="Cropped Preview" />
                            </div>
                            <div class="ap-preview-meta">
                                <span>📏 ${state.apCroppedW} × ${state.apCroppedH} px</span>
                                <span>💾 ${state.apCroppedKb} KB</span>
                            </div>
                            <div class="ap-opt-label">FORMAT:</div>
                            <div class="ap-opt-row">
                                <button type="button" class="ap-opt-btn ${fmt === 'png' ? 'active' : ''}" onclick="TollsApp.setApFormat('png')">PNG</button>
                                <button type="button" class="ap-opt-btn ${fmt === 'jpeg' ? 'active' : ''}" onclick="TollsApp.setApFormat('jpeg')">JPEG</button>
                                <button type="button" class="ap-opt-btn ${fmt === 'pdf' ? 'active' : ''}" onclick="TollsApp.setApFormat('pdf')">PDF</button>
                            </div>
                            <div class="ap-opt-label">SIZE:</div>
                            <div class="ap-opt-row">
                                <button type="button" class="ap-opt-btn ${pSize === 'original' ? 'active' : ''}" onclick="TollsApp.setApPrintSize('original')">Original</button>
                                <button type="button" class="ap-opt-btn ${pSize === 'a4fit' ? 'active' : ''}" onclick="TollsApp.setApPrintSize('a4fit')">A4 Fit</button>
                                <button type="button" class="ap-opt-btn ${pSize === 'half' ? 'active' : ''}" onclick="TollsApp.setApPrintSize('half')">50%</button>
                            </div>
                            <div class="ap-act-stack">
                                <button type="button" class="ap-btn-green" onclick="TollsApp.downloadApCrop()">⬇️ Download</button>
                                <button type="button" class="ap-btn-navy" onclick="TollsApp.printApCrop()">🖨️ Print</button>
                            </div>
                        </div>
                    ` : ''}
                    <div class="ap-tip-footer">
                        💡 Drag karein ya preset use karein. Corners se resize bhi kar sakte hain.
                    </div>
                </div>
            </div>
        `;

        const img = document.getElementById('tApImg');
        const imgBox = document.getElementById('tApImgBox');
        const box = document.getElementById('tApCropBox');
        img.onload = () => applyApZoom();
        if (img.complete) applyApZoom();

        if (window._apResizeHandler) window.removeEventListener('resize', window._apResizeHandler);
        window._apResizeHandler = () => applyApZoom(true);
        window.addEventListener('resize', window._apResizeHandler);

        let mode = null;
        let dir = '';
        let startX = 0, startY = 0, orig = null, drawAnchor = null;

        box.onmousedown = (e) => {
            const h = e.target.closest('.ap-crop-handle');
            if (h) {
                e.preventDefault();
                e.stopPropagation();
                mode = 'resize';
                dir = h.dataset.dir || 'se';
                startX = e.clientX; startY = e.clientY;
                orig = { ...(state.apCrop || { x: 0, y: 0, w: 0.5, h: 0.3 }) };
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            mode = 'move';
            startX = e.clientX; startY = e.clientY;
            orig = { ...(state.apCrop || { x: 0, y: 0, w: 0.5, h: 0.3 }) };
        };

        imgBox.onmousedown = (e) => {
            if (e.target.closest('#tApCropBox')) return;
            const rect = img.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            e.preventDefault();
            mode = 'draw';
            const ax = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            const ay = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
            drawAnchor = { x: ax, y: ay };
            state.apCrop = { x: ax, y: ay, w: 0.02, h: 0.02 };
            state.apPreset = '';
            updateApBoxAndCoords();
        };

        if (window._apMoveHandler) window.removeEventListener('mousemove', window._apMoveHandler);
        if (window._apUpHandler) window.removeEventListener('mouseup', window._apUpHandler);
        window._apMoveHandler = (e) => {
            if (!mode) return;
            const curImg = document.getElementById('tApImg');
            if (!curImg) return;
            const rect = curImg.getBoundingClientRect();
            if (!rect.width || !rect.height) return;

            if (mode === 'draw' && drawAnchor) {
                const cx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                const cy = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                const x = Math.min(drawAnchor.x, cx);
                const y = Math.min(drawAnchor.y, cy);
                const w = Math.max(0.02, Math.abs(cx - drawAnchor.x));
                const h = Math.max(0.02, Math.abs(cy - drawAnchor.y));
                state.apCrop = { x, y, w, h };
            } else if (mode === 'move' && orig) {
                const dx = (e.clientX - startX) / rect.width;
                const dy = (e.clientY - startY) / rect.height;
                state.apCrop = {
                    x: Math.max(0, Math.min(1 - orig.w, orig.x + dx)),
                    y: Math.max(0, Math.min(1 - orig.h, orig.y + dy)),
                    w: orig.w,
                    h: orig.h
                };
            } else if (mode === 'resize' && orig) {
                const dx = (e.clientX - startX) / rect.width;
                const dy = (e.clientY - startY) / rect.height;
                let { x, y, w, h } = orig;
                if (dir.includes('e')) w = Math.max(0.04, Math.min(1 - x, orig.w + dx));
                if (dir.includes('s')) h = Math.max(0.04, Math.min(1 - y, orig.h + dy));
                if (dir.includes('w')) {
                    const nx = Math.max(0, Math.min(orig.x + orig.w - 0.04, orig.x + dx));
                    w = orig.x + orig.w - nx;
                    x = nx;
                }
                if (dir.includes('n')) {
                    const ny = Math.max(0, Math.min(orig.y + orig.h - 0.04, orig.y + dy));
                    h = orig.y + orig.h - ny;
                    y = ny;
                }
                state.apCrop = { x, y, w, h };
            }
            updateApBoxAndCoords();
        };
        window._apUpHandler = () => { mode = null; drawAnchor = null; };
        window.addEventListener('mousemove', window._apMoveHandler);
        window.addEventListener('mouseup', window._apUpHandler);
    }

    // ------------------------------------------------------------------------
    // 9. WHATSAPP PRINT (Dark Aadhaar Card Combiner)
    // ------------------------------------------------------------------------
    function getWpSideState(side) {
        return side === 'front' ? state.wpFront : state.wpBack;
    }

    function renderWpWorkspacePreservingScroll() {
        if (state.activeTab !== 'whatsapp_print') return;
        const workspace = document.getElementById('tollsWorkspace');
        const top = workspace ? workspace.scrollTop : 0;
        const left = workspace ? workspace.scrollLeft : 0;
        renderActiveWorkspace();
        const refreshedWorkspace = document.getElementById('tollsWorkspace');
        if (refreshedWorkspace) {
            refreshedWorkspace.scrollTop = top;
            refreshedWorkspace.scrollLeft = left;
        }
    }

    function invalidateWpCombined() {
        const hadOutput = !!state.wpCombinedDataUrl;
        state.wpCombinedDataUrl = null;
        state.wpCombinedBytes = 0;
        const result = document.getElementById('wp-combined-result');
        const stale = document.getElementById('wp-output-stale');
        if (result && hadOutput) result.hidden = true;
        if (stale && hadOutput) stale.hidden = false;
    }

    function wpDataUrlBytes(dataUrl) {
        const comma = dataUrl.indexOf(',');
        if (comma < 0) return 0;
        const encoded = dataUrl.slice(comma + 1);
        const padding = encoded.endsWith('==') ? 2 : (encoded.endsWith('=') ? 1 : 0);
        return Math.max(0, Math.floor(encoded.length * 3 / 4) - padding);
    }

    function wpDataUrlToBlob(dataUrl) {
        const parts = dataUrl.split(',');
        const mime = (parts[0].match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
        const binary = atob(parts[1] || '');
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new Blob([bytes], { type: mime });
    }

    const WP_MAX_IMAGE_PIXELS = 20000000;
    const WP_MAX_IMAGE_DIMENSION = 8192;
    const WP_TOP_MARGIN_MM = 10;
    const WP_TOP_MARGIN_PX = Math.round(WP_TOP_MARGIN_MM * 96 / 25.4);

    function decodeWpImage(src) {
        return new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error('The selected image could not be opened.'));
            image.src = src;
        });
    }

    async function addWpTopMargin(src) {
        const image = await decodeWpImage(src);
        let low = 0;
        let high = 1;
        for (let i = 0; i < 24; i += 1) {
            const candidate = (low + high) / 2;
            const width = Math.max(1, Math.round(image.naturalWidth * candidate));
            const height = Math.max(1, Math.round(image.naturalHeight * candidate));
            if (
                width <= WP_MAX_IMAGE_DIMENSION &&
                height + WP_TOP_MARGIN_PX <= WP_MAX_IMAGE_DIMENSION &&
                width * (height + WP_TOP_MARGIN_PX) <= WP_MAX_IMAGE_PIXELS
            ) {
                low = candidate;
            } else {
                high = candidate;
            }
        }
        const scale = low;
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height + WP_TOP_MARGIN_PX;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Image export is not available in this browser.');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, WP_TOP_MARGIN_PX, width, height);
        return canvas.toDataURL('image/png');
    }

    async function transformWpImage(src, angle, brightness, contrast, saturation) {
        const image = await decodeWpImage(src);
        const radians = (Number(angle) || 0) * Math.PI / 180;
        const cos = Math.abs(Math.cos(radians));
        const sin = Math.abs(Math.sin(radians));
        const maxWidth = image.naturalWidth * cos + image.naturalHeight * sin;
        const maxHeight = image.naturalWidth * sin + image.naturalHeight * cos;
        const scale = Math.min(1, WP_MAX_IMAGE_DIMENSION / Math.max(maxWidth, maxHeight), Math.sqrt(WP_MAX_IMAGE_PIXELS / (maxWidth * maxHeight)));
        const sourceWidth = Math.max(1, Math.round(image.naturalWidth * scale));
        const sourceHeight = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvasWidth = Math.max(1, Math.ceil(sourceWidth * cos + sourceHeight * sin));
        const canvasHeight = Math.max(1, Math.ceil(sourceWidth * sin + sourceHeight * cos));
        const canvas = document.createElement('canvas');
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Image editing is not available in this browser.');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvasWidth, canvasHeight);
        context.translate(canvasWidth / 2, canvasHeight / 2);
        context.rotate(radians);
        context.filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
        context.drawImage(image, -sourceWidth / 2, -sourceHeight / 2, sourceWidth, sourceHeight);
        return canvas.toDataURL('image/png');
    }

    function updateWpPreview(side) {
        const item = getWpSideState(side);
        const image = document.getElementById(`wp-image-${side}`);
        if (image) {
            const frame = document.getElementById(`wp-image-frame-${side}`);
            const stage = frame && frame.parentElement;
            if (frame && stage && image.complete && image.naturalWidth && stage.clientWidth) {
                const radians = (Number(item.angle) || 0) * Math.PI / 180;
                const cos = Math.abs(Math.cos(radians));
                const sin = Math.abs(Math.sin(radians));
                const rotatedWidth = image.naturalWidth * cos + image.naturalHeight * sin;
                const rotatedHeight = image.naturalWidth * sin + image.naturalHeight * cos;
                const scale = Math.min(1, Math.max(1, stage.clientWidth - 16) / rotatedWidth, 300 / rotatedHeight);
                frame.style.width = `${Math.ceil(rotatedWidth * scale)}px`;
                frame.style.height = `${Math.ceil(rotatedHeight * scale)}px`;
                image.style.position = 'absolute';
                image.style.left = '50%';
                image.style.top = '50%';
                image.style.width = `${image.naturalWidth * scale}px`;
                image.style.height = `${image.naturalHeight * scale}px`;
                image.style.maxWidth = 'none';
                image.style.maxHeight = 'none';
            }
            image.style.transform = `translate(-50%, -50%) rotate(${item.angle}deg)`;
            image.style.filter = `brightness(${item.brightness}%) contrast(${item.contrast}%) saturate(${item.saturation}%)`;
        }
        const angleValue = document.getElementById(`wp-angle-value-${side}`);
        if (angleValue) angleValue.textContent = `${Number(item.angle).toFixed(1)}°`;
        ['brightness', 'contrast', 'saturation'].forEach(key => {
            const value = document.getElementById(`wp-${key}-value-${side}`);
            if (value) value.textContent = String(item[key]);
        });
        const cropEnableButton = document.getElementById(`wp-crop-enable-${side}`);
        const hasEdits = Math.abs(Number(item.angle) || 0) > 0.01 ||
            Number(item.brightness) !== 100 || Number(item.contrast) !== 100 || Number(item.saturation) !== 100;
        if (cropEnableButton) {
            cropEnableButton.disabled = hasEdits;
            cropEnableButton.title = hasEdits ? 'Pehle Apply karein' : '';
        }
        const cropApplyButton = document.getElementById(`wp-crop-apply-${side}`);
        if (cropApplyButton) cropApplyButton.disabled = !item.cropSelection;
    }

    function updateWpCropOverlay(side) {
        const item = getWpSideState(side);
        const frame = document.getElementById(`wp-image-frame-${side}`);
        const overlay = document.getElementById(`wp-crop-selection-${side}`);
        const hint = document.getElementById(`wp-crop-hint-${side}`);
        if (frame) frame.classList.toggle('crop-mode', item.cropMode);
        if (overlay) {
            if (item.cropSelection) {
                const crop = item.cropSelection;
                overlay.hidden = false;
                overlay.style.left = `${crop.x * 100}%`;
                overlay.style.top = `${crop.y * 100}%`;
                overlay.style.width = `${crop.w * 100}%`;
                overlay.style.height = `${crop.h * 100}%`;
            } else {
                overlay.hidden = true;
            }
        }
        if (hint) {
            hint.textContent = item.cropMode
                ? 'Image par drag karke crop area select karein.'
                : (item.cropSelection ? 'Area select ho gaya. Crop button dabayein.' : '');
        }
        updateWpPreview(side);
    }

    function renderWhatsappPrint(ws) {
        const renderSide = (side, idx) => {
            const item = getWpSideState(side);
            const label = side === 'front' ? 'Aage (Front)' : 'Peeche (Back)';
            if (!item.src) {
                return `
                    <div class="wp-side-card">
                        <div class="wp-side-heading">
                            <strong>📷 ${label}</strong>
                            <span class="wp-side-badge">Side ${idx + 1}</span>
                        </div>
                        <label class="wp-drop" data-side="${side}">
                            <span class="wp-drop-icon">🖼️</span>
                            <span>Click karein ya drag karein</span>
                            <input type="file" id="wp-file-${side}" accept="image/*" hidden />
                        </label>
                    </div>
                `;
            }
            const crop = item.cropSelection;
            const hasEdits = Math.abs(Number(item.angle) || 0) > 0.01 ||
                Number(item.brightness) !== 100 || Number(item.contrast) !== 100 || Number(item.saturation) !== 100;
            return `
                <div class="wp-side-card">
                    <div class="wp-side-heading">
                        <strong>📷 ${label}</strong>
                        <span class="wp-side-badge">Side ${idx + 1}</span>
                        <button type="button" class="wp-clear-side" title="Is side ki photo hataayein" onclick="TollsApp.clearWp('${side}')">✕</button>
                    </div>
                    <div class="wp-preview-stage">
                        <div class="wp-image-frame ${item.cropMode ? 'crop-mode' : ''}" id="wp-image-frame-${side}">
                            <img class="wp-preview-image" id="wp-image-${side}" src="${item.src}" alt="${label} preview"
                                style="transform:rotate(${item.angle}deg);filter:brightness(${item.brightness}%) contrast(${item.contrast}%) saturate(${item.saturation}%);" />
                            <div class="wp-crop-selection" id="wp-crop-selection-${side}" ${crop ? '' : 'hidden'}
                                style="${crop ? `left:${crop.x * 100}%;top:${crop.y * 100}%;width:${crop.w * 100}%;height:${crop.h * 100}%;` : ''}"></div>
                        </div>
                    </div>
                    <div class="wp-edit-section">
                        <div class="wp-section-title">📐 SEEDHA KARO</div>
                        <label class="wp-range-label" for="wp-angle-${side}"><span>Angle</span><span id="wp-angle-value-${side}">${Number(item.angle).toFixed(1)}°</span></label>
                        <input class="wp-range" id="wp-angle-${side}" type="range" min="-180" max="180" step="0.5" value="${item.angle}"
                            oninput="TollsApp.updateWpControl('${side}','angle',this.value)" />
                        <div class="wp-action-row">
                            <button type="button" class="wp-btn wp-btn-apply" onclick="TollsApp.applyWpEdits('${side}')">✅ Apply</button>
                            <button type="button" class="wp-btn" onclick="TollsApp.resetWpEdits('${side}')">↺ Reset</button>
                            <button type="button" class="wp-btn" onclick="TollsApp.rotateWpSide('${side}',-90)">↺ 90°L</button>
                            <button type="button" class="wp-btn" onclick="TollsApp.rotateWpSide('${side}',90)">↻ 90°R</button>
                            <button type="button" class="wp-btn" id="wp-crop-enable-${side}" ${hasEdits ? 'disabled title="Pehle Apply karein"' : ''} onclick="TollsApp.setWpCropMode('${side}')">✂️ Crop</button>
                            <button type="button" class="wp-btn" id="wp-crop-apply-${side}" ${crop ? '' : 'disabled'} onclick="TollsApp.cropWpSide('${side}')">↺ Crop</button>
                        </div>
                        <div class="wp-crop-hint" id="wp-crop-hint-${side}">${item.cropMode ? 'Image par drag karke crop area select karein.' : (crop ? 'Area select ho gaya. Crop button dabayein.' : '')}</div>
                        <div class="wp-section-title wp-color-title">🎨 RANG &amp; ROSHNI</div>
                        ${[
                            ['brightness', '🔆 Brightness', 0, 200],
                            ['contrast', '🌗 Contrast', 0, 200],
                            ['saturation', '🎨 Saturation', 0, 200]
                        ].map(([key, title, min, max]) => `
                            <label class="wp-range-label" for="wp-${key}-${side}"><span>${title}</span><span id="wp-${key}-value-${side}">${item[key]}</span></label>
                            <input class="wp-range" id="wp-${key}-${side}" type="range" min="${min}" max="${max}" step="1" value="${item[key]}"
                                oninput="TollsApp.updateWpControl('${side}','${key}',this.value)" />
                        `).join('')}
                    </div>
                </div>
            `;
        };
        const hasAnyImage = !!(state.wpFront.src || state.wpBack.src);
        const combined = state.wpCombinedDataUrl;
        ws.innerHTML = `
            <div class="wp-dark-wrap">
                <div style="text-align:center;">
                    <h1 style="margin:0 0 6px;font-size:22px;color:#e2e8f0;font-weight:800;">🪪 Aadhaar Card Combiner</h1>
                    <div style="font-size:12.5px;color:#94a3b8;">Upload · Seedha Karo · Crop · Combine · Print / Download</div>
                </div>
                <div class="wp-cards-grid">
                    ${['front', 'back'].map(renderSide).join('')}
                </div>
                ${hasAnyImage ? `
                    <div class="wp-combine-box">
                        <div class="wp-combine-title">🔗 Combine &amp; Download</div>
                        <div class="wp-combine-controls">
                            <label for="wp-layout">Layout:</label>
                            <select id="wp-layout" onchange="TollsApp.setWpLayout(this.value)">
                                <option value="left-right" ${state.wpLayout === 'left-right' ? 'selected' : ''}>Left-Right</option>
                                <option value="top-bottom" ${state.wpLayout === 'top-bottom' ? 'selected' : ''}>Upar-Neeche</option>
                            </select>
                            <label for="wp-gap">Gap:</label>
                            <input class="wp-range wp-gap-range" id="wp-gap" type="range" min="0" max="100" step="1" value="${state.wpGap}"
                                oninput="TollsApp.setWpGap(this.value)" />
                            <span id="wp-gap-value">${state.wpGap}px</span>
                            <button type="button" class="wp-btn wp-btn-combine" onclick="TollsApp.combineWpImages()">⚡ Combine Karo</button>
                        </div>
                        <div id="wp-output-stale" class="wp-stale-message" hidden>Settings badli hain. Naya preview banane ke liye Combine Karo dabayein.</div>
                        ${combined ? `
                            <div class="wp-combined-result" id="wp-combined-result">
                                <p class="wp-combined-message">Combine ho gaya! Ab download ya print karo.</p>
                                <div class="wp-output-preview"><img src="${combined}" alt="Combined front and back preview" /></div>
                                <div class="wp-size-row">
                                    <strong>📦 Size:</strong>
                                    <label><input type="radio" name="wp-size-mode" value="original" ${state.wpSizeMode === 'original' ? 'checked' : ''}
                                        onchange="TollsApp.setWpSizeMode('original')" /> Original</label>
                                    <label><input type="radio" name="wp-size-mode" value="custom" ${state.wpSizeMode === 'custom' ? 'checked' : ''}
                                        onchange="TollsApp.setWpSizeMode('custom')" /> Custom KB</label>
                                    <span class="wp-original-size">(Original: ~${(state.wpCombinedBytes / 1024).toFixed(1)} KB)</span>
                                    ${state.wpSizeMode === 'custom' ? `
                                        <input class="wp-custom-kb" type="number" min="10" max="10000" step="10" value="${state.wpCustomKb}"
                                            aria-label="Custom output size in KB" oninput="TollsApp.setWpCustomKb(this.value)" />
                                        <span>KB</span>
                                        <span class="wp-size-note">Custom size JPG/PDF par lagega; PNG lossless rahega.</span>
                                    ` : ''}
                                </div>
                                <div class="wp-download-row">
                                    <button type="button" class="wp-btn wp-btn-jpg" onclick="TollsApp.downloadWpCombined('jpg')">⬇️ JPG</button>
                                    <button type="button" class="wp-btn wp-btn-png" onclick="TollsApp.downloadWpCombined('png')">⬇️ PNG</button>
                                    <button type="button" class="wp-btn wp-btn-pdf" onclick="TollsApp.downloadWpCombined('pdf')">⬇️ PDF</button>
                                    <button type="button" class="wp-btn wp-btn-print" onclick="TollsApp.printWpCombined()">🖨️ Print</button>
                                </div>
                            </div>
                        ` : ''}
                    </div>
                ` : ''}
            </div>
        `;

        ['front', 'back'].forEach(side => {
            const item = getWpSideState(side);
            const input = ws.querySelector(`#wp-file-${side}`);
            if (input) {
                input.addEventListener('change', () => {
                    const file = input.files && input.files[0];
                    input.value = '';
                    if (file) window.TollsApp.loadWpSide(side, { files: [file] });
                });
            }
            const drop = ws.querySelector(`.wp-drop[data-side="${side}"]`);
            if (drop) {
                drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('dragover'); });
                drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
                drop.addEventListener('drop', event => {
                    event.preventDefault();
                    drop.classList.remove('dragover');
                    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
                    if (file) window.TollsApp.loadWpSide(side, { files: [file] });
                });
            }
            const frame = ws.querySelector(`#wp-image-frame-${side}`);
            if (!frame) return;
            const previewImage = ws.querySelector(`#wp-image-${side}`);
            if (previewImage) {
                previewImage.addEventListener('load', () => updateWpPreview(side));
                updateWpPreview(side);
            }
            const point = event => {
                const rect = frame.getBoundingClientRect();
                return {
                    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
                    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
                };
            };
            frame.addEventListener('pointerdown', event => {
                if (!item.cropMode) return;
                event.preventDefault();
                item.cropStart = point(event);
                item.cropSelection = { x: item.cropStart.x, y: item.cropStart.y, w: 0, h: 0 };
                frame.setPointerCapture(event.pointerId);
                updateWpCropOverlay(side);
            });
            frame.addEventListener('pointermove', event => {
                if (!item.cropMode || !item.cropStart) return;
                const current = point(event);
                const start = item.cropStart;
                item.cropSelection = {
                    x: Math.min(start.x, current.x),
                    y: Math.min(start.y, current.y),
                    w: Math.abs(current.x - start.x),
                    h: Math.abs(current.y - start.y)
                };
                updateWpCropOverlay(side);
            });
            const finishCropSelection = () => {
                if (!item.cropMode) return;
                item.cropMode = false;
                item.cropStart = null;
                if (!item.cropSelection || item.cropSelection.w < 0.02 || item.cropSelection.h < 0.02) {
                    item.cropSelection = null;
                }
                updateWpCropOverlay(side);
            };
            frame.addEventListener('pointerup', finishCropSelection);
            frame.addEventListener('pointercancel', finishCropSelection);
        });
        if (window._wpResizeHandler) window.removeEventListener('resize', window._wpResizeHandler);
        window._wpResizeHandler = () => ['front', 'back'].forEach(updateWpPreview);
        window.addEventListener('resize', window._wpResizeHandler);
    }

    // ------------------------------------------------------------------------
    // 10 & 11. PASSWORD FINDER (AADHAAR PWD & PAN PWD)
    // ------------------------------------------------------------------------
    function renderPwdFinder(ws, kind) {
        const isAadhaar = kind === 'aadhaar';
        ws.innerHTML = `
            <div class="pwd-card">
                <div>
                    <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;">
                        <div style="width:42px;height:42px;border-radius:10px;background:${isAadhaar ? '#0284c7' : '#db2777'};color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:16px;">
                            ${isAadhaar ? '🔑' : 'ID'}
                        </div>
                        <div>
                            <h4 style="margin:0;font-size:15px;font-weight:800;">${isAadhaar ? 'Aadhaar PDF Cracker' : 'PAN Card Password Finder'}</h4>
                            <div style="font-size:12px;color:#64748b;">${isAadhaar ? 'Find password & unlock protected Aadhaar PDF' : 'Find password & unlock protected PAN Card PDF'}</div>
                        </div>
                    </div>
                    <div class="tolls-form-group">
                        <label class="tolls-form-label">Select Protected PDF</label>
                        <input type="file" id="tPwdFile" accept="application/pdf" />
                    </div>
                    ${isAadhaar ? `
                        <div class="tolls-form-group">
                            <label class="tolls-form-label">First 4 Letters of Name</label>
                            <input type="text" id="tPwdName4" maxlength="4" placeholder="e.g. ANIL (Optional)" />
                        </div>
                        <div class="pwd-tabs">
                            <button type="button" class="pwd-tab-btn active-blue" id="tPwdTab1">Age-Based</button>
                            <button type="button" class="pwd-tab-btn" id="tPwdTab2">Custom Year Range</button>
                        </div>
                        <div class="tolls-form-group" id="tPwdAgeWrap">
                            <label class="tolls-form-label">Approximate Age</label>
                            <input type="number" id="tPwdAge" placeholder="e.g. 32 (Optional)" />
                        </div>
                        <div class="tolls-form-group" id="tPwdRangeWrap" style="display:none;">
                            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                                <input type="number" id="tPwdYrFrom" value="1960" placeholder="From Year" />
                                <input type="number" id="tPwdYrTo" value="2020" placeholder="To Year" />
                            </div>
                        </div>
                    ` : `
                        <div class="pwd-tabs">
                            <button type="button" class="pwd-tab-btn active-pink" id="tPwdTab1">Smart Search</button>
                            <button type="button" class="pwd-tab-btn" id="tPwdTab2">Custom Date Range</button>
                        </div>
                        <div class="tolls-form-group">
                            <label class="tolls-form-label">Hints (Optional)</label>
                            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                                <input type="number" id="tPanYear" placeholder="Year (e.g. 1995)" />
                                <input type="number" id="tPanMonth" placeholder="Month (1-12)" min="1" max="12" />
                            </div>
                        </div>
                    `}
                    <div style="display:flex;gap:8px;">
                        <button type="button" class="tolls-btn tolls-btn-green" id="tPwdStartBtn">▶ START</button>
                        <button type="button" class="tolls-btn tolls-btn-gray" id="tPwdStopBtn" disabled>■ STOP</button>
                    </div>
                </div>
                <div class="pwd-status-box" id="tPwdStatusBox">
                    <div style="font-size:34px;">🛡️</div>
                    <strong style="font-size:14px;">Ready to Crack</strong>
                    <div style="font-size:12px;color:#64748b;" id="tPwdStatusMsg">Protected PDF select karein aur START dabaiye.</div>
                </div>
            </div>
        `;

        if (isAadhaar) {
            document.getElementById('tPwdTab1').onclick = () => {
                document.getElementById('tPwdAgeWrap').style.display = 'block';
                document.getElementById('tPwdRangeWrap').style.display = 'none';
            };
            document.getElementById('tPwdTab2').onclick = () => {
                document.getElementById('tPwdAgeWrap').style.display = 'none';
                document.getElementById('tPwdRangeWrap').style.display = 'block';
            };
        }

        document.getElementById('tPwdStopBtn').onclick = () => { state.pwdStopFlag = true; };
        document.getElementById('tPwdStartBtn').onclick = async () => {
            const fileEl = document.getElementById('tPwdFile');
            const f = fileEl.files && fileEl.files[0];
            if (!f) return alert('Kripya pehle protected PDF file select karein.');
            const statusMsg = document.getElementById('tPwdStatusMsg');
            const startBtn = document.getElementById('tPwdStartBtn');
            const stopBtn = document.getElementById('tPwdStopBtn');
            state.pwdStopFlag = false;
            startBtn.disabled = true;
            stopBtn.disabled = false;

            try {
                await ensureLibs(['pdfjs']);
                const bytes = await f.arrayBuffer();
                const candidates = [];
                if (isAadhaar) {
                    const name4 = (document.getElementById('tPwdName4').value || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
                    if (!name4 || name4.length < 4) {
                        statusMsg.textContent = 'Tip: Aadhaar PDF ke liye naam ke pehle 4 CAPITAL letters (e.g. ANIL) daalne par search turant ho jaati hai!';
                        startBtn.disabled = false; stopBtn.disabled = true;
                        return;
                    }
                    const age = parseInt(document.getElementById('tPwdAge').value, 10);
                    const curYr = new Date().getFullYear();
                    let yFrom = parseInt(document.getElementById('tPwdYrFrom')?.value, 10) || 1950;
                    let yTo = parseInt(document.getElementById('tPwdYrTo')?.value, 10) || curYr;
                    if (age > 0) { yFrom = curYr - age - 5; yTo = curYr - age + 5; }
                    for (let y = yTo; y >= yFrom; y--) candidates.push(`${name4}${y}`);
                } else {
                    const yrHint = parseInt(document.getElementById('tPanYear').value, 10);
                    const moHint = parseInt(document.getElementById('tPanMonth').value, 10);
                    const yStart = yrHint || 2005;
                    const yEnd = yrHint || 1965;
                    const mStart = moHint || 1;
                    const mEnd = moHint || 12;
                    for (let y = yStart; y >= yEnd; y--) {
                        for (let m = mStart; m <= mEnd; m++) {
                            for (let d = 1; d <= 31; d++) {
                                candidates.push(`${String(d).padStart(2, '0')}${String(m).padStart(2, '0')}${y}`);
                            }
                        }
                    }
                }

                let foundPwd = null;
                for (let i = 0; i < candidates.length && !state.pwdStopFlag; i++) {
                    const pwd = candidates[i];
                    if (i % 15 === 0) {
                        statusMsg.textContent = `Testing ${i + 1}/${candidates.length} (${pwd})...`;
                        await new Promise(r => setTimeout(r, 0));
                    }
                    try {
                        await window.pdfjsLib.getDocument({ data: bytes.slice(0), password: pwd }).promise;
                        foundPwd = pwd;
                        break;
                    } catch (_) { }
                }

                if (foundPwd) {
                    document.getElementById('tPwdStatusBox').innerHTML = `
                        <div style="font-size:34px;">🔓</div>
                        <strong style="color:#16a34a;font-size:15px;">Password Mil Gaya!</strong>
                        <div style="font-family:monospace;font-size:20px;font-weight:900;background:#dcfce7;color:#166534;padding:8px 14px;border-radius:8px;">${escTolls(foundPwd)}</div>
                    `;
                } else {
                    statusMsg.textContent = state.pwdStopFlag ? 'Search stopped by user.' : `Checked ${candidates.length} combinations — match nahi mila.`;
                }
            } catch (e) {
                statusMsg.textContent = 'Error: ' + e.message;
            } finally {
                startBtn.disabled = false;
                stopBtn.disabled = true;
            }
        };
    }

    // ------------------------------------------------------------------------
    // 12. PAC CODE (Local SQLite /api/pac)
    // ------------------------------------------------------------------------
    async function loadPacFromApi() {
        try {
            const res = await fetch('/api/pac?_t=' + Date.now(), { cache: 'no-store' });
            const json = await res.json();
            if (json && json.success) {
                state.pacData = json.data || [];
                state.pacStats = json.stats || { available: 0, total: 0, used: 0 };
            }
        } catch (_) { }
    }

    let pacBroadcast = null;
    try {
        if (typeof BroadcastChannel !== 'undefined') {
            pacBroadcast = new BroadcastChannel('pac_sync_v1');
            pacBroadcast.onmessage = () => {
                if (state.activeTab === 'pac_code') {
                    const ws = document.getElementById('tollsWorkspace');
                    if (ws) renderPacCodeTool(ws);
                }
                if (state.pacHostEl && document.body.contains(state.pacHostEl)) {
                    renderPacCodeTool(state.pacHostEl);
                }
            };
        }
    } catch (_) { }

    window.addEventListener('storage', (e) => {
        if (e.key === 'pac_sync_ts') {
            if (state.activeTab === 'pac_code') {
                const ws = document.getElementById('tollsWorkspace');
                if (ws) renderPacCodeTool(ws);
            }
            if (state.pacHostEl && document.body.contains(state.pacHostEl)) {
                renderPacCodeTool(state.pacHostEl);
            }
        }
    });

    function notifyPacChanged() {
        try { if (pacBroadcast) pacBroadcast.postMessage({ ts: Date.now() }); } catch (_) { }
        try { localStorage.setItem('pac_sync_ts', String(Date.now())); } catch (_) { }
    }

    function getActivePacTarget() {
        if (state.pacHostEl && document.body.contains(state.pacHostEl) && state.pacHostEl.closest('#page-pac.active')) {
            return state.pacHostEl;
        }
        return document.getElementById('tollsWorkspace');
    }

    let pacPopupAutoCloseTimer = null;

    function closePacGeneratedPopup() {
        if (pacPopupAutoCloseTimer) {
            clearInterval(pacPopupAutoCloseTimer);
            pacPopupAutoCloseTimer = null;
        }
        const existing = document.getElementById('pacGeneratedPopup');
        if (existing) existing.remove();
        document.removeEventListener('keydown', onPacPopupEsc);
    }

    function onPacPopupEsc(e) {
        if (e.key === 'Escape') closePacGeneratedPopup();
    }

    function showPacGeneratedPopup(pacRow, autoCopied) {
        closePacGeneratedPopup();
        if (!pacRow || !pacRow.PACCode) return;

        const code = String(pacRow.PACCode);
        const overlay = document.createElement('div');
        overlay.id = 'pacGeneratedPopup';
        overlay.className = 'pac2-popup-backdrop';
        overlay.innerHTML = `
            <div class="pac2-popup-card" role="dialog" aria-modal="true" aria-label="PAC Code Generated">
                <button type="button" class="pac2-popup-close" id="pacPopupCloseBtn" title="Close">✕</button>
                <div class="pac2-popup-badge">✅ PAC Code Ready &amp; Used Marked</div>
                <h3 class="pac2-popup-title">🔑 Naya PAC Code Generate Ho Gaya</h3>
                <div class="pac2-popup-code" id="pacPopupCodeBox" title="Click to copy">${escTolls(code)}</div>
                <div class="pac2-popup-copy-msg" id="pacPopupCopyMsg">
                    ${autoCopied ? '📋 Clipboard par Auto-Copy ho gaya!' : '📋 Copy button dabakar copy karein'}
                </div>
                <div class="pac2-popup-actions">
                    <button type="button" class="pac2-popup-btn copy" id="pacPopupCopyBtn">📋 Copy PAC</button>
                    <button type="button" class="pac2-popup-btn hold" id="pacPopupHoldBtn">🟡 Hold (Error)</button>
                    <button type="button" class="pac2-popup-btn done" id="pacPopupDoneBtn">OK / Close (10s)</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);
        document.addEventListener('keydown', onPacPopupEsc);

        const copyAction = async () => {
            try {
                await navigator.clipboard.writeText(code);
                const msgEl = document.getElementById('pacPopupCopyMsg');
                if (msgEl) msgEl.textContent = '✅ PAC Code Copy Ho Gaya!';
            } catch (_) {
                const msgEl = document.getElementById('pacPopupCopyMsg');
                if (msgEl) msgEl.textContent = '⚠️ Copy fail — code select karke Ctrl+C karein';
            }
        };

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closePacGeneratedPopup();
        });
        document.getElementById('pacPopupCloseBtn')?.addEventListener('click', closePacGeneratedPopup);
        document.getElementById('pacPopupDoneBtn')?.addEventListener('click', closePacGeneratedPopup);
        document.getElementById('pacPopupCopyBtn')?.addEventListener('click', copyAction);
        document.getElementById('pacPopupCodeBox')?.addEventListener('click', copyAction);
        document.getElementById('pacPopupHoldBtn')?.addEventListener('click', async () => {
            closePacGeneratedPopup();
            await window.TollsApp.setPacStatus(pacRow.PACID, 'Hold');
        });

        let remainingSec = 10;
        pacPopupAutoCloseTimer = setInterval(() => {
            remainingSec -= 1;
            if (remainingSec <= 0) {
                closePacGeneratedPopup();
                return;
            }
            const doneBtn = document.getElementById('pacPopupDoneBtn');
            if (doneBtn) doneBtn.textContent = `OK / Close (${remainingSec}s)`;
        }, 1000);
    }

    function playTollsPacBeep() {
        if (state.pacSoundMuted || state.pacSoundVol <= 0) return;
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            const ctx = new AudioCtx();
            const vol = Math.max(0.05, Math.min(1, state.pacSoundVol || 0.6));
            const tone = (freq, start, dur) => {
                const osc = ctx.createOscillator();
                const g = ctx.createGain();
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(freq, ctx.currentTime + start);
                g.gain.setValueAtTime(0.001, ctx.currentTime + start);
                g.gain.exponentialRampToValueAtTime(vol, ctx.currentTime + start + 0.02);
                g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur);
                osc.connect(g);
                g.connect(ctx.destination);
                osc.start(ctx.currentTime + start);
                osc.stop(ctx.currentTime + start + dur + 0.02);
            };
            tone(880, 0, 0.18);
            tone(1174.66, 0.19, 0.30);
            setTimeout(() => { try { ctx.close(); } catch (_) { } }, 750);
        } catch (_) { }
    }

    function parsePacDateMs(raw) {
        if (!raw) return 0;
        const s = String(raw).trim();
        if (!s) return 0;
        const normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s) ? s.replace(' ', 'T') : s;
        const t = new Date(normalized).getTime();
        return Number.isFinite(t) ? t : 0;
    }

    function formatPacDateTime(raw) {
        if (!raw) return '-';
        const s = String(raw).trim();
        if (!s) return '-';
        const normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s) ? s.replace(' ', 'T') : s;
        const d = new Date(normalized);
        if (isNaN(d.getTime())) return s;
        return d.toLocaleString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: true
        });
    }

    async function renderPacCodeTool(ws) {
        await loadPacFromApi();
        const pad2 = n => String(n).padStart(2, '0');
        const toLocalYMD = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
        const nowD = new Date();
        const today = toLocalYMD(nowD);
        const monthPrefix = today.slice(0, 7);
        const yestDate = toLocalYMD(new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - 1));
        const usedRows = state.pacData.filter(r => r.Status === 'Used');
        const holdRows = state.pacData.filter(r => r.Status === 'Hold');
        const availRows = state.pacData.filter(r => r.Status === 'Available');
        const usedStamp = r => String(r.UsedDate || r.UpdatedAt || r.GenerationDate || '').slice(0, 10);
        const addedStamp = r => String(r.GenerationDate || r.CreatedAt || '').slice(0, 10);
        const fmtDt = raw => formatPacDateTime(raw);
        const lastFetchedRow = state.pacLastFetched ? state.pacData.find(r => r.PACCode === state.pacLastFetched) : null;
        const todayUsed = usedRows.filter(r => usedStamp(r) === today).length;
        const yestUsed = usedRows.filter(r => usedStamp(r) === yestDate).length;
        const monthUsed = usedRows.filter(r => usedStamp(r).startsWith(monthPrefix)).length;

        const filteredUsed = usedRows.filter(r => {
            if (state.pacSearchUsed && !String(r.PACCode || '').toLowerCase().includes(state.pacSearchUsed.toLowerCase())) return false;
            const d = usedStamp(r);
            if (state.pacStartUsed && d < state.pacStartUsed) return false;
            if (state.pacEndUsed && d > state.pacEndUsed) return false;
            return true;
        }).sort((a, b) => {
            const diff = parsePacDateMs(b.UsedDate || b.UpdatedAt || b.GenerationDate || b.CreatedAt)
                - parsePacDateMs(a.UsedDate || a.UpdatedAt || a.GenerationDate || a.CreatedAt);
            return diff !== 0 ? diff : ((Number(b.PACID) || 0) - (Number(a.PACID) || 0));
        });

        const filteredHold = holdRows
            .filter(r => !state.pacSearchHold || String(r.PACCode || '').toLowerCase().includes(state.pacSearchHold.toLowerCase()))
            .sort((a, b) => {
                const diff = parsePacDateMs(b.UpdatedAt || b.GenerationDate || b.CreatedAt)
                    - parsePacDateMs(a.UpdatedAt || a.GenerationDate || a.CreatedAt);
                return diff !== 0 ? diff : ((Number(b.PACID) || 0) - (Number(a.PACID) || 0));
            });

        const filteredAdded = state.pacData.filter(r => {
            if (state.pacFilterAdded !== 'all' && r.Status !== state.pacFilterAdded) return false;
            if (state.pacSearchAdded && !String(r.PACCode || '').toLowerCase().includes(state.pacSearchAdded.toLowerCase())) return false;
            return true;
        }).sort((a, b) => {
            const diff = parsePacDateMs(b.GenerationDate || b.CreatedAt)
                - parsePacDateMs(a.GenerationDate || a.CreatedAt);
            return diff !== 0 ? diff : ((Number(b.PACID) || 0) - (Number(a.PACID) || 0));
        });

        const activeTabRows = state.pacSubTab === 'used' ? filteredUsed
            : (state.pacSubTab === 'hold' ? filteredHold
                : (state.pacSubTab === 'added' ? filteredAdded : []));
        state.pacVisibleIds = activeTabRows.map(r => r.PACID);
        const visibleIdSet = new Set(state.pacVisibleIds);
        const selectedVisibleCount = state.pacVisibleIds.filter(id => state.pacSelectedIds.has(id)).length;
        const allVisibleSelected = state.pacVisibleIds.length > 0 && selectedVisibleCount === state.pacVisibleIds.length;
        const renderBulkBar = (tabMode) => {
            if (!activeTabRows.length) return '';
            const dis = selectedVisibleCount === 0 ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : '';
            return `
                <div class="pac2-card" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;background:#f8fafc;border-color:#cbd5e1;padding:8px 12px;">
                    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                        <span style="font-weight:800;font-size:12px;color:#0f172a;">☑️ Selected: <span id="tPacSelCount" style="color:#2563eb;">${selectedVisibleCount}</span> / ${activeTabRows.length}</span>
                        <span style="color:#94a3b8;">|</span>
                        <span style="font-size:11.5px;color:#475569;">S.No. Range:</span>
                        <input type="number" id="tPacRangeFrom" min="1" max="${activeTabRows.length}" placeholder="1" style="width:58px!important;padding:3px 6px!important;font-size:11.5px!important;" />
                        <span style="font-size:11.5px;color:#475569;">to</span>
                        <input type="number" id="tPacRangeTo" min="1" max="${activeTabRows.length}" placeholder="${Math.min(20, activeTabRows.length)}" style="width:58px!important;padding:3px 6px!important;font-size:11.5px!important;" />
                        <button type="button" class="tolls-btn tolls-btn-gray" style="padding:4px 9px;font-size:11px;" onclick="TollsApp.selectPacRange()">Select Range</button>
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                        ${tabMode !== 'used' ? `<button type="button" class="tolls-btn tolls-btn-blue" style="padding:4px 10px;font-size:11.5px;" onclick="TollsApp.bulkSetPacStatus('Used')" ${dis}>✅ Bulk Used</button>` : ''}
                        <button type="button" class="tolls-btn tolls-btn-green" style="padding:4px 10px;font-size:11.5px;" onclick="TollsApp.bulkSetPacStatus('Available')" ${dis}>🔄 Bulk Restore</button>
                        ${tabMode !== 'hold' ? `<button type="button" class="tolls-btn tolls-btn-gray" style="padding:4px 10px;font-size:11.5px;background:#fef3c7;color:#b45309;" onclick="TollsApp.bulkSetPacStatus('Hold')" ${dis}>🟡 Bulk Hold</button>` : ''}
                        <button type="button" class="tolls-btn tolls-btn-red" style="padding:4px 10px;font-size:11.5px;" onclick="TollsApp.bulkDeletePacs()" ${dis}>🗑️ Bulk Delete</button>
                        ${selectedVisibleCount > 0 ? `<button type="button" class="tolls-btn tolls-btn-gray" style="padding:4px 8px;font-size:11px;" onclick="TollsApp.clearPacSelection()">✕ Clear</button>` : ''}
                    </div>
                </div>
            `;
        };

        const last7Days = Array.from({ length: 7 }, (_, i) => {
            const d = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - (6 - i));
            const ymd = toLocalYMD(d);
            const lbl = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
            const cnt = state.pacData.filter(r => addedStamp(r) === ymd).length;
            return { lbl, cnt };
        });

        ws.innerHTML = `
            <div class="pac2-banner">
                <div>
                    <strong style="font-size:15.5px;">Universe PAC v2.0 Pro</strong>
                    <div style="font-size:11.5px;opacity:0.85;">👤 Local SQLite Sync • Auto-Capture Ready</div>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button type="button" class="tolls-top-btn" onclick="TollsApp.exportPacCsv()">📥 Export CSV</button>
                    <button type="button" class="tolls-top-btn" onclick="TollsApp.printPacReport()">🖨️ Print Report</button>
                    <button type="button" class="tolls-top-btn" onclick="TollsApp.refreshPac(this)">🔄 Refresh Data</button>
                </div>
            </div>
            <div class="pac2-subtabs">
                <button type="button" class="pac2-subtab ${state.pacSubTab === 'dashboard' ? 'active' : ''}" onclick="TollsApp.setPacSub('dashboard')">📊 Dashboard</button>
                <button type="button" class="pac2-subtab ${state.pacSubTab === 'used' ? 'active' : ''}" onclick="TollsApp.setPacSub('used')">📑 Used PACs (${usedRows.length})</button>
                <button type="button" class="pac2-subtab ${state.pacSubTab === 'hold' ? 'active' : ''}" onclick="TollsApp.setPacSub('hold')">🟡 Hold PACs (${holdRows.length})</button>
                <button type="button" class="pac2-subtab ${state.pacSubTab === 'added' ? 'active' : ''}" onclick="TollsApp.setPacSub('added')">📦 Added PACs (${state.pacData.length})</button>
                <button type="button" class="pac2-subtab ${state.pacSubTab === 'setup' ? 'active' : ''}" onclick="TollsApp.setPacSub('setup')">⚙️ Profile &amp; Setup</button>
            </div>
            ${state.pacSubTab === 'dashboard' ? `
                <div class="pac2-stats-grid">
                    <div class="pac2-stat-card blue"><div class="pac2-stat-label">TOTAL CODES</div><div class="pac2-stat-val">${state.pacStats.total || 0}</div></div>
                    <div class="pac2-stat-card green"><div class="pac2-stat-label">AVAILABLE</div><div class="pac2-stat-val" style="color:#16a34a;">${availRows.length}</div></div>
                    <div class="pac2-stat-card amber"><div class="pac2-stat-label">🟡 HOLD (SERVER ERROR)</div><div class="pac2-stat-val" style="color:#d97706;">${holdRows.length}</div></div>
                    <div class="pac2-stat-card slate"><div class="pac2-stat-label">USED</div><div class="pac2-stat-val">${usedRows.length}</div></div>
                    <div class="pac2-stat-card cyan"><div class="pac2-stat-label">TODAY PAC USED</div><div class="pac2-stat-val">${todayUsed}</div></div>
                    <div class="pac2-stat-card purple"><div class="pac2-stat-label">YESTERDAY PAC USED</div><div class="pac2-stat-val">${yestUsed}</div></div>
                    <div class="pac2-stat-card pink"><div class="pac2-stat-label">THIS MONTH PAC USED</div><div class="pac2-stat-val">${monthUsed}</div></div>
                </div>
                <div class="pac2-action-panel">
                    <div style="display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
                        <div class="pac2-code-display">${escTolls(state.pacLastFetched || '--------')}</div>
                        ${state.pacLastFetched ? `<button type="button" class="tolls-top-btn" onclick="TollsApp.copyLastPac()">📋 Copy Again</button>` : ''}
                    </div>
                    ${lastFetchedRow ? `<div style="font-size:11.5px;color:#94a3b8;margin-bottom:6px;">🕒 ${escTolls(fmtDt(lastFetchedRow.UsedDate || lastFetchedRow.UpdatedAt || lastFetchedRow.GenerationDate))}</div>` : ''}
                    <div style="margin:8px 0;">
                        <label style="font-size:12.5px;color:#e2e8f0;cursor:pointer;">
                            <input type="checkbox" ${state.pacUseHoldFirst ? 'checked' : ''} onchange="TollsApp.togglePacHoldFirst(this.checked)" />
                            Use 🟡 Hold PACs First (if available)
                        </label>
                    </div>
                    <button type="button" class="pac2-get-btn" onclick="TollsApp.getNextPac()" ${(availRows.length || (state.pacUseHoldFirst && holdRows.length)) ? '' : 'disabled'}>
                        Get Next PAC
                    </button>
                    <div style="font-size:12px;color:#cbd5e1;margin-top:10px;">Click to fetch and mark as "Used" (auto-copied to clipboard with sound alert)</div>
                </div>
            ` : state.pacSubTab === 'used' ? `
                <div class="pac2-stats-grid" style="grid-template-columns:repeat(3,1fr);">
                    <div class="pac2-stat-card blue"><div class="pac2-stat-label">TOTAL USED</div><div class="pac2-stat-val">${usedRows.length}</div></div>
                    <div class="pac2-stat-card cyan"><div class="pac2-stat-label">USED TODAY</div><div class="pac2-stat-val">${todayUsed}</div></div>
                    <div class="pac2-stat-card purple"><div class="pac2-stat-label">RANGE RESULT</div><div class="pac2-stat-val">${filteredUsed.length}</div></div>
                </div>
                <div class="pac2-card" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;">
                    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                        <input type="text" placeholder="Search PAC code..." value="${escTolls(state.pacSearchUsed)}" oninput="TollsApp.setPacFilter('pacSearchUsed', this.value)" style="width:170px!important;" />
                        <input type="date" value="${escTolls(state.pacStartUsed)}" onchange="TollsApp.setPacFilter('pacStartUsed', this.value)" style="width:140px!important;" />
                        <input type="date" value="${escTolls(state.pacEndUsed)}" onchange="TollsApp.setPacFilter('pacEndUsed', this.value)" style="width:140px!important;" />
                    </div>
                    <div style="display:flex;gap:6px;align-items:center;">
                        <input type="text" id="tPacRestoreCode" placeholder="Enter 8-digit PAC..." style="width:155px!important;" />
                        <button type="button" class="tolls-btn tolls-btn-blue" onclick="TollsApp.restorePacByCode()">♻️ Restore to Bank</button>
                    </div>
                </div>
                ${renderBulkBar('used')}
                <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
                    <thead><tr style="background:#f1f5f9;text-align:left;"><th style="padding:8px;width:32px;"><input type="checkbox" ${allVisibleSelected ? 'checked' : ''} onchange="TollsApp.togglePacSelectAll(this.checked)" title="Select All" /></th><th style="padding:8px;width:48px;">S.NO.</th><th style="padding:8px;">PAC CODE</th><th style="padding:8px;">USED DATE &amp; TIME</th><th style="padding:8px;text-align:right;">ACTION</th></tr></thead>
                    <tbody>
                        ${filteredUsed.map((r, idx) => `
                            <tr style="border-bottom:1px solid #e2e8f0;${state.pacSelectedIds.has(r.PACID) ? 'background:#eff6ff;' : ''}">
                                <td style="padding:8px;"><input type="checkbox" ${state.pacSelectedIds.has(r.PACID) ? 'checked' : ''} onchange="TollsApp.togglePacSelect(${r.PACID}, this.checked)" /></td>
                                <td style="padding:8px;font-weight:700;color:#64748b;">${idx + 1}</td>
                                <td style="padding:8px;font-family:monospace;font-weight:800;">${escTolls(r.PACCode)}</td>
                                <td style="padding:8px;color:#475569;white-space:nowrap;">${escTolls(fmtDt(r.UsedDate || r.UpdatedAt || r.GenerationDate))}</td>
                                <td style="padding:8px;text-align:right;white-space:nowrap;">
                                    <button type="button" class="tolls-btn tolls-btn-green" style="padding:4px 9px;font-size:11px;" onclick="TollsApp.setPacStatus(${r.PACID}, 'Available')">🔄 Restore</button>
                                    <button type="button" class="tolls-btn tolls-btn-gray" style="padding:4px 9px;font-size:11px;background:#fef3c7;color:#b45309;" onclick="TollsApp.setPacStatus(${r.PACID}, 'Hold')">🟡 Hold</button>
                                    <button type="button" class="tolls-btn tolls-btn-red" style="padding:4px 9px;font-size:11px;" onclick="TollsApp.deletePacRow(${r.PACID})">🗑️</button>
                                </td>
                            </tr>
                        `).join('') || '<tr><td colspan="5" style="padding:18px;text-align:center;color:#64748b;">No used PACs found</td></tr>'}
                    </tbody>
                </table>
            ` : state.pacSubTab === 'hold' ? `
                <div class="pac2-stats-grid" style="grid-template-columns:repeat(2,1fr);">
                    <div class="pac2-stat-card amber"><div class="pac2-stat-label">TOTAL HOLD PACS</div><div class="pac2-stat-val">${holdRows.length}</div></div>
                    <div class="pac2-stat-card green"><div class="pac2-stat-label">AVAILABLE BANK</div><div class="pac2-stat-val">${availRows.length}</div></div>
                </div>
                <div class="pac2-card" style="background:#fffbeb;border-color:#fde68a;font-size:12.5px;color:#92400e;">
                    <b>🟡 Hold PACs Vault (Server Issue / Pending Retry):</b> Agar UIDAI/CSC server error ki wajah se PAC submit na ho sake to use yahan Hold par rakhein aur baad mein wapas Available kar lein.
                </div>
                <div class="pac2-card" style="display:flex;gap:8px;flex-wrap:wrap;justify-content:space-between;align-items:center;">
                    <input type="text" placeholder="Search Hold PACs..." value="${escTolls(state.pacSearchHold)}" oninput="TollsApp.setPacFilter('pacSearchHold', this.value)" style="width:200px!important;" />
                    <div style="display:flex;gap:6px;align-items:center;">
                        <input type="text" id="tPacHoldCode" placeholder="Enter 8-digit PAC..." style="width:160px!important;" />
                        <button type="button" class="tolls-btn tolls-btn-orange" style="padding:7px 14px;" onclick="TollsApp.holdPacByCode()">🟡 Put on Hold</button>
                    </div>
                </div>
                ${renderBulkBar('hold')}
                <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
                    <thead><tr style="background:#f1f5f9;text-align:left;"><th style="padding:8px;width:32px;"><input type="checkbox" ${allVisibleSelected ? 'checked' : ''} onchange="TollsApp.togglePacSelectAll(this.checked)" title="Select All" /></th><th style="padding:8px;width:48px;">S.NO.</th><th style="padding:8px;">PAC CODE</th><th style="padding:8px;">ADDED DATE &amp; TIME</th><th style="padding:8px;">HOLD UPDATED</th><th style="padding:8px;">STATUS</th><th style="padding:8px;text-align:right;">ACTION</th></tr></thead>
                    <tbody>
                        ${filteredHold.map((r, idx) => `
                            <tr style="border-bottom:1px solid #e2e8f0;${state.pacSelectedIds.has(r.PACID) ? 'background:#eff6ff;' : ''}">
                                <td style="padding:8px;"><input type="checkbox" ${state.pacSelectedIds.has(r.PACID) ? 'checked' : ''} onchange="TollsApp.togglePacSelect(${r.PACID}, this.checked)" /></td>
                                <td style="padding:8px;font-weight:700;color:#64748b;">${idx + 1}</td>
                                <td style="padding:8px;font-family:monospace;font-weight:800;">${escTolls(r.PACCode)}</td>
                                <td style="padding:8px;white-space:nowrap;">${escTolls(fmtDt(r.GenerationDate || r.CreatedAt))}</td>
                                <td style="padding:8px;color:#64748b;white-space:nowrap;">${escTolls(fmtDt(r.UpdatedAt || r.GenerationDate))}</td>
                                <td style="padding:8px;"><span style="background:#fef3c7;color:#b45309;padding:2px 8px;border-radius:999px;font-weight:700;font-size:11px;">🟡 Hold</span></td>
                                <td style="padding:8px;text-align:right;white-space:nowrap;">
                                    <button type="button" class="tolls-btn tolls-btn-green" style="padding:4px 9px;font-size:11px;" onclick="TollsApp.setPacStatus(${r.PACID}, 'Available')">⚡ Move to Available</button>
                                    <button type="button" class="tolls-btn tolls-btn-blue" style="padding:4px 9px;font-size:11px;" onclick="TollsApp.setPacStatus(${r.PACID}, 'Used')">✅ Used</button>
                                    <button type="button" class="tolls-btn tolls-btn-red" style="padding:4px 9px;font-size:11px;" onclick="TollsApp.deletePacRow(${r.PACID})">🗑️</button>
                                </td>
                            </tr>
                        `).join('') || '<tr><td colspan="7" style="padding:18px;text-align:center;color:#64748b;">Koi Hold PAC nahi hai</td></tr>'}
                    </tbody>
                </table>
            ` : state.pacSubTab === 'added' ? `
                <div class="pac2-stats-grid" style="grid-template-columns:repeat(2,1fr);">
                    <div class="pac2-stat-card blue"><div class="pac2-stat-label">TOTAL ADDED</div><div class="pac2-stat-val">${state.pacData.length}</div></div>
                    <div class="pac2-stat-card green"><div class="pac2-stat-label">AVAILABLE NOW</div><div class="pac2-stat-val">${availRows.length}</div></div>
                </div>
                <div class="pac2-days-strip">
                    ${last7Days.map(d => `<div class="pac2-day-pill"><div style="color:#64748b;font-weight:700;">${d.lbl}</div><div style="font-size:15px;font-weight:900;color:#2563eb;">${d.cnt}</div></div>`).join('')}
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
                    <div class="pac2-card" style="margin:0;">
                        <div style="font-weight:800;font-size:12.5px;margin-bottom:8px;">➕ Add PAC Manually</div>
                        <div style="display:flex;gap:8px;">
                            <input type="text" id="tPacNewCode" placeholder="Enter 8-digit PAC..." />
                            <button type="button" class="tolls-btn tolls-btn-blue" style="white-space:nowrap;" onclick="TollsApp.saveNewPac()">Add to My Bank</button>
                        </div>
                    </div>
                    <div class="pac2-card" style="margin:0;">
                        <div style="font-weight:800;font-size:12.5px;margin-bottom:8px;">⚡ Bulk Add (Paste Raw Text)</div>
                        <textarea id="tPacBulkText" rows="2" placeholder="Paste any receipt text containing 8-digit PAC codes..." style="min-height:48px!important;margin-bottom:6px;"></textarea>
                        <button type="button" class="tolls-btn tolls-btn-green" onclick="TollsApp.bulkAddPacs()">Extract &amp; Save All PACs</button>
                    </div>
                </div>
                <div class="pac2-card" style="display:flex;gap:8px;flex-wrap:wrap;">
                    <input type="text" placeholder="Search PAC Code..." value="${escTolls(state.pacSearchAdded)}" oninput="TollsApp.setPacFilter('pacSearchAdded', this.value)" style="width:210px!important;" />
                    <select onchange="TollsApp.setPacFilter('pacFilterAdded', this.value)" style="width:170px!important;">
                        <option value="all" ${state.pacFilterAdded === 'all' ? 'selected' : ''}>All Status</option>
                        <option value="Available" ${state.pacFilterAdded === 'Available' ? 'selected' : ''}>Available Only</option>
                        <option value="Hold" ${state.pacFilterAdded === 'Hold' ? 'selected' : ''}>Hold Only</option>
                        <option value="Used" ${state.pacFilterAdded === 'Used' ? 'selected' : ''}>Used Only</option>
                    </select>
                </div>
                ${renderBulkBar('added')}
                <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
                    <thead><tr style="background:#f1f5f9;text-align:left;"><th style="padding:8px;width:32px;"><input type="checkbox" ${allVisibleSelected ? 'checked' : ''} onchange="TollsApp.togglePacSelectAll(this.checked)" title="Select All" /></th><th style="padding:8px;width:48px;">S.NO.</th><th style="padding:8px;">PAC CODE</th><th style="padding:8px;">ADDED DATE &amp; TIME</th><th style="padding:8px;">STATUS</th><th style="padding:8px;">USED DATE &amp; TIME</th><th style="padding:8px;text-align:right;">ACTION</th></tr></thead>
                    <tbody>
                        ${filteredAdded.map((r, idx) => {
                            const isMasked = r.Status !== 'Used' && !state.pacRevealedIds.has(r.PACID);
                            return `
                            <tr style="border-bottom:1px solid #e2e8f0;${state.pacSelectedIds.has(r.PACID) ? 'background:#eff6ff;' : ''}">
                                <td style="padding:8px;"><input type="checkbox" ${state.pacSelectedIds.has(r.PACID) ? 'checked' : ''} onchange="TollsApp.togglePacSelect(${r.PACID}, this.checked)" /></td>
                                <td style="padding:8px;font-weight:700;color:#64748b;">${idx + 1}</td>
                                <td style="padding:8px;font-family:monospace;font-weight:800;">
                                    ${isMasked ? '••••••••' : escTolls(r.PACCode)}
                                    ${r.Status !== 'Used' ? `<button type="button" onclick="TollsApp.toggleRevealPac(${r.PACID})" style="border:none;background:transparent;cursor:pointer;font-size:13px;" title="Show/Hide">👁️</button>` : ''}
                                </td>
                                <td style="padding:8px;white-space:nowrap;">${escTolls(fmtDt(r.GenerationDate || r.CreatedAt))}</td>
                                <td style="padding:8px;">${escTolls(r.Status === 'Available' ? 'New' : r.Status)}</td>
                                <td style="padding:8px;white-space:nowrap;">${r.Status === 'Used' ? escTolls(fmtDt(r.UsedDate || r.UpdatedAt || r.GenerationDate)) : '-'}</td>
                                <td style="padding:8px;text-align:right;white-space:nowrap;">
                                    ${r.Status !== 'Hold' ? `<button type="button" class="tolls-btn tolls-btn-gray" style="padding:3px 7px;font-size:11px;" onclick="TollsApp.setPacStatus(${r.PACID}, 'Hold')">🟡 Hold</button>` : ''}
                                    ${r.Status !== 'Used' ? `<button type="button" class="tolls-btn tolls-btn-blue" style="padding:3px 7px;font-size:11px;" onclick="TollsApp.setPacStatus(${r.PACID}, 'Used')">✅ Used</button>` : ''}
                                    ${r.Status !== 'Available' ? `<button type="button" class="tolls-btn tolls-btn-green" style="padding:3px 7px;font-size:11px;" onclick="TollsApp.setPacStatus(${r.PACID}, 'Available')">🔄 Restore</button>` : ''}
                                    <button type="button" class="tolls-btn tolls-btn-red" style="padding:3px 7px;font-size:11px;" onclick="TollsApp.deletePacRow(${r.PACID})">🗑️</button>
                                </td>
                            </tr>`;
                        }).join('') || '<tr><td colspan="7" style="padding:18px;text-align:center;color:#64748b;">No PAC records</td></tr>'}
                    </tbody>
                </table>
            ` : `
                <div class="pac2-card">
                    <div style="font-weight:800;font-size:14px;margin-bottom:8px;">🔊 Sound Settings (Get Next PAC Beep)</div>
                    <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
                        <label style="font-size:12.5px;font-weight:700;">Volume: <span id="tPacVolLbl">${Math.round((state.pacSoundVol || 0) * 100)}%</span></label>
                        <input type="range" min="0" max="1" step="0.1" value="${state.pacSoundVol}" oninput="TollsApp.setPacSoundVol(this.value)" style="width:180px;" />
                        <button type="button" class="tolls-btn ${state.pacSoundMuted ? 'tolls-btn-red' : 'tolls-btn-gray'}" onclick="TollsApp.togglePacMute()">${state.pacSoundMuted ? '🔇 Muted' : '🔊 Mute'}</button>
                        <button type="button" class="tolls-btn tolls-btn-blue" onclick="TollsApp.testPacBeep()">🔔 Test Beep</button>
                    </div>
                </div>
                <div class="pac2-card">
                    <div style="font-weight:800;font-size:14px;margin-bottom:6px;">🗑️ Clear Old Used PACs</div>
                    <div style="font-size:12.5px;color:#64748b;margin-bottom:10px;">Pichle mahino ke Used PACs delete karein (is mahine ke safe rahenge).</div>
                    <button type="button" class="tolls-btn tolls-btn-red" onclick="TollsApp.deleteOldUsedPacs()">🗑️ Delete Old Used PACs</button>
                </div>
            `}
        `;
    }

    // ------------------------------------------------------------------------
    // PUBLIC CONTROLLER API
    // ------------------------------------------------------------------------
    window.TollsApp = {
        toggleCat(catId) {
            state.collapsedCats[catId] = !state.collapsedCats[catId];
            renderSidebar();
        },
        openTool(toolId) {
            if (!ALL_TOOLS[toolId] || DISABLED_TOLL_TOOLS.has(toolId)) return;
            if (!state.openTabs.includes(toolId)) state.openTabs.push(toolId);
            state.activeTab = toolId;
            renderSidebar();
            renderTabs();
            renderActiveWorkspace();
        },
        closeTab(toolId) {
            state.openTabs = state.openTabs.filter(id => id !== toolId);
            if (state.activeTab === toolId) {
                state.activeTab = state.openTabs[state.openTabs.length - 1] || null;
            }
            renderSidebar();
            renderTabs();
            renderActiveWorkspace();
        },
        closeAllTabs() {
            state.openTabs = [];
            state.activeTab = null;
            renderSidebar();
            renderTabs();
            renderActiveWorkspace();
        },
        showHelp() {
            const t = ALL_TOOLS[state.activeTab];
            const existing = document.getElementById('tollsHelpModal');
            if (existing) existing.remove();
            const title = t ? `❓ ${t.name}` : '❓ Tools Help';
            const body = t && t.id === 'aadhaar_print'
                ? `<ol style="margin:0;padding-left:18px;line-height:1.65;font-size:13.5px;color:#334155;">
                        <li><b>Upload eAadhaar PDF / Image:</b> PDF ya JPG/PNG upload karein. Agar PDF password-protected hai to password daalein (jaise <code>AMIT1995</code>).</li>
                        <li><b>Aadhaar Front / Back Presets:</b> <b>🪪 Aadhaar Front</b> ya <b>🪪 Aadhaar Back</b> click karke crop box ko smart-card size par set karein.</li>
                        <li><b>Crop Adjust Karein:</b> Mouse se crop box move ya corner se resize karein.</li>
                        <li><b>Save &amp; Print:</b> <b>📌 Save Front</b> / <b>📌 Save Back</b> se dono side capture karke <b>🖨️ Print Front+Back (A4)</b> karein ya PNG/JPEG download karein.</li>
                   </ol>`
                : `<p style="margin:0;line-height:1.6;font-size:13.5px;color:#334155;">${t ? t.help : 'Left sidebar se koi bhi tool chunein.'}</p>`;
            const modal = document.createElement('div');
            modal.id = 'tollsHelpModal';
            modal.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
            modal.innerHTML = `
                <div style="background:#fff;border-radius:12px;max-width:520px;width:100%;padding:20px 22px;box-shadow:0 16px 40px rgba(0,0,0,0.22);">
                    <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #e2e8f0;padding-bottom:10px;margin-bottom:12px;">
                        <strong style="font-size:16px;color:#1e293b;">${title}</strong>
                        <button type="button" onclick="document.getElementById('tollsHelpModal').remove()" style="border:none;background:#f1f5f9;border-radius:6px;padding:4px 10px;cursor:pointer;font-weight:700;">✕</button>
                    </div>
                    ${body}
                    <div style="text-align:right;margin-top:16px;">
                        <button type="button" class="tolls-btn tolls-btn-blue" onclick="document.getElementById('tollsHelpModal').remove()">Samajh Gaya</button>
                    </div>
                </div>
            `;
            modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
            document.body.appendChild(modal);
        },
        resetPdfCreate() {
            state.pdfCreateTitle = 'Document';
            state.pdfCreateContent = '';
            state.pdfCreateName = '';
            state.pdfCreateSize = 'a4';
            state.pdfCreateOrient = 'p';
            state.pdfCreateFontSize = 11;
            state.pdfCreateAlign = 'left';
            state.pdfCreateImages = [];
            renderActiveWorkspace();
        },
        removePdfCreateImg(idx) {
            state.pdfCreateImages.splice(idx, 1);
            renderActiveWorkspace();
        },
        moveMergeFile(idx, dir) {
            const target = idx + dir;
            if (target < 0 || target >= state.mergeFiles.length) return;
            const tmp = state.mergeFiles[idx];
            state.mergeFiles[idx] = state.mergeFiles[target];
            state.mergeFiles[target] = tmp;
            renderActiveWorkspace();
        },
        removeMergeFile(idx) {
            state.mergeFiles.splice(idx, 1);
            renderActiveWorkspace();
        },
        clearMergeFiles() {
            state.mergeFiles = [];
            renderActiveWorkspace();
        },
        setCompressPreset(qual, scale) {
            state.compressQual = qual;
            state.compressScale = scale;
            renderActiveWorkspace();
        },
        downloadCompressedPdf() {
            const res = state.compressResult;
            if (res && res.blob) downloadBlob(res.blob, res.filename);
        },
        downloadAllJpegs() {
            state.pdfToJpegImages.forEach((item, idx) => {
                setTimeout(() => {
                    const a = document.createElement('a');
                    a.href = item.src;
                    a.download = item.name || `Page_${idx + 1}.jpg`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                }, idx * 180);
            });
        },
        printAllJpegs() {
            if (!state.pdfToJpegImages.length) return;
            const w = window.open('', '_blank', 'width=900,height=1000');
            if (!w) return;
            const imgs = state.pdfToJpegImages.map(im => `<div class="pg"><img src="${im.src}" /></div>`).join('');
            w.document.write(`<!DOCTYPE html><html><head><title>Print PDF Pages</title><style>@page{size:A4;margin:8mm;} body{margin:0;} .pg{page-break-after:always;text-align:center;} .pg:last-child{page-break-after:auto;} img{max-width:100%;max-height:278mm;}</style></head><body>${imgs}<script>window.onload=function(){var im=Array.prototype.slice.call(document.images||[]);Promise.all(im.map(function(i){return i.complete?Promise.resolve():new Promise(function(r){i.onload=r;i.onerror=r;});})).then(function(){setTimeout(function(){window.print();},120);});};</script></body></html>`);
            w.document.close();
        },
        toggleExtractPage(pageNo) {
            if (state.extractSelected.has(pageNo)) state.extractSelected.delete(pageNo);
            else state.extractSelected.add(pageNo);
            syncExtractRangeFromSet();
            renderActiveWorkspace();
        },
        selectExtractPreset(mode) {
            state.extractSelected = new Set();
            if (mode === 'all') {
                for (let i = 1; i <= state.extractTotalPages; i++) state.extractSelected.add(i);
            } else if (mode === 'odd') {
                for (let i = 1; i <= state.extractTotalPages; i += 2) state.extractSelected.add(i);
            } else if (mode === 'even') {
                for (let i = 2; i <= state.extractTotalPages; i += 2) state.extractSelected.add(i);
            }
            syncExtractRangeFromSet();
            renderActiveWorkspace();
        },
        setScMode(m) {
            state.scMode = m;
            renderActiveWorkspace();
        },
        setScOrient(o) {
            state.scOrient = o;
            renderActiveWorkspace();
        },
        setScMargin(m) {
            state.scMargin = parseInt(m, 10) || 0;
            renderActiveWorkspace();
        },
        rotateScPage(idx) {
            if (!state.scPages[idx]) return;
            state.scPages[idx].rot = ((state.scPages[idx].rot || 0) + 90) % 360;
            renderActiveWorkspace();
        },
        moveScPage(idx, dir) {
            const target = idx + dir;
            if (target < 0 || target >= state.scPages.length) return;
            const tmp = state.scPages[idx];
            state.scPages[idx] = state.scPages[target];
            state.scPages[target] = tmp;
            renderActiveWorkspace();
        },
        removeScPage(idx) {
            state.scPages.splice(idx, 1);
            renderActiveWorkspace();
        },
        clearScPages() {
            state.scPages = [];
            renderActiveWorkspace();
        },
        autoFillPhotos() {
            const copiesInput = document.getElementById('tPpCopies');
            const copies = Math.max(1, parseInt(copiesInput?.value, 10) || state.ppCopies || 1);
            state.ppCopies = copies;
            const total = maxPhotoSlots();
            const srcItem = (state.ppSelectedIdx !== null && state.ppSlots[state.ppSelectedIdx])
                ? normalizePhotoItem(state.ppSlots[state.ppSelectedIdx])
                : state.ppSlots.map(normalizePhotoItem).find(Boolean);
            if (!srcItem) return;
            const start = (state.ppSelectedIdx !== null && state.ppSelectedIdx >= 0 && state.ppSelectedIdx < total) ? state.ppSelectedIdx : 0;
            let placed = 0;
            for (let i = start; i < total && placed < copies; i++) {
                if (!state.ppSlots[i]) {
                    state.ppSlots[i] = { ...srcItem };
                    placed++;
                }
            }
            for (let i = 0; i < start && placed < copies; i++) {
                if (!state.ppSlots[i]) {
                    state.ppSlots[i] = { ...srcItem };
                    placed++;
                }
            }
            renderActiveWorkspace();
        },
        selectPhotoSlot(idx) {
            state.ppSelectedIdx = state.ppSelectedIdx === idx ? null : idx;
            renderActiveWorkspace();
        },
        editPhotoSlot(idx) {
            const item = normalizePhotoItem(state.ppSlots[idx]);
            if (!item) return;
            state.ppEditingIdx = idx;
            state.ppEditRot = item.rot || 0;
            renderActiveWorkspace();
        },
        rotateEditingPhoto() {
            state.ppEditRot = ((state.ppEditRot || 0) + 90) % 360;
            const prevImg = document.getElementById('tPpEditPreview');
            if (prevImg) prevImg.style.transform = `rotate(${state.ppEditRot}deg)`;
        },
        closeEditPhoto() {
            state.ppEditingIdx = null;
            renderActiveWorkspace();
        },
        applyEditPhoto() {
            const idx = state.ppEditingIdx;
            const item = normalizePhotoItem(state.ppSlots[idx]);
            if (item) {
                const bri = parseInt(document.getElementById('tPpBriRange')?.value, 10) || 100;
                const con = parseInt(document.getElementById('tPpConRange')?.value, 10) || 100;
                state.ppSlots[idx] = { src: item.src, bri, con, rot: state.ppEditRot || 0 };
            }
            state.ppEditingIdx = null;
            renderActiveWorkspace();
        },
        removePhotoSlot(idx) {
            state.ppSlots[idx] = null;
            if (state.ppSelectedIdx === idx) state.ppSelectedIdx = null;
            renderActiveWorkspace();
        },
        clearPhotoSheet() {
            state.ppSlots = [];
            state.ppSelectedIdx = null;
            renderActiveWorkspace();
        },
        printPhotoSheet() {
            const sheet = document.getElementById('tPpSheet');
            if (!sheet) return;
            const w = window.open('', '_blank', 'width=900,height=1000');
            if (!w) return;
            const total = maxPhotoSlots();
            const is42 = state.ppLayout === '42';
            const colsCss = is42
                ? 'grid-template-columns:repeat(3, 28mm);gap:3mm 3.5mm;'
                : (state.ppLayout === '7'
                    ? 'grid-template-columns:repeat(1, 36mm);gap:2mm;'
                    : 'grid-template-columns:repeat(3, 30mm);gap:2mm 4mm;');
            const slotHeight = state.ppLayout === '7' ? '32mm' : '36mm';
            const slotHtml = (idx) => {
                const item = normalizePhotoItem(state.ppSlots[idx]);
                if (!item) return `<div class="s empty"></div>`;
                const filterCss = `brightness(${item.bri}%) contrast(${item.con}%)`;
                const rotCss = item.rot ? `transform:rotate(${item.rot}deg);` : '';
                return `<div class="s"><img src="${item.src}" style="filter:${filterCss};${rotCss}"/></div>`;
            };
            let gridMarkup;
            if (is42) {
                // A4 ko beech se kaatne par dono halves barabar: har half 105mm, 3 columns center me
                const half = (offset) => {
                    let html = '';
                    for (let r = 0; r < 7; r++) for (let c = 0; c < 3; c++) html += slotHtml(r * 6 + c + offset);
                    return html;
                };
                gridMarkup = `<div class="g2"><div class="g">${half(0)}</div><div class="g">${half(3)}</div></div>`;
            } else {
                gridMarkup = `<div class="g">${Array.from({ length: total }, (_, idx) => slotHtml(idx)).join('')}</div>`;
            }
            // 1x7 landscape: khadi (portrait) photo ko 90° ghuma kar print karo
            const rotPortraitJs = state.ppLayout === '7'
                ? `imgs.forEach(function (img) { if (img.naturalHeight > img.naturalWidth && !img.style.transform) { img.style.width = '32mm'; img.style.height = '36mm'; img.style.transform = 'rotate(90deg)'; } });`
                : '';
            w.document.write(`<!DOCTYPE html><html><head><title>Photo Print</title><style>
                @page { size: A4 portrait; margin: 0; }
                * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                html, body { margin: 0; padding: 0; width: 210mm; background: #fff; }
                body { padding: ${is42 ? '4mm 0' : '4mm 4mm'}; }
                .g { display: grid; justify-content: center; align-content: start; ${colsCss} }
                ${is42 ? '.g2 { display: flex; } .g2 .g { width: 105mm; }' : ''}
                .s { height: ${slotHeight}; width: 100%; overflow: hidden; border: 0.35mm solid #334155; background: #fff; display: flex; align-items: center; justify-content: center; }
                .s.empty { border-color: transparent; }
                img { width: 100%; height: 100%; object-fit: cover; display: block; }
            </style></head><body>${gridMarkup}<script>
                window.onload = function () {
                    var imgs = Array.prototype.slice.call(document.images || []);
                    var pending = imgs.map(function (img) {
                        if (img.complete) return Promise.resolve();
                        return new Promise(function (res) { img.onload = res; img.onerror = res; });
                    });
                    Promise.all(pending).then(function () { ${rotPortraitJs} setTimeout(function () { window.print(); }, 120); });
                };
            </script></body></html>`);
            w.document.close();
        },
        resetAp() {
            state.apImage = null;
            state.apCrop = null;
            state.apZoom = 1;
            state.apPreset = '';
            state.apPdfDoc = null;
            state.apPageNum = 1;
            state.apTotalPages = 1;
            state.apCroppedDataUrl = null;
            state.apCroppedW = 0;
            state.apCroppedH = 0;
            state.apCroppedKb = 0;
            renderActiveWorkspace();
        },
        clearApSelection() {
            state.apCrop = null;
            state.apPreset = '';
            state.apCroppedDataUrl = null;
            state.apCroppedW = 0;
            state.apCroppedH = 0;
            state.apCroppedKb = 0;
            renderActiveWorkspace();
        },
        async setApPage(pageNum) {
            if (!state.apPdfDoc) return;
            await renderApPdfPage(pageNum);
            state.apCroppedDataUrl = null;
            renderActiveWorkspace();
        },
        zoomAp(change) {
            state.apZoom = Math.max(0.5, Math.min(3, (state.apZoom || 1) + change));
            state.apZoom = Math.round(state.apZoom * 100) / 100;
            applyApZoom(true);
        },
        fitApZoom() {
            state.apZoom = 1;
            applyApZoom(true);
        },
        setApPreset(preset) {
            state.apPreset = preset;
            if (preset === 'front') state.apCrop = { x: 0, y: 0, w: 1, h: 0.45 };
            else if (preset === 'back') state.apCrop = { x: 0, y: 0.50, w: 1, h: 0.45 };
            else if (preset === 'top') state.apCrop = { x: 0, y: 0, w: 1, h: 0.50 };
            else state.apCrop = { x: 0, y: 0, w: 1, h: 1 };
            renderActiveWorkspace();
        },
        cropApSelection() {
            const img = document.getElementById('tApImg');
            const c = state.apCrop;
            if (!img || !img.naturalWidth || !c || c.w <= 0 || c.h <= 0) {
                alert('Pehle mouse se drag karke ya Quick Preset se area select karein');
                return;
            }
            const workspace = document.getElementById('tollsWorkspace');
            const stage = document.getElementById('tApCanvasStage');
            const sidebar = document.querySelector('#tollsWorkspace .ap-sidebar');
            const scrollPosition = {
                workspaceTop: workspace ? workspace.scrollTop : 0,
                stageTop: stage ? stage.scrollTop : 0,
                stageLeft: stage ? stage.scrollLeft : 0,
                sidebarTop: sidebar ? sidebar.scrollTop : 0
            };
            const cvs = document.createElement('canvas');
            const sx = Math.round(c.x * img.naturalWidth);
            const sy = Math.round(c.y * img.naturalHeight);
            const sw = Math.max(10, Math.round(c.w * img.naturalWidth));
            const sh = Math.max(10, Math.round(c.h * img.naturalHeight));
            cvs.width = sw;
            cvs.height = sh;
            const ctx = cvs.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, sw, sh);
            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
            const dataUrl = cvs.toDataURL('image/png');
            const approxBytes = Math.round((dataUrl.length - 'data:image/png;base64,'.length) * 0.75);
            state.apCroppedDataUrl = dataUrl;
            state.apCroppedW = sw;
            state.apCroppedH = sh;
            state.apCroppedKb = Math.max(1, Math.round(approxBytes / 1024));
            renderActiveWorkspace();
            const newWorkspace = document.getElementById('tollsWorkspace');
            const newStage = document.getElementById('tApCanvasStage');
            const newSidebar = document.querySelector('#tollsWorkspace .ap-sidebar');
            if (newWorkspace) newWorkspace.scrollTop = scrollPosition.workspaceTop;
            if (newStage) {
                newStage.scrollTop = scrollPosition.stageTop;
                newStage.scrollLeft = scrollPosition.stageLeft;
            }
            if (newSidebar) newSidebar.scrollTop = scrollPosition.sidebarTop;
        },
        setApFormat(fmt) {
            state.apFormat = fmt;
            renderActiveWorkspace();
        },
        setApPrintSize(sz) {
            state.apPrintSize = sz;
            renderActiveWorkspace();
        },
        async downloadApCrop() {
            const src = state.apCroppedDataUrl;
            if (!src) return;
            const fmt = state.apFormat || 'png';
            const pSize = state.apPrintSize || 'original';
            const img = new Image();
            img.onload = async () => {
                const scale = pSize === 'half' ? 0.5 : 1;
                const w = Math.max(1, Math.round(img.naturalWidth * scale));
                const h = Math.max(1, Math.round(img.naturalHeight * scale));
                const c = document.createElement('canvas');
                c.width = w;
                c.height = h;
                const ctx = c.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, w, h);
                ctx.drawImage(img, 0, 0, w, h);

                if (fmt === 'pdf') {
                    try {
                        await ensureLibs(['jspdf']);
                        const { jsPDF } = window.jspdf;
                        const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
                        const pageW = pdf.internal.pageSize.getWidth();
                        const pageH = pdf.internal.pageSize.getHeight();
                        const margin = 10;
                        let drawW = w * 0.264583;
                        let drawH = h * 0.264583;
                        if (pSize === 'a4fit' || drawW > pageW - margin * 2 || drawH > pageH - margin * 2) {
                            const r = Math.min((pageW - margin * 2) / drawW, (pageH - margin * 2) / drawH);
                            drawW *= r;
                            drawH *= r;
                        }
                        const dx = (pageW - drawW) / 2;
                        pdf.addImage(c.toDataURL('image/jpeg', 0.96), 'JPEG', dx, margin, drawW, drawH);
                        pdf.save(`aadhaar-crop-${Date.now()}.pdf`);
                    } catch (err) {
                        alert('PDF export error: ' + err.message);
                    }
                    return;
                }

                const mime = fmt === 'jpeg' ? 'image/jpeg' : 'image/png';
                const ext = fmt === 'jpeg' ? 'jpg' : 'png';
                const a = document.createElement('a');
                a.href = c.toDataURL(mime, 0.96);
                a.download = `aadhaar-crop-${Date.now()}.${ext}`;
                a.click();
            };
            img.src = src;
        },
        printApCrop() {
            const src = state.apCroppedDataUrl;
            if (!src) return;
            const pSize = state.apPrintSize || 'original';
            const w = window.open('', '_blank', 'width=900,height=1000');
            if (!w) return;
            let imgStyle = 'max-width:190mm;max-height:277mm;width:auto;height:auto;display:block;margin:0 auto;';
            if (pSize === 'a4fit') {
                imgStyle = 'width:190mm;max-height:277mm;object-fit:contain;display:block;margin:0 auto;';
            } else if (pSize === 'half') {
                imgStyle = 'max-width:95mm;max-height:138mm;width:50%;height:auto;display:block;margin:0 auto;';
            }
            w.document.write(`<!DOCTYPE html><html><head><title>Aadhaar Print</title><style>
                @page { size: A4 portrait; margin: 0; }
                * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                html, body { margin: 0; padding: 0; width: 210mm; background: #fff; }
                body { padding: 2mm 10mm 0; text-align: center; }
                body > img { transform: scale(0.92); transform-origin: top center; }
            </style></head><body><img src="${src}" style="${imgStyle}"/><script>
                window.onload = function () {
                    var imgs = Array.prototype.slice.call(document.images || []);
                    Promise.all(imgs.map(function (i) { return i.complete ? Promise.resolve() : new Promise(function (r) { i.onload = r; i.onerror = r; }); }))
                        .then(function () { setTimeout(function () { window.print(); }, 120); });
                };
            </script></body></html>`);
            w.document.close();
        },
        printRawImg(src) {
            const w = window.open('', '_blank', 'width=900,height=1000');
            if (!w) return;
            w.document.write(`<html><head><title>Aadhaar Print</title></head><body style="margin:0;text-align:center;"><img src="${src}" style="max-width:100%;"/><script>window.onload=()=>{window.print();}</script></body></html>`);
            w.document.close();
        },
        async loadWpSide(side, input) {
            const f = input.files && input.files[0];
            if (!f) return;
            if (side !== 'front' && side !== 'back') {
                alert('Unknown image side.');
                return;
            }
            if (!f.type || !f.type.startsWith('image/')) {
                alert('Image file chunein.');
                return;
            }
            try {
                const src = await fileToDataUrl(f);
                await decodeWpImage(src);
                const item = {
                    src,
                    originalSrc: src,
                    angle: 0,
                    brightness: 100,
                    contrast: 100,
                    saturation: 100,
                    cropSelection: null,
                    cropMode: false,
                    cropStart: null
                };
                if (side === 'front') state.wpFront = item;
                else state.wpBack = item;
                invalidateWpCombined();
                renderWpWorkspacePreservingScroll();
            } catch (error) {
                alert('Image load error: ' + error.message);
            }
        },
        updateWpControl(side, key, value) {
            const item = getWpSideState(side);
            if (!item || !item.src || !['angle', 'brightness', 'contrast', 'saturation'].includes(key)) return;
            const number = Number(value);
            if (!Number.isFinite(number)) return;
            item[key] = key === 'angle'
                ? Math.max(-180, Math.min(180, number))
                : Math.max(0, Math.min(200, Math.round(number)));
            item.cropMode = false;
            item.cropSelection = null;
            item.cropStart = null;
            updateWpCropOverlay(side);
            invalidateWpCombined();
        },
        async applyWpEdits(side) {
            const item = getWpSideState(side);
            if (!item || !item.src) return;
            if (item.cropMode || item.cropSelection) {
                alert('Pehle crop selection apply ya reset karein.');
                return;
            }
            try {
                item.src = await transformWpImage(item.src, item.angle, item.brightness, item.contrast, item.saturation);
                item.angle = 0;
                item.brightness = 100;
                item.contrast = 100;
                item.saturation = 100;
                invalidateWpCombined();
                renderWpWorkspacePreservingScroll();
            } catch (error) {
                alert('Image edit error: ' + error.message);
            }
        },
        resetWpEdits(side) {
            const item = getWpSideState(side);
            if (!item || !item.originalSrc) return;
            item.src = item.originalSrc;
            item.angle = 0;
            item.brightness = 100;
            item.contrast = 100;
            item.saturation = 100;
            item.cropSelection = null;
            item.cropMode = false;
            item.cropStart = null;
            invalidateWpCombined();
            renderWpWorkspacePreservingScroll();
        },
        rotateWpSide(side, degrees) {
            const item = getWpSideState(side);
            if (!item || !item.src) return;
            item.angle = Math.max(-180, Math.min(180, Number(item.angle) + Number(degrees)));
            item.cropSelection = null;
            item.cropMode = false;
            updateWpPreview(side);
            invalidateWpCombined();
        },
        setWpCropMode(side) {
            const item = getWpSideState(side);
            if (!item || !item.src) return;
            const hasEdits = Math.abs(Number(item.angle) || 0) > 0.01 ||
                Number(item.brightness) !== 100 || Number(item.contrast) !== 100 || Number(item.saturation) !== 100;
            if (hasEdits) {
                alert('Crop karne se pehle Apply dabayein.');
                return;
            }
            item.cropMode = !item.cropMode;
            item.cropStart = null;
            item.cropSelection = null;
            invalidateWpCombined();
            updateWpCropOverlay(side);
        },
        async cropWpSide(side) {
            const item = getWpSideState(side);
            const crop = item && item.cropSelection;
            if (!item || !item.src || !crop || crop.w < 0.02 || crop.h < 0.02) {
                alert('Pehle Crop par click karke image par area select karein.');
                return;
            }
            try {
                const image = await decodeWpImage(item.src);
                const sx = Math.max(0, Math.floor(crop.x * image.naturalWidth));
                const sy = Math.max(0, Math.floor(crop.y * image.naturalHeight));
                const sw = Math.max(1, Math.min(image.naturalWidth - sx, Math.round(crop.w * image.naturalWidth)));
                const sh = Math.max(1, Math.min(image.naturalHeight - sy, Math.round(crop.h * image.naturalHeight)));
                const scale = Math.min(1, WP_MAX_IMAGE_DIMENSION / Math.max(sw, sh), Math.sqrt(WP_MAX_IMAGE_PIXELS / (sw * sh)));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(sw * scale));
                canvas.height = Math.max(1, Math.round(sh * scale));
                const context = canvas.getContext('2d');
                if (!context) throw new Error('Image editing is not available in this browser.');
                context.fillStyle = '#ffffff';
                context.fillRect(0, 0, canvas.width, canvas.height);
                context.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
                item.src = canvas.toDataURL('image/png');
                item.cropSelection = null;
                item.cropMode = false;
                item.cropStart = null;
                invalidateWpCombined();
                renderWpWorkspacePreservingScroll();
            } catch (error) {
                alert('Crop error: ' + error.message);
            }
        },
        clearWp(side) {
            const emptySide = {
                src: null,
                originalSrc: null,
                angle: 0,
                brightness: 100,
                contrast: 100,
                saturation: 100,
                cropSelection: null,
                cropMode: false,
                cropStart: null
            };
            if (side === 'front') state.wpFront = emptySide;
            else if (side === 'back') state.wpBack = emptySide;
            else return;
            invalidateWpCombined();
            renderWpWorkspacePreservingScroll();
        },
        setWpLayout(layout) {
            if (layout !== 'left-right' && layout !== 'top-bottom') return;
            state.wpLayout = layout;
            invalidateWpCombined();
        },
        setWpGap(value) {
            const gap = Number(value);
            if (!Number.isFinite(gap)) return;
            state.wpGap = Math.max(0, Math.min(100, Math.round(gap)));
            const label = document.getElementById('wp-gap-value');
            if (label) label.textContent = `${state.wpGap}px`;
            invalidateWpCombined();
        },
        setWpSizeMode(mode) {
            if (mode !== 'original' && mode !== 'custom') return;
            state.wpSizeMode = mode;
            renderWpWorkspacePreservingScroll();
        },
        setWpCustomKb(value) {
            const size = Number(value);
            if (!Number.isFinite(size)) return;
            state.wpCustomKb = Math.max(10, Math.min(10000, size));
        },
        async combineWpImages() {
            const sides = [state.wpFront, state.wpBack].filter(item => item.src);
            if (!sides.length) {
                alert('Combine karne se pehle kam se kam ek image upload karein.');
                return;
            }
            if (sides.some(item => item.cropMode || item.cropSelection)) {
                alert('Pehle chal raha crop selection complete ya reset karein.');
                return;
            }
            try {
                const images = await Promise.all(sides.map(async item => {
                    const src = await transformWpImage(item.src, item.angle, item.brightness, item.contrast, item.saturation);
                    return decodeWpImage(src);
                }));
                const gap = Math.max(0, Math.min(100, Number(state.wpGap) || 0));
                const horizontal = state.wpLayout === 'left-right';
                const rawWidth = horizontal
                    ? images.reduce((sum, image) => sum + image.naturalWidth, 0) + gap * (images.length - 1)
                    : Math.max(...images.map(image => image.naturalWidth));
                const rawHeight = horizontal
                    ? Math.max(...images.map(image => image.naturalHeight))
                    : images.reduce((sum, image) => sum + image.naturalHeight, 0) + gap * (images.length - 1);
                const scale = Math.min(1, 10000 / Math.max(rawWidth, rawHeight), Math.sqrt(WP_MAX_IMAGE_PIXELS / (rawWidth * rawHeight)));
                const canvasWidth = Math.max(1, Math.round(rawWidth * scale));
                const canvasHeight = Math.max(1, Math.round(rawHeight * scale));
                const canvas = document.createElement('canvas');
                canvas.width = canvasWidth;
                canvas.height = canvasHeight;
                const context = canvas.getContext('2d');
                if (!context) throw new Error('Image combining is not available in this browser.');
                context.fillStyle = '#ffffff';
                context.fillRect(0, 0, canvasWidth, canvasHeight);
                let offset = 0;
                images.forEach(image => {
                    const width = image.naturalWidth * scale;
                    const height = image.naturalHeight * scale;
                    if (horizontal) {
                        context.drawImage(image, offset, (canvasHeight - height) / 2, width, height);
                        offset += width + gap * scale;
                    } else {
                        context.drawImage(image, (canvasWidth - width) / 2, offset, width, height);
                        offset += height + gap * scale;
                    }
                });
                state.wpCombinedDataUrl = canvas.toDataURL('image/png');
                state.wpCombinedBytes = wpDataUrlBytes(state.wpCombinedDataUrl);
                state.wpSizeMode = 'original';
                renderWpWorkspacePreservingScroll();
            } catch (error) {
                alert('Combine error: ' + error.message);
            }
        },
        async downloadWpCombined(format) {
            const src = state.wpCombinedDataUrl;
            if (!src) {
                alert('Pehle Combine Karo dabayein.');
                return;
            }
            if (!['jpg', 'png', 'pdf'].includes(format)) return;
            try {
                const customSize = state.wpSizeMode === 'custom';
                const targetKb = Number(state.wpCustomKb);
                if (customSize && (!Number.isFinite(targetKb) || targetKb < 10 || targetKb > 10000)) {
                    throw new Error('Custom KB 10 se 10000 ke beech rakhein.');
                }
                const outputSrc = format === 'pdf' ? src : await addWpTopMargin(src);
                let jpegData = null;
                if (format !== 'png') {
                    const image = await decodeWpImage(outputSrc);
                    const canvas = document.createElement('canvas');
                    let scale = 1;
                    let best = null;
                    const targetBytes = customSize ? targetKb * 1024 : Infinity;
                    for (let attempt = 0; attempt < (customSize ? 6 : 1); attempt++) {
                        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
                        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
                        const context = canvas.getContext('2d');
                        if (!context) throw new Error('Image export is not available in this browser.');
                        context.fillStyle = '#ffffff';
                        context.fillRect(0, 0, canvas.width, canvas.height);
                        context.drawImage(image, 0, 0, canvas.width, canvas.height);
                        let low = 0.12;
                        let high = 0.96;
                        for (let step = 0; step < (customSize ? 9 : 1); step++) {
                            const quality = customSize ? (low + high) / 2 : 0.96;
                            const candidate = canvas.toDataURL('image/jpeg', quality);
                            if (!customSize) {
                                best = candidate;
                                break;
                            }
                            if (wpDataUrlBytes(candidate) <= targetBytes) {
                                best = candidate;
                                low = quality;
                            } else {
                                high = quality;
                            }
                        }
                        if (best || !customSize) break;
                        scale *= 0.82;
                    }
                    if (!best) throw new Error('Is image ko diye gaye KB size tak compress nahi kiya ja saka. Bada KB size chunein.');
                    jpegData = best;
                }
                if (format === 'png') {
                    downloadBlob(wpDataUrlToBlob(outputSrc), `whatsapp-combined-${Date.now()}.png`);
                    return;
                }
                if (format === 'jpg') {
                    downloadBlob(wpDataUrlToBlob(jpegData), `whatsapp-combined-${Date.now()}.jpg`);
                    return;
                }
                await ensureLibs(['jspdf']);
                const image = await decodeWpImage(jpegData);
                const orientation = image.naturalWidth > image.naturalHeight ? 'landscape' : 'portrait';
                const pdf = new window.jspdf.jsPDF({ orientation, unit: 'mm', format: 'a4' });
                const pageWidth = pdf.internal.pageSize.getWidth();
                const pageHeight = pdf.internal.pageSize.getHeight();
                const sideMargin = 8;
                const bottomMargin = 8;
                const availableHeight = pageHeight - WP_TOP_MARGIN_MM - bottomMargin;
                const scale = Math.min((pageWidth - sideMargin * 2) / image.naturalWidth, availableHeight / image.naturalHeight);
                const width = image.naturalWidth * scale;
                const height = image.naturalHeight * scale;
                pdf.addImage(jpegData, 'JPEG', (pageWidth - width) / 2, WP_TOP_MARGIN_MM, width, height);
                pdf.save(`whatsapp-combined-${Date.now()}.pdf`);
            } catch (error) {
                alert('Download error: ' + error.message);
            }
        },
        printWpCombined() {
            const src = state.wpCombinedDataUrl;
            if (!src) {
                alert('Pehle Combine Karo dabayein.');
                return;
            }
            const win = window.open('', '_blank', 'width=900,height=900');
            if (!win) {
                alert('Print window open nahi hui. Browser mein pop-ups allow karein.');
                return;
            }
            win.document.write(`<!doctype html><html><head><title>WhatsApp Print</title><style>
                @page { size: A4; margin: 0; }
                html, body { width: 210mm; height: 297mm; margin: 0; padding: 0; background: #fff; }
                body { box-sizing: border-box; padding: ${WP_TOP_MARGIN_MM}mm 8mm 8mm; display: flex; justify-content: center; }
                .wp-print-frame { width: 194mm; height: ${297 - WP_TOP_MARGIN_MM - 8}mm; display: flex; justify-content: center; align-items: flex-start; }
                img { display: block; width: 100%; height: 100%; object-fit: contain; object-position: top center; }
            </style></head><body><div class="wp-print-frame"><img src="${src}" alt="Combined image" /></div><script>
                window.onload = function () {
                    var image = document.querySelector('img');
                    var printWhenReady = function () { setTimeout(function () { window.print(); }, 120); };
                    if (image.complete) printWhenReady();
                    else { image.onload = printWhenReady; image.onerror = printWhenReady; }
                };
            </script></body></html>`);
            win.document.close();
        },
        async refreshPac(btnOrOpts) {
            const t = getActivePacTarget();
            if (!t) return;
            const isBtn = btnOrOpts && typeof btnOrOpts === 'object' && typeof btnOrOpts.tagName === 'string';
            if (isBtn) {
                btnOrOpts.disabled = true;
                btnOrOpts.textContent = '🔄 Refreshing...';
            }
            await renderPacCodeTool(t);
        },
        setPacSub(sub) { state.pacSubTab = sub; state.pacSelectedIds.clear(); const t = getActivePacTarget(); if (t) renderPacCodeTool(t); },
        setPacFilter(key, val) { state[key] = val; const t = getActivePacTarget(); if (t) renderPacCodeTool(t); },
        togglePacSelect(id, checked) {
            if (checked) state.pacSelectedIds.add(id);
            else state.pacSelectedIds.delete(id);
            const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
        },
        togglePacSelectAll(checked) {
            for (const id of (state.pacVisibleIds || [])) {
                if (checked) state.pacSelectedIds.add(id);
                else state.pacSelectedIds.delete(id);
            }
            const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
        },
        selectPacRange() {
            const fromEl = document.getElementById('tPacRangeFrom');
            const toEl = document.getElementById('tPacRangeTo');
            const ids = state.pacVisibleIds || [];
            if (!ids.length) return;
            const from = Math.max(1, parseInt(fromEl?.value || '1', 10) || 1);
            const to = Math.min(ids.length, parseInt(toEl?.value || String(ids.length), 10) || ids.length);
            const start = Math.min(from, to);
            const end = Math.max(from, to);
            for (let i = start - 1; i <= end - 1; i++) {
                if (ids[i] != null) state.pacSelectedIds.add(ids[i]);
            }
            const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
        },
        clearPacSelection() {
            state.pacSelectedIds.clear();
            const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
        },
        async bulkSetPacStatus(status) {
            const ids = (state.pacVisibleIds || []).filter(id => state.pacSelectedIds.has(id));
            if (!ids.length) return alert('Pehle PAC select karein');
            if (!confirm(`Kya aap ${ids.length} selected PAC(s) ko '${status}' mark karna chahte hain?`)) return;
            try {
                const res = await fetch('/api/pac/bulk-status', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ids, status })
                });
                const json = await res.json();
                if (!res.ok || !json.success) return alert(json.error || 'Bulk update fail ho gaya');
                state.pacSelectedIds.clear();
                notifyPacChanged();
                const t = getActivePacTarget(); if (t) await renderPacCodeTool(t);
            } catch (e) {
                alert('Error: ' + e.message);
            }
        },
        async bulkDeletePacs() {
            const ids = (state.pacVisibleIds || []).filter(id => state.pacSelectedIds.has(id));
            if (!ids.length) return alert('Delete karne ke liye PAC select karein');
            if (!confirm(`Kya aap ${ids.length} selected PAC(s) ko delete karna chahte hain?`)) return;
            try {
                const res = await fetch('/api/pac/bulk-delete', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ids })
                });
                const json = await res.json();
                if (!res.ok || !json.success) return alert(json.error || 'Bulk delete fail ho gaya');
                state.pacSelectedIds.clear();
                notifyPacChanged();
                const t = getActivePacTarget(); if (t) await renderPacCodeTool(t);
            } catch (e) {
                alert('Error: ' + e.message);
            }
        },
        togglePacHoldFirst(v) { state.pacUseHoldFirst = !!v; const t = getActivePacTarget(); if (t) renderPacCodeTool(t); },
        toggleRevealPac(id) {
            if (state.pacRevealedIds.has(id)) state.pacRevealedIds.delete(id);
            else state.pacRevealedIds.add(id);
            const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
        },
        copyLastPac() {
            if (state.pacLastFetched) {
                try { navigator.clipboard.writeText(state.pacLastFetched); } catch (_) { }
            }
        },
        setPacSoundVol(v) {
            state.pacSoundVol = parseFloat(v) || 0;
            localStorage.setItem('pac_sound_vol', String(state.pacSoundVol));
            const lbl = document.getElementById('tPacVolLbl');
            if (lbl) lbl.textContent = Math.round(state.pacSoundVol * 100) + '%';
        },
        togglePacMute() {
            state.pacSoundMuted = !state.pacSoundMuted;
            localStorage.setItem('pac_sound_muted', state.pacSoundMuted ? '1' : '0');
            const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
        },
        testPacBeep() { playTollsPacBeep(); },
        async mountPacInto(el) {
            if (!el) return;
            state.pacHostEl = el;
            await renderPacCodeTool(el);
        },
        getPacData() { return state.pacData || []; },
        notifyPacSync() { notifyPacChanged(); },
        exportPacCsv() {
            const rows = state.pacData || [];
            if (!rows.length) return alert('Export karne ke liye koi PAC record nahi hai');
            const headers = ['PAC Code', 'Wallet Katoti (Rs)', 'Generation Date & Time', 'Status', 'Used Date & Time', 'Notes'];
            const csv = [headers.join(',')].concat(rows.map(r => [
                `"${String(r.PACCode || '').replace(/"/g, '""')}"`,
                Number(r.WalletDeduction || 0).toFixed(2),
                `"${formatPacDateTime(r.GenerationDate || r.CreatedAt).replace(/"/g, '""')}"`,
                `"${String(r.Status || '').replace(/"/g, '""')}"`,
                `"${(r.Status === 'Used' ? formatPacDateTime(r.UsedDate || r.UpdatedAt) : '').replace(/"/g, '""')}"`,
                `"${String(r.Notes || '').replace(/"/g, '""')}"`
            ].join(','))).join('\n');
            downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), `PAC_Report_${new Date().toISOString().slice(0, 10)}.csv`);
        },
        printPacReport() {
            const rows = state.pacData || [];
            const totalWallet = rows.reduce((s, r) => s + (parseFloat(r.WalletDeduction) || 0), 0);
            const availCnt = rows.filter(r => r.Status === 'Available').length;
            const usedCnt = rows.filter(r => r.Status === 'Used').length;
            const holdCnt = rows.filter(r => r.Status === 'Hold').length;
            const w = window.open('', '_blank', 'width=900,height=900');
            if (!w) return;
            const trs = rows.map((r, i) => `<tr><td>${i + 1}</td><td style="font-family:monospace;font-weight:700;">${escTolls(r.PACCode)}</td><td>₹${Number(r.WalletDeduction || 0).toFixed(2)}</td><td>${escTolls(formatPacDateTime(r.GenerationDate || r.CreatedAt))}</td><td>${r.Status === 'Used' ? escTolls(formatPacDateTime(r.UsedDate || r.UpdatedAt)) : '-'}</td><td>${escTolls(r.Status)}</td></tr>`).join('');
            w.document.write(`<!DOCTYPE html><html><head><title>CSC PAC Report</title><style>@page{size:A4;margin:12mm;}body{font-family:"Segoe UI",-apple-system,BlinkMacSystemFont,Roboto,"Helvetica Neue",Arial,sans-serif;color:#0f172a;margin:0;}h2{margin:0 0 6px;}.meta{font-size:12.5px;color:#475569;margin-bottom:14px;}.sum{display:flex;gap:16px;margin-bottom:14px;font-size:13px;background:#f8fafc;padding:10px;border:1px solid #cbd5e1;border-radius:6px;}table{width:100%;border-collapse:collapse;font-size:12.5px;}th,td{border:1px solid #cbd5e1;padding:7px 9px;text-align:left;}th{background:#f1f5f9;}</style></head><body><h2>🔑 CSC Aadhaar PAC Stock &amp; Usage Report</h2><div class="meta">Printed: ${new Date().toLocaleString('en-IN')}</div><div class="sum"><span><b>Total:</b> ${rows.length}</span><span><b>Available:</b> ${availCnt}</span><span><b>Hold:</b> ${holdCnt}</span><span><b>Used:</b> ${usedCnt}</span><span><b>Wallet Katoti:</b> ₹${totalWallet.toFixed(2)}</span></div><table><thead><tr><th>#</th><th>PAC Code</th><th>Wallet Katoti</th><th>Added Date &amp; Time</th><th>Used Date &amp; Time</th><th>Status</th></tr></thead><tbody>${trs || '<tr><td colspan="6">No records</td></tr>'}</tbody></table><script>window.onload=function(){window.print();};</script></body></html>`);
            w.document.close();
        },
        async getNextPac() {
            const next = (state.pacUseHoldFirst && state.pacData.find(r => r.Status === 'Hold'))
                || state.pacData.find(r => r.Status === 'Available');
            if (!next) return;
            let succeeded = false;
            let autoCopied = false;
            try {
                const res = await fetch(`/api/pac/${next.PACID}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ status: 'Used', usedForCustomerName: 'Universe PAC Fetch' })
                });
                const json = await res.json();
                if (!res.ok || !json.success) {
                    alert(json.error || 'PAC update fail ho gaya');
                    return;
                }
                succeeded = true;
                state.pacLastFetched = next.PACCode;
                try {
                    await navigator.clipboard.writeText(next.PACCode);
                    autoCopied = true;
                } catch (_) { }
                playTollsPacBeep();
                notifyPacChanged();
            } catch (e) {
                alert('PAC fetch error: ' + e.message);
            }
            const t = getActivePacTarget(); if (t) await renderPacCodeTool(t);
            if (succeeded) showPacGeneratedPopup(next, autoCopied);
        },
        async setPacStatus(id, status) {
            try {
                const res = await fetch(`/api/pac/${id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ status })
                });
                const json = await res.json().catch(() => ({}));
                if (!res.ok || !json.success) {
                    alert(json.error || 'PAC status update nahi ho paya');
                    return;
                }
                notifyPacChanged();
                const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
            } catch (e) {
                alert('PAC update error: ' + e.message);
            }
        },
        async restorePacByCode() {
            const code = (document.getElementById('tPacRestoreCode')?.value || '').trim();
            const row = state.pacData.find(r => String(r.PACCode || '').trim() === code);
            if (!row) return alert('PAC Code nahi mila');
            await this.setPacStatus(row.PACID, 'Available');
        },
        async holdPacByCode() {
            const code = (document.getElementById('tPacHoldCode')?.value || '').trim();
            const row = state.pacData.find(r => String(r.PACCode || '').trim() === code);
            if (!row) return alert('PAC Code nahi mila');
            await this.setPacStatus(row.PACID, 'Hold');
        },
        async deletePacRow(id) {
            if (!confirm('Is PAC Code ko delete karein?')) return;
            try {
                const res = await fetch(`/api/pac/${id}`, { method: 'DELETE' });
                const json = await res.json().catch(() => ({}));
                if (!res.ok || !json.success) {
                    alert(json.error || 'PAC delete nahi ho paya');
                    return;
                }
                notifyPacChanged();
                const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
            } catch (e) {
                alert('PAC delete error: ' + e.message);
            }
        },
        async bulkAddPacs() {
            const rawText = (document.getElementById('tPacBulkText')?.value || '').trim();
            if (!rawText) return alert('Text paste karein');
            const res = await fetch('/api/pac/bulk', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ rawText })
            });
            const json = await res.json();
            if (!json.success) return alert(json.error || 'Bulk add failed');
            alert(json.message);
            notifyPacChanged();
            const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
        },
        async deleteOldUsedPacs() {
            if (!confirm('Pichle mahino ke sabhi Used PACs delete karein?')) return;
            const res = await fetch('/api/pac/old-used', { method: 'DELETE' });
            const json = await res.json();
            alert(json.message || 'Done');
            notifyPacChanged();
            const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
        },
        async saveNewPac() {
            const code = (document.getElementById('tPacNewCode')?.value || '').trim();
            if (!code) return alert('PAC Code daalein');
            const res = await fetch('/api/pac', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pacCode: code, walletDeduction: 75 })
            });
            const json = await res.json();
            if (!json.success) return alert(json.error || 'Error saving PAC');
            notifyPacChanged();
            const t = getActivePacTarget(); if (t) renderPacCodeTool(t);
        }
    };

    window.loadTollsPage = function () {
        if (!state.initialized) {
            state.initialized = true;
            renderShell();
        } else if (state.activeTab === 'pac_code') {
            renderActiveWorkspace();
        }
    };
})();
