import "dotenv/config";
import express from "express";
import cors from "cors";
import pg from "pg";
import { createServer } from "node:http";
import { randomInt } from "node:crypto";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { networkInterfaces } from "node:os";
import { Server } from "socket.io";
import { z } from "zod";
import { OAuth2Client } from "google-auth-library";
import multer from "multer";
import { PDFDocument } from "pdf-lib";
import { createRequire } from "node:module";

const { Pool } = pg;
const require = createRequire(import.meta.url);
const libreOffice = require("libreoffice-convert");
const convertOfficeToPdf = promisify(libreOffice.convertWithOptions);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const libreOfficePath = process.env.LIBREOFFICE_PATH || [
  "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
  "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
].find(existsSync) || "";
const googleClientId = process.env.GOOGLE_CLIENT_ID || "";
const sessionSecret = process.env.SESSION_SECRET || randomBytes(32).toString("hex");
const googleClient = new OAuth2Client(googleClientId);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
});
function getPublicAppUrl() {
  if (process.env.PUBLIC_APP_URL) return process.env.PUBLIC_APP_URL.replace(/\/+$/, "");
  if (process.env.NODE_ENV === "production") return (process.env.CLIENT_ORIGIN || "http://localhost:5173").replace(/\/+$/, "");
  const addresses = Object.values(networkInterfaces()).flat().filter((entry) =>
    entry && entry.family === "IPv4" && !entry.internal &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address));
  const address = addresses.find((entry) => entry.address.startsWith("192.168."))?.address || addresses[0]?.address;
  return address ? `http://${address}:5173` : "http://localhost:5173";
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined,
});
const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" },
});

app.use(cors({ origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" }));
app.use(express.json({ limit: "1mb" }));

if (!process.env.SESSION_SECRET) {
  console.warn("SESSION_SECRET is unset. Login sessions will be invalidated when the API restarts.");
}

const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const uuidSchema = z.string().uuid();
const deviceIdSchema = uuidSchema;
const codeSchema = z.string().trim().regex(/^\d{6}$/);

function badRequest(res, message, status = 400) {
  return res.status(status).json({ error: message });
}

function signSession(userId) {
  const payload = Buffer.from(JSON.stringify({
    userId,
    expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
  })).toString("base64url");
  const signature = createHmac("sha256", sessionSecret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function readSession(token) {
  const [payload, signature] = (token || "").split(".");
  if (!payload || !signature) return null;
  const expected = createHmac("sha256", sessionSecret).update(payload).digest();
  let actual;
  try { actual = Buffer.from(signature, "base64url"); } catch { return null; }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof data.userId === "string" && data.expiresAt > Date.now() ? data : null;
  } catch { return null; }
}

const requireAuth = asyncRoute(async (req, res, next) => {
  const token = req.headers.authorization?.startsWith("Bearer ")
    ? req.headers.authorization.slice(7)
    : "";
  const session = readSession(token);
  if (!session) return badRequest(res, "Sign in with Google to continue.", 401);
  const { rows } = await pool.query(
    `SELECT u.id AS "userId", wm.workspace_id AS "workspaceId"
     FROM users u JOIN workspace_members wm ON wm.user_id = u.id
     WHERE u.id = $1 ORDER BY wm.joined_at LIMIT 1`,
    [session.userId],
  );
  if (!rows[0]) return badRequest(res, "Workspace not found for this account.", 403);
  req.user = rows[0];
  next();
});

app.get("/api/auth/config", (_req, res) => {
  res.json({ googleClientId, configured: Boolean(googleClientId) });
});

app.post("/api/auth/google", asyncRoute(async (req, res) => {
  if (!googleClientId) return badRequest(res, "Google sign-in is not configured. Add GOOGLE_CLIENT_ID to .env.", 503);
  const credential = z.string().min(20).safeParse(req.body?.credential);
  if (!credential.success) return badRequest(res, "Google did not return a valid sign-in credential.");
  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({ idToken: credential.data, audience: googleClientId });
    payload = ticket.getPayload();
  } catch {
    return badRequest(res, "Google sign-in could not be verified. Please try again.", 401);
  }
  if (!payload?.sub || !payload.email || payload.email_verified !== true) {
    return badRequest(res, "Use a Google account with a verified email address.", 403);
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const user = await client.query(
      `INSERT INTO users (email, display_name, google_sub)
       VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         google_sub = COALESCE(users.google_sub, EXCLUDED.google_sub)
       WHERE users.google_sub IS NULL OR users.google_sub = EXCLUDED.google_sub
       RETURNING id, email, display_name`,
      [payload.email.toLowerCase(), payload.name || payload.email.split("@")[0], payload.sub],
    );
    if (!user.rows[0]) {
      await client.query("ROLLBACK");
      return badRequest(res, "This email is already linked to a different Google account.", 409);
    }
    let membership = await client.query(
      "SELECT workspace_id FROM workspace_members WHERE user_id = $1 ORDER BY joined_at LIMIT 1",
      [user.rows[0].id],
    );
    if (!membership.rows[0]) {
      const workspace = await client.query(
        `INSERT INTO workspaces (name, slug)
         VALUES ($1, $2) RETURNING id`,
        [`${user.rows[0].display_name}'s workspace`, `workspace-${randomBytes(8).toString("hex")}`],
      );
      await client.query(
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
        [workspace.rows[0].id, user.rows[0].id],
      );
      membership = { rows: [{ workspace_id: workspace.rows[0].id }] };
    }
    await client.query("COMMIT");
    res.json({
      token: signSession(user.rows[0].id),
      user: { id: user.rows[0].id, email: user.rows[0].email, name: user.rows[0].display_name },
      workspaceId: membership.rows[0].workspace_id,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") return badRequest(res, "That Google account is already linked.", 409);
    throw error;
  } finally {
    client.release();
  }
}));

app.get("/api/auth/me", requireAuth, asyncRoute(async (req, res) => {
  const { rows } = await pool.query("SELECT id, email, display_name AS name FROM users WHERE id = $1", [req.user.userId]);
  res.json(rows[0]);
}));

async function getSessionView(sessionId, workspaceId = null) {
  const { rows } = await pool.query(
    `SELECT ls.id, ls.join_code AS "joinCode", ls.status, ls.current_slide_index AS "currentSlideIndex",
            ls.slide_started_at AS "slideStartedAt", ls.is_locked AS "isLocked",
            ls.started_at AS "startedAt", p.id AS "presentationId",
            p.title AS "presentationTitle",
            CASE WHEN p.kind = 'survey' THEN 'poll' ELSE p.kind END AS "presentationKind", p.theme,
            COALESCE((SELECT count(*)::int FROM participants pa WHERE pa.session_id = ls.id), 0) AS "participantCount",
            COALESCE((SELECT count(*)::int FROM responses r WHERE r.session_id = ls.id), 0) AS "responseCount",
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                'id', s.id, 'sortOrder', s.sort_order, 'type', s.type, 'title', s.title,
                'settings', CASE WHEN s.settings ? 'fileId' THEN
                  s.settings || jsonb_build_object('pdfPageCount', (
                    SELECT f.page_count FROM presentation_files f
                    WHERE f.id = (s.settings->>'fileId')::uuid
                  ))
                ELSE s.settings END,
                'isHidden', s.is_hidden,
                'responseCount', (SELECT count(*)::int FROM responses r WHERE r.slide_id = s.id),
                'correctCount', (SELECT count(*)::int FROM responses r WHERE r.slide_id = s.id AND r.is_correct = true),
                'participantResponses', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'participantId', pa.id,
                    'name', pa.nickname,
                    'option', r.value_json->>'option',
                    'isCorrect', r.is_correct,
                    'points', COALESCE(r.points, 0)
                  ) ORDER BY pa.nickname)
                  FROM participants pa
                  LEFT JOIN responses r ON r.participant_id = pa.id AND r.slide_id = s.id
                  WHERE pa.session_id = ls.id
                ), '[]'::jsonb),
                'results', COALESCE((
                  SELECT jsonb_object_agg(option_value, answer_count)
                  FROM (
                    SELECT r.value_json->>'option' AS option_value, count(*)::int AS answer_count
                    FROM responses r WHERE r.slide_id = s.id GROUP BY r.value_json->>'option'
                  ) result_rows
                ), '{}'::jsonb)
              ) ORDER BY s.sort_order)
              FROM slides s WHERE s.presentation_id = p.id
            ), '[]'::jsonb) AS slides,
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                'participantId', leaderboard.participant_id,
                'name', leaderboard.nickname,
                'points', leaderboard.points,
                'correctAnswers', leaderboard.correct_answers,
                'answerTimeMs', leaderboard.answer_time_ms
              ) ORDER BY leaderboard.points DESC, leaderboard.answer_time_ms ASC, leaderboard.nickname ASC)
              FROM (
                SELECT pa.id AS participant_id, pa.nickname,
                       COALESCE(sum(r.points), 0)::int AS points,
                       count(*) FILTER (WHERE r.is_correct = true)::int AS correct_answers,
                       COALESCE(sum(r.response_time_ms) FILTER (WHERE r.is_correct IS NOT NULL), 0)::int AS answer_time_ms
                FROM participants pa
                LEFT JOIN responses r ON r.participant_id = pa.id AND r.session_id = pa.session_id
                WHERE pa.session_id = ls.id
                GROUP BY pa.id, pa.nickname
              ) leaderboard
            ), '[]'::jsonb) AS leaderboard
     FROM live_sessions ls
     JOIN presentations p ON p.id = ls.presentation_id
     WHERE ls.id = $1 AND ($2::uuid IS NULL OR ls.workspace_id = $2)`,
    [sessionId, workspaceId],
  );
  if (!rows[0]) return null;
  return { ...rows[0], joinUrl: `${getPublicAppUrl()}/join/${rows[0].joinCode}` };
}

app.get("/api/health", asyncRoute(async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ status: "ok", database: "connected" });
}));

app.get("/api/dashboard", requireAuth, asyncRoute(async (req, res) => {
  const { workspaceId, userId } = req.user;
  const [workspaceResult, presentationsResult, sessionsResult, statsResult] = await Promise.all([
    pool.query("SELECT id, name, plan_code AS plan FROM workspaces WHERE id = $1", [workspaceId]),
    pool.query(
      `SELECT p.id, p.title, p.description,
              CASE WHEN p.kind = 'survey' THEN 'poll' ELSE p.kind END AS kind,
              p.status, p.updated_at AS "updatedAt",
              count(DISTINCT ls.id)::int AS "sessionCount",
              COALESCE(sum((SELECT count(*) FROM responses r WHERE r.session_id = ls.id)), 0)::int AS "responseCount"
       FROM presentations p
       LEFT JOIN live_sessions ls ON ls.presentation_id = p.id
       WHERE p.workspace_id = $1 AND p.status != 'archived'
       GROUP BY p.id ORDER BY p.updated_at DESC`,
      [workspaceId],
    ),
    pool.query(
      `SELECT ls.id, ls.join_code AS "joinCode", ls.status, ls.started_at AS "startedAt",
              p.title AS "presentationTitle",
              CASE WHEN p.kind = 'survey' THEN 'poll' ELSE p.kind END AS "presentationKind", p.theme,
              (SELECT count(*)::int FROM participants pa WHERE pa.session_id = ls.id) AS "participantCount",
              (SELECT count(*)::int FROM responses r WHERE r.session_id = ls.id) AS "responseCount"
       FROM live_sessions ls JOIN presentations p ON p.id = ls.presentation_id
       WHERE ls.workspace_id = $1 ORDER BY ls.started_at DESC LIMIT 100`,
      [workspaceId],
    ),
    pool.query(
      `SELECT count(DISTINCT ls.id)::int AS "sessionsThisMonth",
              (SELECT count(*)::int FROM participants pa JOIN live_sessions s ON s.id = pa.session_id
               WHERE s.workspace_id = $1 AND s.started_at >= date_trunc('month', now())) AS "participantsThisMonth",
              (SELECT count(*)::int FROM presentations p WHERE p.workspace_id = $1 AND p.status != 'archived' AND p.kind IN ('poll', 'quiz')) AS "presentationCount"
       FROM live_sessions ls WHERE ls.workspace_id = $1 AND ls.started_at >= date_trunc('month', now())`,
      [workspaceId],
    ),
  ]);
  res.json({
    workspace: workspaceResult.rows[0],
    presentations: presentationsResult.rows,
    sessions: sessionsResult.rows,
    stats: statsResult.rows[0],
  });
}));

app.get("/api/presentations/:id", requireAuth, asyncRoute(async (req, res) => {
  if (!uuidSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid presentation ID.");
  const { rows } = await pool.query(
    `SELECT p.id, p.title, p.description, p.kind, p.status, p.theme,
            COALESCE(jsonb_agg(jsonb_build_object(
              'id', s.id, 'sortOrder', s.sort_order, 'type', s.type, 'title', s.title, 'settings', s.settings
            ) ORDER BY s.sort_order) FILTER (WHERE s.id IS NOT NULL), '[]'::jsonb) AS slides
     FROM presentations p LEFT JOIN slides s ON s.presentation_id = p.id
     WHERE p.id = $1 AND p.workspace_id = $2 GROUP BY p.id`,
    [req.params.id, req.user.workspaceId],
  );
  if (!rows[0]) return badRequest(res, "Presentation not found.", 404);
  res.json(rows[0]);
}));

const presentationSchema = z.object({
  title: z.string().trim().min(1).max(160),
  kind: z.enum(["presentation", "quiz", "poll"]).optional(),
  question: z.string().trim().min(1).max(200),
  options: z.array(z.string().trim().min(1).max(80)).min(2).max(12),
  quiz: z.boolean().default(false),
  correctOption: z.string().trim().optional(),
  basePoints: z.number().int().min(0).max(2000).default(1000),
  timerSeconds: z.number().int().min(5).max(120).default(30),
}).refine((value) => !(value.quiz || value.kind === "quiz") || value.options.includes(value.correctOption || ""), {
  message: "Choose one answer as the correct answer for this quiz.",
});
const quickQuestionImportSchema = z.object({
  kind: z.enum(["poll", "quiz"]),
  title: z.string().trim().min(1).max(160).optional(),
  items: z.array(z.object({
    question: z.string().trim().min(1).max(200),
    options: z.array(z.string().trim().min(1).max(80)).min(2).max(12),
    correctAnswer: z.string().trim().max(80).optional(),
    timerSeconds: z.number().int().min(5).max(120).optional(),
    basePoints: z.number().int().min(0).max(2000).optional(),
  }).superRefine((item, context) => {
    if (item.options.some((option) => !option.trim())) {
      context.addIssue({ code: "custom", path: ["options"], message: "Options cannot be empty." });
    }
  })).min(1).max(100),
}).superRefine((data, context) => {
  if (data.kind === "quiz") data.items.forEach((item, index) => {
    if (!item.options.includes(item.correctAnswer || "")) {
      context.addIssue({ code: "custom", path: ["items", index, "correctAnswer"], message: `Question ${index + 1} needs a correct answer matching one of its options.` });
    }
  });
});

const themeSchema = z.object({
  font: z.enum(["sans", "serif", "mono"]).default("sans"),
  size: z.enum(["small", "medium", "large"]).default("medium"),
  accent: z.enum(["blue", "brown", "green"]).default("blue"),
});
const deckSlideSchema = z.object({
  id: uuidSchema.optional(),
  type: z.enum(["content", "multiple_choice", "quiz"]),
  title: z.string().trim().min(1).max(200),
  settings: z.object({
    options: z.array(z.string().trim().min(1).max(80)).min(2).max(12).optional(),
    body: z.string().max(20000).optional(),
    source: z.string().max(255).optional(),
    fileId: uuidSchema.optional(),
    pdfPage: z.number().int().positive().optional(),
    quiz: z.boolean().optional(),
    correctOption: z.string().trim().max(80).optional(),
    basePoints: z.number().int().min(0).max(2000).optional(),
    timerSeconds: z.number().int().min(5).max(120).optional(),
  }).passthrough().default({}),
}).superRefine((slide, context) => {
  if (slide.type !== "content" && (!slide.settings.options || slide.settings.options.length < 2)) {
    context.addIssue({ code: "custom", path: ["settings", "options"], message: "Each poll or quiz needs at least two answer options." });
  }
  if (slide.type === "quiz" && !slide.settings.options?.includes(slide.settings.correctOption || "")) {
    context.addIssue({ code: "custom", path: ["settings", "correctOption"], message: "Choose a correct answer for each quiz." });
  }
});
const deckUpdateSchema = z.object({
  title: z.string().trim().min(1).max(160),
  slides: z.array(deckSlideSchema).min(1).max(100),
  theme: themeSchema.default({}),
}).superRefine((value, context) => {
  if (new Set(value.slides.map((slide) => slide.id).filter(Boolean)).size !== value.slides.filter((slide) => slide.id).length) {
    context.addIssue({ code: "custom", path: ["slides"], message: "A slide cannot appear more than once." });
  }
});

app.post("/api/presentations/import", requireAuth, upload.single("file"), asyncRoute(async (req, res) => {
  if (!req.file) return badRequest(res, "Choose a PDF, PowerPoint, or Word file to upload.");
  const extension = req.file.originalname.toLowerCase().split(".").pop();
  if (!["pdf", "pptx", "ppt", "docx", "doc"].includes(extension || "")) {
    return badRequest(res, "Upload a PDF (.pdf), PowerPoint (.pptx, .ppt), or Word document (.docx, .doc).");
  }
  let pdfBuffer = extension === "pdf" ? req.file.buffer : null;
  if (!pdfBuffer) {
    try {
      const options = {
        fileName: `source.${extension}`,
        asyncOptions: { times: 5, interval: 300 },
        sofficeBinaryPaths: libreOfficePath ? [libreOfficePath] : [],
        execOptions: { timeout: 90000, maxBuffer: 8 * 1024 * 1024 },
      };
      pdfBuffer = await convertOfficeToPdf(req.file.buffer, "pdf", undefined, options);
    } catch (error) {
      if (error.message?.toLowerCase().includes("soffice")) {
        return badRequest(res, `Install LibreOffice on the API server to preserve the layout of .${extension} files. Set LIBREOFFICE_PATH to soffice.exe if it is not on PATH.`, 503);
      } else {
        console.error("Office document import failed:", error);
        return badRequest(res, "This document could not be converted. Check that it is a valid, unprotected file and try again.");
      }
    }
  }
  let pageCount = 0;
  if (pdfBuffer) {
    try {
      const pdf = await PDFDocument.load(pdfBuffer, { updateMetadata: false });
      pageCount = pdf.getPageCount();
    } catch {
      return badRequest(res, "This file did not produce a readable PDF. Check the file and retry.");
    }
  }
  if (!pageCount) return badRequest(res, "The uploaded file does not contain any pages to present.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const title = req.file.originalname.replace(/\.(pdf|pptx|ppt|docx|doc)$/i, "").slice(0, 160) || "Imported presentation";
    const presentation = await client.query(
      `INSERT INTO presentations (workspace_id, owner_id, title, kind, status)
       VALUES ($1, $2, $3, 'presentation', 'published') RETURNING id`,
      [req.user.workspaceId, req.user.userId, title],
    );
    let fileId;
    if (pdfBuffer) {
      const presentationFile = await client.query(
        `INSERT INTO presentation_files (presentation_id, filename, pdf_data, page_count)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [presentation.rows[0].id, req.file.originalname, pdfBuffer, pageCount],
      );
      fileId = presentationFile.rows[0].id;
    }
    const importedSlides = Array.from({ length: pageCount }, (_value, index) => ({
      title: `Slide ${index + 1}`,
    }));
    for (let index = 0; index < importedSlides.length; index += 1) {
      await client.query(
        `INSERT INTO slides (presentation_id, sort_order, type, title, settings)
         VALUES ($1, $2, $3, $4, $5)`,
        [presentation.rows[0].id, index, "content", importedSlides[index].title, JSON.stringify({
          source: req.file.originalname,
          fileId,
          pdfPage: pdfBuffer ? index + 1 : undefined,
        })],
      );
    }
    await client.query("COMMIT");
    res.status(201).json({
      id: presentation.rows[0].id,
      slideCount: importedSlides.length,
      title,
      rendered: Boolean(pdfBuffer),
    });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}));

app.post("/api/presentations", requireAuth, asyncRoute(async (req, res) => {
  const parsed = presentationSchema.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message || "Invalid presentation.");
  const kind = parsed.data.kind || (parsed.data.quiz ? "quiz" : "poll");
  if (kind === "presentation") return badRequest(res, "Upload a PDF or Office file to create a presentation.");
  const isQuiz = kind === "quiz" || parsed.data.quiz;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `INSERT INTO presentations (workspace_id, owner_id, title, kind, status)
       VALUES ($1, $2, $3, $4, 'published') RETURNING id`,
      [req.user.workspaceId, req.user.userId, parsed.data.title, kind],
    );
    const slideCount = 1;
    for (let index = 0; index < slideCount; index += 1) {
      await client.query(
        `INSERT INTO slides (presentation_id, sort_order, type, title, settings)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          result.rows[0].id,
          index,
          isQuiz ? "quiz" : "multiple_choice",
          slideCount === 1 ? parsed.data.question : `Question ${index + 1}`,
          JSON.stringify({
            options: parsed.data.options,
            quiz: isQuiz,
            correctOption: isQuiz ? parsed.data.correctOption : undefined,
            basePoints: isQuiz ? parsed.data.basePoints : undefined,
            timerSeconds: isQuiz ? parsed.data.timerSeconds : undefined,
          }),
        ],
      );
    }
    await client.query("COMMIT");
    res.status(201).json({ id: result.rows[0].id });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.post("/api/quick-questions/import", requireAuth, asyncRoute(async (req, res) => {
  const parsed = quickQuestionImportSchema.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message || "Invalid question import.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const contestTitle = parsed.data.title || `Imported ${parsed.data.kind} contest (${parsed.data.items.length} questions)`;
    const presentation = await client.query(
      `INSERT INTO presentations (workspace_id, owner_id, title, kind, status)
       VALUES ($1, $2, $3, $4, 'published') RETURNING id`,
      [req.user.workspaceId, req.user.userId, contestTitle, parsed.data.kind],
    );
    for (const [index, item] of parsed.data.items.entries()) {
      await client.query(
        `INSERT INTO slides (presentation_id, sort_order, type, title, settings)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          presentation.rows[0].id,
          index,
          parsed.data.kind === "quiz" ? "quiz" : "multiple_choice",
          item.question,
          JSON.stringify({
            options: item.options,
            quiz: parsed.data.kind === "quiz",
            correctOption: parsed.data.kind === "quiz" ? item.correctAnswer : undefined,
            basePoints: parsed.data.kind === "quiz" ? item.basePoints ?? 1000 : undefined,
            timerSeconds: parsed.data.kind === "quiz" ? item.timerSeconds ?? 30 : undefined,
          }),
        ],
      );
    }
    await client.query("COMMIT");
    res.status(201).json({ id: presentation.rows[0].id, questionCount: parsed.data.items.length });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.delete("/api/presentations/:id", requireAuth, asyncRoute(async (req, res) => {
  if (!uuidSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid presentation ID.");
  const result = await pool.query(
    "UPDATE presentations SET status = 'archived', updated_at = now() WHERE id = $1 AND workspace_id = $2 AND status != 'archived' RETURNING id",
    [req.params.id, req.user.workspaceId],
  );
  if (!result.rowCount) return badRequest(res, "Presentation not found.", 404);
  res.json({ archived: true });
}));

app.put("/api/presentations/:id", requireAuth, asyncRoute(async (req, res) => {
  if (!uuidSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid presentation ID.");
  const isDeckUpdate = Array.isArray(req.body?.slides);
  const parsed = (isDeckUpdate ? deckUpdateSchema : presentationSchema).safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message || "Invalid presentation.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const update = await client.query(
      `UPDATE presentations SET title = $1, theme = CASE WHEN $2::jsonb IS NULL THEN theme ELSE $2 END,
         updated_at = now() WHERE id = $3 AND workspace_id = $4 RETURNING id`,
      [parsed.data.title, isDeckUpdate ? JSON.stringify(parsed.data.theme) : null, req.params.id, req.user.workspaceId],
    );
    if (!update.rowCount) {
      await client.query("ROLLBACK");
      return badRequest(res, "Presentation not found.", 404);
    }
    if (isDeckUpdate) {
      const keepIds = parsed.data.slides.map((slide) => slide.id).filter(Boolean);
      await client.query("UPDATE slides SET sort_order = sort_order + 100000 WHERE presentation_id = $1", [req.params.id]);
      await client.query(
        "DELETE FROM slides WHERE presentation_id = $1 AND NOT (id = ANY($2::uuid[]))",
        [req.params.id, keepIds],
      );
      for (const [sortOrder, slide] of parsed.data.slides.entries()) {
        const settings = slide.type === "content"
          ? { ...slide.settings }
          : {
            ...slide.settings,
            quiz: slide.type === "quiz",
            basePoints: slide.type === "quiz" ? slide.settings.basePoints ?? 1000 : undefined,
            timerSeconds: slide.type === "quiz" ? slide.settings.timerSeconds ?? 30 : undefined,
          };
        if (slide.id) {
          const result = await client.query(
            `UPDATE slides SET sort_order = $1, type = $2, title = $3, settings = $4
             WHERE id = $5 AND presentation_id = $6`,
            [sortOrder, slide.type, slide.title, JSON.stringify(settings), slide.id, req.params.id],
          );
          if (!result.rowCount) {
            await client.query("ROLLBACK");
            return badRequest(res, "A slide does not belong to this presentation.", 400);
          }
        } else {
          await client.query(
            `INSERT INTO slides (presentation_id, sort_order, type, title, settings)
             VALUES ($1, $2, $3, $4, $5)`,
            [req.params.id, sortOrder, slide.type, slide.title, JSON.stringify(settings)],
          );
        }
      }
    } else {
      await client.query(
        `UPDATE slides SET title = $1, type = $2, settings = $3
         WHERE presentation_id = $4 AND sort_order = 0`,
        [parsed.data.question, parsed.data.quiz ? "quiz" : "multiple_choice", JSON.stringify({
          options: parsed.data.options,
          quiz: parsed.data.quiz,
          correctOption: parsed.data.quiz ? parsed.data.correctOption : undefined,
          basePoints: parsed.data.quiz ? parsed.data.basePoints : undefined,
          timerSeconds: parsed.data.quiz ? parsed.data.timerSeconds : undefined,
        }), req.params.id],
      );
    }
    await client.query("COMMIT");
    res.json({ id: req.params.id, saved: true });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

const quizSlideSchema = z.object({
  question: z.string().trim().min(1).max(200),
  options: z.array(z.string().trim().min(1).max(80)).min(2).max(12),
  correctOption: z.string().trim().min(1).max(80),
  basePoints: z.number().int().min(0).max(2000).default(1000),
  timerSeconds: z.number().int().min(5).max(120).default(30),
}).refine((value) => value.options.includes(value.correctOption), {
  message: "Choose one answer as the correct answer for this quiz.",
});

app.post("/api/presentations/:id/slides/quiz", requireAuth, asyncRoute(async (req, res) => {
  if (!uuidSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid presentation ID.");
  const parsed = quizSlideSchema.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message || "Invalid quiz.");
  const { rows } = await pool.query(
    `INSERT INTO slides (presentation_id, sort_order, type, title, settings)
     SELECT p.id, COALESCE((SELECT max(s.sort_order) + 1 FROM slides s WHERE s.presentation_id = p.id), 0),
            'quiz', $3, $4
     FROM presentations p
     WHERE p.id = $1 AND p.workspace_id = $2
       AND NOT EXISTS (SELECT 1 FROM live_sessions ls WHERE ls.presentation_id = p.id AND ls.status IN ('live','paused'))
     RETURNING id`,
    [req.params.id, req.user.workspaceId, parsed.data.question, JSON.stringify({
      options: parsed.data.options,
      quiz: true,
      correctOption: parsed.data.correctOption,
      basePoints: parsed.data.basePoints,
      timerSeconds: parsed.data.timerSeconds,
    })],
  );
  if (!rows[0]) return badRequest(res, "Presentation not found or it already has a live session.", 409);
  await pool.query("UPDATE presentations SET updated_at = now() WHERE id = $1", [req.params.id]);
  res.status(201).json({ id: rows[0].id });
}));

app.post("/api/presentations/:id/sessions", requireAuth, asyncRoute(async (req, res) => {
  if (!uuidSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid presentation ID.");
  const { rows: presentations } = await pool.query(
    "SELECT id FROM presentations WHERE id = $1 AND workspace_id = $2 AND status != 'archived'",
    [req.params.id, req.user.workspaceId],
  );
  if (!presentations[0]) return badRequest(res, "Presentation not found.", 404);
  const existing = await pool.query(
    "SELECT id FROM live_sessions WHERE presentation_id = $1 AND status IN ('live', 'paused') LIMIT 1",
    [req.params.id],
  );
  if (existing.rows[0]) return res.status(409).json({ error: "This presentation already has a live session.", sessionId: existing.rows[0].id });

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = String(randomInt(100000, 1000000));
    try {
      const { rows } = await pool.query(
        `INSERT INTO live_sessions (workspace_id, presentation_id, join_code)
         VALUES ($1, $2, $3) RETURNING id`,
        [req.user.workspaceId, req.params.id, code],
      );
      io.to(`session:${rows[0].id}`).emit("session:changed");
      return res.status(201).json({ id: rows[0].id });
    } catch (error) {
      if (error.code === "23505" && error.constraint === "live_sessions_one_active_per_presentation_idx") {
        const active = await pool.query(
          "SELECT id FROM live_sessions WHERE presentation_id = $1 AND status IN ('live', 'paused') LIMIT 1",
          [req.params.id],
        );
        return res.status(409).json({ error: "This presentation already has a live session.", sessionId: active.rows[0]?.id });
      }
      if (error.code !== "23505" || attempt === 7) throw error;
    }
  }
}));

app.get("/api/sessions/:id", requireAuth, asyncRoute(async (req, res) => {
  if (!uuidSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid session ID.");
  const session = await getSessionView(req.params.id, req.user.workspaceId);
  if (!session) return badRequest(res, "Session not found.", 404);
  res.json(session);
}));

const controlSchema = z.object({
  action: z.enum(["next", "previous", "pause", "resume", "lock", "unlock", "end", "goto"]),
  slideIndex: z.number().int().nonnegative().optional(),
}).superRefine((value, context) => {
  if (value.action === "goto" && value.slideIndex === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["slideIndex"], message: "A slide index is required." });
  }
  if (value.action !== "goto" && value.slideIndex !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["slideIndex"], message: "A slide index is only valid for goto." });
  }
});

app.post("/api/sessions/:id/control", requireAuth, asyncRoute(async (req, res) => {
  if (!uuidSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid session ID.");
  const parsed = controlSchema.safeParse(req.body);
  if (!parsed.success) return badRequest(res, "Unsupported session action.");
  const session = await getSessionView(req.params.id, req.user.workspaceId);
  if (!session) return badRequest(res, "Session not found.", 404);
  if (session.status === "ended") return badRequest(res, "This session has ended.", 409);

  const action = parsed.data.action;
  const lastSlide = Math.max(0, session.slides.length - 1);
  if (action === "goto" && parsed.data.slideIndex > lastSlide) {
    return badRequest(res, "That document page is not part of this presentation.");
  }
  const values = {
    currentSlideIndex: action === "next" ? Math.min(lastSlide, session.currentSlideIndex + 1)
      : action === "previous" ? Math.max(0, session.currentSlideIndex - 1)
        : action === "goto" ? parsed.data.slideIndex : session.currentSlideIndex,
    status: action === "pause" ? "paused" : action === "resume" ? "live" : session.status,
    isLocked: action === "lock" ? true : action === "unlock" ? false : session.isLocked,
    endedAt: action === "end" ? new Date() : null,
  };
  await pool.query(
    `UPDATE live_sessions SET current_slide_index = $1, status = $2, is_locked = $3,
       slide_started_at = CASE WHEN $6 THEN now() ELSE slide_started_at END,
       ended_at = COALESCE($4, ended_at) WHERE id = $5`,
    [values.currentSlideIndex, action === "end" ? "ended" : values.status, values.isLocked,
      values.endedAt, req.params.id, action === "next" || action === "previous" || action === "goto" || action === "resume"],
  );
  io.to(`session:${req.params.id}`).emit("session:changed");
  res.json({ updated: true });
}));

app.post("/api/join", asyncRoute(async (req, res) => {
  const codeResult = codeSchema.safeParse(req.body?.code);
  const deviceResult = deviceIdSchema.safeParse(req.body?.deviceId);
  const nameResult = z.string().trim().min(2).max(40).safeParse(req.body?.name);
  if (!codeResult.success || !deviceResult.success) return badRequest(res, "Enter a valid 6-digit code.");
  if (!nameResult.success) return badRequest(res, "Enter your name (2 to 40 characters) to join.");
  const { rows } = await pool.query(
    `SELECT ls.id AS "sessionId", ls.join_code AS "joinCode", ls.status,
            p.title AS "presentationTitle"
     FROM live_sessions ls JOIN presentations p ON p.id = ls.presentation_id
     WHERE ls.join_code = $1 AND ls.status IN ('live', 'paused')`,
    [codeResult.data],
  );
  const session = rows[0];
  if (!session) return badRequest(res, "That code is not active. Check it and try again.", 404);
  const participant = await pool.query(
    `INSERT INTO participants (session_id, device_id, nickname) VALUES ($1, $2, $3)
     ON CONFLICT (session_id, device_id) DO UPDATE SET nickname = EXCLUDED.nickname
     RETURNING id`,
    [session.sessionId, deviceResult.data, nameResult.data],
  );
  res.json({ ...session, participantId: participant.rows[0].id });
}));

app.get("/api/join/:code", asyncRoute(async (req, res) => {
  const code = codeSchema.safeParse(req.params.code);
  if (!code.success) return badRequest(res, "Invalid join code.");
  const { rows } = await pool.query(
    `SELECT ls.id AS "sessionId", ls.join_code AS "joinCode", ls.status,
            ls.current_slide_index AS "currentSlideIndex", ls.is_locked AS "isLocked",
            ls.slide_started_at AS "slideStartedAt",
            p.title AS "presentationTitle", p.theme,
            (SELECT s.id FROM slides s WHERE s.presentation_id = p.id
             ORDER BY s.sort_order OFFSET ls.current_slide_index LIMIT 1) AS "slideId",
            (SELECT s.title FROM slides s WHERE s.presentation_id = p.id
             ORDER BY s.sort_order OFFSET ls.current_slide_index LIMIT 1) AS "question",
            (SELECT s.type FROM slides s WHERE s.presentation_id = p.id
             ORDER BY s.sort_order OFFSET ls.current_slide_index LIMIT 1) AS "slideType",
            (SELECT s.settings->>'body' FROM slides s WHERE s.presentation_id = p.id
             ORDER BY s.sort_order OFFSET ls.current_slide_index LIMIT 1) AS "slideBody",
            CASE WHEN ls.is_locked THEN
              (SELECT s.settings->>'correctOption' FROM slides s WHERE s.presentation_id = p.id
               ORDER BY s.sort_order OFFSET ls.current_slide_index LIMIT 1)
            END AS "correctOption",
            (SELECT s.settings->>'fileId' FROM slides s WHERE s.presentation_id = p.id
             ORDER BY s.sort_order OFFSET ls.current_slide_index LIMIT 1) AS "fileId",
            (SELECT (s.settings->>'pdfPage')::integer FROM slides s WHERE s.presentation_id = p.id
             ORDER BY s.sort_order OFFSET ls.current_slide_index LIMIT 1) AS "pdfPage",
            (SELECT f.page_count FROM presentation_files f
             WHERE f.id = (
               SELECT (s.settings->>'fileId')::uuid FROM slides s
               WHERE s.presentation_id = p.id
               ORDER BY s.sort_order OFFSET ls.current_slide_index LIMIT 1
             )) AS "pdfPageCount",
            (SELECT (s.settings->>'timerSeconds')::integer FROM slides s WHERE s.presentation_id = p.id
             ORDER BY s.sort_order OFFSET ls.current_slide_index LIMIT 1) AS "timerSeconds",
            (SELECT s.settings->'options' FROM slides s WHERE s.presentation_id = p.id
             ORDER BY s.sort_order OFFSET ls.current_slide_index LIMIT 1) AS options
     FROM live_sessions ls JOIN presentations p ON p.id = ls.presentation_id
     WHERE ls.join_code = $1`,
    [code.data],
  );
  if (!rows[0]) return badRequest(res, "Session not found.", 404);
  res.json(rows[0]);
}));

app.get("/api/sessions/:sessionId/slides/:slideId/document", asyncRoute(async (req, res) => {
  if (!uuidSchema.safeParse(req.params.sessionId).success || !uuidSchema.safeParse(req.params.slideId).success) {
    return badRequest(res, "Invalid session or slide ID.");
  }
  const { rows } = await pool.query(
    `SELECT f.pdf_data, (s.settings->>'pdfPage')::integer AS page_number, f.filename
     FROM live_sessions ls
     JOIN slides s ON s.presentation_id = ls.presentation_id
     JOIN presentation_files f ON f.id = (s.settings->>'fileId')::uuid
     WHERE ls.id = $1 AND s.id = $2`,
    [req.params.sessionId, req.params.slideId],
  );
  if (!rows[0]) return badRequest(res, "The original slide file was not found.", 404);
  const source = await PDFDocument.load(rows[0].pdf_data, { updateMetadata: false });
  const pageIndex = rows[0].page_number - 1;
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= source.getPageCount()) {
    return badRequest(res, "The original slide page is unavailable.", 404);
  }
  const singlePage = await PDFDocument.create();
  const [page] = await singlePage.copyPages(source, [pageIndex]);
  singlePage.addPage(page);
  const pageBuffer = Buffer.from(await singlePage.save());
  res.set({
    "Content-Type": "application/pdf",
    "Content-Disposition": `inline; filename="${rows[0].filename.replace(/["\\\r\n]/g, "_")}.pdf"`,
    "Cache-Control": "private, max-age=60",
    "Content-Length": String(pageBuffer.length),
  });
  res.send(pageBuffer);
}));

app.get("/api/presentations/:presentationId/slides/:slideId/document", requireAuth, asyncRoute(async (req, res) => {
  if (!uuidSchema.safeParse(req.params.presentationId).success || !uuidSchema.safeParse(req.params.slideId).success) {
    return badRequest(res, "Invalid presentation or slide ID.");
  }
  const { rows } = await pool.query(
    `SELECT f.pdf_data, (s.settings->>'pdfPage')::integer AS page_number, f.filename
     FROM presentations p
     JOIN slides s ON s.presentation_id = p.id
     JOIN presentation_files f ON f.id = (s.settings->>'fileId')::uuid
     WHERE p.id = $1 AND p.workspace_id = $2 AND s.id = $3`,
    [req.params.presentationId, req.user.workspaceId, req.params.slideId],
  );
  if (!rows[0]) return badRequest(res, "The original slide file was not found.", 404);
  const source = await PDFDocument.load(rows[0].pdf_data, { updateMetadata: false });
  const pageIndex = rows[0].page_number - 1;
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= source.getPageCount()) {
    return badRequest(res, "The original slide page is unavailable.", 404);
  }
  const singlePage = await PDFDocument.create();
  const [page] = await singlePage.copyPages(source, [pageIndex]);
  singlePage.addPage(page);
  const pageBuffer = Buffer.from(await singlePage.save());
  res.set({ "Content-Type": "application/pdf", "Content-Length": String(pageBuffer.length), "Cache-Control": "private, max-age=60" });
  res.send(pageBuffer);
}));

const responseSchema = z.object({
  participantId: uuidSchema,
  slideId: uuidSchema,
  option: z.string().trim().min(1).max(80),
});

app.post("/api/sessions/:id/responses", asyncRoute(async (req, res) => {
  if (!uuidSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid session ID.");
  const parsed = responseSchema.safeParse(req.body);
  if (!parsed.success) return badRequest(res, "Choose one of the available answers.");
  const { participantId, slideId, option } = parsed.data;
  const { rows } = await pool.query(
    `SELECT ls.status, ls.is_locked, s.settings->'options' AS options,
            s.settings->>'correctOption' AS correct_option, s.settings->>'basePoints' AS base_points,
            s.settings->>'timerSeconds' AS timer_seconds, s.type, s.presentation_id,
            LEAST(2147483647, floor(extract(epoch from (now() - ls.slide_started_at)) * 1000))::int AS response_time_ms
     FROM live_sessions ls JOIN slides s ON s.id = $2
     WHERE ls.id = $1 AND s.presentation_id = ls.presentation_id
       AND s.sort_order = ls.current_slide_index
       AND EXISTS (SELECT 1 FROM participants p WHERE p.id = $3 AND p.session_id = ls.id)`,
    [req.params.id, slideId, participantId],
  );
  const slide = rows[0];
  if (!slide) return badRequest(res, "This question is no longer available.", 404);
  if (slide.status !== "live" || slide.is_locked) return badRequest(res, "This question is closed.", 409);
  if (slide.type === "content") return badRequest(res, "This is a presentation slide, not a question.", 409);
  if (!Array.isArray(slide.options) || !slide.options.includes(option)) return badRequest(res, "Choose one of the available answers.");
  let correct = null;
  let points = 0;
  const responseTimeMs = Math.max(0, slide.response_time_ms);
  if (slide.type === "quiz") {
    const timerSeconds = Math.max(5, Math.min(120, Number(slide.timer_seconds) || 30));
    if (responseTimeMs > timerSeconds * 1000) return badRequest(res, "Time is up for this quiz question.", 409);
    correct = option === slide.correct_option;
    if (correct) {
      const basePoints = Math.max(0, Number(slide.base_points ?? 1000));
      points = Math.max(0, Math.round(basePoints * (1 - responseTimeMs / (timerSeconds * 2000))));
    }
  }
  const saved = await pool.query(
    `INSERT INTO responses (session_id, slide_id, participant_id, value_json, is_correct, points, response_time_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (slide_id, participant_id)
     DO NOTHING
     RETURNING id`,
    [req.params.id, slideId, participantId, JSON.stringify({ option }),
      correct, points, responseTimeMs],
  );
  if (!saved.rowCount) return badRequest(res, "Your answer has already been recorded.", 409);
  io.to(`session:${req.params.id}`).emit("session:changed");
  res.status(201).json({ saved: true, isCorrect: correct, points, responseTimeMs });
}));

io.on("connection", (socket) => {
  socket.on("session:watch", async (sessionId) => {
    if (typeof sessionId !== "string" || !uuidSchema.safeParse(sessionId).success) return;
    try {
      const { rowCount } = await pool.query("SELECT 1 FROM live_sessions WHERE id = $1", [sessionId]);
      if (rowCount) socket.join(`session:${sessionId}`);
    } catch (error) {
      console.error("Could not subscribe to live session:", error);
      socket.disconnect(true);
    }
  });
});

const builtApp = resolve(projectRoot, "dist");
if (existsSync(builtApp)) {
  app.use(express.static(builtApp));
  app.get("*", (_req, res) => res.sendFile(resolve(builtApp, "index.html")));
}

app.use((error, _req, res, _next) => {
  console.error("API error:", error);
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "Files must be 20 MB or smaller." });
  }
  res.status(500).json({ error: "Something went wrong. Please try again." });
});

const port = Number(process.env.PORT || 3001);
httpServer.listen(port, async () => {
  try {
    await pool.query("SELECT 1");
    console.log(`PollRoom API listening on http://localhost:${port}`);
  } catch (error) {
    console.error("Could not connect to PostgreSQL. Check DATABASE_URL and run database/schema.sql.", error.message);
    process.exitCode = 1;
    httpServer.close();
  }
});

async function shutdown() {
  await new Promise((resolve) => httpServer.close(resolve));
  await pool.end();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
