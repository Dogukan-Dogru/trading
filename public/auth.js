// Account sign-in with Supabase Auth (only when the server is configured for it).
//
// The backend tells us the mode via /api/config. In "local" mode there is no
// login at all. In "supabase" mode we load supabase-js, keep the session in
// localStorage (auto-refreshed), and hand the access token to API calls and
// the WebSocket.

const SDK_URL = "https://unpkg.com/@supabase/supabase-js@2.120.0/dist/umd/supabase.js";

export const auth = {
  mode: "local",
  client: null,
  session: null,
  token: () => auth.session?.access_token || null,
  email: () => auth.session?.user?.email || "",
  onToken: null, // set by the app: called with the new token after a refresh
  realtime: "ws", // "ws" = WebSocket push; "poll" = ask /api/live on a timer (Vercel)
  pollSeconds: 60,
};

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.onload = res; s.onerror = () => rej(new Error("Giriş kütüphanesi yüklenemedi (internet bağlantısı?)"));
    document.head.appendChild(s);
  });
}

/** Resolves once the user is signed in (or immediately in local mode). */
export async function initAuth() {
  const r = await fetch("/api/config");
  if (!r.ok) throw new Error(`Sunucu yanıt vermedi (${r.status}). Birkaç saniye sonra sayfayı yenileyin.`);
  const cfg = await r.json();
  if (cfg.error) throw new Error(cfg.error);
  auth.mode = cfg.auth;
  auth.realtime = cfg.realtime || "ws";
  auth.pollSeconds = cfg.poll_seconds || 60;
  if (cfg.auth !== "supabase") return auth;

  await loadScript(SDK_URL);
  auth.client = window.supabase.createClient(cfg.supabase_url, cfg.supabase_anon_key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  const { data } = await auth.client.auth.getSession();
  auth.session = data.session;

  auth.client.auth.onAuthStateChange((event, session) => {
    const had = !!auth.session;
    auth.session = session;
    if (event === "PASSWORD_RECOVERY") showLogin("reset");
    if (event === "TOKEN_REFRESHED" && auth.onToken) auth.onToken(session.access_token);
    if (event === "SIGNED_OUT" && had) location.reload();
  });

  if (!auth.session) await showLogin("signin");
  return auth;
}

export async function signOut() {
  if (!auth.client) return;
  // Don't leave this account's cached API responses behind on a shared device.
  if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
  await auth.client.auth.signOut();
  location.reload();
}

// --- login screen ---------------------------------------------------------------

const MSG = {
  "Invalid login credentials": "E-posta veya şifre hatalı.",
  "Email not confirmed": "E-posta adresiniz henüz onaylanmadı. Gelen kutunuzdaki bağlantıya tıklayın.",
  "User already registered": "Bu e-posta ile zaten bir hesap var. Giriş yapın.",
  "email rate limit exceeded": "Çok fazla e-posta gönderildi (Supabase saatlik sınırı). Gelen kutunuzdaki ilk onay e-postasını kullanın veya bir süre sonra tekrar deneyin.",
};
const tr = (m) => MSG[m] || m;

function showLogin(initial) {
  return new Promise((resolve) => {
    document.querySelector(".auth-overlay")?.remove();
    const el = document.createElement("div");
    el.className = "auth-overlay";
    document.body.appendChild(el);
    let mode = initial; // signin | signup | forgot | reset
    let lastEmail = "";

    const render = (note = "", isErr = false) => {
      const title = { signin: "Giriş yap", signup: "Hesap oluştur", forgot: "Şifre sıfırlama", reset: "Yeni şifre belirle" }[mode];
      el.innerHTML = `
        <form class="auth-card" novalidate>
          <div class="brand">Piyasa Takip</div>
          <h2>${title}</h2>
          ${mode !== "reset" ? `<label>E-posta<input name="email" type="email" autocomplete="email" required value="${lastEmail.replace(/[&<>"']/g, "")}"></label>` : ""}
          ${mode !== "forgot" ? `<label>Şifre<input name="password" type="password" minlength="6" required
              autocomplete="${mode === "signin" ? "current-password" : "new-password"}"></label>` : ""}
          <p class="auth-note ${isErr ? "down" : ""}">${note}</p>
          <button class="btn primary">${{ signin: "Giriş yap", signup: "Kayıt ol", forgot: "Sıfırlama bağlantısı gönder", reset: "Şifreyi kaydet" }[mode]}</button>
          <div class="auth-links">
            ${mode === "signin" ? `<a href="#" data-m="signup">Hesap oluştur</a><a href="#" data-m="forgot">Şifremi unuttum</a>` : ""}
            ${mode === "signup" || mode === "forgot" ? `<a href="#" data-m="signin">Girişe dön</a>` : ""}
          </div>
          <p class="auth-foot muted">Çizimleriniz, alarmlarınız, portföyünüz ve izleme listeniz hesabınıza kaydedilir.</p>
        </form>`;
      const first = [...el.querySelectorAll("input")].find((i) => !i.value);
      (first || el.querySelector("input"))?.focus();
    };

    el.addEventListener("click", (e) => {
      const a = e.target.closest("[data-m]");
      if (a) { e.preventDefault(); mode = a.dataset.m; render(); }
    });
    el.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target, btn = f.querySelector("button");
      const email = f.email?.value.trim(), password = f.password?.value;
      if (email) lastEmail = email;
      if (mode !== "reset" && !email) return render("E-posta gerekli.", true);
      if (mode !== "forgot" && (!password || password.length < 6)) return render("Şifre en az 6 karakter olmalı.", true);
      btn.disabled = true;
      const A = auth.client.auth;
      try {
        if (mode === "signin") {
          const { data, error } = await A.signInWithPassword({ email, password });
          if (error) throw error;
          auth.session = data.session;
        } else if (mode === "signup") {
          const { data, error } = await A.signUp({ email, password, options: { emailRedirectTo: location.origin } });
          if (error) throw error;
          if (!data.session) { mode = "signin"; return render("Kayıt alındı. E-postanıza gelen onay bağlantısına tıklayıp ardından giriş yapın."); }
          auth.session = data.session;
        } else if (mode === "forgot") {
          const { error } = await A.resetPasswordForEmail(email, { redirectTo: location.origin });
          if (error) throw error;
          mode = "signin";
          return render("Sıfırlama bağlantısı gönderildi. E-postanızı kontrol edin.");
        } else if (mode === "reset") {
          const { error } = await A.updateUser({ password });
          if (error) throw error;
        }
        el.remove();
        resolve();
        if (initial === "reset") location.replace(location.origin);
      } catch (err) {
        render(tr(err.message || String(err)), true);
      }
    });
    render();
  });
}
