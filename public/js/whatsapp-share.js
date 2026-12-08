'use strict';

/**
 * HisaabBC - Unified WhatsApp JPEG Slip Renderer & Smart Share Engine
 * -------------------------------------------------------------------
 * 1) Kisi bhi service ki slip ko offscreen HTML5 Canvas par Ultra-HD JPEG banata hai
 *    (100% offline, koi external library nahi).
 * 2) WhatsApp Web: Chrome extension bridge se user ke ALREADY-OPEN web.whatsapp.com
 *    tab me hi chat switch + slip attach hoti hai (naya tab / reload nahi).
 * 3) WhatsApp Desktop: local helper slip ko clipboard me daal kar preview kholta hai;
 *    recipient verify karne ke baad user Send manually dabata hai.
 * 4) Dono options har share par available - user jis par click kare wahi channel.
 */
(function () {
    const FONT_STACK = '"Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif';
    const CHOOSER_ID = 'cmbcWaChooserModal';
    const BANNER_ID = 'cmbcWaModeBanner';
    const BUSY_ID = 'cmbcWaBusy';
    const EXT_ATTR = 'data-cm-extension-installed';
    const EXT_VER_ATTR = 'data-cm-ext-version';

    let waWindowRef = null;
    let lastShareArgs = null;
    let bannerTimer = null;

    // ------------------------------------------------------------------
    // Small helpers
    // ------------------------------------------------------------------
    function pad2(n) { return String(n).padStart(2, '0'); }

    function nowStamp() {
        const d = new Date();
        return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }

    function hexToRgba(hex, alpha) {
        const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex || '').trim());
        if (!m) return `rgba(5,150,105,${alpha})`;
        return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alpha})`;
    }

    function safeToast(msg, type) {
        try {
            if (typeof window.showToast === 'function') window.showToast(msg, type || 'info');
        } catch (_) { }
    }

    function normalizeWaPhone(phone) {
        const clean = String(phone || '').replace(/\D/g, '');
        const national = clean.slice(-10);
        if (clean.length >= 10 && /^[6-9]\d{9}$/.test(national)) return '91' + national;
        return '';
    }

    function formatWaPhone(phone) {
        const clean = normalizeWaPhone(phone);
        return clean ? `+91 ${clean.slice(2, 7)} ${clean.slice(7)}` : '';
    }

    // ------------------------------------------------------------------
    // Amount in words (Indian numbering) - slip me "saari details" ke liye
    // ------------------------------------------------------------------
    const WORDS_ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
        'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const WORDS_TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

    function wordsBelow100(n) {
        if (n < 20) return WORDS_ONES[n];
        const t = Math.floor(n / 10);
        const o = n % 10;
        return WORDS_TENS[t] + (o ? ' ' + WORDS_ONES[o] : '');
    }

    function wordsBelow1000(n) {
        let out = '';
        if (n >= 100) {
            out += WORDS_ONES[Math.floor(n / 100)] + ' Hundred';
            n %= 100;
            if (n) out += ' ';
        }
        if (n) out += wordsBelow100(n);
        return out.trim();
    }

    function indianWords(num) {
        let n = Math.round(Number(num) || 0);
        if (n <= 0) return 'Zero';
        const parts = [];
        const units = [
            [10000000, 'Crore'],
            [100000, 'Lakh'],
            [1000, 'Thousand']
        ];
        for (const [value, label] of units) {
            if (n >= value) {
                const q = Math.floor(n / value);
                n %= value;
                const qWords = q >= 1000 ? indianWords(q) : wordsBelow1000(q);
                parts.push(qWords + ' ' + label);
            }
        }
        if (n > 0) parts.push(wordsBelow1000(n));
        return parts.join(' ');
    }

    function indianAmountWords(amount) {
        const num = Math.round(Number(amount) || 0);
        return 'Rupees ' + indianWords(num) + ' Only';
    }

    // ------------------------------------------------------------------
    // Canvas text helpers
    // ------------------------------------------------------------------
    function setFont(ctx, weight, size) {
        ctx.font = `${weight} ${size}px ${FONT_STACK}`;
    }

    function wrapLines(ctx, text, weight, size, maxWidth, maxLines) {
        setFont(ctx, weight, size);
        const words = String(text == null ? '' : text).split(/\s+/).filter(Boolean);
        if (words.length === 0) return [''];
        const lines = [];
        let cur = '';
        for (const w of words) {
            const next = cur ? cur + ' ' + w : w;
            if (ctx.measureText(next).width <= maxWidth || !cur) {
                cur = next;
            } else {
                lines.push(cur);
                cur = w;
            }
        }
        if (cur) lines.push(cur);

        if (Number.isFinite(maxLines) && maxLines > 0 && lines.length > maxLines) {
            const kept = lines.slice(0, maxLines);
            let last = kept[maxLines - 1];
            while (last.length > 3 && ctx.measureText(last + '...').width > maxWidth) {
                last = last.slice(0, -1);
            }
            kept[maxLines - 1] = last.replace(/[ ,;]+$/, '') + '...';
            return kept;
        }
        return lines;
    }

    function drawRoundedRect(ctx, x, y, w, h, r, fill, stroke) {
        const rad = Math.max(0, Math.min(r, w / 2, h / 2));
        ctx.beginPath();
        ctx.moveTo(x + rad, y);
        ctx.arcTo(x + w, y, x + w, y + h, rad);
        ctx.arcTo(x + w, y + h, x, y + h, rad);
        ctx.arcTo(x, y + h, x, y, rad);
        ctx.arcTo(x, y, x + w, y, rad);
        ctx.closePath();
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.2; ctx.stroke(); }
    }

    function drawTrackedText(ctx, text, x, y, spacing) {
        // Chrome canvas letterSpacing support; fallback = normal draw
        try {
            ctx.letterSpacing = spacing || '0px';
            ctx.fillText(text, x, y);
            ctx.letterSpacing = '0px';
        } catch (_) {
            ctx.fillText(text, x, y);
        }
    }

    // ------------------------------------------------------------------
    // Slip -> Ultra HD JPEG
    // ------------------------------------------------------------------
    function renderSlipToJpeg(inputSpec) {
        // app.js me settings `let currentShopSettings` hain (window property nahi),
        // isliye bare identifier se safely padhte hain.
        let settings = {};
        try {
            if (typeof currentShopSettings !== 'undefined' && currentShopSettings) settings = currentShopSettings;
        } catch (_) { }
        if (!settings || !Object.keys(settings).length) {
            settings = (typeof window !== 'undefined' && window.currentShopSettings) || {};
        }
        const spec = Object.assign({}, inputSpec || {});

        if (!spec.shopName) spec.shopName = settings.ShopName || 'APNA HISAAB KENDRA';
        if (!spec.shopAddress) spec.shopAddress = settings.ShopAddress || '';
        if (!spec.helpline) spec.helpline = settings.ShopPhone || '';
        if (!spec.footer) spec.footer = settings.ShopFooterMsg || 'Thank you for visiting! Phir padhaarein.';

        if (!spec.amountWords && spec.amountValue) {
            const digits = String(spec.amountValue).replace(/[^\d.]/g, '');
            const amt = Math.round(Number(digits) || 0);
            if (amt > 0) spec.amountWords = indianAmountWords(amt);
        }

        const SCALE = 2.5;               // 760 * 2.5 = 1900 px wide -> sharp HD
        const W = 760;
        const CARD_X = 16;
        const CARD_Y = 16;
        const CARD_W = W - CARD_X * 2;
        const INNER_PAD = 22;
        const INNER_X = CARD_X + INNER_PAD;
        const INNER_W = CARD_W - INNER_PAD * 2;
        const GAP = 12;

        const accent = spec.accent || '#059669';
        const accentDark = spec.accentDark || '#047857';
        const accentTint = hexToRgba(accent, 0.08);
        const accentBorder = hexToRgba(accent, 0.32);

        const highlights = (Array.isArray(spec.highlights) ? spec.highlights : [])
            .filter(h => h && String(h.value == null ? '' : h.value).trim() !== '');

        const rawSections = Array.isArray(spec.sections) && spec.sections.length > 0
            ? spec.sections
            : [{ title: '', rows: Array.isArray(spec.rows) ? spec.rows : [] }];

        const sections = rawSections.map(sec => ({
            title: String(sec.title || ''),
            rows: (sec.rows || []).filter(r => r && r.value !== undefined && r.value !== null && String(r.value).trim() !== '')
        })).filter(sec => sec.rows.length > 0);

        const items = (Array.isArray(spec.items) ? spec.items : []).filter(it => it && (it.name || it.total));

        // -------- measuring context --------
        const measureCanvas = document.createElement('canvas');
        measureCanvas.width = W;
        measureCanvas.height = 120;
        const mctx = measureCanvas.getContext('2d');

        const nameLines = wrapLines(mctx, spec.shopName, '800', 27, INNER_W - 50, 2);
        const subtitle = String(spec.shopSubtitle || 'CUSTOMER TRANSACTION SLIP').toUpperCase();
        const contactLine = [
            spec.helpline ? `Call ${spec.helpline}` : '',
            spec.shopAddress || ''
        ].filter(Boolean).join('   |   ');
        const showBadge = Boolean(spec.badge && spec.shopSubtitle);

        let headerH = 24 + nameLines.length * 31 + 4 + 20;
        if (contactLine) headerH += 21;
        if (showBadge) headerH += 34;
        headerH += 16;

        // -------- sections measure --------
        const preparedSections = sections.map(sec => {
            const labelWidth = Math.min(210, INNER_W * 0.4);
            const valueX = INNER_X + 14 + labelWidth + 14;
            const valueWidth = INNER_X + INNER_W - 14 - valueX;
            const rows = sec.rows.map(r => {
                const labelLines = wrapLines(mctx, String(r.label || ''), '600', 15, labelWidth, 2);
                const valueText = String(r.value);
                let weight = r.bold ? '800' : '700';
                let size = 16;
                let lines = wrapLines(mctx, valueText, weight, size, valueWidth, 4);
                if (lines.length === 1 && mctx.measureText(valueText).width > valueWidth) {
                    // extremely long single token -> shrink a bit
                    lines = wrapLines(mctx, valueText, weight, 14, valueWidth, 4);
                    size = 14;
                }
                return { label: String(r.label || ''), labelLines, valueLines: lines, color: r.color || '', weight, size };
            });
            let h = (sec.title ? 36 : 10) + 8;
            rows.forEach(r => { h += Math.max(r.labelLines.length, r.valueLines.length) * 22 + 16; });
            return { title: sec.title, rows, h, valueX };
        });

        // -------- items measure --------
        let itemsH = 0;
        const preparedItems = items.map(it => {
            const nameLines = wrapLines(mctx, String(it.name || 'Item'), '600', 15, INNER_W - 190, 2);
            return { nameLines, qty: it.qty, total: it.total };
        });
        if (preparedItems.length > 0) {
            itemsH = 38;
            preparedItems.forEach(it => {
                const rowH = Math.max(30, it.nameLines.length * 20 + 12);
                it.rowH = rowH;
                itemsH += rowH;
            });
            itemsH += 8;
        }

        // -------- amount measure --------
        let amountH = 0;
        let amountWordLines = [];
        if (spec.amountValue) {
            amountWordLines = wrapLines(mctx, String(spec.amountWords || ''), 'italic 600', 13, INNER_W - 310, 2);
            amountH = amountWordLines[0] ? 112 : 96;
        }

        const footerH = 88;
        const headerBottom = CARD_Y + headerH;
        let cursor = headerBottom + 12;
        const blocks = [];

        if (highlights.length > 0) {
            blocks.push({ kind: 'highlights', y: cursor, h: 66 });
            cursor += 66 + GAP;
        }
        preparedSections.forEach(sec => {
            blocks.push({ kind: 'section', y: cursor, h: sec.h, sec });
            cursor += sec.h + GAP;
        });
        if (itemsH > 0) {
            blocks.push({ kind: 'items', y: cursor, h: itemsH });
            cursor += itemsH + GAP;
        }
        if (amountH > 0) {
            blocks.push({ kind: 'amount', y: cursor, h: amountH });
            cursor += amountH + GAP;
        }
        blocks.push({ kind: 'footer', y: cursor, h: footerH });
        cursor += footerH;

        const totalH = Math.max(560, cursor + 18);

        // -------- draw --------
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(W * SCALE);
        canvas.height = Math.round(totalH * SCALE);
        const ctx = canvas.getContext('2d');
        ctx.scale(SCALE, SCALE);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.textBaseline = 'alphabetic';

        // Page background
        const bgGrad = ctx.createLinearGradient(0, 0, 0, totalH);
        bgGrad.addColorStop(0, '#eef3f9');
        bgGrad.addColorStop(1, '#e3eaf3');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, W, totalH);

        // Card with soft shadow
        ctx.save();
        ctx.shadowColor = 'rgba(15, 23, 42, 0.16)';
        ctx.shadowBlur = 22;
        ctx.shadowOffsetY = 8;
        drawRoundedRect(ctx, CARD_X, CARD_Y, CARD_W, totalH - CARD_Y * 2, 20, '#ffffff', null);
        ctx.restore();
        drawRoundedRect(ctx, CARD_X, CARD_Y, CARD_W, totalH - CARD_Y * 2, 20, null, '#dbe4ee');

        // Header gradient (rounded top, flat bottom)
        const headGrad = ctx.createLinearGradient(CARD_X, CARD_Y, CARD_X + CARD_W, headerBottom);
        headGrad.addColorStop(0, accentDark);
        headGrad.addColorStop(0.55, accent);
        headGrad.addColorStop(1, accentDark);
        drawRoundedRect(ctx, CARD_X, CARD_Y, CARD_W, headerH, 20, headGrad, null);
        ctx.fillStyle = headGrad;
        ctx.fillRect(CARD_X, headerBottom - 20, CARD_W, 20);

        // Subtle diagonal sheen in header
        ctx.save();
        ctx.beginPath();
        ctx.rect(CARD_X, CARD_Y, CARD_W, headerH);
        ctx.clip();
        ctx.globalAlpha = 0.10;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(CARD_X + CARD_W * 0.55, CARD_Y);
        ctx.lineTo(CARD_X + CARD_W * 0.78, CARD_Y);
        ctx.lineTo(CARD_X + CARD_W * 0.45, headerBottom);
        ctx.lineTo(CARD_X + CARD_W * 0.22, headerBottom);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // Header text
        let hy = CARD_Y + 38;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ffffff';
        nameLines.forEach((line, i) => {
            setFont(ctx, '800', i === 0 ? 27 : 22);
            ctx.fillText(line, W / 2, hy);
            hy += 31;
        });

        hy += 4;
        setFont(ctx, '700', 14);
        ctx.fillStyle = 'rgba(255,255,255,0.94)';
        drawTrackedText(ctx, subtitle.slice(0, 78), W / 2, hy, '1.2px');
        hy += 20;

        if (contactLine) {
            setFont(ctx, '600', 13);
            ctx.fillStyle = 'rgba(255,255,255,0.86)';
            ctx.fillText(contactLine.slice(0, 96), W / 2, hy);
            hy += 21;
        }

        if (showBadge) {
            const badgeText = String(spec.badge).toUpperCase();
            setFont(ctx, '800', 12);
            const bw = Math.min(INNER_W, ctx.measureText(badgeText).width + 34);
            const bx = (W - bw) / 2;
            drawRoundedRect(ctx, bx, hy - 14, bw, 24, 12, 'rgba(255,255,255,0.18)', 'rgba(255,255,255,0.45)');
            ctx.fillStyle = '#ffffff';
            drawTrackedText(ctx, badgeText, W / 2, hy + 3, '0.8px');
        }

        // Highlights strip
        const highlightsBlock = blocks.find(b => b.kind === 'highlights');
        if (highlightsBlock) {
            const n = highlights.length;
            const gap = 10;
            const cardW = (INNER_W - gap * (n - 1)) / n;
            highlights.forEach((h, i) => {
                const px = INNER_X + i * (cardW + gap);
                const py = highlightsBlock.y;
                drawRoundedRect(ctx, px, py, cardW, 62, 12, '#f8fafc', '#e4ebf4');
                ctx.textAlign = 'left';
                setFont(ctx, '700', 10.5);
                ctx.fillStyle = '#74839a';
                drawTrackedText(ctx, String(h.label || '').toUpperCase().slice(0, 22), px + 12, py + 20, '0.7px');

                let valSize = 15;
                let lines = wrapLines(mctx, String(h.value), '800', valSize, cardW - 24, 2);
                if (lines.length === 2) {
                    const longest = Math.max(...lines.map(l => mctx.measureText(l).width));
                    if (longest > cardW - 24) {
                        valSize = 13;
                        lines = wrapLines(mctx, String(h.value), '800', valSize, cardW - 24, 2);
                    }
                }
                ctx.fillStyle = h.color || accentDark;
                setFont(ctx, '800', valSize);
                lines.forEach((line, li) => {
                    ctx.fillText(line, px + 12, py + 38 + li * 18);
                });
            });
        }

        // Sections
        blocks.filter(b => b.kind === 'section').forEach(block => {
            const sec = block.sec;
            const y = block.y;
            drawRoundedRect(ctx, INNER_X, y, INNER_W, sec.h, 14, '#f8fafc', '#e6edf6');
            let sy = y;
            if (sec.title) {
                drawRoundedRect(ctx, INNER_X, sy, INNER_W, 34, 14, '#eff6ff', '#dbeafe');
                ctx.fillStyle = '#eff6ff';
                ctx.fillRect(INNER_X + 1, sy + 20, INNER_W - 2, 14);
                ctx.fillStyle = accent;
                drawRoundedRect(ctx, INNER_X + 12, sy + 11, 4, 13, 2, accent, null);
                ctx.textAlign = 'left';
                setFont(ctx, '800', 12.5);
                ctx.fillStyle = accentDark;
                drawTrackedText(ctx, sec.title.toUpperCase().slice(0, 58), INNER_X + 24, sy + 23, '0.5px');
                sy += 34;
            } else {
                sy += 4;
            }

            sec.rows.forEach((row, idx) => {
                const rowH = Math.max(row.labelLines.length, row.valueLines.length) * 22 + 16;
                if (idx > 0) {
                    ctx.strokeStyle = '#e8eef7';
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(INNER_X + 14, sy + 0.5);
                    ctx.lineTo(INNER_X + INNER_W - 14, sy + 0.5);
                    ctx.stroke();
                }

                const baseY = sy + 25;
                ctx.textAlign = 'left';
                setFont(ctx, '600', 15);
                ctx.fillStyle = '#5b6b82';
                row.labelLines.forEach((line, li) => ctx.fillText(line, INNER_X + 14, baseY + li * 20));

                ctx.textAlign = 'left';
                setFont(ctx, row.weight, row.size);
                ctx.fillStyle = row.color || '#0f172a';
                row.valueLines.forEach((line, li) => ctx.fillText(line, sec.valueX, baseY + li * 22));

                sy += rowH;
            });
        });

        // Items
        const itemsBlock = blocks.find(b => b.kind === 'items');
        if (itemsBlock) {
            const y = itemsBlock.y;
            drawRoundedRect(ctx, INNER_X, y, INNER_W, itemsBlock.h, 14, '#f8fafc', '#e6edf6');
            ctx.textAlign = 'left';
            setFont(ctx, '800', 13);
            ctx.fillStyle = accentDark;
            drawTrackedText(ctx, 'ITEMS / SAMAGRI DETAILS', INNER_X + 14, y + 24, '0.5px');

            let iy = y + 30;
            preparedItems.forEach((it, idx) => {
                if (idx > 0) {
                    ctx.strokeStyle = '#e8eef7';
                    ctx.beginPath();
                    ctx.moveTo(INNER_X + 14, iy + 2.5);
                    ctx.lineTo(INNER_X + INNER_W - 14, iy + 2.5);
                    ctx.stroke();
                }
                iy += 6;
                ctx.textAlign = 'left';
                setFont(ctx, '600', 15);
                ctx.fillStyle = '#334155';
                const qtyText = it.qty && Number(it.qty) !== 1 ? `  x${it.qty}` : '';
                it.nameLines.forEach((line, li) => {
                    ctx.fillText(line + (li === it.nameLines.length - 1 ? qtyText : ''), INNER_X + 14, iy + 14 + li * 19);
                });

                ctx.textAlign = 'right';
                setFont(ctx, '800', 15.5);
                ctx.fillStyle = '#0f172a';
                ctx.fillText(String(it.total || ''), INNER_X + INNER_W - 14, iy + 12);
                iy += it.rowH;
            });
        }

        // Amount box
        const amountBlock = blocks.find(b => b.kind === 'amount');
        if (amountBlock) {
            const y = amountBlock.y;
            drawRoundedRect(ctx, INNER_X, y, INNER_W, amountBlock.h, 14, accentTint, accentBorder);
            drawRoundedRect(ctx, INNER_X + 8, y + 12, 5, amountBlock.h - 24, 2.5, accent, null);

            ctx.textAlign = 'left';
            setFont(ctx, '800', 13);
            ctx.fillStyle = accentDark;
            drawTrackedText(ctx, String(spec.amountLabel || 'TOTAL AMOUNT').toUpperCase().slice(0, 34), INNER_X + 26, y + 30, '0.8px');

            if (amountWordLines[0]) {
                setFont(ctx, 'italic 600', 13);
                ctx.fillStyle = '#54657d';
                amountWordLines.forEach((line, li) => ctx.fillText(line, INNER_X + 26, y + 52 + li * 16));
            }

            ctx.textAlign = 'right';
            setFont(ctx, '900', 38);
            ctx.fillStyle = accentDark;
            ctx.fillText(String(spec.amountValue), INNER_X + INNER_W - 18, y + amountBlock.h - 22);
        }

        // Footer
        const footerBlock = blocks.find(b => b.kind === 'footer');
        if (footerBlock) {
            const y = footerBlock.y;
            ctx.strokeStyle = '#e6edf6';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(INNER_X, y + 0.5);
            ctx.lineTo(INNER_X + INNER_W, y + 0.5);
            ctx.stroke();

            const statusText = String(spec.statusText || 'SUCCESSFUL').toUpperCase().slice(0, 26);
            setFont(ctx, '800', 12);
            const pillW = Math.min(INNER_W * 0.6, ctx.measureText(statusText).width + 44);
            drawRoundedRect(ctx, INNER_X, y + 14, pillW, 24, 12, '#dcfce7', '#86efac');
            ctx.textAlign = 'center';
            ctx.fillStyle = spec.statusColor || '#15803d';
            ctx.fillText('✓  ' + statusText, INNER_X + pillW / 2, y + 30);

            ctx.textAlign = 'right';
            setFont(ctx, '600', 10.5);
            ctx.fillStyle = '#9aa8bb';
            ctx.fillText('* Computer generated slip', INNER_X + INNER_W, y + 30);

            ctx.textAlign = 'center';
            setFont(ctx, '600', 13);
            ctx.fillStyle = '#475569';
            const footLines = wrapLines(mctx, String(spec.footer), '600', 13, INNER_W - 20, 1);
            ctx.fillText(footLines[0] || '', W / 2, y + 56);

            setFont(ctx, '600', 10.5);
            ctx.fillStyle = '#9aa8bb';
            ctx.fillText('Shared on ' + nowStamp() + '  |  HisaabBC', W / 2, y + 74);

            // bottom accent underline
            const uy = totalH - CARD_Y - 10;
            const uGrad = ctx.createLinearGradient(INNER_X, uy, INNER_X + INNER_W, uy);
            uGrad.addColorStop(0, accent);
            uGrad.addColorStop(1, accentDark);
            drawRoundedRect(ctx, INNER_X, uy, INNER_W, 4, 2, uGrad, null);
        }

        return canvas.toDataURL('image/jpeg', 0.94);
    }

    // ------------------------------------------------------------------
    // Extension bridge (same-tab WhatsApp Web)
    // ------------------------------------------------------------------
    function extensionInstalled() {
        try {
            return document.documentElement.getAttribute(EXT_ATTR) === 'true' || Boolean(window.__CM_EXTENSION_INSTALLED__);
        } catch (_) {
            return false;
        }
    }

    function extensionVersion() {
        try { return document.documentElement.getAttribute(EXT_VER_ATTR) || ''; } catch (_) { return ''; }
    }

    // Naya bridge = content script version attribute bhi set karta hai.
    // Purani extension (sirf installed flag) same-tab share support nahi karti.
    function extensionBridgeSupported() {
        return extensionInstalled() && Boolean(extensionVersion());
    }

    function pageBridge(type, payload, ackType, timeoutMs) {
        return new Promise((resolve) => {
            const reqId = 'wa_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
            let done = false;
            const onMsg = (ev) => {
                if (ev.source !== window || !ev.data || ev.data.type !== ackType || ev.data.reqId !== reqId) return;
                done = true;
                window.removeEventListener('message', onMsg);
                resolve(ev.data);
            };
            window.addEventListener('message', onMsg);
            try { window.postMessage({ type, reqId, payload }, '*'); } catch (_) { }
            setTimeout(() => {
                if (done) return;
                window.removeEventListener('message', onMsg);
                resolve(null);
            }, Math.max(300, Number(timeoutMs) || 4000));
        });
    }

    async function wakeExtension() {
        if (!extensionInstalled()) return false;
        const ack = await pageBridge('cm-whatsapp-ping', {}, 'cm-whatsapp-ping-ack', 1600);
        return Boolean(ack && ack.ok);
    }

    async function sendToExtensionBridge(payload, timeoutMs) {
        if (!extensionInstalled()) return { handled: false, reason: 'not-installed' };
        const ack = await pageBridge('cm-whatsapp-share', payload, 'cm-whatsapp-share-ack', timeoutMs || 10000);
        if (!ack) return { handled: false, reason: 'no-ack' };
        return {
            handled: Boolean(ack.ok),
            attached: ack.attached !== false,
            detail: ack.detail || null,
            reason: ack.ok ? 'ok' : ((ack.detail && ack.detail.error) || 'failed')
        };
    }

    // ------------------------------------------------------------------
    // Clipboard
    // ------------------------------------------------------------------
    async function copyDataUrlAsPngToClipboard(jpegDataUrl) {
        if (!navigator.clipboard || typeof ClipboardItem === 'undefined' || !jpegDataUrl) return false;
        try {
            const img = new Image();
            await new Promise((res, rej) => {
                img.onload = res;
                img.onerror = rej;
                img.src = jpegDataUrl;
            });
            const c = document.createElement('canvas');
            c.width = img.width;
            c.height = img.height;
            c.getContext('2d').drawImage(img, 0, 0);
            const pngBlob = await new Promise((res) => c.toBlob(res, 'image/png'));
            if (!pngBlob) return false;
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
            return true;
        } catch (_) {
            return false;
        }
    }

    // ------------------------------------------------------------------
    // UI: chooser / busy / status banner
    // ------------------------------------------------------------------
    function promptWhatsAppModeChooser(onSelect, recipientPhone, hasImage) {
        try {
            const old = document.getElementById(CHOOSER_ID);
            if (old) old.remove();

            const backdrop = document.createElement('div');
            backdrop.id = CHOOSER_ID;
            backdrop.style.cssText = [
                'position:fixed', 'inset:0', 'z-index:10000000',
                'background:rgba(15,23,42,0.66)', 'backdrop-filter:blur(5px)',
                'display:flex', 'align-items:center', 'justify-content:center',
                `font-family:${FONT_STACK}`
            ].join(';');

            const card = document.createElement('div');
            card.style.cssText = 'background:#ffffff;color:#0f172a;border-radius:18px;padding:20px 22px;width:min(430px,calc(100vw - 32px));box-shadow:0 26px 70px rgba(0,0,0,0.38);border:1px solid #e2e8f0;';
            card.onclick = (e) => e.stopPropagation();

            const title = document.createElement('div');
            title.style.cssText = 'font-size:17px;font-weight:800;margin-bottom:4px;color:#0f172a;';
            title.textContent = 'WhatsApp par slip bhejein';

            const sub = document.createElement('div');
            sub.style.cssText = 'font-size:12.5px;color:#475569;margin-bottom:14px;line-height:1.45;';
            sub.textContent = hasImage
                ? 'Sirf slip photo attach hogi, koi chat text nahi. Send aap khud dabayenge.'
                : 'Jis option par click karenge, message usi channel me khulega. Send aap khud dabayenge.';

            const choose = (chosenMode) => {
                backdrop.remove();
                onSelect(chosenMode);
            };
            const cancel = () => {
                backdrop.remove();
                onSelect(null);
            };

            const optionButtons = [];

            const mkOptionBtn = (icon, name, desc, bg, border, chosenMode) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.style.cssText = `width:100%;text-align:left;padding:12px 14px;border-radius:13px;border:1.5px solid ${border};background:${bg};cursor:pointer;margin-bottom:9px;font-family:${FONT_STACK};display:flex;gap:11px;align-items:flex-start;`;
                b.disabled = Boolean(recipientPhone);
                if (b.disabled) {
                    b.style.opacity = '0.55';
                    b.style.cursor = 'not-allowed';
                }
                const ic = document.createElement('div');
                ic.style.cssText = 'font-size:21px;line-height:1;margin-top:2px;';
                ic.textContent = icon;
                const body = document.createElement('div');
                body.style.cssText = 'flex:1;min-width:0;';
                const t = document.createElement('div');
                t.style.cssText = 'font-size:14px;font-weight:800;color:#0f172a;';
                t.textContent = name;
                const d = document.createElement('div');
                d.style.cssText = 'font-size:11.5px;color:#475569;margin-top:3px;line-height:1.45;';
                d.textContent = desc;
                body.appendChild(t);
                body.appendChild(d);
                b.appendChild(ic);
                b.appendChild(body);
                b.onclick = () => { if (!b.disabled) choose(chosenMode); };
                optionButtons.push(b);
                return b;
            };

            const extOk = extensionBridgeSupported();
            const extStale = !extOk && extensionInstalled();
            card.appendChild(title);
            card.appendChild(sub);
            if (recipientPhone) {
                const recipient = document.createElement('div');
                recipient.style.cssText = 'padding:10px 12px;border-radius:10px;background:#fff7ed;border:1px solid #fed7aa;color:#7c2d12;font-size:13px;font-weight:800;margin-bottom:10px;';
                recipient.textContent = `Slip recipient: ${formatWaPhone(recipientPhone)}`;
                card.appendChild(recipient);

                const verifyLabel = document.createElement('label');
                verifyLabel.style.cssText = 'display:flex;align-items:flex-start;gap:8px;margin:0 0 12px;color:#334155;font-size:12px;line-height:1.4;cursor:pointer;';
                const verifyBox = document.createElement('input');
                verifyBox.type = 'checkbox';
                verifyBox.style.cssText = 'margin:2px 0 0;flex:0 0 auto;';
                const verifyText = document.createElement('span');
                verifyText.textContent = 'Customer ka number check kar liya; WhatsApp chat header me bhi Send se pehle verify karunga.';
                verifyLabel.appendChild(verifyBox);
                verifyLabel.appendChild(verifyText);
                verifyBox.onchange = () => {
                    optionButtons.forEach((button) => {
                        button.disabled = !verifyBox.checked;
                        button.style.opacity = verifyBox.checked ? '1' : '0.55';
                        button.style.cursor = verifyBox.checked ? 'pointer' : 'not-allowed';
                    });
                };
                card.appendChild(verifyLabel);
            }
            card.appendChild(mkOptionBtn(
                '🌐',
                'WhatsApp Web (khula tab)',
                extOk
                    ? 'Khule WhatsApp Web tab me slip preview hogi; number check karke Send manually dabayein.'
                    : (extStale
                        ? 'Extension purana hai - refresh/reload karein; slip clipboard me copy hogi.'
                        : 'WhatsApp Web chat khulegi; slip preview ke liye Chrome extension enable karein.'),
                '#eff6ff', '#3b82f6', 'web'
            ));
            card.appendChild(mkOptionBtn(
                '🖥️',
                'WhatsApp Desktop App',
                'Slip preview khulega; chat number verify karke Send button aap manually dabayenge.',
                '#ecfdf5', '#10b981', 'desktop'
            ));

            const hint = document.createElement('div');
            hint.style.cssText = 'font-size:11px;color:#64748b;margin:2px 0 12px;line-height:1.4;';
            hint.textContent = extOk
                ? `Extension active${extensionVersion() ? ' (v' + extensionVersion() + ')' : ''} - same-tab share ready.`
                : (extStale
                    ? 'Extension purana hai - page refresh karke naya bridge load karein (same-tab share ke liye).'
                    : 'Tip: Extension enable karne se naya WhatsApp tab nahi khulega.');
            card.appendChild(hint);

            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.style.cssText = `width:100%;padding:9px;border-radius:10px;border:1px solid #cbd5e1;background:#f8fafc;color:#334155;font-weight:700;cursor:pointer;font-family:${FONT_STACK};`;
            cancelBtn.onclick = cancel;

            backdrop.onclick = cancel;
            card.appendChild(cancelBtn);
            backdrop.appendChild(card);
            document.body.appendChild(backdrop);
        } catch (_) {
            onSelect('desktop');
        }
    }

    function showWaBusy(text) {
        try {
            let box = document.getElementById(BUSY_ID);
            if (!box) {
                box = document.createElement('div');
                box.id = BUSY_ID;
                box.style.cssText = [
                    'position:fixed', 'left:50%', 'top:24px', 'transform:translateX(-50%)', 'z-index:10000001',
                    'background:#0f172a', 'color:#f8fafc', 'border:1.5px solid #334155',
                    'border-radius:14px', 'padding:12px 18px', 'box-shadow:0 18px 44px rgba(0,0,0,0.4)',
                    `font-family:${FONT_STACK}`, 'font-size:13px', 'font-weight:700',
                    'display:flex', 'align-items:center', 'gap:10px', 'max-width:min(520px,92vw)'
                ].join(';');
                document.body.appendChild(box);
            }
            box.innerHTML = '<span style="display:inline-block;width:14px;height:14px;border:2px solid rgba(255,255,255,0.35);border-top-color:#34d399;border-radius:50%;animation:cmbcWaSpin 0.8s linear infinite;flex:0 0 auto;"></span>' +
                '<span style="line-height:1.4;"></span>';
            box.querySelector('span:last-child').textContent = text || 'WhatsApp taiyaar ho raha hai...';
            box.style.display = 'flex';
            if (!document.getElementById('cmbcWaSpinStyle')) {
                const st = document.createElement('style');
                st.id = 'cmbcWaSpinStyle';
                st.textContent = '@keyframes cmbcWaSpin{to{transform:rotate(360deg)}}';
                document.head.appendChild(st);
            }
        } catch (_) { }
    }

    function hideWaBusy() {
        try {
            const box = document.getElementById(BUSY_ID);
            if (box) box.style.display = 'none';
        } catch (_) { }
    }

    function showWaModeSwitcherBanner(activeMode, infoText, opts) {
        try {
            hideWaBusy();
            let box = document.getElementById(BANNER_ID);
            if (!box) {
                box = document.createElement('div');
                box.id = BANNER_ID;
                box.style.cssText = [
                    'position:fixed', 'right:18px', 'bottom:18px', 'z-index:9999999',
                    'background:#0f172a', 'color:#f8fafc', 'border:1.5px solid #334155',
                    'border-radius:14px', 'padding:12px 14px', 'box-shadow:0 16px 40px rgba(0,0,0,0.35)',
                    `font-family:${FONT_STACK}`, 'max-width:400px', 'font-size:13px'
                ].join(';');
                document.body.appendChild(box);
            }
            box.innerHTML = '';

            const msgEl = document.createElement('div');
            msgEl.style.cssText = 'font-weight:700;margin-bottom:9px;line-height:1.45;color:#e2e8f0;';
            msgEl.textContent = infoText;
            box.appendChild(msgEl);

            if (!(opts && opts.noSwitch) && lastShareArgs) {
                const lbl = document.createElement('div');
                lbl.style.cssText = 'font-size:10.5px;color:#94a3b8;margin-bottom:6px;letter-spacing:0.4px;text-transform:uppercase;font-weight:700;';
                lbl.textContent = 'Dusre channel par bhejna hai?';
                box.appendChild(lbl);

                const row = document.createElement('div');
                row.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;';

                const mkBtn = (label, modeVal) => {
                    const isAct = activeMode === modeVal;
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.textContent = (isAct ? 'OK ' : '') + label;
                    btn.style.cssText = `padding:6px 11px;border-radius:8px;border:1px solid ${isAct ? '#10b981' : '#475569'};background:${isAct ? '#059669' : '#1e293b'};color:#fff;font-weight:700;font-size:12px;cursor:pointer;font-family:${FONT_STACK};`;
                    btn.onclick = () => {
                        const args = lastShareArgs;
                        shareWhatsAppPayload({
                            phone: args.phone,
                            text: args.text,
                            imageDataUrl: args.imageDataUrl,
                            fileName: args.fileName,
                            forceMode: modeVal
                        });
                    };
                    return btn;
                };

                if (activeMode !== 'web') row.appendChild(mkBtn('WhatsApp Web', 'web'));
                if (activeMode !== 'desktop') row.appendChild(mkBtn('Desktop App', 'desktop'));

                const closeBtn = document.createElement('button');
                closeBtn.type = 'button';
                closeBtn.textContent = 'X';
                closeBtn.title = 'Band karein';
                closeBtn.style.cssText = `margin-left:auto;background:transparent;border:none;color:#94a3b8;font-size:13px;cursor:pointer;padding:2px 6px;font-family:${FONT_STACK};`;
                closeBtn.onclick = () => { box.style.display = 'none'; };
                row.appendChild(closeBtn);
                box.appendChild(row);
            }

            box.style.display = 'block';
            if (bannerTimer) clearTimeout(bannerTimer);
            if (!(opts && opts.sticky)) {
                bannerTimer = setTimeout(() => {
                    try { box.style.display = 'none'; } catch (_) { }
                }, 12000);
            }
        } catch (_) { }
    }

    // ------------------------------------------------------------------
    // WhatsApp Desktop protocol fallback (when local helper unavailable)
    // ------------------------------------------------------------------
    function launchWhatsAppDesktopProtocol(url) {
        try {
            const a = document.createElement('a');
            a.href = url;
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            setTimeout(() => { try { a.remove(); } catch (_) { } }, 1200);
            return true;
        } catch (_) {
            try { window.location.href = url; return true; } catch (__) { return false; }
        }
    }

    // ------------------------------------------------------------------
    // One named WhatsApp Web window (no duplicate windows on repeated share)
    // ------------------------------------------------------------------
    function openSingleWhatsAppWindow(url) {
        if (waWindowRef && !waWindowRef.closed) {
            try {
                waWindowRef.location.href = url;
                waWindowRef.focus();
                return waWindowRef;
            } catch (_) { }
        }
        try {
            waWindowRef = window.open(url, 'cmbc_whatsapp_web');
            if (waWindowRef) waWindowRef.focus();
        } catch (_) { }
        return waWindowRef;
    }

    // ------------------------------------------------------------------
    // WEB mode
    // ------------------------------------------------------------------
    async function shareViaWhatsAppWeb({ phone, text, imageDataUrl, fileName }) {
        const waPhone = normalizeWaPhone(phone);
        const payload = {
            phone: waPhone,
            text: imageDataUrl ? '' : String(text || ''),
            imageDataUrl: imageDataUrl || '',
            fileName: fileName || 'customer-slip.jpg'
        };

        if (extensionBridgeSupported()) {
            showWaBusy('Aapke khule WhatsApp Web tab me slip load ho rahi hai...');
            await wakeExtension();
            const res = await sendToExtensionBridge(payload, 30000);

            if (res.handled) {
                const mode = (res.detail && res.detail.mode) || 'reused';
                if (mode === 'created') {
                    showWaModeSwitcherBanner('web', imageDataUrl
                        ? `WhatsApp Web khul raha hai (${formatWaPhone(waPhone)}). Chat number verify karein; preview dikhne par hi Send manually dabayein.`
                        : 'WhatsApp Web khul raha hai...');
                } else if (mode === 'reload' && imageDataUrl) {
                    const copied = await copyDataUrlAsPngToClipboard(imageDataUrl);
                    showWaModeSwitcherBanner('web', copied
                        ? `WhatsApp Web me ${formatWaPhone(waPhone)} chat khul rahi hai. Header number verify karein; preview na aaye to sahi chat confirm karke Ctrl+V karein, phir Send manually dabayein.`
                        : `WhatsApp Web me ${formatWaPhone(waPhone)} chat khul rahi hai. Header number verify karein; preview na aaye to Send na dabayein aur dobara try karein.`, { sticky: true });
                } else if (res.attached) {
                    showWaModeSwitcherBanner('web', imageDataUrl
                        ? `Slip preview taiyaar hai (${formatWaPhone(waPhone)}). Chat header me number verify karke Send manually dabayein.`
                        : 'WhatsApp Web tab me chat khul gayi!');
                } else {
                    const copied = imageDataUrl ? await copyDataUrlAsPngToClipboard(imageDataUrl) : false;
                    showWaModeSwitcherBanner('web', copied
                        ? `WhatsApp Web tab khul gaya (${formatWaPhone(waPhone)}) - slip copy hai. Number verify karke Ctrl+V aur Send manually dabayein.`
                        : 'WhatsApp Web tab khul gaya - slip attach nahi ho payi, dobara try karein.');
                }
                return true;
            }

            // Ack nahi aaya - dobara naya tab mat kholo (duplicate se bachao)
            const copied = imageDataUrl ? await copyDataUrlAsPngToClipboard(imageDataUrl) : false;
            showWaModeSwitcherBanner('web', imageDataUrl
                ? (copied
                    ? `Extension se response nahi mila. WhatsApp chat header me ${formatWaPhone(waPhone)} verify karein; sahi chat confirm hone ke baad hi Ctrl+V karein, preview check karke Send manually dabayein.`
                    : `Extension se response nahi mila (${formatWaPhone(waPhone)}). Sahi chat verify karein; slip clipboard me copy nahi ho saki.`)
                : `Extension se response nahi mila (${formatWaPhone(waPhone)}). WhatsApp Web tab check karein; chat na khuli ho to dobara try karein.`, { sticky: true });
            return true;
        }

        // Purani extension (bridge support nahi) - user ko saaf batao
        if (extensionInstalled()) {
            const oldUrl = waPhone
                ? `https://web.whatsapp.com/send?phone=${waPhone}`
                : 'https://web.whatsapp.com/';
            const opened = openSingleWhatsAppWindow(oldUrl);
            const copiedOld = imageDataUrl ? await copyDataUrlAsPngToClipboard(imageDataUrl) : false;
            showWaModeSwitcherBanner('web', copiedOld
                ? (opened
                    ? `Extension purana hai. Slip copy hai (${formatWaPhone(waPhone)}); chat number verify karke Ctrl+V aur Send manually dabayein.`
                    : 'WhatsApp Web popup block hua. Popup allow karke dobara try karein; slip clipboard me copy hai.')
                : (opened
                    ? 'Extension purana hai - same-tab share ke liye page refresh / extension reload karein.'
                    : 'WhatsApp Web popup block hua. Popup allow karke dobara try karein.'), { sticky: true });
            return true;
        }

        // Extension nahi hai: popup ko clipboard await se pehle kholna zaroori hai;
        // warna browser user gesture expire karke window.open block kar sakta hai.
        if (!imageDataUrl) {
            const msgUrl = waPhone
                ? `https://web.whatsapp.com/send?phone=${waPhone}&text=${encodeURIComponent(String(text || ''))}`
                : `https://web.whatsapp.com/send?text=${encodeURIComponent(String(text || ''))}`;
            const opened = openSingleWhatsAppWindow(msgUrl);
            showWaModeSwitcherBanner('web', opened
                ? 'WhatsApp Web khul raha hai...'
                : 'WhatsApp Web popup block hua. Popup allow karke dobara try karein.', { sticky: !opened });
            return true;
        }

        const url = waPhone
            ? `https://web.whatsapp.com/send?phone=${waPhone}`
            : 'https://web.whatsapp.com/';
        const opened = openSingleWhatsAppWindow(url);
        const copied = await copyDataUrlAsPngToClipboard(imageDataUrl);
        showWaModeSwitcherBanner('web', copied
            ? (opened
                ? `WhatsApp Web khul raha hai (${formatWaPhone(waPhone)}). Slip copy hai; chat header verify karke Ctrl+V aur Send manually dabayein.`
                : 'WhatsApp Web popup block hua. Popup allow karke dobara try karein; slip clipboard me copy hai.')
            : (opened
                ? 'WhatsApp Web khul raha hai - slip attach karne ke liye Chrome extension enable karein.'
                : 'WhatsApp Web popup block hua aur slip clipboard me copy nahi ho saki. Popup aur clipboard permission allow karke dobara try karein.'), { sticky: true });
        return true;
    }

    // ------------------------------------------------------------------
    // DESKTOP mode
    // ------------------------------------------------------------------
    async function shareViaWhatsAppDesktop({ phone, text, imageDataUrl }) {
        const waPhone = normalizeWaPhone(phone);
        if (imageDataUrl && !waPhone) {
            safeToast('Valid grahak mobile number nahi mila. Slip share nahi ki gayi.', 'error');
            return false;
        }
        const recipientLabel = formatWaPhone(waPhone);
        showWaBusy(`WhatsApp Desktop me slip preview taiyaar ho rahi hai (${recipientLabel}) - Send aap khud dabayenge...`);

        let status = null;
        let helperError = '';
        try {
            const resp = await fetch('/api/system/whatsapp-desktop-paste', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    phone: waPhone,
                    text: imageDataUrl ? '' : String(text || ''),
                    imageDataUrl: imageDataUrl || '',
                    send: false
                })
            });
            const json = await resp.json().catch(() => null);
            if (resp.ok && json && json.success) status = json.status || {};
            else helperError = (json && json.error) || `HTTP ${resp.status}`;
        } catch (err) {
            helperError = err && err.message ? err.message : String(err);
        }

        if (status && status.sent) {
            showWaModeSwitcherBanner('desktop', 'Slip WhatsApp Desktop par bhej di gayi hai!');
            return true;
        }
        if (status && status.pasted) {
            showWaModeSwitcherBanner('desktop', `Slip preview taiyaar hai (${recipientLabel}). WhatsApp chat header me number verify karke Send button manually dabayein. Koi chat text nahi bheja jayega.`, { sticky: true });
            return true;
        }
        if (status && status.stalePreview) {
            showWaModeSwitcherBanner('desktop', 'WhatsApp me pehle se attachment khula hai. Use band karke slip dobara share karein; Send aap manually karenge.', { sticky: true });
            return true;
        }
        if (status && status.focusFailed) {
            const copiedFocus = imageDataUrl ? await copyDataUrlAsPngToClipboard(imageDataUrl) : false;
            showWaModeSwitcherBanner('desktop', copiedFocus
                ? `WhatsApp Desktop focus nahi hua. Slip copy ho gayi (${recipientLabel}); sahi chat kholkar Ctrl+V karein, number verify karke Send manually dabayein.`
                : `WhatsApp Desktop focus nahi hua (${recipientLabel}). Sahi chat kholkar dobara share karein.`, { sticky: true });
            return true;
        }
        if (status && status.found) {
            const copied = imageDataUrl ? await copyDataUrlAsPngToClipboard(imageDataUrl) : false;
            showWaModeSwitcherBanner('desktop', copied
                ? `WhatsApp Desktop chat khul gayi (${recipientLabel}); slip copy hai. Chat header me number verify karke Ctrl+V, phir Send manually dabayein.`
                : (imageDataUrl && !status.pasted
                    ? `WhatsApp Desktop chat khul gayi (${recipientLabel}), par slip attach nahi hui. Web option try karein ya dobara share karein.`
                    : 'WhatsApp Desktop me chat khul gayi hai.'), { sticky: true });
            return true;
        }

        // Local helper unavailable / WhatsApp Desktop not detected -> protocol + clipboard
        const protoUrl = imageDataUrl
            ? (waPhone ? `whatsapp://send?phone=${waPhone}` : 'whatsapp://')
            : (waPhone
                ? `whatsapp://send?phone=${waPhone}&text=${encodeURIComponent(String(text || ''))}`
                : `whatsapp://send?text=${encodeURIComponent(String(text || ''))}`);
        const launched = launchWhatsAppDesktopProtocol(protoUrl);
        const helperDetail = helperError ? ` (${String(helperError).slice(0, 100)})` : '';
        const copied = imageDataUrl ? await copyDataUrlAsPngToClipboard(imageDataUrl) : false;

        if (status && status.appMissing) {
            showWaModeSwitcherBanner('desktop', copied
                ? `WhatsApp Desktop app nahi mila. Slip copy hai (${recipientLabel}); app me sahi chat kholkar Ctrl+V karein aur Send manually dabayein.`
                : 'WhatsApp Desktop app nahi mila. Kripya app install/open karein ya Web option use karein.', { sticky: true });
            return true;
        }

        showWaModeSwitcherBanner('desktop', helperError
            ? (copied
                ? `Desktop helper fail hua${helperDetail}. Slip copy hai (${recipientLabel}); chat number verify karke Ctrl+V aur Send manually karein.`
                : `Desktop auto-share helper fail hua${helperDetail}. ${launched ? 'App kholne ki koshish ki.' : 'App launch nahi hua.'} Web option try karein.`)
            : (copied
                ? `WhatsApp Desktop khul raha hai - slip copy hai (${recipientLabel}); chat number verify karke Ctrl+V aur Send manually karein.`
                : `WhatsApp Desktop khul raha hai...${launched ? '' : ' App launch nahi hua; Web option try karein.'}`), { sticky: true });
        return true;
    }

    // ------------------------------------------------------------------
    // Main entry
    // ------------------------------------------------------------------
    async function shareWhatsAppPayload({ phone = '', text = '', imageDataUrl = '', fileName = 'customer-slip.jpg', forceMode = null } = {}) {
        const recipientPhone = normalizeWaPhone(phone);
        if (imageDataUrl && !recipientPhone) {
            hideWaBusy();
            safeToast('Valid grahak mobile number nahi mila. Slip share nahi ki gayi.', 'error');
            return false;
        }
        const shareText = imageDataUrl ? '' : String(text || '');
        lastShareArgs = { phone: recipientPhone || phone, text: shareText, imageDataUrl, fileName };

        const mode = forceMode;
        if (!mode) {
            return new Promise((resolve) => {
                promptWhatsAppModeChooser((picked) => {
                    if (!picked) return resolve(false);
                    shareWhatsAppPayload({ phone: recipientPhone || phone, text: shareText, imageDataUrl, fileName, forceMode: picked }).then(resolve);
                }, recipientPhone, Boolean(imageDataUrl));
            });
        }

        try {
            if (mode === 'desktop') {
                return await shareViaWhatsAppDesktop({ phone: recipientPhone || phone, text: shareText, imageDataUrl });
            }
            return await shareViaWhatsAppWeb({ phone: recipientPhone || phone, text: shareText, imageDataUrl, fileName });
        } catch (err) {
            hideWaBusy();
            safeToast('WhatsApp share me dikkat: ' + (err && err.message ? err.message : err), 'error');
            return false;
        }
    }

    async function shareSlipImageOnWhatsApp(phone, slipSpec, fileName = 'customer-slip.jpg') {
        const recipientPhone = normalizeWaPhone(phone);
        if (!recipientPhone) {
            safeToast('Grahak ka valid mobile number nahi hai. Slip share nahi ki gayi.', 'error');
            return false;
        }

        let imageDataUrl = '';
        try {
            imageDataUrl = renderSlipToJpeg(slipSpec);
        } catch (err) {
            console.warn('[WhatsAppSlip] Canvas render failed:', err && err.message);
            safeToast('Slip image nahi ban payi. Koi WhatsApp message nahi bheja gaya.', 'error');
            return false;
        }
        if (!imageDataUrl || !imageDataUrl.startsWith('data:image/jpeg;base64,')) {
            safeToast('Slip image nahi ban payi. Koi WhatsApp message nahi bheja gaya.', 'error');
            return false;
        }
        return shareWhatsAppPayload({
            phone: recipientPhone,
            text: '',
            imageDataUrl,
            fileName
        });
    }

    window.promptWhatsAppModeChooser = promptWhatsAppModeChooser;
    window.showWhatsAppShareStatus = showWaModeSwitcherBanner;
    window.renderSlipToJpeg = renderSlipToJpeg;
    window.shareWhatsAppPayload = shareWhatsAppPayload;
    window.shareSlipImageOnWhatsApp = shareSlipImageOnWhatsApp;
    window.isWhatsAppExtensionReady = extensionInstalled;
})();
