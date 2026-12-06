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
const QUOTE_RE = /presupuest|pedir|solicitar|contact|llamar|cita|consulta|valoraci|reserv|demo|gratuit/i;
const CONTACT_PAGE_RE = /^\/?(?:[a-z]{2}\/)?(?:contacto|contact|contactar|presupuesto|pide-presupuesto|solicitar|solicitud|cita|ubicacion|donde-estamos)(?:\/|\.html?)?$/i;
const WORKS_RE = /obra|proyecto|caso|portfolio|galer[ií]a|trabajo|exito|éxito|realizad|client/i;
const TRUST_RE = /reseñ|opinion|testimonio|valoraci[oó]n|google\s*reviews|estrellas/i;
const PHONE_RE = /(?<![\d.,-])(?:(?:\+|00)34[\s.-]?)?(?:[689][\s.-]?\d|7[\s.-]?[1-9])(?:[\s.-]?\d){7}(?!\d)/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SOCIAL_PATTERNS = [
  ["Instagram", /instagram\.com\/[^/?#]+/i],
  ["LinkedIn", /linkedin\.com\/(?:company|in)\/[^/?#]+/i],
  ["Facebook", /facebook\.com\/[^/?#]+/i],
  ["YouTube", /(?:youtube\.com|youtu\.be)\//i],
  ["TikTok", /tiktok\.com\/@/i],
  ["X", /(?:x\.com|twitter\.com)\/[^/?#]+/i],
  ["Google Maps", /(?:maps\.app\.goo\.gl|google\.[^/]+\/maps|g\.page\/)/i],
];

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
const normPhone = (s) => String(s || "").replace(/^tel:/i, "").replace(/[^\d+]/g, "").replace(/^(?:\+|00)34/, "");
const isMobileEs = (s) => /^[67]\d{8}$/.test(normPhone(s));
const uniqPhones = (arr, max = 8) => {
  const seen = new Set(), out = [];
  for (const p of arr) {
    const k = normPhone(p);
    if (!k || seen.has(k)) continue;
    seen.add(k); out.push(p);
    if (out.length >= max) break;
  }
  return out;
};
const stripTags = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const gradeOf = (n) => (n >= 90 ? "A" : n >= 75 ? "B" : n >= 55 ? "C" : n >= 35 ? "D" : "F");

function extractJsonLd(html) {
  const out = { names: [], phones: [], emails: [], addresses: [], hours: [], rating: null, sameAs: [] };
  if (!html) return out;
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  const stack = [];
  while ((m = re.exec(html)) && stack.length < 30) {
    try {
      const parsed = JSON.parse(m[1].trim());
      stack.push(...(Array.isArray(parsed) ? parsed : [parsed]));
    } catch { /* json-ld malformado */ }
  }
  while (stack.length) {
    const o = stack.pop();
    if (!o || typeof o !== "object") continue;
    if (Array.isArray(o["@graph"])) stack.push(...o["@graph"]);
    if (typeof o.name === "string" && /Organization|LocalBusiness|Company|Store|ProfessionalService|AccountingService|HomeAndConstructionBusiness/i.test(String(o["@type"] || ""))) {
      out.names.push(o.name.trim());
    }
    if (typeof o.telephone === "string") out.phones.push(o.telephone.trim());
    if (typeof o.email === "string") out.emails.push(o.email.replace(/^mailto:/i, "").trim());
    if (Array.isArray(o.sameAs)) out.sameAs.push(...o.sameAs.filter((x) => typeof x === "string"));
    if (typeof o.openingHours === "string") out.hours.push(o.openingHours.trim());
    else if (Array.isArray(o.openingHours)) out.hours.push(...o.openingHours.filter((x) => typeof x === "string"));
    if (o.address && typeof o.address === "object") {
      const a = [o.address.streetAddress, o.address.postalCode, o.address.addressLocality].filter(Boolean).join(", ");
      if (a) out.addresses.push(a);
    }
    if (o.aggregateRating && o.aggregateRating.ratingValue != null && !out.rating) {
      out.rating = { value: String(o.aggregateRating.ratingValue), count: o.aggregateRating.reviewCount ?? null };
    }
    if (o.contactPoint) {
      const pts = Array.isArray(o.contactPoint) ? o.contactPoint : [o.contactPoint];
      for (const p of pts) if (p && typeof p === "object") stack.push(p);
    }
  }
  return {
    names: uniq(out.names, 3),
    phones: uniq(out.phones, 6),
    emails: uniq(out.emails, 6),
    addresses: uniq(out.addresses, 3),
    hours: uniq(out.hours, 4),
    rating: out.rating,
    sameAs: uniq(out.sameAs, 10),
  };
}

function analyzeForms(html) {
  const forms = html.match(/<form\b[\s\S]*?<\/form>/gi) || [];
  let contactForms = 0, newsletterOnly = 0;
  const fieldTags = new Set();
  for (const f of forms) {
    const hasEmail = /type\s*=\s*["']?email|name\s*=\s*["'][^"']*mail/i.test(f);
    const hasTel = /type\s*=\s*["']?tel|name\s*=\s*["'][^"']*(?:tel|phone|movil|móvil)/i.test(f);
    const hasMsg = /<textarea|name\s*=\s*["'][^"']*(?:mensaje|message|consulta|presupuest|comentario)/i.test(f);
    const hasName = /name\s*=\s*["'][^"']*(?:nombre|name|empresa)/i.test(f);
    if (hasTel || hasMsg || (hasEmail && hasName)) {
      contactForms++;
      if (hasName) fieldTags.add("nombre");
      if (hasEmail) fieldTags.add("email");
      if (hasTel) fieldTags.add("teléfono");
      if (hasMsg) fieldTags.add("mensaje");
    } else if (hasEmail) {
      newsletterOnly++;
    }
  }
  return { formsCount: forms.length, contactForms, newsletterOnly, formFields: [...fieldTags] };
}

function scanHtmlSignals(html, baseUrl, sourcePath = "/") {
  const emptyLd = { names: [], phones: [], emails: [], addresses: [], hours: [], rating: null, sameAs: [] };
  if (!html) return { telLinks: [], emails: [], whatsapp: [], htmlLinks: [], phonesText: [], formsCount: 0, contactForms: 0, newsletterOnly: 0, formFields: [], ld: emptyLd, sources: {} };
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
  const formInfo = analyzeForms(html);
  const ld = extractJsonLd(html);
  return {
    telLinks: uniq(telLinks, 6),
    emails: uniq([...emails, ...ld.emails, ...textEmails], 6),
    whatsapp: whatsapp.slice(0, 4),
    htmlLinks,
    phonesText: uniq([...phonesText, ...ld.phones], 8),
    ...formInfo,
    ld,
    sources: { [sourcePath]: { tel: telLinks.length, forms: formInfo.contactForms } },
  };
}

function mergeSignals(a, b) {
  return {
    telLinks: uniq([...a.telLinks, ...b.telLinks], 6),
    emails: uniq([...a.emails, ...b.emails], 6),
    whatsapp: [...a.whatsapp, ...b.whatsapp].slice(0, 4),
    htmlLinks: [...a.htmlLinks, ...b.htmlLinks].slice(0, 400),
    phonesText: uniq([...a.phonesText, ...b.phonesText], 8),
    formsCount: a.formsCount + b.formsCount,
    contactForms: a.contactForms + b.contactForms,
    newsletterOnly: a.newsletterOnly + b.newsletterOnly,
    formFields: uniq([...a.formFields, ...b.formFields], 6),
    ld: {
      names: uniq([...a.ld.names, ...b.ld.names], 3),
      phones: uniq([...a.ld.phones, ...b.ld.phones], 6),
      emails: uniq([...a.ld.emails, ...b.ld.emails], 6),
      addresses: uniq([...a.ld.addresses, ...b.ld.addresses], 3),
      hours: uniq([...a.ld.hours, ...b.ld.hours], 4),
      rating: a.ld.rating || b.ld.rating,
      sameAs: uniq([...a.ld.sameAs, ...b.ld.sameAs], 10),
    },
    sources: { ...a.sources, ...b.sources },
  };
}

function pickContactPage(links, htmlLinks, baseUrl) {
  let base;
  try { base = new URL(baseUrl); } catch { return null; }
  const candidates = [];
  for (const l of [...(links?.internal || []), ...htmlLinks]) {
    if (!l?.url) continue;
    try {
      const u = new URL(l.url);
      if (u.hostname !== base.hostname || u.pathname === base.pathname) continue;
      if (!isPublicHost(u.toString())) continue;
      const p = u.pathname;
      const exact = CONTACT_PAGE_RE.test(p) ? 2 : /contact|presupuest|solicitar|cita/i.test(`${p} ${l.text || ""}`) ? 1 : 0;
      if (exact > 0) candidates.push({ url: u.toString().split("#")[0], rank: exact });
    } catch { /* ignore */ }
  }
  candidates.sort((x, y) => y.rank - x.rank);
  return candidates[0]?.url || null;
}

function detectSocials(allLinks, ldSameAs) {
  const found = {};
  for (const raw of [...allLinks.map((l) => l.url), ...ldSameAs]) {
    for (const [name, re] of SOCIAL_PATTERNS) {
      if (!found[name] && re.test(raw)) found[name] = raw;
    }
  }
  return Object.entries(found).map(([name, url]) => ({ name, url }));
}

const LICENSE_RE = /^LIC-[A-Za-z0-9._~+\/=-]{6,1024}$/;
const CREDIT_ERR_RE = /cr[eé]ditos? insuficientes|sin cr[eé]ditos|insufficient credits|out of credits|licencia.*(inv[aá]lid|revoca|caduca)|unauthorized|402/i;

function buildAuditReport({ read, links, seo, meta, htmlSignals, scannedPages }) {
  const allLinks = [];
  const seenUrl = new Set();
  for (const item of [...(links?.internal || []), ...(links?.external || []), ...htmlSignals.htmlLinks]) {
    if (!item?.url || seenUrl.has(item.url)) continue;
    seenUrl.add(item.url);
    allLinks.push({ url: item.url, text: String(item.text || "").trim() });
  }
  const telDigits = new Set(htmlSignals.telLinks.map(normPhone).filter(Boolean));
  const mdPhones = (String(read.markdown || "").match(PHONE_RE) || []).map((p) => p.trim());
  const phonesText = uniqPhones([...htmlSignals.phonesText, ...mdPhones], 10).filter((p) => !telDigits.has(normPhone(p)));
  const allPhones = uniqPhones([...htmlSignals.telLinks, ...phonesText], 8);
  const mobilePhones = allPhones.filter(isMobileEs);
  const landlinePhones = allPhones.filter((p) => !isMobileEs(p));

  const linkTarget = (l) => {
    try { const u = new URL(l.url); return `${u.pathname}${u.search} ${l.text}`; } catch { return `${l.url} ${l.text}`; }
  };
  const quoteCtas = allLinks.filter((l) => QUOTE_RE.test(linkTarget(l))).slice(0, 8);
  const portfolioLinks = allLinks.filter((l) => WORKS_RE.test(linkTarget(l))).slice(0, 8);
  const whatsappLinks = uniq([
    ...htmlSignals.whatsapp.map((w) => w.url),
    ...allLinks.filter((l) => /wa\.me\/|whatsapp/i.test(`${l.url} ${l.text}`)).map((l) => l.url),
  ], 4);
  const socials = detectSocials(allLinks, htmlSignals.ld.sameAs);
  const hasTestimonials = Boolean(htmlSignals.ld.rating) || TRUST_RE.test(String(read.markdown || "")) || allLinks.some((l) => TRUST_RE.test(linkTarget(l)));
  const hasContactForm = htmlSignals.contactForms > 0;

  let capture = 0;
  if (htmlSignals.telLinks.length) capture += 25;
  else if (phonesText.length) capture += 12;
  if (whatsappLinks.length) capture += 15;
  if (hasContactForm) capture += 25;
  else if (quoteCtas.length) capture += 10;
  if (htmlSignals.emails.length) capture += 10;
  if (portfolioLinks.length) capture += 15;
  if (hasTestimonials || socials.length) capture += 10;
  capture = Math.min(100, capture);
  const captureGrade = gradeOf(capture);

  const findings = [];
  if (htmlSignals.telLinks.length) {
    findings.push({ level: "ok", area: "Teléfono", detail: `Teléfono clicable (tel:) listo para móvil: ${htmlSignals.telLinks.join(", ")}.` });
  } else if (phonesText.length) {
    findings.push({ level: "warn", area: "Teléfono", detail: `Teléfono visible en texto (${phonesText.slice(0, 2).join(", ")}), pero sin enlace tel: clicable en móvil.` });
  } else {
    findings.push({ level: "bad", area: "Teléfono", detail: `No se detecta teléfono ni enlace tel:${scannedPages.length > 1 ? " ni en portada ni en la página de contacto" : ""}.` });
  }
  if (whatsappLinks.length) {
    findings.push({ level: "ok", area: "WhatsApp", detail: "Botón o enlace directo a WhatsApp detectado." });
  } else if (mobilePhones.length && !whatsappLinks.length) {
    findings.push({ level: "warn", area: "WhatsApp", detail: `Hay móvil (${mobilePhones[0]}) pero sin enlace directo a WhatsApp (wa.me).` });
  }
  if (hasContactForm) {
    const flds = htmlSignals.formFields.length ? ` (pide ${htmlSignals.formFields.join(", ")})` : "";
    findings.push({ level: "ok", area: "Contacto", detail: `${htmlSignals.contactForms} formulario(s) de contacto/solicitud${flds}.` });
  } else if (htmlSignals.newsletterOnly > 0) {
    findings.push({ level: "warn", area: "Contacto", detail: "Solo hay caja de newsletter; falta formulario de contacto o solicitud." });
  } else if (quoteCtas.length) {
    findings.push({ level: "warn", area: "Contacto", detail: `Tiene enlace (${quoteCtas[0].text || quoteCtas[0].url}), pero no se ha detectado formulario abierto.` });
  } else {
    findings.push({ level: "bad", area: "Contacto", detail: "No se detecta enlace claro de contacto/solicitud ni formulario." });
  }
  if (portfolioLinks.length) {
    findings.push({ level: "ok", area: "Proyectos / Casos", detail: `Enlace a casos o portfolio detectado: ${portfolioLinks[0].text || portfolioLinks[0].url}.` });
  } else {
    findings.push({ level: "warn", area: "Proyectos / Casos", detail: "No se detecta enlace claro a casos de éxito, proyectos o portfolio." });
  }

  const score = Number.isFinite(seo?.score) ? seo.score : null;
  const checkVal = (id) => (seo?.checks || []).find((c) => c.id === id)?.value;
  const imgCheck = checkVal("img_alt");
  const topFixes = (seo?.top_fixes || []).map((f) => SEO_FIX_ES[f] || f);
  const missingAlt = meta?.images?.missing_alt ?? imgCheck?.missing_alt ?? 0;
  const totalImg = meta?.images?.total ?? imgCheck?.total ?? 0;
  if (score !== null) {
    const level = score >= 80 ? "ok" : score >= 55 ? "warn" : "bad";
    findings.push({ level, area: "SEO on-page", detail: `Puntuación ${score}/100 (${seo.grade || "-"})${topFixes[0] ? `. Prioridad: ${topFixes[0]}` : "."}` });
  }
  if (totalImg > 0 && missingAlt > 0) {
    findings.push({ level: "warn", area: "Imágenes", detail: `${missingAlt} de ${totalImg} imágenes sin texto alternativo (alt).` });
  }

  const verdictParts = [];
  verdictParts.push(capture >= 75 ? `Captación sólida (${capture}/100)` : capture >= 45 ? `Captación mejorable (${capture}/100)` : `Captación débil (${capture}/100)`);
  if (scannedPages.length > 1) verdictParts.push(`rastreando portada y ${new URL(scannedPages[1]).pathname}`);
  if (score !== null) verdictParts.push(`SEO ${score}/100 (${seo.grade || "-"})`);
  const topGap = findings.find((f) => f.level === "bad") || findings.find((f) => f.level === "warn");
  const verdict = `${verdictParts.join(" · ")}.${topGap ? ` Principal freno: ${topGap.detail}` : " Sin bloqueos críticos detectados."}`;

  const h1List = meta?.headings?.h1 || [];
  const desc = meta?.description ?? checkVal("description_present") ?? null;
  const canonical = meta?.canonical ?? checkVal("canonical") ?? null;
  const jsonldTypes = meta?.jsonld_types ?? checkVal("structured_data") ?? [];
  const lines = [
    `# Diagnóstico de contacto y SEO: ${read.url}`,
    read.title ? `- **Título:** ${read.title}` : null,
    `- **Captación y contacto:** ${capture}/100 (${captureGrade})`,
    score !== null ? `- **SEO on-page:** ${score}/100 (${seo.grade || "-"})` : null,
    `- **Páginas revisadas:** ${scannedPages.join(" · ")}`,
    `\n> ${verdict}\n`,
    "## Datos de contacto y presencia",
    `- **Teléfonos clicables (tel:):** ${htmlSignals.telLinks.length ? htmlSignals.telLinks.join(", ") : "Ninguno"}`,
    phonesText.length ? `- **Teléfonos en texto sin tel::** ${phonesText.join(", ")}` : null,
    (mobilePhones.length || landlinePhones.length) ? `- **Tipo de línea:** ${mobilePhones.length} móvil(es) · ${landlinePhones.length} fijo(s)` : null,
    `- **WhatsApp:** ${whatsappLinks.length ? whatsappLinks.join(", ") : "No detectado"}`,
    `- **Emails:** ${htmlSignals.emails.length ? htmlSignals.emails.join(", ") : "No detectado"}`,
    `- **Formularios:** ${htmlSignals.contactForms} de contacto${htmlSignals.formFields.length ? ` (${htmlSignals.formFields.join(", ")})` : ""}${htmlSignals.newsletterOnly ? ` + ${htmlSignals.newsletterOnly} newsletter` : ""}`,
    htmlSignals.ld.addresses.length ? `- **Dirección (Schema):** ${htmlSignals.ld.addresses.join(" · ")}` : null,
    htmlSignals.ld.hours.length ? `- **Horario (Schema):** ${htmlSignals.ld.hours.join(", ")}` : null,
    socials.length ? `- **Redes y Maps:** ${socials.map((s) => `[${s.name}](${s.url})`).join(" · ")}` : null,
    `- **CTAs contacto/solicitud:** ${quoteCtas.length ? quoteCtas.map((c) => `[${c.text || c.url}](${c.url})`).join(" · ") : "No detectados"}`,
    `- **Proyectos / Casos / Portfolio:** ${portfolioLinks.length ? portfolioLinks.map((c) => `[${c.text || c.url}](${c.url})`).join(" · ") : "No detectados"}`,
    `- **Reseñas / Testimonios:** ${htmlSignals.ld.rating ? `${htmlSignals.ld.rating.value}/5 (${htmlSignals.ld.rating.count ?? "?"})` : hasTestimonials ? "Sí" : "No detectado"}`,
    "",
    "## Hallazgos clave",
    ...findings.map((f) => `- **[${f.area}]** ${f.detail}`),
    topFixes.length ? "\n## Top mejoras SEO\n" + topFixes.map((f, i) => `${i + 1}. ${f}`).join("\n") : null,
  ].filter((x) => x !== null);

  return {
    capture_score: capture,
    capture_grade: captureGrade,
    scanned_pages: scannedPages,
    verdict,
    contact: {
      tel_links: htmlSignals.telLinks,
      phones_text: phonesText,
      mobile_count: mobilePhones.length,
      landline_count: landlinePhones.length,
      whatsapp: whatsappLinks,
      emails: htmlSignals.emails,
      forms_count: htmlSignals.formsCount,
      contact_forms: htmlSignals.contactForms,
      has_contact_form: hasContactForm,
      form_fields: htmlSignals.formFields,
      quote_ctas: quoteCtas,
      addresses: htmlSignals.ld.addresses,
      hours: htmlSignals.ld.hours,
      socials,
    },
    proof: {
      portfolio_links: portfolioLinks,
      has_testimonials: hasTestimonials,
      rating: htmlSignals.ld.rating,
      images_total: totalImg,
      images_missing_alt: missingAlt,
    },
    seo: {
      score,
      grade: seo?.grade || null,
      description: desc,
      h1: h1List,
      canonical,
      jsonld_types: Array.isArray(jsonldTypes) ? jsonldTypes : [],
      top_fixes: topFixes,
    },
    findings,
    report_md: lines.join("\n"),
  };
}

async function executeWebAudit(args, callTool, lic, fetchHtml) {
  const settled = await Promise.allSettled([
    callTool("web-intel", "read_url", args, lic).then(unwrap),
    callTool("web-intel", "extract_links", { url: args.url, limit: 200 }, lic).then(unwrap),
    callTool("web-intel", "seo_audit", { url: args.url }, lic).then(unwrap),
  ]);
  const readRes = settled[0].status === "fulfilled" ? settled[0].value : { ok: false, error: "El servidor no responde ahora mismo. Inténtalo en un minuto." };
  if (!readRes.ok) {
    return { ok: false, error: readRes.error, credits: CREDIT_ERR_RE.test(String(readRes.error || "")) };
  }
  const read = DEMOS["web-intel"].view(readRes.data);
  const val = (i) => (settled[i].status === "fulfilled" && settled[i].value?.ok ? settled[i].value.data : null);
  const linksData = val(1);
  const seoData = val(2);
  const baseUrl = read.url || args.url;
  const html = typeof fetchHtml === "function" ? await fetchHtml(baseUrl).catch(() => "") : "";
  let signals = scanHtmlSignals(html, baseUrl, "/");
  const scannedPages = [baseUrl];
  const contactUrl = (!signals.telLinks.length || !signals.contactForms) ? pickContactPage(linksData, signals.htmlLinks, baseUrl) : null;
  if (contactUrl && typeof fetchHtml === "function") {
    const html2 = await fetchHtml(contactUrl).catch(() => "");
    if (html2) {
      scannedPages.push(contactUrl);
      signals = mergeSignals(signals, scanHtmlSignals(html2, contactUrl, new URL(contactUrl).pathname));
    }
  }
  const audit = buildAuditReport({ read, links: linksData, seo: seoData, meta: null, htmlSignals: signals, scannedPages });
  const rem = seoData?.billing?.credits_remaining ?? linksData?.billing?.credits_remaining ?? readRes.data?.billing?.credits_remaining ?? null;
  return { ok: true, result: { ...read, audit }, credits_remaining: typeof rem === "number" ? rem : null };
}

/**
 * Análisis individual o por lotes usando la licencia propia del usuario (5 créditos/URL).
 * @param callTool (slug, name, args, license) => Promise<string>
 */
export async function webAuditBatch(request, env, url, callTool, fetchHtml = safeFetchHtml) {
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return json({ ok: false }, 403);
  let input = {};
  try { input = await request.json(); } catch { return json({ ok: false, error: "Petición no válida." }, 400); }
  const license = String(request.headers.get("x-license-key") || input?.license || "").trim();
  if (!LICENSE_RE.test(license)) {
    return json({ ok: false, error: "Escribe tu correo o licencia LIC-… para analizar en lote." }, 401);
  }
  let args;
  try { args = DEMOS["web-intel"].args(input || {}); } catch (e) { return json({ ok: false, error: e.message }, 400); }
  const out = await executeWebAudit(args, callTool, license, fetchHtml);
  if (!out.ok) return json({ ok: false, credits: !!out.credits, error: out.error }, out.credits ? 402 : 422);
  return json({ ok: true, tool: "read_url+extract_links+seo_audit", credits_remaining: out.credits_remaining, result: out.result });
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
    const out = await executeWebAudit(args, callTool, env.HUB_DEMO_LICENSE, fetchHtml);
    if (!out.ok) {
      await refundDemo();
      return json({ ok: false, error: out.error }, 422);
    }
    return json({ ok: true, tool: "read_url+extract_links+seo_audit", result: out.result });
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
