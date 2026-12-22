const themeBtn = document.getElementById('theme-toggle-btn');

function setTheme(mode) {
    document.documentElement.setAttribute('data-theme', mode);
    const chromeColor = document.querySelector('meta[name="theme-color"]:not([media])');
    if (chromeColor) chromeColor.content = getComputedStyle(document.body).backgroundColor;
    try { localStorage.setItem('theme', mode); } catch (e) { /* ignore */ }
}

if (themeBtn) {
    themeBtn.setAttribute('aria-pressed', String(document.documentElement.dataset.theme === 'dark'));
    themeBtn.addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme');
        themeBtn.setAttribute('aria-pressed', String(current !== 'dark'));
        setTheme(current === 'dark' ? 'light' : 'dark');
    });
}

// ---------------------------------------------------------------------------
// Contact dialog
// ---------------------------------------------------------------------------
const contactDialog = document.getElementById('contact-dialog');
const contactForm = document.getElementById('contact-form');
const contactSuccess = document.getElementById('contact-success');
const contactClose = document.getElementById('contact-close');
const contactSuccessClose = document.getElementById('contact-success-close');
const contactSubmit = document.getElementById('contact-submit');
const contactStatus = document.getElementById('contact-status');
const contactSubjectField = document.getElementById('contact-subject');
const openContactButtons = document.querySelectorAll('[data-open-contact]');

function resetContactForm() {
    contactForm.hidden = false;
    contactSuccess.hidden = true;
    contactSubmit.disabled = false;
    contactSubmit.textContent = 'Send message';
    contactStatus.textContent = '';
    contactStatus.classList.remove('is-error');
}

function openContactDialog(event) {
    if (!contactDialog) return;
    resetContactForm();

    // Buttons can pre-select a topic, e.g. data-topic="Website"
    const topic = event && event.currentTarget && event.currentTarget.dataset
        ? event.currentTarget.dataset.topic : '';
    if (topic) {
        const radio = document.querySelector('input[name="topic"][value="' + topic + '"]');
        if (radio) {
            radio.checked = true;
            radio.dispatchEvent(new Event('change'));
        }
    }
    contactDialog.showModal();
    const nameField = document.getElementById('contact-name');
    if (nameField) nameField.focus();
}

function closeContactDialog() {
    if (contactDialog && contactDialog.open) contactDialog.close();
}

openContactButtons.forEach((btn) => btn.addEventListener('click', openContactDialog));
if (contactClose) contactClose.addEventListener('click', closeContactDialog);
if (contactSuccessClose) contactSuccessClose.addEventListener('click', closeContactDialog);

if (contactDialog) {
    // Close on backdrop click
    contactDialog.addEventListener('click', (event) => {
        const rect = contactDialog.getBoundingClientRect();
        const inDialog = rect.top <= event.clientY && event.clientY <= rect.top + rect.height
            && rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
        if (!inDialog) closeContactDialog();
    });
}

// Keep the hidden "subject" field in sync with the chosen topic, and ask
// project briefs for what helps most (the app idea, audience and timing)
const contactMessageField = document.getElementById('contact-message');
const defaultMessageHint = contactMessageField ? contactMessageField.placeholder : '';
const projectMessageHint = 'What are you building, who is it for, and when do you need it? A rough budget helps too.';
document.querySelectorAll('input[name="topic"]').forEach((radio) => {
    radio.addEventListener('change', () => {
        if (contactSubjectField) {
            contactSubjectField.value = 'tappStudio: ' + radio.value;
        }
        if (contactMessageField) {
            contactMessageField.placeholder = radio.value === 'New project' ? projectMessageHint : defaultMessageHint;
        }
    });
});

if (contactForm) {
    contactForm.addEventListener('submit', async (event) => {
        event.preventDefault();

        const accessKeyField = contactForm.querySelector('input[name="access_key"]');
        const accessKey = accessKeyField ? accessKeyField.value : '';
        const name = document.getElementById('contact-name').value;
        const email = document.getElementById('contact-email').value;
        const message = document.getElementById('contact-message').value;

        contactSubmit.disabled = true;
        contactSubmit.textContent = 'Sending…';
        contactStatus.textContent = '';
        contactStatus.classList.remove('is-error');

        if (!accessKey) {
            // Not configured yet: fail gracefully with a mailto fallback.
            showContactError(name, email, message, 'The contact form isn\'t wired up yet.');
            return;
        }

        try {
            const formData = new FormData(contactForm);
            const response = await fetch('https://api.web3forms.com/submit', {
                method: 'POST',
                headers: { Accept: 'application/json' },
                body: formData,
            });
            const result = await response.json();

            if (result.success) {
                contactForm.hidden = true;
                contactSuccess.hidden = false;
            } else {
                showContactError(name, email, message, result.message || 'Something went wrong.');
            }
        } catch (err) {
            showContactError(name, email, message, 'Could not reach the server.');
        }
    });
}

function showContactError(name, email, message, reason) {
    const mailBody = encodeURIComponent(
        (message || '') + '\n\n- ' + (name || '') + (email ? ' (' + email + ')' : '')
    );
    const mailtoHref = 'mailto:tappstudio.in@gmail.com?subject=' + encodeURIComponent('tappStudio inquiry') + '&body=' + mailBody;

    contactStatus.classList.add('is-error');
    const fallback = document.createElement('a');
    fallback.href = mailtoHref;
    fallback.textContent = 'email me directly';
    contactStatus.replaceChildren(reason + ' Please ', fallback, ' instead.');
    contactSubmit.disabled = false;
    contactSubmit.textContent = 'Send message';
}
