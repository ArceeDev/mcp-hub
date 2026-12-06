/* Analizador por lotes para Web Intel (/web-intel/). Cada URL usa 5 créditos de la licencia del usuario. */
(function () {
  var root = document.querySelector("[data-web-batch]");
  if (!root) return;
  var EN = document.documentElement.lang === "en";
  var T = function (es, en) { return EN ? en : es; };
  var KEY = "kf-mcp-license", LIC_RE = /^LIC-[A-Za-z0-9._~+\/=-]{6,1024}$/, EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
  var MAX_URLS = 100, COST_PER_URL = 5;

  var form = root.querySelector("[data-wb-form]");
  var urlsEl = root.querySelector("[data-wb-urls]");
  var licEl = root.querySelector("[data-wb-lic]");
  var costEl = root.querySelector("[data-wb-cost]");
  var goBtn = root.querySelector("[data-wb-go]");
  var stopBtn = root.querySelector("[data-wb-stop]");
  var msgEl = root.querySelector("[data-wb-msg]");
  var outEl = root.querySelector("[data-wb-out]");
  var tbody = root.querySelector("[data-wb-rows]");
  var csvBtn = root.querySelector("[data-wb-csv]");
  var mdBtn = root.querySelector("[data-wb-md]");
  var topupBox = root.querySelector("[data-wb-topup]");
  var otpBox = null, otpInput = null, otpEmail = "";
  var results = [], running = false, stopFlag = false;

  try {
    var saved = localStorage.getItem(KEY) || "";
    if (LIC_RE.test(saved) && licEl) licEl.value = saved;
  } catch (e) {}

  function say(text, warn) {
    if (!msgEl) return;
    msgEl.className = "lic-help" + (warn ? " warn" : "");
    msgEl.textContent = text;
  }

  function parseUrls() {
    var raw = String(urlsEl.value || "").split(/[\r\n,;]+/), seen = {}, out = [];
    for (var i = 0; i < raw.length; i++) {
      var u = raw[i].trim();
      if (!u) continue;
      if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = "https://" + u;
      if (seen[u]) continue;
      seen[u] = 1;
      out.push(u);
      if (out.length >= MAX_URLS) break;
    }
    return out;
  }

  function updateCost() {
    var list = parseUrls();
    var cr = list.length * COST_PER_URL;
    if (costEl) {
      costEl.textContent = list.length
        ? T(list.length + " web" + (list.length === 1 ? "" : "s") + " · " + cr + " créditos",
            list.length + " site" + (list.length === 1 ? "" : "s") + " · " + cr + " credits")
        : T("5 créditos por web", "5 credits per site");
    }
  }
  urlsEl.addEventListener("input", updateCost);
  updateCost();

  function ensureOtpBox() {
    if (otpBox) return;
    otpBox = document.createElement("div");
    otpBox.className = "lic";
    otpBox.hidden = true;
    otpBox.innerHTML = "<label for=\"wb-otp\"><b>" + T("Código de verificación (enviado a tu correo)", "Verification code (sent to your email)") + "</b></label>" +
      "<input id=\"wb-otp\" type=\"text\" inputmode=\"numeric\" autocomplete=\"one-time-code\" maxlength=\"6\" data-wb-otp placeholder=\"123456\">" +
      "<span class=\"lic-help\">" + T("Escribe el código de 6 dígitos y vuelve a pulsar Analizar lote.", "Enter the 6-digit code and press Analyze batch again.") + "</span>";
    var parent = licEl.closest(".demo-field") || licEl.parentNode;
    parent.parentNode.insertBefore(otpBox, parent.nextSibling);
    otpInput = otpBox.querySelector("[data-wb-otp]");
  }

  async function resolveLicense(raw) {
    var val = raw.trim().replace(/^["']|["']$/g, "");
    if (LIC_RE.test(val)) {
      try { localStorage.setItem(KEY, val); } catch (e) {}
      return val;
    }
    if (!EMAIL_RE.test(val)) {
      say(T("Escribe tu correo para activar 25 créditos gratis, o pega tu licencia LIC-…", "Enter your email for 25 free credits, or paste your LIC-… key."), true);
      return null;
    }
    var norm = val.toLowerCase();
    ensureOtpBox();
    if (!otpBox.hidden && otpEmail === norm && otpInput.value.trim()) {
      say(T("Verificando código…", "Verifying code…"));
      var vr = await fetch("/api/otp/verify", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: norm, code: otpInput.value.trim() }),
      });
      var vd = await vr.json().catch(function () { return {}; });
      if (!vr.ok || !vd.ok || !vd.license) {
        if (vd.expired) { otpBox.hidden = true; otpInput.value = ""; }
        say(vd.error || T("Código incorrecto.", "Invalid code."), true);
        return null;
      }
      otpBox.hidden = true; otpInput.value = ""; licEl.value = vd.license;
      try { localStorage.setItem(KEY, vd.license); } catch (e) {}
      return vd.license;
    }
    say(T("Activando 25 créditos gratis para " + norm + "…", "Activating 25 free credits for " + norm + "…"));
    var tr = await fetch("/api/prueba", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: norm, lang: EN ? "en" : "es" }),
    });
    var td = await tr.json().catch(function () { return {}; });
    if (tr.ok && td.ok && td.license && LIC_RE.test(td.license)) {
      licEl.value = td.license;
      try { localStorage.setItem(KEY, td.license); } catch (e) {}
      return td.license;
    }
    if (tr.status === 409 || td.used) {
      var sr = await fetch("/api/otp/start", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: norm }),
      });
      var sd = await sr.json().catch(function () { return {}; });
      if (!sr.ok || !sd.ok) {
        say(sd.error || td.error || T("No pudimos enviar el código. Pega tu licencia LIC-….", "Could not send code. Paste your LIC-… key."), true);
        return null;
      }
      otpEmail = norm; otpBox.hidden = false; otpInput.value = ""; otpInput.focus();
      say(T("Te enviamos un código de 6 dígitos a " + norm + ". Introdúcelo arriba y vuelve a pulsar Analizar lote.", "We sent a 6-digit code to " + norm + ". Enter it above and press Analyze batch again."));
      return null;
    }
    say(td.error || T("No pudimos activar ese correo. Pega tu licencia LIC-….", "Could not activate that email. Paste your LIC-… key."), true);
    return null;
  }

  function addRow(item) {
    var tr = document.createElement("tr");
    var td = function (txt, cls) { var c = document.createElement("td"); if (cls) c.className = cls; c.textContent = txt == null ? "" : String(txt); return c; };
    tr.appendChild(td(item.url));
    if (item.error) {
      tr.appendChild(td(T("Error", "Error"), "finding-bad"));
      tr.appendChild(td("—")); tr.appendChild(td("—")); tr.appendChild(td("—")); tr.appendChild(td("—")); tr.appendChild(td("—"));
      tr.appendChild(td(item.error));
      tbody.appendChild(tr);
      return;
    }
    var a = item.audit || {}, c = a.contact || {}, p = a.proof || {}, seo = a.seo || {};
    var phones = [].concat(c.tel_links || [], c.phones_text || []);
    var telLabel = (c.tel_links && c.tel_links.length) ? ("tel: " + c.tel_links[0]) : (phones[0] ? T("Solo texto: ", "Text: ") + phones[0] : "No");
    var gap = (a.findings || []).find(function (f) { return f.level === "bad" || f.level === "warn"; });
    tr.appendChild(td((a.capture_score != null ? a.capture_score + "/100" : "—"), "num tabnum"));
    tr.appendChild(td((seo.score != null ? seo.score + "/100" : "—"), "num tabnum"));
    tr.appendChild(td(telLabel));
    tr.appendChild(td(c.whatsapp && c.whatsapp.length ? T("Sí", "Yes") : "No"));
    tr.appendChild(td(c.contact_forms != null ? c.contact_forms : (c.forms_count || 0), "num tabnum"));
    tr.appendChild(td(p.portfolio_links && p.portfolio_links.length ? T("Sí", "Yes") : "No"));
    tr.appendChild(td(gap ? gap.detail : T("Sin bloqueos críticos", "No critical blockers")));
    tbody.appendChild(tr);
  }

  function showTopup(show) {
    if (!topupBox) return;
    topupBox.hidden = !show;
  }

  function buildCsv() {
    var sep = EN ? "," : ";";
    var cell = function (v) {
      var s = v == null ? "" : String(v).replace(/[\r\n]+/g, " ").trim();
      if (/^[=+\-@\t]/.test(s)) s = "'" + s;
      return /["\n\r]/.test(s) || s.indexOf(sep) >= 0 ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    var head = [
      "estado", "url", "titulo", "paginas_revisadas",
      "captacion_0_100", "captacion_nota", "seo_0_100", "seo_nota",
      "telefono_clicable_tel", "telefono_solo_texto", "moviles", "fijos",
      "whatsapp", "emails", "formularios_contacto", "campos_formulario",
      "enlaces_contacto", "proyectos_o_casos", "resenas", "redes_y_maps",
      "direccion", "imagenes_sin_alt", "top_mejora_seo", "veredicto", "error"
    ];
    var rows = [head.join(sep)];
    results.forEach(function (it) {
      if (it.error) {
        rows.push(["ERROR", cell(it.url), "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", cell(it.error)].join(sep));
        return;
      }
      var a = it.audit || {}, c = a.contact || {}, p = a.proof || {}, seo = a.seo || {};
      var imgInfo = p.images_total ? ((p.images_missing_alt || 0) + "/" + p.images_total) : "";
      var rev = p.rating ? (p.rating.value + "/5 (" + (p.rating.count || "?") + ")") : (p.has_testimonials ? "Sí" : "No");
      rows.push([
        "OK",
        cell(it.url),
        cell(it.title || ""),
        cell((a.scanned_pages && a.scanned_pages.length) || 1),
        cell(a.capture_score),
        cell(a.capture_grade || ""),
        cell(seo.score),
        cell(seo.grade || ""),
        cell((c.tel_links || []).join(" | ")),
        cell((c.phones_text || []).join(" | ")),
        cell(c.mobile_count != null ? c.mobile_count : ""),
        cell(c.landline_count != null ? c.landline_count : ""),
        cell((c.whatsapp || []).join(" | ")),
        cell((c.emails || []).join(" | ")),
        cell(c.contact_forms != null ? c.contact_forms : (c.forms_count || 0)),
        cell((c.form_fields || []).join(", ")),
        cell((c.quote_ctas || []).map(function (x) { return x.url; }).join(" | ")),
        cell((p.portfolio_links || []).map(function (x) { return x.url; }).join(" | ")),
        cell(rev),
        cell((c.socials || []).map(function (s) { return s.name + ": " + s.url; }).join(" | ")),
        cell((c.addresses || []).join(" | ")),
        cell(imgInfo),
        cell((seo.top_fixes && seo.top_fixes[0]) || ""),
        cell(a.verdict || ""),
        ""
      ].join(sep));
    });
    return "\uFEFF" + rows.join("\r\n");
  }

  if (csvBtn) csvBtn.addEventListener("click", function () {
    if (!results.length) return;
    var blob = new Blob([buildCsv()], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "diagnostico-webs-keyflint.csv";
    document.body.appendChild(a); a.click(); a.remove();
  });

  if (mdBtn) mdBtn.addEventListener("click", function () {
    var md = results.filter(function (x) { return x.audit && x.audit.report_md; }).map(function (x) { return x.audit.report_md; }).join("\n\n---\n\n");
    if (!md) return;
    navigator.clipboard.writeText(md).then(function () {
      mdBtn.textContent = T("Resumen copiado", "Summary copied");
      setTimeout(function () { mdBtn.textContent = T("Copiar resumen (Markdown)", "Copy summary (Markdown)"); }, 1800);
    });
  });

  if (topupBox) {
    topupBox.addEventListener("click", async function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest("[data-wb-buy]") : null;
      if (!btn) return;
      var amt = Number(btn.getAttribute("data-wb-buy"));
      var lic = licEl.value.trim();
      var waiver = topupBox.querySelector("[data-wb-waiver]");
      if (!LIC_RE.test(lic)) { say(T("Primero activa o pega tu licencia LIC-….", "First activate or paste your LIC-… key."), true); return; }
      if (waiver && !waiver.checked) { say(T("Marca la casilla para recibir los créditos al momento.", "Tick the box to receive credits immediately."), true); return; }
      btn.disabled = true;
      say(T("Abriendo pago seguro en Stripe…", "Opening secure Stripe checkout…"));
      try {
        var r = await fetch("/api/recarga", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ license: lic, amount: amt, currency: "eur", waiver: true, return_path: "/web-intel/" }),
        });
        var d = await r.json().catch(function () { return {}; });
        if (r.ok && d.ok && d.url) { location.href = d.url; return; }
        say(d.error || T("No se pudo iniciar la recarga.", "Could not start top-up."), true);
      } catch (e) {
        say(T("Error al conectar con Stripe.", "Could not connect to Stripe."), true);
      } finally {
        btn.disabled = false;
      }
    });
  }

  /* Vuelta de Stripe (?session=...) */
  (function checkReturn() {
    var sid = new URLSearchParams(location.search).get("session");
    if (!sid) return;
    var tries = 0;
    (function poll() {
      fetch("/api/recarga/estado?session=" + encodeURIComponent(sid))
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d.ok && d.status === "applied") {
            say(T("Recarga aplicada (saldo actual: " + d.balance + " créditos). Ya puedes lanzar el lote completo.", "Top-up applied (balance: " + d.balance + " credits). Ready to run your batch."));
            return;
          }
          if (++tries < 12) setTimeout(poll, 2000);
        }).catch(function () {});
    })();
  })();

  async function run() {
    var urls = parseUrls();
    if (!urls.length) { say(T("Pega al menos una URL (una por línea).", "Paste at least one URL (one per line)."), true); return; }
    var license = await resolveLicense(licEl.value);
    if (!license) return;

    running = true; stopFlag = false; results = [];
    tbody.textContent = ""; outEl.hidden = false; showTopup(false);
    goBtn.disabled = true; stopBtn.hidden = false;

    for (var i = 0; i < urls.length; i++) {
      if (stopFlag) { say(T("Lote detenido tras " + i + " de " + urls.length + " webs.", "Batch stopped after " + i + " of " + urls.length + " sites.")); break; }
      var u = urls[i];
      say(T("Analizando (" + (i + 1) + "/" + urls.length + "): " + u, "Analyzing (" + (i + 1) + "/" + urls.length + "): " + u));
      try {
        var r = await fetch("/api/web-intel/lote", {
          method: "POST",
          headers: { "content-type": "application/json", "x-license-key": license },
          body: JSON.stringify({ url: u }),
        });
        var d = await r.json().catch(function () { return {}; });
        if (r.status === 402 || d.credits) {
          addRow({ url: u, error: d.error || T("Sin créditos suficientes", "Insufficient credits") });
          say(T("Se agotaron los créditos en la web " + (i + 1) + ". Recarga 5 € (100 créditos = 20 webs) abajo y pulsa Analizar lote.", "Out of credits at site " + (i + 1) + ". Top up €5 (100 credits = 20 sites) below."), true);
          showTopup(true);
          break;
        }
        if (!r.ok || !d.ok) {
          var rowErr = { url: u, error: d.error || T("No se pudo analizar", "Could not analyze") };
          results.push(rowErr); addRow(rowErr);
          continue;
        }
        var rowOk = Object.assign({ url: d.result.url || u }, d.result);
        results.push(rowOk); addRow(rowOk);
        if (i === urls.length - 1) {
          var remNote = d.credits_remaining != null ? T(" · Saldo restante: " + d.credits_remaining + " cr.", " · Remaining: " + d.credits_remaining + " cr.") : "";
          say(T("Completado: " + results.length + " webs analizadas." + remNote, "Done: " + results.length + " sites analyzed." + remNote));
        }
      } catch (e) {
        var rowNet = { url: u, error: T("Error de red (no cobrado)", "Network error (not charged)") };
        results.push(rowNet); addRow(rowNet);
      }
    }
    running = false; goBtn.disabled = false; stopBtn.hidden = true;
  }

  stopBtn.addEventListener("click", function () { stopFlag = true; });
  form.addEventListener("submit", function (ev) { ev.preventDefault(); if (!running) run(); });
})();
