// Demos web sin instalación (/api/demo/<slug>). Llaman al MCP real con la licencia interna del hub (HUB_DEMO_LICENSE):
// el visitante no paga nada. Herramienta y argumentos fijos por servidor; entradas pequeñas; límite por IP y día en D1.

import { clientIp, giveBack, hash, num, take, today } from "./limits.js";

const TARGETS = new Set(["a3", "contaplus_csv", "xero_csv", "quickbooks_csv"]);

export const DEMOS = {
  "web-intel": {
    tool: "read_url",
    args(input) {
      const raw = String(input.url || "").trim();
      if (raw.length > 500) throw new Error("La URL es demasiado larga.");
      if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https?:\/\//i.test(raw)) throw new Error("Solo URLs http o https.");
      let u;
      try { u = new URL(/^https?:\/\//i.test(raw) ? raw : "https://" + raw); } catch (e) { throw new Error("Escribe una URL válida."); }
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Solo URLs http o https.");
      if (u.username || u.password) throw new Error("La URL no puede llevar usuario ni contraseña.");
      return { url: u.toString(), max_chars: 6000 };
    },
    view(d) {
      return { url: d.url, title: d.title, word_count: d.word_count, truncated: !!d.truncated, markdown: String(d.markdown || "").slice(0, 6000) };
    },
  },
  norma43: {
    tool: "parse_norma43",
    args(input) {
      const content = String(input.content || "");
      if (!content.trim()) throw new Error("Pega un extracto Norma 43.");
      if (content.length > 20_000) throw new Error("La demo admite extractos de hasta 20 KB. Instala el servidor para ficheros grandes.");
      return { content, include_movements: true };
    },
    view(d) {
      const accounts = (d.accounts || []).slice(0, 3).map((a) => ({
        iban: a.iban_formatted || a.iban || a.ccc, bank: a.bank_name || null, holder: a.holder || null, currency: a.currency,
        period: a.period || null,
        opening_balance: a.opening_balance, closing_balance: a.closing_balance,
        movements: (a.movements || []).slice(0, 25).map((m) => ({
          date: m.operation_date, amount: m.amount, direction: m.direction, description: m.description,
          concept: m.common_concept && m.common_concept.name,
        })),
      }));
      return { valid: !!d.valid, summary: d.summary || {}, issues: (d.issues || []).slice(0, 10), accounts };
    },
  },
  contabridge: {
    tool: "convert_journal",
    args(input) {
      const content = String(input.content || "");
      if (!content.trim()) throw new Error("Pega unos asientos en CSV.");
      if (content.length > 5_000 || content.split("\n").length > 40) throw new Error("La demo admite hasta 40 líneas. Instala el servidor para diarios completos.");
      const target = String(input.target || "a3");
      if (!TARGETS.has(target)) throw new Error("Formato de destino no disponible en la demo.");
      return { content, target_format: target, source_format: "auto", account_digits: target === "a3" ? 8 : 0 };
    },
    view(d) {
      return { format: d.format, filename: d.filename, summary: d.summary || {}, issues: (d.issues || []).slice(0, 10),
               warnings: (d.warnings || []).slice(0, 10), content: String(d.content || "").slice(0, 8000) };
    },
  },
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

// Respuesta JSON-RPC de tools/call -> { ok, data, error }.
export function unwrap(text) {
  let msg;
  try { msg = JSON.parse(text); } catch (e) { return { ok: false, error: "Respuesta no válida del servidor." }; }
  if (msg.error) return { ok: false, error: String(msg.error.message || "Error del servidor.") };
  const r = msg.result || {};
  let d = r.structuredContent;
  if (d && typeof d === "object" && Object.keys(d).length === 1 && "result" in d) d = d.result;
  if (r.isError) {
    const t = (r.content || []).map((c) => c.text || "").join(" ").trim();
    return { ok: false, error: (t || "No se pudo procesar.").slice(0, 400) };
  }
  if (!d) {
    try { d = JSON.parse((r.content || [])[0].text); } catch (e) { return { ok: false, error: "Respuesta sin datos." }; }
  }
  return { ok: true, data: d };
}

/**
 * Extrae hallazgos comerciales y SEO combinando Web Intel MCP con inspección ligera de cabecera/pie/formularios.
 */
const QUOTE_RE = /presupuest|pedir|solicitar|contact|llamar|cita|consulta|valoraci|gratuit/i;
const WORKS_RE = /obra|proyecto|reforma|realizad|galer[ií]a|portfolio|trabajo|caso|antes/i;
const TRUST_RE = /reseñ|opinion|testimonio|valoraci[oó]n|google\s*reviews|estrellas/i;
const PHONE_RE = /(?<![\d.,-])(?:(?:\+|00)34[\s.-]?)?(?:[689][\s.-]?\d|7[\s.-]?[1-9])(?:[\s.-]?\d){7}(?!\d)/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

const SEO_FIX_ES = {
  "Serve the page with HTTP 200.": "Servir la página con código HTTP 200.",
  "Serve over HTTPS and redirect HTTP to it.": "Servir bajo HTTPS y redirigir HTTP a HTTPS.",
  "Add a <title>.": "Añadir etiqueta <title>.",
  "Keep the title between 30 and 60 characters.": "Dejar el <title> entre 30 y 60 caracteres.",
  "Add <meta name=description>.": "Añadir <meta name=\"description\">.",
  "Keep the description between 70 and 160 characters.": "Dejar la meta descripción entre 70 y 160 caracteres.",
  "Use exactly one <h1>.": "Usar exactamente un único <h1>.",
  "Add <link rel=canonical>.": "Añadir etiqueta <link rel=\"canonical\">.",
  "Set <html lang>.": "Definir el atributo lang en <html>.",
  "Remove noindex.": "Quitar la directiva noindex si debe indexar.",
};

function isPublicHost(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const h = (u.hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || !h.includes(".") || h === "localhost" || /\.(local|internal|localhost)$/.test(h)) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":")) return false;
  return true;
}

export async function safeFetchHtml(rawUrl) {
  if (!isPublicHost(rawUrl)) return "";
  try {
    const res = await fetch(rawUrl, {
      redirect: "follow",
      headers: { accept: "text/html,application/xhtml+xml;q=0.9", "user-agent": "KeyFlintWebIntelAudit/1.0 (+https://mcp.keyflint.dev/web-intel/)" },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok || !isPublicHost(res.url || rawUrl)) return "";
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (!ct.includes("html")) return "";
    return (await res.text()).slice(0, 262_144);
  } catch {
    return "";
  }
}

const uniq = (arr, max = 12) => [...new Set(arr.filter(Boolean))].slice(0, max);
const normPhone = (s) => String(s || "").replace(/^tel:/i, "").replace(/[^\d+]/g, "");
const stripTags = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

function scanHtmlSignals(html, baseUrl) {
  if (!html) return { telLinks: [], emails: [], whatsapp: [], htmlLinks: [], phonesText: [], formsCount: 0, hasContactForm: false };
  const telLinks = [], emails = [], whatsapp = [], htmlLinks = [];
  const aRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(html)) && htmlLinks.length < 300) {
    const href = m[1].trim(), text = stripTags(m[2]).slice(0, 120);
    if (/^tel:/i.test(href)) telLinks.push(href.replace(/^tel:/i, "").trim());
    else if (/^mailto:/i.test(href)) emails.push(href.replace(/^mailto:/i, "").split("?")[0].trim());
    else if (/wa\.me\/|api\.whatsapp\.com|whatsapp:/i.test(href)) whatsapp.push({ url: href, text: text || "WhatsApp" });
    else if (href && !href.startsWith("#") && !/^javascript:/i.test(href)) {
      try { htmlLinks.push({ url: new URL(href, baseUrl).toString().split("#")[0], text }); } catch { /* url inválida */ }
    }
  }
  const cleanText = stripTags(html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " "));
  const phonesText = (cleanText.match(PHONE_RE) || []).map((p) => p.trim());
  const textEmails = (cleanText.match(EMAIL_RE) || []).filter((em) => !/\.(png|jpg|jpeg|webp|svg|gif|css|js)$/i.test(em));
  const forms = html.match(/<form\b[\s\S]*?<\/form>/gi) || [];
  const hasContactForm = forms.some((f) => /email|tel|mensaje|presupuest|nombre|consulta|textarea/i.test(f));
  return {
    telLinks: uniq(telLinks, 6),
    emails: uniq([...emails, ...textEmails], 6),
    whatsapp: whatsapp.slice(0, 4),
    htmlLinks,
    phonesText: uniq(phonesText, 8),
    formsCount: forms.length,
    hasContactForm,
  };
}

function buildAuditReport({ read, links, seo, stack, meta, htmlSignals }) {
  const allLinks = [];
  const seenUrl = new Set();
  for (const item of [...(links?.internal || []), ...(links?.external || []), ...htmlSignals.htmlLinks]) {
    if (!item?.url || seenUrl.has(item.url)) continue;
    seenUrl.add(item.url);
    allLinks.push({ url: item.url, text: String(item.text || "").trim() });
  }
  const telDigits = new Set(htmlSignals.telLinks.map(normPhone).filter(Boolean));
  const mdPhones = (String(read.markdown || "").match(PHONE_RE) || []).map((p) => p.trim());
  const phonesText = uniq([...htmlSignals.phonesText, ...mdPhones], 10).filter((p) => !telDigits.has(normPhone(p)));

  const linkTarget = (l) => {
    try { const u = new URL(l.url); return `${u.pathname}${u.search} ${l.text}`; } catch { return `${l.url} ${l.text}`; }
  };
  const quoteCtas = allLinks.filter((l) => QUOTE_RE.test(linkTarget(l))).slice(0, 8);
  const portfolioLinks = allLinks.filter((l) => WORKS_RE.test(linkTarget(l))).slice(0, 8);
  const whatsappLinks = uniq([
    ...htmlSignals.whatsapp.map((w) => w.url),
    ...allLinks.filter((l) => /wa\.me\/|whatsapp/i.test(`${l.url} ${l.text}`)).map((l) => l.url),
  ], 4);
  const hasTestimonials = TRUST_RE.test(String(read.markdown || "")) || allLinks.some((l) => TRUST_RE.test(linkTarget(l)));

  const findings = [];
  if (htmlSignals.telLinks.length) {
    findings.push({ level: "ok", area: "Teléfono", detail: `Teléfono clicable (tel:) listo para móvil: ${htmlSignals.telLinks.join(", ")}.` });
  } else if (phonesText.length) {
    findings.push({ level: "warn", area: "Teléfono", detail: `Teléfono visible en texto (${phonesText.slice(0, 2).join(", ")}), pero sin enlace tel: clicable en móvil.` });
  } else {
    findings.push({ level: "bad", area: "Teléfono", detail: "No se detecta teléfono ni enlace tel: visible en esta página." });
  }
  if (whatsappLinks.length) {
    findings.push({ level: "ok", area: "WhatsApp", detail: "Botón o enlace directo a WhatsApp detectado." });
  }
  if (quoteCtas.length && htmlSignals.hasContactForm) {
    findings.push({ level: "ok", area: "Presupuesto", detail: `CTA de contacto/presupuesto (${quoteCtas[0].text || quoteCtas[0].url}) y formulario detectado.` });
  } else if (quoteCtas.length || htmlSignals.formsCount > 0) {
    const what = quoteCtas.length ? `enlace (${quoteCtas[0].text || quoteCtas[0].url}) pero sin formulario visible en portada` : "formulario en página pero sin enlace claro de presupuesto";
    findings.push({ level: "warn", area: "Presupuesto", detail: `Tiene ${what}.` });
  } else {
    findings.push({ level: "bad", area: "Presupuesto", detail: "No se detecta CTA claro de presupuesto/contacto ni formulario." });
  }
  if (portfolioLinks.length) {
    findings.push({ level: "ok", area: "Obras / Casos", detail: `Enlace a obras o proyectos detectado: ${portfolioLinks[0].text || portfolioLinks[0].url}.` });
  } else {
    findings.push({ level: "warn", area: "Obras / Casos", detail: "No se detecta enlace claro a galería de obras, proyectos o reformas realizadas." });
  }

  const score = Number.isFinite(seo?.score) ? seo.score : null;
  const topFixes = (seo?.top_fixes || []).map((f) => SEO_FIX_ES[f] || f);
  const missingAlt = meta?.images?.missing_alt ?? 0;
  const totalImg = meta?.images?.total ?? 0;
  if (score !== null) {
    const level = score >= 80 ? "ok" : score >= 55 ? "warn" : "bad";
    findings.push({ level, area: "SEO on-page", detail: `Puntuación ${score}/100 (${seo.grade || "-"})${topFixes[0] ? `. Prioridad: ${topFixes[0]}` : "."}` });
  }
  if (totalImg > 0 && missingAlt > 0) {
    findings.push({ level: "warn", area: "Imágenes", detail: `${missingAlt} de ${totalImg} imágenes sin texto alternativo (alt).` });
  }

  const h1List = meta?.headings?.h1 || [];
  const techs = (stack?.technologies || []).map((t) => (typeof t === "string" ? t : t?.name)).filter(Boolean);
  const lines = [
    `# Diagnóstico web: ${read.url}`,
    read.title ? `- **Título:** ${read.title}` : null,
    score !== null ? `- **SEO:** ${score}/100 (${seo.grade || "-"})` : null,
    techs.length ? `- **Tecnología:** ${techs.join(", ")}` : null,
    "",
    "## Conversión comercial",
    `- **Teléfonos clicables (tel:):** ${htmlSignals.telLinks.length ? htmlSignals.telLinks.join(", ") : "Ninguno"}`,
    phonesText.length ? `- **Teléfonos en texto sin tel::** ${phonesText.join(", ")}` : null,
    `- **WhatsApp:** ${whatsappLinks.length ? whatsappLinks.join(", ") : "No detectado"}`,
    `- **Emails:** ${htmlSignals.emails.length ? htmlSignals.emails.join(", ") : "No detectado"}`,
    `- **Formularios en la página:** ${htmlSignals.formsCount}${htmlSignals.hasContactForm ? " (contacto/presupuesto)" : ""}`,
    `- **CTAs presupuesto/contacto:** ${quoteCtas.length ? quoteCtas.map((c) => `[${c.text || c.url}](${c.url})`).join(" · ") : "No detectados"}`,
    `- **Obras / Proyectos / Galería:** ${portfolioLinks.length ? portfolioLinks.map((c) => `[${c.text || c.url}](${c.url})`).join(" · ") : "No detectados"}`,
    `- **Reseñas / Testimonios mencionados:** ${hasTestimonials ? "Sí" : "No detectado"}`,
    "",
    "## Hallazgos clave",
    ...findings.map((f) => `- **[${f.area}]** ${f.detail}`),
    topFixes.length ? "\n## Top mejoras SEO\n" + topFixes.map((f, i) => `${i + 1}. ${f}`).join("\n") : null,
  ].filter((x) => x !== null);

  return {
    contact: {
      tel_links: htmlSignals.telLinks,
      phones_text: phonesText,
      whatsapp: whatsappLinks,
      emails: htmlSignals.emails,
      forms_count: htmlSignals.formsCount,
      has_contact_form: htmlSignals.hasContactForm,
      quote_ctas: quoteCtas,
    },
    proof: {
      portfolio_links: portfolioLinks,
      has_testimonials: hasTestimonials,
      images_total: totalImg,
      images_missing_alt: missingAlt,
    },
    seo: {
      score,
      grade: seo?.grade || null,
      description: meta?.description || null,
      h1: h1List,
      canonical: meta?.canonical || null,
      jsonld_types: meta?.jsonld_types || [],
      top_fixes: topFixes,
    },
    stack: {
      technologies: techs,
      generator: stack?.generator || null,
      server: stack?.server || null,
    },
    findings,
    report_md: lines.join("\n"),
  };
}

/**
 * @param callTool (slug, name, args, license) => Promise<string> cuerpo JSON-RPC de la respuesta.
 */
export async function demo(request, env, url, slug, callTool, fetchHtml = safeFetchHtml) {
  const spec = DEMOS[slug];
  if (!spec) return json({ ok: false, error: "No hay demo para este servidor." }, 404);
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return json({ ok: false }, 403);
  if (!env.HUB_DEMO_LICENSE || !env.USAGE_DB) return json({ ok: false, unavailable: true, error: "La demo no está activa ahora mismo." }, 503);

  let input = {};
  try { input = await request.json(); } catch (e) { return json({ ok: false, error: "Petición no válida." }, 400); }
  let args;
  try { args = spec.args(input || {}); } catch (e) { return json({ ok: false, error: e.message }, 400); }

  const db = env.USAGE_DB, day = today(), ipKey = await hash(clientIp(request), env.LIMITS_SALT || "kf-hub");
  const perIp = num(env.DEMO_PER_IP_DAY, 5);
  if (!(await take(db, "demo_ip", ipKey, day, perIp)))
    return json({ ok: false, limit: true, error: `Has usado las ${perIp} demos de hoy. Consigue tu licencia gratis para seguir.` }, 429);
  if (!(await take(db, "demo_all", "all", day, num(env.DEMO_DAILY_CAP, 300)))) {
    await giveBack(db, "demo_ip", ipKey, day);
    return json({ ok: false, limit: true, error: "Las demos de hoy se han agotado. Consigue tu licencia gratis para seguir." }, 429);
  }

  const refundDemo = async () => {
    await giveBack(db, "demo_ip", ipKey, day);
    await giveBack(db, "demo_all", "all", day);
  };

  if (slug === "web-intel" && input?.mode === "audit") {
    const lic = env.HUB_DEMO_LICENSE;
    const settled = await Promise.allSettled([
      callTool(slug, "read_url", args, lic).then(unwrap),
      callTool(slug, "extract_links", { url: args.url, limit: 200 }, lic).then(unwrap),
      callTool(slug, "seo_audit", { url: args.url }, lic).then(unwrap),
      callTool(slug, "tech_stack", { url: args.url }, lic).then(unwrap),
      callTool(slug, "page_metadata", { url: args.url }, lic).then(unwrap),
    ]);
    const readRes = settled[0].status === "fulfilled" ? settled[0].value : { ok: false, error: "El servidor no responde ahora mismo. Inténtalo en un minuto." };
    if (!readRes.ok) {
      await refundDemo();
      return json({ ok: false, error: readRes.error }, 422);
    }
    const read = spec.view(readRes.data);
    const val = (i) => (settled[i].status === "fulfilled" && settled[i].value?.ok ? settled[i].value.data : null);
    const html = typeof fetchHtml === "function" ? await fetchHtml(read.url || args.url).catch(() => "") : "";
    const audit = buildAuditReport({ read, links: val(1), seo: val(2), stack: val(3), meta: val(4), htmlSignals: scanHtmlSignals(html, read.url || args.url) });
    return json({ ok: true, tool: "read_url+extract_links+seo_audit+tech_stack", result: { ...read, audit } });
  }

  let out;
  try {
    out = unwrap(await callTool(slug, spec.tool, args, env.HUB_DEMO_LICENSE));
  } catch (e) {
    out = { ok: false, error: "El servidor no responde ahora mismo. Inténtalo en un minuto." };
  }
  if (!out.ok) {
    await refundDemo();
    return json({ ok: false, error: out.error }, 422);
  }
  return json({ ok: true, tool: spec.tool, result: spec.view(out.data) });
}
