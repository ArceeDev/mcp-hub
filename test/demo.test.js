import assert from "node:assert/strict";
import { test } from "node:test";
import { demo, unwrap } from "../src/demo.js";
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

test("web-intel audit: diagnóstico comercial + SEO con teléfonos, presupuesto, obras y SSRF cerrado", async () => {
  const seen = [];
  const call = async (_slug, name, args) => {
    seen.push(name);
    if (name === "read_url") return rpc({ url: args.url, title: "Reformas Madrid", word_count: 320, markdown: "Reformas integrales. Llámanos al 912 345 678." });
    if (name === "extract_links") return rpc({ url: args.url, internal: [{ url: "https://reformas.example.com/presupuesto", text: "Pide presupuesto" }, { url: "https://reformas.example.com/obras", text: "Nuestras obras" }], external: [{ url: "https://wa.me/34600111222", text: "WhatsApp" }] });
    if (name === "seo_audit") return rpc({ url: args.url, score: 72, grade: "C", top_fixes: ["Add <meta name=description>.", "Use exactly one <h1>."] });
    if (name === "tech_stack") return rpc({ url: args.url, technologies: [{ name: "WordPress", evidence: "html" }, { name: "Elementor", evidence: "html" }] });
    if (name === "page_metadata") return rpc({ url: args.url, headings: { h1: ["Reformas"] }, images: { total: 8, missing_alt: 3 } });
    return rpc({});
  };
  const html = '<header><a href="tel:+34912345678">912 345 678</a></header><form><input type="email" name="email"><textarea name="mensaje"></textarea></form>';
  const res = await demo(post("/api/demo/web-intel", { url: "reformas.example.com", mode: "audit" }), env(), URL0, "web-intel", call, async () => html);
  const d = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(seen.sort(), ["extract_links", "page_metadata", "read_url", "seo_audit", "tech_stack"]);
  assert.deepEqual(d.result.audit.contact.tel_links, ["+34912345678"]);
  assert.equal(d.result.audit.contact.has_contact_form, true);
  assert.equal(d.result.audit.contact.quote_ctas.length, 1);
  assert.equal(d.result.audit.proof.portfolio_links.length, 1);
  assert.equal(d.result.audit.seo.score, 72);
  assert.equal(d.result.audit.seo.top_fixes[0], 'Añadir <meta name="description">.');
  assert.deepEqual(d.result.audit.stack.technologies, ["WordPress", "Elementor"]);
  assert.match(d.result.audit.report_md, /# Diagnóstico web:/);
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
