import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import QRCode from "qrcode";
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BriefcaseBusiness,
  CalendarDays,
  Check,
  ChevronDown,
  Clock3,
  Copy,
  Download,
  FileText,
  Heart,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  Mail,
  MessageCircle,
  Plus,
  Send,
  Settings,
  Star,
  Users,
  UserRound,
  X,
} from "lucide-react";
import { request } from "./api";
import { go } from "./navigation";

type Toast = { message: string; type: "success" | "error" };
type Route = { name: string; id?: string; subroute?: string };
type Category = { code: string; name: string };
type QuestionType = "single_choice" | "multiple_choice" | "yes_no" | "short_answer" | "long_answer" | "rating" | "date";
type ProposalQuestion = { id?: string; type: QuestionType; title: string; options: string[]; required: boolean; sortOrder?: number };
type ProposalRecipient = { email: string; name: string; userId?: string | null; url?: string };
type ProposalRecord = {
  id: string;
  title: string;
  description?: string;
  categoryCode: string;
  categoryName: string;
  status: "draft" | "published" | "closed";
  expiresAt?: string | null;
  createdAt: string;
  recipientCount: number;
  responseCount: number;
  accepted: number;
  maybe: number;
  rejected: number;
  responseDecision?: string | null;
  creatorName?: string;
};
type Plan = { id: string; code: string; name: string; description: string; monthlyAmountMinor: number; currency: string };
type NotificationEntry = { id: string; proposalId: string | null; type: string; message: string; createdAt: string; readAt: string | null };
type Subscription = {
  id: string;
  status: string;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  currentPeriodEnd?: string | null;
  cancelAtPeriodEnd: boolean;
  providerSubscriptionId?: string | null;
  planCode: string;
  planName: string;
  monthlyAmountMinor: number;
  currency: string;
  checkoutUrl?: string | null;
};
type ProposalDetails = {
  id: string;
  categoryCode: string;
  title: string;
  description: string;
  expiresAt: string | null;
  visibility: "public" | "workspace" | "invite_only";
  allowResponseEditing: boolean;
  status: "draft" | "published" | "closed";
  hasCoverImage: boolean;
  questions: ProposalQuestion[];
  recipients: ProposalRecipient[];
};
type Notify = (toast: Toast) => void;

const subscriptionAuthorizationKey = "pollroom.awaitingSubscriptionAuthorization";

const questionTypes: Array<{ value: QuestionType; label: string }> = [
  { value: "single_choice", label: "Single choice" },
  { value: "multiple_choice", label: "Multiple choice" },
  { value: "yes_no", label: "Yes / No" },
  { value: "short_answer", label: "Short answer" },
  { value: "long_answer", label: "Long answer" },
  { value: "rating", label: "Rating (1–5)" },
  { value: "date", label: "Date selection" },
];

const templates: Record<string, { title: string; description: string; question: string }> = {
  love: { title: "A little something from me to you", description: "I would love to share something special with you.", question: "Would you like to hear more?" },
  date: { title: "Would you join me?", description: "I have an idea for a fun time together.", question: "Which date works best for you?" },
  business: { title: "A business proposal", description: "I would like to explore an opportunity together.", question: "Would you be open to a short meeting?" },
  friendship: { title: "An invitation to connect", description: "It would be great to spend more time together.", question: "What activity would you enjoy?" },
  partnership: { title: "Let's build something together", description: "I see an opportunity for us to collaborate.", question: "Which area interests you most?" },
  event: { title: "You're invited", description: "I hope you can join us for this event.", question: "Will you be able to attend?" },
  team: { title: "Team proposal", description: "I'd like to bring the team together around this idea.", question: "What should we prioritize?" },
  custom: { title: "A new proposal", description: "", question: "What do you think?" },
};

const inputClass = "mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-sm text-ink outline-none transition focus:border-sky-strong focus:ring-2 focus:ring-sky/60";
const iconByCategory: Record<string, ReactNode> = {
  love: <Heart size={20} />,
  date: <CalendarDays size={20} />,
  business: <BriefcaseBusiness size={20} />,
  friendship: <Users size={20} />,
  partnership: <FileText size={20} />,
  event: <CalendarDays size={20} />,
  team: <Users size={20} />,
  custom: <Star size={20} />,
};

export function ProposalExperience({ route, notify }: { route: Route; notify: Notify }) {
  if (route.name === "choose-dashboard") return <DashboardChoice notify={notify} />;
  if (route.name === "trial") return <TrialSetup notify={notify} />;
  if (route.name === "respond") return <RecipientProposal token={route.id || ""} notify={notify} />;
  if (route.name === "settings") return <ProposalSettings notify={notify} />;
  if (route.name === "received") return <ReceivedProposals notify={notify} />;
  if (route.name === "proposals" && route.id === "new") return <ProposalEditor notify={notify} templateCode={route.subroute} />;
  if (route.name === "proposals" && route.id === "templates") return <TemplateGallery />;
  if (route.name === "proposals" && route.id === "analytics" && !route.subroute) return <ProposalAnalyticsOverview />;
  if (route.name === "proposals" && route.id && route.subroute === "analytics") return <ProposalAnalytics proposalId={route.id} notify={notify} />;
  if (route.name === "proposals" && route.id && route.id !== "home") return <ProposalEditor proposalId={route.id} notify={notify} />;
  return <ProposalsDashboard notify={notify} view={route.id === "home" ? "dashboard" : "mine"} />;
}

function DashboardChoice({ notify }: { notify: Notify }) {
  const [checkingAccess, setCheckingAccess] = useState(true);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<"reviews" | "proposals" | null>(null);
  useEffect(() => {
    request<{ subscription: Subscription | null }>("/subscription/status")
      .then(({ subscription }) => {
        if (!subscription || !["trialing", "active"].includes(subscription.status)) {
          go("/trial");
          return;
        }
        setCheckingAccess(false);
      })
      .catch((error) => {
        notify({ type: "error", message: error instanceof Error ? error.message : "Could not verify subscription access." });
        setCheckingAccess(false);
      });
  }, [notify]);
  async function choose(dashboard: "reviews" | "proposals") {
    setSelected(dashboard);
    setSaving(true);
    try {
      const preference = await request<{ selectedDashboard: "reviews" | "proposals" }>("/preferences/dashboard", {
        method: "PUT",
        body: JSON.stringify({ dashboard }),
      });
      go(preference.selectedDashboard === "proposals" ? "/proposals/home" : "/reviews");
    } catch (error) {
      notify({ type: "error", message: error instanceof Error ? error.message : "Could not save your dashboard choice." });
    } finally { setSaving(false); }
  }
  return (
    <div className="min-h-screen bg-paper px-4 py-10 md:px-8 md:py-16">
      <div className="mx-auto max-w-5xl">
        <BrandMark />
        <div className="mx-auto mt-12 max-w-2xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full bg-sky px-3 py-1.5 text-xs font-bold text-ink"><Star size={14} /> A PollRoom for every conversation</div>
          <h1 className="mt-5 text-4xl font-bold tracking-tight md:text-5xl">Choose Your PollRoom Experience</h1>
          <p className="mt-3 text-lg text-muted">Select a dashboard to get started. You can switch at any time in Settings.</p>
          <p className="mt-3 text-sm text-muted">Your 30-day trial is free. After it ends, PollRoom Premium is ₹499 INR/month; payment details are requested only if you explicitly purchase.</p>
        </div>
        <div className="mt-10 grid gap-5 md:grid-cols-2">
          <DashboardChoiceCard
            title="Reviews Dashboard"
            description="Manage customer feedback, create review sessions, and analyze responses."
            icon={<Star size={25} />}
            features={["Manage feedback sessions", "Review responses and activity", "Create polls and questions", "Keep all existing review data"]}
            busy={saving || checkingAccess}
            selected={selected === "reviews"}
            action="Open Reviews Dashboard"
            onSelect={() => void choose("reviews")}
          />
          <DashboardChoiceCard
            title="Proposals Dashboard"
            description="View overall analytics, activity, and business information in your PollRoom workspace."
            icon={<LayoutDashboard size={25} />}
            features={["View proposal activity and responses", "Track engagement and analytics", "Manage your workspace", "Access existing proposal features"]}
            busy={saving || checkingAccess}
            selected={selected === "proposals"}
            action="Open Proposals Dashboard"
            onSelect={() => void choose("proposals")}
          />
        </div>
        <p className="mt-6 text-center text-xs text-muted">You can switch dashboards later in Settings. Your existing Reviews data stays in your workspace.</p>
      </div>
    </div>
  );
}

function DashboardChoiceCard({
  title, description, icon, features, action, onSelect, busy, selected,
}: {
  title: string; description: string; icon: ReactNode; features: string[]; action: string;
  onSelect: () => void; busy: boolean; selected: boolean;
}) {
  return (
    <article className={`rounded-[28px] border bg-white p-6 shadow-sm transition duration-200 hover:-translate-y-1 hover:shadow-xl md:p-8 ${selected ? "border-sky-strong ring-2 ring-sky/70" : "border-slate-200"}`}>
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-sky/70 text-ink">{icon}</span>
      <h2 className="mt-5 text-2xl font-bold">{title}</h2>
      <p className="mt-2 min-h-12 text-sm leading-6 text-muted">{description}</p>
      <ul className="mt-5 space-y-3">
        {features.map((feature) => <li key={feature} className="flex items-start gap-2 text-sm text-ink-soft"><Check size={16} className="mt-0.5 shrink-0 text-emerald-700" />{feature}</li>)}
      </ul>
      <button disabled={busy} onClick={onSelect} className="mt-7 flex w-full items-center justify-center gap-2 rounded-xl bg-ink px-4 py-3 text-sm font-bold text-white transition hover:bg-ink-soft disabled:opacity-60">
        {busy && selected ? <LoaderCircle size={16} className="animate-spin" /> : null}{action}<ArrowRight size={16} />
      </button>
    </article>
  );
}

function BrandMark() {
  return <button onClick={() => go("/")} className="flex items-center gap-2.5 font-bold text-ink" aria-label="PollRoom home">
    <span className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-ink text-sky"><MessageCircle size={20} /></span>
    <span className="text-xl">pollroom<span className="text-clay">.</span></span>
  </button>;
}

function ProposalShell({
  children, active = "dashboard", title, createAction = true,
}: {
  children: ReactNode; active?: string; title: string; createAction?: boolean;
}) {
  const [notifications, setNotifications] = useState<NotificationEntry[]>([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [navError, setNavError] = useState("");
  const unread = notifications.filter((item) => !item.readAt).length;
  const account = useMemo(() => {
    try { return JSON.parse(localStorage.getItem("pollroom.user") || "{}") as { name?: string; email?: string }; }
    catch { return {}; }
  }, []);
  useEffect(() => {
    request<{ notifications: NotificationEntry[] }>("/notifications")
      .then((data) => setNotifications(data.notifications))
      .catch((error) => setNavError(error instanceof Error ? error.message : "Could not load notifications."));
  }, []);
  async function switchToReviews() {
    setNavError("");
    try {
      await request("/preferences/dashboard", { method: "PUT", body: JSON.stringify({ dashboard: "reviews" }) });
      go("/reviews");
    } catch (error) {
      setNavError(error instanceof Error ? error.message : "Could not switch dashboards.");
    }
  }
  async function markNotificationRead(notification: NotificationEntry) {
    try {
      if (!notification.readAt) await request(`/notifications/${notification.id}/read`, { method: "PATCH" });
      setNotifications((items) => items.map((item) => item.id === notification.id ? { ...item, readAt: item.readAt || new Date().toISOString() } : item));
      setNotificationsOpen(false);
      if (notification.type === "proposal_received") go("/received");
      else if (notification.proposalId) go(`/proposals/${notification.proposalId}/analytics`);
      else if (notification.type.startsWith("trial_") || notification.type.startsWith("subscription_")) go("/trial");
      else go("/received");
    } catch (error) {
      setNavError(error instanceof Error ? error.message : "Could not update this notification.");
    }
  }
  const nav = [
    { key: "dashboard", label: "Dashboard", icon: <LayoutDashboard size={17} />, path: "/proposals/home" },
    { key: "mine", label: "My Proposals", icon: <FileText size={17} />, path: "/proposals" },
    { key: "received", label: "Received Proposals", icon: <Mail size={17} />, path: "/received" },
    { key: "create", label: "Create Proposal", icon: <Plus size={17} />, path: "/proposals/new" },
    { key: "templates", label: "Templates", icon: <Star size={17} />, path: "/proposals/templates" },
    { key: "analytics", label: "Analytics", icon: <BarChart3 size={17} />, path: "/proposals/analytics" },
    { key: "settings", label: "Settings", icon: <Settings size={17} />, path: "/settings" },
  ];
  return (
    <div className="min-h-screen bg-paper text-ink">
      <aside className="fixed inset-y-0 left-0 z-10 hidden w-[252px] flex-col border-r border-slate-200/80 bg-white px-4 py-6 lg:flex">
        <BrandMark />
        <div className="mt-9 mb-2 px-3 text-[10px] font-bold uppercase tracking-[.18em] text-muted">Proposals workspace</div>
        <nav className="space-y-1">
          {nav.map((item) => <button key={item.key} onClick={() => go(item.path)} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition ${active === item.key ? "bg-sky/70 text-ink" : "text-ink-soft hover:bg-sand"}`}>
            {item.icon}<span className="min-w-0 flex-1">{item.label}</span>{item.key === "received" && unread > 0 && <span className="rounded-full bg-clay px-2 py-0.5 text-[10px] text-white">{unread}</span>}
          </button>)}
        </nav>
        <div className="mt-auto rounded-2xl bg-sand p-4">
          <div className="flex items-center gap-2 text-sm font-semibold"><SparkleIcon /> Keep it personal</div>
          <p className="mt-2 text-xs leading-5 text-ink-soft">Make the invitation clear, thoughtful and easy to answer.</p>
          <button onClick={() => void switchToReviews()} className="mt-3 text-xs font-bold text-clay-dark hover:underline">Switch to Reviews <ArrowRight size={13} className="ml-1 inline" /></button>
        </div>
        <div className="mt-5 flex items-center gap-3 border-t border-slate-100 pt-4">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-sky text-xs font-bold">{(account.name || "A").split(/\s+/).slice(0, 2).map((part: string) => part[0]).join("").toUpperCase()}</span>
          <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{account.name || "Your account"}</span><span className="block truncate text-xs text-muted">{account.email || ""}</span></span>
          <button aria-label="Sign out" onClick={() => { localStorage.removeItem("pollroom.token"); localStorage.removeItem("pollroom.user"); go("/"); }} className="rounded-lg p-2 text-muted hover:bg-sand"><LogOut size={16} /></button>
        </div>
      </aside>
      <div className="lg:pl-[252px]">
        <header className="sticky top-0 z-[5] flex min-h-[68px] items-center justify-between gap-3 border-b border-slate-200/80 bg-paper/95 px-4 backdrop-blur md:px-8">
          <div className="flex min-w-0 items-center gap-2 text-sm text-muted"><span className="lg:hidden font-bold text-ink">pollroom.</span><span className="hidden lg:inline">Proposals</span><span>/</span><span className="truncate font-semibold text-ink">{title}</span></div>
          <div className="flex items-center gap-2">
            <details className="relative lg:hidden">
              <summary className="flex cursor-pointer list-none items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold">Menu <ChevronDown size={14} /></summary>
              <div className="absolute right-0 top-12 z-20 w-60 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
                {nav.map((item) => <button key={item.key} onClick={() => go(item.path)} className={`flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold ${active === item.key ? "bg-sky/60" : "hover:bg-paper"}`}>{item.icon}{item.label}</button>)}
                <button onClick={() => void switchToReviews()} className="mt-1 flex w-full items-center gap-2 rounded-lg border-t border-slate-100 px-3 py-2.5 text-left text-xs font-bold">Switch to Reviews</button>
              </div>
            </details>
            <div className="relative">
              <button onClick={() => setNotificationsOpen((open) => !open)} className="relative rounded-xl border border-slate-200 bg-white p-2.5 text-ink hover:bg-sky/40" aria-label="Notifications" aria-expanded={notificationsOpen}><MessageCircle size={17} />{unread > 0 && <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-clay px-1 text-[9px] font-bold text-white">{unread}</span>}</button>
              {notificationsOpen && <div className="absolute right-0 top-12 z-30 w-[min(90vw,360px)] rounded-2xl border border-slate-200 bg-white p-3 shadow-xl">
                <div className="flex items-center justify-between px-2 py-1"><span className="text-sm font-bold">Notifications</span><button onClick={() => setNotificationsOpen(false)} aria-label="Close notifications"><X size={15} /></button></div>
                {navError && <p role="alert" className="m-2 text-xs text-red-700">{navError}</p>}
                <div className="mt-2 max-h-80 space-y-1 overflow-auto">{notifications.length ? notifications.map((item) => <button key={item.id} onClick={() => void markNotificationRead(item)} className={`w-full rounded-xl p-3 text-left hover:bg-paper ${item.readAt ? "opacity-70" : "bg-sky/25"}`}><span className="block text-xs font-semibold">{item.message}</span><span className="mt-1 block text-[10px] text-muted">{new Date(item.createdAt).toLocaleString()}</span></button>) : <p className="p-3 text-xs text-muted">You're all caught up.</p>}</div>
              </div>}
            </div>
            {createAction && <button onClick={() => go("/proposals/new")} className="inline-flex items-center gap-2 rounded-xl bg-ink px-3.5 py-2.5 text-sm font-bold text-white hover:bg-ink-soft"><Plus size={16} /><span className="hidden sm:inline">New proposal</span><span className="sm:hidden">New</span></button>}
          </div>
        </header>
        {navError && !notificationsOpen && <div role="alert" className="mx-4 mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 md:mx-8">{navError}</div>}
        <main className="mx-auto max-w-[1320px] px-4 py-6 md:px-8 md:py-9">{children}</main>
      </div>
    </div>
  );
}

function SparkleIcon() {
  return <span aria-hidden="true" className="text-clay">✦</span>;
}

function TrialSetup({ notify }: { notify: Notify }) {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [trialUsed, setTrialUsed] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [dashboard, setDashboard] = useState<"reviews" | "proposals" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const [planResult, status, preferences] = await Promise.all([
      request<{ plans: Plan[]; configured: boolean }>("/subscription/plans"),
      request<{ subscription: Subscription | null; trialUsed: boolean }>("/subscription/status"),
      request<{ selectedDashboard: "reviews" | "proposals" | null }>("/preferences"),
    ]);
    setPlans(planResult.plans);
    setConfigured(planResult.configured);
    setSubscription(status.subscription);
    setTrialUsed(status.trialUsed);
    setDashboard(preferences.selectedDashboard);
    setError("");
    const token = localStorage.getItem("pollroom.token");
    const awaitingToken = sessionStorage.getItem(subscriptionAuthorizationKey);
    if (awaitingToken && awaitingToken !== token) sessionStorage.removeItem(subscriptionAuthorizationKey);
    if (status.subscription && ["trialing", "active"].includes(status.subscription.status)) {
      if (awaitingToken === token) sessionStorage.removeItem(subscriptionAuthorizationKey);
      go("/choose-dashboard");
    }
  }, []);

  useEffect(() => { void refresh().catch((err) => setError(err instanceof Error ? err.message : "Could not load subscription details.")); }, [refresh]);
  useEffect(() => {
    if (!["pending_authorization", "past_due"].includes(subscription?.status || "")) return;
    const timer = window.setInterval(() => {
      void request<{ subscription: Subscription | null }>("/subscription/status")
        .then((result) => {
          setSubscription(result.subscription);
          if (result.subscription && ["trialing", "active"].includes(result.subscription.status)) {
            sessionStorage.removeItem(subscriptionAuthorizationKey);
            go("/choose-dashboard");
          }
        })
        .catch((error) => setError(error instanceof Error ? error.message : "Could not refresh subscription status."));
    }, 5000);
    return () => window.clearInterval(timer);
  }, [subscription?.status, dashboard]);

  async function startFreeTrial(plan: Plan) {
    setBusy(true);
    setError("");
    try {
      const result = await request<{
        id: string;
        status: string;
        trialStartedAt: string;
        trialEndsAt: string;
      }>("/subscription/trial/start", {
        method: "POST",
        body: JSON.stringify({ planId: plan.id, acceptTerms: true }),
      });
      setSubscription({
        id: result.id,
        status: result.status,
        trialStartedAt: result.trialStartedAt,
        trialEndsAt: result.trialEndsAt,
        cancelAtPeriodEnd: false,
        planCode: plan.code,
        planName: plan.name,
        monthlyAmountMinor: plan.monthlyAmountMinor,
        currency: plan.currency,
      });
      setTrialUsed(true);
      sessionStorage.removeItem(subscriptionAuthorizationKey);
      go("/choose-dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the free trial.");
    } finally { setBusy(false); }
  }

  async function purchaseSubscription(plan: Plan) {
    if (!configured) {
      setError("Razorpay is not configured. Add the server credentials and webhook before purchasing.");
      return;
    }
    let checkoutWindow: Window | null = null;
    setBusy(true);
    setError("");
    try {
      checkoutWindow = window.open("about:blank", "_blank");
      const result = await request<{
        id: string;
        checkoutUrl: string;
        status: string;
        trialStartedAt: string | null;
        trialEndsAt: string | null;
      }>("/subscription/razorpay/start", {
        method: "POST",
        body: JSON.stringify({ planId: plan.id, acceptTerms: true }),
      });
      setSubscription({
        id: result.id,
        status: result.status,
        trialStartedAt: result.trialStartedAt,
        trialEndsAt: result.trialEndsAt,
        cancelAtPeriodEnd: false,
        planCode: plan.code,
        planName: plan.name,
        monthlyAmountMinor: plan.monthlyAmountMinor,
        currency: plan.currency,
        checkoutUrl: result.checkoutUrl,
      });
      if (result.checkoutUrl) {
        const token = localStorage.getItem("pollroom.token");
        if (token) sessionStorage.setItem(subscriptionAuthorizationKey, token);
        if (checkoutWindow) {
          checkoutWindow.location.replace(result.checkoutUrl);
          checkoutWindow.opener = null;
        }
      } else {
        checkoutWindow?.close();
        setError("Razorpay did not return a checkout link. Contact support before trying again.");
      }
      notify({ type: "success", message: "Complete the secure Razorpay payment form. Access starts after payment verification." });
    } catch (err) {
      checkoutWindow?.close();
      sessionStorage.removeItem(subscriptionAuthorizationKey);
      setError(err instanceof Error ? err.message : "Could not start the subscription purchase.");
    } finally { setBusy(false); }
  }

  async function cancelPendingAuthorization() {
    if (!window.confirm("Cancel this pending Razorpay authorization? The trial is not used until authorization succeeds.")) return;
    setBusy(true);
    setError("");
    try {
      sessionStorage.removeItem(subscriptionAuthorizationKey);
      await request("/subscription/cancel", {
        method: "POST",
        body: JSON.stringify({ cancelAtPeriodEnd: false }),
      });
      await refresh();
      notify({ type: "success", message: "Pending authorization cancelled. You can try again when ready." });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel the pending authorization.");
    } finally { setBusy(false); }
  }

  const premiumPlan = plans.find((plan) => plan.code === "combined");
  const active = subscription && ["trialing", "active"].includes(subscription.status);
  const pending = subscription?.status === "pending_authorization";
  const paymentFailed = subscription?.status === "past_due";
  const canChoosePlan = !trialUsed && (!subscription || ["cancelled", "expired"].includes(subscription.status));
  return (
    <div className="min-h-screen bg-paper px-4 py-10 md:px-8 md:py-14">
      <div className="mx-auto max-w-4xl">
        <div className="flex items-center justify-between"><BrandMark />{trialUsed && dashboard && <button onClick={() => go(dashboard === "proposals" ? "/proposals/home" : "/reviews")} className="text-sm font-semibold text-ink-soft hover:underline">Back to dashboard</button>}</div>
        {error && <div role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}

        {canChoosePlan && <section className="mt-10 overflow-hidden rounded-[30px] border border-slate-200 bg-white shadow-sm">
          <div className="bg-ink px-6 py-9 text-white md:px-10 md:py-12">
            <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold text-sky"><Clock3 size={14} /> 30 DAYS FREE TRIAL</span>
            <h1 className="mt-4 text-3xl font-bold md:text-4xl">Welcome to PollRoom!</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-white/80">₹0 for the first 30 days. After the free trial: ₹499 INR per month.</p>
          </div>
          <div className="grid gap-5 p-6 md:grid-cols-2 md:p-10">
            <article className="rounded-2xl border border-sky-strong/40 bg-sky/20 p-5 md:p-6">
              <span className="inline-flex rounded-full bg-white px-3 py-1 text-xs font-bold text-ink">30 days free</span>
              <h2 className="mt-4 text-xl font-bold">Free Trial</h2>
              <p className="mt-2 text-3xl font-bold">₹0 <span className="text-sm font-semibold text-muted">for 30 days</span></p>
              <ul className="mt-5 space-y-3 text-sm text-ink-soft">
                <li className="flex gap-2"><Check size={17} className="shrink-0 text-emerald-700" />No payment details required.</li>
                <li className="flex gap-2"><Check size={17} className="shrink-0 text-emerald-700" />Full access to PollRoom during the trial.</li>
                <li className="flex gap-2"><Check size={17} className="shrink-0 text-emerald-700" />No automatic charge when the trial ends.</li>
              </ul>
              <button disabled={busy || !premiumPlan} onClick={() => premiumPlan && void startFreeTrial(premiumPlan)} className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-ink px-5 py-3 text-sm font-bold text-white hover:bg-ink-soft disabled:cursor-not-allowed disabled:opacity-50">
                {busy && <LoaderCircle size={16} className="animate-spin" />}Start Free Trial
              </button>
            </article>
            <article id="subscription-details" className="rounded-2xl border border-slate-200 bg-white p-5 md:p-6">
              <span className="inline-flex rounded-full bg-sand px-3 py-1 text-xs font-bold text-clay-dark">Monthly plan</span>
              <h2 className="mt-4 text-xl font-bold">PollRoom Premium</h2>
              <p className="mt-2 text-3xl font-bold">₹499 <span className="text-sm font-semibold text-muted">INR / month</span></p>
              <ul className="mt-5 space-y-3 text-sm text-ink-soft">
                <li className="flex gap-2"><Check size={17} className="shrink-0 text-emerald-700" />Monthly subscription for full access.</li>
                <li className="flex gap-2"><Check size={17} className="shrink-0 text-emerald-700" />Reviews, proposals, questions and responses.</li>
                <li className="flex gap-2"><Check size={17} className="shrink-0 text-emerald-700" />Checkout is securely handled by Razorpay.</li>
              </ul>
              <button disabled={busy || !premiumPlan || !configured} onClick={() => premiumPlan && void purchaseSubscription(premiumPlan)} className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-clay px-5 py-3 text-sm font-bold text-white hover:bg-clay-dark disabled:cursor-not-allowed disabled:opacity-50">
                {busy && <LoaderCircle size={16} className="animate-spin" />}Subscribe Now
              </button>
              {!configured && <p className="mt-3 text-xs leading-5 text-amber-800">Razorpay test-mode credentials and a public webhook are required before payments can be accepted.</p>}
              <p className="mt-3 text-xs leading-5 text-muted">Payment details are collected only if you choose this plan. No payment is processed without your explicit confirmation.</p>
            </article>
          </div>
          {!premiumPlan && <p role="alert" className="px-6 pb-6 text-sm text-red-700 md:px-10">The PollRoom Premium plan is unavailable. Please contact support.</p>}
        </section>}

        {(trialUsed || (subscription && !["cancelled", "expired"].includes(subscription.status))) && !active && !pending && <section className="mt-10 rounded-[30px] border border-slate-200 bg-white p-6 shadow-sm md:p-10">
          <div className="inline-flex items-center gap-2 rounded-full bg-sand px-3 py-1.5 text-xs font-bold text-clay-dark"><Clock3 size={14} /> Subscription required</div>
          <h1 className="mt-4 text-3xl font-bold md:text-4xl">{paymentFailed ? "Your payment needs attention" : trialUsed ? "Your Free Trial Has Ended!" : "Activate PollRoom Premium"}</h1>
          <p className="mt-3 text-sm leading-6 text-muted">{paymentFailed ? "The latest payment was unsuccessful. Retry securely with Razorpay to restore access. Your existing PollRoom data remains saved." : trialUsed ? "Your existing data is safe. Purchase PollRoom Premium to restore access to your selected dashboard." : "Choose the monthly plan to activate PollRoom. Your account will be enabled only after Razorpay verifies payment."}</p>
          {!premiumPlan ? <p role="alert" className="mt-6 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">The PollRoom Premium plan is unavailable. Please contact support.</p> : <>
            <div className="mt-7 rounded-2xl border border-sky-strong/40 bg-sky/20 p-5">
              <div className="text-xs font-bold uppercase tracking-wider text-ink-soft">Subscription Plan</div>
              <h2 className="mt-2 text-xl font-bold">PollRoom Premium</h2>
              <p className="mt-2 text-3xl font-bold">₹499 <span className="text-base font-semibold">INR / Month</span></p>
              <ul className="mt-4 grid gap-2 text-sm text-ink-soft sm:grid-cols-2">
                <li>Monthly subscription</li><li>Full access to Reviews and Proposals</li>
                <li>All questions and response features</li><li>Analytics and dashboard access</li>
              </ul>
            </div>
            <div className="mt-5 rounded-2xl border border-slate-200 p-5">
              <h3 className="font-bold">Payment details</h3>
              <p className="mt-2 text-sm leading-6 text-muted">Amount: ₹499 INR · Billing frequency: Monthly. Select Purchase Subscription to open Razorpay’s secure payment details form. PollRoom never receives or stores your card, bank or UPI credentials.</p>
              {!configured && <p className="mt-3 text-sm text-amber-800">Razorpay test-mode credentials and a public webhook are required before payments can be accepted.</p>}
              <button disabled={busy || !configured} onClick={() => void purchaseSubscription(premiumPlan)} className="mt-5 inline-flex items-center justify-center gap-2 rounded-xl bg-clay px-5 py-3 text-sm font-bold text-white hover:bg-clay-dark disabled:cursor-not-allowed disabled:opacity-50">
                {busy && <LoaderCircle size={16} className="animate-spin" />}{paymentFailed ? "Retry Payment" : "Purchase Subscription"}
              </button>
              {subscription?.checkoutUrl && <a href={subscription.checkoutUrl} target="_blank" rel="noreferrer" className="ml-3 inline-flex rounded-xl border border-slate-200 px-5 py-3 text-sm font-bold hover:bg-paper">Open Razorpay checkout</a>}
            </div>
          </>}
        </section>}

        {pending && <section className="mt-10 rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h1 className="text-2xl font-bold">Complete your secure payment</h1>
          <p className="mt-2 text-sm leading-6">Razorpay is verifying your subscription. Access will resume only after the verified payment webhook confirms success.</p>
          {subscription.checkoutUrl && <a href={subscription.checkoutUrl} target="_blank" rel="noreferrer" className="mt-4 inline-flex rounded-xl bg-ink px-5 py-3 text-sm font-bold text-white">Continue to Razorpay</a>}
          <button onClick={() => void refresh().catch((err) => setError(err.message))} className="ml-3 mt-4 rounded-xl border border-amber-300 px-4 py-3 text-sm font-semibold">Refresh payment status</button>
          <button disabled={busy} onClick={() => void cancelPendingAuthorization()} className="ml-2 mt-4 rounded-xl border border-amber-300 px-4 py-3 text-sm font-semibold disabled:opacity-50">Cancel</button>
        </section>}
      </div>
    </div>
  );
}

function formatMoney(minor: number, currency: string) {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency.trim().toUpperCase() }).format(minor / 100);
  } catch {
    return `${currency.trim().toUpperCase()} ${(minor / 100).toFixed(2)}`;
  }
}

function ProposalSettings({ notify }: { notify: Notify }) {
  const [dashboard, setDashboard] = useState<"reviews" | "proposals">("proposals");
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    Promise.all([
      request<{ selectedDashboard: "reviews" | "proposals" }>("/preferences"),
      request<{ subscription: Subscription | null }>("/subscription/status"),
    ]).then(([preferences, status]) => {
      setDashboard(preferences.selectedDashboard);
      setSubscription(status.subscription);
    }).catch((err) => setError(err instanceof Error ? err.message : "Could not load settings."));
  }, []);
  async function switchDashboard(next: "reviews" | "proposals") {
    setBusy(true);
    setError("");
    try {
      await request("/preferences/dashboard", { method: "PUT", body: JSON.stringify({ dashboard: next }) });
      setDashboard(next);
      go(next === "proposals" ? "/proposals/home" : "/reviews");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not switch dashboards.");
    } finally { setBusy(false); }
  }
  async function cancelSubscription() {
    if (!window.confirm("Cancel the subscription at the end of the current billing period?")) return;
    setBusy(true);
    try {
      await request("/subscription/cancel", { method: "POST", body: JSON.stringify({ cancelAtPeriodEnd: true }) });
      const status = await request<{ subscription: Subscription | null }>("/subscription/status");
      setSubscription(status.subscription);
      notify({ type: "success", message: "Cancellation was requested from Razorpay." });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel the subscription.");
    } finally { setBusy(false); }
  }
  return <ProposalShell active="settings" title="Settings" createAction={false}>
    <div className="mx-auto max-w-3xl space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <h1 className="text-2xl font-bold">Dashboard preference</h1><p className="mt-2 text-sm leading-6 text-muted">Switch between Reviews and the Proposals without moving or deleting your existing data.</p>
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {(["reviews", "proposals"] as const).map((item) => <button key={item} disabled={busy || dashboard === item} onClick={() => void switchDashboard(item)} className={`rounded-xl border p-4 text-left capitalize transition ${dashboard === item ? "border-sky-strong bg-sky/40 font-bold" : "border-slate-200 hover:bg-paper"}`}>{item === "reviews" ? "Reviews dashboard" : "Proposals dashboard"}{dashboard === item && <span className="ml-2 text-xs text-emerald-700">Current</span>}</button>)}
        </div>
      </section>
      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <h2 className="text-xl font-bold">Subscription</h2>
        {subscription ? <><p className="mt-2 text-sm text-muted">{subscription.planName} · {subscription.status === "trialing" ? "Free trial active" : subscription.status.replaceAll("_", " ")} · {formatMoney(subscription.monthlyAmountMinor, subscription.currency)} / month{subscription.currentPeriodEnd ? ` · Next billing ${new Date(subscription.currentPeriodEnd).toLocaleDateString()}` : ""}</p>
          {subscription.status === "trialing" && !subscription.providerSubscriptionId && <p className="mt-2 text-sm text-muted">No payment method is set up yet. You can choose to continue with Razorpay when the free trial ends.</p>}
          {subscription.cancelAtPeriodEnd && <p className="mt-3 text-sm text-amber-800">Cancellation is scheduled at the end of this billing period.</p>}
          {subscription.providerSubscriptionId && ["trialing", "active", "past_due"].includes(subscription.status) && !subscription.cancelAtPeriodEnd && <button disabled={busy} onClick={() => void cancelSubscription()} className="mt-4 rounded-xl border border-red-200 px-4 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">Cancel subscription</button>}
        </> : <><p className="mt-2 text-sm text-muted">No subscription is active.</p><button onClick={() => go("/trial")} className="mt-3 rounded-xl bg-ink px-4 py-2.5 text-sm font-semibold text-white">View plans</button></>}
      </section>
      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
    </div>
  </ProposalShell>;
}

function ProposalsDashboard({ notify, view }: { notify: Notify; view: "dashboard" | "mine" }) {
  const [mine, setMine] = useState<ProposalRecord[] | null>(null);
  const [received, setReceived] = useState<ProposalRecord[] | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(() => Promise.all([
    request<{ proposals: ProposalRecord[] }>("/proposals"),
    request<{ proposals: ProposalRecord[] }>("/proposals/received"),
  ]).then(([mineResult, receivedResult]) => {
    setMine(mineResult.proposals);
    setReceived(receivedResult.proposals);
    setError("");
  }), []);
  useEffect(() => { void refresh().catch((err) => setError(err instanceof Error ? err.message : "Could not load proposals.")); }, [refresh]);
  async function deleteProposal(proposal: ProposalRecord) {
    if (!window.confirm(`Delete "${proposal.title}" and its responses? This cannot be undone.`)) return;
    try {
      await request(`/proposals/${proposal.id}`, { method: "DELETE" });
      await refresh();
      notify({ type: "success", message: "Proposal deleted." });
    } catch (err) {
      notify({ type: "error", message: err instanceof Error ? err.message : "Could not delete the proposal." });
    }
  }
  const published = mine?.filter((item) => item.status === "published") || [];
  const totalInvited = mine?.reduce((sum, item) => sum + item.recipientCount, 0) || 0;
  const totalResponses = mine?.reduce((sum, item) => sum + item.responseCount, 0) || 0;
  const accepted = mine?.reduce((sum, item) => sum + item.accepted, 0) || 0;
  const rejected = mine?.reduce((sum, item) => sum + item.rejected, 0) || 0;
  const pending = Math.max(0, totalInvited - totalResponses);

  return <ProposalShell active={view} title={view === "mine" ? "My Proposals" : "Dashboard"}>
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div><div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[.17em] text-clay"><Send size={14} /> Make the next move</div><h1 className="text-3xl font-bold tracking-tight md:text-[38px]">{view === "mine" ? "Your proposals" : "Proposals overview"}</h1><p className="mt-2 text-sm text-muted">Create thoughtful invitations and keep every response in one place.</p></div>
      <button onClick={() => go("/proposals/new")} className="inline-flex items-center gap-2 rounded-xl bg-ink px-4 py-3 text-sm font-bold text-white hover:bg-ink-soft"><Plus size={17} /> Create proposal</button>
    </div>
    {error && <div role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}<button onClick={() => void refresh()} className="ml-3 font-bold underline">Retry</button></div>}
    <div className="mb-6 flex flex-wrap gap-2">
      <button onClick={() => go("/proposals/home")} className={`rounded-lg px-3 py-2 text-xs font-semibold ${view === "dashboard" ? "bg-ink text-white" : "bg-white text-ink-soft"}`}>Dashboard</button>
      <button onClick={() => go("/proposals")} className={`rounded-lg px-3 py-2 text-xs font-semibold ${view === "mine" ? "bg-ink text-white" : "bg-white text-ink-soft"}`}>My Proposals</button>
      <button onClick={() => go("/received")} className="rounded-lg bg-white px-3 py-2 text-xs font-semibold text-ink-soft">Received Proposals</button>
    </div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <SummaryCard label="Total proposals" value={mine?.length ?? "—"} icon={<FileText size={18} />} tint="bg-sky/60" />
      <SummaryCard label="Sent proposals" value={published.length} icon={<Send size={18} />} tint="bg-violet-100" />
      <SummaryCard label="Received proposals" value={received?.length ?? "—"} icon={<Mail size={18} />} tint="bg-amber-100" />
      <SummaryCard label="Accepted" value={accepted} icon={<Check size={18} />} tint="bg-emerald-100" />
      <SummaryCard label="Pending responses" value={pending} icon={<Clock3 size={18} />} tint="bg-sky/50" />
      <SummaryCard label="Rejected" value={rejected} icon={<X size={18} />} tint="bg-rose-100" />
    </div>
    <div className="mt-6 grid gap-5 xl:grid-cols-[1.4fr_.8fr]">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 md:p-6">
        <div className="mb-4 flex items-center justify-between"><div><h2 className="text-lg font-bold">Recent proposals</h2><p className="mt-1 text-xs text-muted">Drafts and published proposals you've created.</p></div><button onClick={() => go("/proposals")} className="text-xs font-bold text-clay-dark hover:underline">View all</button></div>
        {!mine ? <LoadingLine /> : mine.length ? <div className="divide-y divide-slate-100">{mine.slice(0, 6).map((item) => <ProposalListRow key={item.id} proposal={item} onDelete={() => void deleteProposal(item)} />)}</div> : <EmptyState title="Your first proposal starts here" body="Choose a category, add your questions and send a personal invite." action="Create proposal" onAction={() => go("/proposals/new")} />}
      </section>
      <section className="rounded-2xl border border-slate-200 bg-white p-5 md:p-6">
        <div className="mb-4 flex items-center justify-between"><div><h2 className="text-lg font-bold">Recently received</h2><p className="mt-1 text-xs text-muted">Invitations sent to you.</p></div><button onClick={() => go("/received")} className="text-xs font-bold text-clay-dark hover:underline">View all</button></div>
        {!received ? <LoadingLine /> : received.length ? <div className="space-y-2">{received.slice(0, 5).map((item) => <button key={item.id} onClick={() => go("/received")} className="flex w-full items-center gap-3 rounded-xl border border-slate-100 p-3 text-left hover:bg-paper"><span className="flex h-9 w-9 items-center justify-center rounded-lg bg-sand">{iconByCategory[item.categoryCode] || <FileText size={18} />}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{item.title}</span><span className="block text-xs text-muted">From {item.creatorName}</span></span><ArrowRight size={15} /></button>)}</div> : <EmptyState title="No received proposals" body="When someone invites you, it will appear here." />}
      </section>
    </div>
    <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-5 md:p-6">
      <h2 className="text-lg font-bold">Response activity</h2>
      <p className="mt-1 text-xs text-muted">{totalResponses} response{totalResponses === 1 ? "" : "s"} received across {mine?.length || 0} proposal{mine?.length === 1 ? "" : "s"} · {totalInvited} recipients invited.</p>
      <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-sky-strong transition-all" style={{ width: `${totalInvited ? Math.min(100, Math.round(totalResponses / totalInvited * 100)) : 0}%` }} /></div>
    </section>
  </ProposalShell>;
}

function SummaryCard({ label, value, icon, tint }: { label: string; value: ReactNode; icon: ReactNode; tint: string }) {
  return <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:p-5"><div className="flex items-center justify-between"><span className="text-xs font-semibold text-muted">{label}</span><span className={`flex h-9 w-9 items-center justify-center rounded-xl ${tint}`}>{icon}</span></div><div className="mt-3 text-2xl font-bold">{value}</div></article>;
}

function ProposalListRow({ proposal, onDelete }: { proposal: ProposalRecord; onDelete: () => void }) {
  const open = () => go(proposal.status === "draft" ? `/proposals/${proposal.id}` : `/proposals/${proposal.id}/analytics`);
  return <article className="flex items-center gap-3 py-3">
    <button onClick={open} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky/50" aria-label={`Open ${proposal.title}`}>
      {iconByCategory[proposal.categoryCode] || <FileText size={18} />}
    </button>
    <button onClick={open} className="min-w-0 flex-1 text-left">
      <span className="block truncate text-sm font-semibold">{proposal.title}</span>
      <span className="mt-1 block text-xs text-muted">{proposal.status === "draft" ? "Draft" : `${proposal.responseCount} responses`} · {new Date(proposal.createdAt).toLocaleDateString()}</span>
    </button>
    <button onClick={open} className="rounded-lg p-2 text-muted hover:bg-paper" aria-label="Open proposal"><ArrowRight size={15} /></button>
    <button onClick={onDelete} className="rounded-lg p-2 text-muted hover:bg-red-50 hover:text-red-700" aria-label={`Delete ${proposal.title}`}><X size={15} /></button>
  </article>;
}

function LoadingLine() {
  return <div className="space-y-3 py-3" aria-label="Loading"><div className="h-10 animate-pulse rounded-lg bg-sand" /><div className="h-10 animate-pulse rounded-lg bg-sand" /></div>;
}

function EmptyState({ title, body, action, onAction }: { title: string; body: string; action?: string; onAction?: () => void }) {
  return <div className="rounded-xl border border-dashed border-slate-300 bg-paper p-6 text-center"><span className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-sky/60 text-ink"><FileText size={18} /></span><h3 className="mt-3 text-sm font-bold">{title}</h3><p className="mt-1 text-xs leading-5 text-muted">{body}</p>{action && onAction && <button onClick={onAction} className="mt-3 rounded-lg bg-ink px-3 py-2 text-xs font-bold text-white">{action}</button>}</div>;
}

function ReceivedProposals({ notify }: { notify: Notify }) {
  const [proposals, setProposals] = useState<ProposalRecord[] | null>(null);
  const [error, setError] = useState("");
  const [openingId, setOpeningId] = useState("");
  useEffect(() => {
    request<{ proposals: ProposalRecord[] }>("/proposals/received")
      .then((result) => setProposals(result.proposals))
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load received proposals."));
  }, []);
  return <ProposalShell active="received" title="Received Proposals">
    <div className="mb-6"><div className="mb-2 text-xs font-bold uppercase tracking-[.17em] text-clay">Your invitations</div><h1 className="text-3xl font-bold">Received Proposals</h1><p className="mt-2 text-sm text-muted">Review invitations and send your response.</p></div>
    <div className="mb-5 flex flex-wrap gap-5 border-b border-slate-200">
      <button onClick={() => go("/proposals")} className="border-b-2 border-transparent px-1 pb-3 text-sm font-semibold text-muted hover:text-ink">My Proposals</button>
      <button aria-current="page" className="border-b-2 border-clay px-1 pb-3 text-sm font-semibold text-ink">Received</button>
    </div>
    {error && <div role="alert" className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-800">{error}</div>}
    <section className="rounded-2xl border border-slate-200 bg-white p-5 md:p-7">
      {!proposals ? <LoadingLine /> : proposals.length ? <div className="divide-y divide-slate-100">{proposals.map((proposal) => <article key={proposal.id} className="flex flex-wrap items-center gap-4 py-4">
        <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-sky/55">{iconByCategory[proposal.categoryCode] || <FileText size={20} />}</span>
        <div className="min-w-0 flex-1"><h2 className="truncate font-bold">{proposal.title}</h2><p className="mt-1 text-xs text-muted">{proposal.categoryName} · From {proposal.creatorName} · Received {new Date(proposal.createdAt).toLocaleDateString()}</p></div>
        {proposal.responseDecision ? <span className="rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-bold capitalize text-emerald-800">{proposal.responseDecision}</span> : <span className="rounded-full bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800">Needs response</span>}
          <button disabled={openingId === proposal.id} onClick={async () => {
            setOpeningId(proposal.id);
            try {
              const result = await request<{ url: string }>(`/proposals/${proposal.id}/invitation-link`, { method: "POST" });
              go(new URL(result.url).pathname);
            } catch (err) {
              notify({ type: "error", message: err instanceof Error ? err.message : "Could not open this invitation." });
            } finally { setOpeningId(""); }
          }} className="rounded-xl bg-ink px-4 py-2.5 text-xs font-bold text-white disabled:opacity-60">{openingId === proposal.id ? "Opening…" : proposal.responseDecision ? "View response" : "Respond"}</button>
      </article>)}</div> : <EmptyState title="Nothing here yet" body="When a workspace member invites you to a proposal, it will show up here." />}
    </section>
    <p className="mt-4 text-xs leading-5 text-muted">Email invitations are not sent automatically yet; invite links are generated for the proposal creator to copy and share.</p>
  </ProposalShell>;
}

function TemplateGallery() {
  const categories: Category[] = [
    { code: "love", name: "Love" }, { code: "date", name: "Date" }, { code: "business", name: "Business" },
    { code: "friendship", name: "Friendship" }, { code: "partnership", name: "Partnership" },
    { code: "event", name: "Event / Meetup" }, { code: "team", name: "Team" }, { code: "custom", name: "Custom" },
  ];
  return <ProposalShell active="templates" title="Templates">
    <div className="mb-7"><div className="mb-2 text-xs font-bold uppercase tracking-[.17em] text-clay">Start with an idea</div><h1 className="text-3xl font-bold">Proposal templates</h1><p className="mt-2 text-sm text-muted">Choose a category to start with an editable title, description and sample question.</p></div>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{categories.map((category) => <button key={category.code} onClick={() => go(`/proposals/new/${category.code}`)} className="rounded-2xl border border-slate-200 bg-white p-5 text-left transition hover:-translate-y-0.5 hover:border-sky-strong hover:shadow-md"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky/60">{iconByCategory[category.code]}</span><h2 className="mt-4 font-bold">{category.name}</h2><p className="mt-1 text-xs leading-5 text-muted">{templates[category.code].description || "Create a proposal in your own words."}</p><span className="mt-4 inline-flex items-center gap-1 text-xs font-bold text-clay-dark">Use template <ArrowRight size={13} /></span></button>)}</div>
  </ProposalShell>;
}

function ProposalEditor({ proposalId, templateCode, notify }: { proposalId?: string; templateCode?: string; notify: Notify }) {
  const [step, setStep] = useState(0);
  const [categories, setCategories] = useState<Category[]>([]);
  const [members, setMembers] = useState<ProposalRecipient[]>([]);
  const [categoryCode, setCategoryCode] = useState("custom");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [visibility, setVisibility] = useState<"public" | "workspace" | "invite_only">("public");
  const [allowResponseEditing, setAllowResponseEditing] = useState(false);
  const [questions, setQuestions] = useState<ProposalQuestion[]>([]);
  const [recipients, setRecipients] = useState<ProposalRecipient[]>([]);
  const [manualEmail, setManualEmail] = useState("");
  const [manualName, setManualName] = useState("");
  const [coverImage, setCoverImage] = useState<File | null>(null);
  const [existingCover, setExistingCover] = useState(false);
  const [coverPreview, setCoverPreview] = useState("");
  const [stepError, setStepError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [savedId, setSavedId] = useState(proposalId);
  const [published, setPublished] = useState<{ shareUrl: string | null; inviteLinks: ProposalRecipient[] } | null>(null);
  const [qrData, setQrData] = useState("");

  useEffect(() => {
    let active = true;
    Promise.all([
      request<{ categories: Category[] }>("/proposal-categories"),
      request<{ recipients: ProposalRecipient[] }>("/proposal-recipients"),
    ]).then(([categoryResult, memberResult]) => {
      if (!active) return;
      setCategories(categoryResult.categories);
      setMembers(memberResult.recipients);
    }).catch((err) => setError(err instanceof Error ? err.message : "Could not load proposal setup."));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (proposalId && proposalId !== "new") {
      request<{ proposal: ProposalDetails }>(`/proposals/${proposalId}`).then(({ proposal }) => {
        setCategoryCode(proposal.categoryCode);
        setTitle(proposal.title);
        setDescription(proposal.description);
        setExpiresAt(proposal.expiresAt ? new Date(proposal.expiresAt).toISOString().slice(0, 16) : "");
        setVisibility(proposal.visibility);
        setAllowResponseEditing(proposal.allowResponseEditing);
        setQuestions(proposal.questions.map((question) => ({ ...question, id: question.id, required: question.required })));
        setRecipients(proposal.recipients);
        setExistingCover(proposal.hasCoverImage);
      }).catch((err) => setError(err instanceof Error ? err.message : "Could not load this proposal."));
      return;
    }
    if (templateCode && templates[templateCode]) {
      const template = templates[templateCode];
      setCategoryCode(templateCode);
      setTitle(template.title);
      setDescription(template.description);
      setQuestions([{ id: crypto.randomUUID(), type: "short_answer", title: template.question, options: [], required: false }]);
    }
  }, [proposalId, templateCode]);

  useEffect(() => {
    let active = true;
    let objectUrl = "";
    if (coverImage) {
      objectUrl = URL.createObjectURL(coverImage);
      setCoverPreview(objectUrl);
    } else if (existingCover && savedId) {
      const token = localStorage.getItem("pollroom.token");
      void fetch(`/api/proposals/${savedId}/cover`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
        .then(async (response) => {
          if (!response.ok) throw new Error("Could not load the saved cover image.");
          const nextUrl = URL.createObjectURL(await response.blob());
          if (active) {
            objectUrl = nextUrl;
            setCoverPreview(nextUrl);
          } else URL.revokeObjectURL(nextUrl);
        })
        .catch((err) => { if (active) setError(err instanceof Error ? err.message : "Could not load the saved cover image."); });
    } else {
      setCoverPreview("");
    }
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [coverImage, existingCover, savedId]);

  function addQuestion() {
    setQuestions((items) => [...items, {
      id: crypto.randomUUID(), type: "short_answer", title: "", options: [], required: false,
    }]);
  }
  function updateQuestion(id: string | undefined, update: Partial<ProposalQuestion>) {
    setQuestions((items) => items.map((item) => item.id === id ? { ...item, ...update } : item));
  }
  function moveQuestion(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= questions.length) return;
    setQuestions((items) => {
      const next = [...items];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }
  function addRecipient(recipient: ProposalRecipient) {
    if (recipients.some((item) => item.email.toLowerCase() === recipient.email.toLowerCase())) return;
    setRecipients((items) => [...items, recipient]);
  }
  function addManualRecipient(event: FormEvent) {
    event.preventDefault();
    const email = manualEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setStepError("Enter a valid recipient email.");
      return;
    }
    addRecipient({ email, name: manualName.trim() });
    setManualEmail("");
    setManualName("");
    setStepError("");
  }

  function validateStep(current: number) {
    if (current === 0 && !categoryCode) return "Choose a proposal category.";
    if (current === 1 && !title.trim()) return "Add a title for your proposal.";
    if (current === 1 && title.length > 160) return "Titles can be up to 160 characters.";
    if (current === 2) {
      for (const [index, question] of questions.entries()) {
        if (!question.title.trim()) return `Add a title to question ${index + 1} or remove it.`;
        if (["single_choice", "multiple_choice"].includes(question.type) &&
            (question.options.length < 2 || question.options.some((option) => !option.trim()))) {
          return `Question ${index + 1} needs at least two non-empty answer options.`;
        }
      }
    }
    if (current === 4 && visibility === "invite_only" && !recipients.length) return "Add at least one recipient for an invite-only proposal.";
    return "";
  }
  function nextStep() {
    const message = validateStep(step);
    if (message) { setStepError(message); return; }
    setStepError("");
    setStep(Math.min(4, step + 1));
  }
  function previousStep() {
    setStepError("");
    setStep(Math.max(0, step - 1));
  }

  function payload() {
    return {
      categoryCode, title: title.trim(), description, expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      visibility, allowResponseEditing, questions: questions.map(({ id: _id, ...question }) => question), recipients,
    };
  }
  async function saveDraft() {
    const form = new FormData();
    form.append("payload", JSON.stringify(payload()));
    if (coverImage) form.append("coverImage", coverImage);
    const response = savedId
      ? await request<{ id: string }>(`/proposals/${savedId}`, { method: "PUT", body: form })
      : await request<{ id: string }>("/proposals", { method: "POST", body: form });
    setSavedId(response.id);
    return response.id;
  }
  async function saveOnly() {
    setBusy(true);
    setError("");
    try {
      const id = await saveDraft();
      notify({ type: "success", message: "Draft saved." });
      go("/proposals");
      return id;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your draft.");
      return null;
    } finally { setBusy(false); }
  }
  async function publish() {
    const message = validateStep(1) || validateStep(2) || validateStep(4);
    if (message) { setError(message); return; }
    setBusy(true);
    setError("");
    try {
      const id = await saveDraft();
      const links = await request<{ shareUrl: string | null; inviteLinks: ProposalRecipient[] }>(`/proposals/${id}/publish`, { method: "POST" });
      setPublished(links);
      const qrTarget = links.shareUrl || links.inviteLinks[0]?.url;
      if (qrTarget) setQrData(await QRCode.toDataURL(qrTarget, { margin: 1, width: 220 }));
      notify({ type: "success", message: "Your proposal is published." });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not publish the proposal.");
    } finally { setBusy(false); }
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify({ type: "success", message: "Link copied to clipboard." });
    } catch {
      setError("Could not copy the link. Select and copy it manually.");
    }
  }
  function sendEmail(email: string, url: string) {
    const subject = encodeURIComponent(title || "A PollRoom proposal");
    const body = encodeURIComponent(`Hi${recipients.find((recipient) => recipient.email === email)?.name ? ` ${recipients.find((recipient) => recipient.email === email)?.name}` : ""},\n\n${description}\n\nRespond here: ${url}`);
    window.location.href = `mailto:${encodeURIComponent(email)}?subject=${subject}&body=${body}`;
  }

  const selectedCategory = categories.find((category) => category.code === categoryCode)?.name || categoryCode;
  if (published) {
    return <ProposalShell active="create" title="Proposal published" createAction={false}>
      <div className="mx-auto max-w-3xl rounded-[28px] border border-slate-200 bg-white p-6 text-center shadow-sm md:p-10">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-800"><Check size={26} /></span>
        <h1 className="mt-4 text-3xl font-bold">Your proposal is ready to share</h1>
        <p className="mt-2 text-sm text-muted">Share the links below. Recipients can answer without creating a PollRoom account.</p>
        {published.shareUrl && <div className="mt-7 rounded-2xl bg-paper p-4 text-left"><div className="text-xs font-bold uppercase tracking-wider text-muted">Shareable link</div><div className="mt-2 flex flex-wrap gap-2"><input readOnly value={published.shareUrl} className={`${inputClass} mt-0 min-w-[220px] flex-1`} /><button onClick={() => void copy(published.shareUrl!)} className="rounded-xl bg-ink px-4 py-2 text-sm font-bold text-white"><Copy size={15} className="mr-1 inline" />Copy</button><button onClick={() => window.open(`mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(published.shareUrl!)}`, "_self")} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold"><Mail size={15} className="mr-1 inline" />Email</button></div></div>}
        {!!published.inviteLinks.length && <div className="mt-5 space-y-2 text-left"><h2 className="font-bold">Recipient links</h2>{published.inviteLinks.map((invite) => <div key={invite.email} className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-100 p-3"><span className="min-w-[150px] flex-1 text-sm font-semibold">{invite.name || invite.email}<span className="ml-1 text-xs font-normal text-muted">{invite.name ? invite.email : ""}</span></span><button onClick={() => void copy(invite.url!)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold"><Copy size={13} className="mr-1 inline" />Copy link</button><button onClick={() => sendEmail(invite.email!, invite.url!)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold"><Mail size={13} className="mr-1 inline" />Open email</button></div>)}</div>}
        {qrData && <div className="mt-7 inline-block rounded-2xl border border-slate-200 p-3"><img src={qrData} alt="QR code for the proposal link" className="h-44 w-44" /><p className="mt-1 text-xs text-muted">Scan to open the invitation</p></div>}
        <div className="mt-7 flex flex-wrap justify-center gap-2"><button onClick={() => go("/proposals")} className="rounded-xl bg-ink px-4 py-2.5 text-sm font-bold text-white">Go to proposals</button>{savedId && <button onClick={() => go(`/proposals/${savedId}/analytics`)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold">View responses</button>}</div>
      </div>
    </ProposalShell>;
  }

  const steps = ["Category", "Details", "Questions", "Preview", "Send"];
  return <ProposalShell active="create" title="Create Proposal" createAction={false}>
    <div className="mb-6 flex items-end justify-between gap-3"><div><div className="mb-2 text-xs font-bold uppercase tracking-[.17em] text-clay">Proposal builder</div><h1 className="text-3xl font-bold">{proposalId && proposalId !== "new" ? "Edit draft" : "Create a proposal"}</h1><p className="mt-2 text-sm text-muted">Build the invitation, preview it and choose how to share.</p></div><button onClick={() => go("/proposals")} className="inline-flex items-center gap-2 text-sm font-semibold text-ink-soft hover:underline"><ArrowLeft size={15} />Cancel</button></div>
    <div className="mb-6 grid grid-cols-5 gap-2">{steps.map((label, index) => <button key={label} onClick={() => index < step && setStep(index)} className={`rounded-lg px-1 py-2 text-center text-[10px] font-bold sm:text-xs ${step === index ? "bg-ink text-white" : index < step ? "bg-sky/70 text-ink" : "bg-white text-muted"}`}><span className="mr-1 hidden sm:inline">{index + 1}.</span>{label}</button>)}</div>
    {error && <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
    <section className="rounded-2xl border border-slate-200 bg-white p-5 md:p-8">
      {step === 0 && <div><h2 className="text-xl font-bold">Choose a proposal category</h2><p className="mt-1 text-sm text-muted">Pick the closest fit. Custom lets you shape the invitation yourself.</p><div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{(categories.length ? categories : Object.keys(templates).map((code) => ({ code, name: code }))).map((category) => <button key={category.code} onClick={() => {
        setCategoryCode(category.code);
        if (!title && templates[category.code]) { setTitle(templates[category.code].title); setDescription(templates[category.code].description); }
      }} className={`rounded-xl border p-4 text-left transition hover:border-sky-strong ${categoryCode === category.code ? "border-sky-strong bg-sky/45 ring-1 ring-sky-strong" : "border-slate-200"}`}><span className="flex h-10 w-10 items-center justify-center rounded-lg bg-white">{iconByCategory[category.code]}</span><span className="mt-3 block font-bold">{category.name}</span><span className="mt-1 block text-xs text-muted">{category.code === "custom" ? "Make your own" : `${category.name} proposal`}</span></button>)}</div></div>}
      {step === 1 && <div className="grid gap-5 lg:grid-cols-[1.2fr_.8fr]">
        <div className="space-y-4"><div><label className="text-sm font-bold">Proposal title</label><input maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Give your proposal a clear, personal title" className={inputClass} /><div className="mt-1 text-right text-[10px] text-muted">{title.length}/160</div></div>
          <div><label className="text-sm font-bold">Description</label><textarea maxLength={10000} rows={7} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Explain your proposal in your own words." className={inputClass} /></div>
          <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-bold">Expiry date (optional)<input type="datetime-local" value={expiresAt} onChange={(event) => setExpiresAt(event.target.value)} className={inputClass} /></label><label className="text-sm font-bold">Visibility<select value={visibility} onChange={(event) => setVisibility(event.target.value as typeof visibility)} className={inputClass}><option value="public">Anyone with the link</option><option value="workspace">Workspace members</option><option value="invite_only">Invited recipients only</option></select></label></div>
          <label className="flex items-start gap-3 rounded-xl bg-paper p-3 text-sm"><input type="checkbox" checked={allowResponseEditing} onChange={(event) => setAllowResponseEditing(event.target.checked)} className="mt-1 accent-[#172d4b]" /><span><b>Allow recipients to edit responses</b><span className="mt-1 block text-xs leading-5 text-muted">If unchecked, each email address can submit once.</span></span></label>
        </div>
        <div><label className="text-sm font-bold">Cover image <span className="font-normal text-muted">(optional)</span></label><div className="mt-1.5 rounded-2xl border border-dashed border-slate-300 bg-paper p-4">
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
            const file = event.currentTarget.files?.[0] || null;
            if (file && file.size > 5 * 1024 * 1024) { setStepError("Cover images must be 5 MB or smaller."); return; }
            setCoverImage(file); setExistingCover(false); setStepError("");
          }} className="block w-full text-xs" />
          {coverImage && <div className="mt-3 text-xs text-emerald-800">{coverImage.name} selected</div>}
          {!coverImage && existingCover && <div className="mt-3 text-xs text-muted">Current cover image will be kept.</div>}
          {coverPreview && <img src={coverPreview} alt="Selected proposal cover preview" className="mt-3 max-h-40 w-full rounded-xl object-cover" />}
          <p className="mt-2 text-xs leading-5 text-muted">PNG, JPEG or WebP, up to 5 MB. Files are signature-checked on upload.</p>
        </div>
          <div className="mt-5"><h3 className="text-sm font-bold">Select recipients</h3><p className="mt-1 text-xs leading-5 text-muted">Choose workspace members or enter an email to create a private invite link.</p>
            <div className="mt-3 max-h-44 space-y-2 overflow-auto rounded-xl border border-slate-100 p-3">{members.length ? members.map((member) => <label key={member.email} className="flex cursor-pointer items-center gap-2 text-xs"><input type="checkbox" checked={recipients.some((item) => item.email.toLowerCase() === member.email.toLowerCase())} onChange={(event) => event.target.checked ? addRecipient(member) : setRecipients((items) => items.filter((item) => item.email.toLowerCase() !== member.email.toLowerCase()))} className="accent-[#172d4b]" /><span className="min-w-0 flex-1 truncate font-semibold">{member.name}</span><span className="truncate text-muted">{member.email}</span></label>) : <p className="text-xs text-muted">No other workspace members.</p>}</div>
            <form onSubmit={addManualRecipient} className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]"><input value={manualName} onChange={(event) => setManualName(event.target.value)} placeholder="Recipient name" className={`${inputClass} mt-0`} /><input type="email" value={manualEmail} onChange={(event) => setManualEmail(event.target.value)} placeholder="recipient@example.com" className={`${inputClass} mt-0`} /><button type="submit" className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold">Add</button></form>
            <div className="mt-2 flex flex-wrap gap-1">{recipients.map((recipient) => <span key={recipient.email} className="inline-flex items-center gap-1 rounded-full bg-sky/55 px-2.5 py-1 text-[10px] font-semibold">{recipient.name || recipient.email}<button type="button" onClick={() => setRecipients((items) => items.filter((item) => item.email !== recipient.email))} aria-label={`Remove ${recipient.email}`}><X size={12} /></button></span>)}</div>
          </div>
        </div>
      </div>}
      {step === 2 && <div><div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-xl font-bold">Add questions</h2><p className="mt-1 text-sm text-muted">Questions are optional. Add up to 50 question prompts.</p></div><button onClick={addQuestion} disabled={questions.length >= 50} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold hover:bg-paper disabled:opacity-50"><Plus size={15} />Add question</button></div>
        <div className="mt-5 space-y-4">{questions.map((question, index) => <QuestionEditor key={question.id || index} question={question} index={index} count={questions.length} update={(update) => updateQuestion(question.id, update)} remove={() => setQuestions((items) => items.filter((item) => item.id !== question.id))} move={moveQuestion} />)}</div>
        {!questions.length && <div className="mt-5 rounded-xl border border-dashed border-slate-300 p-7 text-center"><p className="text-sm font-semibold">This proposal has no questions.</p><p className="mt-1 text-xs text-muted">Recipients can still accept, choose maybe or reject and leave an optional comment.</p></div>}
      </div>}
      {step === 3 && <div className="mx-auto max-w-2xl"><div className="mb-4 flex items-center justify-between"><div><h2 className="text-xl font-bold">Preview</h2><p className="mt-1 text-sm text-muted">This is the recipient-facing proposal page.</p></div><span className="rounded-full bg-sky/60 px-3 py-1 text-xs font-bold">{selectedCategory}</span></div>
        <article className="overflow-hidden rounded-[24px] border border-slate-200 bg-paper">
          {coverPreview ? <img src={coverPreview} alt="" className="max-h-64 w-full object-cover" /> : <div className="flex min-h-40 items-center justify-center bg-sky/50 text-ink"><span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-white/80">{iconByCategory[categoryCode]}</span></div>}
          <div className="p-5 md:p-7"><p className="text-xs font-semibold text-muted">A proposal from you</p><h3 className="mt-2 text-2xl font-bold">{title || "Your proposal title"}</h3><p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-ink-soft">{description || "Your description will appear here."}</p>
            {!!questions.length && <div className="mt-6 space-y-3">{questions.map((question, index) => <div key={question.id} className="rounded-xl border border-slate-200 bg-white p-4"><div className="text-[10px] font-bold uppercase tracking-wider text-muted">Question {index + 1}{question.required ? " · Required" : ""}</div><div className="mt-1 font-semibold">{question.title || "Question title"}</div><div className="mt-2 text-xs text-muted">{questionTypes.find((item) => item.value === question.type)?.label}{question.options.length ? ` · ${question.options.join(" / ")}` : ""}</div></div>)}</div>}
            <div className="mt-6 grid grid-cols-3 gap-2"><span className="rounded-xl bg-emerald-100 px-3 py-2 text-center text-xs font-bold text-emerald-900">Accept</span><span className="rounded-xl bg-amber-100 px-3 py-2 text-center text-xs font-bold text-amber-900">Maybe</span><span className="rounded-xl bg-rose-100 px-3 py-2 text-center text-xs font-bold text-rose-900">Reject</span></div>
          </div>
        </article>
      </div>}
      {step === 4 && <div className="mx-auto max-w-2xl"><h2 className="text-xl font-bold">Send your proposal</h2><p className="mt-1 text-sm text-muted">Publishing saves the proposal and its questions, then generates a share link and QR code.</p>
        <div className="mt-5 rounded-2xl bg-paper p-5"><div className="flex items-center justify-between gap-3"><div><div className="text-xs font-bold uppercase tracking-wider text-muted">Ready to publish</div><div className="mt-1 text-lg font-bold">{title || "Untitled proposal"}</div><div className="mt-1 text-xs text-muted">{selectedCategory} · {questions.length} questions · {recipients.length} invited</div></div><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white">{iconByCategory[categoryCode]}</span></div>
          <div className="mt-4 border-t border-slate-200 pt-4 text-sm"><div className="font-semibold">Visibility: <span className="font-normal capitalize">{visibility.replace("_", " ")}</span></div>{expiresAt && <div className="mt-1 text-xs text-muted">Expires {new Date(expiresAt).toLocaleString()}</div>}<div className="mt-1 text-xs text-muted">{allowResponseEditing ? "Recipients may edit their responses." : "One response per email address."}</div></div>
        </div>
        <div className="mt-5 rounded-xl border border-sky-200 bg-sky/30 p-4 text-xs leading-5 text-ink-soft">Email delivery is not configured in this PollRoom project. After publishing, you can copy recipient-specific links or open your email app with a prepared message.</div>
        <div className="mt-4 flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => void saveOnly()} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold">Save draft</button><button type="button" disabled={busy} onClick={() => void publish()} className="inline-flex items-center gap-2 rounded-xl bg-ink px-5 py-2.5 text-sm font-bold text-white disabled:opacity-60">{busy ? <LoaderCircle size={16} className="animate-spin" /> : <Send size={15} />}Publish &amp; get links</button></div>
      </div>}
      {stepError && <p role="alert" className="mt-4 text-sm text-red-700">{stepError}</p>}
      {step < 4 && <div className="mt-7 flex items-center justify-between border-t border-slate-100 pt-5"><button onClick={previousStep} disabled={step === 0} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold disabled:opacity-40"><ArrowLeft size={15} />Back</button><button onClick={nextStep} className="inline-flex items-center gap-2 rounded-xl bg-ink px-5 py-2.5 text-sm font-bold text-white">Continue<ArrowRight size={15} /></button></div>}
    </section>
  </ProposalShell>;
}

function QuestionEditor({
  question, index, count, update, remove, move,
}: {
  question: ProposalQuestion; index: number; count: number;
  update: (value: Partial<ProposalQuestion>) => void; remove: () => void; move: (index: number, direction: -1 | 1) => void;
}) {
  const choice = question.type === "single_choice" || question.type === "multiple_choice";
  return <article className="rounded-2xl border border-slate-200 bg-paper p-4 md:p-5">
    <div className="flex items-start gap-2"><div className="flex-1"><div className="mb-3 flex items-center justify-between"><span className="text-xs font-bold uppercase tracking-wider text-muted">Question {index + 1}</span><div className="flex items-center gap-1"><button disabled={index === 0} onClick={() => move(index, -1)} className="rounded-md border border-slate-200 px-2 py-1 text-xs disabled:opacity-40" aria-label="Move question up">↑</button><button disabled={index === count - 1} onClick={() => move(index, 1)} className="rounded-md border border-slate-200 px-2 py-1 text-xs disabled:opacity-40" aria-label="Move question down">↓</button><button onClick={remove} className="rounded-md p-1.5 text-muted hover:bg-red-50 hover:text-red-700" aria-label="Delete question"><X size={15} /></button></div></div>
      <input maxLength={400} value={question.title} onChange={(event) => update({ title: event.target.value })} placeholder="Write your question" className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold outline-none focus:border-sky-strong" />
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto]"><select value={question.type} onChange={(event) => update({ type: event.target.value as QuestionType, options: ["single_choice", "multiple_choice"].includes(event.target.value) ? question.options.length >= 2 ? question.options : ["Option one", "Option two"] : [] })} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm">{questionTypes.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}</select><label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"><input type="checkbox" checked={question.required} onChange={(event) => update({ required: event.target.checked })} className="accent-[#172d4b]" />Required</label></div>
      {choice && <div className="mt-3 space-y-2">{question.options.map((option, optionIndex) => <div key={optionIndex} className="flex gap-2"><input maxLength={160} value={option} onChange={(event) => update({ options: question.options.map((value, i) => i === optionIndex ? event.target.value : value) })} className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" /><button disabled={question.options.length <= 2} onClick={() => update({ options: question.options.filter((_value, i) => i !== optionIndex) })} className="rounded-lg p-2 text-muted hover:text-red-700 disabled:opacity-30" aria-label="Remove answer option"><X size={15} /></button></div>)}{question.options.length < 12 && <button onClick={() => update({ options: [...question.options, `Option ${question.options.length + 1}`] })} className="text-xs font-bold text-clay-dark hover:underline">+ Add option</button>}</div>}
    </div></div>
  </article>;
}

type RecipientPageData = {
  proposal: {
    id: string;
    title: string;
    description: string;
    categoryCode: string;
    categoryName: string;
    creatorName: string;
    expiresAt: string | null;
    allowResponseEditing: boolean;
    coverImage: string | null;
    questions: Array<{ id: string; type: QuestionType; title: string; options: string[]; required: boolean }>;
  };
  invitee: { name: string; email: string } | null;
  previousResponse: { decision: "accepted" | "maybe" | "rejected"; submittedAt: string } | null;
};

function RecipientProposal({ token, notify }: { token: string; notify: Notify }) {
  const [data, setData] = useState<RecipientPageData | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [decision, setDecision] = useState<"accepted" | "maybe" | "rejected">("accepted");
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    request<RecipientPageData>(`/public/proposals/${encodeURIComponent(token)}`)
      .then((result) => {
        setData(result);
        setName(result.invitee?.name || "");
        setEmail(result.invitee?.email || "");
        if (result.previousResponse?.decision) setDecision(result.previousResponse.decision);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "This proposal link could not be opened."));
  }, [token]);
  function setAnswer(questionId: string, value: unknown) {
    setAnswers((current) => ({ ...current, [questionId]: value }));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!data) return;
    setBusy(true);
    setError("");
    try {
      await request(`/public/proposals/${encodeURIComponent(token)}/responses`, {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(), email: email.trim(),
          decision,
          answers: Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer })),
          comment: comment.trim(),
        }),
      });
      setSuccess(true);
      notify({ type: "success", message: "Your response was submitted." });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit your response.");
    } finally { setBusy(false); }
  }

  if (error && !data) return <div className="flex min-h-screen items-center justify-center bg-paper px-4"><div className="max-w-md rounded-2xl border border-red-200 bg-white p-7 text-center"><BrandMark /><h1 className="mt-5 text-xl font-bold">Proposal unavailable</h1><p role="alert" className="mt-2 text-sm text-red-700">{error}</p></div></div>;
  if (!data) return <div className="flex min-h-screen items-center justify-center bg-paper"><LoaderCircle className="animate-spin text-ink" /></div>;
  const proposal = data.proposal;
  if (success) return <div className="flex min-h-screen items-center justify-center bg-paper px-4 py-10"><div className="w-full max-w-lg rounded-[28px] border border-slate-200 bg-white p-8 text-center shadow-sm"><span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-800"><Check size={26} /></span><h1 className="mt-4 text-2xl font-bold">Thank you for responding</h1><p className="mt-2 text-sm leading-6 text-muted">Your response to “{proposal.title}” has been saved. The proposal creator will be notified.</p><div className="mt-5 rounded-xl bg-paper p-3 text-sm font-semibold capitalize">Your choice: {decision}</div></div></div>;
  if (data.previousResponse && !proposal.allowResponseEditing) return <div className="flex min-h-screen items-center justify-center bg-paper px-4 py-10"><div className="w-full max-w-lg rounded-[28px] border border-slate-200 bg-white p-8 text-center"><BrandMark /><h1 className="mt-5 text-2xl font-bold">Response already submitted</h1><p className="mt-2 text-sm text-muted">You responded “{data.previousResponse.decision}” on {new Date(data.previousResponse.submittedAt).toLocaleDateString()}. The creator does not allow response editing.</p></div></div>;
  return <div className="min-h-screen bg-paper px-4 py-8 md:px-8 md:py-12">
    <article className="mx-auto max-w-3xl overflow-hidden rounded-[28px] border border-slate-200 bg-white shadow-sm">
      {proposal.coverImage ? <img src={proposal.coverImage} alt="" className="max-h-80 w-full object-cover" /> : <div className="flex h-44 items-center justify-center bg-sky/55"><span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-white/80">{iconByCategory[proposal.categoryCode]}</span></div>}
      <div className="p-5 md:p-9">
        <div className="flex flex-wrap items-center justify-between gap-2"><BrandMark /><span className="rounded-full bg-sky/55 px-3 py-1 text-xs font-bold">{proposal.categoryName}</span></div>
        <div className="mt-7 text-xs font-bold uppercase tracking-[.17em] text-clay">A proposal from {proposal.creatorName}</div>
        <h1 className="mt-2 text-3xl font-bold tracking-tight md:text-4xl">{proposal.title}</h1>
        {proposal.expiresAt && <p className="mt-2 flex items-center gap-1.5 text-xs text-muted"><Clock3 size={13} />Please respond by {new Date(proposal.expiresAt).toLocaleString()}</p>}
        <p className="mt-5 whitespace-pre-wrap text-sm leading-7 text-ink-soft">{proposal.description}</p>
        <form onSubmit={(event) => void submit(event)} className="mt-8 space-y-5">
          <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-bold">Your name<input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} readOnly={Boolean(data.invitee?.name)} className={inputClass} /></label><label className="text-sm font-bold">Your email<input required type="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} readOnly={Boolean(data.invitee?.email)} className={inputClass} /></label></div>
          {!!proposal.questions.length && <div className="space-y-4">{proposal.questions.map((question, index) => <RecipientQuestion key={question.id} question={question} index={index} value={answers[question.id]} onChange={(value) => setAnswer(question.id, value)} />)}</div>}
          <fieldset><legend className="text-sm font-bold">Your response <span className="text-red-600">*</span></legend><div className="mt-2 grid grid-cols-3 gap-2">
            {(["accepted", "maybe", "rejected"] as const).map((value) => <button key={value} type="button" aria-pressed={decision === value} onClick={() => setDecision(value)} className={`rounded-xl border px-3 py-3 text-sm font-bold capitalize transition ${decision === value ? value === "accepted" ? "border-emerald-500 bg-emerald-100 text-emerald-900" : value === "maybe" ? "border-amber-500 bg-amber-100 text-amber-900" : "border-rose-500 bg-rose-100 text-rose-900" : "border-slate-200 hover:bg-paper"}`}>{value}</button>)}
          </div></fieldset>
          <label className="block text-sm font-bold">Optional comment<textarea maxLength={4000} rows={3} value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Add a note for the creator" className={inputClass} /></label>
          {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
          <button type="submit" disabled={busy} className="flex w-full items-center justify-center gap-2 rounded-xl bg-ink px-5 py-3.5 text-sm font-bold text-white hover:bg-ink-soft disabled:opacity-60">{busy ? <LoaderCircle size={16} className="animate-spin" /> : <Send size={16} />}{data.previousResponse ? "Update response" : "Submit response"}</button>
          <p className="text-center text-[11px] leading-5 text-muted">Your response is shared with the proposal creator. You can submit once unless response editing is enabled.</p>
        </form>
      </div>
    </article>
  </div>;
}

function RecipientQuestion({
  question, index, value, onChange,
}: {
  question: RecipientPageData["proposal"]["questions"][number]; index: number;
  value: unknown; onChange: (value: unknown) => void;
}) {
  return <fieldset className="rounded-2xl border border-slate-200 bg-paper p-4">
    <legend className="max-w-full px-1 text-sm font-bold">{index + 1}. {question.title}{question.required && <span className="ml-1 text-red-600">*</span>}</legend>
    {question.type === "single_choice" && <div className="mt-2 space-y-2">{question.options.map((option) => <label key={option} className="flex cursor-pointer items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm"><input type="radio" name={question.id} checked={value === option} onChange={() => onChange(option)} className="accent-[#172d4b]" />{option}</label>)}</div>}
    {question.type === "multiple_choice" && <div className="mt-2 space-y-2">{question.options.map((option) => {
      const selected = Array.isArray(value) ? value as string[] : [];
      return <label key={option} className="flex cursor-pointer items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm"><input type="checkbox" checked={selected.includes(option)} onChange={(event) => onChange(event.target.checked ? [...selected, option] : selected.filter((item) => item !== option))} className="accent-[#172d4b]" />{option}</label>;
    })}</div>}
    {question.type === "yes_no" && <div className="mt-2 flex gap-2">{[true, false].map((answer) => <button type="button" key={String(answer)} aria-pressed={value === answer} onClick={() => onChange(answer)} className={`rounded-lg border px-4 py-2 text-sm font-semibold ${value === answer ? "border-sky-strong bg-sky/50" : "border-slate-200 bg-white"}`}>{answer ? "Yes" : "No"}</button>)}</div>}
    {question.type === "short_answer" && <input maxLength={500} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} className={`${inputClass} bg-white`} />}
    {question.type === "long_answer" && <textarea maxLength={4000} rows={4} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} className={`${inputClass} bg-white`} />}
    {question.type === "rating" && <div className="mt-2 flex gap-2">{[1, 2, 3, 4, 5].map((rating) => <button type="button" key={rating} onClick={() => onChange(rating)} className={`flex h-10 w-10 items-center justify-center rounded-lg border font-bold ${value === rating ? "border-amber-400 bg-amber-100 text-amber-900" : "border-slate-200 bg-white text-muted"}`} aria-label={`Rate ${rating} out of 5`}>{rating}</button>)}</div>}
    {question.type === "date" && <input type="date" value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} className={`${inputClass} bg-white`} />}
  </fieldset>;
}

type ProposalAnalyticsData = {
  proposal: { id: string; title: string };
  summary: { invited: number; responded: number; notResponded: number; accepted: number; maybe: number; rejected: number };
  responses: Array<{ id: string; name: string; email: string; decision: string; submittedAt: string }>;
  questions: Array<{ id: string; title: string; type: QuestionType; options: string[]; responseCount: number; distribution: Record<string, number>; responses: Array<{ responseId: string; name: string; email: string; answer: unknown }> }>;
  comments: Array<{ id: string; body: string; createdAt: string; authorName: string; authorEmail: string }>;
};

function ProposalAnalytics({ proposalId, notify }: { proposalId: string; notify: Notify }) {
  const [data, setData] = useState<ProposalAnalyticsData | null>(null);
  const [tab, setTab] = useState<"overview" | "responses" | "questions" | "comments">("overview");
  const [error, setError] = useState("");
  useEffect(() => {
    request<ProposalAnalyticsData>(`/proposals/${proposalId}/analytics`)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load proposal analytics."));
  }, [proposalId]);
  async function exportCsv() {
    try {
      const token = localStorage.getItem("pollroom.token");
      const response = await fetch(`/api/proposals/${proposalId}/export.csv`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || `Export failed (${response.status}).`);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${proposalId}-responses.csv`;
      link.click();
      URL.revokeObjectURL(url);
      notify({ type: "success", message: "Responses exported as CSV." });
    } catch (err) {
      notify({ type: "error", message: err instanceof Error ? err.message : "Could not export responses." });
    }
  }
  if (error) return <ProposalShell active="analytics" title="Proposal analytics"><ErrorPanel message={error} action={() => go("/proposals")} /></ProposalShell>;
  if (!data) return <ProposalShell active="analytics" title="Proposal analytics"><LoadingLine /></ProposalShell>;
  const tabs = [
    { key: "overview", label: "Overview" }, { key: "responses", label: "Individual Responses" },
    { key: "questions", label: "Questions & Answers" }, { key: "comments", label: "Comments" },
  ] as const;
  const total = data.summary.responded || 0;
  return <ProposalShell active="analytics" title="Proposal responses" createAction={false}>
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3"><div><button onClick={() => go("/proposals")} className="mb-2 inline-flex items-center gap-1 text-xs font-bold text-clay-dark"><ArrowLeft size={13} />My proposals</button><h1 className="text-3xl font-bold">{data.proposal.title}</h1><p className="mt-2 text-sm text-muted">Response overview and individual answers.</p></div><button onClick={() => void exportCsv()} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold"><Download size={15} />Export CSV</button></div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      <SummaryCard label="Total invited" value={data.summary.invited} icon={<Users size={18} />} tint="bg-sky/60" />
      <SummaryCard label="Accepted" value={data.summary.accepted} icon={<Check size={18} />} tint="bg-emerald-100" />
      <SummaryCard label="Maybe" value={data.summary.maybe} icon={<Clock3 size={18} />} tint="bg-amber-100" />
      <SummaryCard label="Rejected" value={data.summary.rejected} icon={<X size={18} />} tint="bg-rose-100" />
      <SummaryCard label="Not responded" value={data.summary.notResponded} icon={<Mail size={18} />} tint="bg-slate-100" />
    </div>
    <div className="mt-6 flex gap-1 overflow-x-auto border-b border-slate-200">{tabs.map((item) => <button key={item.key} onClick={() => setTab(item.key)} className={`shrink-0 border-b-2 px-3 py-3 text-xs font-bold ${tab === item.key ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink"}`}>{item.label}</button>)}</div>
    {tab === "overview" && <div className="mt-5 grid gap-5 lg:grid-cols-2"><section className="rounded-2xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Decision breakdown</h2>{(["accepted", "maybe", "rejected"] as const).map((decision) => {
      const count = data.summary[decision]; const percent = total ? Math.round(count / total * 100) : 0;
      return <div key={decision} className="mt-4"><div className="flex justify-between text-xs"><span className="capitalize font-semibold">{decision}</span><span>{count} · {percent}%</span></div><div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${decision === "accepted" ? "bg-emerald-500" : decision === "maybe" ? "bg-amber-400" : "bg-rose-400"}`} style={{ width: `${percent}%` }} /></div></div>;
    })}</section><section className="rounded-2xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Recent responses</h2>{data.responses.length ? <div className="mt-3 space-y-3">{data.responses.slice(0, 5).map((response) => <div key={response.id} className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3 last:border-0"><span className="min-w-0"><span className="block truncate text-sm font-semibold">{response.name}</span><span className="text-xs text-muted">{new Date(response.submittedAt).toLocaleString()}</span></span><span className="rounded-full bg-sky/50 px-2.5 py-1 text-xs font-bold capitalize">{response.decision}</span></div>)}</div> : <p className="mt-3 text-sm text-muted">No responses yet.</p>}</section></div>}
    {tab === "responses" && <section className="mt-5 overflow-hidden rounded-2xl border border-slate-200 bg-white"><div className="border-b border-slate-100 px-5 py-4"><h2 className="font-bold">Individual responses</h2><p className="mt-1 text-xs text-muted">Submitted answers, status and response time.</p></div>{data.responses.length ? <div className="divide-y divide-slate-100">{data.responses.map((response) => <article key={response.id} className="p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-sky/65"><UserRound size={18} /></span><span><span className="block text-sm font-bold">{response.name}</span><span className="block text-xs text-muted">{response.email}</span></span></div><span className="rounded-full bg-sky/50 px-3 py-1 text-xs font-bold capitalize">{response.decision} · {new Date(response.submittedAt).toLocaleString()}</span></div>
      {data.questions.map((question) => {const answer = question.responses.find((item) => item.responseId === response.id)?.answer; return answer === undefined ? null : <div key={question.id} className="mt-3 rounded-xl bg-paper p-3"><div className="text-xs font-bold">{question.title}</div><div className="mt-1 whitespace-pre-wrap text-sm text-ink-soft">{formatAnswer(answer)}</div></div>;})}
    </article>)}</div> : <div className="p-8 text-center text-sm text-muted">No individual responses yet.</div>}</section>}
    {tab === "questions" && <div className="mt-5 space-y-4">{data.questions.length ? data.questions.map((question) => <section key={question.id} className="rounded-2xl border border-slate-200 bg-white p-5"><div className="flex items-start justify-between gap-3"><div><h2 className="font-bold">{question.title}</h2><p className="mt-1 text-xs text-muted">{questionTypes.find((item) => item.value === question.type)?.label} · {question.responseCount} responses</p></div><span className="rounded-full bg-sky/50 px-2.5 py-1 text-xs font-bold">{question.responseCount}</span></div>
      {Object.entries(question.distribution).length ? <div className="mt-4 space-y-3">{Object.entries(question.distribution).sort((a, b) => b[1] - a[1]).map(([answer, count]) => {const percent = question.responseCount ? Math.round(count / question.responseCount * 100) : 0; return <div key={answer}><div className="flex justify-between gap-3 text-xs"><span className="break-all font-medium">{answer}</span><span className="shrink-0">{count} · {percent}%</span></div><div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-sky-strong" style={{ width: `${percent}%` }} /></div></div>;})}</div> : <p className="mt-4 text-xs text-muted">No answers yet.</p>}</section>) : <EmptyState title="No questions were added" body="This proposal collects only accept, maybe or reject decisions." />}</div>}
    {tab === "comments" && <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Comments</h2>{data.comments.length ? <div className="mt-4 space-y-3">{data.comments.map((comment) => <article key={comment.id} className="rounded-xl bg-paper p-4"><div className="flex flex-wrap justify-between gap-2"><span className="text-sm font-bold">{comment.authorName}<span className="ml-2 text-xs font-normal text-muted">{comment.authorEmail}</span></span><time className="text-xs text-muted">{new Date(comment.createdAt).toLocaleString()}</time></div><p className="mt-2 whitespace-pre-wrap text-sm leading-6">{comment.body}</p></article>)}</div> : <p className="mt-3 text-sm text-muted">No comments have been submitted.</p>}</section>}
  </ProposalShell>;
}

function formatAnswer(answer: unknown) {
  if (Array.isArray(answer)) return answer.join(", ");
  if (typeof answer === "boolean") return answer ? "Yes" : "No";
  if (answer === null || answer === undefined) return "—";
  return String(answer);
}

function ProposalAnalyticsOverview() {
  const [mine, setMine] = useState<ProposalRecord[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { request<{ proposals: ProposalRecord[] }>("/proposals").then((result) => setMine(result.proposals)).catch((err) => setError(err instanceof Error ? err.message : "Could not load analytics.")); }, []);
  const totalResponses = mine?.reduce((total, proposal) => total + proposal.responseCount, 0) || 0;
  const accepted = mine?.reduce((total, proposal) => total + proposal.accepted, 0) || 0;
  return <ProposalShell active="analytics" title="Analytics">
    <div className="mb-6"><div className="mb-2 text-xs font-bold uppercase tracking-[.17em] text-clay">Understand the conversation</div><h1 className="text-3xl font-bold">Proposal analytics</h1><p className="mt-2 text-sm text-muted">Open a proposal to review response-level analytics and answers.</p></div>
    {error && <ErrorPanel message={error} />}
    <div className="grid gap-3 sm:grid-cols-3"><SummaryCard label="Proposals" value={mine?.length ?? "—"} icon={<FileText size={18} />} tint="bg-sky/60" /><SummaryCard label="Responses" value={totalResponses} icon={<MessageCircle size={18} />} tint="bg-violet-100" /><SummaryCard label="Accepted" value={accepted} icon={<Check size={18} />} tint="bg-emerald-100" /></div>
    <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-5 md:p-6"><h2 className="text-lg font-bold">Response tracking</h2>{mine?.length ? <div className="mt-3 divide-y divide-slate-100">{mine.map((proposal) => <button key={proposal.id} onClick={() => go(`/proposals/${proposal.id}/analytics`)} className="flex w-full items-center gap-3 py-3 text-left hover:bg-paper"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky/50">{iconByCategory[proposal.categoryCode]}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{proposal.title}</span><span className="text-xs text-muted">{proposal.responseCount} responses · {proposal.recipientCount} invited</span></span><ArrowRight size={15} /></button>)}</div> : mine ? <EmptyState title="No proposal data yet" body="Publish a proposal to start collecting responses." /> : <LoadingLine />}</section>
  </ProposalShell>;
}

function ErrorPanel({ message, action }: { message: string; action?: () => void }) {
  return <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{message}{action && <button onClick={action} className="ml-3 font-bold underline">Back</button>}</div>;
}



