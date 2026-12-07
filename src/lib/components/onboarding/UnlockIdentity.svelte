<script lang="ts">
  import { authStore } from '$lib/stores/auth';
  import type { IdentityHint } from '$lib/api/tauri';
  import Icon from '$lib/components/ui/Icon.svelte';
  import Avatar from '$lib/components/ui/Avatar.svelte';
  import { toastStore } from '$lib/stores/notifications';
  import { humanizeError } from '$lib/utils/humanizeError';
  import { recoveryAcknowledged } from './Welcome.svelte';

  let {
    onBack,
    onReset = null,
    onModeChange = undefined,
    identityHint: propHint = null,
    initialMode = 'pass',
  }: {
    onBack: () => void;
    /** Called when the user requests a device factory reset from this screen. */
    onReset?: (() => void) | null;
    /** Notifies parent split-screen left panel when unlock mode switches. */
    onModeChange?: (mode: 'pass' | 'credentials' | 'recover') => void;
    /** Optional hint showing which identity is being unlocked. */
    identityHint?: IdentityHint | null;
    /** Which unlock form to show first: passphrase or recovery code. */
    initialMode?: 'pass' | 'recover';
  } = $props();

  let username       = $state('');
  let pass           = $state('');
  let showPass       = $state(false);
  let rememberMe     = $state(true);
  let mode           = $state<'pass' | 'credentials' | 'recover'>('pass');
  let recoveryCode   = $state('');
  let newPass        = $state('');
  let confirmNewPass = $state('');
  let showNewPass    = $state(false);
  let loading        = $state(false);
  let error          = $state<string | null>(null);

  // Identity badge — prefer the prop, fall back to the store hint
  let hint        = $state<IdentityHint | null>(null);
  let hintFetched = $state(false);

  $effect(() => {
    if (hint) return;
    const candidate = propHint ?? $authStore.identityHint;
    if (candidate) {
      hint = candidate;
      if (!hint.hasIdentity && initialMode === 'pass') {
        mode = 'credentials';
      }
    } else if (!hintFetched) {
      hintFetched = true;
      authStore.getIdentityHint().then(h => {
        if (h) {
          hint = h;
          if (!h.hasIdentity && initialMode === 'pass') {
            mode = 'credentials';
          }
        } else if (initialMode === 'pass') {
          mode = 'credentials';
        }
      });
    }
  });

  $effect(() => {
    if (initialMode === 'recover') {
      mode = 'recover';
    } else if (hint && !hint.hasIdentity) {
      mode = 'credentials';
    }
  });

  $effect(() => {
    onModeChange?.(mode);
  });

  // Rate-limit cooldown
  const COOLDOWN_SECONDS = 30;
  let cooldown      = $state(0);
  let cooldownTimer: ReturnType<typeof setInterval> | null = null;

  $effect(() => {
    return () => {
      if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
    };
  });

  function startCooldown() {
    if (cooldownTimer) clearInterval(cooldownTimer);
    cooldown = COOLDOWN_SECONDS;
    cooldownTimer = setInterval(() => {
      cooldown -= 1;
      if (cooldown <= 0) {
        if (cooldownTimer) clearInterval(cooldownTimer);
        cooldownTimer = null;
      }
    }, 1000);
  }

  const passMismatch = $derived(
    mode === 'recover' && confirmNewPass.length > 0 && newPass !== confirmNewPass
  );

  const canSubmit = $derived(
    mode === 'pass'
      ? pass.length > 0 && !loading && cooldown <= 0
      : mode === 'credentials'
        ? username.trim().length >= 2 && pass.length >= 8 && !loading && cooldown <= 0
        : (username.trim().length >= 2 || (hint?.username ? hint.username.length >= 2 : false)) &&
          recoveryCode.trim().length >= 24 &&
          newPass.length >= 8 &&
          newPass === confirmNewPass &&
          !loading &&
          cooldown <= 0
  );

  function handleError(err: unknown) {
    const raw = String(err).replace(/^Error:\s*/, '');
    const msg = raw.toLowerCase();
    if (msg.includes('rate limit') || msg.includes('ratelimit') || msg.includes('çok fazla deneme')) {
      error = 'Çok fazla hatalı deneme yapıldı. Lütfen biraz bekleyip tekrar deneyin.';
      startCooldown();
    } else if (raw.includes('Invalid input:')) {
      error = raw.replace('Invalid input:', '').trim();
    } else if (
      msg.includes('invalid passphrase') ||
      msg.includes('parola hatalı') ||
      msg.includes('hatalı veya geçersiz') ||
      msg.includes('invalid login credentials') ||
      msg.includes('invalid credentials')
    ) {
      error = 'Kullanıcı adı veya parola hatalı. Lütfen bilgilerinizi kontrol edin.';
    } else if (
      msg.includes('recovery code invalid') ||
      msg.includes('invalid recovery code') ||
      msg.includes('kurtarma kodu') ||
      msg.includes('expired')
    ) {
      error = 'Kurtarma kodu geçersiz veya hatalı. Lütfen kurtarma kodunuzu kontrol edip tekrar deneyin.';
    } else if (msg.includes('identity not found') || msg.includes('kayıtlı bir kimlik bulunamadı')) {
      error = 'Kayıtlı bir kimlik bulunamadı. Kullanıcı adı ve parolanızla giriş yapabilir veya yeni bir kimlik oluşturabilirsiniz.';
    } else {
      error = humanizeError(err, 'Giriş işlemi tamamlanamadı. Lütfen bilgilerinizi kontrol edip tekrar deneyin.');
    }
  }

  async function unlock() {
    if (!canSubmit) return;
    if (mode === 'recover' && newPass !== confirmNewPass) {
      error = 'Yeni parolalar birbiriyle eşleşmiyor.';
      return;
    }
    error = null;
    loading = true;
    try {
      if (mode === 'pass') {
        await authStore.loadIdentity(pass, rememberMe);
      } else if (mode === 'credentials') {
        await authStore.loginWithCredentials(username.trim().toLowerCase(), pass, rememberMe);
      } else {
        const targetUser = username.trim() || hint?.username || undefined;
        await authStore.recoverIdentity(recoveryCode.trim(), newPass, targetUser);
      }
      recoveryAcknowledged.set(true);
    } catch (err) {
      handleError(err);
    } finally {
      loading = false;
    }
  }

  async function pasteRecoveryCode() {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        const clip = (await navigator.clipboard.readText()).trim();
        if (clip) {
          recoveryCode = clip;
          toastStore.info('Kurtarma kodu panodan yapıştırıldı.');
        } else {
          toastStore.warn('Pano boş.');
        }
      }
    } catch {
      toastStore.warn('Pano okunamadı — kodu Ctrl+V ile yapıştırabilirsin.');
    }
  }

  function switchToRecover() {
    mode = 'recover';
    error = null;
  }

  function switchToCredentials() {
    mode = 'credentials';
    error = null;
  }

  function switchToPass() {
    mode = 'pass';
    error = null;
  }

  function backFromRecover() {
    if (initialMode === 'recover') {
      onBack();
    } else if (hint?.hasIdentity) {
      switchToPass();
    } else {
      switchToCredentials();
    }
  }
</script>

<div class="ld-unlock-view">
  {#if mode === 'pass' && hint?.hasIdentity}
    <div class="ld-auth-header">
      <div class="ld-step-kicker">
        <Icon name="lock" size={12} />
        <span>OTURUM AÇ</span>
      </div>
      <div class="ld-local-identity">
        <Avatar name={(hint.displayName || hint.username) ?? 'LD Chat'} size="md" hash={hint.avatarHash ?? null} />
        <div class="ld-local-identity-meta">
          <h2 class="ld-auth-title" style="margin-bottom: 2px;">{hint.displayName || hint.username}</h2>
          {#if hint.username}
            <span class="ld-local-handle">@{hint.username}</span>
          {/if}
        </div>
      </div>
    </div>
  {:else if mode === 'credentials'}
    <div class="ld-auth-header">
      <div class="ld-step-kicker">
        <Icon name="key" size={12} />
        <span>OTURUM AÇ</span>
      </div>
      <h2 class="ld-auth-title">Mevcut Kimliğimle Giriş Yap</h2>
      <p class="ld-auth-desc">Kullanıcı adını ve parolanı girerek hesabını bu cihaza güvenle yükle.</p>
    </div>
  {:else}
    <div class="ld-auth-header">
      <div class="ld-step-kicker">
        <Icon name="shield" size={12} />
        <span>HESABI KURTAR</span>
      </div>
      <h2 class="ld-auth-title">Hesabı Kurtar</h2>
      <p class="ld-auth-desc">Kurtarma kodunuzla hesabınıza yeni bir parola belirleyerek erişin.</p>
    </div>
  {/if}

  {#if error}
    <div class="ld-alert-error" role="alert">
      <Icon name="warning" size={15} />
      <span>{error}</span>
    </div>
  {/if}

  {#if mode === 'pass'}
    <form class="ld-form" onsubmit={(e) => { e.preventDefault(); unlock(); }}>
      <div class="ld-field">
        <div class="ld-field-head">
          <label class="ld-field-label" for="unlockPass">Parola</label>
          <span class="ld-field-hint">Yerel kasa şifresi</span>
        </div>
        <div class="ld-input-wrap">
          <!-- svelte-ignore a11y_autofocus -->
          <input
            id="unlockPass"
            class="ld-input has-toggle"
            type={showPass ? 'text' : 'password'}
            bind:value={pass}
            placeholder="Parolanı gir"
            autocomplete="current-password"
            spellcheck={false}
            autofocus
            required
          />
          <button
            type="button"
            class="ld-input-icon-btn"
            title={showPass ? 'Parolayı gizle' : 'Parolayı göster'}
            aria-label={showPass ? 'Parolayı gizle' : 'Parolayı göster'}
            onclick={() => (showPass = !showPass)}
          >
            <Icon name={showPass ? 'eye-off' : 'eye'} size={15} />
          </button>
        </div>
      </div>

      <label class="ld-remember-row">
        <input class="ld-checkbox" type="checkbox" bind:checked={rememberMe} />
        <span>Bu cihazda beni hatırla (Açılışta parola sorma)</span>
      </label>

      <div class="ld-form-actions">
        <button type="button" class="ld-btn-back" onclick={onBack}>
          <Icon name="arrow-left" size={15} />
          <span>Geri</span>
        </button>
        <button type="submit" class="ld-btn-submit" disabled={!canSubmit}>
          {#if loading}
            <div class="veil-spinner veil-spinner-sm" aria-hidden="true"></div>
            <span>Açılıyor…</span>
          {:else if cooldown > 0}
            <Icon name="lock" size={15} />
            <span>Bekle ({cooldown} sn)</span>
          {:else}
            <Icon name="unlock" size={15} />
            <span>Kilidi Aç</span>
          {/if}
        </button>
      </div>
    </form>

    <div class="ld-auth-links">
      <button type="button" class="ld-text-link" onclick={switchToCredentials}>
        <Icon name="user" size={13} />
        <span>Farklı bir hesapla giriş yap</span>
      </button>
      <button type="button" class="ld-text-link" onclick={switchToRecover}>
        <Icon name="key" size={13} />
        <span>Parolanı mı unuttun? Kurtarma kodu ile sıfırla</span>
      </button>
      {#if onReset}
        <button type="button" class="ld-text-link danger" onclick={onReset}>
          <Icon name="trash" size={13} />
          <span>Kod da mı yok? Cihazı sıfırla</span>
        </button>
      {/if}
    </div>

  {:else if mode === 'credentials'}
    <form class="ld-form" onsubmit={(e) => { e.preventDefault(); unlock(); }}>
      <div class="ld-field">
        <div class="ld-field-head">
          <label class="ld-field-label" for="loginUsername">Kullanıcı Adı</label>
        </div>
        <!-- svelte-ignore a11y_autofocus -->
        <input
          id="loginUsername"
          class="ld-input"
          type="text"
          bind:value={username}
          placeholder="kullaniciadi"
          autocomplete="username"
          spellcheck={false}
          autofocus
          required
        />
      </div>

      <div class="ld-field">
        <div class="ld-field-head">
          <label class="ld-field-label" for="loginPass">Parola</label>
          <span class="ld-field-hint">En az 8 karakter</span>
        </div>
        <div class="ld-input-wrap">
          <input
            id="loginPass"
            class="ld-input has-toggle"
            type={showPass ? 'text' : 'password'}
            bind:value={pass}
            placeholder="••••••••"
            autocomplete="current-password"
            spellcheck={false}
            required
          />
          <button
            type="button"
            class="ld-input-icon-btn"
            title={showPass ? 'Parolayı gizle' : 'Parolayı göster'}
            aria-label={showPass ? 'Parolayı gizle' : 'Parolayı göster'}
            onclick={() => (showPass = !showPass)}
          >
            <Icon name={showPass ? 'eye-off' : 'eye'} size={15} />
          </button>
        </div>
      </div>

      <label class="ld-remember-row">
        <input class="ld-checkbox" type="checkbox" bind:checked={rememberMe} />
        <span>Bu cihazda beni hatırla (Açılışta parola sorma)</span>
      </label>

      <div class="ld-form-actions">
        <button type="button" class="ld-btn-back" onclick={onBack}>
          <Icon name="arrow-left" size={15} />
          <span>Geri</span>
        </button>
        <button type="submit" class="ld-btn-submit" disabled={!canSubmit}>
          {#if loading}
            <div class="veil-spinner veil-spinner-sm" aria-hidden="true"></div>
            <span>Giriş Yapılıyor…</span>
          {:else if cooldown > 0}
            <Icon name="lock" size={15} />
            <span>Bekle ({cooldown} sn)</span>
          {:else}
            <span>Giriş Yap</span>
            <Icon name="arrow-right" size={15} />
          {/if}
        </button>
      </div>
    </form>

    <div class="ld-auth-links">
      {#if hint?.hasIdentity}
        <button type="button" class="ld-text-link" onclick={switchToPass}>
          <Icon name="arrow-left" size={13} />
          <span>Cihazdaki kayıtlı hesaba dön</span>
        </button>
      {/if}
      <button type="button" class="ld-text-link" onclick={switchToRecover}>
        <Icon name="shield" size={13} />
        <span>Parolanı mı unuttun? Kurtarma kodu ile sıfırla</span>
      </button>
    </div>

  {:else}
    <form class="ld-form" onsubmit={(e) => { e.preventDefault(); unlock(); }}>
      <div class="ld-field">
        <div class="ld-field-head">
          <label class="ld-field-label" for="recoveryUser">Kullanıcı Adı</label>
          <span class="ld-field-hint">Kurtarılacak hesap</span>
        </div>
        <input
          id="recoveryUser"
          class="ld-input"
          type="text"
          bind:value={username}
          placeholder={hint?.username ?? 'kullaniciadi'}
          autocomplete="username"
          spellcheck={false}
          required={!hint?.username}
        />
      </div>

      <div class="ld-field">
        <div class="ld-field-head">
          <label class="ld-field-label" for="recoveryCode">Kurtarma Kodu</label>
          <span class="ld-field-hint">Acil Durum Kiti</span>
        </div>
        <div class="ld-input-wrap">
          <!-- svelte-ignore a11y_autofocus -->
          <input
            id="recoveryCode"
            class="ld-input ld-mono has-paste"
            type="text"
            bind:value={recoveryCode}
            placeholder="XXXX-XXXX-XXXX-XXXX"
            autocomplete="off"
            spellcheck={false}
            autofocus
            required
          />
          <button
            type="button"
            class="ld-paste-btn"
            onclick={pasteRecoveryCode}
            title="Panodan kurtarma kodunu yapıştır"
          >
            Yapıştır
          </button>
        </div>
      </div>

      <div class="ld-field">
        <div class="ld-pass-grid">
          <div class="ld-field">
            <div class="ld-field-head">
              <label class="ld-field-label" for="newPass">Yeni Parola</label>
              <span class="ld-field-hint">En az 8</span>
            </div>
            <div class="ld-input-wrap">
              <input
                id="newPass"
                class="ld-input has-toggle"
                type={showNewPass ? 'text' : 'password'}
                bind:value={newPass}
                placeholder="••••••••"
                autocomplete="new-password"
                spellcheck={false}
                required
              />
              <button
                type="button"
                class="ld-input-icon-btn"
                title={showNewPass ? 'Parolayı gizle' : 'Parolayı göster'}
                aria-label={showNewPass ? 'Parolayı gizle' : 'Parolayı göster'}
                onclick={() => (showNewPass = !showNewPass)}
              >
                <Icon name={showNewPass ? 'eye-off' : 'eye'} size={15} />
              </button>
            </div>
          </div>

          <div class="ld-field">
            <div class="ld-field-head">
              <label class="ld-field-label" for="confirmNewPass">Yeni Parolayı Doğrula</label>
            </div>
            <input
              id="confirmNewPass"
              class="ld-input"
              class:error={passMismatch}
              type={showNewPass ? 'text' : 'password'}
              bind:value={confirmNewPass}
              placeholder="••••••••"
              autocomplete="new-password"
              spellcheck={false}
              required
            />
          </div>
        </div>
        {#if passMismatch}
          <span class="ld-field-error" role="alert">Parolalar eşleşmiyor.</span>
        {/if}
        <span class="ld-field-subhint">Kurtarma kodu doğrulandığında yeni parolanız kaydedilir ve giriş yapılır.</span>
      </div>

      <div class="ld-form-actions">
        <button type="button" class="ld-btn-back" onclick={backFromRecover}>
          <Icon name="arrow-left" size={15} />
          <span>Geri</span>
        </button>
        <button type="submit" class="ld-btn-submit" disabled={!canSubmit}>
          {#if loading}
            <div class="veil-spinner veil-spinner-sm" aria-hidden="true"></div>
            <span>Sıfırlanıyor…</span>
          {:else}
            <Icon name="shield" size={15} />
            <span>Parolayı Sıfırla ve Giriş Yap</span>
          {/if}
        </button>
      </div>
    </form>
  {/if}
</div>

<style>
  .ld-unlock-view {
    width: 100%;
  }

  .ld-local-identity {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
    border-radius: 10px;
    background: #14181f;
    border: 1px solid #232934;
    margin-top: 2px;
  }

  .ld-local-identity-meta {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .ld-local-handle {
    font-family: 'JetBrains Mono', 'Fira Code', var(--font-mono);
    font-size: 11.5px;
    color: #34d399;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
