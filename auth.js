import { randomBytes, scrypt, timingSafeEqual, createHash } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const COOKIE = "solutionlab_session";
const SESSION_MS = 8 * 60 * 60 * 1000;
const options = { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
const digest = value => createHash("sha256").update(value).digest("hex");
const cookieOptions = { httpOnly: true, sameSite: "strict", path: "/" };

// Local HTTP only: production needs HTTPS, Secure cookies, recovery, and review.
export function assertLocalAuthRuntime(env = process.env) {
  if (env.NODE_ENV === "production" || env.AWS_LAMBDA_FUNCTION_NAME || env.AWS_LAMBDA_HTTP_ENDPOINT) {
    throw new Error("Local-only accounts cannot run in production or AWS Lambda. Configure a reviewed public authentication service first.");
  }
}

export async function createLocalAuth(db) {
  assertLocalAuthRuntime();
  const users = db.collection("users");
  const sessions = db.collection("sessions");
  await users.createIndex({ username: 1 }, { unique: true });
  await sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  const dummySalt = randomBytes(16).toString("hex");
  // A bounded local throttle also limits concurrent password-hash memory use.
  let attempts = 0;
  let windowEnd = 0;
  let hashing = false;

  function token(req) {
    const values = (req.get("cookie") || "").split(";").map(part => part.trim())
      .filter(part => part.startsWith(`${COOKIE}=`));
    if (values.length !== 1) return null;
    const value = values[0].slice(COOKIE.length + 1);
    return /^[a-f0-9]{64}$/.test(value) ? value : null;
  }
  async function revoke(req) {
    const value = token(req);
    if (value) await sessions.deleteOne({ _id: digest(value) });
  }
  async function identify(req) {
    const value = token(req);
    if (!value) return null;
    const session = await sessions.findOne({ _id: digest(value), expiresAt: { $gt: new Date() } });
    if (!session) return null;
    const user = await users.findOne({ _id: session.userId });
    return user ? { id: user._id.toString(), username: user.username } : null;
  }
  async function requireUser(req, res, next) {
    req.user = await identify(req);
    if (!req.user) return res.status(401).json({ error: "Sign in to use saved plans." });
    next();
  }
  async function signIn(req, res, register) {
    const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!/^[a-z0-9_-]{3,32}$/.test(username) || password.length < 15 || password.length > 128) {
      return res.status(400).json({ error: "Use a username with 3–32 letters, numbers, dashes, or underscores and a password with 15–128 characters." });
    }
    if (Date.now() >= windowEnd) { attempts = 0; windowEnd = Date.now() + 60000; }
    if (hashing || attempts >= 20) {
      res.set("Retry-After", "60");
      return res.status(429).json({ error: "Please wait a minute before trying to sign in again." });
    }
    attempts += 1;
    hashing = true;
    try {
      let user = await users.findOne({ username });
      const salt = register ? randomBytes(16).toString("hex") : (user?.salt || dummySalt);
      const hash = await derive(password, salt, 64, options);
      if (register) {
        if (user) return res.status(409).json({ error: "That username is unavailable." });
        const record = { username, salt, passwordHash: hash.toString("hex") };
        try {
          const result = await users.insertOne(record);
          user = { ...record, _id: result.insertedId };
        } catch (error) {
          if (error.code === 11000) return res.status(409).json({ error: "That username is unavailable." });
          throw error;
        }
      } else if (!user || !timingSafeEqual(hash, Buffer.from(user.passwordHash, "hex"))) {
        return res.status(401).json({ error: "Username or password is incorrect." });
      }
      // Verify password -> replace this browser's old session -> issue a random session.
      await revoke(req);
      const value = randomBytes(32).toString("hex");
      await sessions.insertOne({ _id: digest(value), userId: user._id, expiresAt: new Date(Date.now() + SESSION_MS) });
      res.cookie(COOKIE, value, { ...cookieOptions, maxAge: SESSION_MS });
      res.status(register ? 201 : 200).json({ user: { id: user._id.toString(), username: user.username } });
    } finally { hashing = false; }
  }
  function mount(app) {
    app.get("/api/auth-mode", (_req, res) => res.json({ mode: "local" }));
    app.get("/api/session", async (req, res) => res.json({ user: await identify(req) }));
    app.post("/api/register", (req, res) => signIn(req, res, true));
    app.post("/api/login", (req, res) => signIn(req, res, false));
    app.post("/api/logout", async (req, res) => {
      await revoke(req);
      res.clearCookie(COOKIE, cookieOptions);
      res.json({ signedOut: true });
    });
  }
  return { mount, requireUser };
}
