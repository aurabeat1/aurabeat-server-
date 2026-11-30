export const AUTH_UI_STYLES = `
/* === AuraBeat Mandatory Auth Gate & 12-Screen Account Hub === */
.ab-gate-overlay {
  position: fixed; inset: 0; z-index: 9500;
  background: radial-gradient(circle at 20% 20%, rgba(255, 178, 125, 0.14), transparent 45%),
              radial-gradient(circle at 80% 80%, rgba(16, 185, 129, 0.10), transparent 45%),
              #090a0f;
  display: flex; align-items: center; justify-content: center;
  padding: 20px; overflow-y: auto;
  transition: opacity 0.25s ease;
}
.ab-gate-overlay.hidden { display: none; }
.ab-auth-card {
  width: 100%; max-width: 440px;
  background: rgba(18, 20, 28, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 24px; padding: 32px 28px;
  box-shadow: 0 28px 70px rgba(0, 0, 0, 0.72);
  backdrop-filter: blur(22px);
  animation: abFadeUp 0.28s ease;
}
@keyframes abFadeUp {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
.ab-brand-row {
  display: flex; align-items: center; gap: 10px; margin-bottom: 18px;
}
.ab-brand-badge {
  width: 38px; height: 38px; border-radius: 12px;
  background: linear-gradient(135deg, #ffb27d, #ff8a5b);
  color: #111; font-weight: 900; font-size: 18px;
  display: flex; align-items: center; justify-content: center;
}
.ab-brand-name { font-size: 18px; font-weight: 800; color: #fff; letter-spacing: -0.02em; }
.ab-title { font-size: 26px; font-weight: 800; color: #fff; margin: 0 0 6px; letter-spacing: -0.02em; }
.ab-subtitle { font-size: 14px; color: var(--text-secondary); margin: 0 0 22px; line-height: 1.5; }
.ab-screen { display: none; }
.ab-screen.active { display: block; }
.ab-oauth-btn {
  width: 100%; display: flex; align-items: center; justify-content: center; gap: 10px;
  padding: 12px 16px; border-radius: 12px; font-size: 14px; font-weight: 700;
  text-decoration: none; cursor: pointer; transition: transform 0.15s ease, opacity 0.15s ease;
  margin-bottom: 10px; border: 1px solid transparent; box-sizing: border-box;
}
.ab-oauth-btn:hover { transform: translateY(-1px); }
.ab-oauth-google { background: #ffffff; color: #1f1f1f; border-color: #dadce0; }
.ab-oauth-github { background: #24292f; color: #ffffff; border-color: rgba(255,255,255,0.16); }
.ab-primary-btn {
  width: 100%; padding: 12px 16px; border-radius: 12px; border: none;
  background: linear-gradient(135deg, #ffb27d, #ff8a5b); color: #121216;
  font-size: 14px; font-weight: 800; cursor: pointer; margin-top: 6px;
}
.ab-primary-btn:disabled { opacity: 0.6; cursor: wait; }
.ab-secondary-btn {
  width: 100%; padding: 11px 16px; border-radius: 12px;
  background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12);
  color: #fff; font-size: 13px; font-weight: 700; cursor: pointer; margin-top: 8px;
}
.ab-danger-btn {
  width: 100%; padding: 11px 16px; border-radius: 12px;
  background: rgba(239,68,68,0.16); border: 1px solid rgba(239,68,68,0.45);
  color: #fca5a5; font-size: 13px; font-weight: 700; cursor: pointer; margin-top: 8px;
}
.ab-divider {
  display: flex; align-items: center; gap: 10px; margin: 16px 0;
  color: var(--text-muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em;
}
.ab-divider::before, .ab-divider::after {
  content: ""; flex: 1; height: 1px; background: rgba(255,255,255,0.1);
}
.ab-field { margin-bottom: 12px; text-align: left; }
.ab-field label { display: block; font-size: 12px; font-weight: 600; color: var(--text-secondary); margin-bottom: 5px; }
.ab-field input {
  width: 100%; box-sizing: border-box; padding: 11px 13px; border-radius: 10px;
  background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.14);
  color: #fff; font-size: 14px; outline: none;
}
.ab-field input:focus { border-color: #ffb27d; }
.ab-alert {
  padding: 10px 12px; border-radius: 10px; font-size: 13px; line-height: 1.4;
  margin-bottom: 14px; display: none;
}
.ab-alert.error { display: block; background: rgba(239,68,68,0.14); border: 1px solid rgba(239,68,68,0.4); color: #fecaca; }
.ab-alert.success { display: block; background: rgba(16,185,129,0.14); border: 1px solid rgba(16,185,129,0.4); color: #a7f3d0; }
.ab-link-row {
  display: flex; justify-content: space-between; align-items: center; gap: 8px;
  margin-top: 14px; font-size: 13px; color: var(--text-secondary); flex-wrap: wrap;
}
.ab-link-btn {
  background: none; border: none; color: #ffb27d; font-weight: 700;
  font-size: 13px; cursor: pointer; padding: 0;
}
.ab-tabs {
  display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 16px;
}
.ab-tab {
  padding: 7px 11px; border-radius: 9999px; border: 1px solid rgba(255,255,255,0.12);
  background: rgba(255,255,255,0.04); color: var(--text-secondary);
  font-size: 12px; font-weight: 700; cursor: pointer;
}
.ab-tab.active { background: rgba(255,178,125,0.18); border-color: #ffb27d; color: #ffb27d; }
.ab-list-item {
  display: flex; justify-content: space-between; align-items: center; gap: 10px;
  padding: 11px 12px; border-radius: 12px;
  background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08);
  margin-bottom: 8px; font-size: 13px;
}
.ab-mini-btn {
  padding: 6px 10px; border-radius: 8px; font-size: 12px; font-weight: 700; cursor: pointer;
  background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.14); color: #fff;
}
`;

export const AUTH_UI_HTML = `
  <!-- Mandatory Authentication Gate (Screens 1-7) -->
  <div class="ab-gate-overlay" id="aurabeat-auth-gate" role="dialog" aria-modal="true" aria-labelledby="ab-gate-heading">
    <div class="ab-auth-card">
      <div class="ab-brand-row">
        <div class="ab-brand-badge">♫</div>
        <div class="ab-brand-name">AuraBeat</div>
      </div>

      <div id="ab-gate-alert" class="ab-alert" role="alert"></div>

      <!-- Screen 1: Welcome / Sign In -->
      <div class="ab-screen active" id="ab-screen-welcome">
        <h1 class="ab-title" id="ab-gate-heading">Welcome to AuraBeat</h1>
        <p class="ab-subtitle">Sign in to unlock your music experience.</p>

        <a href="/api/auth/google/login" class="ab-oauth-btn ab-oauth-google" aria-label="Continue with Google">
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/></svg>
          <span>Continue with Google</span>
        </a>

        <a href="/api/auth/github/login" class="ab-oauth-btn ab-oauth-github" aria-label="Continue with GitHub">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"/></svg>
          <span>Continue with GitHub</span>
        </a>

        <div class="ab-divider">or</div>

        <button type="button" class="ab-primary-btn" onclick="abShowScreen('register')">Create New Account</button>
        <button type="button" class="ab-secondary-btn" onclick="abShowScreen('login')">Already have an account? Sign In</button>
        <button type="button" class="ab-secondary-btn" id="ab-continue-home-btn" onclick="abContinueToHome()">Done / Go to Home</button>
      </div>

      <!-- Screen 2/3: Email & Password Sign In -->
      <div class="ab-screen" id="ab-screen-login">
        <h2 class="ab-title" style="font-size:22px;">Sign In</h2>
        <p class="ab-subtitle">Enter your AuraBeat email and password.</p>
        <form onsubmit="return abSubmitLogin(event)">
          <div class="ab-field">
            <label for="ab-login-email">Email Address</label>
            <input id="ab-login-email" type="email" required autocomplete="email" placeholder="you@example.com">
          </div>
          <div class="ab-field">
            <label for="ab-login-password">Password</label>
            <input id="ab-login-password" type="password" required autocomplete="current-password" placeholder="Enter your password">
          </div>
          <button type="submit" class="ab-primary-btn" id="ab-login-submit">Sign In</button>
        </form>
        <div class="ab-link-row">
          <button type="button" class="ab-link-btn" onclick="abShowScreen('forgot')">Forgot Password?</button>
          <button type="button" class="ab-link-btn" onclick="abShowScreen('welcome')">Back</button>
        </div>
      </div>

      <!-- Screen 4: Create New Account -->
      <div class="ab-screen" id="ab-screen-register">
        <h2 class="ab-title" style="font-size:22px;">Create New Account</h2>
        <p class="ab-subtitle">One AuraBeat account for Google, GitHub, and email sign-in.</p>
        <form onsubmit="return abSubmitRegister(event)">
          <div class="ab-field">
            <label for="ab-reg-name">Full Name</label>
            <input id="ab-reg-name" type="text" required autocomplete="name" placeholder="Alex Rivera">
          </div>
          <div class="ab-field">
            <label for="ab-reg-email">Email Address</label>
            <input id="ab-reg-email" type="email" required autocomplete="email" placeholder="you@example.com">
          </div>
          <div class="ab-field">
            <label for="ab-reg-password">Password (8+ chars, upper, lower, number)</label>
            <input id="ab-reg-password" type="password" required autocomplete="new-password" placeholder="Create a strong password">
          </div>
          <div class="ab-field">
            <label for="ab-reg-confirm">Confirm Password</label>
            <input id="ab-reg-confirm" type="password" required autocomplete="new-password" placeholder="Repeat password">
          </div>
          <button type="submit" class="ab-primary-btn" id="ab-reg-submit">Create Account</button>
        </form>
        <div class="ab-link-row">
          <button type="button" class="ab-link-btn" onclick="abShowScreen('login')">Already have an account? Sign In</button>
          <button type="button" class="ab-link-btn" onclick="abShowScreen('welcome')">Back</button>
        </div>
      </div>

      <!-- Screen 5: Email Verification -->
      <div class="ab-screen" id="ab-screen-verify">
        <h2 class="ab-title" style="font-size:22px;">Verify Your Email</h2>
        <p class="ab-subtitle">Enter the verification token sent to your email address to activate your account.</p>
        <form onsubmit="return abSubmitVerify(event)">
          <div class="ab-field">
            <label for="ab-verify-token">Verification Token</label>
            <input id="ab-verify-token" type="text" required placeholder="Paste verification token">
          </div>
          <button type="submit" class="ab-primary-btn" id="ab-verify-submit">Verify Email</button>
        </form>
        <div class="ab-link-row">
          <button type="button" class="ab-link-btn" onclick="abResendVerification()">Resend Verification</button>
          <button type="button" class="ab-link-btn" onclick="abShowScreen('login')">Back to Sign In</button>
        </div>
      </div>

      <!-- Screen 6: Forgot Password -->
      <div class="ab-screen" id="ab-screen-forgot">
        <h2 class="ab-title" style="font-size:22px;">Forgot Password</h2>
        <p class="ab-subtitle">Request a secure password reset token for your email.</p>
        <form onsubmit="return abSubmitForgot(event)">
          <div class="ab-field">
            <label for="ab-forgot-email">Email Address</label>
            <input id="ab-forgot-email" type="email" required autocomplete="email" placeholder="you@example.com">
          </div>
          <button type="submit" class="ab-primary-btn" id="ab-forgot-submit">Send Reset Instructions</button>
        </form>
        <div class="ab-link-row">
          <button type="button" class="ab-link-btn" onclick="abShowScreen('reset')">Have a reset token?</button>
          <button type="button" class="ab-link-btn" onclick="abShowScreen('login')">Back</button>
        </div>
      </div>

      <!-- Screen 7: Reset Password -->
      <div class="ab-screen" id="ab-screen-reset">
        <h2 class="ab-title" style="font-size:22px;">Reset Password</h2>
        <p class="ab-subtitle">Enter your reset token and choose a new password.</p>
        <form onsubmit="return abSubmitReset(event)">
          <div class="ab-field">
            <label for="ab-reset-token">Reset Token</label>
            <input id="ab-reset-token" type="text" required placeholder="Paste reset token">
          </div>
          <div class="ab-field">
            <label for="ab-reset-pass">New Password</label>
            <input id="ab-reset-pass" type="password" required autocomplete="new-password" placeholder="8+ chars, upper, lower, number">
          </div>
          <div class="ab-field">
            <label for="ab-reset-confirm">Confirm New Password</label>
            <input id="ab-reset-confirm" type="password" required autocomplete="new-password" placeholder="Repeat new password">
          </div>
          <button type="submit" class="ab-primary-btn" id="ab-reset-submit">Update Password</button>
        </form>
        <div class="ab-link-row">
          <button type="button" class="ab-link-btn" onclick="abShowScreen('login')">Back to Sign In</button>
        </div>
      </div>
    </div>
  </div>

  <!-- Account Management Hub Modal (Screens 8-12) -->
  <div class="modal-overlay" id="aurabeat-account-modal" onclick="if(event.target===this)abCloseAccountHub()">
    <div class="modal-box" style="max-width:520px; max-height:86vh; overflow-y:auto;">
      <button class="modal-close-btn" onclick="abCloseAccountHub()">✕</button>
      <div style="font-size:20px; font-weight:800; color:#fff; margin-bottom:12px;">AuraBeat Account &amp; Security</div>

      <div class="ab-tabs">
        <button type="button" class="ab-tab active" data-ab-tab="profile" onclick="abSwitchAccountTab('profile')">Profile</button>
        <button type="button" class="ab-tab" data-ab-tab="sessions" onclick="abSwitchAccountTab('sessions')">Sessions</button>
        <button type="button" class="ab-tab" data-ab-tab="identities" onclick="abSwitchAccountTab('identities')">Linked Logins</button>
        <button type="button" class="ab-tab" data-ab-tab="logout" onclick="abSwitchAccountTab('logout')">Logout</button>
        <button type="button" class="ab-tab" data-ab-tab="delete" onclick="abSwitchAccountTab('delete')">Delete Account</button>
      </div>

      <div id="ab-hub-alert" class="ab-alert" role="alert"></div>

      <!-- Screen 8: Account Profile -->
      <div class="ab-screen active" id="ab-hub-profile">
        <form onsubmit="return abSaveProfile(event)">
          <div class="ab-field">
            <label for="ab-prof-name">Full Name</label>
            <input id="ab-prof-name" type="text" required>
          </div>
          <div class="ab-field">
            <label for="ab-prof-email">Verified Email</label>
            <input id="ab-prof-email" type="email" disabled>
          </div>
          <button type="submit" class="ab-primary-btn">Save Profile</button>
        </form>
      </div>

      <!-- Screen 9: Security & Sessions -->
      <div class="ab-screen" id="ab-hub-sessions">
        <div style="font-size:13px; color:var(--text-secondary); margin-bottom:10px;">Active Devices &amp; Sessions</div>
        <div id="ab-sessions-list"></div>
        <div style="font-size:13px; color:var(--text-secondary); margin:14px 0 8px;">Recent Security Events</div>
        <div id="ab-events-list"></div>
      </div>

      <!-- Screen 10: Linked Login Methods -->
      <div class="ab-screen" id="ab-hub-identities">
        <div id="ab-identities-list" style="margin-bottom:14px;"></div>
        <a href="/api/auth/google/login?link=1" class="ab-oauth-btn ab-oauth-google">Link Google Account</a>
        <a href="/api/auth/github/login?link=1" class="ab-oauth-btn ab-oauth-github">Link GitHub Account</a>
      </div>

      <!-- Screen 11: Logout Confirmation -->
      <div class="ab-screen" id="ab-hub-logout">
        <p style="font-size:13px; color:var(--text-secondary); margin-bottom:14px;">
          Sign out from this browser or revoke all active AuraBeat sessions across every device.
        </p>
        <button type="button" class="ab-secondary-btn" onclick="abLogoutCurrent()">Sign Out This Device</button>
        <button type="button" class="ab-danger-btn" onclick="abLogoutAll()">Logout From All Devices</button>
      </div>

      <!-- Screen 12: Account Deletion -->
      <div class="ab-screen" id="ab-hub-delete">
        <p style="font-size:13px; color:#fecaca; margin-bottom:14px;">
          Permanently delete your AuraBeat account, linked identities, and all active sessions. This cannot be undone.
        </p>
        <form onsubmit="return abDeleteAccount(event)">
          <div class="ab-field">
            <label for="ab-del-pass">Confirm Current Password (if set)</label>
            <input id="ab-del-pass" type="password" placeholder="Enter password to confirm">
          </div>
          <button type="submit" class="ab-danger-btn">Permanently Delete Account</button>
        </form>
      </div>
    </div>
  </div>
`;

export const AUTH_UI_SCRIPT = `
(function() {
  var abUser = null;
  var abPendingEmail = '';

  function el(id) { return document.getElementById(id); }
  function showAlert(boxId, msg, isSuccess) {
    var box = el(boxId);
    if (!box) return;
    if (!msg) { box.className = 'ab-alert'; box.innerText = ''; return; }
    box.className = 'ab-alert ' + (isSuccess ? 'success' : 'error');
    box.innerText = msg;
  }

  window.abShowScreen = function(name) {
    showAlert('ab-gate-alert', '');
    var screens = document.querySelectorAll('#aurabeat-auth-gate .ab-screen');
    screens.forEach(function(s) { s.classList.remove('active'); });
    var target = el('ab-screen-' + name);
    if (target) target.classList.add('active');
  };

  function setAuthenticatedState(user, shouldOpenAddons) {
    abUser = user;
    var gate = el('aurabeat-auth-gate');
    var signBtn = el('header-signin-btn');
    var pill = el('header-user-pill');
    if (user) {
      if (gate) gate.classList.add('hidden');
      if (signBtn) signBtn.style.display = 'none';
      if (pill) {
        pill.style.display = 'flex';
        pill.style.cursor = 'pointer';
        pill.onclick = function(ev) {
          if (ev.target && ev.target.tagName === 'BUTTON') return;
          abOpenAccountHub();
        };
      }
      if (el('header-user-email')) el('header-user-email').innerText = user.fullName || user.name || user.email;
      if (el('header-user-avatar')) el('header-user-avatar').innerText = (user.fullName || user.email || 'U')[0].toUpperCase();
      if (shouldOpenAddons && typeof window.switchPage === 'function') {
        window.switchPage('home');
      }
      if (window.location.search.indexOf('auth=success') !== -1 && window.history && window.history.replaceState) {
        window.history.replaceState(null, '', window.location.pathname + (window.location.hash || ''));
      }
    } else {
      if (gate) gate.classList.remove('hidden');
      if (signBtn) signBtn.style.display = 'flex';
      if (pill) pill.style.display = 'none';
      window.abShowScreen('welcome');
    }
  }

  async function apiJson(url, opts) {
    var res = await fetch(url, Object.assign({ credentials: 'same-origin' }, opts || {}));
    var data = await res.json().catch(function() { return {}; });
    if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
    return data;
  }

  window.abContinueToHome = async function() {
    var btn = el('ab-continue-home-btn');
    if (btn) btn.disabled = true;
    try {
      var data = await apiJson('/api/auth/guest', { method: 'POST' });
      setAuthenticatedState(data.user || { email: 'guest@aurabeat.app', fullName: 'Guest', provider: 'guest' }, true);
    } catch (_err) {
      var gate = el('aurabeat-auth-gate');
      if (gate) gate.classList.add('hidden');
      if (typeof window.switchPage === 'function') window.switchPage('home');
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  window.abSubmitLogin = async function(e) {
    e.preventDefault();
    var btn = el('ab-login-submit');
    if (btn) btn.disabled = true;
    showAlert('ab-gate-alert', '');
    try {
      var email = el('ab-login-email').value.trim();
      abPendingEmail = email;
      var data = await apiJson('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, password: el('ab-login-password').value })
      });
      setAuthenticatedState(data.user, true);
    } catch (err) {
      showAlert('ab-gate-alert', err.message, false);
      if (/verify your email/i.test(err.message)) window.abShowScreen('verify');
    } finally {
      if (btn) btn.disabled = false;
    }
    return false;
  };

  window.abSubmitRegister = async function(e) {
    e.preventDefault();
    var btn = el('ab-reg-submit');
    if (btn) btn.disabled = true;
    showAlert('ab-gate-alert', '');
    try {
      var email = el('ab-reg-email').value.trim();
      abPendingEmail = email;
      var data = await apiJson('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: el('ab-reg-name').value.trim(),
          email: email,
          password: el('ab-reg-password').value,
          confirmPassword: el('ab-reg-confirm').value
        })
      });
      window.abShowScreen('verify');
      if (data.verificationToken) {
        el('ab-verify-token').value = data.verificationToken;
        showAlert('ab-gate-alert', 'Account created! Verification token prefilled for verification.', true);
      } else {
        showAlert('ab-gate-alert', 'Account created! Check your email for the verification link.', true);
      }
    } catch (err) {
      showAlert('ab-gate-alert', err.message, false);
    } finally {
      if (btn) btn.disabled = false;
    }
    return false;
  };

  window.abSubmitVerify = async function(e) {
    e.preventDefault();
    showAlert('ab-gate-alert', '');
    try {
      var data = await apiJson('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: el('ab-verify-token').value.trim() })
      });
      setAuthenticatedState(data.user, true);
    } catch (err) {
      showAlert('ab-gate-alert', err.message, false);
    }
    return false;
  };

  window.abResendVerification = async function() {
    if (!abPendingEmail) { showAlert('ab-gate-alert', 'Enter your email on Sign In first.', false); return; }
    try {
      var data = await apiJson('/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: abPendingEmail })
      });
      if (data.verificationToken) el('ab-verify-token').value = data.verificationToken;
      showAlert('ab-gate-alert', 'Verification email re-issued.', true);
    } catch (err) {
      showAlert('ab-gate-alert', err.message, false);
    }
  };

  window.abSubmitForgot = async function(e) {
    e.preventDefault();
    try {
      var data = await apiJson('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: el('ab-forgot-email').value.trim() })
      });
      window.abShowScreen('reset');
      if (data.resetToken) el('ab-reset-token').value = data.resetToken;
      showAlert('ab-gate-alert', data.message || 'Password reset instructions issued.', true);
    } catch (err) {
      showAlert('ab-gate-alert', err.message, false);
    }
    return false;
  };

  window.abSubmitReset = async function(e) {
    e.preventDefault();
    try {
      var data = await apiJson('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: el('ab-reset-token').value.trim(),
          newPassword: el('ab-reset-pass').value,
          confirmPassword: el('ab-reset-confirm').value
        })
      });
      window.abShowScreen('login');
      showAlert('ab-gate-alert', data.message || 'Password updated.', true);
    } catch (err) {
      showAlert('ab-gate-alert', err.message, false);
    }
    return false;
  };

  window.abOpenAccountHub = function() {
    showAlert('ab-hub-alert', '');
    var modal = el('aurabeat-account-modal');
    if (modal) modal.classList.add('open');
    if (abUser) {
      if (el('ab-prof-name')) el('ab-prof-name').value = abUser.fullName || abUser.name || '';
      if (el('ab-prof-email')) el('ab-prof-email').value = abUser.email || '';
    }
    window.abSwitchAccountTab('profile');
  };

  window.abCloseAccountHub = function() {
    var modal = el('aurabeat-account-modal');
    if (modal) modal.classList.remove('open');
  };

  window.abSwitchAccountTab = function(tab) {
    showAlert('ab-hub-alert', '');
    document.querySelectorAll('#aurabeat-account-modal .ab-tab').forEach(function(b) {
      b.classList.toggle('active', b.getAttribute('data-ab-tab') === tab);
    });
    document.querySelectorAll('#aurabeat-account-modal .ab-screen').forEach(function(s) {
      s.classList.remove('active');
    });
    var panel = el('ab-hub-' + tab);
    if (panel) panel.classList.add('active');
    if (tab === 'sessions') abLoadSessions();
    if (tab === 'identities') abLoadIdentities();
  };

  window.abSaveProfile = async function(e) {
    e.preventDefault();
    try {
      var data = await apiJson('/api/account/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: el('ab-prof-name').value.trim() })
      });
      setAuthenticatedState(data.user, false);
      showAlert('ab-hub-alert', 'Profile updated.', true);
    } catch (err) {
      showAlert('ab-hub-alert', err.message, false);
    }
    return false;
  };

  async function abLoadSessions() {
    try {
      var sData = await apiJson('/api/account/sessions');
      var listEl = el('ab-sessions-list');
      if (listEl) {
        listEl.innerHTML = (sData.sessions || []).map(function(s) {
          var isCur = s.id === sData.currentSessionId;
          return '<div class="ab-list-item"><div><strong>' + s.deviceName + (isCur ? ' (Current)' : '') + '</strong><br><span style="color:var(--text-muted);font-size:11px;">' + s.ipAddress + '</span></div>' +
            '<button class="ab-mini-btn" onclick="abRevokeSession(\\'' + s.id + '\\')">Revoke</button></div>';
        }).join('') || '<div style="color:var(--text-muted);font-size:12px;">No active sessions.</div>';
      }
      var eData = await apiJson('/api/account/security-events');
      var evEl = el('ab-events-list');
      if (evEl) {
        evEl.innerHTML = (eData.events || []).slice(0, 8).map(function(ev) {
          return '<div class="ab-list-item"><div><strong>' + ev.event_type + '</strong><br><span style="color:var(--text-muted);font-size:11px;">' + (ev.detail || ev.ip_address) + '</span></div></div>';
        }).join('') || '<div style="color:var(--text-muted);font-size:12px;">No security events.</div>';
      }
    } catch (err) {
      showAlert('ab-hub-alert', err.message, false);
    }
  }

  window.abRevokeSession = async function(sid) {
    try {
      await apiJson('/api/account/sessions/' + encodeURIComponent(sid), { method: 'DELETE' });
      abLoadSessions();
    } catch (err) {
      showAlert('ab-hub-alert', err.message, false);
    }
  };

  async function abLoadIdentities() {
    try {
      var data = await apiJson('/api/account/identities');
      var box = el('ab-identities-list');
      if (box) {
        box.innerHTML = (data.identities || []).map(function(i) {
          return '<div class="ab-list-item"><div><strong>' + i.provider.toUpperCase() + '</strong><br><span style="color:var(--text-muted);font-size:11px;">' + (i.email || '') + '</span></div>' +
            '<button class="ab-mini-btn" onclick="abUnlinkProvider(\\'' + i.provider + '\\')">Unlink</button></div>';
        }).join('');
      }
    } catch (err) {
      showAlert('ab-hub-alert', err.message, false);
    }
  }

  window.abUnlinkProvider = async function(provider) {
    try {
      await apiJson('/api/account/identities/' + encodeURIComponent(provider), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      abLoadIdentities();
      showAlert('ab-hub-alert', provider + ' unlinked.', true);
    } catch (err) {
      showAlert('ab-hub-alert', err.message, false);
    }
  };

  window.abLogoutCurrent = async function() {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    window.abCloseAccountHub();
    setAuthenticatedState(null, false);
  };

  window.abLogoutAll = async function() {
    await fetch('/api/auth/logout-all', { method: 'POST', credentials: 'same-origin' });
    window.abCloseAccountHub();
    setAuthenticatedState(null, false);
  };

  window.abDeleteAccount = async function(e) {
    e.preventDefault();
    try {
      await apiJson('/api/account/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: el('ab-del-pass').value })
      });
      window.abCloseAccountHub();
      setAuthenticatedState(null, false);
    } catch (err) {
      showAlert('ab-hub-alert', err.message, false);
    }
    return false;
  };

  // Bootstrapping: Mandatory Auth Gate check on launch
  (async function initAuraBeatGate() {
    var params = new URLSearchParams(window.location.search);
    if (params.get('auth_error')) {
      showAlert('ab-gate-alert', params.get('auth_error'), false);
    }
    if (params.get('verify_token')) {
      window.abShowScreen('verify');
      if (el('ab-verify-token')) el('ab-verify-token').value = params.get('verify_token');
    }
    if (params.get('reset_token')) {
      window.abShowScreen('reset');
      if (el('ab-reset-token')) el('ab-reset-token').value = params.get('reset_token');
    }
    try {
      var me = await apiJson('/api/auth/me');
      if (!me.authenticated) {
        try {
          var refreshed = await apiJson('/api/auth/refresh', { method: 'POST' });
          if (refreshed.user) {
            setAuthenticatedState(refreshed.user, params.get('auth') === 'success');
            return;
          }
        } catch (_e) {}
        setAuthenticatedState(null, false);
      } else {
        setAuthenticatedState(me.user, params.get('auth') === 'success');
      }
    } catch (_e) {
      setAuthenticatedState(null, false);
    }
  })();
})();
`;
