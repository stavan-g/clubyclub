const menuToggle = document.querySelector('[data-menu-toggle]');
const mobileMenu = document.querySelector('[data-mobile-menu]');
document.querySelector('[data-year]').textContent = new Date().getFullYear();
function closeMenu() {
  menuToggle.setAttribute('aria-expanded', 'false');
  menuToggle.setAttribute('aria-label', 'Open menu');
  mobileMenu.hidden = true;
}
menuToggle.addEventListener('click', () => {
  const open = menuToggle.getAttribute('aria-expanded') !== 'true';
  menuToggle.setAttribute('aria-expanded', String(open));
  menuToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  mobileMenu.hidden = !open;
});
mobileMenu.querySelectorAll('a').forEach((link) => link.addEventListener('click', closeMenu));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !mobileMenu.hidden) { closeMenu(); menuToggle.focus(); }
});
window.matchMedia('(min-width: 801px)').addEventListener('change', closeMenu);
const personaButtons = document.querySelectorAll('[data-persona]');
const emailInput = document.querySelector('#email');
const roleChoice = document.querySelector('[data-role-choice]');
const roleSelect = document.querySelector('#role');
function setPersona(persona) {
  personaButtons.forEach((button) => {
    const active = button.dataset.persona === persona;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  roleChoice.hidden = persona !== 'find_role';
  roleSelect.required = persona === 'find_role';
  if (persona !== 'find_role') roleSelect.value = '';
}
personaButtons.forEach((button) => button.addEventListener('click', () => setPersona(button.dataset.persona)));

const signupForm = document.querySelector('[data-signup-form]');
const toast = document.querySelector('[data-toast]');
const toastIcon = document.querySelector('[data-toast-icon]');
const toastTitle = document.querySelector('[data-toast-title]');
const toastMessage = document.querySelector('[data-toast-message]');
const submitButton = document.querySelector('[data-submit-button]');
let toastTimer;

function showToast({ title, message, error = false }) {
  toastIcon.textContent = error ? '!' : '';
  const status = document.querySelector('[data-signup-message]');
  status.textContent = title + ' ' + message;
  status.classList.toggle('error', error);
  toastTitle.textContent = title;
  toastMessage.textContent = message;
  toast.classList.toggle('error', error);
  toast.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 4800);
}

signupForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!signupForm.reportValidity()) return;

  const endpoint = window.CLUBYCLUB_CONFIG?.waitlistEndpoint?.trim();
  if (!endpoint) {
    showToast({
      title: 'Signup is temporarily unavailable.',
      message: 'Please try again later or contact clubyclub.ops@gmail.com.',
      error: true,
    });
    return;
  }

  const activePersona = document.querySelector('[data-persona].active');
  const payload = new URLSearchParams({
    email: emailInput.value.trim(),
    intent: activePersona?.dataset.persona || 'waitlist',
    role: roleSelect.value,
    client_time: new Date().toISOString(),
    user_agent: navigator.userAgent,
    company: signupForm.elements.company.value,
  });

  submitButton.disabled = true;
  submitButton.firstChild.textContent = 'Saving… ';

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: payload,
    });
    const result = await response.json();

    if (result.status === 'duplicate_24h') {
      showToast({
        title: 'You’re already on the list.',
        message: 'We already have this email for that role from the last 24 hours.',
      });
      return;
    }

    if (result.status === 'email_sent') {
      signupForm.reset();
      setPersona('waitlist');
      showToast({
        title: 'You’re on the list.',
        message: 'Your signup was saved. Check your inbox for confirmation.',
      });
      return;
    }

    if (['quota_reserved_for_summary', 'quota_exceeded', 'email_failed', 'sender_mismatch'].includes(result.status)) {
      signupForm.reset();
      setPersona('waitlist');
      showToast({
        title: 'Your signup was saved.',
        message: 'We could not send the confirmation email right now, but your place was saved.',
      });
      return;
    }

    if (['email_invalid', 'invalid_intent', 'invalid_role'].includes(result.status)) {
      showToast({
        title: 'Please check your details.',
        message: result.status === 'email_invalid' ? 'Enter a valid email address and try again.' : 'Please choose a valid signup option.',
        error: true,
      });
      return;
    }

    if (result.status === 'spam_blocked') {
      showToast({
        title: 'We couldn’t save that signup.',
        message: 'Please try again without filling hidden fields.',
        error: true,
      });
      return;
    }

    showToast({
      title: 'We couldn’t confirm your signup.',
      message: 'Please try again or email clubyclub.ops@gmail.com.',
      error: true,
    });
  } catch (error) {
    showToast({
      title: 'We couldn’t save your signup.',
      message: 'Please try again in a moment or email clubyclub.ops@gmail.com.',
      error: true,
    });
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = 'Save my interest';
  }
});
