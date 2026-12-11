BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS selected_dashboard text
    CHECK (selected_dashboard IS NULL OR selected_dashboard IN ('reviews', 'proposals')),
  ADD COLUMN IF NOT EXISTS onboarding_completed_at timestamptz;

CREATE TABLE IF NOT EXISTS proposal_categories (
  code text PRIMARY KEY,
  name text NOT NULL,
  display_order integer NOT NULL UNIQUE,
  is_active boolean NOT NULL DEFAULT true
);

INSERT INTO proposal_categories (code, name, display_order) VALUES
  ('love', 'Love', 1),
  ('date', 'Date', 2),
  ('business', 'Business', 3),
  ('friendship', 'Friendship', 4),
  ('partnership', 'Partnership', 5),
  ('event', 'Event / Meetup', 6),
  ('team', 'Team', 7),
  ('custom', 'Custom', 8)
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, display_order = EXCLUDED.display_order;

CREATE TABLE IF NOT EXISTS proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_code text NOT NULL REFERENCES proposal_categories(code),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 10000),
  cover_image_data bytea,
  cover_image_mime text CHECK (cover_image_mime IS NULL OR cover_image_mime IN ('image/jpeg', 'image/png', 'image/webp')),
  expires_at timestamptz,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'workspace', 'invite_only')),
  allow_response_editing boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed')),
  share_token_hash text UNIQUE,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((cover_image_data IS NULL) = (cover_image_mime IS NULL)),
  CHECK ((status = 'draft' AND published_at IS NULL) OR status != 'draft')
);

CREATE INDEX IF NOT EXISTS proposals_creator_updated_idx ON proposals (creator_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS proposals_workspace_status_idx ON proposals (workspace_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS proposals_expiry_idx ON proposals (expires_at) WHERE status = 'published' AND expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS proposal_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  email text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  invite_token_hash text UNIQUE,
  invited_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (proposal_id, email),
  UNIQUE (proposal_id, user_id)
);

CREATE INDEX IF NOT EXISTS proposal_recipients_user_idx ON proposal_recipients (user_id, invited_at DESC);
CREATE INDEX IF NOT EXISTS proposal_recipients_email_idx ON proposal_recipients (lower(email), invited_at DESC);

CREATE TABLE IF NOT EXISTS proposal_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  sort_order integer NOT NULL CHECK (sort_order BETWEEN 0 AND 49),
  question_type text NOT NULL CHECK (question_type IN ('single_choice', 'multiple_choice', 'yes_no', 'short_answer', 'long_answer', 'rating', 'date')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 400),
  options jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array'),
  is_required boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (proposal_id, sort_order),
  UNIQUE (proposal_id, id)
);

CREATE TABLE IF NOT EXISTS proposal_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  responder_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  responder_email text NOT NULL,
  responder_name text NOT NULL CHECK (char_length(responder_name) BETWEEN 1 AND 120),
  decision text NOT NULL CHECK (decision IN ('accepted', 'maybe', 'rejected')),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS proposal_responses_email_unique
  ON proposal_responses (proposal_id, lower(responder_email));
CREATE UNIQUE INDEX IF NOT EXISTS proposal_responses_user_unique
  ON proposal_responses (proposal_id, responder_user_id) WHERE responder_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS proposal_responses_proposal_date_idx
  ON proposal_responses (proposal_id, submitted_at DESC);

CREATE TABLE IF NOT EXISTS proposal_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  response_id uuid NOT NULL REFERENCES proposal_responses(id) ON DELETE CASCADE,
  proposal_id uuid NOT NULL,
  question_id uuid NOT NULL,
  answer jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (response_id, question_id),
  FOREIGN KEY (proposal_id, question_id) REFERENCES proposal_questions(proposal_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS proposal_answers_question_idx ON proposal_answers (proposal_id, question_id);

CREATE TABLE IF NOT EXISTS proposal_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  response_id uuid NOT NULL UNIQUE REFERENCES proposal_responses(id) ON DELETE CASCADE,
  author_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS proposal_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proposal_id uuid REFERENCES proposals(id) ON DELETE CASCADE,
  notification_type text NOT NULL CHECK (notification_type IN ('proposal_received', 'proposal_accepted', 'proposal_maybe', 'proposal_rejected', 'proposal_response', 'proposal_expiring', 'trial_ending', 'subscription_active', 'subscription_payment_failed')),
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);

CREATE INDEX IF NOT EXISTS proposal_notifications_user_date_idx
  ON proposal_notifications (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS subscription_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code IN ('reviews', 'proposals', 'combined')),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  monthly_amount_minor bigint NOT NULL CHECK (monthly_amount_minor > 0),
  currency char(3) NOT NULL,
  razorpay_plan_id text UNIQUE,
  razorpay_plan_amount_minor bigint,
  razorpay_plan_currency char(3),
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO subscription_plans (code, name, description, monthly_amount_minor, currency, is_active)
VALUES (
  'combined',
  'PollRoom Premium',
  'Reviews and Proposals',
  49900,
  'INR',
  true
)
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name;

CREATE TABLE IF NOT EXISTS user_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES subscription_plans(id),
  provider text NOT NULL DEFAULT 'razorpay' CHECK (provider IN ('razorpay')),
  provider_subscription_id text UNIQUE,
  provider_checkout_url text,
  status text NOT NULL CHECK (status IN ('pending_authorization', 'trialing', 'active', 'past_due', 'cancelled', 'expired')),
  trial_started_at timestamptz,
  trial_ends_at timestamptz,
  current_period_start timestamptz,
  current_period_end timestamptz,
  terms_accepted_at timestamptz NOT NULL,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((trial_started_at IS NULL) = (trial_ends_at IS NULL))
);
ALTER TABLE user_subscriptions ADD COLUMN IF NOT EXISTS provider_checkout_url text;

CREATE UNIQUE INDEX IF NOT EXISTS user_subscriptions_one_current_idx
  ON user_subscriptions (user_id)
  WHERE status IN ('pending_authorization', 'trialing', 'active', 'past_due');
CREATE INDEX IF NOT EXISTS user_subscriptions_trial_end_idx
  ON user_subscriptions (trial_ends_at) WHERE status = 'trialing';

CREATE TABLE IF NOT EXISTS trial_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL UNIQUE REFERENCES user_subscriptions(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > started_at),
  terms_accepted_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES user_subscriptions(id) ON DELETE CASCADE,
  provider_payment_id text UNIQUE,
  provider_event_id text UNIQUE,
  event_type text NOT NULL,
  amount_minor bigint CHECK (amount_minor IS NULL OR amount_minor >= 0),
  currency char(3),
  status text NOT NULL CHECK (status IN ('authorized', 'captured', 'failed', 'refunded', 'unknown')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
