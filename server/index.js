import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { createStandaloneAuthHandlers } from "./standalone-auth.js";
import * as validation from "./validation.js";
import { createMongoRateLimitStore, createRateLimiter, isSameOrigin } from "./security.js";
import { createSharePassword, verifySharePassword } from "./share-security.js";
import { scheduleReview } from "./review-scheduler.js";

const { normalizePaste, normalizeShareExpiry, normalizeShareViewLimit, shareViewLimitReached, validateImportBatch, LANGUAGES } = validation;
const Schema = mongoose.Schema;
const SESSION_COOKIE = "paste_session";
const MUTATING_METHODS = new Set(["POST", "PATCH", "DELETE"]);
const responseStatuses = new WeakMap();

const userSchema = new Schema({ tokenVersion: { type: Number, default: 0 } }, {
  collection: "users", strict: false, versionKey: false
});
const ticketSchema = new Schema({
  ticketId: { type: String, required: true, unique: true, index: true },
  userId: { type: Schema.Types.ObjectId, required: true, index: true },
  tokenVersion: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true, expires: 0 }
}, { collection: "integration_tickets", timestamps: true, versionKey: false });
const folderSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  name: { type: String, required: true, trim: true, maxlength: 40 },
  nameKey: { type: String, required: true },
  color: { type: String, default: "blue", enum: ["blue", "violet", "green", "amber", "rose", "slate"] }
}, { collection: "paste_folders", timestamps: true, versionKey: false });
folderSchema.index({ userId: 1, nameKey: 1 }, { unique: true });

const revisionSchema = new Schema({
  revisionId: { type: String, required: true },
  title: { type: String, required: true },
  content: { type: String, required: true },
  language: { type: String, required: true },
  category: { type: String, default: "solution" },
  problemTitle: { type: String, default: "" },
  problemUrl: { type: String, default: "" },
  difficulty: { type: String, default: "" },
  topic: { type: String, default: "" },
  approach: { type: String, default: "" },
  timeComplexity: { type: String, default: "" },
  spaceComplexity: { type: String, default: "" },
  keyTakeaway: { type: String, default: "" },
  tags: { type: [String], default: [] },
  changedAt: { type: Date, required: true }
}, { _id: false });
const pasteSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  title: { type: String, required: true, trim: true, maxlength: 100 },
  content: { type: String, required: true, maxlength: 1048576 },
  language: { type: String, default: "text", maxlength: 30 },
  category: { type: String, enum: ["snippet", "solution", "template", "notes"], default: "snippet" },
  problemTitle: { type: String, default: "", maxlength: 120 },
  problemUrl: { type: String, default: "", maxlength: 250 },
  difficulty: { type: String, enum: ["", "Easy", "Medium", "Hard"], default: "" },
  topic: { type: String, default: "", maxlength: 60 },
  approach: { type: String, default: "", maxlength: 2000 },
  timeComplexity: { type: String, default: "", maxlength: 80 },
  spaceComplexity: { type: String, default: "", maxlength: 80 },
  keyTakeaway: { type: String, default: "", maxlength: 1000 },
  tags: { type: [String], default: [] },
  visibility: { type: String, enum: ["private", "unlisted"], default: "private" },
  shareId: { type: String, sparse: true, unique: true },
  shareExpiresAt: { type: Date, default: null },
  shareViewLimit: { type: Number, default: 0, min: 0, max: 100 },
  shareViewCount: { type: Number, default: 0, min: 0 },
  sharePasswordSalt: { type: String, default: "" },
  sharePasswordHash: { type: String, default: "" },
  folderId: { type: Schema.Types.ObjectId, default: null },
  isPinned: { type: Boolean, default: false },
  reviewStatus: { type: String, enum: ["new", "learning", "review"], default: "new" },
  reviewDueAt: { type: Date, default: null },
  reviewIntervalDays: { type: Number, default: 0, min: 0 },
  reviewRepetitions: { type: Number, default: 0, min: 0 },
  reviewEaseFactor: { type: Number, default: 2.5, min: 1.3, max: 3.5 },
  lastReviewedAt: { type: Date, default: null },
  viewCount: { type: Number, default: 0 },
  history: { type: [revisionSchema], default: [] }
}, { collection: "code_pastes", timestamps: true, versionKey: false });
pasteSchema.index({ userId: 1, updatedAt: -1 });
pasteSchema.index({ userId: 1, isPinned: -1, updatedAt: -1 });
pasteSchema.index({ userId: 1, folderId: 1, updatedAt: -1 });
pasteSchema.index({ userId: 1, language: 1, updatedAt: -1 });
pasteSchema.index({ userId: 1, category: 1, problemTitle: 1, language: 1 });
pasteSchema.index({ userId: 1, category: 1, reviewDueAt: 1 });

const User = mongoose.models.User || mongoose.model("User", userSchema);
const IntegrationTicket = mongoose.models.IntegrationTicket || mongoose.model("IntegrationTicket", ticketSchema);
const Folder = mongoose.models.PasteFolder || mongoose.model("PasteFolder", folderSchema);
const CodePaste = mongoose.models.CodePaste || mongoose.model("CodePaste", pasteSchema);

const rateLimitBucketSchema = new Schema({
  key: { type: String, required: true, unique: true },
  count: { type: Number, required: true, min: 1 },
  expiresAt: { type: Date, required: true }
}, { collection: "rate_limit_buckets", versionKey: false });
rateLimitBucketSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const RateLimitBucket = mongoose.models.RateLimitBucket ||
  mongoose.model("RateLimitBucket", rateLimitBucketSchema);

let connectionPromise;
async function connect() {
  if (!process.env.MONGODB_URI) {
    const error = new Error("Paste Vault is not configured with a database.");
    error.status = 503;
    throw error;
  }
  if (mongoose.connection.readyState === 1) return;
  if (!connectionPromise) {
    connectionPromise = mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 8000, maxPoolSize: 5, bufferCommands: false
    }).catch((error) => { connectionPromise = null; throw error; });
  }
  await connectionPromise;
}

const rateLimit = createRateLimiter({
  sharedStore: createMongoRateLimitStore({
    model: RateLimitBucket,
    connect
  })
});

function send(res, status, payload) {
  // Set Node's response status explicitly so completion logs and platform
  // request metadata reflect the same status returned to the client.
  res.statusCode = status;
  responseStatuses.set(res, status);
  res.setHeader("Cache-Control", "no-store");
  return res.status(status).json(payload);
}
function secret() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    const error = new Error("Paste Vault authentication is not configured.");
    error.status = 503;
    throw error;
  }
  return process.env.JWT_SECRET;
}
function readCookie(req) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0 || part.slice(0, index).trim() !== SESSION_COOKIE) continue;
    try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return null; }
  }
  return null;
}
function setCookie(res, token) {
  const secure = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
  res.setHeader("Set-Cookie", SESSION_COOKIE + "=" + encodeURIComponent(token) +
    `; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${secure ? "; Secure" : ""}`);
}
function clearCookie(res) {
  const secure = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
  res.setHeader("Set-Cookie", SESSION_COOKIE + `=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`);
}
function bodyOf(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") { try { return JSON.parse(req.body); } catch { return {}; } }
  return {};
}
async function requireUser(req) {
  const token = readCookie(req);
  if (!token) return null;
  let payload;
  try { payload = jwt.verify(token, secret(), { audience: "paste-app-session", issuer: "paste-app" }); }
  catch { return null; }
  if (!payload || !mongoose.isValidObjectId(payload.sub)) return null;
  const user = await User.findById(payload.sub).select("_id name email tokenVersion authProviders pasteProfile").lean();
  if (!user || Number(user.tokenVersion || 0) !== Number(payload.ver || 0)) return null;
  return user;
}

const standaloneAuth = createStandaloneAuthHandlers({
  User, requireUser, send, bodyOf, secret, setCookie, clearCookie
});
function makeError(res, error, fallback) {
  const status = Number(error.status) || (error.code === 11000 ? 409 : error.name === "ValidationError" ? 400 : 500);
  const message = status >= 500
    ? fallback
    : status === 409
      ? "A conflicting record already exists. Refresh and try again."
      : error.message;
  return send(res, status, { error: message });
}

async function ownedFolderId(userId, folderId) {
  const value = String(folderId || "").trim();
  if (!value) return null;
  if (!mongoose.isValidObjectId(value)) {
    const error = new Error("Choose a valid folder.");
    error.status = 400;
    throw error;
  }
  const folder = await Folder.findOne({ _id: value, userId }).select("_id").lean();
  if (!folder) {
    const error = new Error("That folder does not exist in your workspace.");
    error.status = 404;
    throw error;
  }
  return folder._id;
}

function setSharePassword(paste, password) {
  const protectedValue = createSharePassword(password);
  paste.sharePasswordSalt = protectedValue.salt;
  paste.sharePasswordHash = protectedValue.hash;
}

function addHistoryRevision(paste) {
  paste.history.unshift({
    revisionId: crypto.randomUUID(),
    title: paste.title,
    content: paste.content,
    language: paste.language,
    category: paste.category,
    problemTitle: paste.problemTitle,
    problemUrl: paste.problemUrl,
    difficulty: paste.difficulty,
    topic: paste.topic,
    approach: paste.approach,
    timeComplexity: paste.timeComplexity,
    spaceComplexity: paste.spaceComplexity,
    keyTakeaway: paste.keyTakeaway,
    tags: paste.tags,
    changedAt: new Date()
  });
  paste.history = paste.history.slice(0, 20);

  // Keep revision snapshots well below MongoDB's 16 MB document limit.
  let storedBytes = 0;
  const retained = [];
  for (const revision of paste.history) {
    const revisionBytes = Buffer.byteLength(String(revision.content || ""), "utf8");
    if (retained.length > 0 && storedBytes + revisionBytes > 5 * 1024 * 1024) continue;
    retained.push(revision);
    storedBytes += revisionBytes;
  }
  paste.history = retained;
}
function publicPaste(paste, includeContent) {
  const result = {
    id: String(paste._id), title: paste.title, language: paste.language,
    category: paste.category, problemTitle: paste.problemTitle || "",
    problemUrl: paste.problemUrl || "", difficulty: paste.difficulty || "",
    topic: paste.topic || "",
    approach: paste.approach || "",
    timeComplexity: paste.timeComplexity || "",
    spaceComplexity: paste.spaceComplexity || "",
    keyTakeaway: paste.keyTakeaway || "",
    tags: paste.tags || [],
    visibility: paste.visibility, shareId: paste.visibility === "unlisted" ? paste.shareId : "",
    shareExpiresAt: paste.visibility === "unlisted" ? paste.shareExpiresAt || null : null,
    shareViewLimit: paste.visibility === "unlisted" ? Number(paste.shareViewLimit || 0) : 0,
    shareViewCount: paste.visibility === "unlisted" ? Number(paste.shareViewCount || 0) : 0,
    hasSharePassword: Boolean(paste.sharePasswordHash),
    folderId: paste.folderId ? String(paste.folderId) : "",
    isPinned: Boolean(paste.isPinned), viewCount: Number(paste.viewCount || 0),
    historyCount: (paste.history || []).length,
    review: {
      status: paste.reviewStatus || "new",
      dueAt: paste.reviewDueAt || null,
      intervalDays: Number(paste.reviewIntervalDays || 0),
      repetitions: Number(paste.reviewRepetitions || 0),
      easeFactor: Number(paste.reviewEaseFactor || 2.5),
      lastReviewedAt: paste.lastReviewedAt || null
    },
    createdAt: paste.createdAt, updatedAt: paste.updatedAt
  };
  if (includeContent) {
    result.content = paste.content;
    result.history = (paste.history || []).map((revision) => ({
      revisionId: revision.revisionId, title: revision.title,
      language: revision.language, category: revision.category,
      problemTitle: revision.problemTitle, difficulty: revision.difficulty,
      topic: revision.topic, approach: revision.approach,
      timeComplexity: revision.timeComplexity, spaceComplexity: revision.spaceComplexity,
      keyTakeaway: revision.keyTakeaway, tags: revision.tags, changedAt: revision.changedAt
    }));
  } else result.preview = String(paste.content || "").slice(0, 260);
  return result;
}

async function authExchange(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  const opaqueTicket = bodyOf(req).ticket;
  if (typeof opaqueTicket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(opaqueTicket)) {
    return send(res, 400, { error: "A valid LeetMetric launch ticket is required." });
  }

  // LeetMetric stores only this random one-time ticket's SHA-256 hash.
  // Paste Vault never needs LeetMetric's JWT signing secret.
  const ticketHash = crypto.createHash("sha256").update(opaqueTicket).digest("hex");
  const ticket = await IntegrationTicket.findOneAndDelete({
    ticketId: ticketHash,
    expiresAt: { $gt: new Date() }
  }).lean();
  if (!ticket) return send(res, 401, { error: "This launch link expired or was already used. Reopen Paste Vault from LeetMetric." });

  const user = await User.findById(ticket.userId).select("_id name email tokenVersion authProviders pasteProfile").lean();
  if (!user || Number(user.tokenVersion || 0) !== Number(ticket.tokenVersion || 0)) {
    return send(res, 401, { error: "Your LeetMetric account is no longer active. Sign in again." });
  }
  await User.updateOne({ _id: user._id }, { $addToSet: { authProviders: "leetmetric" } });
  const refreshedUser = await User.findById(user._id)
    .select("_id name email tokenVersion authProviders pasteProfile").lean();
  const sessionUser = refreshedUser || user;
  const sessionToken = jwt.sign({
    sub: String(sessionUser._id),
    ver: Number(sessionUser.tokenVersion || 0),
    purpose: "paste-app-session"
  }, secret(), {
    expiresIn: "7d",
    audience: "paste-app-session",
    issuer: "paste-app"
  });
  setCookie(res, sessionToken);
  return send(res, 200, { user: await standaloneAuth.serializeUser(sessionUser) });
}
async function authMe(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  const user = await requireUser(req);
  if (!user) { clearCookie(res); return send(res, 200, { user: null }); }
  return send(res, 200, { user: await standaloneAuth.serializeUser(user) });
}
async function authLogout(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  clearCookie(res);
  return send(res, 200, { ok: true });
}
async function pasteCollection(req, res) {
  const user = await requireUser(req);
  if (!user) return send(res, 401, { error: "Sign in to Paste Vault to access your workspace." });
  if (req.method === "GET") {
    const q = String(req.query?.q || "").trim().slice(0, 80);
    const language = String(req.query?.language || "");
    const category = String(req.query?.category || "");
    const page = Math.max(1, Math.min(1000, Number.parseInt(req.query?.page || "1", 10) || 1));
    const limit = Math.max(1, Math.min(50, Number.parseInt(req.query?.limit || "20", 10) || 20));
    const filter = { userId: user._id };
    if (LANGUAGES.has(language)) filter.language = language;
    if (["snippet", "solution", "template", "notes"].includes(category)) filter.category = category;
    if (req.query?.pinned === "true") filter.isPinned = true;
    if (req.query?.folderId === "unfiled") filter.$or = [{ folderId: null }, { folderId: { $exists: false } }];
    else if (req.query?.folderId) {
      if (!mongoose.isValidObjectId(req.query.folderId)) return send(res, 400, { error: "Invalid folder filter." });
      filter.folderId = req.query.folderId;
    }
    if (q) {
      const escaped = q.split("").map((char) => "\\^$.*+?()[]{}|".includes(char) ? "\\" + char : char).join("");
      const expression = new RegExp(escaped, "i");
      const searchFilter = { $or: [
        { title: expression }, { content: expression }, { tags: expression },
        { problemTitle: expression }, { approach: expression }, { keyTakeaway: expression }, { topic: expression }
      ] };
      if (filter.$or) {
        const existingOr = filter.$or;
        delete filter.$or;
        filter.$and = [{ $or: existingOr }, searchFilter];
      } else filter.$or = searchFilter.$or;
    }
    const [items, total] = await Promise.all([
      CodePaste.find(filter).sort({ isPinned: -1, updatedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      CodePaste.countDocuments(filter)
    ]);
    return send(res, 200, { pastes: items.map((item) => publicPaste(item, false)), pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  }
  if (req.method === "POST") {
    try {
      const requestBody = bodyOf(req);
      const data = normalizePaste(requestBody);
      const shareExpiresAt = data.visibility === "unlisted"
        ? normalizeShareExpiry(requestBody.shareDuration)
        : null;
      const shareViewLimit = data.visibility === "unlisted"
        ? normalizeShareViewLimit(requestBody.shareViewLimit)
        : 0;
      const folderId = await ownedFolderId(user._id, data.folderId);
      const existingCount = await CodePaste.countDocuments({ userId: user._id });
      if (existingCount >= 2000) {
        return send(res, 409, { error: "Your vault has reached its 2,000-snippet limit. Export or remove older snippets to make room." });
      }
      const paste = await CodePaste.create({
        ...data, userId: user._id,
        shareId: data.visibility === "unlisted" ? crypto.randomBytes(18).toString("base64url") : undefined,
        shareExpiresAt,
        shareViewLimit,
        shareViewCount: 0,
        folderId
      });
      if (data.visibility === "unlisted" && requestBody.sharePassword) setSharePassword(paste, requestBody.sharePassword);
      await paste.save();
      return send(res, 201, { paste: publicPaste(paste, true) });
    } catch (error) { return makeError(res, error, "Unable to save this snippet."); }
  }
  return send(res, 405, { error: "Method not allowed." });
}
async function pasteItem(req, res, id, action) {
  const user = await requireUser(req);
  if (!user) return send(res, 401, { error: "Sign in to Paste Vault to access your workspace." });
  if (!mongoose.isValidObjectId(id)) return send(res, 400, { error: "Invalid paste identifier." });
  const paste = await CodePaste.findOne({ _id: id, userId: user._id });
  if (!paste) return send(res, 404, { error: "Paste not found." });

  if (action === "restore") {
    if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
    const revisionId = String(bodyOf(req).revisionId || "");
    const revision = paste.history.find((entry) => entry.revisionId === revisionId);
    if (!revision) return send(res, 404, { error: "That version is no longer available." });
    addHistoryRevision(paste);
    paste.title = revision.title;
    paste.content = revision.content;
    paste.language = revision.language;
    paste.category = revision.category || paste.category;
    paste.problemTitle = revision.problemTitle || "";
    paste.problemUrl = revision.problemUrl || "";
    paste.difficulty = revision.difficulty || "";
    paste.topic = revision.topic || "";
    paste.approach = revision.approach || "";
    paste.timeComplexity = revision.timeComplexity || "";
    paste.spaceComplexity = revision.spaceComplexity || "";
    paste.keyTakeaway = revision.keyTakeaway || "";
    paste.tags = revision.tags;
    await paste.save();
    return send(res, 200, { paste: publicPaste(paste, true) });
  }
  if (req.method === "GET") return send(res, 200, { paste: publicPaste(paste, true) });
  if (req.method === "DELETE") {
    await CodePaste.deleteOne({ _id: paste._id, userId: user._id });
    return send(res, 200, { ok: true });
  }
  if (req.method !== "PATCH") return send(res, 405, { error: "Method not allowed." });

  try {
    const body = bodyOf(req);
    const data = normalizePaste(body, paste);
    const folderId = Object.prototype.hasOwnProperty.call(body, "folderId")
      ? await ownedFolderId(user._id, data.folderId)
      : paste.folderId || null;
    const revisionFields = [
      "title", "content", "language", "category", "problemTitle", "problemUrl",
      "difficulty", "topic", "approach", "timeComplexity", "spaceComplexity", "keyTakeaway", "tags"
    ];
    const changed = revisionFields.some((key) =>
      JSON.stringify(data[key]) !== JSON.stringify(paste[key] ?? (key === "tags" ? [] : ""))
    );
    if (changed) addHistoryRevision(paste);
    Object.assign(paste, data);
    paste.folderId = folderId;
    if (body.isPinned !== undefined) paste.isPinned = Boolean(body.isPinned);
    if (data.visibility === "private") {
      paste.shareId = undefined;
      paste.shareExpiresAt = undefined;
      paste.sharePasswordSalt = "";
      paste.sharePasswordHash = "";
      paste.shareViewLimit = 0;
      paste.shareViewCount = 0;
    } else {
      const isNewShare = !paste.shareId;
      if (isNewShare) {
        paste.shareId = crypto.randomBytes(18).toString("base64url");
        paste.shareViewLimit = normalizeShareViewLimit(body.shareViewLimit);
        paste.shareViewCount = 0;
      } else if (Object.prototype.hasOwnProperty.call(body, "shareViewLimit")) {
        paste.shareViewLimit = normalizeShareViewLimit(body.shareViewLimit);
      }
      if (isNewShare || Object.prototype.hasOwnProperty.call(body, "shareDuration")) {
        paste.shareExpiresAt = normalizeShareExpiry(body.shareDuration);
      }
      if (typeof body.sharePassword === "string" && body.sharePassword.length > 0) {
        setSharePassword(paste, body.sharePassword);
      }
      if (body.removeSharePassword === true) {
        paste.sharePasswordSalt = "";
        paste.sharePasswordHash = "";
      }
    }
    await paste.save();
    return send(res, 200, { paste: publicPaste(paste, true) });
  } catch (error) { return makeError(res, error, "Unable to update this snippet."); }
}
async function sharePaste(req, res, shareId) {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  if (!["GET", "POST"].includes(req.method)) return send(res, 405, { error: "Method not allowed." });
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(shareId)) return send(res, 404, { error: "Shared snippet not found." });
  const now = new Date();
  const activeLinkFilter = {
    shareId,
    visibility: "unlisted",
    $or: [
      { shareExpiresAt: null },
      { shareExpiresAt: { $exists: false } },
      { shareExpiresAt: { $gt: now } }
    ]
  };
  const paste = await CodePaste.findOne(activeLinkFilter).lean();
  if (!paste) return send(res, 404, { error: "This share link has expired or the snippet is no longer shared." });
  const viewLimit = Number(paste.shareViewLimit || 0);
  const viewsUsed = Number(paste.shareViewCount || 0);
  if (shareViewLimitReached(viewLimit, viewsUsed)) {
    return send(res, 410, { error: "This share link has reached its view limit." });
  }
  if (paste.sharePasswordHash) {
    if (req.method === "GET") return send(res, 401, { requiresPassword: true, error: "A password is required to view this snippet." });
    const password = bodyOf(req).password;
    if (!verifySharePassword(password, paste.sharePasswordSalt, paste.sharePasswordHash)) {
      return send(res, 401, { requiresPassword: true, error: "The password is incorrect." });
    }
  } else if (req.method === "POST") {
    return send(res, 400, { error: "This share link does not require a password. Reload the page." });
  }

  // Enforce the view limit atomically so concurrent requests cannot exceed it.
  const accessed = await CodePaste.findOneAndUpdate({
    ...activeLinkFilter,
    sharePasswordHash: paste.sharePasswordHash || { $in: ["", null] },
    $expr: {
      $or: [
        { $eq: [{ $ifNull: ["$shareViewLimit", 0] }, 0] },
        { $lt: [{ $ifNull: ["$shareViewCount", 0] }, { $ifNull: ["$shareViewLimit", 0] }] }
      ]
    }
  }, {
    $inc: { viewCount: 1, shareViewCount: 1 }
  }, { new: true }).lean();

  if (!accessed) {
    const current = await CodePaste.findOne({ shareId, visibility: "unlisted" })
      .select("shareExpiresAt shareViewLimit shareViewCount").lean();
    if (current && shareViewLimitReached(current.shareViewLimit, current.shareViewCount)) {
      return send(res, 410, { error: "This share link has reached its view limit." });
    }
    return send(res, 404, { error: "This share link has expired or the snippet is no longer shared." });
  }

  const responsePaste = publicPaste(accessed, true);
  delete responsePaste.review;
  delete responsePaste.folderId;
  delete responsePaste.hasSharePassword;
  delete responsePaste.shareViewLimit;
  delete responsePaste.shareViewCount;
  return send(res, 200, { paste: responsePaste });
}
async function folderCollection(req, res) {
  const user = await requireUser(req);
  if (!user) return send(res, 401, { error: "Sign in to Paste Vault to access your workspace." });
  if (req.method === "GET") {
    const [folders, counts] = await Promise.all([
      Folder.find({ userId: user._id }).sort({ nameKey: 1 }).lean(),
      CodePaste.aggregate([
        { $match: { userId: user._id, folderId: { $ne: null } } },
        { $group: { _id: "$folderId", count: { $sum: 1 } } }
      ])
    ]);
    const countMap = new Map(counts.map((row) => [String(row._id), row.count]));
    return send(res, 200, { folders: folders.map((folder) => ({
      id: String(folder._id), name: folder.name, color: folder.color,
      count: countMap.get(String(folder._id)) || 0, createdAt: folder.createdAt
    })) });
  }
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  try {
    const folder = validation.normalizeFolder(bodyOf(req));
    const duplicate = await Folder.findOne({ userId: user._id, nameKey: folder.nameKey }).select("_id").lean();
    if (duplicate) return send(res, 409, { error: "A collection with that name already exists." });
    const count = await Folder.countDocuments({ userId: user._id });
    if (count >= 100) return send(res, 409, { error: "You can create up to 100 folders." });
    const created = await Folder.create({ ...folder, userId: user._id });
    return send(res, 201, { folder: { id: String(created._id), name: created.name, color: created.color } });
  } catch (error) { return makeError(res, error, "Unable to create this folder."); }
}

async function folderItem(req, res, id) {
  const user = await requireUser(req);
  if (!user) return send(res, 401, { error: "Sign in to Paste Vault to access your workspace." });
  if (!mongoose.isValidObjectId(id)) return send(res, 400, { error: "Invalid folder identifier." });
  const folder = await Folder.findOne({ _id: id, userId: user._id });
  if (!folder) return send(res, 404, { error: "Folder not found." });
  if (req.method === "PATCH") {
    try {
      const normalized = validation.normalizeFolder(bodyOf(req));
      const duplicate = await Folder.findOne({
        userId: user._id, nameKey: normalized.nameKey, _id: { $ne: folder._id }
      }).select("_id").lean();
      if (duplicate) return send(res, 409, { error: "A collection with that name already exists." });
      Object.assign(folder, normalized);
      await folder.save();
      return send(res, 200, { folder: { id: String(folder._id), name: folder.name, color: folder.color } });
    } catch (error) { return makeError(res, error, "Unable to update this folder."); }
  }
  if (req.method === "DELETE") {
    await CodePaste.updateMany({ userId: user._id, folderId: folder._id }, { $set: { folderId: null } });
    await Folder.deleteOne({ _id: folder._id, userId: user._id });
    return send(res, 200, { ok: true, unfiledCount: await CodePaste.countDocuments({ userId: user._id, folderId: null }) });
  }
  return send(res, 405, { error: "Method not allowed." });
}

async function reviewQueue(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  const user = await requireUser(req);
  if (!user) return send(res, 401, { error: "Sign in to Paste Vault to access your review queue." });

  const now = new Date();
  const filter = {
    userId: user._id,
    category: "solution",
    $or: [
      { reviewDueAt: null },
      { reviewDueAt: { $lte: now } }
    ]
  };
  const [items, total, reviewedToday] = await Promise.all([
    CodePaste.find(filter).sort({ reviewDueAt: 1, updatedAt: -1 }).limit(50).lean(),
    CodePaste.countDocuments(filter),
    CodePaste.countDocuments({
      userId: user._id,
      category: "solution",
      lastReviewedAt: { $gte: new Date(now.getFullYear(), now.getMonth(), now.getDate()) }
    })
  ]);

  return send(res, 200, {
    reviews: items.map((item) => publicPaste(item, false)),
    summary: { due: total, returned: items.length, reviewedToday }
  });
}

async function reviewPaste(req, res, id) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  const user = await requireUser(req);
  if (!user) return send(res, 401, { error: "Sign in to Paste Vault to review a solution." });
  if (!mongoose.isValidObjectId(id)) return send(res, 400, { error: "Invalid snippet identifier." });

  const paste = await CodePaste.findOne({ _id: id, userId: user._id });
  if (!paste) return send(res, 404, { error: "Snippet not found." });
  if (paste.category !== "solution") {
    return send(res, 409, { error: "Only saved DSA solutions can be added to the revision schedule." });
  }

  try {
    const next = scheduleReview(paste, bodyOf(req).rating);
    Object.assign(paste, next);
    await paste.save();
    return send(res, 200, { paste: publicPaste(paste, false), review: next });
  } catch (error) {
    return send(res, Number(error.status) || 400, { error: error.message || "Unable to schedule this review." });
  }
}

async function exportVault(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  const user = await requireUser(req);
  if (!user) return send(res, 401, { error: "Sign in to Paste Vault to access your workspace." });
  const page = Math.max(1, Math.min(1000, Number.parseInt(req.query?.page || "1", 10) || 1));
  const limit = Math.max(1, Math.min(10, Number.parseInt(req.query?.limit || "3", 10) || 3));
  const [folders, total, items] = await Promise.all([
    Folder.find({ userId: user._id }).lean(),
    CodePaste.countDocuments({ userId: user._id }),
    CodePaste.find({ userId: user._id }).sort({ createdAt: 1 }).skip((page - 1) * limit).limit(limit).lean()
  ]);
  const folderNames = new Map(folders.map((folder) => [String(folder._id), folder.name]));
  const snippets = items.map((item) => ({
    title: item.title, content: item.content, language: item.language, category: item.category,
    problemTitle: item.problemTitle, problemUrl: item.problemUrl, difficulty: item.difficulty,
    topic: item.topic, approach: item.approach, timeComplexity: item.timeComplexity,
    spaceComplexity: item.spaceComplexity, keyTakeaway: item.keyTakeaway, tags: item.tags,
    folderName: item.folderId ? folderNames.get(String(item.folderId)) || "" : "",
    isPinned: Boolean(item.isPinned)
  }));
  const payload = {
    format: "paste-vault-export", version: 1, exportedAt: new Date().toISOString(),
    folders: page === 1 ? folders.map(({ name, color }) => ({ name, color })) : undefined,
    snippets,
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) }
  };
  if (Buffer.byteLength(JSON.stringify(payload), "utf8") > 3.5 * 1024 * 1024) {
    return send(res, 413, { error: "This export page is too large. Retry with a smaller page size." });
  }
  return send(res, 200, payload);
}

async function importVault(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  const user = await requireUser(req);
  if (!user) return send(res, 401, { error: "Sign in to Paste Vault to access your workspace." });
  try {
    const importBody = bodyOf(req);
    if (Buffer.byteLength(JSON.stringify(importBody), "utf8") > 3.5 * 1024 * 1024) {
      return send(res, 413, { error: "Import batches must be smaller than 3.5 MB. Retry with fewer snippets." });
    }
    const batch = validateImportBatch(importBody);
    const existingCount = await CodePaste.countDocuments({ userId: user._id });
    if (existingCount + batch.length > 2000) {
      return send(res, 409, { error: "This import would exceed the 2,000-snippet vault limit." });
    }
    const existingFolders = await Folder.find({ userId: user._id }).lean();
    const folderMap = new Map(existingFolders.map((folder) => [folder.nameKey, folder._id]));
    for (const entry of batch) {
      if (!entry.folderName) continue;
      const nameKey = entry.folderName.toLocaleLowerCase("en-US");
      if (folderMap.has(nameKey)) continue;
      const normalized = validation.normalizeFolder({ name: entry.folderName, color: "blue" });
      if (folderMap.size >= 100) return send(res, 409, { error: "Import needs more folders than your 100-folder limit allows." });
      const folder = await Folder.findOneAndUpdate(
        { userId: user._id, nameKey: normalized.nameKey },
        { $setOnInsert: { ...normalized, userId: user._id } },
        { new: true, upsert: true }
      );
      folderMap.set(nameKey, folder._id);
    }
    const documents = batch.map((entry) => {
      const { folderName, ...data } = entry;
      return {
        ...data,
        folderId: folderName ? folderMap.get(folderName.toLocaleLowerCase("en-US")) || null : null,
        userId: user._id,
        visibility: "private",
        shareId: undefined,
        shareExpiresAt: null,
        sharePasswordSalt: "",
        sharePasswordHash: ""
      };
    });
    await CodePaste.insertMany(documents, { ordered: true });
    return send(res, 201, { imported: documents.length });
  } catch (error) { return makeError(res, error, "Unable to import this batch."); }
}

async function stats(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
  const user = await requireUser(req);
  if (!user) return send(res, 401, { error: "Sign in to Paste Vault to access your workspace." });

  const now = new Date();
  const activityStart = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  const [total, pinned, unlisted, bytes, languages, recent, solutionCount, difficulties, topics, activity, languageValues, topicValues] = await Promise.all([
    CodePaste.countDocuments({ userId: user._id }),
    CodePaste.countDocuments({ userId: user._id, isPinned: true }),
    CodePaste.countDocuments({ userId: user._id, visibility: "unlisted", $or: [{ shareExpiresAt: null }, { shareExpiresAt: { $exists: false } }, { shareExpiresAt: { $gt: new Date() } }] }),
    CodePaste.aggregate([{ $match: { userId: user._id } }, { $group: { _id: null, total: { $sum: { $strLenBytes: "$content" } } } }]),
    CodePaste.aggregate([{ $match: { userId: user._id } }, { $group: { _id: "$language", count: { $sum: 1 } } }, { $sort: { count: -1 } }, { $limit: 8 }]),
    CodePaste.find({ userId: user._id }).sort({ updatedAt: -1 }).limit(5).lean(),
    CodePaste.countDocuments({ userId: user._id, category: "solution" }),
    CodePaste.aggregate([
      { $match: { userId: user._id, category: "solution", difficulty: { $in: ["Easy", "Medium", "Hard"] } } },
      { $group: { _id: "$difficulty", count: { $sum: 1 } } },
      { $sort: { _id: 1 } }
    ]),
    CodePaste.aggregate([
      { $match: { userId: user._id, category: "solution", topic: { $exists: true, $nin: ["", null] } } },
      { $group: { _id: "$topic", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 8 }
    ]),
    CodePaste.aggregate([
      { $match: { userId: user._id, createdAt: { $gte: activityStart } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } }
    ]),
    CodePaste.distinct("language", { userId: user._id }),
    CodePaste.distinct("topic", { userId: user._id, category: "solution", topic: { $exists: true, $nin: ["", null] } })
  ]);

  const difficultyCounts = new Map(difficulties.map((row) => [row._id, row.count]));
  const monthlyCounts = new Map(activity.map((row) => [row._id, row.count]));
  const monthlyActivity = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    const monthDate = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    const key = monthDate.getFullYear() + "-" + String(monthDate.getMonth() + 1).padStart(2, "0");
    monthlyActivity.push({
      month: key,
      label: monthDate.toLocaleString("en-US", { month: "short" }),
      count: monthlyCounts.get(key) || 0
    });
  }

  return send(res, 200, {
    stats: {
      total,
      pinned,
      unlisted,
      storedBytes: bytes[0]?.total || 0,
      solutionCount,
      languageCount: languageValues.length,
      topicCount: topicValues.length,
      topLanguages: languages.map((row) => ({ language: row._id, count: row.count })),
      difficultyBreakdown: ["Easy", "Medium", "Hard"].map((difficulty) => ({
        difficulty,
        count: difficultyCounts.get(difficulty) || 0
      })),
      topicBreakdown: topics.map((row) => ({ topic: row._id, count: row.count })),
      monthlyActivity,
      recent: recent.map((item) => publicPaste(item, false))
    }
  });
}
export default async function handler(req, res) {
  const requestStartedAt = Date.now();
  const requestId = String(req.headers?.["x-vercel-id"] || req.headers?.["x-request-id"] || crypto.randomUUID()).slice(0, 128);
  res.setHeader("X-Request-Id", requestId);
  const path = Array.isArray(req.query?.path) ? req.query.path : [req.query?.path];
  const parts = path.filter((part) => typeof part === "string" && part.length);
  const routeName = parts.map((part, index) => {
    if (index === 1 && ["pastes", "folders", "share"].includes(parts[0])) return ":id";
    return part;
  }).join("/").slice(0, 120);

  try {
    if (MUTATING_METHODS.has(req.method)) {
      if (!isSameOrigin(req)) return send(res, 403, { error: "Request origin could not be verified." });
      const isTicketExchange = parts.join("/") === "auth/exchange";
      const isSharePasswordAttempt = parts[0] === "share" && req.method === "POST";
      const isImportRequest = parts.join("/") === "import";
      const authAction = parts[0] === "auth" ? parts[1] : "";
      const authLimits = {
        register: 5, "link-email": 3, login: 10, verify: 10,
        "resend-verification": 3, "forgot-password": 5, "reset-password": 5
      };
      const isStandaloneAuth = Object.prototype.hasOwnProperty.call(authLimits, authAction);
      const quota = await rateLimit(req, {
        key: isTicketExchange ? "ticket-exchange" : isStandaloneAuth ? "auth-" + authAction : isSharePasswordAttempt ? "share-password" : isImportRequest ? "vault-import" : "vault-mutation",
        limit: isTicketExchange ? 8 : isStandaloneAuth ? authLimits[authAction] : isSharePasswordAttempt ? 8 : isImportRequest ? 700 : 120,
        windowMs: isTicketExchange || isStandaloneAuth || isSharePasswordAttempt || isImportRequest ? 15 * 60 * 1000 : 60 * 1000
      });
      if (quota.unavailable) {
        res.setHeader("Retry-After", String(quota.retryAfterSeconds));
        return send(res, 503, { error: "Request protection is temporarily unavailable. Please retry shortly." });
      }
      if (!quota.allowed) {
        res.setHeader("Retry-After", String(quota.retryAfterSeconds));
        return send(res, 429, { error: "Too many requests. Please wait and try again." });
      }
    }

    await connect();
    if (parts.join("/") === "auth/exchange") return authExchange(req, res);
    if (parts.join("/") === "auth/me") return authMe(req, res);
    if (parts.join("/") === "auth/logout") return authLogout(req, res);
    if (parts.join("/") === "auth/register") return standaloneAuth.register(req, res);
    if (parts.join("/") === "auth/link-email") return standaloneAuth.linkStandalone(req, res);
    if (parts.join("/") === "auth/login") return standaloneAuth.login(req, res);
    if (parts.join("/") === "auth/verify") return standaloneAuth.verifyEmail(req, res);
    if (parts.join("/") === "auth/resend-verification") return standaloneAuth.resendVerification(req, res);
    if (parts.join("/") === "auth/forgot-password") return standaloneAuth.forgotPassword(req, res);
    if (parts.join("/") === "auth/reset-password") return standaloneAuth.resetPassword(req, res);
    if (parts.join("/") === "auth/profile") return standaloneAuth.updateProfile(req, res);
    if (parts.join("/") === "auth/password") return standaloneAuth.updatePassword(req, res);
    if (parts.join("/") === "pastes") return pasteCollection(req, res);
    if (parts.length === 3 && parts[0] === "pastes" && parts[2] === "review") return reviewPaste(req, res, parts[1]);
    if (parts.length === 2 && parts[0] === "pastes") return pasteItem(req, res, parts[1], "");
    if (parts.length === 3 && parts[0] === "pastes" && parts[2] === "restore") return pasteItem(req, res, parts[1], "restore");
    if (parts.join("/") === "reviews") return reviewQueue(req, res);
    if (parts.join("/") === "stats") return stats(req, res);
    if (parts.join("/") === "folders") return folderCollection(req, res);
    if (parts.length === 2 && parts[0] === "folders") return folderItem(req, res, parts[1]);
    if (parts.join("/") === "export") return exportVault(req, res);
    if (parts.join("/") === "import") return importVault(req, res);
    if (parts.length === 2 && parts[0] === "share") return sharePaste(req, res, parts[1]);
    return send(res, 404, { error: "API route not found." });
  } catch (error) {
    const status = Number(error.status) || 500;
    console.error(JSON.stringify({
      event: "api.request.error",
      requestId,
      route: routeName,
      method: req.method,
      status,
      errorName: error.name || "UnknownError"
    }));
    return send(res, status, {
      error: status === 503 ? error.message : "Paste Vault could not complete this request. Please try again."
    });
  } finally {
    console.info(JSON.stringify({
      event: "api.request.completed",
      requestId,
      route: routeName,
      method: req.method,
      status: Number(responseStatuses.get(res) ?? res.statusCode) || 500,
      durationMs: Date.now() - requestStartedAt
    }));
  }
}