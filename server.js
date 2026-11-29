import express from "express";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { suggestStartingPoint } from "./recommendation.js";

const root = path.dirname(fileURLToPath(import.meta.url));
export function createApp(store, auth, { publicOrigin = null, publicInboundHost = null } = {}) {
  if (!auth?.mount || !auth?.requireUser) throw new Error("Saved plans require authentication.");
  if (!["create", "list", "get", "update", "delete"].every(method => typeof store?.[method] === "function")) {
    throw new Error("Saved plans require a complete owner-scoped store.");
  }
  const app = express();
  app.disable("x-powered-by");
  // The public host is an explicit HTTPS allowlist entry; local mode stays loopback-only.
  app.use((req, res, next) => {
    const host = req.get("host") || "";
    const expectedOrigin = publicOrigin || `http://${host}`;
    if (publicOrigin) {
      if ((publicInboundHost || new URL(publicOrigin).host) !== host) return res.sendStatus(403);
      if (req.get("origin") && req.get("origin") !== expectedOrigin) return res.sendStatus(403);
      if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && req.get("origin") !== expectedOrigin) return res.sendStatus(403);
    } else {
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return res.sendStatus(403);
      if (req.get("origin") && req.get("origin") !== expectedOrigin) return res.sendStatus(403);
    }
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "no-store");
    if (publicOrigin) {
      res.set("Referrer-Policy", "no-referrer");
      res.set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
      res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });
  app.use("/api", (req, res, next) => {
    if (["POST", "PUT", "DELETE"].includes(req.method) && !req.is("application/json")) return res.status(415).json({ error: "Send JSON data." });
    next();
  });
  app.use(express.json({ limit: "8kb" }));
  auth.mount(app);
  // Never trust a caller-supplied owner ID. Check the session on every plan request.
  app.use("/api/assessments", auth.requireUser);
  function readNeed(body) {
    const need = typeof body?.need === "string" ? body.need.trim() : "";
    return need.length > 0 && need.length <= 400 ? need : null;
  }
  app.post("/api/recommendations", (req, res) => {
    const need = readNeed(req.body);
    if (!need) return res.status(400).json({ error: "Describe a need using 1–400 characters." });
    res.json({ need, recommendation: suggestStartingPoint(need) });
  });
  app.post("/api/assessments", async (req, res) => {
    const need = readNeed(req.body);
    if (!need) return res.status(400).json({ error: "Describe a need using 1–400 characters." });
    // Recompute on the server rather than trusting client-supplied results.
    const plan = { need, recommendation: suggestStartingPoint(need), createdAt: new Date().toISOString() };
    res.status(201).json(await store.create(req.user.id, plan));
  });
  app.get("/api/assessments", async (req, res) => {
    res.json(await store.list(req.user.id));
  });
  app.get("/api/assessments/:id", async (req, res) => {
    if (!/^[a-f\d]{24}$/i.test(req.params.id)) return res.status(400).json({ error: "Invalid plan ID." });
    const plan = await store.get(req.user.id, req.params.id);
    if (!plan) return res.status(404).json({ error: "Plan not found." });
    res.json(plan);
  });
  // Edit: check ID and need -> recompute the suggestion -> save -> return the saved plan.
  app.put("/api/assessments/:id", async (req, res) => {
    if (!/^[a-f\d]{24}$/i.test(req.params.id)) return res.status(400).json({ error: "Invalid plan ID." });
    const need = readNeed(req.body);
    if (!need) return res.status(400).json({ error: "Describe a need using 1–400 characters." });
    const plan = await store.update(req.user.id, req.params.id, { need, recommendation: suggestStartingPoint(need) });
    if (!plan) return res.status(404).json({ error: "Plan not found." });
    res.json(plan);
  });
  // Delete: check ID and explicit confirmation -> remove one plan -> confirm the result.
  // Match owner and ID in the write itself, not in a separate check first.
  app.delete("/api/assessments/:id", async (req, res) => {
    if (!/^[a-f\d]{24}$/i.test(req.params.id)) return res.status(400).json({ error: "Invalid plan ID." });
    if (req.body?.confirm !== true) return res.status(400).json({ error: "Confirm before deleting this plan." });
    if (!await store.delete(req.user.id, req.params.id)) return res.status(404).json({ error: "Plan not found." });
    res.json({ deleted: true, id: req.params.id });
  });
  // Explicit files only: never expose source internals, database files, or secrets.
  app.get("/", (_req, res) => res.sendFile(path.join(root, "index.html")));
  app.get("/script.js", (_req, res) => res.sendFile(path.join(root, "script.js")));
  app.get("/vendor/bootstrap.min.css", (_req, res) => res.sendFile(path.join(root, "node_modules/bootstrap/dist/css/bootstrap.min.css")));
  app.use("/api", (_req, res) => res.status(404).json({ error: "API route not found." }));
  app.use((error, _req, res, _next) => {
    const status = error.type === "entity.parse.failed" ? 400 : error.type === "entity.too.large" ? 413 : 503;
    res.status(status).json({ error: status === 503 ? "Storage is unavailable. Please try again." : "Invalid request body." });
  });
  return app;
}
