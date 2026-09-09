// AGTRP120826++ Dashboard reads every Dataverse schema name from Vendor Portal Configuration.
(function ($) {
    'use strict';


    var portalConfig = window.VendorPortalConfig || {};
    var tableConfig = portalConfig.tables || {};
    var vendorConfig = tableConfig.vendor || {};
    var noteConfig = tableConfig.note || {};
    var contactConfig = tableConfig.contact || {};
    var routeConfig = portalConfig.routes || {};
    var formFieldMap = portalConfig.formFieldMap || {};
    var dashboardSections = portalConfig.dashboardSections || {};
    var registrationCompletionFields = Array.isArray(portalConfig.registrationCompletionFields) ? portalConfig.registrationCompletionFields : [];
    var formattedSuffix = '@OData.Community.Display.V1.FormattedValue';
    var currentVendorRecord = null;
    var currentVendorId = '';
    var currentDocuments = [];
    var selectedDocument = null;
    var documentsLoading = false;
    var activeDocumentObjectUrl = '';
    var workspaceUploadQueue = [];
    // AGTRP090926++ Note ids the vendor has marked for removal. Nothing is deleted from
    // Dataverse until Update and submit is pressed. See the wrapper block below.
    var pendingDocumentRemovals = [];
    // AGTRP090926--

    function requiredConfigurationIsAvailable() {
        var requiredValues = [
            vendorConfig.entitySet,
            vendorConfig.idField,
            vendorConfig.nameField,
            vendorConfig.numberField,
            vendorConfig.statusField,
            vendorConfig.needEditField,
            vendorConfig.documentEditField,
            vendorConfig.notificationField,
            vendorConfig.createdOnField,
            vendorConfig.modifiedOnField,
            vendorConfig.notesNavigation,
            noteConfig.entitySet,
            noteConfig.idField,
            noteConfig.subjectField,
            noteConfig.textField,
            noteConfig.fileNameField,
            noteConfig.mimeTypeField,
            noteConfig.documentBodyField,
            noteConfig.regardingLookupValueField,
            noteConfig.isDocumentField,
            noteConfig.vendorLookupNavigation,
            noteConfig.titleSeparator,
            noteConfig.vendorEmailMarker,
            noteConfig.vendorIdMarker,
            noteConfig.vendorNameMarker
        ];
        return requiredValues.every(function (value) { return typeof value === 'string' && value.length > 0; });
    }

    function unique(values) {
        return values.filter(function (value, index, allValues) {
            return typeof value === 'string' && value.length > 0 && allValues.indexOf(value) === index;
        });
    }

    function getVendorSelectFields() {
        return unique([
            vendorConfig.idField,
            vendorConfig.numberField,
            vendorConfig.nameField,
            vendorConfig.emailField,
            vendorConfig.statusField,
            vendorConfig.typeField,
            vendorConfig.needEditField,
            vendorConfig.documentEditField,
            vendorConfig.notificationField,
            vendorConfig.createdOnField,
            vendorConfig.modifiedOnField
        ].concat(Object.keys(formFieldMap).map(function (key) { return formFieldMap[key]; })));
    }

    function getServerVendorIdentity() {
        var source = document.getElementById('vendorServerIdentity');
        if (!source) return null;
        return {
            id: String(source.getAttribute('data-vendor-id') || '').replace(/[{}]/g, ''),
            name: String(source.getAttribute('data-vendor-name') || '').trim(),
            documentEdit: ['true', '1', 'yes'].indexOf(String(source.getAttribute('data-document-edit') || '').toLowerCase()) >= 0
        };
    }

    // AGTRP140826++ Signed-in Contact identity, always rendered by Liquid for any authenticated user.
    function getPortalContactIdentity() {
        var source = document.getElementById('portalContactIdentity');
        if (!source) return { id: '', email: '' };
        var email = String(source.getAttribute('data-contact-email') || '').trim();
        if (!email) email = String(source.getAttribute('data-contact-username') || '').trim();
        return {
            id: String(source.getAttribute('data-contact-id') || '').replace(/[{}]/g, ''),
            email: email
        };
    }

    function escapeODataLiteral(value) {
        return String(value || '').replace(/'/g, "''");
    }

    // The dashboard normally finds the Vendor through the Contact-scoped table permission, which depends on
    // agt_vendor.agt_portalcontact. Rows saved while that lookup was being stripped from the payload have a
    // null link, so the scoped read returns nothing and the workspace reports "Submit vendor details first"
    // forever. This recovers such a row by the signed-in login email and repairs the link so the normal
    // scoped path works on every later visit.
    async function recoverVendorByLoginEmail() {
        var identity = getPortalContactIdentity();
        if (!identity.email || !vendorConfig.emailField) return null;
        var url = '/_api/' + vendorConfig.entitySet +
            '?$select=' + getVendorSelectFields().join(',') +
            '&$filter=' + encodeURIComponent(vendorConfig.emailField + " eq '" + escapeODataLiteral(identity.email) + "'") +
            '&$orderby=' + vendorConfig.modifiedOnField + ' desc,' + vendorConfig.createdOnField + ' desc&$top=1';
        try {
            var response = await apiRequest({ type: 'GET', url: url, contentType: 'application/json', dataType: 'json' });
            return response && response.value && response.value.length ? response.value[0] : null;
        } catch (error) {
            console.warn('The login-email vendor recovery lookup was unavailable.', error);
            return null;
        }
    }

    // AGTRP140826--

    function getSectionFields(sectionKey) {
        var controls = Array.isArray(dashboardSections[sectionKey]) ? dashboardSections[sectionKey] : [];
        return unique(controls.map(function (controlId) { return formFieldMap[controlId]; }));
    }

    function setText(id, value, fallback) {
        var element = document.getElementById(id);
        if (!element) return;
        var text = value === 0 ? '0' : String(value || '').trim();
        element.textContent = text || fallback || '—';
    }

    function setWorkspaceLink(id, view) {
        var element = document.getElementById(id);
        if (!element) return;
        element.setAttribute('href', '#' + view);
        element.setAttribute('data-vendor-workspace-view', view);
    }

    function displayValue(record, field) {
        return record[field + formattedSuffix] || record[field] || 'In progress';
    }

    function hasValues(record, fields) {
        return fields.length > 0 && fields.every(function (field) {
            return String(record[field] || '').trim().length > 0;
        });
    }

    // AGTRP030926++ Banking is skipped for payment methods that do not require it, so a Check
    // vendor with empty banking fields still counts as a complete registration.
    function completionControlIds(record) {
        var bankingFields = portalConfig.bankingCompletionFields || [];
        var bankingMethods = portalConfig.bankingRequiredMethods || [];
        if (!bankingFields.length || !bankingMethods.length) return registrationCompletionFields;
        var method = String((record && record[formFieldMap.PaymentMethod]) || "").trim();
        if (bankingMethods.indexOf(method) >= 0) return registrationCompletionFields;
        return registrationCompletionFields.filter(function (controlId) {
            return bankingFields.indexOf(controlId) < 0;
        });
    }
    // AGTRP030926--

    function isVendorRegistrationComplete(record) {
        var fields = unique(completionControlIds(record).map(function (controlId) { return formFieldMap[controlId]; }));
        return !!record && hasValues(record, fields);
    }

    // AGTRP120826++ Document upload opens only after the stored vendor details pass the central completion map.
    // AGTRP120826--

    function getSectionState(record, documentCount) {
        return {
            company: hasValues(record, getSectionFields('company')),
            address: hasValues(record, getSectionFields('address')),
            payment: hasValues(record, getSectionFields('payment')),
            documents: typeof documentCount === 'number' ? documentCount > 0 : null
        };
    }

    function sectionLabel(key) {
        return {
            company: 'Company Information',
            address: 'Address & Contact',
            payment: 'Payment & Banking',
            documents: 'Documents & Agreements'
        }[key] || 'Registration';
    }

    function getNextSection(sections) {
        var order = ['company', 'address', 'payment', 'documents'];
        for (var index = 0; index < order.length; index += 1) {
            if (sections[order[index]] !== true) return { key: order[index], number: index + 1, label: sectionLabel(order[index]) };
        }
        return { key: 'complete', number: 4, label: 'Onboarding review' };
    }

    function setProgress(progress, completedCount) {
        var ring = document.getElementById('vendorHeroProgressRing');
        var fill = document.getElementById('vendorHeroProgressFill');
        if (ring) {
            ring.style.setProperty('--vd2-progress', String(progress * 3.6) + 'deg');
            ring.setAttribute('aria-valuenow', String(progress));
            ring.setAttribute('aria-valuetext', completedCount + ' of 4 registration sections complete');
        }
        if (fill) fill.style.transform = 'scaleX(' + (progress / 100) + ')';
        setText('vendorHeroProgressNumber', progress + '%');
        setText('vendorHeroStepText', completedCount + ' of 4 sections complete');
    }

    function formatDate(value) {
        if (!value) return '';
        var date = new Date(value);
        if (isNaN(date.getTime())) return '';
        return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
    }

    function sanitizeRichText(value) {
        var template = document.createElement('template');
        template.innerHTML = String(value || '');
        template.content.querySelectorAll('script,style,iframe,object,embed,form,input,button,link,meta').forEach(function (element) {
            element.remove();
        });
        template.content.querySelectorAll('*').forEach(function (element) {
            Array.prototype.slice.call(element.attributes).forEach(function (attribute) {
                var name = attribute.name.toLowerCase();
                if (name !== 'href' && name !== 'target' && name !== 'rel' && name !== 'aria-label') element.removeAttribute(attribute.name);
            });
            if (element.hasAttribute('href')) {
                var href = String(element.getAttribute('href') || '').trim();
                if (!/^(https?:|mailto:|tel:|\/)/i.test(href)) element.removeAttribute('href');
                else {
                    element.setAttribute('target', '_blank');
                    element.setAttribute('rel', 'noopener noreferrer');
                }
            }
        });
        return template.content;
    }

    function setNotificationBadge(hasNotification) {
        ['vendorSidebarNotificationCount', 'vendorNotificationPanelBadge', 'portalNotificationCount'].forEach(function (id) {
            var badge = document.getElementById(id);
            if (!badge) return;
            badge.textContent = hasNotification ? '1' : '0';
            badge.hidden = !hasNotification;
        });
    }

    function renderNotification(value) {
        var content = document.getElementById('vendorNotificationContent');
        var empty = document.getElementById('vendorNotificationEmpty');
        var hasNotification = String(value || '').trim().length > 0;
        setNotificationBadge(hasNotification);
        if (!content || !empty) return;
        content.textContent = '';
        content.hidden = !hasNotification;
        empty.hidden = hasNotification;
        if (hasNotification) content.appendChild(sanitizeRichText(value));
        setText('vendorNotificationMeta', hasNotification ? 'Latest notification for your vendor account.' : 'Only notifications for your vendor account are shown.');
    }

    function renderStep(id, state, current) {
        var step = document.getElementById(id);
        if (!step) return;
        step.classList.remove('is-complete', 'is-current', 'is-unknown');
        if (state === true) step.classList.add('is-complete');
        else if (state === null) step.classList.add('is-unknown');
        else if (current) step.classList.add('is-current');
    }

    function renderVendor(record, documentCount) {
        var status = displayValue(record, vendorConfig.statusField);
        var companyName = record[vendorConfig.nameField] || record[vendorConfig.numberField] || 'Vendor company';
        var sections = getSectionState(record, documentCount);
        var completedCount = Object.keys(sections).filter(function (key) { return sections[key] === true; }).length;
        var progress = Math.round((completedCount / 4) * 100);
        var next = getNextSection(sections);
        var canEditDetails = record[vendorConfig.needEditField] === true;
        var registrationComplete = isVendorRegistrationComplete(record);
        var canEditDocuments = registrationComplete && record[vendorConfig.documentEditField] === true;
        var updated = formatDate(record[vendorConfig.modifiedOnField] || record[vendorConfig.createdOnField]);

        setText('vendorHeroStatus', status);
        setProgress(progress, completedCount);
        setText('vendorHeroNextStep', next.label);
        setText('vendorUpdatedMeta', updated ? 'Last updated ' + updated : 'Latest vendor registration');
        setText('vendorCompanyName', companyName);
        setText('vendorCompanyCompletionText', sections.company ? 'Company information complete' : 'Company information needs attention');
        setText('vendorCompanySummary', sections.company ? 'Your company details are saved in the latest registration.' : 'Complete the required company information to continue.');
        setText('vendorCompanyAction', canEditDetails ? 'Review & edit vendor details' : 'Review vendor details');
        setText('vendorDocumentCount', typeof documentCount === 'number' ? documentCount : null, '—');
        setText('vendorDocumentHeadline', typeof documentCount === 'number' ? documentCount + (documentCount === 1 ? ' document' : ' documents') : 'Status unavailable');
        setText('vendorDocumentStatus', !registrationComplete
            ? 'Complete and submit the required vendor details before uploading documents.'
            : (canEditDocuments ? 'Document upload is enabled for your vendor account.' : 'Your existing documents are available for review. Upload is currently locked.'));
        setText('vendorDocumentAction', canEditDocuments ? 'Upload documents →' : 'View documents →');

        ['company', 'address', 'payment', 'documents'].forEach(function (key, index) {
            var ids = ['vendorSummaryStepCompany', 'vendorSummaryStepAddress', 'vendorSummaryStepPayment', 'vendorSummaryStepDocuments'];
            renderStep(ids[index], sections[key], next.key === key);
        });

        if (!registrationComplete) {
            setText('vendorNextStepTitle', 'Complete vendor registration');
            setText('vendorNextStepText', 'Submit the required vendor details before adding documents.');
            setText('vendorNextStepActionText', 'Open vendor details');
            setWorkspaceLink('vendorNextStepLink', 'registration');
        } else if (canEditDetails) {
            setText('vendorNextStepTitle', 'Update vendor information');
            setText('vendorNextStepText', 'Vendor-detail editing is enabled. Save those changes independently of documents.');
            setText('vendorNextStepActionText', 'Open vendor details');
            setWorkspaceLink('vendorNextStepLink', 'registration');
        } else if (canEditDocuments) {
            setText('vendorNextStepTitle', 'Upload requested documents');
            setText('vendorNextStepText', 'Document upload is enabled while your submitted vendor information remains locked.');
            setText('vendorNextStepActionText', 'Open document upload');
            setWorkspaceLink('vendorNextStepLink', 'documents');
        } else if (next.key !== 'complete') {
            setText('vendorNextStepTitle', next.label);
            setText('vendorNextStepText', 'Review your submitted information. Contact APSupport@32bjfunds.com if a correction is required.');
            setText('vendorNextStepActionText', 'Review registration');
            setWorkspaceLink('vendorNextStepLink', 'registration');
        } else {
            setText('vendorNextStepTitle', 'Onboarding review');
            setText('vendorNextStepText', 'All four registration sections have information recorded.');
            setText('vendorNextStepActionText', 'Review registration');
            setWorkspaceLink('vendorNextStepLink', 'registration');
        }

        renderNotification(record[vendorConfig.notificationField]);
    }

    function renderEmptyState(message) {
        var sections = { company: false, address: false, payment: false, documents: false };
        setText('vendorHeroStatus', 'Not started');
        setProgress(0, 0);
        setText('vendorHeroNextStep', 'Company Information');
        setText('vendorUpdatedMeta', 'Registration has not started');
        setText('vendorCompanyName', 'Start your vendor registration');
        setText('vendorCompanyCompletionText', 'Company information not started');
        setText('vendorCompanySummary', message || 'Enter your company details to begin onboarding.');
        setText('vendorCompanyAction', 'Start vendor details');
        setText('vendorDocumentCount', 0);
        setText('vendorDocumentHeadline', '0 documents');
        setText('vendorDocumentStatus', 'Create your vendor registration before uploading documents.');
        setText('vendorNextStepTitle', 'Company Information');
        setText('vendorNextStepText', 'Tell us about your company and how it should be registered.');
        setText('vendorNextStepActionText', 'Start vendor details');
        setWorkspaceLink('vendorNextStepLink', 'registration');
        ['company', 'address', 'payment', 'documents'].forEach(function (key, index) {
            var ids = ['vendorSummaryStepCompany', 'vendorSummaryStepAddress', 'vendorSummaryStepPayment', 'vendorSummaryStepDocuments'];
            renderStep(ids[index], sections[key], index === 0);
        });
        renderNotification('');
    }

    function apiRequest(options) {
        return new Promise(function (resolve, reject) {
            if (!window.webapi || typeof window.webapi.safeAjax !== 'function') {
                reject({ status: 503 });
                return;
            }
            window.webapi.safeAjax(options).done(resolve).fail(reject);
        });
    }

    function getApiStatus(error) {
        return Number(error && (error.status || (error.xhr && error.xhr.status))) || 0;
    }

    function loadDocumentCount(vendorId) {
        if (!vendorId || vendorId !== currentVendorId) return Promise.resolve(0);
        return requestRelatedVendorDocuments([noteConfig.idField]).then(function (response) {
            return response && Array.isArray(response.value) ? response.value.length : 0;
        });
    }

    function getWorkspaceViewFromLocation() {
        var value = String(window.location.hash || '').replace(/^#/, '').toLowerCase();
        return value === 'registration' || value === 'documents' || value === 'account' ? value : 'dashboard';
    }

    function setActiveWorkspaceNavigation(view) {
        document.querySelectorAll('.vd2-side-nav [data-vendor-workspace-view]').forEach(function (link) {
            var isActive = link.getAttribute('data-vendor-workspace-view') === view;
            link.classList.toggle('is-active', isActive);
            if (isActive) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        });
    }

    function ensureRegistrationFrame() {
        var frame = document.getElementById('vendorRegistrationFrame');
        var loading = document.getElementById('vendorRegistrationLoading');
        if (!frame || frame.getAttribute('src')) return;
        var registrationRoute = routeConfig.registration || '/vendor-registration/';
        function resizeFrame() {
            try {
                var frameDocument = frame.contentDocument;
                if (!frameDocument) return;
                var height = Math.max(720, frameDocument.documentElement.scrollHeight, frameDocument.body ? frameDocument.body.scrollHeight : 0);
                frame.style.setProperty('height', height + 'px', 'important');
            } catch (error) {
                console.warn('The embedded registration height could not be adjusted.', error);
            }
        }
        frame.addEventListener('load', function () {
            frame.hidden = false;
            if (loading) loading.hidden = true;
            resizeFrame();
            window.setTimeout(resizeFrame, 250);
            window.setTimeout(resizeFrame, 900);
            try {
                var observedRoot = frame.contentDocument && frame.contentDocument.body;
                if (observedRoot && window.MutationObserver) {
                    new MutationObserver(resizeFrame).observe(observedRoot, { attributes: true, childList: true, subtree: true });
                }
            } catch (ignore) {
                // The fixed minimum height remains available if observation is unavailable.
            }
        });
        frame.setAttribute('scrolling', 'no');
        frame.setAttribute('src', registrationRoute + (registrationRoute.indexOf('?') >= 0 ? '&' : '?') + 'portalView=embedded');
    }

    function showWorkspaceView(view, updateHistory) {
        var overview = document.getElementById('vendorDashboardOverview');
        var workbench = document.getElementById('vendorWorkbench');
        var registrationPanel = document.getElementById('vendorRegistrationPanel');
        var documentsPanel = document.getElementById('vendorDocumentsPanel');
        var accountPanel = document.getElementById('vendorAccountPanel');
        var registrationTab = document.getElementById('vendorRegistrationTab');
        var documentsTab = document.getElementById('vendorDocumentsTab');
        var accountTab = document.getElementById('vendorAccountTab');
        var title = document.getElementById('vendorWorkbenchTitle');
        var description = document.getElementById('vendorWorkbenchDescription');
        var isDashboard = view === 'dashboard';
        var isRegistration = view === 'registration';
        var isDocuments = view === 'documents';
        var isAccount = view === 'account';

        if (overview) overview.hidden = !isDashboard;
        if (workbench) workbench.hidden = isDashboard;
        if (registrationPanel) registrationPanel.hidden = !isRegistration;
        if (documentsPanel) documentsPanel.hidden = !isDocuments;
        if (accountPanel) accountPanel.hidden = !isAccount;
        if (registrationTab) registrationTab.setAttribute('aria-selected', String(isRegistration));
        if (documentsTab) documentsTab.setAttribute('aria-selected', String(isDocuments));
        if (accountTab) accountTab.setAttribute('aria-selected', String(isAccount));
        setActiveWorkspaceNavigation(view);

        if (!isDashboard) {
            if (title) title.textContent = isRegistration ? 'Vendor registration' : (isDocuments ? 'Vendor documents' : 'Account & security');
            if (description) description.textContent = isRegistration
                ? 'Complete or review the vendor details available to your account without leaving the dashboard.'
                : (isDocuments
                    ? 'Preview every attachment linked to this vendor and manage files when document access is enabled.'
                    : 'Review your protected sign-in identity, vendor link, and account security actions.');
            if (isRegistration) ensureRegistrationFrame();
            else if (isDocuments) loadVendorDocuments();
            var main = document.getElementById('vendorWorkspaceMain');
            if (main) main.scrollIntoView({
                block: 'start',
                behavior: window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
            });
            if (updateHistory && title) {
                title.setAttribute('tabindex', '-1');
                title.focus({ preventScroll: true });
            }
        } else if (updateHistory) {
            var dashboardTitle = document.getElementById('vendor-home-title');
            if (dashboardTitle) {
                dashboardTitle.setAttribute('tabindex', '-1');
                dashboardTitle.focus({ preventScroll: true });
            }
        }

        if (updateHistory) {
            var targetHash = isDashboard ? '#dashboard' : '#' + view;
            if (window.location.hash !== targetHash) window.history.pushState({ vendorWorkspaceView: view }, '', targetHash);
        }
    }

    function setDocumentFeedback(message, tone) {
        var feedback = document.getElementById('vendorDocumentFeedback');
        if (!feedback) return;
        feedback.hidden = !message;
        feedback.className = 'vd2-document-feedback' + (tone ? ' is-' + tone : '');
        feedback.textContent = message || '';
    }




    // AGTRP030926++ Fired after a successful document upload: notify the cloud flow and confirm
    // to the vendor in a dialog. A notification failure never affects the upload itself.
    function notifySubmissionFlow() {
        var automation = portalConfig.automation || {};
        var url = (automation.submissionFlowUrl || "").trim();
        if (url.indexOf("https://") !== 0) return;
        try {
            var payload = {
                vendorId: currentVendorId,
                vendorName: currentVendorRecord ? (currentVendorRecord[vendorConfig.nameField] || "") : "",
                vendorEmail: currentVendorRecord ? (currentVendorRecord[vendorConfig.emailField] || "") : "",
                paymentMethod: currentVendorRecord ? (currentVendorRecord[formFieldMap.PaymentMethod] || "") : "",
                remittanceEmail: currentVendorRecord ? (currentVendorRecord[formFieldMap.RemittanceEmail] || "") : "",
                submittedOn: new Date().toISOString()
            };
            var request = new XMLHttpRequest();
            request.open("POST", url, true);
            request.setRequestHeader("Content-Type", "application/json");
            request.timeout = 20000;
            request.onerror = function () { console.warn('Submission notification could not be sent.'); };
            request.ontimeout = function () { console.warn('Submission notification timed out.'); };
            request.send(JSON.stringify(payload));
        } catch (error) {
            console.warn('Submission notification skipped', error);
        }
    }

    function showSubmittedDialog() {
        var overlay = document.getElementById('vendorSubmittedDialog');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'vendorSubmittedDialog';
            overlay.setAttribute('role', 'dialog');
            overlay.setAttribute('aria-modal', 'true');
            overlay.setAttribute('style', 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(11,26,43,.45);');
            overlay.innerHTML =
                  '<div style="box-sizing:border-box;width:100%;max-width:420px;background:#fff;border-radius:12px;padding:24px;box-shadow:0 18px 48px rgba(11,26,43,.28);font-family:\'Segoe UI\',Arial,sans-serif;text-align:center;">'
                + '<div style="width:46px;height:46px;margin:0 auto 14px auto;border-radius:50%;background:#e7f4ec;color:#2f7d54;font-size:24px;line-height:46px;font-weight:700;">&#10003;</div>'
                + '<h3 style="margin:0 0 8px 0;font-size:18px;font-weight:800;color:#172033;">Your details are submitted</h3>'
                + '<p style="margin:0 0 20px 0;font-size:13px;line-height:1.55;color:#5f6b7a;">Your documents and vendor details have been sent to 32BJ for review. We will get back to you.</p>'
                + '<button type="button" id="vendorSubmittedClose" style="appearance:none;min-height:40px;padding:10px 22px;border:0;border-radius:8px;background:#095f9f;color:#fff;font-family:inherit;font-size:13.5px;font-weight:700;cursor:pointer;">Close</button>'
                + '</div>';
            document.body.appendChild(overlay);
            overlay.addEventListener('mousedown', function (event) { if (event.target === overlay) overlay.hidden = true; });
        }
        overlay.hidden = false;
        var close = document.getElementById('vendorSubmittedClose');
        if (close) {
            close.onclick = function () { overlay.hidden = true; };
            window.setTimeout(function () { close.focus(); }, 30);
        }
    }
    // AGTRP030926--

    function updateDocumentAccessUI() {
        var access = document.getElementById('vendorDocumentAccessMessage');
        var upload = document.getElementById('vendorDocumentUploadArea');
        var remove = document.getElementById('vendorDeleteDocument');
        var registrationComplete = isVendorRegistrationComplete(currentVendorRecord);
        var documentChangesEnabled = !!(currentVendorRecord && currentVendorRecord[vendorConfig.documentEditField] === true);
        var canUpload = registrationComplete && documentChangesEnabled;
        if (access) {
            access.classList.toggle('is-enabled', canUpload);
            access.classList.toggle('is-locked', !!currentVendorRecord && !canUpload);
            var title = access.querySelector('strong');
            var copy = access.querySelector('p');
            if (!currentVendorRecord) {
                if (title) title.textContent = 'Submit vendor details first';
                if (copy) copy.textContent = 'The document area becomes available after the first vendor-details save.';
            } else if (!registrationComplete) {
                if (title) title.textContent = 'Complete vendor registration first';
                if (copy) copy.textContent = 'Existing files remain available to preview. Add documents becomes available only after all required vendor details are submitted.';
            } else if (canUpload) {
                if (title) title.textContent = 'Document changes are enabled';
                if (copy) copy.textContent = 'You can preview existing files, add documents, or remove an incorrect attachment.';
            } else {
                if (title) title.textContent = 'Documents are currently locked';
                if (copy) copy.textContent = 'You can preview and download existing files. Contact support when a document change is required.';
            }
        }
        if (upload) upload.hidden = !canUpload;
        if (remove) remove.hidden = !documentChangesEnabled || !selectedDocument;
        updateWorkspaceUploadAvailability();
    }

    function renderAccountVendor() {
        if (!currentVendorRecord) {
            setText('vendorAccountCompany', 'No vendor registration');
            setText('vendorAccountStatus', 'Not started');
            setText('vendorAccountAccess', 'Start vendor details');
            setText('vendorAccountVendorMessage', 'This account is ready, but no vendor registration is linked yet.');
            return;
        }
        var companyName = currentVendorRecord[vendorConfig.nameField] || currentVendorRecord[vendorConfig.numberField] || 'Vendor company';
        var status = displayValue(currentVendorRecord, vendorConfig.statusField);
        var detailAccess = currentVendorRecord[vendorConfig.needEditField] === true ? 'Details enabled' : 'Details locked';
        var documentAccess = !isVendorRegistrationComplete(currentVendorRecord)
            ? 'documents waiting for registration'
            : (currentVendorRecord[vendorConfig.documentEditField] === true ? 'documents enabled' : 'documents locked');
        setText('vendorAccountCompany', companyName);
        setText('vendorAccountStatus', status);
        setText('vendorAccountAccess', detailAccess + ' • ' + documentAccess);
        setText('vendorAccountVendorMessage', 'This is the vendor registration securely linked to the signed-in account.');
    }

    function formatDocumentDate(value) {
        if (!value) return 'Date unavailable';
        var date = new Date(value);
        if (isNaN(date.getTime())) return 'Date unavailable';
        return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
    }

    function fileKind(mimeType, fileName) {
        var mime = String(mimeType || '').toLowerCase();
        var extension = String(fileName || '').split('.').pop().toLowerCase();
        if (mime.indexOf('pdf') >= 0 || extension === 'pdf') return 'PDF';
        if (mime.indexOf('image/') === 0 || ['jpg', 'jpeg', 'png'].indexOf(extension) >= 0) return 'Image';
        if (['doc', 'docx'].indexOf(extension) >= 0) return 'Word';
        if (['xls', 'xlsx'].indexOf(extension) >= 0) return 'Excel';
        return 'File';
    }

    function clearDocumentPreview() {
        selectedDocument = null;
        if (activeDocumentObjectUrl) {
            window.URL.revokeObjectURL(activeDocumentObjectUrl);
            activeDocumentObjectUrl = '';
        }
        setText('vendorDocumentPreviewTitle', 'Select a document');
        var stage = document.getElementById('vendorDocumentPreviewStage');
        var actions = document.getElementById('vendorDocumentPreviewActions');
        var download = document.getElementById('vendorDocumentDownload');
        if (stage) stage.innerHTML = '<div class="vd2-preview-empty"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5"/></svg><strong>Choose a file to preview</strong><p>PDF and image files open here. Other supported files remain available to download.</p></div>';
        if (actions) actions.hidden = true;
        if (download) {
            download.hidden = true;
            download.removeAttribute('href');
        }
        updateDocumentAccessUI();
    }

    function escapeODataStringLiteral(value) {
        return String(value || '').replace(/'/g, "''");
    }

    function getCurrentVendorEmail() {
        return String(currentVendorRecord && currentVendorRecord[vendorConfig.emailField] || '').trim();
    }

    function buildVendorNoteDescription(vendorId) {
        var lines = [];
        var vendorEmail = getCurrentVendorEmail();
        var vendorName = getCurrentVendorName();
        if (vendorEmail) lines.push(noteConfig.vendorEmailMarker + vendorEmail);
        if (vendorId) lines.push(noteConfig.vendorIdMarker + String(vendorId).replace(/[{}]/g, ''));
        if (vendorName) lines.push(noteConfig.vendorNameMarker + vendorName);
        return lines.join('\n');
    }

    function getVendorDocumentIdentityFilter() {
        var filters = [];
        var vendorName = getCurrentVendorName();
        var vendorEmail = getCurrentVendorEmail();
        var vendorId = String(currentVendorId || '').replace(/[{}]/g, '');
        if (vendorName) {
            filters.push('startswith(' + noteConfig.subjectField + ",\'" +
                escapeODataStringLiteral(vendorName + (noteConfig.titleSeparator || '-')) + "\')");
        }
        if (vendorEmail) {
            filters.push('startswith(' + noteConfig.textField + ",\'" +
                escapeODataStringLiteral(noteConfig.vendorEmailMarker + vendorEmail) + "\')");
        }
        if (vendorId) {
            filters.push('contains(' + noteConfig.textField + ",\'" +
                escapeODataStringLiteral(noteConfig.vendorIdMarker + vendorId) + "\')");
        }
        return '(' + filters.join(' or ') + ')';
    }

    function getDocumentCollectionUrl(selectedFields, useVendorRelationship) {
        var identityFilter = getVendorDocumentIdentityFilter();
        var query = '?$select=' + selectedFields.join(',') +
            '&$filter=' + encodeURIComponent(noteConfig.isDocumentField + ' eq true and ' + identityFilter) +
            '&$orderby=' + noteConfig.createdOnField + ' desc&$top=500';
        if (useVendorRelationship) {
            return '/_api/' + vendorConfig.entitySet + '(' + currentVendorId + ')/' + vendorConfig.notesNavigation + query;
        }
        var filterExpression = noteConfig.regardingLookupValueField + ' eq ' + currentVendorId +
            ' and ' + noteConfig.isDocumentField + ' eq true and ' + identityFilter;
        return '/_api/' + noteConfig.entitySet + '?$select=' + selectedFields.join(',') +
            '&$filter=' + encodeURIComponent(filterExpression) +
            '&$orderby=' + noteConfig.createdOnField + ' desc&$top=500';
    }

    // AGTRP120826++ Send stable Vendor identity to a signed-in server endpoint.
    // The Liquid endpoint validates the Vendor ID against user.id; name remains a legacy fallback.
    function getCurrentVendorName() {
        return String(currentVendorRecord && (
            currentVendorRecord[vendorConfig.nameField] || currentVendorRecord[vendorConfig.numberField]
        ) || '').trim();
    }

    function parseVendorDocumentData(html) {
        var container = document.createElement('div');
        container.innerHTML = String(html || '');
        var result = container.querySelector('#vendorDocumentDataResult');
        if (!result || result.getAttribute('data-status') !== 'ok') {
            var status = result ? result.getAttribute('data-status') : 'invalid-response';
            throw new Error('Vendor document data was unavailable: ' + status);
        }
        return result;
    }

    async function requestVendorDocumentData(mode, noteId) {
        var vendorName = getCurrentVendorName();
        var vendorEmail = getCurrentVendorEmail();
        if (!currentVendorId && !vendorName) throw new Error('The selected Vendor identity is unavailable.');
        var endpoint = routeConfig.vendorDocumentData || '/vendor-document-data/';
        var query = '?mode=' + encodeURIComponent(mode || 'list') +
            '&vendorId=' + encodeURIComponent(currentVendorId || '') +
            '&vendorEmail=' + encodeURIComponent(vendorEmail) +
            '&vendorName=' + encodeURIComponent(vendorName) +
            (noteId ? '&id=' + encodeURIComponent(noteId) : '') +
            '&_=' + Date.now();
        var html = await $.ajax({
            type: 'GET',
            url: endpoint + query,
            dataType: 'text',
            cache: false,
            timeout: 120000
        });
        return parseVendorDocumentData(html);
    }

    async function requestVendorDocumentsByName() {
        var result = await requestVendorDocumentData('list');
        var vendorId = String(result.getAttribute('data-vendor-id') || '').replace(/[{}]/g, '');
        if (vendorId && vendorId !== currentVendorId) {
            currentVendorId = vendorId;
            currentVendorRecord[vendorConfig.idField] = vendorId;
        }
        currentVendorRecord[vendorConfig.documentEditField] =
            ['true', '1', 'yes'].indexOf(String(result.getAttribute('data-document-edit') || '').toLowerCase()) >= 0;
        updateDocumentAccessUI();
        renderAccountVendor();
        var expectedSubjectPrefix = (getCurrentVendorName() + (noteConfig.titleSeparator || '-')).toLowerCase();
        var expectedVendorEmailMarker = (noteConfig.vendorEmailMarker + getCurrentVendorEmail()).toLowerCase();
        var expectedVendorIdMarker = (noteConfig.vendorIdMarker + currentVendorId).toLowerCase();
        return {
            value: Array.prototype.map.call(result.querySelectorAll('.vendor-document-data-row'), function (row) {
                var documentRecord = {};
                documentRecord[noteConfig.idField] = row.getAttribute('data-document-id') || '';
                documentRecord[noteConfig.subjectField] = row.getAttribute('data-subject') || '';
                documentRecord[noteConfig.textField] = row.getAttribute('data-note-text') || '';
                documentRecord[noteConfig.fileNameField] = row.getAttribute('data-file-name') || '';
                documentRecord[noteConfig.mimeTypeField] = row.getAttribute('data-mime-type') || '';
                documentRecord[noteConfig.isDocumentField] = true;
                documentRecord[noteConfig.createdOnField] = row.getAttribute('data-created-on') || '';
                return documentRecord;
            }).filter(function (documentRecord) {
                var subject = String(documentRecord[noteConfig.subjectField] || '').toLowerCase();
                var noteText = String(documentRecord[noteConfig.textField] || '').toLowerCase();
                return (expectedSubjectPrefix && subject.indexOf(expectedSubjectPrefix) === 0) ||
                    (getCurrentVendorEmail() && noteText.indexOf(expectedVendorEmailMarker) === 0) ||
                    (currentVendorId && noteText.indexOf(expectedVendorIdMarker) >= 0);
            })
        };
    }
    // AGTRP120826--

    async function requestRelatedVendorDocuments(selectedFields) {
        // Vendor-name resolution is required because one Contact can have older Vendor rows.
        // The signed-in server endpoint remains vendor scoped and is also the primary read path.
        try {
            return await requestVendorDocumentsByName();
        } catch (vendorNameError) {
            console.warn('The Vendor-name document endpoint was unavailable; using the parent-scoped Note API.', vendorNameError);
        }
        try {
            return await apiRequest({
                type: 'GET',
                url: getDocumentCollectionUrl(selectedFields, false),
                contentType: 'application/json',
                dataType: 'json',
                timeout: 60000
            });
        } catch (relatedNoteFilterError) {
            console.warn('The related Note filter was unavailable; using the Vendor Notes relationship.', relatedNoteFilterError);
            return apiRequest({
                type: 'GET',
                url: getDocumentCollectionUrl(selectedFields, true),
                contentType: 'application/json',
                dataType: 'json',
                timeout: 60000
            });
        }
    }

    function renderDocumentList() {
        var list = document.getElementById('vendorDocumentList');
        var count = currentDocuments.length;
        setText('vendorWorkbenchDocumentCount', count);
        setText('vendorDocumentCount', count);
        setText('vendorDocumentHeadline', count + (count === 1 ? ' document' : ' documents'));
        if (!list) return;
        list.textContent = '';
        if (!currentVendorRecord) {
            list.innerHTML = '<div class="vd2-document-empty"><span></span><strong>No vendor registration yet</strong><p>Submit vendor details before adding documents.</p></div>';
            return;
        }
        if (!currentDocuments.length) {
            list.innerHTML = '<div class="vd2-document-empty"><span></span><strong>No documents uploaded</strong><p>Files linked to this vendor will appear here.</p></div>';
            return;
        }

        currentDocuments.forEach(function (documentRow) {
            var button = document.createElement('button');
            var id = String(documentRow[noteConfig.idField] || '').replace(/[{}]/g, '');
            var name = documentRow[noteConfig.fileNameField] || documentRow[noteConfig.subjectField] || 'Vendor document';
            var kind = fileKind(documentRow[noteConfig.mimeTypeField], name);
            button.type = 'button';
            button.className = 'vd2-document-row';
            button.setAttribute('data-document-id', id);
            button.setAttribute('aria-label', 'Preview ' + name);

            var icon = document.createElement('span');
            icon.className = 'vd2-document-kind is-' + kind.toLowerCase();
            icon.textContent = kind === 'Image' ? 'IMG' : kind.toUpperCase();
            var copy = document.createElement('span');
            copy.className = 'vd2-document-row-copy';
            var strong = document.createElement('strong');
            strong.textContent = name;
            var small = document.createElement('small');
            small.textContent = (documentRow[noteConfig.subjectField] || kind) + ' • ' + formatDocumentDate(documentRow[noteConfig.createdOnField]);
            copy.appendChild(strong);
            copy.appendChild(small);
            var previewAction = document.createElement('span');
            previewAction.className = 'vd2-document-row-action';
            previewAction.setAttribute('aria-hidden', 'true');
            previewAction.textContent = 'Preview';
            button.appendChild(icon);
            button.appendChild(copy);
            button.appendChild(previewAction);
            button.addEventListener('click', function () { previewVendorDocument(documentRow, button); });
            list.appendChild(button);
        });
    }

    async function loadVendorDocuments() {
        if (documentsLoading) return;
        clearDocumentPreview();
        updateDocumentAccessUI();
        if (!currentVendorId) {
            currentDocuments = [];
            renderDocumentList();
            return;
        }
        documentsLoading = true;
        var list = document.getElementById('vendorDocumentList');
        if (list) list.innerHTML = '<div class="vd2-document-empty"><span class="is-loading"></span><strong>Loading documents…</strong></div>';
        var selectedFields = unique([
            noteConfig.idField,
            noteConfig.subjectField,
            noteConfig.textField,
            noteConfig.fileNameField,
            noteConfig.mimeTypeField,
            noteConfig.isDocumentField,
            noteConfig.createdOnField
        ]);
        try {
            var response = await requestRelatedVendorDocuments(selectedFields);
            currentDocuments = response && Array.isArray(response.value) ? response.value : [];
            renderDocumentList();
            if (currentDocuments.length) {
                var firstDocumentButton = list && list.querySelector('.vd2-document-row');
                if (firstDocumentButton) await previewVendorDocument(currentDocuments[0], firstDocumentButton);
            }
        } catch (error) {
            currentDocuments = [];
            if (list) list.innerHTML = '<div class="vd2-document-empty is-error"><span></span><strong>Documents could not be loaded</strong><p>Refresh the list or contact support if this continues.</p></div>';
            console.error('Vendor documents could not be loaded.', error);
        } finally {
            documentsLoading = false;
        }
    }

    function createDocumentObjectUrl(base64, mimeType) {
        var normalized = String(base64 || '').replace(/^data:[^,]+,/, '').replace(/\s/g, '');
        if (!normalized) throw new Error('The Note does not contain documentbody data.');
        var binary = window.atob(normalized);
        var bytes = new Uint8Array(binary.length);
        for (var index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return window.URL.createObjectURL(new Blob([bytes], { type: mimeType || 'application/octet-stream' }));
    }

    async function readNoteDocumentBody(noteId) {
        try {
            var result = await requestVendorDocumentData('file', noteId);
            var body = result.querySelector('#vendorDocumentBody');
            var serverBase64 = String(body && body.value || body && body.textContent || '').trim();
            if (!serverBase64) throw new Error('The server document response did not contain base64 content.');
            return serverBase64;
        } catch (vendorNameFileError) {
            console.warn('The Vendor-name preview endpoint was unavailable; using the parent-scoped Note API.', vendorNameFileError);
        }
        try {
            var noteRecord = await apiRequest({
                type: 'GET',
                url: '/_api/' + noteConfig.entitySet + '(' + noteId + ')?$select=' + noteConfig.documentBodyField,
                contentType: 'application/json',
                dataType: 'json',
                timeout: 120000
            });
            return String(noteRecord && noteRecord[noteConfig.documentBodyField] || '').trim();
        } catch (fieldReadError) {
            console.warn('The configured Note field route was unavailable; using the raw documentbody value.', fieldReadError);
            var rawValue = await apiRequest({
                type: 'GET',
                url: '/_api/' + noteConfig.entitySet + '(' + noteId + ')/' + noteConfig.documentBodyField + '/$value',
                dataType: 'text',
                timeout: 120000
            });
            return String(rawValue || '').trim();
        }
    }

    async function previewVendorDocument(documentRow, rowButton) {
        var id = String(documentRow[noteConfig.idField] || '').replace(/[{}]/g, '');
        if (!id) return;
        document.querySelectorAll('.vd2-document-row').forEach(function (button) { button.classList.toggle('is-selected', button === rowButton); });
        selectedDocument = documentRow;
        setText('vendorDocumentPreviewTitle', documentRow[noteConfig.fileNameField] || 'Vendor document');
        var stage = document.getElementById('vendorDocumentPreviewStage');
        var actions = document.getElementById('vendorDocumentPreviewActions');
        if (stage) stage.innerHTML = '<div class="vd2-preview-empty"><span class="is-loading"></span><strong>Preparing secure preview…</strong></div>';
        if (actions) actions.hidden = true;
        updateDocumentAccessUI();

        try {
            var base64 = await readNoteDocumentBody(id);
            var fileName = documentRow[noteConfig.fileNameField] || 'vendor-document';
            var mimeType = documentRow[noteConfig.mimeTypeField] || 'application/octet-stream';
            var kind = fileKind(mimeType, fileName);
            if (activeDocumentObjectUrl) window.URL.revokeObjectURL(activeDocumentObjectUrl);
            activeDocumentObjectUrl = createDocumentObjectUrl(base64, mimeType);

            if (stage) {
                stage.textContent = '';
                if (kind === 'Image') {
                    var image = document.createElement('img');
                    image.src = activeDocumentObjectUrl;
                    image.alt = 'Preview of ' + fileName;
                    stage.appendChild(image);
                } else if (kind === 'PDF') {
                    var frame = document.createElement('iframe');
                    frame.src = activeDocumentObjectUrl;
                    frame.title = 'Preview of ' + fileName;
                    stage.appendChild(frame);
                } else {
                    var unavailable = document.createElement('div');
                    unavailable.className = 'vd2-preview-empty';
                    unavailable.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5"/></svg><strong>Browser preview is not available</strong><p>Use Download to open this file in the correct application.</p>';
                    stage.appendChild(unavailable);
                }
            }
            var download = document.getElementById('vendorDocumentDownload');
            if (download) {
                download.href = activeDocumentObjectUrl;
                download.download = fileName;
                download.hidden = false;
            }
            setText('vendorDocumentPreviewMeta', kind + ' • ' + formatDocumentDate(documentRow[noteConfig.createdOnField]));
            if (actions) actions.hidden = false;
            updateDocumentAccessUI();
        } catch (error) {
            if (stage) stage.innerHTML = '<div class="vd2-preview-empty is-error"><span></span><strong>Preview unavailable</strong><p>The file could not be read from the Note record.</p></div>';
            console.error('Vendor document preview failed.', error);
        }
    }

    function getWorkspaceFiles() {
        return workspaceUploadQueue.map(function (item) { return item.file; });
    }

    function workspaceFileKey(file) {
        return [file.name, file.size, file.lastModified].join('|');
    }

    function formatWorkspaceFileSize(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    }

    function renderWorkspaceFileQueue() {
        var queue = document.getElementById('vendorWorkspaceFileQueue');
        var summary = document.getElementById('vendorWorkspaceFileSummary');
        if (summary) {
            summary.textContent = workspaceUploadQueue.length
                ? workspaceUploadQueue.length + (workspaceUploadQueue.length === 1 ? ' file queued' : ' files queued')
                : 'No files queued';
        }
        if (!queue) return;
        queue.textContent = '';
        queue.hidden = workspaceUploadQueue.length === 0;
        workspaceUploadQueue.forEach(function (item) {
            var row = document.createElement('div');
            row.className = 'vd2-upload-queue-row is-' + (item.status || 'ready');
            var icon = document.createElement('span');
            icon.className = 'vd2-upload-queue-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = item.status === 'success' ? 'OK' : item.status === 'failed' ? '!' : item.status === 'uploading' ? '...' : '+';
            var copy = document.createElement('span');
            copy.className = 'vd2-upload-queue-copy';
            var name = document.createElement('strong');
            name.textContent = item.file.name;
            var meta = document.createElement('small');
            meta.textContent = item.message || formatWorkspaceFileSize(item.file.size);
            copy.appendChild(name);
            copy.appendChild(meta);
            var remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'vd2-upload-queue-remove';
            remove.textContent = 'Remove';
            remove.setAttribute('aria-label', 'Remove ' + item.file.name);
            remove.disabled = item.status === 'uploading';
            remove.addEventListener('click', function () {
                workspaceUploadQueue = workspaceUploadQueue.filter(function (queuedItem) { return queuedItem.key !== item.key; });
                renderWorkspaceFileQueue();
                updateWorkspaceUploadAvailability();
            });
            row.appendChild(icon);
            row.appendChild(copy);
            row.appendChild(remove);
            queue.appendChild(row);
        });
    }

    function queueWorkspaceFiles(event) {
        var input = event && event.target ? event.target : document.getElementById('vendorWorkspaceFiles');
        var incoming = input && input.files ? Array.prototype.slice.call(input.files) : [];
        var allowedExtensions = ['pdf'];
        var rejectedType = false;
        var rejectedSize = false;
        var rejectedLimit = false;
        incoming.forEach(function (file) {
            var extension = String(file.name || '').split('.').pop().toLowerCase();
            if (allowedExtensions.indexOf(extension) < 0) {
                rejectedType = true;
                return;
            }
            if (file.size > 3 * 1024 * 1024) {
                rejectedSize = true;
                return;
            }
            var key = workspaceFileKey(file);
            if (workspaceUploadQueue.some(function (item) { return item.key === key; })) return;
            if (workspaceUploadQueue.length >= 10) {
                rejectedLimit = true;
                return;
            }
            workspaceUploadQueue.push({ key: key, file: file, annotationId: createClientGuid(), status: 'ready', message: '' });
        });
        if (input) input.value = '';
        renderWorkspaceFileQueue();
        if (rejectedLimit) setDocumentFeedback('You can upload up to 10 files at one time.', 'error');
        else if (rejectedSize) setDocumentFeedback('Each file must be 3 MB or smaller.', 'error');
        else if (rejectedType) setDocumentFeedback('Use PDF only.', 'error');
        else setDocumentFeedback('', '');
        updateWorkspaceUploadAvailability();
    }

    function updateWorkspaceUploadAvailability() {
        var button = document.getElementById('vendorWorkspaceUploadButton');
        var type = document.getElementById('vendorWorkspaceDocumentType');
        var files = getWorkspaceFiles();
        var canEdit = !!(isVendorRegistrationComplete(currentVendorRecord) && currentVendorRecord[vendorConfig.documentEditField] === true);
        var uploadRunning = workspaceUploadQueue.some(function (item) { return item.status === 'uploading'; });
        var pendingFiles = workspaceUploadQueue.some(function (item) { return item.status !== 'success'; });
        if (button) button.disabled = !canEdit || !type || !type.value || !files.length || !pendingFiles || uploadRunning;
        renderWorkspaceFileQueue();
    }

    function readFileAsBase64(file) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () { resolve(String(reader.result || '').split(',')[1] || ''); };
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    }

    function createClientGuid() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (character) {
            var random = Math.random() * 16 | 0;
            var value = character === 'x' ? random : (random & 3 | 8);
            return value.toString(16);
        });
    }

    // AGTRP180826++ The @odata.bind is gone on purpose. Proven live:
    //     POST  /_api/annotations                                   -> 403
    //     PATCH /_api/annotations(<id>)                             -> 403
    //     POST  /_api/agt_vendors(<id>)/agt_vendor_Annotations/$ref -> 500
    // Setting annotation.objectid needs AppendTo on agt_vendor, which Power Pages can only grant at
    // Global scope, and AppendTo is inert without Read on the same permission record - i.e. Global Read
    // on agt_vendor, which would expose every vendor bank account and tax ID. That trade is refused.
    // The note is now created WITHOUT the association and the plugin
    // AGT.VendorPortal.Plugins.SetNoteRegardingFromNoteText sets objectid server-side from the
    // "Vendor ID:" / "Vendor Email:" + "Vendor Name:" marker lines in the description.
    // This also removes the DOC-500 dialog, which fired even though the file had actually saved.
    async function createVendorNoteAttachment(vendorId, notePayload) {
        var payload = Object.assign({}, notePayload);
        var idLine = noteConfig.vendorIdMarker + vendorId;
        var existingText = payload[noteConfig.textField] ? String(payload[noteConfig.textField]) : '';
        if (vendorId && existingText.indexOf(idLine) < 0) {
            payload[noteConfig.textField] = (existingText ? existingText + String.fromCharCode(10) : '') + idLine;
        }
        try {
            return await apiRequest({
                type: 'POST',
                url: '/_api/' + noteConfig.entitySet,
                contentType: 'application/json',
                data: JSON.stringify(payload),
                timeout: 120000
            });
        } catch (createError) {
            // A repeated stable Note ID means an earlier attempt already stored this document.
            if (getApiStatus(createError) === 409 && payload[noteConfig.idField]) {
                return { alreadyExists: true };
            }
            throw createError;
        }
    }
    // AGTRP180826--


    async function associateNoteWithVendor(vendorId, noteId) {
        var normalizedNoteId = String(noteId || '').replace(/[{}]/g, '');
        if (!normalizedNoteId) throw new Error('The Note identifier is unavailable.');
        var bindPayload = {};
        bindPayload[noteConfig.vendorLookupNavigation + '@odata.bind'] =
            '/' + vendorConfig.entitySet + '(' + vendorId + ')';
        try {
            return await apiRequest({
                type: 'PATCH',
                url: '/_api/' + noteConfig.entitySet + '(' + normalizedNoteId + ')',
                contentType: 'application/json',
                data: JSON.stringify(bindPayload),
                timeout: 120000
            });
        } catch (patchError) {
            var patchStatus = getApiStatus(patchError);
            if (patchStatus === 409) return { alreadyAssociated: true };
            // AGTRP140826++ The polymorphic Note objectid PATCH can return 500 without creating the
            // association. Preserve the existing parent-relationship $ref fallback for that response too.
            if ([400, 403, 404, 405, 500].indexOf(patchStatus) < 0) throw patchError;
            // AGTRP140826--
            try {
                return await apiRequest({
                    type: 'POST',
                    url: '/_api/' + vendorConfig.entitySet + '(' + vendorId + ')/' + vendorConfig.notesNavigation + '/$ref',
                    contentType: 'application/json',
                    data: JSON.stringify({ '@odata.id': '/_api/' + noteConfig.entitySet + '(' + normalizedNoteId + ')' }),
                    timeout: 120000
                });
            } catch (referenceError) {
                if (getApiStatus(referenceError) === 409) return { alreadyAssociated: true };
                throw referenceError;
            }
        }
    }

    async function uploadWorkspaceDocuments() {
        var button = document.getElementById('vendorWorkspaceUploadButton');
        var type = document.getElementById('vendorWorkspaceDocumentType');
        var input = document.getElementById('vendorWorkspaceFiles');
        var queueItems = workspaceUploadQueue.filter(function (item) { return item.status !== 'success'; });
        var files = queueItems.map(function (item) { return item.file; });
        var canEdit = !!(isVendorRegistrationComplete(currentVendorRecord) && currentVendorRecord[vendorConfig.documentEditField] === true);
        if (!canEdit || !currentVendorId || !type || !type.value || !files.length) return;
        if (button) {
            button.disabled = true;
            button.textContent = 'Uploading…';
        }
        setDocumentFeedback('Preparing selected documents securely…', 'neutral');
        try {
            var vendorDocumentOwner = String(
                currentVendorRecord[vendorConfig.nameField] ||
                currentVendorRecord[vendorConfig.numberField] || ''
            ).trim();
            if (!vendorDocumentOwner) throw new Error('The linked Vendor name is unavailable.');
            for (var index = 0; index < files.length; index += 1) {
                var file = files[index];
                var queueItem = queueItems[index];
                queueItem.status = 'uploading';
                queueItem.message = 'Uploading ' + (index + 1) + ' of ' + files.length;
                renderWorkspaceFileQueue();
                setDocumentFeedback('Uploading ' + (index + 1) + ' of ' + files.length + ': ' + file.name, 'neutral');
                var payload = {};
                payload[noteConfig.idField] = queueItem.annotationId;
                // Keep a readable title and stable Vendor ID/email markers in Note Description.
                payload[noteConfig.subjectField] = vendorDocumentOwner + noteConfig.titleSeparator + file.name;
                payload[noteConfig.textField] = buildVendorNoteDescription(currentVendorId);
                payload[noteConfig.fileNameField] = file.name;
                payload[noteConfig.mimeTypeField] = file.type || 'application/octet-stream';
                payload[noteConfig.documentBodyField] = await readFileAsBase64(file);
                try {
                    await createVendorNoteAttachment(currentVendorId, payload);
                    queueItem.status = 'success';
                    queueItem.message = 'Attached successfully';
                    renderWorkspaceFileQueue();
                } catch (fileUploadError) {
                    if (getApiStatus(fileUploadError) === 409) {
                        queueItem.status = 'success';
                        queueItem.message = 'Already attached';
                        renderWorkspaceFileQueue();
                        continue;
                    }
                    queueItem.status = 'failed';
                    queueItem.message = 'Attachment failed';
                    renderWorkspaceFileQueue();
                    throw fileUploadError;
                }
            }

            var flagUpdate = {};
            flagUpdate[vendorConfig.documentEditField] = false;
            await apiRequest({
                type: 'PATCH',
                url: '/_api/' + vendorConfig.entitySet + '(' + currentVendorId + ')',
                contentType: 'application/json',
                data: JSON.stringify(flagUpdate)
            });
            currentVendorRecord[vendorConfig.documentEditField] = false;
            workspaceUploadQueue = [];
            if (input) input.value = '';
            if (type) type.value = '';
            setDocumentFeedback('Your documents are uploaded and submitted. You will be updated for further process.', 'success');
            // AGTRP030926++
            notifySubmissionFlow();
            showSubmittedDialog();
            // AGTRP030926--
            await loadVendorDocuments();
            updateDocumentAccessUI();
        } catch (error) {
            var uploadStatus = getApiStatus(error);
            setDocumentFeedback('The document upload could not be completed. Refresh and retry, or contact support.' + (uploadStatus ? ' Reference: DOC-' + uploadStatus + '.' : ''), 'error');
            console.error('Vendor workspace document upload failed.', error);
            // Keep successful files visible even when a later file in the same queue fails.
            try { await loadVendorDocuments(); } catch (refreshError) { console.warn('Uploaded document refresh failed.', refreshError); }
        } finally {
            if (button) button.textContent = 'Upload all and submit';
            updateWorkspaceUploadAvailability();
        }
    }

    async function removeSelectedDocument() {
        var button = document.getElementById('vendorDeleteDocument');
        var canEdit = !!(currentVendorRecord && currentVendorRecord[vendorConfig.documentEditField] === true);
        if (!selectedDocument || !canEdit || !button) return;
        if (button.getAttribute('data-confirming') !== 'true') {
            button.setAttribute('data-confirming', 'true');
            button.textContent = 'Confirm remove';
            window.setTimeout(function () {
                if (button.getAttribute('data-confirming') === 'true') {
                    button.removeAttribute('data-confirming');
                    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6M14 11v6"/></svg>Remove document';
                }
            }, 5000);
            return;
        }

        var id = String(selectedDocument[noteConfig.idField] || '').replace(/[{}]/g, '');
        button.disabled = true;
        button.textContent = 'Removing…';
        try {
            await apiRequest({ type: 'DELETE', url: '/_api/' + noteConfig.entitySet + '(' + id + ')' });
            setDocumentFeedback('The document was removed from this vendor.', 'success');
            clearDocumentPreview();
            await loadVendorDocuments();
        } catch (error) {
            setDocumentFeedback('The document could not be removed. Refresh and retry, or contact support.', 'error');
            console.error('Vendor document removal failed.', error);
        } finally {
            button.disabled = false;
            button.removeAttribute('data-confirming');
            button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6M14 11v6"/></svg>Remove document';
            updateDocumentAccessUI();
        }
    }

    async function loadVendorDashboardData() {
        var apiUrl = '/_api/' + vendorConfig.entitySet + '?$select=' + getVendorSelectFields().join(',') +
            '&$orderby=' + vendorConfig.modifiedOnField + ' desc,' + vendorConfig.createdOnField + ' desc&$top=50';
        try {
            var response = await apiRequest({ type: 'GET', url: apiUrl, contentType: 'application/json', dataType: 'json' });
            // AGTRP140826++ An empty scoped read is not proof that no registration exists: it also happens when
            // agt_portalcontact was never written. Recover by login email and repair the link before giving up.
            if (!response || !response.value || !response.value.length) {
                var recoveredRecord = await recoverVendorByLoginEmail();
                if (recoveredRecord) {
                    // No link repair is attempted: write on agt_vendor is Contact-scoped through the very
                    // lookup being set, so it can only ever be written inside a create payload. This recovery
                    // keeps the workspace fully usable for rows that were saved without it.
                    response = { value: [recoveredRecord] };
                } else {
                    currentVendorRecord = null;
                    currentVendorId = '';
                    renderEmptyState();
                    updateDocumentAccessUI();
                    renderDocumentList();
                    renderAccountVendor();
                    return;
                }
            }
            // AGTRP140826--
            var serverIdentity = getServerVendorIdentity();
            currentVendorRecord = response.value[0];
            if (serverIdentity) {
                currentVendorRecord = response.value.filter(function (record) {
                    var recordId = String(record[vendorConfig.idField] || '').replace(/[{}]/g, '');
                    return serverIdentity.id && recordId.toLowerCase() === serverIdentity.id.toLowerCase();
                })[0] || response.value.filter(function (record) {
                    return serverIdentity.name && String(record[vendorConfig.nameField] || '').trim().toLowerCase() === serverIdentity.name.toLowerCase();
                })[0] || currentVendorRecord;
                currentVendorRecord[vendorConfig.documentEditField] = serverIdentity.documentEdit;
            }
            currentVendorId = String(currentVendorRecord[vendorConfig.idField] || '').replace(/[{}]/g, '');
            updateDocumentAccessUI();
            renderAccountVendor();
            try {
                var count = await loadDocumentCount(currentVendorId);
                renderVendor(currentVendorRecord, Number(count));
            } catch (documentCountError) {
                renderVendor(currentVendorRecord, null);
            }
            if (getWorkspaceViewFromLocation() === 'documents') loadVendorDocuments();
        } catch (error) {
            currentVendorRecord = null;
            currentVendorId = '';
            renderEmptyState('We could not load your vendor information. Refresh the page or try again shortly.');
            updateDocumentAccessUI();
            renderAccountVendor();
        }
    }

    // AGTRP090926++ Document section: staged removal, and one button for both rounds.
    //
    // WHY. Remove document used to DELETE the Note the moment it was confirmed. So when AP reopened
    // the document section for a correction, the vendor removed a file, the file vanished, and then
    // nothing else happened: the submit button only enabled when new files were queued, and
    // agt_documentedit stayed true, so the record never locked and AP was never told.
    //
    // WHAT CHANGES. Remove now only MARKS the document. Nothing leaves Dataverse until the vendor
    // presses the same submit button, which reads "Update and submit" once the vendor already has
    // documents. That one click deletes the marked Notes, uploads anything queued, and then runs the
    // identical tail the first-time upload runs: agt_documentedit -> false, the submission flow
    // notification, and the confirmation dialog. Internally nothing about the upload path moved.
    //
    // HOW. Every change is additive. The four existing functions are captured into base variables
    // and wrapped, so not one line of their original bodies is edited, reordered or deleted. This
    // block sits directly above the $(function () { ... }) registration on purpose: the wrappers must
    // exist before the click handlers below bind to them.

    var DOC_SUBMIT_LABEL_FIRST = 'Upload all and submit';
    var DOC_SUBMIT_LABEL_UPDATE = 'Update and submit';
    var DOC_REMOVE_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6M14 11v6"/></svg>';
    var DOC_UNDO_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 14 4 9l5-5M4 9h9a7 7 0 0 1 0 14H7"/></svg>';
    var documentSubmitBusy = false;

    function normalizeDocumentId(value) {
        return String(value || '').replace(/[{}]/g, '').toLowerCase();
    }

    function documentIsMarkedForRemoval(documentRow) {
        var id = normalizeDocumentId(documentRow && documentRow[noteConfig.idField]);
        return !!id && pendingDocumentRemovals.indexOf(id) >= 0;
    }

    function vendorCanChangeDocuments() {
        return !!(currentVendorRecord &&
            isVendorRegistrationComplete(currentVendorRecord) &&
            currentVendorRecord[vendorConfig.documentEditField] === true);
    }

    // A mark only means anything while the Note is still in the library. Drop marks for rows that
    // are gone (already deleted, or a different vendor loaded), otherwise a stale id would keep the
    // submit button enabled with nothing left to do.
    function reconcilePendingRemovals() {
        var liveIds = currentDocuments.map(function (row) { return normalizeDocumentId(row[noteConfig.idField]); });
        pendingDocumentRemovals = pendingDocumentRemovals.filter(function (id) { return liveIds.indexOf(id) >= 0; });
    }

    // First round reads "Upload all and submit". Every later round - which is the only time a vendor
    // has something to remove - reads "Update and submit".
    function documentSubmitIsUpdateRound() {
        return pendingDocumentRemovals.length > 0 || currentDocuments.length > 0;
    }

    function decorateDocumentRemovalMarks() {
        var list = document.getElementById('vendorDocumentList');
        if (!list) return;
        Array.prototype.forEach.call(list.querySelectorAll('.vd2-document-row'), function (row) {
            var id = normalizeDocumentId(row.getAttribute('data-document-id'));
            var marked = !!id && pendingDocumentRemovals.indexOf(id) >= 0;
            row.classList.toggle('is-pending-removal', marked);
            var action = row.querySelector('.vd2-document-row-action');
            if (action) action.textContent = marked ? 'Marked for removal' : 'Preview';
        });
    }

    function updateDocumentRemoveButton() {
        var button = document.getElementById('vendorDeleteDocument');
        if (!button) return;
        var marked = documentIsMarkedForRemoval(selectedDocument);
        button.setAttribute('data-removal-marked', marked ? 'true' : 'false');
        button.innerHTML = marked ? DOC_UNDO_ICON + 'Undo remove' : DOC_REMOVE_ICON + 'Remove document';
    }

    // Relabels the submit button and adds the one case the base rule does not know about: a vendor
    // who only removed a file, and queued nothing, must still be able to submit. Every other
    // condition the base function applies is mirrored here rather than bypassed.
    function applyDocumentSubmitState() {
        var button = document.getElementById('vendorWorkspaceUploadButton');
        if (!button || documentSubmitBusy) return;
        button.textContent = documentSubmitIsUpdateRound() ? DOC_SUBMIT_LABEL_UPDATE : DOC_SUBMIT_LABEL_FIRST;
        if (!pendingDocumentRemovals.length || !vendorCanChangeDocuments()) return;
        var typeSelect = document.getElementById('vendorWorkspaceDocumentType');
        var uploadRunning = workspaceUploadQueue.some(function (item) { return item.status === 'uploading'; });
        var filesReady = getWorkspaceFiles().length > 0 &&
            workspaceUploadQueue.some(function (item) { return item.status !== 'success'; });
        if (uploadRunning) return;
        if (filesReady && !(typeSelect && typeSelect.value)) return;
        button.disabled = false;
    }

    function refreshDocumentRemovalUi() {
        decorateDocumentRemovalMarks();
        updateDocumentRemoveButton();
        applyDocumentSubmitState();
    }

    // Replaces the old immediate delete. The Note is untouched here; only the mark moves.
    function toggleDocumentRemovalMark() {
        if (!selectedDocument || !vendorCanChangeDocuments()) return;
        var id = normalizeDocumentId(selectedDocument[noteConfig.idField]);
        if (!id) return;
        var position = pendingDocumentRemovals.indexOf(id);
        if (position >= 0) {
            pendingDocumentRemovals.splice(position, 1);
            setDocumentFeedback('Removal cancelled. This document stays on your vendor record.', 'neutral');
        } else {
            pendingDocumentRemovals.push(id);
            setDocumentFeedback('Marked for removal. Click ' + DOC_SUBMIT_LABEL_UPDATE + ' to apply your changes.', 'neutral');
        }
        updateWorkspaceUploadAvailability();
    }

    // Deletes the marked Notes one at a time. A row that is already gone counts as removed; anything
    // else stops the run and keeps the remaining marks so the vendor can retry without re-marking.
    async function deleteMarkedDocuments() {
        var removed = 0;
        while (pendingDocumentRemovals.length) {
            var noteId = pendingDocumentRemovals[0];
            try {
                await apiRequest({ type: 'DELETE', url: '/_api/' + noteConfig.entitySet + '(' + noteId + ')' });
            } catch (removalError) {
                if (getApiStatus(removalError) !== 404) throw removalError;
            }
            pendingDocumentRemovals.shift();
            removed += 1;
        }
        return removed;
    }

    var baseRenderDocumentList = renderDocumentList;
    renderDocumentList = function () {
        baseRenderDocumentList();
        reconcilePendingRemovals();
        decorateDocumentRemovalMarks();
    };

    var baseUpdateWorkspaceUploadAvailability = updateWorkspaceUploadAvailability;
    updateWorkspaceUploadAvailability = function () {
        baseUpdateWorkspaceUploadAvailability();
        refreshDocumentRemovalUi();
    };

    var baseRemoveSelectedDocument = removeSelectedDocument;
    removeSelectedDocument = function () { return toggleDocumentRemovalMark(); };

    var baseUploadWorkspaceDocuments = uploadWorkspaceDocuments;
    uploadWorkspaceDocuments = async function () {
        // No marks means this is the first-time upload, which is left exactly as it was.
        if (!pendingDocumentRemovals.length) return baseUploadWorkspaceDocuments();

        var button = document.getElementById('vendorWorkspaceUploadButton');
        var type = document.getElementById('vendorWorkspaceDocumentType');
        var queuedFiles = workspaceUploadQueue.some(function (item) { return item.status !== 'success'; });
        if (!vendorCanChangeDocuments() || !currentVendorId) return;

        // Guard, not a request: removing every file and submitting would lock the vendor out with an
        // empty document set and no way back except AP reopening the section again.
        if (!queuedFiles && pendingDocumentRemovals.length >= currentDocuments.length) {
            setDocumentFeedback('At least one document must stay on the record. Add a replacement file before you submit.', 'error');
            return;
        }
        if (queuedFiles && !(type && type.value)) {
            setDocumentFeedback('Choose a document type for the files you added.', 'error');
            return;
        }

        documentSubmitBusy = true;
        if (button) {
            button.disabled = true;
            button.textContent = 'Removing…';
        }
        setDocumentFeedback('Removing the documents you marked…', 'neutral');
        try {
            await deleteMarkedDocuments();
        } catch (removalError) {
            var removalStatus = getApiStatus(removalError);
            setDocumentFeedback('The marked documents could not be removed. Refresh and retry, or contact support.' + (removalStatus ? ' Reference: DOC-' + removalStatus + '.' : ''), 'error');
            console.error('Vendor document removal failed.', removalError);
            documentSubmitBusy = false;
            try { await loadVendorDocuments(); } catch (refreshError) { console.warn('Document refresh after a failed removal did not complete.', refreshError); }
            updateDocumentAccessUI();
            return;
        }
        documentSubmitBusy = false;

        // Files queued as well: hand straight back to the untouched upload routine, which already
        // writes the flag, notifies the flow and shows the dialog.
        if (queuedFiles) {
            clearDocumentPreview();
            return baseUploadWorkspaceDocuments();
        }

        // Removals only. Mirror the tail of uploadWorkspaceDocuments exactly so the lock, the
        // notification and the dialog behave the same way in both rounds.
        try {
            var flagUpdate = {};
            flagUpdate[vendorConfig.documentEditField] = false;
            await apiRequest({
                type: 'PATCH',
                url: '/_api/' + vendorConfig.entitySet + '(' + currentVendorId + ')',
                contentType: 'application/json',
                data: JSON.stringify(flagUpdate)
            });
            currentVendorRecord[vendorConfig.documentEditField] = false;
            if (type) type.value = '';
            clearDocumentPreview();
            setDocumentFeedback('Your document changes are submitted. You will be updated for further process.', 'success');
            notifySubmissionFlow();
            showSubmittedDialog();
            await loadVendorDocuments();
            updateDocumentAccessUI();
        } catch (submitError) {
            var submitStatus = getApiStatus(submitError);
            setDocumentFeedback('The documents were removed but the update could not be submitted. Refresh and retry, or contact support.' + (submitStatus ? ' Reference: DOC-' + submitStatus + '.' : ''), 'error');
            console.error('Vendor document update submit failed.', submitError);
            try { await loadVendorDocuments(); } catch (refreshError) { console.warn('Document refresh after a failed update did not complete.', refreshError); }
            updateDocumentAccessUI();
        }
    };
    // AGTRP090926--

    $(function () {
        if (!document.getElementById('vendorDashboardRoot') || !window.webapi) return;
        renderNotification('');
        if (!requiredConfigurationIsAvailable()) {
            console.error('Vendor Portal Configuration is incomplete. Review the Vendor Portal Configuration web template.');
            renderEmptyState('The portal environment mapping is incomplete. Contact the portal administrator.');
            return;
        }

        document.querySelectorAll('[data-vendor-workspace-view]').forEach(function (control) {
            control.addEventListener('click', function (event) {
                event.preventDefault();
                showWorkspaceView(control.getAttribute('data-vendor-workspace-view'), true);
            });
        });
        window.addEventListener('popstate', function () { showWorkspaceView(getWorkspaceViewFromLocation(), false); });
        window.addEventListener('hashchange', function () { showWorkspaceView(getWorkspaceViewFromLocation(), false); });
        window.addEventListener('message', function (event) {
            if (event.origin !== window.location.origin || !event.data) return;
            if (event.data.type === 'vendor-portal:vendor-saved' || event.data.type === 'vendor-portal:documents-updated') {
                loadVendorDashboardData();
                if (event.data.type === 'vendor-portal:vendor-saved' && event.data.openDocuments === true) showWorkspaceView('documents', true);
            }
        });

        var refresh = document.getElementById('vendorRefreshDocuments');
        var files = document.getElementById('vendorWorkspaceFiles');
        var documentType = document.getElementById('vendorWorkspaceDocumentType');
        var upload = document.getElementById('vendorWorkspaceUploadButton');
        var remove = document.getElementById('vendorDeleteDocument');
        if (refresh) refresh.addEventListener('click', loadVendorDocuments);
        if (files) files.addEventListener('change', queueWorkspaceFiles);
        if (documentType) documentType.addEventListener('change', updateWorkspaceUploadAvailability);
        if (upload) upload.addEventListener('click', uploadWorkspaceDocuments);
        if (remove) remove.addEventListener('click', removeSelectedDocument);

        showWorkspaceView(getWorkspaceViewFromLocation(), false);
        loadVendorDashboardData();
    });
})(window.jQuery);
// AGTRP120826--
