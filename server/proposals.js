import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import multer from "multer";
import { z } from "zod";

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});
const proposalIdSchema = z.string().uuid();
const questionTypes = ["single_choice", "multiple_choice", "yes_no", "short_answer", "long_answer", "rating", "date"];
const proposalInputSchema = z.object({
  categoryCode: z.enum(["love", "date", "business", "friendship", "partnership", "event", "team", "custom"]),
  title: z.string().trim().min(1).max(160),
  description: z.string().max(10000).default(""),
  expiresAt: z.string().datetime().nullable().optional(),
  visibility: z.enum(["public", "workspace", "invite_only"]).default("public"),
  allowResponseEditing: z.boolean().default(false),
  questions: z.array(z.object({
    id: z.string().uuid().optional(),
    type: z.enum(questionTypes),
    title: z.string().trim().min(1).max(400),
    options: z.array(z.string().trim().min(1).max(160)).max(12).default([]),
    required: z.boolean().default(false),
  }).superRefine((question, context) => {
    if (["single_choice", "multiple_choice"].includes(question.type) && question.options.length < 2) {
      context.addIssue({ code: "custom", path: ["options"], message: "Choice questions need at least two options." });
    }
    if (!["single_choice", "multiple_choice"].includes(question.type) && question.options.length) {
      context.addIssue({ code: "custom", path: ["options"], message: "Only choice questions may have answer options." });
    }
  })).max(50).default([]),
  recipients: z.array(z.object({
    email: z.string().trim().email().max(254),
    name: z.string().trim().max(120).default(""),
  })).max(100).default([]),
});
const responseInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  email: z.string().trim().email().max(254).optional(),
  decision: z.enum(["accepted", "maybe", "rejected"]),
  answers: z.array(z.object({ questionId: proposalIdSchema, answer: z.unknown() })).max(50).default([]),
  comment: z.string().trim().max(4000).default(""),
});

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function publicUrl() {
  return (process.env.PUBLIC_APP_URL || process.env.CLIENT_ORIGIN || "http://localhost:5173").replace(/\/+$/, "");
}

function validImageSignature(file) {
  const bytes = file.buffer;
  if (file.mimetype === "image/png") {
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (file.mimetype === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (file.mimetype === "image/webp") {
    return bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  }
  return false;
}

function csvCell(value) {
  const text = value == null ? "" : typeof value === "string" ? value : JSON.stringify(value);
  const safeText = /^\s*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
}

function answerIsValid(question, answer) {
  const options = question.options || [];
  switch (question.question_type) {
    case "single_choice":
      return typeof answer === "string" && options.includes(answer);
    case "multiple_choice":
      return Array.isArray(answer) && answer.length <= options.length &&
        new Set(answer).size === answer.length && answer.every((value) => typeof value === "string" && options.includes(value));
    case "yes_no":
      return typeof answer === "boolean";
    case "short_answer":
      return typeof answer === "string" && answer.length <= 500;
    case "long_answer":
      return typeof answer === "string" && answer.length <= 4000;
    case "rating":
      return Number.isInteger(answer) && answer >= 1 && answer <= 5;
    case "date": {
      if (typeof answer !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(answer)) return false;
      const date = new Date(`${answer}T00:00:00.000Z`);
      return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === answer;
    }
    default:
      return false;
  }
}

function parseProposalInput(req, res) {
  let input = req.body;
  if (typeof input?.payload === "string") {
    try {
      input = JSON.parse(input.payload);
    } catch {
      res.status(400).json({ error: "Proposal details must be valid JSON." });
      return null;
    }
  }
  const parsed = proposalInputSchema.safeParse(input);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Check the proposal details." });
    return null;
  }
  if (req.file && !validImageSignature(req.file)) {
    res.status(400).json({ error: "Cover image must be a valid PNG, JPEG, or WebP file." });
    return null;
  }
  return parsed.data;
}

async function saveChildren(client, proposalId, workspaceId, questions, recipients) {
  await client.query("DELETE FROM proposal_questions WHERE proposal_id = $1", [proposalId]);
  await client.query("DELETE FROM proposal_recipients WHERE proposal_id = $1", [proposalId]);
  for (const [index, question] of questions.entries()) {
    await client.query(
      `INSERT INTO proposal_questions (proposal_id, sort_order, question_type, title, options, is_required)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [proposalId, index, question.type, question.title, JSON.stringify(question.options), question.required],
    );
  }
  const distinctRecipients = new Map(recipients.map((recipient) => {
    const email = recipient.email.toLowerCase();
    return [email, { email, name: recipient.name }];
  }));
  for (const recipient of distinctRecipients.values()) {
    const { rows } = await client.query(
      `SELECT u.id
       FROM users u
       JOIN workspace_members wm ON wm.user_id = u.id
       WHERE wm.workspace_id = $1 AND lower(u.email) = $2`,
      [workspaceId, recipient.email],
    );
    await client.query(
      `INSERT INTO proposal_recipients (proposal_id, user_id, email, display_name)
       VALUES ($1, $2, $3, $4)`,
      [proposalId, rows[0]?.id || null, recipient.email, recipient.name],
    );
  }
}

async function getOwnerProposal(pool, proposalId, userId, workspaceId) {
  const { rows } = await pool.query(
    `SELECT p.id, p.category_code AS "categoryCode", p.title, p.description, p.expires_at AS "expiresAt",
            p.visibility, p.allow_response_editing AS "allowResponseEditing", p.status,
            p.published_at AS "publishedAt", p.created_at AS "createdAt", p.updated_at AS "updatedAt",
            (p.cover_image_data IS NOT NULL) AS "hasCoverImage",
            c.name AS "categoryName",
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
              'id', q.id, 'type', q.question_type, 'title', q.title, 'options', q.options,
              'required', q.is_required, 'sortOrder', q.sort_order
            ) ORDER BY q.sort_order) FROM proposal_questions q WHERE q.proposal_id = p.id), '[]'::jsonb) AS questions,
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
              'email', r.email, 'name', r.display_name, 'userId', r.user_id
            ) ORDER BY r.email) FROM proposal_recipients r WHERE r.proposal_id = p.id), '[]'::jsonb) AS recipients
     FROM proposals p JOIN proposal_categories c ON c.code = p.category_code
     WHERE p.id = $1 AND p.creator_id = $2 AND p.workspace_id = $3`,
    [proposalId, userId, workspaceId],
  );
  return rows[0] || null;
}

async function beginTransaction(pool) {
  const client = await pool.connect();
  await client.query("BEGIN");
  return client;
}

function parseRazorpayError(response, body) {
  const error = body?.error?.description || body?.error?.reason || `Razorpay request failed (${response.status}).`;
  return new Error(error);
}

function razorpayConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET && process.env.RAZORPAY_WEBHOOK_SECRET);
}

async function razorpayRequest(path, method = "GET", data) {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    throw new Error("Razorpay is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.");
  }
  const authorization = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64");
  const response = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Basic ${authorization}`,
      ...(data ? { "Content-Type": "application/json" } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw parseRazorpayError(response, body);
  return body;
}

async function createRazorpayPlan(pool, planId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query("SELECT * FROM subscription_plans WHERE id = $1 AND is_active = true FOR UPDATE", [planId]);
    const plan = rows[0];
    if (!plan) throw new Error("This subscription plan is unavailable.");
    if (!Number.isSafeInteger(Number(plan.monthly_amount_minor)) || Number(plan.monthly_amount_minor) <= 0) {
      throw new Error("The configured subscription amount is outside the supported range.");
    }
    if (plan.razorpay_plan_id) {
      if (Number(plan.monthly_amount_minor) !== Number(plan.razorpay_plan_amount_minor) ||
          plan.currency.trim().toUpperCase() !== plan.razorpay_plan_currency?.trim().toUpperCase()) {
        throw new Error("The configured plan price differs from its Razorpay plan. Ask an administrator to synchronize it before subscribing.");
      }
      await client.query("COMMIT");
      return plan;
    }
    const remotePlan = await razorpayRequest("/plans", "POST", {
      period: "monthly",
      interval: 1,
      item: {
        name: plan.name,
        description: plan.description || `${plan.name} monthly plan`,
        amount: Number(plan.monthly_amount_minor),
        currency: plan.currency.trim().toUpperCase(),
      },
    });
    const result = await client.query(
      `UPDATE subscription_plans
       SET razorpay_plan_id = $1, razorpay_plan_amount_minor = monthly_amount_minor,
           razorpay_plan_currency = currency, updated_at = now()
       WHERE id = $2 RETURNING *`,
      [remotePlan.id, planId],
    );
    await client.query("COMMIT");
    return result.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function registerProposalRoutes({ app, pool, requireAuth, asyncRoute, badRequest, uuidSchema }) {
  app.get("/api/preferences", requireAuth, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT u.selected_dashboard AS "selectedDashboard",
              u.onboarding_completed_at AS "onboardingCompletedAt",
              EXISTS (SELECT 1 FROM trial_history th WHERE th.user_id = u.id) AS "trialUsed"
       FROM users u WHERE u.id = $1`,
      [req.user.userId],
    );
    res.json(rows[0] || { selectedDashboard: null, onboardingCompletedAt: null, trialUsed: false });
  }));

  app.put("/api/preferences/dashboard", requireAuth, asyncRoute(async (req, res) => {
    const input = z.object({ dashboard: z.enum(["reviews", "proposals"]) }).safeParse(req.body);
    if (!input.success) return badRequest(res, "Choose Reviews or Proposals.");
    const subscription = await pool.query(
      `SELECT status, trial_ends_at AS "trialEndsAt"
       FROM user_subscriptions WHERE user_id = $1
       ORDER BY created_at DESC LIMIT 1`,
      [req.user.userId],
    );
    const currentSubscription = subscription.rows[0];
    if (!currentSubscription ||
        !["trialing", "active"].includes(currentSubscription.status) ||
        (currentSubscription.status === "trialing" &&
          currentSubscription.trialEndsAt &&
          new Date(currentSubscription.trialEndsAt) <= new Date())) {
      return badRequest(res, "Start a free trial or activate a subscription before choosing a dashboard.", 402);
    }
    const { rows } = await pool.query(
      `UPDATE users SET selected_dashboard = $1,
         onboarding_completed_at = COALESCE(onboarding_completed_at, now())
       WHERE id = $2
       RETURNING selected_dashboard AS "selectedDashboard", onboarding_completed_at AS "onboardingCompletedAt"`,
      [input.data.dashboard, req.user.userId],
    );
    res.json(rows[0]);
  }));

  app.get("/api/proposal-categories", requireAuth, asyncRoute(async (_req, res) => {
    const { rows } = await pool.query("SELECT code, name FROM proposal_categories WHERE is_active = true ORDER BY display_order");
    res.json({ categories: rows });
  }));

  app.get("/api/proposal-recipients", requireAuth, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT u.id, u.display_name AS name, u.email
       FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id = $1 AND u.id != $2 ORDER BY lower(u.display_name), lower(u.email)`,
      [req.user.workspaceId, req.user.userId],
    );
    res.json({ recipients: rows });
  }));

  app.get("/api/proposals", requireAuth, asyncRoute(async (req, res) => {
    await pool.query(
      `INSERT INTO proposal_notifications (user_id, proposal_id, notification_type, message)
       SELECT p.creator_id, p.id, 'proposal_expiring', 'Your proposal "' || p.title || '" expires within 3 days.'
       FROM proposals p
       WHERE p.creator_id = $1 AND p.status = 'published'
         AND p.expires_at > now() AND p.expires_at <= now() + interval '3 days'
         AND NOT EXISTS (
           SELECT 1 FROM proposal_notifications n
           WHERE n.user_id = p.creator_id AND n.proposal_id = p.id
             AND n.notification_type = 'proposal_expiring'
         )`,
      [req.user.userId],
    );
    const { rows } = await pool.query(
      `SELECT p.id, p.title, p.category_code AS "categoryCode", c.name AS "categoryName",
              p.status, p.expires_at AS "expiresAt", p.created_at AS "createdAt",
              count(DISTINCT r.id)::int AS "recipientCount",
              count(DISTINCT pr.id)::int AS "responseCount",
              count(DISTINCT pr.id) FILTER (WHERE pr.decision = 'accepted')::int AS accepted,
              count(DISTINCT pr.id) FILTER (WHERE pr.decision = 'maybe')::int AS maybe,
              count(DISTINCT pr.id) FILTER (WHERE pr.decision = 'rejected')::int AS rejected
       FROM proposals p JOIN proposal_categories c ON c.code = p.category_code
       LEFT JOIN proposal_recipients r ON r.proposal_id = p.id
       LEFT JOIN proposal_responses pr ON pr.proposal_id = p.id
       WHERE p.creator_id = $1 AND p.workspace_id = $2
       GROUP BY p.id, c.name ORDER BY p.updated_at DESC`,
      [req.user.userId, req.user.workspaceId],
    );
    res.json({ proposals: rows });
  }));

  app.get("/api/proposals/received", requireAuth, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT DISTINCT p.id, p.title, p.category_code AS "categoryCode", c.name AS "categoryName",
              p.description, p.status, p.expires_at AS "expiresAt", p.created_at AS "createdAt",
              p.creator_id AS "creatorId", creator.display_name AS "creatorName",
              response.decision AS "responseDecision", response.submitted_at AS "respondedAt"
       FROM proposal_recipients recipient
       JOIN proposals p ON p.id = recipient.proposal_id
       JOIN proposal_categories c ON c.code = p.category_code
       JOIN users creator ON creator.id = p.creator_id
       LEFT JOIN proposal_responses response ON response.proposal_id = p.id
         AND (response.responder_user_id = $1 OR lower(response.responder_email) = lower(recipient.email))
       WHERE (recipient.user_id = $1 OR lower(recipient.email) = (
         SELECT lower(email) FROM users WHERE id = $1
       )) AND p.status != 'draft'
       ORDER BY p.created_at DESC`,
      [req.user.userId],
    );
    res.json({ proposals: rows });
  }));

  app.post("/api/proposals/:id/invitation-link", requireAuth, asyncRoute(async (req, res) => {
    if (!proposalIdSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid proposal ID.");
    const token = randomBytes(32).toString("base64url");
    const { rows } = await pool.query(
      `UPDATE proposal_recipients recipient
       SET invite_token_hash = $1
       FROM proposals p
       WHERE recipient.proposal_id = p.id AND p.id = $2 AND p.status = 'published'
         AND (recipient.user_id = $3 OR lower(recipient.email) = (
           SELECT lower(email) FROM users WHERE id = $3
         ))
         AND (p.expires_at IS NULL OR p.expires_at > now())
       RETURNING recipient.email`,
      [hashToken(token), req.params.id, req.user.userId],
    );
    if (!rows[0]) return badRequest(res, "This published proposal was not addressed to your account.", 404);
    res.json({ url: `${publicUrl()}/respond/${token}` });
  }));

  app.post("/api/proposals", requireAuth, imageUpload.single("coverImage"), asyncRoute(async (req, res) => {
    const input = parseProposalInput(req, res);
    if (!input) return;
    const client = await beginTransaction(pool);
    try {
      const inserted = await client.query(
        `INSERT INTO proposals
          (workspace_id, creator_id, category_code, title, description, expires_at, visibility, allow_response_editing, cover_image_data, cover_image_mime)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          req.user.workspaceId, req.user.userId, input.categoryCode, input.title, input.description,
          input.expiresAt || null, input.visibility, input.allowResponseEditing,
          req.file?.buffer || null, req.file?.mimetype || null,
        ],
      );
      await saveChildren(client, inserted.rows[0].id, req.user.workspaceId, input.questions, input.recipients);
      await client.query("COMMIT");
      res.status(201).json({ id: inserted.rows[0].id });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  app.get("/api/proposals/:id", requireAuth, asyncRoute(async (req, res) => {
    if (!proposalIdSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid proposal ID.");
    const proposal = await getOwnerProposal(pool, req.params.id, req.user.userId, req.user.workspaceId);
    if (!proposal) return badRequest(res, "Proposal not found.", 404);
    res.json({ proposal });
  }));

  app.put("/api/proposals/:id", requireAuth, imageUpload.single("coverImage"), asyncRoute(async (req, res) => {
    if (!proposalIdSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid proposal ID.");
    const input = parseProposalInput(req, res);
    if (!input) return;
    const client = await beginTransaction(pool);
    try {
      const existing = await client.query(
        "SELECT id, status FROM proposals WHERE id = $1 AND creator_id = $2 AND workspace_id = $3 FOR UPDATE",
        [req.params.id, req.user.userId, req.user.workspaceId],
      );
      if (!existing.rows[0]) {
        await client.query("ROLLBACK");
        return badRequest(res, "Proposal not found.", 404);
      }
      if (existing.rows[0].status !== "draft") {
        await client.query("ROLLBACK");
        return badRequest(res, "Published proposals cannot be edited.", 409);
      }
      await client.query(
        `UPDATE proposals SET category_code = $1, title = $2, description = $3, expires_at = $4,
          visibility = $5, allow_response_editing = $6,
          cover_image_data = CASE WHEN $7 THEN $8 ELSE cover_image_data END,
          cover_image_mime = CASE WHEN $7 THEN $9 ELSE cover_image_mime END,
          updated_at = now()
         WHERE id = $10`,
        [
          input.categoryCode, input.title, input.description, input.expiresAt || null,
          input.visibility, input.allowResponseEditing, Boolean(req.file),
          req.file?.buffer || null, req.file?.mimetype || null, req.params.id,
        ],
      );
      await saveChildren(client, req.params.id, req.user.workspaceId, input.questions, input.recipients);
      await client.query("COMMIT");
      res.json({ id: req.params.id, status: "draft" });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  app.delete("/api/proposals/:id", requireAuth, asyncRoute(async (req, res) => {
    if (!proposalIdSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid proposal ID.");
    const { rowCount } = await pool.query(
      "DELETE FROM proposals WHERE id = $1 AND creator_id = $2 AND workspace_id = $3",
      [req.params.id, req.user.userId, req.user.workspaceId],
    );
    if (!rowCount) return badRequest(res, "Proposal not found.", 404);
    res.status(204).end();
  }));

  app.post("/api/proposals/:id/publish", requireAuth, asyncRoute(async (req, res) => {
    if (!proposalIdSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid proposal ID.");
    const client = await beginTransaction(pool);
    try {
      const { rows } = await client.query(
        `SELECT id, status, visibility, expires_at AS "expiresAt"
         FROM proposals WHERE id = $1 AND creator_id = $2 AND workspace_id = $3 FOR UPDATE`,
        [req.params.id, req.user.userId, req.user.workspaceId],
      );
      const proposal = rows[0];
      if (!proposal) {
        await client.query("ROLLBACK");
        return badRequest(res, "Proposal not found.", 404);
      }
      if (proposal.status === "closed") {
        await client.query("ROLLBACK");
        return badRequest(res, "Closed proposals cannot be published again.", 409);
      }
      if (proposal.expiresAt && new Date(proposal.expiresAt) <= new Date()) {
        await client.query("ROLLBACK");
        return badRequest(res, "Choose an expiry date in the future.");
      }
      const shareToken = proposal.visibility === "public" ? randomBytes(32).toString("base64url") : null;
      if (shareToken) {
        await client.query("UPDATE proposals SET share_token_hash = $1 WHERE id = $2", [hashToken(shareToken), req.params.id]);
      }
      const recipientRows = await client.query(
        "SELECT id, email, display_name AS name FROM proposal_recipients WHERE proposal_id = $1 ORDER BY email",
        [req.params.id],
      );
      const inviteLinks = [];
      for (const recipient of recipientRows.rows) {
        const token = randomBytes(32).toString("base64url");
        await client.query("UPDATE proposal_recipients SET invite_token_hash = $1 WHERE id = $2", [hashToken(token), recipient.id]);
        inviteLinks.push({ email: recipient.email, name: recipient.name, url: `${publicUrl()}/respond/${token}` });
      }
      await client.query(
        `UPDATE proposals SET status = 'published', published_at = COALESCE(published_at, now()), updated_at = now()
         WHERE id = $1`,
        [req.params.id],
      );
      await client.query(
        `INSERT INTO proposal_notifications (user_id, proposal_id, notification_type, message)
         SELECT recipient.user_id, p.id, 'proposal_received', $1
         FROM proposal_recipients recipient JOIN proposals p ON p.id = recipient.proposal_id
         WHERE recipient.proposal_id = $2 AND recipient.user_id IS NOT NULL`,
        [`${req.user.name || "Someone"} sent you a proposal.`, req.params.id],
      );
      await client.query("COMMIT");
      res.json({
        status: "published",
        shareUrl: shareToken ? `${publicUrl()}/respond/${shareToken}` : null,
        inviteLinks,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  app.post("/api/proposals/:id/close", requireAuth, asyncRoute(async (req, res) => {
    if (!proposalIdSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid proposal ID.");
    const { rowCount } = await pool.query(
      `UPDATE proposals SET status = 'closed', updated_at = now()
       WHERE id = $1 AND creator_id = $2 AND workspace_id = $3 AND status = 'published'`,
      [req.params.id, req.user.userId, req.user.workspaceId],
    );
    if (!rowCount) return badRequest(res, "Published proposal not found.", 404);
    res.json({ status: "closed" });
  }));

  app.get("/api/proposals/:id/analytics", requireAuth, asyncRoute(async (req, res) => {
    if (!proposalIdSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid proposal ID.");
    const proposal = await pool.query(
      "SELECT id, title FROM proposals WHERE id = $1 AND creator_id = $2 AND workspace_id = $3",
      [req.params.id, req.user.userId, req.user.workspaceId],
    );
    if (!proposal.rows[0]) return badRequest(res, "Proposal not found.", 404);
    const [recipientResult, responseResult, questionResult, answerResult, commentResult] = await Promise.all([
      pool.query("SELECT count(*)::int AS total FROM proposal_recipients WHERE proposal_id = $1", [req.params.id]),
      pool.query(
        `SELECT id, responder_name AS name, responder_email AS email, decision,
                submitted_at AS "submittedAt", responder_user_id AS "userId"
         FROM proposal_responses WHERE proposal_id = $1 ORDER BY submitted_at DESC`,
        [req.params.id],
      ),
      pool.query(
        "SELECT id, question_type AS type, title, options, is_required AS required FROM proposal_questions WHERE proposal_id = $1 ORDER BY sort_order",
        [req.params.id],
      ),
      pool.query(
        `SELECT question_id AS "questionId", answer, response_id AS "responseId"
         FROM proposal_answers WHERE proposal_id = $1`,
        [req.params.id],
      ),
      pool.query(
        `SELECT c.id, c.body, c.created_at AS "createdAt", r.responder_name AS "authorName", r.responder_email AS "authorEmail"
         FROM proposal_comments c JOIN proposal_responses r ON r.id = c.response_id
         WHERE c.proposal_id = $1 ORDER BY c.created_at DESC`,
        [req.params.id],
      ),
    ]);
    const counts = { accepted: 0, maybe: 0, rejected: 0 };
    for (const response of responseResult.rows) counts[response.decision] += 1;
    const answerByResponseQuestion = new Map(answerResult.rows.map((row) => [`${row.responseId}:${row.questionId}`, row.answer]));
    const questions = questionResult.rows.map((question) => {
      const answers = answerResult.rows.filter((row) => row.questionId === question.id);
      const distribution = {};
      for (const row of answers) {
        const key = Array.isArray(row.answer) ? row.answer.join(", ") : String(row.answer);
        distribution[key] = (distribution[key] || 0) + 1;
      }
      return {
        ...question,
        responseCount: answers.length,
        distribution,
        responses: responseResult.rows.map((response) => ({
          responseId: response.id,
          name: response.name,
          email: response.email,
          answer: answerByResponseQuestion.get(`${response.id}:${question.id}`) ?? null,
        })).filter((response) => response.answer !== null),
      };
    });
    res.json({
      proposal: proposal.rows[0],
      summary: {
        invited: recipientResult.rows[0].total,
        responded: responseResult.rows.length,
        notResponded: Math.max(0, recipientResult.rows[0].total - responseResult.rows.length),
        ...counts,
      },
      responses: responseResult.rows,
      questions,
      comments: commentResult.rows,
    });
  }));

  app.get("/api/proposals/:id/export.csv", requireAuth, asyncRoute(async (req, res) => {
    if (!proposalIdSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid proposal ID.");
    const owner = await pool.query(
      "SELECT title FROM proposals WHERE id = $1 AND creator_id = $2 AND workspace_id = $3",
      [req.params.id, req.user.userId, req.user.workspaceId],
    );
    if (!owner.rows[0]) return badRequest(res, "Proposal not found.", 404);
    const { rows } = await pool.query(
      `SELECT r.responder_name, r.responder_email, r.decision, r.submitted_at,
              q.title AS question, a.answer
       FROM proposal_responses r
       LEFT JOIN proposal_answers a ON a.response_id = r.id
       LEFT JOIN proposal_questions q ON q.id = a.question_id
       WHERE r.proposal_id = $1
       ORDER BY r.submitted_at, q.sort_order`,
      [req.params.id],
    );
    const csv = [
      ["Responder", "Email", "Decision", "Submitted At", "Question", "Answer"].map(csvCell).join(","),
      ...rows.map((row) => [
        row.responder_name, row.responder_email, row.decision, row.submitted_at, row.question, row.answer,
      ].map(csvCell).join(",")),
    ].join("\r\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${req.params.id}-responses.csv"`);
    res.send(`\uFEFF${csv}`);
  }));

  app.get("/api/proposals/:id/cover", requireAuth, asyncRoute(async (req, res) => {
    if (!proposalIdSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid proposal ID.");
    const { rows } = await pool.query(
      `SELECT p.cover_image_data, p.cover_image_mime
       FROM proposals p WHERE p.id = $1 AND p.creator_id = $2 AND p.workspace_id = $3`,
      [req.params.id, req.user.userId, req.user.workspaceId],
    );
    if (!rows[0]?.cover_image_data) return badRequest(res, "Cover image not found.", 404);
    res.setHeader("Content-Type", rows[0].cover_image_mime);
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(rows[0].cover_image_data);
  }));

  app.get("/api/notifications", requireAuth, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, proposal_id AS "proposalId", notification_type AS type, message,
              created_at AS "createdAt", read_at AS "readAt"
       FROM proposal_notifications WHERE user_id = $1
       ORDER BY created_at DESC LIMIT 100`,
      [req.user.userId],
    );
    res.json({ notifications: rows });
  }));

  app.patch("/api/notifications/:id/read", requireAuth, asyncRoute(async (req, res) => {
    if (!proposalIdSchema.safeParse(req.params.id).success) return badRequest(res, "Invalid notification ID.");
    const { rowCount } = await pool.query(
      "UPDATE proposal_notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.userId],
    );
    if (!rowCount) return badRequest(res, "Notification not found.", 404);
    res.json({ read: true });
  }));

  app.post("/api/subscription/trial/start", requireAuth, asyncRoute(async (req, res) => {
    const input = z.object({
      planId: proposalIdSchema,
      acceptTerms: z.literal(true),
    }).safeParse(req.body);
    if (!input.success) return badRequest(res, "Accept the trial and post-trial billing terms to continue.");
    const client = await beginTransaction(pool);
    try {
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [req.user.userId]);
      const { rows: planRows } = await client.query(
        "SELECT id, code, name, monthly_amount_minor, currency FROM subscription_plans WHERE id = $1 AND is_active = true FOR SHARE",
        [input.data.planId],
      );
      const plan = planRows[0];
      if (!plan) {
        await client.query("ROLLBACK");
        return badRequest(res, "This subscription plan is unavailable.", 404);
      }
      if (plan.code !== "combined" || Number(plan.monthly_amount_minor) !== 49900 ||
          plan.currency.trim().toUpperCase() !== "INR") {
        await client.query("ROLLBACK");
        return badRequest(res, "PollRoom Premium must be configured at INR 499 per month.", 409);
      }
      const current = await client.query(
        `SELECT id FROM user_subscriptions
         WHERE user_id = $1 AND status IN ('pending_authorization', 'trialing', 'active', 'past_due')
         FOR UPDATE`,
        [req.user.userId],
      );
      if (current.rows[0]) {
        await client.query("ROLLBACK");
        return badRequest(res, "An active or pending subscription already exists for this account.", 409);
      }
      const previousTrial = await client.query("SELECT 1 FROM trial_history WHERE user_id = $1", [req.user.userId]);
      if (previousTrial.rowCount) {
        await client.query("ROLLBACK");
        return badRequest(res, "The free trial has already been used for this account.", 409);
      }

      const inserted = await client.query(
        `INSERT INTO user_subscriptions
          (user_id, workspace_id, plan_id, status, trial_started_at, trial_ends_at, terms_accepted_at)
         VALUES ($1, $2, $3, 'trialing', now(), now() + interval '30 days', now())
         RETURNING id, trial_started_at AS "trialStartedAt", trial_ends_at AS "trialEndsAt",
                   terms_accepted_at AS "termsAcceptedAt"`,
        [req.user.userId, req.user.workspaceId, plan.id],
      );
      const trial = inserted.rows[0];
      await client.query(
        `INSERT INTO trial_history (user_id, subscription_id, started_at, ends_at, terms_accepted_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [req.user.userId, trial.id, trial.trialStartedAt, trial.trialEndsAt, trial.termsAcceptedAt],
      );
      await client.query("COMMIT");
      res.status(201).json({
        id: trial.id,
        status: "trialing",
        trialStartedAt: trial.trialStartedAt,
        trialEndsAt: trial.trialEndsAt,
        plan: {
          name: plan.name,
          monthlyAmountMinor: Number(plan.monthly_amount_minor),
          currency: plan.currency.trim(),
        },
      });
    } catch (error) {
      await client.query("ROLLBACK");
      if (error.code === "23505") return badRequest(res, "A trial or subscription already exists for this account.", 409);
      throw error;
    } finally {
      client.release();
    }
  }));

  app.get("/api/public/proposals/:token", asyncRoute(async (req, res) => {
    const proposal = await findPublicProposal(pool, req.params.token);
    if (!proposal) return badRequest(res, "This proposal link is invalid, expired, or no longer available.", 404);
    const questions = await pool.query(
      `SELECT id, question_type AS type, title, options, is_required AS required, sort_order AS "sortOrder"
       FROM proposal_questions WHERE proposal_id = $1 ORDER BY sort_order`,
      [proposal.id],
    );
    const existing = proposal.invitee
      ? await pool.query(
        `SELECT decision, submitted_at AS "submittedAt"
         FROM proposal_responses
         WHERE proposal_id = $1
           AND (($2::uuid IS NOT NULL AND responder_user_id = $2) OR lower(responder_email) = lower($3))`,
        [proposal.id, proposal.invitee.userId, proposal.invitee.email],
      )
      : { rows: [] };
    res.json({
      proposal: {
        id: proposal.id, title: proposal.title, description: proposal.description,
        categoryCode: proposal.category_code, categoryName: proposal.category_name,
        creatorName: proposal.creator_name, expiresAt: proposal.expires_at,
        allowResponseEditing: proposal.allow_response_editing,
        coverImage: proposal.has_cover_image ? `/api/public/proposals/${encodeURIComponent(req.params.token)}/cover` : null,
        questions: questions.rows,
      },
      invitee: proposal.invitee ? { name: proposal.invitee.name, email: proposal.invitee.email } : null,
      previousResponse: existing.rows[0] || null,
    });
  }));

  app.get("/api/public/proposals/:token/cover", asyncRoute(async (req, res) => {
    const proposal = await findPublicProposal(pool, req.params.token);
    if (!proposal || !proposal.cover_image_data) return badRequest(res, "Cover image not found.", 404);
    res.setHeader("Content-Type", proposal.cover_image_mime);
    res.setHeader("Cache-Control", "public, max-age=300");
    res.send(proposal.cover_image_data);
  }));

  app.post("/api/public/proposals/:token/responses", asyncRoute(async (req, res) => {
    const proposal = await findPublicProposal(pool, req.params.token);
    if (!proposal) return badRequest(res, "This proposal link is invalid, expired, or no longer available.", 404);
    const parsed = responseInputSchema.safeParse(req.body);
    if (!parsed.success) return badRequest(res, parsed.error.issues[0]?.message || "Check your response.");
    const input = parsed.data;
    const email = proposal.invitee?.email || input.email?.toLowerCase();
    const name = input.name || proposal.invitee?.name;
    if (!email || !name) return badRequest(res, "Your name and email are required to submit a response.");
    const questions = await pool.query(
      "SELECT id, question_type, options, is_required FROM proposal_questions WHERE proposal_id = $1 ORDER BY sort_order",
      [proposal.id],
    );
    const answerMap = new Map(input.answers.map((answer) => [answer.questionId, answer.answer]));
    if (answerMap.size !== input.answers.length) return badRequest(res, "A question can only be answered once.");
    for (const answerId of answerMap.keys()) {
      if (!questions.rows.some((question) => question.id === answerId)) return badRequest(res, "An answer references a question that is not part of this proposal.");
    }
    for (const question of questions.rows) {
      const answer = answerMap.get(question.id);
      if (answer === undefined && question.is_required) return badRequest(res, `Answer the required question: ${question.title}`);
      if (answer !== undefined && !answerIsValid(question, answer)) return badRequest(res, `The answer for "${question.title}" is invalid.`);
    }
    const client = await beginTransaction(pool);
    try {
      const previous = await client.query(
        `SELECT id FROM proposal_responses
         WHERE proposal_id = $1 AND lower(responder_email) = $2 FOR UPDATE`,
        [proposal.id, email.toLowerCase()],
      );
      let responseId;
      if (previous.rows[0]) {
        if (!proposal.allow_response_editing) {
          await client.query("ROLLBACK");
          return badRequest(res, "A response has already been submitted for this email address.", 409);
        }
        responseId = previous.rows[0].id;
        await client.query(
          "UPDATE proposal_responses SET responder_name = $1, decision = $2, updated_at = now() WHERE id = $3",
          [name, input.decision, responseId],
        );
        await client.query("DELETE FROM proposal_answers WHERE response_id = $1", [responseId]);
      } else {
        const inserted = await client.query(
          `INSERT INTO proposal_responses
            (proposal_id, responder_user_id, responder_email, responder_name, decision)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [proposal.id, proposal.invitee?.userId || null, email.toLowerCase(), name, input.decision],
        );
        responseId = inserted.rows[0].id;
      }
      for (const [questionId, answer] of answerMap) {
        await client.query(
          `INSERT INTO proposal_answers (response_id, proposal_id, question_id, answer)
           VALUES ($1, $2, $3, $4::jsonb)`,
          [responseId, proposal.id, questionId, JSON.stringify(answer)],
        );
      }
      if (input.comment) {
        await client.query(
          `INSERT INTO proposal_comments (proposal_id, response_id, author_user_id, body)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (response_id) DO UPDATE SET body = EXCLUDED.body, created_at = now()`,
          [proposal.id, responseId, proposal.invitee?.userId || null, input.comment],
        );
      } else {
        await client.query("DELETE FROM proposal_comments WHERE response_id = $1", [responseId]);
      }
      await client.query(
        `INSERT INTO proposal_notifications (user_id, proposal_id, notification_type, message)
         VALUES ($1, $2, $3, $4)`,
        [
          proposal.creator_id, proposal.id,
          input.decision === "accepted" ? "proposal_accepted" : input.decision === "maybe" ? "proposal_maybe" : "proposal_rejected",
          `${name} ${input.decision} your proposal "${proposal.title}".`,
        ],
      );
      await client.query("COMMIT");
      res.status(previous.rows[0] ? 200 : 201).json({ submitted: true, decision: input.decision });
    } catch (error) {
      await client.query("ROLLBACK");
      if (error.code === "23505") return badRequest(res, "A response has already been submitted.", 409);
      throw error;
    } finally {
      client.release();
    }
  }));

  app.get("/api/subscription/plans", requireAuth, asyncRoute(async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT id, code, name, description, monthly_amount_minor AS "monthlyAmountMinor", currency
       FROM subscription_plans WHERE is_active = true ORDER BY code`,
    );
    res.json({
      plans: rows.map((row) => ({ ...row, monthlyAmountMinor: Number(row.monthlyAmountMinor) })),
      configured: razorpayConfigured(),
      paymentProvider: "razorpay",
    });
  }));

  app.get("/api/subscription/status", requireAuth, asyncRoute(async (req, res) => {
    await pool.query(
      `UPDATE user_subscriptions SET status = 'expired', updated_at = now()
       WHERE user_id = $1 AND status = 'trialing' AND trial_ends_at <= now()`,
      [req.user.userId],
    );
    await pool.query(
      `UPDATE user_subscriptions SET status = 'past_due', updated_at = now()
       WHERE user_id = $1 AND status = 'active' AND current_period_end <= now()`,
      [req.user.userId],
    );
    await pool.query(
      `INSERT INTO proposal_notifications (user_id, notification_type, message)
       SELECT us.user_id, 'trial_ending', 'Your PollRoom free trial ends within 7 days.'
       FROM user_subscriptions us
       WHERE us.user_id = $1 AND us.status = 'trialing'
         AND us.trial_ends_at > now() AND us.trial_ends_at <= now() + interval '7 days'
         AND NOT EXISTS (
           SELECT 1 FROM proposal_notifications n
           WHERE n.user_id = us.user_id AND n.notification_type = 'trial_ending'
             AND n.created_at >= us.trial_started_at
         )`,
      [req.user.userId],
    );
    const { rows } = await pool.query(
      `SELECT us.id, us.status, us.trial_started_at AS "trialStartedAt",
              us.trial_ends_at AS "trialEndsAt", us.current_period_end AS "currentPeriodEnd",
              us.cancel_at_period_end AS "cancelAtPeriodEnd", sp.code AS "planCode",
              sp.name AS "planName", sp.monthly_amount_minor AS "monthlyAmountMinor", sp.currency,
              us.provider_subscription_id AS "providerSubscriptionId",
              us.provider_checkout_url AS "checkoutUrl"
       FROM user_subscriptions us JOIN subscription_plans sp ON sp.id = us.plan_id
       WHERE us.user_id = $1 ORDER BY us.created_at DESC LIMIT 1`,
      [req.user.userId],
    );
    const trialUsed = await pool.query("SELECT EXISTS (SELECT 1 FROM trial_history WHERE user_id = $1) AS used", [req.user.userId]);
    const subscription = rows[0]
      ? { ...rows[0], monthlyAmountMinor: Number(rows[0].monthlyAmountMinor) }
      : null;
    res.json({ subscription, trialUsed: trialUsed.rows[0].used, configured: razorpayConfigured() });
  }));

  app.post("/api/subscription/razorpay/start", requireAuth, asyncRoute(async (req, res) => {
    const input = z.object({
      planId: proposalIdSchema,
      acceptTerms: z.literal(true),
    }).safeParse(req.body);
    if (!input.success) return badRequest(res, "Accept the monthly subscription terms to continue.");
    if (!razorpayConfigured()) return badRequest(res, "Razorpay is not configured yet. Add the required server environment variables.", 503);
    const selectedPlan = await pool.query(
      "SELECT code, monthly_amount_minor, currency FROM subscription_plans WHERE id = $1 AND is_active = true",
      [input.data.planId],
    );
    if (!selectedPlan.rows[0]) return badRequest(res, "This subscription plan is unavailable.", 404);
    if (selectedPlan.rows[0].code !== "combined" ||
        Number(selectedPlan.rows[0].monthly_amount_minor) !== 49900 ||
        selectedPlan.rows[0].currency.trim().toUpperCase() !== "INR") {
      return badRequest(res, "PollRoom Premium must be configured at INR 499 per month.", 409);
    }
    const plan = await createRazorpayPlan(pool, input.data.planId);
    const client = await beginTransaction(pool);
    let subscriptionId;
    try {
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [req.user.userId]);
      const existing = await client.query(
        `SELECT id, status, provider_checkout_url AS "checkoutUrl"
         FROM user_subscriptions
         WHERE user_id = $1 AND status IN ('pending_authorization', 'trialing', 'active', 'past_due')
         FOR UPDATE`,
        [req.user.userId],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].status === "past_due" && existing.rows[0].checkoutUrl) {
          await client.query("COMMIT");
          return res.json({
            id: existing.rows[0].id,
            status: "past_due",
            checkoutUrl: existing.rows[0].checkoutUrl,
            trialStartedAt: null,
            trialEndsAt: null,
          });
        }
        await client.query("ROLLBACK");
        return badRequest(res, "An active or pending subscription already exists for this account.", 409);
      }
      const inserted = await client.query(
        `INSERT INTO user_subscriptions
          (user_id, workspace_id, plan_id, status, terms_accepted_at)
         VALUES ($1, $2, $3, 'pending_authorization', now()) RETURNING id`,
        [req.user.userId, req.user.workspaceId, plan.id],
      );
      subscriptionId = inserted.rows[0].id;
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (error.code === "23505") return badRequest(res, "A trial or subscription already exists for this account.", 409);
      throw error;
    } finally {
      client.release();
    }
    try {
      const requestData = {
        plan_id: plan.razorpay_plan_id,
        total_count: 120,
        quantity: 1,
        customer_notify: true,
        notes: {
          pollroom_subscription_id: subscriptionId,
          pollroom_user_id: req.user.userId,
        },
      };
      const remote = await razorpayRequest("/subscriptions", "POST", requestData);
      await pool.query(
        `UPDATE user_subscriptions
         SET provider_subscription_id = $1, provider_checkout_url = $2, updated_at = now()
         WHERE id = $3`,
        [remote.id, remote.short_url || null, subscriptionId],
      );
      res.status(201).json({
        id: subscriptionId,
        status: "pending_authorization",
        checkoutUrl: remote.short_url,
        trialStartedAt: null,
        trialEndsAt: null,
        plan: {
          name: plan.name,
          monthlyAmountMinor: Number(plan.monthly_amount_minor),
          currency: plan.currency.trim(),
        },
      });
    } catch (error) {
      await pool.query("DELETE FROM trial_history WHERE subscription_id = $1", [subscriptionId]);
      await pool.query(
        "DELETE FROM user_subscriptions WHERE id = $1 AND status = 'pending_authorization'",
        [subscriptionId],
      );
      throw error;
    }
  }));

  app.post("/api/subscription/cancel", requireAuth, asyncRoute(async (req, res) => {
    const input = z.object({ cancelAtPeriodEnd: z.boolean().default(true) }).safeParse(req.body || {});
    if (!input.success) return badRequest(res, "Invalid cancellation request.");
    const { rows } = await pool.query(
      `SELECT id, provider_subscription_id AS "providerSubscriptionId", status
       FROM user_subscriptions WHERE user_id = $1
         AND status IN ('pending_authorization', 'trialing', 'active', 'past_due')
       ORDER BY created_at DESC LIMIT 1`,
      [req.user.userId],
    );
    const subscription = rows[0];
    if (!subscription) return badRequest(res, "No active subscription was found.", 404);
    if (!subscription.providerSubscriptionId) return badRequest(res, "The payment provider subscription is not ready to cancel.", 409);
    await razorpayRequest(`/subscriptions/${encodeURIComponent(subscription.providerSubscriptionId)}/cancel`, "POST", {
      cancel_at_cycle_end: input.data.cancelAtPeriodEnd,
    });
    if (!input.data.cancelAtPeriodEnd) {
      await pool.query(
        `UPDATE user_subscriptions SET status = 'cancelled', cancel_at_period_end = false, updated_at = now()
         WHERE id = $1`,
        [subscription.id],
      );
    } else {
      await pool.query(
        `UPDATE user_subscriptions SET cancel_at_period_end = true, updated_at = now() WHERE id = $1`,
        [subscription.id],
      );
    }
    res.json({ cancelled: true, cancelAtPeriodEnd: input.data.cancelAtPeriodEnd });
  }));

  app.post("/api/billing/razorpay/webhook", asyncRoute(async (req, res) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    const signature = req.get("X-Razorpay-Signature") || "";
    const rawBody = req.rawBody;
    if (!secret || !Buffer.isBuffer(rawBody) || !signature) return badRequest(res, "Webhook verification is not configured.", 503);
    const expected = createHmac("sha256", secret).update(rawBody).digest();
    let received;
    try {
      received = Buffer.from(signature, "hex");
    } catch {
      return badRequest(res, "Invalid webhook signature.", 400);
    }
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      return badRequest(res, "Invalid webhook signature.", 400);
    }
    let event;
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return badRequest(res, "Invalid webhook payload.", 400);
    }
    const providerEventId = req.get("X-Razorpay-Event-Id") || null;
    const entity = event.payload?.subscription?.entity;
    const payment = event.payload?.payment?.entity;
    const providerSubscriptionId = entity?.id || payment?.subscription_id;
    if (!providerSubscriptionId) return res.json({ received: true });
    const client = await beginTransaction(pool);
    try {
      if (providerEventId) {
        const duplicate = await client.query("SELECT 1 FROM payment_transactions WHERE provider_event_id = $1", [providerEventId]);
        if (duplicate.rowCount) {
          await client.query("COMMIT");
          return res.json({ received: true, duplicate: true });
        }
      }
      const subscription = await client.query(
        `SELECT id, user_id, status, trial_started_at, trial_ends_at, terms_accepted_at
         FROM user_subscriptions WHERE provider_subscription_id = $1 FOR UPDATE`,
        [providerSubscriptionId],
      );
      if (!subscription.rows[0]) {
        await client.query("COMMIT");
        return res.json({ received: true });
      }
      const record = subscription.rows[0];
      const eventType = typeof event.event === "string" ? event.event : "unknown";
      const stateMap = {
        "subscription.authenticated": "trialing",
        "subscription.activated": "active",
        "subscription.charged": "active",
        "payment.captured": "active",
        "subscription.halted": "past_due",
        "payment.failed": "past_due",
        "subscription.cancelled": "cancelled",
        "subscription.completed": "expired",
        "subscription.expired": "expired",
        "subscription.paused": "past_due",
      };
      const nextStatus = eventType === "subscription.authenticated"
        ? record.status === "pending_authorization" && record.trial_ends_at ? "trialing" : undefined
        : stateMap[eventType];
      if (nextStatus) {
        await client.query(
          `UPDATE user_subscriptions
           SET status = $1,
               current_period_start = CASE WHEN $3::double precision IS NULL THEN current_period_start ELSE to_timestamp($3) END,
               current_period_end = CASE WHEN $4::double precision IS NULL THEN current_period_end ELSE to_timestamp($4) END,
               updated_at = now()
           WHERE id = $2`,
          [
            nextStatus,
            record.id,
            entity?.current_start != null && Number.isFinite(Number(entity.current_start)) ? Number(entity.current_start) : null,
            entity?.current_end != null && Number.isFinite(Number(entity.current_end)) ? Number(entity.current_end) : null,
          ],
        );
      }
      if (eventType === "subscription.authenticated" &&
          !["cancelled", "expired"].includes(record.status) &&
          record.trial_started_at && record.trial_ends_at) {
        await client.query(
          `INSERT INTO trial_history (user_id, subscription_id, started_at, ends_at, terms_accepted_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (user_id) DO NOTHING`,
          [record.user_id, record.id, record.trial_started_at, record.trial_ends_at, record.terms_accepted_at],
        );
      }
      const paymentStatus = eventType === "payment.captured" || eventType === "subscription.charged"
        ? "captured"
        : eventType === "payment.failed" || eventType === "subscription.halted"
          ? "failed"
          : eventType === "subscription.authenticated"
            ? "authorized"
            : "unknown";
      if (payment || providerEventId) {
        await client.query(
          `INSERT INTO payment_transactions
            (subscription_id, provider_payment_id, provider_event_id, event_type, amount_minor, currency, status, payload)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
           ON CONFLICT DO NOTHING`,
          [
            record.id, payment?.id || null, providerEventId, eventType,
            payment?.amount ?? null, payment?.currency ?? null, paymentStatus,
            JSON.stringify(event),
          ],
        );
      }
      if (nextStatus === "trialing" || nextStatus === "active") {
        await client.query(
          `INSERT INTO proposal_notifications (user_id, notification_type, message)
           VALUES ($1, 'subscription_active', $2)`,
          [record.user_id, nextStatus === "trialing" ? "Your PollRoom free trial is active." : "Your PollRoom subscription is active."],
        );
      } else if (nextStatus === "past_due") {
        await client.query(
          `INSERT INTO proposal_notifications (user_id, notification_type, message)
           VALUES ($1, 'subscription_payment_failed', 'Razorpay could not process a subscription payment. Review your payment method.')`,
          [record.user_id],
        );
      }
      await client.query("COMMIT");
      res.json({ received: true });
    } catch (error) {
      await client.query("ROLLBACK");
      if (error.code === "23505") return res.json({ received: true, duplicate: true });
      throw error;
    } finally {
      client.release();
    }
  }));
}

async function findPublicProposal(pool, token) {
  if (typeof token !== "string" || token.length < 32 || token.length > 200) return null;
  const hashed = hashToken(token);
  const { rows } = await pool.query(
    `SELECT p.id, p.title, p.description, p.category_code, c.name AS category_name,
            p.expires_at, p.allow_response_editing, p.cover_image_data,
            p.cover_image_mime, (p.cover_image_data IS NOT NULL) AS has_cover_image,
            p.creator_id, creator.display_name AS creator_name,
            CASE WHEN recipient.id IS NULL THEN NULL ELSE
              jsonb_build_object('id', recipient.id, 'userId', recipient.user_id,
                'email', recipient.email, 'name', recipient.display_name)
            END AS invitee
     FROM proposals p
     JOIN proposal_categories c ON c.code = p.category_code
     JOIN users creator ON creator.id = p.creator_id
     LEFT JOIN proposal_recipients recipient ON recipient.invite_token_hash = $1
       AND recipient.proposal_id = p.id
     WHERE p.status = 'published'
       AND (p.expires_at IS NULL OR p.expires_at > now())
       AND ((p.visibility = 'public' AND p.share_token_hash = $1) OR recipient.id IS NOT NULL)
     LIMIT 1`,
    [hashed],
  );
  return rows[0] || null;
}

