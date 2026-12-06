import assert from "node:assert/strict";
import { test } from "node:test";
import { demo, webAuditBatch, unwrap } from "../src/demo.js";
import { fakeD1, post } from "./helpers.js";

const URL0 = new URL("https://mcp.keyflint.dev/");
const rpc = (structured) => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { structuredContent: structured, content: [] } });

function env(extra = {}) {
  return { USAGE_DB: fakeD1(), HUB_DEMO_LICENSE: "LIC-hub-demo-123", ...extra };
}

test("web-intel: llama a read_url con la licencia del hub y recorta la salida", async () => {
  const calls = [];
  const call = async (slug, name, args, lic) => {
    calls.push({ slug, name, args, lic });
    return rpc({ url: args.url, title: "Hola", word_count: 3, markdown: "x".repeat(9000), billing: { credits_charged: 1 } });
  };
  const res = await demo(post("/api/demo/web-intel", { url: "example.com" }), env(), URL0, "web-intel", call);
  const d = await res.json();
  assert.equal(res.status, 200);
  assert.equal(calls[0].name, "read_url");
  assert.equal(calls[0].args.url, "https://example.com/");
  assert.equal(calls[0].lic, "LIC-hub-demo-123");
  assert.equal(d.result.markdown.length, 6000);
  assert.equal("billing" in d.result, false);
});

test("valida entradas antes de gastar cupo", async () => {
  const e = env();
  const call = async () => { throw new Error("no debería llamarse"); };
  assert.equal((await demo(post("/x", { url: "ftp://a.b" }), e, URL0, "web-intel", call)).status, 400);
  assert.equal((await demo(post("/x", { content: "" }), e, URL0, "norma43", call)).status, 400);
  assert.equal((await demo(post("/x", { content: "a;b\n", target: "sap" }), e, URL0, "contabridge", call)).status, 400);
  assert.equal((await demo(post("/x", {}), e, URL0, "verifactu", call)).status, 404);
  assert.equal(e.USAGE_DB.raw.prepare("SELECT COUNT(*) c FROM hub_limits").get().c, 0);
});

test("límite por IP y día; un error del servidor no gasta cupo", async () => {
  const e = env({ DEMO_PER_IP_DAY: "2" });
  const bad = async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "Fichero no válido" }] } });
  const good = async () => rpc({ valid: true, summary: { movements: 2 }, accounts: [] });
  const r0 = await demo(post("/x", { content: "11..." }), e, URL0, "norma43", bad);
  assert.equal(r0.status, 422);
  assert.match((await r0.json()).error, /no válido/);
  for (let i = 0; i < 2; i++) assert.equal((await demo(post("/x", { content: "11..." }), e, URL0, "norma43", good)).status, 200);
  const r3 = await demo(post("/x", { content: "11..." }), e, URL0, "norma43", good);
  assert.equal(r3.status, 429);
  assert.equal((await demo(post("/x", { content: "11..." }, "198.51.100.2"), e, URL0, "norma43", good)).status, 200);
});

test("tope global diario", async () => {
  const e = env({ DEMO_DAILY_CAP: "1" });
  const good = async () => rpc({ format: "a3", filename: "SUENLACE.DAT", content: "x" });
  assert.equal((await demo(post("/x", { content: "a;b\n" }), e, URL0, "contabridge", good)).status, 200);
  assert.equal((await demo(post("/x", { content: "a;b\n" }, "198.51.100.3"), e, URL0, "contabridge", good)).status, 429);
});

test("sin licencia interna la demo está apagada", async () => {
  const res = await demo(post("/x", { url: "a.com" }), { USAGE_DB: fakeD1() }, URL0, "web-intel", async () => "");
  assert.equal(res.status, 503);
});

test("web-intel audit: sigue a /contacto cuando falta en portada, extrae JSON-LD/redes/campos y puntúa captación", async () => {
  const seen = [];
  const call = async (_slug, name, args) => {
    seen.push(name);
    if (name === "read_url") return rpc({ url: args.url, title: "Empresa Ejemplo", word_count: 320, markdown: "Servicios integrales." });
    if (name === "extract_links") return rpc({ url: args.url, internal: [{ url: "https://ejemplo.example.com/contacto", text: "Contacto" }, { url: "https://ejemplo.example.com/proyectos", text: "Nuestros proyectos" }], external: [{ url: "https://instagram.com/empresa", text: "IG" }] });
    if (name === "seo_audit") return rpc({ url: args.url, score: 82, grade: "B", top_fixes: ["Add <meta name=description>."], checks: [{ id: "img_alt", value: { total: 8, missing_alt: 3 } }] });
    return rpc({});
  };
  const homeHtml = '<nav><a href="/contacto">Contacto</a></nav><script type="application/ld+json">{"@type":"LocalBusiness","name":"Empresa Ejemplo","address":{"streetAddress":"C/ Mayor 1","postalCode":"28001","addressLocality":"Madrid"},"aggregateRating":{"ratingValue":"4.8","reviewCount":24}}</script>';
  const contactHtml = '<a href="tel:+34611223344">611 22 33 44</a><a href="https://wa.me/34611223344">WhatsApp</a><form><input name="nombre"><input type="email" name="email"><textarea name="mensaje"></textarea></form>';
  const fetched = [];
  const res = await demo(post("/api/demo/web-intel", { url: "ejemplo.example.com", mode: "audit" }), env(), URL0, "web-intel", call, async (u) => {
    fetched.push(u);
    return u.includes("/contacto") ? contactHtml : homeHtml;
  });
  const d = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(seen.sort(), ["extract_links", "read_url", "seo_audit"]);
  assert.equal(fetched.length, 2);
  assert.equal(d.result.audit.scanned_pages.length, 2);
  assert.deepEqual(d.result.audit.contact.tel_links, ["+34611223344"]);
  assert.equal(d.result.audit.contact.mobile_count, 1);
  assert.equal(d.result.audit.contact.has_contact_form, true);
  assert.deepEqual(d.result.audit.contact.form_fields.sort(), ["email", "mensaje", "nombre"]);
  assert.deepEqual(d.result.audit.contact.addresses, ["C/ Mayor 1, 28001, Madrid"]);
  assert.equal(d.result.audit.contact.socials[0].name, "Instagram");
  assert.equal(d.result.audit.proof.rating.value, "4.8");
  assert.equal(d.result.audit.proof.images_total, 8);
  assert.equal(d.result.audit.proof.images_missing_alt, 3);
  assert.equal(d.result.audit.capture_score, 90);
  assert.equal(d.result.audit.seo.score, 82);
  assert.match(d.result.audit.verdict, /Captación sólida \(90\/100\)/);
  assert.match(d.result.audit.report_md, /# Diagnóstico de contacto y SEO:/);
});

test("webAuditBatch cobra sobre licencia del usuario y corta con 402 si faltan créditos", async () => {
  const noLic = await webAuditBatch(post("/api/web-intel/lote", { url: "ejemplo.com" }), env(), URL0, async () => "");
  assert.equal(noLic.status, 401);

  const makeReq = () => new Request("https://mcp.keyflint.dev/api/web-intel/lote", {
    method: "POST",
    headers: { "content-type": "application/json", "x-license-key": "LIC-user-abc123" },
    body: JSON.stringify({ url: "ejemplo.example.com" }),
  });
  let seenLic = null;
  const callOk = async (_slug, name, args, lic) => {
    seenLic = lic;
    if (name === "read_url") return rpc({ url: args.url, title: "T", word_count: 50, markdown: "Hola" });
    if (name === "extract_links") return rpc({ url: args.url, internal: [], external: [] });
    if (name === "seo_audit") return rpc({ url: args.url, score: 80, grade: "B", top_fixes: [], checks: [], billing: { credits_remaining: 95 } });
    return rpc({});
  };
  const rOk = await webAuditBatch(makeReq(), env(), URL0, callOk, async () => "");
  const dOk = await rOk.json();
  assert.equal(rOk.status, 200);
  assert.equal(seenLic, "LIC-user-abc123");
  assert.equal(dOk.credits_remaining, 95);

  const call402 = async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "Insufficient credits (402)" }] } });
  const r402 = await webAuditBatch(makeReq(), env(), URL0, call402, async () => "");
  assert.equal(r402.status, 402);
  assert.equal((await r402.json()).credits, true);
});

test("web-intel audit: detecta teléfono en texto sin tel: y degrada limpio si fallan subherramientas", async () => {
  const call = async (_slug, name, args) => {
    if (name === "read_url") return rpc({ url: args.url, title: "Obras Pérez", word_count: 80, markdown: "Teléfono 611 22 33 44." });
    return JSON.stringify({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "error temporal" }] } });
  };
  const res = await demo(post("/api/demo/web-intel", { url: "https://obras.example.com", mode: "audit" }), env(), URL0, "web-intel", call, async () => "<p>Tel: 611 22 33 44</p>");
  const d = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(d.result.audit.contact.tel_links, []);
  assert.deepEqual(d.result.audit.contact.phones_text, ["611 22 33 44"]);
  assert.equal(d.result.audit.findings[0].level, "warn");
  assert.match(d.result.audit.findings[0].detail, /sin enlace tel:/);
});

test("safeFetchHtml bloquea destinos locales/privados", async () => {
  const { safeFetchHtml } = await import("../src/demo.js");
  assert.equal(await safeFetchHtml("http://localhost:8080/"), "");
  assert.equal(await safeFetchHtml("http://127.0.0.1/"), "");
  assert.equal(await safeFetchHtml("http://169.254.169.254/latest/meta-data/"), "");
});

test("unwrap entiende result.result y errores JSON-RPC", () => {
  assert.deepEqual(unwrap(JSON.stringify({ result: { structuredContent: { result: { a: 1 } } } })), { ok: true, data: { a: 1 } });
  assert.equal(unwrap(JSON.stringify({ error: { message: "Sin saldo" } })).error, "Sin saldo");
  assert.equal(unwrap("<html>").ok, false);
});
