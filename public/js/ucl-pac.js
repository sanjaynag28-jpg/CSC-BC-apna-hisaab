// ==========================================================================
// AADHAAR UCL UPDATE & PAC CODE MODULE LOADERS & WORKFLOW
// ==========================================================================
let allUCLUpdates = [];
let currentUCLPage = 1;
let currentUCLStatus = 'all';
let uclSearchTimer = null;

let allPACEntries = [];
let currentPACStatus = 'Available';
let pacSearchTimer = null;

async function loadUCLPage(page = 1) {
    currentUCLPage = page;
    const tbody = document.getElementById('uclTableBody');
    if (tbody && (!allUCLUpdates || allUCLUpdates.length === 0)) {
        if (typeof renderTableSkeleton === 'function') renderTableSkeleton(tbody, 10, 5);
    }

    const searchVal = document.getElementById('uclSearchInput')?.value?.trim() || '';
    const statusVal = document.getElementById('uclStatusFilter')?.value || currentUCLStatus || 'all';
    const startDate = document.getElementById('uclStartDate')?.value || '';
    const endDate = document.getElementById('uclEndDate')?.value || '';

    try {
        const queryParams = new URLSearchParams({
            page: currentUCLPage,
            limit: 25,
            status: statusVal,
            search: searchVal,
            startDate,
            endDate,
            _t: Date.now()
        });

        const res = await fetch(`${API}/ucl?${queryParams.toString()}`);
        const json = await res.json();
        if (json.success) {
            allUCLUpdates = json.data || [];

            // Update KPI cards
            const stats = json.stats || {};
            const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
            setTxt('uclKpiTotal', stats.total ?? 0);
            setTxt('uclKpiPending', stats.pending ?? 0);
            setTxt('uclKpiApproved', stats.approved ?? 0);
            setTxt('uclKpiFees', `₹${formatNumber(stats.fees || 0)}`);
            setTxt('uclKpiBalance', `₹${formatNumber(stats.balance || 0)}`);

            renderUCLTable(allUCLUpdates);
            renderUCLPagination(json.total || 0, json.page || 1, json.limit || 25);
        } else {
            console.error('[UCL Load Error]:', json.error);
        }
    } catch (err) {
        console.error('[UCL Fetch Error]:', err.message);
    } finally {
        if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
    }
}
window.loadUCLPage = loadUCLPage;

function copyUCLSID(text, btn) {
    if (!text) return;
    const onSuccess = () => {
        if (typeof showToast === 'function') showToast('📋 SID/URN Copy ho gaya!', 'success');
        if (btn) {
            const orig = btn.innerHTML;
            btn.innerHTML = '<i data-lucide="check" style="width: 13px; height: 13px; color: #10b981;"></i>';
            if (window.lucide && lucide.createIcons) lucide.createIcons();
            setTimeout(() => {
                btn.innerHTML = orig;
                if (window.lucide && lucide.createIcons) lucide.createIcons();
            }, 1500);
        }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(onSuccess).catch(() => {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            try { document.execCommand('copy'); } catch (e) {}
            document.body.removeChild(ta);
            onSuccess();
        });
    } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        try { document.execCommand('copy'); } catch (e) {}
        document.body.removeChild(ta);
        onSuccess();
    }
}
window.copyUCLSID = copyUCLSID;

function handleUCLAadhaarInput(el) {
    if (!el) return;
    formatAadhaarInput(el);
    autoFillCustomerFromAadhaar({
        inputId: 'uclCustAadhaar',
        nameId: 'uclCustName',
        phoneId: 'uclCustPhone',
        customerSelectId: 'uclCustomerSelect',
        chipId: 'uclAadhaarChip'
    });
}
window.handleUCLAadhaarInput = handleUCLAadhaarInput;

function renderUCLTable(rows) {
    const tbody = document.getElementById('uclTableBody');
    if (!tbody) return;

    if (!rows || rows.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="9" style="text-align: center; padding: 48px; color: var(--text-muted);">
                    <div style="font-size: 32px; margin-bottom: 8px;">🪪</div>
                    <div style="font-size: 15px; font-weight: 700; color: var(--text-primary); margin-bottom: 4px;">Koi UCL Update Record Nahi Mila</div>
                    <div style="font-size: 13px; margin-bottom: 16px;">Naya aavedan darz karne ke liye upar "+ Naya UCL Update" button par click karein.</div>
                    <button class="btn-primary btn-sm" onclick="openNewUCLModal()" style="display: inline-flex; align-items: center; gap: 6px;">
                        <i data-lucide="plus-circle" style="width: 14px; height: 14px;"></i> + Naya UCL Update
                    </button>
                </td>
            </tr>
        `;
        return;
    }

    let html = '';
    rows.forEach(row => {
        const dateStr = row.UpdateDate ? formatDate(row.UpdateDate) : '-';
        const snCode = (row.SNCode && !row.SNCode.startsWith('TXN-'))
            ? row.SNCode
            : ((row.SerialNo && !row.SerialNo.startsWith('TXN-'))
                ? row.SerialNo
                : (row.GlobalSerialNo ? `SN-${parseInt(row.GlobalSerialNo, 10)}` : `UCL-${row.UCLID}`));
        const custName = escapeHtml(row.CustomerName || '-');
        const phone = row.CustomerPhone ? `<div style="font-size: 12px; color: var(--text-muted);">📞 ${escapeHtml(row.CustomerPhone)}</div>` : '';
        const aadhaar = row.AadhaarLast4 ? `<div style="font-size: 11.5px; color: #0891b2; font-family: monospace;">Aadhaar: XXXX-${escapeHtml(row.AadhaarLast4)}</div>` : '';
        const sid = row.SID ? `
            <div style="display: inline-flex; align-items: center; gap: 5px; background: rgba(8, 145, 178, 0.08); padding: 4px 8px; border-radius: 6px; border: 1px solid rgba(8, 145, 178, 0.25); max-width: 100%;">
                <span style="font-family: monospace; font-size: 11.5px; font-weight: 700; color: #0e7490; word-break: break-all;" title="${escapeHtml(row.SID)}">${escapeHtml(row.SID)}</span>
                <button type="button" class="btn-ghost btn-xs" onclick="copyUCLSID('${escapeHtml(row.SID)}', this)" title="SID/URN Copy Karein" style="padding: 2px 4px; height: auto; border: none; background: transparent; cursor: pointer; color: #0891b2; display: inline-flex; align-items: center;">
                    <i data-lucide="copy" style="width: 13px; height: 13px;"></i>
                </button>
            </div>
        ` : '<span style="color: var(--text-muted);">-</span>';
        const uType = escapeHtml(row.UpdateType || 'Demographics');
        const total = parseFloat(row.TotalAmount || 0);
        const paid = parseFloat(row.PaidAmount || 0);
        const balance = parseFloat(row.BalanceAmount || 0);

        let feeCol = `<div><b>₹${formatNumber(total)}</b></div>`;
        if (balance > 0) {
            feeCol += `<div style="font-size: 11.5px; color: #ef4444; font-weight: 700;">₹${formatNumber(balance)} Udhaar</div>`;
        } else {
            feeCol += `<div style="font-size: 11.5px; color: #10b981; font-weight: 600;">✓ Poora Jama</div>`;
        }

        let statusBadge = '';
        if (row.Status === 'Approved') {
            statusBadge = `<span class="badge" style="background: rgba(16, 185, 129, 0.15); color: #059669; font-weight: 700;">✅ Approved</span>`;
        } else if (row.Status === 'In-Process') {
            statusBadge = `<span class="badge" style="background: rgba(245, 158, 11, 0.15); color: #d97706; font-weight: 700;">⚙️ In-Process</span>`;
        } else if (row.Status === 'Rejected') {
            statusBadge = `<span class="badge" style="background: rgba(239, 68, 68, 0.15); color: #dc2626; font-weight: 700;">❌ Rejected</span>`;
        } else {
            statusBadge = `<span class="badge" style="background: rgba(8, 145, 178, 0.15); color: #0891b2; font-weight: 700;">⏳ Generated</span>`;
        }

        const receiptBtn = row.ReceiptPath ? `
            <a href="${escapeHtml(row.ReceiptPath)}" target="_blank" class="btn-ghost btn-sm" title="Raseed dekhein" style="padding: 4px 7px;">
                <i data-lucide="file-text" style="width: 14px; height: 14px; color: #0891b2;"></i>
            </a>
        ` : '';

        html += `
            <tr>
                <td style="font-weight: 700; font-family: monospace; color: #0891b2;">${escapeHtml(snCode)}</td>
                <td style="font-size: 12.5px;">${dateStr}</td>
                <td>
                    <div style="font-weight: 700; font-size: 13.5px;">${custName}</div>
                    ${phone}
                    ${aadhaar}
                    ${renderStaffActorBadge(row) ? `<div style="margin-top:3px;">${renderStaffActorBadge(row)}</div>` : ''}
                </td>
                <td>${sid}</td>
                <td><span style="font-size: 12.5px; font-weight: 600;">${uType}</span></td>
                <td>${feeCol}</td>
                <td><span style="font-size: 12px; font-weight: 600; color: var(--text-muted);">${escapeHtml(row.PaymentMode || 'Cash')}</span></td>
                <td>${statusBadge}</td>
                <td style="text-align: right; white-space: nowrap;">
                    ${receiptBtn}
                    <button class="btn-ghost btn-sm" onclick="openEditUCLModal(${row.UCLID})" title="Edit Karein" style="padding: 4px 7px; color: #0891b2;">
                        <i data-lucide="pencil" style="width: 14px; height: 14px;"></i>
                    </button>
                    <button class="btn-ghost btn-sm" onclick="printUCLSlip(${row.UCLID})" title="Parchi Print Karein" style="padding: 4px 7px; color: #059669;">
                        <i data-lucide="printer" style="width: 14px; height: 14px;"></i>
                    </button>
                    <button class="btn-ghost btn-sm" onclick="deleteUCLUpdate(${row.UCLID})" title="Delete Karein" style="padding: 4px 7px; color: #ef4444;">
                        <i data-lucide="trash-2" style="width: 14px; height: 14px;"></i>
                    </button>
                </td>
            </tr>
        `;
    });

    tbody.innerHTML = html;
}

function renderUCLPagination(total, page, limit) {
    const el = document.getElementById('uclPagination');
    if (!el) return;
    const totalPages = Math.ceil(total / limit) || 1;
    el.innerHTML = `
        <div style="font-size: 13px; color: var(--text-muted);">
            Kul <b>${total}</b> UCL updates (Page <b>${page}</b> of <b>${totalPages}</b>)
        </div>
        <div style="display: flex; gap: 6px;">
            <button class="btn-ghost btn-sm" ${page <= 1 ? 'disabled' : ''} onclick="loadUCLPage(${page - 1})">
                ◀ Pichla
            </button>
            <button class="btn-ghost btn-sm" ${page >= totalPages ? 'disabled' : ''} onclick="loadUCLPage(${page + 1})">
                Agla ▶
            </button>
        </div>
    `;
}

function filterUCLStatus(status, btn) {
    currentUCLStatus = status;
    const filterSel = document.getElementById('uclStatusFilter');
    if (filterSel) filterSel.value = status;

    document.querySelectorAll('#uclStatsGrid .csc-stat-card').forEach(c => c.classList.remove('active-card'));
    if (btn) btn.classList.add('active-card');

    loadUCLPage(1);
}
window.filterUCLStatus = filterUCLStatus;

function debounceUCLSearch() {
    clearTimeout(uclSearchTimer);
    uclSearchTimer = setTimeout(() => {
        loadUCLPage(1);
    }, 300);
}
window.debounceUCLSearch = debounceUCLSearch;

// --------------------------------------------------------------------------
// UCL Modal & Auto Customer Logic
// --------------------------------------------------------------------------
async function openNewUCLModal() {
    const form = document.getElementById('uclForm');
    if (form) form.reset();

    const editIdEl = document.getElementById('uclEditId');
    if (editIdEl) editIdEl.value = '';
    const titleEl = document.getElementById('uclModalTitle');
    if (titleEl) titleEl.textContent = 'Naya UCL Update (आधार संशोधन एंट्री)';
    const chip = document.getElementById('uclAadhaarChip');
    if (chip) chip.innerHTML = '';
    const phoneChip = document.getElementById('uclPhoneChip');
    if (phoneChip) phoneChip.innerHTML = '';
    const phoneInp = document.getElementById('uclCustPhone');
    if (phoneInp) {
        phoneInp._skipFamilyLink = false;
        phoneInp._matchedByAadhaar = null;
    }
    const aadhaarInp = document.getElementById('uclCustAadhaar');
    if (aadhaarInp) {
        aadhaarInp._matchedCustId = null;
    }
    const pacEl = document.getElementById('uclPACSelect');
    if (pacEl) pacEl.value = '';

    clearUCLReceiptUpload();
    setupUCLModalListeners();

    // Populate customer dropdown from allCustomersData
    const custSel = document.getElementById('uclCustomerSelect');
    if (custSel) {
        let optHtml = '<option value="">-- Direct Naya / Walk-in Customer --</option>';
        if (Array.isArray(allCustomersData)) {
            allCustomersData.forEach(c => {
                const p = c.Phone ? ` (${c.Phone})` : '';
                optHtml += `<option value="${c.CustomerID}" data-name="${escapeHtml(c.CustomerName)}" data-phone="${c.Phone || ''}" data-aadhaar="${c.AadhaarNumber || ''}">
                    ${escapeHtml(c.CustomerName)}${p}
                </option>`;
            });
        }
        custSel.innerHTML = optHtml;
    }

    // Populate active accounts
    const accSel = document.getElementById('uclAccountSelect');
    if (accSel) {
        let accHtml = '';
        if (Array.isArray(allAccounts)) {
            allAccounts.filter(a => a.IsActive).forEach(a => {
                accHtml += `<option value="${a.AccountID}">${escapeHtml(a.AccountName)} (Bal: ₹${formatNumber(a.CurrentBalance || 0)})</option>`;
            });
        }
        accSel.innerHTML = accHtml;
    }

    // Default fee values
    document.getElementById('uclFee').value = 50;
    document.getElementById('uclOpFee').value = 0;
    document.getElementById('uclTotalAmt').value = 50;
    document.getElementById('uclPaidAmt').value = 50;
    calculateUCLFees();

    openModal('uclModal');
    if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
}
window._realOpenNewUCLModal = openNewUCLModal;
window.openNewUCLModal = openNewUCLModal;
if (window._queuedOpenUCLModal) {
    window._queuedOpenUCLModal = false;
    openNewUCLModal();
}

async function openEditUCLModal(id) {
    try {
        const res = await fetch(`${API}/ucl/${id}`);
        const json = await res.json();
        if (!json.success || !json.data) {
            alert('UCL record nahi mila: ' + (json.error || ''));
            return;
        }
        const row = json.data;
        await openNewUCLModal();

        const editInput = document.getElementById('uclEditId');
        if (editInput) editInput.value = row.UCLID;

        const titleEl = document.getElementById('uclModalTitle');
        if (titleEl) titleEl.textContent = `UCL Update Badlein (${row.SerialNo || 'UCL-' + row.UCLID})`;

        const nameInput = document.getElementById('uclCustName');
        if (nameInput) nameInput.value = row.CustomerName || '';

        const phoneInput = document.getElementById('uclCustPhone');
        if (phoneInput) phoneInput.value = row.CustomerPhone || '';

        const aadhaarInput = document.getElementById('uclCustAadhaar');
        if (aadhaarInput) {
            aadhaarInput.value = row.AadhaarMasked || row.AadhaarLast4 || '';
            handleUCLAadhaarInput(aadhaarInput);
        }

        const sidInput = document.getElementById('uclSID');
        if (sidInput) sidInput.value = row.SID || '';

        const typeSelect = document.getElementById('uclUpdateType');
        if (typeSelect) typeSelect.value = row.UpdateType || 'Demographics (Name)';

        const bioSelect = document.getElementById('uclBiometrics');
        if (bioSelect) bioSelect.value = row.BiometricsUpdate || 'No';

        const feeInput = document.getElementById('uclFee');
        if (feeInput) feeInput.value = row.TotalFee ?? 50;

        const opFeeInput = document.getElementById('uclOpFee');
        if (opFeeInput) opFeeInput.value = row.OperatorFee ?? 0;

        const paidInput = document.getElementById('uclPaidAmt');
        if (paidInput) paidInput.value = row.PaidAmount ?? 50;

        const payModeSelect = document.getElementById('uclPayMode');
        if (payModeSelect) payModeSelect.value = row.PaymentMode || 'Cash';

        const statusSelect = document.getElementById('uclStatus');
        if (statusSelect) statusSelect.value = row.Status || 'Generated';

        const notesInput = document.getElementById('uclNotes');
        if (notesInput) notesInput.value = row.Notes || '';

        if (row.CustomerID) {
            const custSelect = document.getElementById('uclCustomerSelect');
            if (custSelect) custSelect.value = row.CustomerID;
        }

        if (row.ReceiptPath) {
            document.getElementById('uclReceiptFilePath').value = row.ReceiptPath;
            document.getElementById('uclReceiptDocId').value = row.ReceiptDocumentID || '';
            const successBox = document.getElementById('uclScanSuccess');
            const idleBox = document.getElementById('uclScanIdle');
            if (successBox && idleBox) {
                idleBox.style.display = 'none';
                successBox.style.display = 'block';
                const thumb = document.getElementById('uclReceiptThumb');
                if (thumb) {
                    thumb.src = row.ReceiptPath;
                    thumb.style.display = 'block';
                }
                const viewBtn = document.getElementById('uclReceiptViewBtn');
                if (viewBtn) viewBtn.href = row.ReceiptPath;
                const infoText = document.getElementById('uclReceiptInfoText');
                if (infoText) infoText.textContent = `Attached Raseed (${row.SerialNo || 'UCL-' + row.UCLID})`;
            }
        }

        calculateUCLFees();
        if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
    } catch (err) {
        alert('Error: ' + err.message);
    }
}
window.openEditUCLModal = openEditUCLModal;

function onUCLCustomerSelectChange() {
    const sel = document.getElementById('uclCustomerSelect');
    if (!sel || !sel.value) return;

    const opt = sel.options[sel.selectedIndex];
    if (!opt) return;

    const name = opt.getAttribute('data-name') || '';
    const phone = opt.getAttribute('data-phone') || '';
    const aadhaar = opt.getAttribute('data-aadhaar') || '';

    if (name) document.getElementById('uclCustName').value = name;
    if (phone) document.getElementById('uclCustPhone').value = phone;
    if (aadhaar) {
        const cleanAadhaar = aadhaar.replace(/\D/g, '');
        document.getElementById('uclCustAadhaar').value = cleanAadhaar.length >= 4 ? cleanAadhaar.slice(-4) : cleanAadhaar;
    }
}
window.onUCLCustomerSelectChange = onUCLCustomerSelectChange;

function clearUCLReceiptUpload() {
    const fileInp = document.getElementById('uclFileInput');
    if (fileInp) fileInp.value = '';
    const docIdInp = document.getElementById('uclReceiptDocId');
    if (docIdInp) docIdInp.value = '';
    const filePathInp = document.getElementById('uclReceiptFilePath');
    if (filePathInp) filePathInp.value = '';
    const idleBox = document.getElementById('uclScanIdle');
    if (idleBox) idleBox.style.display = 'block';
    const loadBox = document.getElementById('uclScanLoading');
    if (loadBox) loadBox.style.display = 'none';
    const successBox = document.getElementById('uclScanSuccess');
    if (successBox) successBox.style.display = 'none';
    const thumb = document.getElementById('uclReceiptThumb');
    if (thumb) {
        thumb.src = '';
        thumb.style.display = 'none';
    }
}
window.clearUCLReceiptUpload = clearUCLReceiptUpload;

async function pasteUCLReceiptFromClipboard() {
    try {
        if (!navigator.clipboard || !navigator.clipboard.read) {
            if (typeof showToast === 'function') showToast('Clipboard access nahi mila. Kripya modal me click karke Ctrl+V dabayein.', 'info');
            return;
        }
        const items = await navigator.clipboard.read();
        for (const item of items) {
            for (const type of item.types) {
                if (type.startsWith('image/')) {
                    const blob = await item.getType(type);
                    const file = new File([blob], `ucl_pasted_receipt_${Date.now()}.png`, { type: 'image/png' });
                    uploadAndScanUCLReceipt(file);
                    return;
                }
            }
        }
        if (typeof showToast === 'function') {
            showToast('Clipboard me koi raseed image nahi mili. Screenshot lekar Paste karein ya Ctrl+V dabayein.', 'warning');
        }
    } catch (e) {
        console.warn('UCL Clipboard read error:', e.message);
        if (typeof showToast === 'function') {
            showToast('Kripya modal me click karke keyboard se Ctrl+V dabayein', 'info');
        }
    }
}
window.pasteUCLReceiptFromClipboard = pasteUCLReceiptFromClipboard;

async function uploadAndScanUCLReceipt(file) {
    if (!file) return;

    const idleBox = document.getElementById('uclScanIdle');
    const loadBox = document.getElementById('uclScanLoading');
    const successBox = document.getElementById('uclScanSuccess');

    if (idleBox) idleBox.style.display = 'none';
    if (loadBox) loadBox.style.display = 'block';
    if (successBox) successBox.style.display = 'none';

    const formData = new FormData();
    formData.append('receipt', file);

    try {
        const res = await fetch(`${API}/ucl/scan-receipt`, {
            method: 'POST',
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(false) : {},
            body: formData
        });
        const json = await res.json();

        if (json.success && json.parsed) {
            const p = json.parsed;
            if (loadBox) loadBox.style.display = 'none';
            if (successBox) successBox.style.display = 'block';

            if (json.document) {
                document.getElementById('uclReceiptDocId').value = json.document.documentId || '';
                document.getElementById('uclReceiptFilePath').value = json.document.filePath || '';

                const thumb = document.getElementById('uclReceiptThumb');
                if (thumb) {
                    if (file.type && file.type.startsWith('image/')) {
                        thumb.src = URL.createObjectURL(file);
                        thumb.style.display = 'block';
                    } else if (json.document.filePath) {
                        thumb.src = json.document.filePath;
                        thumb.style.display = 'block';
                    }
                }

                const viewBtn = document.getElementById('uclReceiptViewBtn');
                if (viewBtn && json.document.filePath) {
                    viewBtn.href = json.document.filePath;
                }

                const infoText = document.getElementById('uclReceiptInfoText');
                if (infoText) {
                    const sz = (file.size / 1024).toFixed(1);
                    infoText.textContent = `${json.document.originalName || file.name} (${sz} KB) • Documents me save ho gaya`;
                }
            }

            // Auto-fill fields from scanned receipt
            if (p.customerName) {
                const nameInp = document.getElementById('uclCustName');
                if (nameInp) nameInp.value = p.customerName;
            }
            if (p.customerPhone) {
                const phoneInp = document.getElementById('uclCustPhone');
                if (phoneInp) {
                    phoneInp.value = p.customerPhone;
                    handleUCLPhoneInput(phoneInp);
                }
            }
            if (p.aadhaarLast4) {
                const aadhaarInp = document.getElementById('uclCustAadhaar');
                if (aadhaarInp) {
                    aadhaarInp.value = p.aadhaarLast4;
                    handleUCLAadhaarInput(aadhaarInp);
                }
            }
            if (p.sid) {
                const sidInp = document.getElementById('uclSID');
                if (sidInp) sidInp.value = p.sid;
            }
            if (p.biometrics) {
                const bioInp = document.getElementById('uclBiometrics');
                if (bioInp) bioInp.value = p.biometrics;
            }
            if (p.updateType) {
                const typeSelect = document.getElementById('uclUpdateType');
                if (typeSelect) {
                    for (let i = 0; i < typeSelect.options.length; i++) {
                        if (typeSelect.options[i].value.toLowerCase().includes(p.updateType.toLowerCase()) ||
                            p.updateType.toLowerCase().includes(typeSelect.options[i].value.toLowerCase())) {
                            typeSelect.selectedIndex = i;
                            break;
                        }
                    }
                }
            }

            if (typeof showToast === 'function') {
                showToast(`✅ UIDAI Raseed Scan Ho Gayi! Resident: ${p.customerName || 'Customer'} auto-fill ho chuka hai.`, 'success');
            }
        } else {
            throw new Error(json.error || 'OCR scan me data extract nahi ho saka');
        }
    } catch (err) {
        if (loadBox) loadBox.style.display = 'none';
        if (idleBox) idleBox.style.display = 'block';
        if (typeof showToast === 'function') {
            showToast('⚠️ ' + err.message, 'warning');
        } else {
            alert(err.message);
        }
    } finally {
        if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
    }
}
window.uploadAndScanUCLReceipt = uploadAndScanUCLReceipt;

function handleUCLReceiptUpload(e) {
    const file = e.target.files?.[0];
    if (file) uploadAndScanUCLReceipt(file);
}
window.handleUCLReceiptUpload = handleUCLReceiptUpload;

function setupUCLModalListeners() {
    const modal = document.getElementById('uclModal');
    const dropzone = document.getElementById('uclDropzone');

    if (dropzone && !dropzone._listenersAttached) {
        dropzone._listenersAttached = true;
        ['dragenter', 'dragover'].forEach(eventName => {
            dropzone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.style.borderColor = '#0e7490';
                dropzone.style.background = 'rgba(6, 182, 212, 0.15)';
            });
        });
        ['dragleave', 'drop'].forEach(eventName => {
            dropzone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.style.borderColor = '#0891b2';
                dropzone.style.background = 'rgba(6, 182, 212, 0.05)';
            });
        });
        dropzone.addEventListener('drop', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const files = e.dataTransfer?.files;
            if (files && files.length > 0) {
                uploadAndScanUCLReceipt(files[0]);
            }
        });
    }

    if (modal && !modal._listenersAttached) {
        modal._listenersAttached = true;
        modal.addEventListener('paste', (e) => {
            const items = (e.clipboardData || window.clipboardData)?.items;
            if (items) {
                for (let i = 0; i < items.length; i++) {
                    if (items[i].type && items[i].type.startsWith('image/')) {
                        const blob = items[i].getAsFile();
                        if (blob) {
                            const file = new File([blob], `ucl_pasted_receipt_${Date.now()}.png`, { type: blob.type || 'image/png' });
                            uploadAndScanUCLReceipt(file);
                            e.preventDefault();
                            break;
                        }
                    }
                }
            }
        });
    }
}
window.setupUCLModalListeners = setupUCLModalListeners;

function calculateUCLFees() {
    const fee = parseFloat(document.getElementById('uclFee')?.value) || 0;
    const opFee = parseFloat(document.getElementById('uclOpFee')?.value) || 0;
    const total = parseFloat((fee + opFee).toFixed(2));
    document.getElementById('uclTotalAmt').value = total;

    const paidInput = document.getElementById('uclPaidAmt');
    const paid = Math.max(0, parseFloat(paidInput?.value) || 0);
    const due = Math.max(0, parseFloat((total - paid).toFixed(2)));

    const badge = document.getElementById('uclDueStatusBadge');
    const alertBox = document.getElementById('uclKhataAlert');
    const dueTxt = document.getElementById('uclKhataDueText');

    if (due > 0) {
        if (badge) {
            badge.style.background = 'rgba(239, 68, 68, 0.15)';
            badge.style.color = '#ef4444';
            badge.textContent = `🔴 ₹${formatNumber(due)} Udhaar`;
        }
        if (alertBox) alertBox.style.display = 'block';
        if (dueTxt) dueTxt.textContent = formatNumber(due);
    } else {
        if (badge) {
            badge.style.background = 'rgba(16, 185, 129, 0.15)';
            badge.style.color = '#059669';
            badge.textContent = '🟢 Poora Jama (Paid)';
        }
        if (alertBox) alertBox.style.display = 'none';
    }
}
window.calculateUCLFees = calculateUCLFees;

function onUCLPayModeChange() {
    const mode = document.getElementById('uclPayMode')?.value;
    const accGroup = document.getElementById('uclAccountGroup');
    if (accGroup) {
        accGroup.style.display = mode === 'Online' || mode === 'Split' ? 'block' : 'none';
    }
    if (mode === 'Khata') {
        document.getElementById('uclPaidAmt').value = 0;
    } else if (mode === 'Cash' || mode === 'Online') {
        const rawTotal = document.getElementById('uclTotalAmt')?.value;
        const total = (rawTotal !== undefined && rawTotal !== '' && !isNaN(parseFloat(rawTotal))) ? parseFloat(rawTotal) : 50;
        document.getElementById('uclPaidAmt').value = total;
    }
    calculateUCLFees();
}
window.onUCLPayModeChange = onUCLPayModeChange;

async function handleUCLFormSubmit(e) {
    if (e && e.preventDefault) e.preventDefault();
    await saveUCLUpdate(false);
}
window.handleUCLFormSubmit = handleUCLFormSubmit;

async function saveUCLUpdate(printSlip = false) {
    const custName = document.getElementById('uclCustName')?.value?.trim();
    if (!custName) {
        alert('Kripya Resident / Grahak ka naam enter karein');
        return;
    }

    const editId = document.getElementById('uclEditId')?.value;
    const url = editId ? `${API}/ucl/${editId}` : `${API}/ucl`;
    const method = editId ? 'PUT' : 'POST';

    const phoneInp = document.getElementById('uclCustPhone');
    // Aadhaar field me full 12-digit ya spaced value ho sakti hai. DB me sirf
    // last-4 digits jate hain (UCLUpdates.AadhaarLast4 varchar(10)).
    const aadhaarRaw = document.getElementById('uclCustAadhaar')?.value?.trim() || '';
    const aadhaarDigits = aadhaarRaw.replace(/\D/g, '');
    const aadhaarLast4 = aadhaarDigits
        ? (aadhaarDigits.length >= 4 ? aadhaarDigits.slice(-4) : aadhaarDigits)
        : null;
    const payload = {
        customerId: document.getElementById('uclCustomerSelect')?.value || null,
        customerName: custName,
        customerPhone: phoneInp?.value?.trim() || null,
        skipFamilyLink: phoneInp?._skipFamilyLink === true,
        aadhaarLast4: aadhaarLast4,
        sid: document.getElementById('uclSID')?.value?.trim() || null,
        updateType: document.getElementById('uclUpdateType')?.value || 'Demographics Update',
        pacCode: document.getElementById('uclPACSelect')?.value || null,
        biometricsUpdate: document.getElementById('uclBiometrics')?.value || 'No',
        totalFee: (() => {
            const v = document.getElementById('uclFee')?.value;
            return (v !== undefined && v !== '' && !isNaN(parseFloat(v))) ? Math.max(0, parseFloat(v)) : 50;
        })(),
        operatorFee: Math.max(0, parseFloat(document.getElementById('uclOpFee')?.value) || 0),
        paidAmount: Math.max(0, parseFloat(document.getElementById('uclPaidAmt')?.value) || 0),
        paymentMode: document.getElementById('uclPayMode')?.value || 'Cash',
        accountId: document.getElementById('uclAccountSelect')?.value || null,
        status: document.getElementById('uclStatus')?.value || 'Generated',
        receiptDocumentId: document.getElementById('uclReceiptDocId')?.value || null,
        receiptPath: document.getElementById('uclReceiptFilePath')?.value || null,
        notes: document.getElementById('uclNotes')?.value || null
    };

    try {
        const res = await fetch(url, {
            method,
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(true) : { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const json = await res.json();
        if (json.success) {
            if (typeof showToast === 'function') {
                showToast(`✅ ${json.message || 'UCL Update darz ho gaya!'}`, 'success');
            }
            closeModal('uclModal');
            loadUCLPage(currentUCLPage || 1);
            if (typeof updateSidebarBadges === 'function') updateSidebarBadges();

            const finalUclId = editId || json.data?.uclId;
            if (printSlip && finalUclId) {
                printUCLSlip(finalUclId);
            }
        } else {
            alert('❌ ' + (json.error || 'Save nahi ho saka'));
        }
    } catch (err) {
        alert('❌ Error: ' + err.message);
    }
}
window.saveUCLUpdate = saveUCLUpdate;

async function deleteUCLUpdate(id) {
    if (!confirm('Kya aap sach me is UCL record ko hatana chahte hain?')) return;
    try {
        const res = await fetch(`${API}/ucl/${id}`, {
            method: 'DELETE',
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(true) : { 'Content-Type': 'application/json' }
        });
        const json = await res.json();
        if (json.success) {
            if (typeof showToast === 'function') showToast('🗑️ UCL record hata diya gaya', 'info');
            loadUCLPage(currentUCLPage);
            if (typeof updateSidebarBadges === 'function') updateSidebarBadges();
        } else {
            alert(json.error || 'Hata nahi sake');
        }
    } catch (err) {
        alert(err.message);
    }
}
window.deleteUCLUpdate = deleteUCLUpdate;

async function printUCLSlip(id) {
    try {
        const res = await fetch(`${API}/ucl/${id}`);
        const json = await res.json();
        if (!json.success || !json.data) return;

        const row = json.data;
        const printContent = document.getElementById('uclSlipPrintContent');
        if (!printContent) return;

        const b = getShopBranding('CSC AADHAAR SEVA KENDRA', 'AADHAAR UCL UPDATE ACKNOWLEDGEMENT');

        printContent.innerHTML = `
            <div id="uclPrintSlipInner" style="font-family: monospace, sans-serif; background: #fff; color: #000; padding: 18px; border: 1.5px solid #000; border-radius: 8px;">
                <div style="text-align: center; border-bottom: 2px dashed #000; padding-bottom: 10px; margin-bottom: 12px;">
                    <div style="font-size: 17px; font-weight: 800; text-transform: uppercase;">${escapeHtml(b.name)}</div>
                    ${b.subtitle ? `<div style="font-size: 11px; font-weight: 600; margin-top: 2px;">${escapeHtml(b.subtitle)}</div>` : ''}
                    ${b.contact ? `<div style="font-size: 10.5px; margin-top: 2px;">${escapeHtml(b.contact)}</div>` : ''}
                    <div style="font-size: 13px; font-weight: 700; margin-top: 4px;">AADHAAR UCL UPDATE ACKNOWLEDGEMENT</div>
                    <div style="font-size: 11px; margin-top: 2px;">पावती रसीद / ग्राहक पर्ची</div>
                </div>

                <table style="width: 100%; font-size: 13px; line-height: 1.6; border-collapse: collapse;">
                    <tr><td style="width: 40%; font-weight: 700;">Serial No:</td><td style="font-weight: 800;">${escapeHtml(row.SerialNo || 'UCL-' + row.UCLID)}</td></tr>
                    <tr><td style="font-weight: 700;">Date & Time:</td><td>${formatDate(row.UpdateDate)}</td></tr>
                    <tr><td style="font-weight: 700;">Resident Name:</td><td style="font-weight: 800; font-size: 14px;">${escapeHtml(row.CustomerName)}</td></tr>
                    <tr><td style="font-weight: 700;">Mobile:</td><td>${escapeHtml(row.CustomerPhone || '-')}</td></tr>
                    <tr><td style="font-weight: 700;">Aadhaar (Last 4):</td><td style="font-family: monospace; font-weight: 700;">${row.AadhaarLast4 ? 'XXXX-XXXX-' + escapeHtml(row.AadhaarLast4) : '-'}</td></tr>
                    <tr><td style="font-weight: 700;">SID / URN:</td><td style="font-family: monospace; font-size: 12px; font-weight: 700; word-break: break-all;">${escapeHtml(row.SID || '-')}</td></tr>
                    <tr><td style="font-weight: 700;">Update Type:</td><td style="font-weight: 700;">${escapeHtml(row.UpdateType || 'Demographics')}</td></tr>
                    ${row.PACCode ? `<tr><td style="font-weight: 700;">PAC Code:</td><td>${escapeHtml(row.PACCode)}</td></tr>` : ''}
                </table>

                <div style="border-top: 1.5px dashed #000; margin: 12px 0 8px; padding-top: 8px;">
                    <div style="display: flex; justify-content: space-between; font-size: 14px; font-weight: 800;">
                        <span>KUL SHULK (TOTAL FEE):</span>
                        <span>₹${formatNumber(row.TotalAmount || 0)}</span>
                    </div>
                    <div style="display: flex; justify-content: space-between; font-size: 13px; font-weight: 700; color: #000; margin-top: 4px;">
                        <span>JAMA RASHI (PAID):</span>
                        <span>₹${formatNumber(row.PaidAmount || 0)} (${escapeHtml(row.PaymentMode || 'Cash')})</span>
                    </div>
                    ${row.BalanceAmount > 0 ? `
                        <div style="display: flex; justify-content: space-between; font-size: 13px; font-weight: 800; color: #ef4444; margin-top: 4px;">
                            <span>BAQI UDHAAR (DUE):</span>
                            <span>₹${formatNumber(row.BalanceAmount)}</span>
                        </div>
                    ` : ''}
                </div>

                <div style="text-align: center; font-size: 11px; margin-top: 14px; border-top: 1px dotted #666; padding-top: 6px;">
                    Aapka Aadhaar update UIDAI dwara 24 se 72 ghante me verify kiya jata hai.<br>
                    Status check karne ke liye: <b>myaadhaar.uidai.gov.in</b> par URN/SID darz karein.<br>
                    *** Dhanyawad / Visit Again ***
                </div>
            </div>
        `;

        openModal('uclSlipModal');
        if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
    } catch (e) {
        alert('Slip open nahi ho saki: ' + e.message);
    }
}
window.printUCLSlip = printUCLSlip;

function printUCLSlipElement() {
    const slipInner = document.getElementById('uclPrintSlipInner');
    if (!slipInner) {
        window.print();
        return;
    }
    const printWin = window.open('', '_blank', 'width=450,height=650');
    if (printWin) {
        printWin.document.write(`
            <html>
                <head>
                    <title>Aadhaar UCL Update Parchi</title>
                    <style>
                        body { margin: 0; padding: 10px; font-family: monospace, sans-serif; }
                        @media print { body { padding: 0; } }
                    </style>
                </head>
                <body>
                    ${slipInner.outerHTML}
                    <script>
                        window.onload = function() { window.print(); window.close(); };
                    </script>
                </body>
            </html>
        `);
        printWin.document.close();
    } else {
        window.print();
    }
}
window.printUCLSlipElement = printUCLSlipElement;

// --------------------------------------------------------------------------
// PAC Code Management Logic
// --------------------------------------------------------------------------
async function loadPACPage() {
    const host = document.getElementById('pacUniverseHost');
    if (host && window.TollsApp && typeof window.TollsApp.mountPacInto === 'function') {
        await window.TollsApp.mountPacInto(host);
        allPACEntries = window.TollsApp.getPacData();
        if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
        return;
    }
    const tbody = document.getElementById('pacTableBody');
    if (tbody && (!allPACEntries || allPACEntries.length === 0)) {
        if (typeof renderTableSkeleton === 'function') renderTableSkeleton(tbody, 8, 4);
    }

    const searchVal = document.getElementById('pacSearchInput')?.value?.trim() || '';
    const statusVal = document.getElementById('pacStatusFilter')?.value || currentPACStatus || 'all';
    const startDateVal = document.getElementById('pacStartDate')?.value || '';
    const endDateVal = document.getElementById('pacEndDate')?.value || '';

    try {
        const queryParams = new URLSearchParams({
            status: statusVal,
            search: searchVal,
            startDate: startDateVal,
            endDate: endDateVal,
            _t: Date.now()
        });

        const res = await fetch(`${API}/pac?${queryParams.toString()}`);
        const json = await res.json();
        if (json.success) {
            allPACEntries = json.data || [];

            const stats = json.stats || {};
            const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
            setTxt('pacKpiAvailable', stats.available ?? 0);
            setTxt('pacKpiTotal', stats.total ?? 0);
            setTxt('pacKpiUsed', stats.used ?? 0);
            setTxt('pacKpiWallet', `₹${formatNumber(stats.walletSpent || 0)}`);
            setTxt('pacRepTodayGen', stats.todayGenerated ?? 0);
            setTxt('pacRepTodayUsed', stats.todayUsed ?? 0);
            setTxt('pacRepMonthGen', stats.monthGenerated ?? 0);
            setTxt('pacRepMonthUsed', stats.monthUsed ?? 0);
            setTxt('pacRepTotalWallet', `₹${formatNumber(stats.totalWalletDeducted || 0)}`);
            setTxt('pacRepFilteredCount', `${allPACEntries.length} record(s)`);

            renderPACTable(allPACEntries);
        }
    } catch (err) {
        console.error('[PAC Fetch Error]:', err.message);
    } finally {
        if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
    }
}
window.loadPACPage = loadPACPage;

function renderPACTable(rows) {
    const tbody = document.getElementById('pacTableBody');
    if (!tbody) return;

    if (!rows || rows.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="5" style="text-align: center; padding: 40px; color: var(--text-muted);">
                    <div style="font-size: 28px; margin-bottom: 6px;">🔑</div>
                    <div style="font-weight: 700; margin-bottom: 4px;">Koi PAC Code Nahi Mila</div>
                    <div style="font-size: 13px; margin-bottom: 12px;">Digital Seva portal se generate hua PAC code add karein.</div>
                    <button class="btn-primary btn-sm" onclick="openNewPACModal()">
                        <i data-lucide="plus-circle" style="width: 14px; height: 14px;"></i> + Naya PAC Code
                    </button>
                </td>
            </tr>
        `;
        return;
    }

    let html = '';
    rows.forEach(row => {
        const dateStr = row.GenerationDate ? formatDate(row.GenerationDate) : '-';
        const expiryStr = row.ExpiryDate ? formatDate(row.ExpiryDate) : '<span style="color: var(--text-muted);">-</span>';

        let statusBadge = '';
        if (row.Status === 'Available') {
            statusBadge = `<span class="badge" style="background: rgba(16, 185, 129, 0.15); color: #059669; font-weight: 700;">🟢 Available</span>`;
        } else if (row.Status === 'Used') {
            statusBadge = `<span class="badge" style="background: rgba(139, 92, 246, 0.15); color: #7c3aed; font-weight: 700;">🔵 Used</span>`;
        } else {
            statusBadge = `<span class="badge" style="background: rgba(239, 68, 68, 0.15); color: #ef4444; font-weight: 700;">🔴 Expired</span>`;
        }

        const usedFor = row.UsedForCustomerName ? `
            <div><b>${escapeHtml(row.UsedForCustomerName)}</b></div>
            ${row.UsedForSID ? `<div style="font-size: 11px; font-family: monospace; color: var(--text-muted);">${escapeHtml(row.UsedForSID)}</div>` : ''}
            ${renderStaffActorBadge(row) ? `<div style="margin-top:3px;">${renderStaffActorBadge(row)}</div>` : ''}
        ` : `<span style="color: var(--text-muted); font-size: 12px;">Stock me uplabdh</span>${renderStaffActorBadge(row) ? `<div style="margin-top:3px;">${renderStaffActorBadge(row)}</div>` : ''}`;

        html += `
            <tr>
                <td style="font-weight: 800; font-family: monospace; color: #7c3aed; font-size: 14px;">${escapeHtml(row.PACCode)}</td>
                <td style="font-weight: 700;">₹${formatNumber(row.WalletDeduction || 50)}</td>
                <td style="font-size: 12px;">${dateStr}</td>
                <td>${statusBadge}</td>
                <td style="text-align: right; white-space: nowrap;">
                    <button class="btn-ghost btn-sm" onclick="copyPACCode('${escapeHtml(row.PACCode)}')" title="Copy PAC Code" style="color: #2563eb; padding: 4px 7px;">
                        <i data-lucide="copy" style="width: 14px; height: 14px;"></i>
                    </button>
                    ${row.Status === 'Available' ? `
                    <button class="btn-ghost btn-sm" onclick="togglePACStatus(${row.PACID}, 'Used')" title="Used Mark Karein" style="color: #059669; padding: 4px 7px;">
                        <i data-lucide="check-circle" style="width: 14px; height: 14px;"></i>
                    </button>` : `
                    <button class="btn-ghost btn-sm" onclick="togglePACStatus(${row.PACID}, 'Available')" title="Available Restore Karein" style="color: #d97706; padding: 4px 7px;">
                        <i data-lucide="rotate-ccw" style="width: 14px; height: 14px;"></i>
                    </button>`}
                    <button class="btn-ghost btn-sm" onclick="deletePACCode(${row.PACID})" title="Delete Karein" style="color: #ef4444; padding: 4px 7px;">
                        <i data-lucide="trash-2" style="width: 14px; height: 14px;"></i>
                    </button>
                </td>
            </tr>
        `;
    });

    tbody.innerHTML = html;
}

function filterPACStatus(status, btn) {
    currentPACStatus = status;
    const sel = document.getElementById('pacStatusFilter');
    if (sel) sel.value = status;

    document.querySelectorAll('#pacStatsGrid .csc-stat-card').forEach(c => c.classList.remove('active-card'));
    if (btn) btn.classList.add('active-card');

    loadPACPage();
}
window.filterPACStatus = filterPACStatus;

function debouncePACSearch() {
    clearTimeout(pacSearchTimer);
    pacSearchTimer = setTimeout(() => {
        loadPACPage();
    }, 300);
}
window.debouncePACSearch = debouncePACSearch;

function openNewPACModal() {
    const form = document.getElementById('pacForm');
    if (form) form.reset();
    document.getElementById('pacWalletInput').value = 50;
    openModal('pacModal');
    if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
}
window._realOpenNewPACModal = openNewPACModal;
window.openNewPACModal = openNewPACModal;
if (window._queuedOpenPACModal) {
    window._queuedOpenPACModal = false;
    openNewPACModal();
}

async function handlePACFormSubmit(e) {
    if (e && e.preventDefault) e.preventDefault();
    const pacCode = document.getElementById('pacCodeInput')?.value?.trim();
    if (!pacCode) {
        alert('PAC Code enter karein');
        return;
    }

    const payload = {
        pacCode,
        operatorId: document.getElementById('pacOperatorInput')?.value?.trim() || null,
        walletDeduction: parseFloat(document.getElementById('pacWalletInput')?.value) || 50,
        expiryDate: document.getElementById('pacExpiryInput')?.value || null,
        notes: document.getElementById('pacNotesInput')?.value?.trim() || null
    };

    try {
        const res = await fetch(`${API}/pac`, {
            method: 'POST',
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(true) : { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const json = await res.json();
        if (json.success) {
            if (typeof showToast === 'function') showToast(`✅ ${json.message || 'PAC Code darz ho gaya!'}`, 'success');
            closeModal('pacModal');
            loadPACPage();
            if (window.TollsApp && TollsApp.notifyPacSync) TollsApp.notifyPacSync();
            if (typeof updateSidebarBadges === 'function') updateSidebarBadges();
        } else {
            alert('❌ ' + (json.error || 'PAC Code save nahi ho saka'));
        }
    } catch (err) {
        alert('❌ Error: ' + err.message);
    }
}
window.handlePACFormSubmit = handlePACFormSubmit;

async function deletePACCode(id) {
    if (!confirm('Kya aap is PAC code ko delete karna chahte hain?')) return;
    try {
        const res = await fetch(`${API}/pac/${id}`, {
            method: 'DELETE',
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(true) : { 'Content-Type': 'application/json' }
        });
        const json = await res.json();
        if (json.success) {
            if (typeof showToast === 'function') showToast('🗑️ PAC Code hata diya gaya', 'info');
            loadPACPage();
            if (window.TollsApp && TollsApp.notifyPacSync) TollsApp.notifyPacSync();
            if (typeof updateSidebarBadges === 'function') updateSidebarBadges();
        } else {
            alert(json.error || 'Delete nahi ho saka');
        }
    } catch (err) {
        alert(err.message);
    }
}
window.deletePACCode = deletePACCode;

function copyPACCode(code) {
    if (!code) return;
    navigator.clipboard?.writeText(code).catch(() => {});
    if (typeof showToast === 'function') showToast(`📋 PAC ${code} copy ho gaya!`, 'success');
}
window.copyPACCode = copyPACCode;

async function togglePACStatus(id, nextStatus) {
    try {
        const res = await fetch(`${API}/pac/${id}`, {
            method: 'PUT',
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(true) : { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: nextStatus })
        });
        const json = await res.json();
        if (json.success) {
            if (typeof showToast === 'function') showToast(`✅ PAC status '${nextStatus}' set ho gaya`, 'success');
            loadPACPage();
        } else {
            alert(json.error || 'Status update failed');
        }
    } catch (e) {
        alert('Error: ' + e.message);
    }
}
window.togglePACStatus = togglePACStatus;

async function copyNextAvailablePAC() {
    try {
        const res = await fetch(`${API}/pac?status=Available&_t=${Date.now()}`);
        const json = await res.json();
        const list = (json && json.success && Array.isArray(json.data)) ? json.data : [];
        if (!list.length) {
            if (typeof showToast === 'function') showToast('⚠️ Koi Available PAC nahi bacha — CSC Portal se generate karein!', 'warning');
            else alert('Koi Available PAC nahi bacha!');
            return;
        }
        const next = list[list.length - 1] || list[0];
        await navigator.clipboard?.writeText(next.PACCode).catch(() => {});
        await fetch(`${API}/pac/${next.PACID}`, {
            method: 'PUT',
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(true) : { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'Used', usedForCustomerName: 'Quick Copy' })
        });
        if (typeof showToast === 'function') showToast(`⚡ PAC ${next.PACCode} copy aur Used mark ho gaya!`, 'success');
        loadPACPage();
    } catch (e) {
        alert('Error: ' + e.message);
    }
}
window.copyNextAvailablePAC = copyNextAvailablePAC;

function setPACDatePreset(preset) {
    const startEl = document.getElementById('pacStartDate');
    const endEl = document.getElementById('pacEndDate');
    if (!startEl || !endEl) return;
    const pad2 = n => String(n).padStart(2, '0');
    const ymd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const now = new Date();
    if (preset === 'today') {
        startEl.value = ymd(now);
        endEl.value = ymd(now);
    } else if (preset === 'yesterday') {
        const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
        startEl.value = ymd(y);
        endEl.value = ymd(y);
    } else if (preset === 'month') {
        startEl.value = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-01`;
        endEl.value = ymd(now);
    } else {
        startEl.value = '';
        endEl.value = '';
    }
    loadPACPage();
}
window.setPACDatePreset = setPACDatePreset;

function exportPACReportCSV() {
    const rows = allPACEntries || [];
    if (!rows.length) return alert('Export karne ke liye koi PAC record nahi hai');
    const headers = ['PAC Code', 'Wallet Katoti (Rs)', 'Generation Date', 'Status', 'Notes'];
    const csvRows = [headers.join(',')].concat(rows.map(r => [
        `"${String(r.PACCode || '').replace(/"/g, '""')}"`,
        Number(r.WalletDeduction || 0).toFixed(2),
        `"${String(r.GenerationDate || '').replace(/"/g, '""')}"`,
        `"${String(r.Status || '').replace(/"/g, '""')}"`,
        `"${String(r.Notes || '').replace(/"/g, '""')}"`
    ].join(',')));
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PAC_Report_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
}
window.exportPACReportCSV = exportPACReportCSV;

function printPACReport() {
    const rows = allPACEntries || [];
    const totalWallet = rows.reduce((s, r) => s + (parseFloat(r.WalletDeduction) || 0), 0);
    const availCnt = rows.filter(r => r.Status === 'Available').length;
    const usedCnt = rows.filter(r => r.Status === 'Used').length;
    const w = window.open('', '_blank', 'width=900,height=900');
    if (!w) return;
    const trs = rows.map((r, i) => `<tr><td>${i + 1}</td><td style="font-family:monospace;font-weight:700;">${escapeHtml(r.PACCode)}</td><td>₹${Number(r.WalletDeduction || 0).toFixed(2)}</td><td>${r.GenerationDate ? formatDate(r.GenerationDate) : '-'}</td><td>${escapeHtml(r.Status)}</td></tr>`).join('');
    w.document.write(`<!DOCTYPE html><html><head><title>CSC PAC Report</title><style>
        @page{size:A4;margin:12mm;} body{font-family:Arial,sans-serif;color:#0f172a;margin:0;}
        h2{margin:0 0 6px;} .meta{font-size:12.5px;color:#475569;margin-bottom:14px;}
        .sum{display:flex;gap:16px;margin-bottom:14px;font-size:13px;background:#f8fafc;padding:10px;border:1px solid #cbd5e1;border-radius:6px;}
        table{width:100%;border-collapse:collapse;font-size:12.5px;} th,td{border:1px solid #cbd5e1;padding:7px 9px;text-align:left;} th{background:#f1f5f9;}
    </style></head><body>
        <h2>🔑 CSC Aadhaar PAC Stock &amp; Usage Report</h2>
        <div class="meta">Printed: ${new Date().toLocaleString('en-IN')}</div>
        <div class="sum"><span><b>Total:</b> ${rows.length}</span><span><b>Available:</b> ${availCnt}</span><span><b>Used:</b> ${usedCnt}</span><span><b>Total Wallet Katoti:</b> ₹${totalWallet.toFixed(2)}</span></div>
        <table><thead><tr><th>#</th><th>PAC Code</th><th>Wallet Katoti</th><th>Generation Date</th><th>Status</th></tr></thead><tbody>${trs || '<tr><td colspan="5">No records</td></tr>'}</tbody></table>
        <script>window.onload=function(){window.print();};</script>
    </body></html>`);
    w.document.close();
}
window.printPACReport = printPACReport;

async function openLocalPACGenerateModal() {
    const custEl = document.getElementById('localPacGenCust');
    const refEl = document.getElementById('localPacGenRef');
    const resBox = document.getElementById('localPacGenResultBox');
    const stockEl = document.getElementById('localPacGenStockCount');
    const btn = document.getElementById('btnIssueLocalPac');
    if (custEl) custEl.value = '';
    if (refEl) refEl.value = '';
    if (resBox) resBox.style.display = 'none';
    if (btn) btn.disabled = false;
    openModal('localPacGenModal');
    try {
        const res = await fetch(`${API}/pac?status=Available&_t=${Date.now()}`);
        const json = await res.json();
        const cnt = (json && json.success && Array.isArray(json.data)) ? json.data.length : 0;
        if (stockEl) stockEl.textContent = `${cnt} Available`;
        if (btn) btn.disabled = cnt === 0;
    } catch (_) {
        if (stockEl) stockEl.textContent = '-';
    }
    if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
}
window.openLocalPACGenerateModal = openLocalPACGenerateModal;

async function issueLocalPACFromStock() {
    const btn = document.getElementById('btnIssueLocalPac');
    const stockEl = document.getElementById('localPacGenStockCount');
    const resBox = document.getElementById('localPacGenResultBox');
    const codeEl = document.getElementById('localPacGenCodeVal');
    const custName = document.getElementById('localPacGenCust')?.value?.trim() || 'Local PAC Generate';
    const refVal = document.getElementById('localPacGenRef')?.value?.trim() || null;
    if (btn) btn.disabled = true;
    try {
        const res = await fetch(`${API}/pac?status=Available&_t=${Date.now()}`);
        const json = await res.json();
        const list = (json && json.success && Array.isArray(json.data)) ? json.data : [];
        if (!list.length) {
            alert('Stock mein koi Available PAC nahi bacha hai!');
            return;
        }
        const next = list[list.length - 1] || list[0];
        const updRes = await fetch(`${API}/pac/${next.PACID}`, {
            method: 'PUT',
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(true) : { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'Used', usedForCustomerName: custName, usedForSID: refVal })
        });
        const updJson = await updRes.json();
        if (!updJson.success) {
            alert(updJson.error || 'PAC issue nahi ho saka');
            return;
        }
        await navigator.clipboard?.writeText(next.PACCode).catch(() => {});
        if (codeEl) codeEl.textContent = next.PACCode;
        if (resBox) resBox.style.display = 'block';
        const rem = Math.max(0, list.length - 1);
        if (stockEl) stockEl.textContent = `${rem} Available`;
        if (btn) btn.disabled = rem === 0;
        if (typeof showToast === 'function') showToast(`⚡ PAC ${next.PACCode} generate & copy ho gaya!`, 'success');
        loadPACPage();
    } catch (e) {
        alert('Error: ' + e.message);
    } finally {
        if (btn && stockEl && !stockEl.textContent.startsWith('0 ')) btn.disabled = false;
        if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
    }
}
window.issueLocalPACFromStock = issueLocalPACFromStock;

function printIssuedPACSlip() {
    const code = document.getElementById('localPacGenCodeVal')?.textContent?.trim();
    const cust = document.getElementById('localPacGenCust')?.value?.trim() || 'Walk-in';
    const ref = document.getElementById('localPacGenRef')?.value?.trim() || '-';
    if (!code || code === '-') return;
    const w = window.open('', '_blank', 'width=420,height=520');
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html><head><title>PAC Slip</title><style>body{font-family:monospace;padding:16px;text-align:center;} .box{border:2px dashed #000;padding:14px;border-radius:8px;} .code{font-size:26px;font-weight:900;letter-spacing:2px;margin:10px 0;}</style></head><body>
        <div class="box">
            <div><b>CSC AADHAAR PAC SLIP</b></div>
            <div style="font-size:12px;margin-top:4px;">${new Date().toLocaleString('en-IN')}</div>
            <div class="code">${escapeHtml(code)}</div>
            <div style="font-size:12px;">Customer: ${escapeHtml(cust)}</div>
            <div style="font-size:12px;">Ref/SID: ${escapeHtml(ref)}</div>
        </div>
        <script>window.onload=function(){window.print();};</script>
    </body></html>`);
    w.document.close();
}
window.printIssuedPACSlip = printIssuedPACSlip;
