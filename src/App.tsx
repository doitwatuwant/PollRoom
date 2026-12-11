import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { io } from "socket.io-client";
import QRCode from "qrcode";
import { request } from "./api";
import { go } from "./navigation";
import { ProposalExperience } from "./Proposals";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentLoadingTask, PDFPageProxy, RenderTask } from "pdfjs-dist";
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Check,
  ChevronDown,
  CircleHelp,
  Clock3,
  Copy,
  Download,
  LayoutDashboard,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Maximize2,
  MessageCircle,
  Minimize2,
  MoreHorizontal,
  Play,
  Plus,
  Presentation,
  Radio,
  Settings2,
  Sparkles,
  Star,
  Trash2,
  Users,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

type GoogleResponse = { credential: string };
type GoogleIdApi = {
  initialize: (options: { client_id: string; callback: (response: GoogleResponse) => void }) => void;
  renderButton: (element: HTMLElement, options: { theme: string; size: string; shape: string; text: string; width: number }) => void;
};
declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdApi } };
  }
}

type PresentationTheme = {
  font: "sans" | "serif" | "mono";
  size: "small" | "medium" | "large";
  accent: "blue" | "brown" | "green";
};

const defaultTheme: PresentationTheme = { font: "sans", size: "medium", accent: "blue" };

type Slide = {
  id: string;
  title: string;
  type: string;
  sortOrder: number;
  settings: {
    options?: string[];
    body?: string;
    source?: string;
    quiz?: boolean;
    correctOption?: string;
    fileId?: string;
    pdfPage?: number;
    basePoints?: number;
    timerSeconds?: number;
    pdfPageCount?: number;
    renderType?: "pdf" | "image" | "text";
    mimeType?: string;
    filename?: string;
    presentationFormat?: "pptx";
    sheetNames?: string[];
  };
  results?: Record<string, number>;
  responseCount?: number;
  isHidden?: boolean;
  participantResponses?: Array<{ participantId: string; name: string; option?: string | null; isCorrect: boolean | null; points: number }>;
};

type PresentationRecord = {
  id: string;
  title: string;
  description?: string;
  kind: "presentation" | "quiz" | "poll";
  updatedAt?: string;
  status: string;
  sessionCount: number;
  responseCount: number;
  slides: Slide[];
  theme?: PresentationTheme;
};

type SessionRecord = {
  id: string;
  joinCode: string;
  status: "live" | "paused" | "ended";
  presentationTitle: string;
  presentationKind?: "presentation" | "quiz" | "poll";
  participantCount: number;
  responseCount: number;
  startedAt?: string;
  currentSlideIndex?: number;
  isLocked?: boolean;
  slides?: Slide[];
  presentationId?: string;
  joinUrl?: string;
  leaderboard?: Array<{ participantId: string; name: string; points: number; correctAnswers: number; answerTimeMs: number }>;
  theme?: PresentationTheme;
};

function themeStyle(theme?: PresentationTheme) {
  const selected = theme || defaultTheme;
  const palettes = {
    blue: { surface: "#dff3fa", accent: "#172d4b" },
    brown: { surface: "#f4e8df", accent: "#75452f" },
    green: { surface: "#e5f1e7", accent: "#385a45" },
  };
  const fonts = {
    sans: 'Inter, "Segoe UI", sans-serif',
    serif: 'Georgia, "Times New Roman", serif',
    mono: '"Cascadia Code", Consolas, monospace',
  };
  return {
    fontFamily: fonts[selected.font],
    backgroundColor: palettes[selected.accent].surface,
    color: palettes[selected.accent].accent,
  };
}

function titleFontSize(theme?: PresentationTheme) {
  return { small: "2rem", medium: "2.625rem", large: "3.25rem" }[(theme || defaultTheme).size];
}

type DashboardData = {
  workspace: { id: string; name: string; plan: string };
  presentations: PresentationRecord[];
  sessions: SessionRecord[];
  stats: { sessionsThisMonth: number; participantsThisMonth: number; presentationCount: number };
};

type Toast = { message: string; type: "success" | "error" };

type QuickQuestionImport = {
  question: string;
  options: string[];
  correctAnswer?: string;
  timerSeconds?: number;
  basePoints?: number;
};

function parseCsvRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"' && field.length === 0) quoted = true;
    else if (character === ",") {
      row.push(field.trim());
      field = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      field = "";
    } else field += character;
  }
  if (quoted) throw new Error("CSV contains an unclosed quoted field.");
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function readQuickQuestionImport(text: string, mode: "paste" | "csv", kind: "poll" | "quiz") {
  const items: QuickQuestionImport[] = [];
  if (!text.trim()) return { items, error: "" };
  try {
    if (mode === "csv") {
      const rows = parseCsvRows(text);
      if (rows.length < 2) throw new Error("Add a CSV header and at least one question row.");
      const headers = rows[0].map((header) => header.trim().toLowerCase().replace(/[\s_-]+/g, ""));
      const column = (name: string) => headers.indexOf(name);
      const questionColumn = column("question");
      const optionsColumn = column("options");
      const correctColumn = column("correctanswer");
      const timerColumn = column("timerseconds");
      const pointsColumn = column("basepoints");
      if (questionColumn < 0 || optionsColumn < 0) throw new Error("CSV needs question and options columns.");
      for (const [index, row] of rows.slice(1).entries()) {
        const question = row[questionColumn] || "";
        const options = (row[optionsColumn] || "").split("|").map((option) => option.trim()).filter(Boolean);
        const correctAnswer = correctColumn >= 0 ? row[correctColumn] || "" : "";
        if (!question || options.length < 2) throw new Error(`CSV row ${index + 2}: add a question and at least two pipe-separated options.`);
        if (kind === "quiz" && !options.includes(correctAnswer)) throw new Error(`CSV row ${index + 2}: correctAnswer must match one of the options exactly.`);
        items.push({
          question,
          options,
          correctAnswer: correctAnswer || undefined,
          timerSeconds: timerColumn >= 0 && row[timerColumn] ? Number(row[timerColumn]) : undefined,
          basePoints: pointsColumn >= 0 && row[pointsColumn] ? Number(row[pointsColumn]) : undefined,
        });
      }
    } else {
      const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      if (!lines.length) throw new Error("Paste at least one question.");
      for (const [index, line] of lines.entries()) {
        const cells = line.split("|").map((cell) => cell.trim());
        const question = cells[0] || "";
        const correctAnswer = kind === "quiz" ? cells.pop() || "" : "";
        const options = cells.slice(1).filter(Boolean);
        if (!question || options.length < 2) throw new Error(`Line ${index + 1}: use Question | Option 1 | Option 2${kind === "quiz" ? " | Correct answer" : ""}.`);
        if (kind === "quiz" && !options.includes(correctAnswer)) throw new Error(`Line ${index + 1}: correct answer must exactly match one option.`);
        items.push({ question, options, correctAnswer: correctAnswer || undefined });
      }
    }
    if (!items.length) throw new Error("No questions found.");
    if (items.length > 100) throw new Error("Import up to 100 questions at a time.");
    for (const [index, item] of items.entries()) {
      if (item.question.length > 200) throw new Error(`Question ${index + 1} is longer than 200 characters.`);
      if (item.options.length > 12 || item.options.some((option) => option.length > 80)) throw new Error(`Question ${index + 1} has too many or too-long options.`);
      if (item.timerSeconds !== undefined && (!Number.isInteger(item.timerSeconds) || item.timerSeconds < 5 || item.timerSeconds > 120)) throw new Error(`Question ${index + 1}: timer must be 5 to 120 seconds.`);
      if (item.basePoints !== undefined && (!Number.isInteger(item.basePoints) || item.basePoints < 0 || item.basePoints > 2000)) throw new Error(`Question ${index + 1}: points must be from 0 to 2000.`);
    }
    return { items, error: "" };
  } catch (error) {
    return { items: [], error: error instanceof Error ? error.message : "Could not read the question import." };
  }
}

function getSessionId(error: unknown) {
  if (error && typeof error === "object" && "sessionId" in error && typeof error.sessionId === "string") {
    return error.sessionId;
  }
  return undefined;
}

function usePath() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const update = () => setPath(window.location.pathname);
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);
  return path;
}

function formatRelative(date?: string) {
  if (!date) return "Just now";
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 60000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  return new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Button({
  children,
  onClick,
  variant = "primary",
  disabled = false,
  className = "",
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "secondary" | "ghost" | "clay";
  disabled?: boolean;
  className?: string;
  type?: "button" | "submit";
}) {
  const styles = {
    primary: "bg-ink text-white hover:bg-ink-soft",
    secondary: "border border-slate-200 bg-white text-ink hover:border-sky-strong hover:bg-sky/30",
    ghost: "text-ink-soft hover:bg-sand",
    clay: "bg-clay text-white hover:bg-clay-dark",
  };
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-strong focus-visible:ring-offset-2 ${styles[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

function App() {
  const path = usePath();
  const [toast, setToast] = useState<Toast | null>(null);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [dashboardError, setDashboardError] = useState("");

  const refreshDashboard = useCallback(async () => {
    try {
      const data = await request<DashboardData>("/dashboard");
      setDashboard(data);
      setDashboardError("");
    } catch (error) {
      setDashboardError(error instanceof Error ? error.message : "Could not load the dashboard.");
    }
  }, []);

  const route = useMemo(() => {
    const parts = path.split("/").filter(Boolean);
    return { name: parts[0] || "home", id: parts[1], subroute: parts[2] };
  }, [path]);

  useEffect(() => {
    const protectedRoutes = ["app", "presentations", "results", "edit", "present", "reviews", "proposals", "received", "settings", "trial", "choose-dashboard"];
    if (!protectedRoutes.includes(route.name)) return;
    if (!localStorage.getItem("pollroom.token")) {
      go("/login");
      return;
    }
    if (["app", "presentations", "results", "edit", "present", "reviews", "proposals", "received", "settings"].includes(route.name)) {
      void (async () => {
        try {
          const status = await request<{ subscription: { status: string } | null }>("/subscription/status");
          if (!status.subscription || !["trialing", "active"].includes(status.subscription.status)) {
            go("/trial");
            return;
          }
          const preferences = await request<{ selectedDashboard: "reviews" | "proposals" | null }>("/preferences");
          if (!preferences.selectedDashboard) {
            go("/choose-dashboard");
            return;
          }
          const isReviewsRoute = ["app", "presentations", "results", "edit", "present", "reviews"].includes(route.name);
          const isProposalsRoute = ["proposals", "received"].includes(route.name);
          if (isReviewsRoute && preferences.selectedDashboard === "proposals") {
            go("/proposals/home");
            return;
          }
          if (isProposalsRoute && preferences.selectedDashboard === "reviews") {
            go("/app");
            return;
          }
          if (["app", "presentations", "results", "reviews"].includes(route.name)) void refreshDashboard();
        } catch (error) {
          setDashboardError(error instanceof Error ? error.message : "Could not load your account settings.");
        }
      })();
    }
  }, [route.name, refreshDashboard]);
  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  if (route.name === "join") {
    return <><Participant code={route.id} notify={setToast} />{toast && <ToastView toast={toast} close={() => setToast(null)} />}</>;
  }
  if (route.name === "login") {
    return <><LoginPage notify={setToast} />{toast && <ToastView toast={toast} close={() => setToast(null)} />}</>;
  }
  if (["choose-dashboard", "trial", "settings", "proposals", "received", "respond"].includes(route.name)) {
    return <>{!["choose-dashboard", "trial", "respond"].includes(route.name) && <SubscriptionStatusBanner />}<ProposalExperience route={route} notify={setToast} />{toast && <ToastView toast={toast} close={() => setToast(null)} />}</>;
  }
  if (!path || path === "/") {
    return <><LandingPage />{toast && <ToastView toast={toast} close={() => setToast(null)} />}</>;
  }
  if (route.name === "results" && route.id) {
    return <><SessionResults sessionId={route.id} />{toast && <ToastView toast={toast} close={() => setToast(null)} />}</>;
  }
  if (route.name === "present" && route.id) {
    return <><Presenter sessionId={route.id} notify={setToast} />{toast && <ToastView toast={toast} close={() => setToast(null)} />}</>;
  }
  if (route.name === "edit" && route.id) {
    return <><Editor presentationId={route.id} notify={setToast} onStarted={refreshDashboard} />{toast && <ToastView toast={toast} close={() => setToast(null)} />}</>;
  }
  if (route.name === "reviews") {
    return <><SubscriptionStatusBanner /><ReviewsDashboard data={dashboard} error={dashboardError} onRefresh={refreshDashboard} /></>;
  }
  return (
    <>
      {route.name === "results"
        ? <><SubscriptionStatusBanner /><ResultsPage data={dashboard} /></>
        : route.name === "app" || route.name === "presentations"
          ? <><SubscriptionStatusBanner /><Dashboard
        data={dashboard}
        error={dashboardError}
        onRefresh={refreshDashboard}
        notify={setToast}
        section={route.name === "presentations" ? "presentations" : "polls"}
      /></>
          : <LandingPage />}
      {toast && <ToastView toast={toast} close={() => setToast(null)} />}
    </>
  );
}

function ToastView({ toast, close }: { toast: Toast; close: () => void }) {
  return (
    <div role="status" className={`fixed bottom-5 right-5 z-50 flex max-w-sm items-center gap-3 rounded-2xl px-4 py-3 text-sm text-white shadow-xl ${toast.type === "error" ? "bg-red-700" : "bg-ink"}`}>
      {toast.type === "success" ? <Check size={17} /> : <CircleHelp size={17} />}
      <span>{toast.message}</span>
      <button onClick={close} aria-label="Dismiss notification" className="ml-1 rounded p-1 hover:bg-white/15"><X size={15} /></button>
    </div>
  );
}

function SubscriptionStatusBanner() {
  const [subscription, setSubscription] = useState<{
    status: string;
    trialEndsAt: string | null;
    currentPeriodEnd: string | null;
  } | null>();
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const refresh = useCallback(async () => {
    try {
      const result = await request<{ subscription: typeof subscription }>("/subscription/status");
      setSubscription(result.subscription);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load subscription status.");
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const trialEndsAt = subscription?.trialEndsAt;
    if (subscription?.status !== "trialing" || !trialEndsAt) return;
    const timer = window.setInterval(() => {
      const currentTime = Date.now();
      setNow(currentTime);
      if (Date.parse(trialEndsAt) <= currentTime) go("/trial");
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [subscription]);

  if (error) {
    return <div role="alert" className="flex items-center justify-between gap-3 border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-800">
      <span>Subscription status is unavailable: {error}</span>
      <button onClick={() => void refresh()} className="shrink-0 font-bold underline">Retry</button>
    </div>;
  }
  if (!subscription) return null;

  if (subscription.status === "trialing" && subscription.trialEndsAt) {
    const endsAt = Date.parse(subscription.trialEndsAt);
    const daysRemaining = Math.max(0, Math.ceil((endsAt - now) / 86_400_000));
    return <div role="status" className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs ${daysRemaining <= 7 ? "border-amber-200 bg-amber-50 text-amber-900" : "border-sky-200 bg-sky/40 text-ink"}`}>
      <span><strong>Free trial active</strong> · {daysRemaining} {daysRemaining === 1 ? "day" : "days"} remaining. {daysRemaining <= 7 ? "Your trial is ending soon." : `Trial ends ${new Date(endsAt).toLocaleDateString()}.`}</span>
      <button onClick={() => go("/trial")} className="font-bold underline">Subscription details</button>
    </div>;
  }
  if (subscription.status === "active") {
    return <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
      <span><strong>PollRoom Premium · Active</strong>{subscription.currentPeriodEnd ? ` · Next billing date ${new Date(subscription.currentPeriodEnd).toLocaleDateString()}.` : ""}</span>
      <button onClick={() => go("/settings")} className="font-bold underline">Subscription settings</button>
    </div>;
  }
  return null;
}

function useGoogleClientId() {
  const [clientId, setClientId] = useState("");
  useEffect(() => {
    request<{ googleClientId: string }>("/auth/config")
      .then((config) => setClientId(config.googleClientId))
      .catch(() => setClientId(""));
  }, []);
  return clientId;
}

function GoogleSignIn({ notify }: { notify: (toast: Toast) => void }) {
  const clientId = useGoogleClientId();
  const buttonRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);

  const complete = useCallback(async (credential: string) => {
    setLoading(true);
    try {
      const result = await request<{ token: string; user: { id: string; email: string; name: string } }>("/auth/google", {
        method: "POST",
        body: JSON.stringify({ credential }),
      });
      localStorage.setItem("pollroom.token", result.token);
      localStorage.setItem("pollroom.user", JSON.stringify(result.user));
      const status = await request<{ subscription: { status: string } | null }>("/subscription/status");
      if (status.subscription && ["trialing", "active"].includes(status.subscription.status)) {
        go("/choose-dashboard");
      } else go("/trial");
      notify({ type: "success", message: `Welcome to PollRoom, ${result.user.name}.` });
    } catch (error) {
      notify({ type: "error", message: error instanceof Error ? error.message : "Google sign-in failed." });
    } finally { setLoading(false); }
  }, [notify]);

  useEffect(() => {
    if (!clientId || !buttonRef.current) return;
    let active = true;
    const render = () => {
      if (!active || !buttonRef.current || !window.google?.accounts.id) return;
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (response) => { void complete(response.credential); },
      });
      window.google.accounts.id.renderButton(buttonRef.current, {
        theme: "outline", size: "large", shape: "pill", text: "continue_with", width: 300,
      });
    };
    if (window.google?.accounts.id) render();
    else {
      let script = document.querySelector<HTMLScriptElement>('script[src="https://accounts.google.com/gsi/client"]');
      if (!script) {
        script = document.createElement("script");
        script.src = "https://accounts.google.com/gsi/client";
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }
      script.addEventListener("load", render, { once: true });
    }
    return () => { active = false; };
  }, [clientId, complete]);

  return (
    <div className="flex min-h-[42px] flex-col items-center justify-center">
      {clientId ? (
        <div className="flex flex-col items-center">
          <div className={`min-h-[42px] transition-opacity ${loading ? "pointer-events-none opacity-50" : ""}`}>
            <div ref={buttonRef} />
          </div>
          <p className="mt-3 max-w-sm text-center text-[11px] leading-5 text-muted">
            If Google shows <code>origin_mismatch</code>, add this exact origin to the OAuth client’s Authorized JavaScript origins: <code className="break-all font-semibold text-ink-soft">{window.location.origin}</code>
          </p>
        </div>
      ) : (
        <p className="rounded-xl bg-sand px-4 py-3 text-center text-xs leading-5 text-ink-soft">
          Google sign-in needs a Google OAuth client ID in your local <code>.env</code>.
        </p>
      )}
    </div>
  );
}

function LandingPage() {
  return (
    <div className="overflow-hidden bg-paper text-ink">
      <header className="relative z-10 mx-auto flex max-w-[1240px] items-center justify-between px-5 py-5 md:px-8">
        <a href="/" className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-ink text-sky"><Radio size={21} /></span><span className="text-xl font-bold tracking-tight">pollroom<span className="text-clay">.</span></span></a>
        <nav className="hidden items-center gap-8 text-sm font-medium text-ink-soft md:flex"><a href="#how-it-works" className="hover:text-clay-dark">How it works</a><a href="#features" className="hover:text-clay-dark">Features</a><a href="#stories" className="hover:text-clay-dark">Stories</a></nav>
        <div className="flex items-center gap-2"><button onClick={() => go("/login")} className="rounded-xl px-3 py-2 text-sm font-semibold text-ink hover:bg-sand">Log in</button><Button onClick={() => go("/login")}>Get started <ArrowRight size={15} /></Button></div>
      </header>
      <main>
        <section className="relative mx-auto grid max-w-[1240px] items-center gap-12 px-5 pb-20 pt-10 md:grid-cols-[1.05fr_.95fr] md:px-8 md:pb-28 md:pt-16">
          <div className="absolute -left-40 top-0 h-[460px] w-[460px] rounded-full bg-sky/40 blur-3xl" />
          <div className="relative z-[1]">
            <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-sky-strong/40 bg-white/80 px-3 py-1.5 text-[11px] font-bold uppercase tracking-[.13em] text-ink-soft"><Sparkles size={14} className="text-clay" /> Polls and quizzes people participate in</div>
            <h1 className="max-w-[660px] text-[46px] font-bold leading-[1.05] tracking-[-.045em] sm:text-6xl lg:text-[70px]">Turn your next talk into a <span className="font-serif font-medium italic text-clay">conversation.</span></h1>
            <p className="mt-6 max-w-[540px] text-base leading-7 text-ink-soft md:text-lg">Live polls, quizzes, and audience feedback that bring every room into the conversation. Your audience joins from their phones with a display name and six-digit code—no app or account needed.</p>
            <div className="mt-8 flex flex-wrap items-center gap-3"><Button className="px-5 py-3" onClick={() => go("/login")}>Start for free <ArrowRight size={16} /></Button><a href="#how-it-works" className="rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-semibold hover:bg-sky/30">See how it works</a></div>
            <div className="mt-7 flex flex-wrap gap-x-5 gap-y-2 text-xs font-medium text-muted"><span><Check size={14} className="mr-1 inline text-emerald-600" />No card needed</span><span><Check size={14} className="mr-1 inline text-emerald-600" />Audience joins instantly</span><span><Check size={14} className="mr-1 inline text-emerald-600" />Live results</span></div>
          </div>
          <div className="relative z-[1]">
            <div className="absolute -right-5 -top-5 h-32 w-32 rounded-full bg-sky/60 blur-2xl" />
            <div className="relative rounded-[30px] border border-white bg-white p-3 panel-shadow">
              <div className="soft-grid rounded-[23px] bg-sky/35 p-5 md:p-7">
                <div className="mb-7 flex items-center justify-between"><span className="rounded-full bg-white px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-clay-dark">Live audience poll</span><span className="flex items-center gap-1.5 text-[10px] font-semibold text-emerald-700"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" /> LIVE</span></div>
                <div className="text-xs font-semibold text-muted">TEAM TOWN HALL</div><h2 className="mt-2 text-2xl font-bold leading-tight md:text-[30px]">What should we focus on next?</h2>
                <div className="mt-6 space-y-3">
                  {[["Customer experience", 56, "bg-clay"], ["Ship faster", 28, "bg-ink"], ["Make room to learn", 16, "bg-sky-strong"]].map(([label, percent, color]) => <div key={label} className="relative overflow-hidden rounded-xl border border-white bg-white/90 p-3"><div className={`absolute inset-y-0 left-0 ${color} opacity-15`} style={{ width: `${percent}%` }} /><div className="relative flex items-center justify-between gap-3"><span className="text-xs font-semibold">{label}</span><span className="text-xs font-bold">{percent}%</span></div></div>)}
                </div>
                <div className="mt-5 flex items-center justify-between rounded-xl bg-ink px-4 py-3 text-white"><span className="text-[10px] font-medium text-white/70">Join at {window.location.host}/join</span><span className="text-lg font-bold tracking-[.2em]">428 615</span></div>
              </div>
              <div className="flex items-center justify-between px-3 py-3 text-[10px] text-muted"><span className="flex items-center gap-1.5"><Users size={13} /> 48 people have voted</span><span>Results update live</span></div>
            </div>
          </div>
        </section>
        <section id="how-it-works" className="border-y border-slate-200/80 bg-white py-16">
          <div className="mx-auto max-w-[1100px] px-5 md:px-8"><div className="mx-auto mb-10 max-w-xl text-center"><div className="text-xs font-bold uppercase tracking-[.18em] text-clay">Simple by design</div><h2 className="mt-3 text-3xl font-bold tracking-tight md:text-4xl">From one-way to all-in.</h2><p className="mt-3 text-sm leading-6 text-muted">A few clicks for you. A more engaging experience for everyone.</p></div>
            <div className="grid gap-5 md:grid-cols-3">{[
              ["01", "Create a poll or quiz", "Write a quick question or import a set of questions. Set correct answers for quizzes."],
              ["02", "Share a simple code", "Put the join code on screen. Participants respond from their browser—no sign-up required."],
              ["03", "See the room respond", "Watch results arrive live and understand what your audience thinks in the moment."],
            ].map(([n, title, body]) => <div key={n} className="rounded-2xl border border-slate-200 bg-paper p-6"><div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky text-sm font-bold">{n}</div><h3 className="mt-5 font-bold">{title}</h3><p className="mt-2 text-sm leading-6 text-muted">{body}</p></div>)}</div>
          </div>
        </section>
        <section id="features" className="mx-auto grid max-w-[1100px] gap-10 px-5 py-16 md:grid-cols-[.8fr_1.2fr] md:items-center md:px-8 md:py-20">
          <div><div className="text-xs font-bold uppercase tracking-[.18em] text-clay">Made for real rooms</div><h2 className="mt-3 text-3xl font-bold leading-tight tracking-tight md:text-4xl">A little interaction changes everything.</h2><p className="mt-4 text-sm leading-6 text-muted">Whether you teach, lead a workshop, or host an event, give every voice a way into the conversation.</p><Button className="mt-6" onClick={() => go("/login")}>Try PollRoom <ArrowRight size={15} /></Button></div>
          <div className="grid gap-3 sm:grid-cols-2">{[
            [<BarChart3 size={18} />, "Live polls", "See a room's response in real time."],
            [<Check size={18} />, "Knowledge checks", "Make quizzes and mark the right answer."],
            [<MessageCircle size={18} />, "Polls and surveys", "Collect audience feedback with quick questions."],
            [<Users size={18} />, "Easy audience access", "A code is all your participants need."],
          ].map(([icon, title, body]) => <div key={String(title)} className="rounded-2xl border border-slate-200 bg-white p-5"><span className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky/65 text-ink">{icon}</span><h3 className="mt-4 text-sm font-bold">{title}</h3><p className="mt-1 text-xs leading-5 text-muted">{body}</p></div>)}</div>
        </section>
        <section id="stories" className="border-y border-slate-200 bg-sand/60 py-16">
          <div className="mx-auto max-w-[1100px] px-5 md:px-8"><div className="mx-auto mb-8 max-w-xl text-center"><div className="text-xs font-bold uppercase tracking-[.18em] text-clay">The room has a voice</div><h2 className="mt-3 text-3xl font-bold tracking-tight">Stories from the people using PollRoom.</h2><p className="mt-3 text-sm leading-6 text-muted">Replace these clearly marked sample cards with approved customer quotes before launch.</p></div>
            <div className="grid gap-4 md:grid-cols-3">{[
              ["“Add a real quote from a teacher about audience participation.”", "Teacher testimonial", "Replace with a verified customer"],
              ["“Add a real quote from a facilitator about live feedback.”", "Workshop host testimonial", "Replace with a verified customer"],
              ["“Add a real quote from an event organizer about Q&A.”", "Event organizer testimonial", "Replace with a verified customer"],
            ].map(([quote, role, attribution]) => <div key={role} className="rounded-2xl border border-slate-200 bg-white p-5"><div className="text-sm leading-6 text-ink-soft">{quote}</div><div className="mt-5 border-t border-slate-100 pt-4"><div className="text-xs font-bold">{role}</div><div className="mt-1 text-[10px] text-muted">{attribution}</div></div></div>)}</div>
          </div>
        </section>
      </main>
      <footer className="bg-ink px-5 py-8 text-white md:px-8"><div className="mx-auto flex max-w-[1100px] flex-wrap items-center justify-between gap-4"><a href="/" className="flex items-center gap-2 font-bold"><span className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/10 text-sky"><Radio size={17} /></span>pollroom.</a><span className="text-xs text-white/55">Make every presentation a two-way conversation.</span><button onClick={() => go("/login")} className="text-xs font-semibold text-sky hover:underline">Sign in with Google</button></div></footer>
    </div>
  );
}

function LoginPage({ notify }: { notify: (toast: Toast) => void }) {
  return <div className="flex min-h-screen items-center justify-center bg-ink px-5 py-10"><div className="w-full max-w-[460px] rounded-[30px] bg-white p-8 text-center panel-shadow md:p-10"><a href="/" className="mx-auto mb-8 flex w-fit items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-ink text-sky"><Radio size={21} /></span><span className="text-xl font-bold">pollroom<span className="text-clay">.</span></span></a><span className="rounded-full bg-sky/60 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-ink">Welcome in</span><h1 className="mt-4 text-3xl font-bold">Your next conversation starts here.</h1><p className="mx-auto mt-3 max-w-xs text-sm leading-6 text-muted">Sign in with your Google account to create a presentation and bring your audience in.</p><div className="mt-7"><GoogleSignIn notify={notify} /></div><div className="mt-6 text-[11px] leading-5 text-muted">By continuing, you agree to use PollRoom responsibly and respect your audience's privacy.</div><button onClick={() => go("/")} className="mt-5 text-xs font-semibold text-clay-dark hover:underline"><ArrowLeft size={13} className="mr-1 inline" /> Back to PollRoom</button></div></div>;
}

function Shell({
  children,
  onCreate,
  workspaceName = "My workspace",
  activeSection = "polls",
  showReviewsLink = false,
}: {
  children: ReactNode;
  onCreate?: () => void;
  workspaceName?: string;
  activeSection?: "polls" | "presentations" | "reviews";
  showReviewsLink?: boolean;
}) {
  const account = (() => {
    try { return JSON.parse(localStorage.getItem("pollroom.user") || "{}") as { name?: string; email?: string }; }
    catch { return {}; }
  })();
  const accountName = account.name || "Your account";
  return (
    <div className="min-h-screen bg-paper text-ink">
      <aside className="fixed inset-y-0 left-0 z-10 hidden w-[248px] flex-col border-r border-slate-200/80 bg-white px-5 py-6 lg:flex">
        <button className="mb-9 flex items-center gap-3 text-left" onClick={() => go("/")}>
          <span className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-ink text-sky"><Radio size={21} strokeWidth={2.2} /></span>
          <span className="text-[20px] font-bold tracking-tight">pollroom<span className="text-clay">.</span></span>
        </button>
        <div className="mb-3 px-3 text-[10px] font-bold uppercase tracking-[.2em] text-muted">Workspace</div>
        <button className="mb-7 flex items-center gap-3 rounded-xl border border-slate-200 bg-paper px-3 py-3 text-left">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky text-xs font-bold text-ink">MW</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{workspaceName}</span>
            <span className="block text-xs text-muted">Free plan</span>
          </span>
          <ChevronDown size={15} className="text-muted" />
        </button>
        <nav className="space-y-1">
          {showReviewsLink && <button onClick={() => go("/reviews")} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold ${activeSection === "reviews" ? "bg-sky/60 text-ink" : "text-ink-soft hover:bg-sand"}`}>
            <Star size={17} /> Reviews
          </button>}
          <button onClick={() => go("/app")} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold ${activeSection === "polls" ? "bg-sky/60 text-ink" : "text-ink-soft hover:bg-sand"}`}>
            <LayoutDashboard size={17} /> Polls &amp; quizzes
          </button>
          <button onClick={() => go("/presentations")} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold ${activeSection === "presentations" ? "bg-sky/60 text-ink" : "text-ink-soft hover:bg-sand"}`}>
            <Presentation size={17} /> Presentations
          </button>
          <button onClick={() => go("/settings")} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-ink-soft hover:bg-sand">
            <Settings2 size={17} /> Settings
          </button>
        </nav>
        <div className="mt-auto">
          {onCreate && <div className="mb-5 rounded-2xl bg-sand p-4">
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold"><Sparkles size={16} className="text-clay" /> Make it interactive</div>
            <p className="mb-3 text-xs leading-5 text-ink-soft">Bring your next big idea to life with a quick audience poll.</p>
            <button onClick={onCreate} className="text-xs font-bold text-clay-dark hover:underline">Create a poll <ArrowRight size={13} className="ml-1 inline" /></button>
          </div>}
          <div className="flex items-center gap-3 border-t border-slate-100 pt-4">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-sky text-xs font-bold text-ink">{accountName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">{accountName}</span>
              <span className="block truncate text-xs text-muted">{account.email || ""}</span>
            </span>
            <button aria-label="Sign out" onClick={() => { localStorage.removeItem("pollroom.token"); localStorage.removeItem("pollroom.user"); go("/"); }} className="rounded-lg p-2 text-muted hover:bg-sand"><LogOut size={16} /></button>
          </div>
        </div>
      </aside>
      <div className="lg:pl-[248px]">
        <header className="sticky top-0 z-[5] flex h-[68px] items-center justify-between border-b border-slate-200/80 bg-paper/95 px-5 backdrop-blur md:px-9">
          <div className="flex items-center gap-2 text-sm text-muted"><span className="lg:hidden font-bold text-ink">pollroom.</span><span className="hidden lg:inline">{workspaceName}</span><span className="text-slate-300">/</span><span className="font-semibold text-ink">Workspace</span></div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" className="px-3" onClick={() => go("/settings")}><Settings2 size={15} /><span className="hidden sm:inline">Settings</span></Button>
            <Button variant="secondary" className="hidden sm:inline-flex" onClick={() => go("/join")}><Users size={16} /> Join a session</Button>
            {onCreate && <Button onClick={onCreate}><Plus size={17} /> <span className="hidden sm:inline">New poll</span><span className="sm:hidden">New</span></Button>}
          </div>
        </header>
        <main className="mx-auto max-w-[1320px] px-5 py-8 md:px-9 md:py-10">{children}</main>
      </div>
    </div>
  );
}

function Dashboard({
  data,
  error,
  onRefresh,
  notify,
  section,
}: {
  data: DashboardData | null;
  error: string;
  onRefresh: () => Promise<void>;
  notify: (toast: Toast) => void;
  section: "polls" | "presentations";
}) {
  const [busy, setBusy] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState<"all" | "poll" | "quiz">("all");
  const [quickImportKind, setQuickImportKind] = useState<"poll" | "quiz">("poll");
  const [quickImportMode, setQuickImportMode] = useState<"paste" | "csv">("paste");
  const [quickImportText, setQuickImportText] = useState("");
  const [quickImportTitle, setQuickImportTitle] = useState("");
  const [quickImportOpen, setQuickImportOpen] = useState(false);
  const csvInput = useRef<HTMLInputElement>(null);
  const presentationInput = useRef<HTMLInputElement>(null);
  const quickImport = readQuickQuestionImport(quickImportText, quickImportMode, quickImportKind);

  function openQuickImport(kind: "poll" | "quiz") {
    setQuickImportKind(kind);
    setQuickImportMode("paste");
    setQuickImportText("");
    setQuickImportTitle("");
    setQuickImportOpen(true);
  }
  function downloadQuickImportSample() {
    const sample = quickImportKind === "quiz"
      ? "question,options,correctAnswer,timerSeconds,basePoints\r\nWhich planet is known as the Red Planet?,Earth|Mars|Venus,Mars,30,1000\r\nWhat is 2 + 2?,3|4|5,4,30,1000\r\n"
      : "question,options\r\nWhich topic should we discuss?,Planning|Design|Delivery\r\nHow was the session?,Great|Okay|Needs work\r\n";
    const url = URL.createObjectURL(new Blob([sample], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `pollroom-${quickImportKind}-sample.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }
  async function importQuickQuestions() {
    if (quickImport.error || !quickImport.items.length) return;
    setBusy(true);
    try {
      const result = await request<{ id: string; questionCount: number }>("/quick-questions/import", {
        method: "POST",
        body: JSON.stringify({ kind: quickImportKind, title: quickImportTitle.trim() || undefined, items: quickImport.items }),
      });
      setQuickImportText("");
      setQuickImportTitle("");
      setQuickImportOpen(false);
      await onRefresh();
      notify({ type: "success", message: `Imported one ${quickImportKind} contest with ${result.questionCount} questions.` });
      go(`/edit/${result.id}`);
    } catch (error) {
      notify({ type: "error", message: error instanceof Error ? error.message : "Could not import these questions." });
    } finally { setBusy(false); }
  }
  async function importPresentation(file: File) {
    setBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const result = await request<{ id: string; title: string; slideCount: number; presentationFormat?: "pptx" }>("/presentations/import", {
        method: "POST",
        body,
      });
      await onRefresh();
      notify({
        type: "success",
        message: result.presentationFormat === "pptx"
          ? `Converted "${result.title}" to PowerPoint with ${result.slideCount} slides.`
          : `Imported "${result.title}" with ${result.slideCount} pages.`,
      });
      go(`/edit/${result.id}`);
    } catch (error) {
      notify({ type: "error", message: error instanceof Error ? error.message : "Could not import this presentation." });
    } finally { setBusy(false); }
  }
  async function createPresentation(kind: "poll" | "quiz" = "poll") {
    setBusy(true);
    try {
      const created = await request<{ id: string }>("/presentations", {
        method: "POST",
        body: JSON.stringify({
          kind,
          title: `Untitled ${kind}`,
          question: "What do you think?",
          options: ["Option one", "Option two", "Option three"],
          quiz: kind === "quiz",
          correctOption: kind === "quiz" ? "Option one" : undefined,
        }),
      });
      go(`/edit/${created.id}`);
    } catch (err) {
      notify({ type: "error", message: err instanceof Error ? err.message : "Could not create presentation." });
    } finally { setBusy(false); }
  }
  async function deletePresentation(item: PresentationRecord) {
    if (!window.confirm(`Remove "${item.title}" from your library? Its session history and results will be preserved.`)) return;
    setBusy(true);
    try {
      await request(`/presentations/${item.id}`, { method: "DELETE" });
      await onRefresh();
      notify({ type: "success", message: "Item removed from your library. Session history is preserved." });
    } catch (error) {
      notify({ type: "error", message: error instanceof Error ? error.message : "Could not remove this item." });
    } finally { setBusy(false); }
  }
  async function launch(presentationId: string) {
    setBusy(true);
    try {
      const result = await request<{ id: string }>(`/presentations/${presentationId}/sessions`, { method: "POST" });
      go(`/present/${result.id}`);
    } catch (err) {
      const sessionId = getSessionId(err);
      if (sessionId) go(`/present/${sessionId}`);
      else notify({ type: "error", message: err instanceof Error ? err.message : "Could not start session." });
    } finally { setBusy(false); }
  }
  if (section === "presentations") {
    const presentations = data?.presentations.filter((item) => item.kind === "presentation") || [];
    return (
      <Shell workspaceName={data?.workspace.name} activeSection="presentations">
        <input
          ref={presentationInput}
          type="file"
          accept=".pdf,.doc,.docx,.rtf,.odt,.ppt,.pptx,.odp,.xls,.xlsx,.ods,.csv,.png,.jpg,.jpeg,.gif,.webp,.svg,.txt,.md,.markdown,.html,.htm,.xml,.json,.js,.jsx,.mjs,.cjs,.ts,.tsx,.vue,.svelte,.css,.scss,.py,.java,.c,.h,.cpp,.hpp,.cs,.go,.rs,.swift,.kt,.kts,.dart,.scala,.r,.lua,.pl,.php,.rb,.sh,.ps1,.yml,.yaml,.toml,.ini,.env,.conf,.tf,.hcl,.graphql,.gql,.proto,.tex,.sql,.log"
          className="hidden"
          aria-label="Upload a PDF, Word, or PowerPoint presentation"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void importPresentation(file);
          }}
        />
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[.18em] text-clay"><Presentation size={14} /> Present and share</div>
            <h1 className="text-3xl font-bold tracking-tight md:text-[38px]">Your presentations</h1>
            <p className="mt-2 text-sm text-muted">Word documents become PowerPoint slides, one slide per page, before you present them.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => go("/app")}><BarChart3 size={15} /> Polls &amp; quizzes</Button>
            <Button disabled={busy} onClick={() => presentationInput.current?.click()}><Upload size={15} /> Upload presentation</Button>
          </div>
        </div>
        {error && <div role="alert" className="mb-6 flex items-center justify-between gap-4 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800"><span>{error} Check your PostgreSQL setup and run <code className="rounded bg-red-100 px-1.5 py-0.5">database/schema.sql</code>.</span><Button variant="secondary" onClick={() => void onRefresh()}>Retry</Button></div>}
        <section className="rounded-[26px] border border-slate-200/80 bg-white p-5 panel-shadow md:p-7">
          <div className="mb-5 flex items-center justify-between gap-3"><div><h2 className="text-lg font-bold">Presentation library</h2><p className="mt-1 text-xs text-muted">Documents stay separate from polls and quizzes.</p></div><span className="rounded-full bg-sky/50 px-3 py-1 text-xs font-semibold">{presentations.length} files</span></div>
          {!data ? <LoadingRows /> : presentations.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-paper p-8 text-center">
              <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-sky/60 text-ink"><Presentation size={22} /></span>
              <h3 className="mt-4 text-sm font-bold">No presentations uploaded yet</h3>
              <p className="mx-auto mt-2 max-w-md text-xs leading-5 text-muted">Word documents become page-image PowerPoint slides. Other Office documents and spreadsheets are converted to PDF by LibreOffice.</p>
              <Button className="mt-4" disabled={busy} onClick={() => presentationInput.current?.click()}><Upload size={15} /> Choose a file</Button>
            </div>
          ) : <div className="space-y-3">
            {presentations.map((item, index) => (
              <article key={item.id} className="flex flex-col gap-4 rounded-2xl border border-slate-100 p-4 transition hover:border-sky-strong/60 hover:bg-paper/75 sm:flex-row sm:items-center">
                <button onClick={() => go(`/edit/${item.id}`)} aria-label={`Open ${item.title}`} className={`soft-grid flex h-[76px] w-full shrink-0 items-center justify-center overflow-hidden rounded-xl sm:w-[112px] ${index % 2 === 0 ? "bg-sky/65" : "bg-sand"}`}><Presentation size={22} className="text-ink" /></button>
                <button onClick={() => go(`/edit/${item.id}`)} className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-bold">{item.title}</span><span className="mt-1 block truncate text-xs text-muted">Document · Edited {formatRelative(item.updatedAt)}</span><span className="mt-3 flex items-center gap-3 text-[11px] font-medium text-muted"><span className="inline-flex items-center gap-1"><Radio size={12} /> {item.sessionCount} sessions</span><span className="inline-flex items-center gap-1"><MessageCircle size={12} /> {item.responseCount} responses</span></span></button>
                <div className="flex shrink-0 gap-2"><Button variant="secondary" className="px-3" onClick={() => go(`/edit/${item.id}`)}><Settings2 size={15} /><span className="hidden md:inline">Open</span></Button><Button variant="clay" className="px-3" disabled={busy} onClick={() => void launch(item.id)}><Play size={15} fill="currentColor" /><span className="hidden md:inline">Present</span></Button><Button variant="secondary" className="px-3 text-red-700 hover:bg-red-50" disabled={busy} aria-label={`Delete ${item.title}`} onClick={() => void deletePresentation(item)}><Trash2 size={15} /><span className="hidden md:inline">Delete</span></Button></div>
              </article>
            ))}
          </div>}
        </section>
      </Shell>
    );
  }
  return (
    <Shell onCreate={() => void createPresentation("poll")} workspaceName={data?.workspace.name}>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[.18em] text-clay"><Sparkles size={14} /> Your audience, in the room</div>
          <h1 className="text-3xl font-bold tracking-tight md:text-[38px]">Make every moment <span className="font-serif italic font-medium text-clay">interactive.</span></h1>
          <p className="mt-2 text-sm text-muted">Create a presentation, invite your audience, and see what they think.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" className="px-3" onClick={() => go("/presentations")}><Presentation size={15} /> Presentations</Button>
          <div className="hidden items-center gap-2 rounded-full bg-sky/55 px-3 py-2 text-xs font-semibold text-ink-soft sm:flex"><span className="h-2 w-2 rounded-full bg-emerald-500" /> Your workspace is ready</div>
        </div>
      </div>

      <div className="mb-8 grid gap-4 sm:grid-cols-3">
        <StatCard label="Polls & quizzes" value={data?.stats.presentationCount ?? "—"} hint="Ready to run" icon={<BarChart3 size={18} />} />
        <StatCard label="Sessions this month" value={data?.stats.sessionsThisMonth ?? "—"} hint="Keep the conversation going" icon={<Radio size={18} />} />
        <StatCard label="People engaged" value={data?.stats.participantsThisMonth ?? "—"} hint="Across all your sessions" icon={<Users size={18} />} />
      </div>

      {error && (
        <div className="mb-6 flex items-center justify-between gap-4 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800">
          <span>{error} Check your PostgreSQL setup and run <code className="rounded bg-red-100 px-1.5 py-0.5">database/schema.sql</code>.</span>
          <Button variant="secondary" onClick={() => void onRefresh()}>Retry</Button>
        </div>
      )}

      <section className="grid gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(300px,.8fr)]">
        <div className="rounded-[26px] border border-slate-200/80 bg-white p-5 panel-shadow md:p-7">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
            <div><h2 className="text-lg font-bold">Your Polls &amp; Quizzes</h2><p className="mt-1 text-xs text-muted">Polls and surveys share one collection; quizzes are separate.</p></div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={busy} className="px-3" onClick={() => void createPresentation("quiz")}><Plus size={14} />Quiz</Button>
              <Button variant="secondary" disabled={busy} className="px-3" onClick={() => void createPresentation("poll")}><Plus size={14} />Poll</Button>
              <Button variant="secondary" disabled={busy} className="px-3" onClick={() => openQuickImport("quiz")}><Upload size={14} />Bulk quiz</Button>
              <Button variant="secondary" disabled={busy} className="px-3" onClick={() => openQuickImport("poll")}><Upload size={14} />Bulk poll</Button>
            </div>
          </div>
          <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Library item types">
            {([
              ["all", "All"],
              ["poll", "Poll/Survey"],
              ["quiz", "Quiz"],
            ] as const).map(([kind, label]) => {
              const items = data?.presentations.filter((item) => item.kind !== "presentation");
              const count = kind === "all" ? items?.length : items?.filter((item) => item.kind === kind).length;
              return <button key={kind} role="tab" aria-selected={libraryFilter === kind} onClick={() => setLibraryFilter(kind)} className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${libraryFilter === kind ? "bg-ink text-white" : "bg-paper text-ink-soft hover:bg-sky/50"}`}>{label}{count !== undefined ? ` (${count})` : ""}</button>;
            })}
          </div>
          {!data ? (
            <LoadingRows />
          ) : data.presentations.filter((item) => item.kind !== "presentation" && (libraryFilter === "all" || item.kind === libraryFilter)).length === 0 ? (
            <EmptyState
              kind={libraryFilter === "all" ? "poll" : libraryFilter}
              onCreate={() => void createPresentation(libraryFilter === "all" ? "poll" : libraryFilter)}
            />
          ) : (
            <div className="space-y-3">
              {data.presentations.filter((item) => item.kind !== "presentation" && (libraryFilter === "all" || item.kind === libraryFilter)).map((item, index) => (
                <article key={item.id} className="group flex flex-col gap-4 rounded-2xl border border-slate-100 p-4 transition hover:border-sky-strong/60 hover:bg-paper/75 sm:flex-row sm:items-center">
                  <button onClick={() => go(`/edit/${item.id}`)} className={`soft-grid flex h-[76px] w-full shrink-0 items-center justify-center overflow-hidden rounded-xl sm:w-[112px] ${index % 2 === 0 ? "bg-sky/65" : "bg-sand"}`}>
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/80 text-ink shadow-sm"><BarChart3 size={19} /></span>
                  </button>
                  <button onClick={() => go(`/edit/${item.id}`)} className="min-w-0 flex-1 text-left">
                    <span className="block truncate text-sm font-bold">{item.title}</span>
                    <span className="mt-1 block truncate text-xs text-muted">{item.kind === "quiz" ? "Quiz" : "Poll/Survey"}{item.description ? ` · ${item.description}` : ""} · Edited {formatRelative(item.updatedAt)}</span>
                    <span className="mt-3 flex items-center gap-3 text-[11px] font-medium text-muted">
                      <span className="inline-flex items-center gap-1"><Radio size={12} /> {item.sessionCount} sessions</span>
                      <span className="inline-flex items-center gap-1"><MessageCircle size={12} /> {item.responseCount} responses</span>
                    </span>
                  </button>
                  <div className="flex shrink-0 gap-2">
                    <Button variant="secondary" className="px-3" onClick={() => go(`/edit/${item.id}`)}><Settings2 size={15} /><span className="hidden md:inline">Edit</span></Button>
                    <Button variant="clay" className="px-3" disabled={busy} onClick={() => void launch(item.id)}><Play size={15} fill="currentColor" /><span className="hidden md:inline">Present</span></Button>
                    <Button variant="secondary" className="px-3 text-red-700 hover:bg-red-50" disabled={busy} aria-label={`Delete ${item.title}`} onClick={() => void deletePresentation(item)}><Trash2 size={15} /><span className="hidden md:inline">Delete</span></Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-6">
          <div className="overflow-hidden rounded-[26px] bg-ink p-6 text-white panel-shadow">
            <div className="mb-5 flex items-center justify-between"><span className="text-xs font-semibold uppercase tracking-[.16em] text-sky-strong">Quick start</span><span className="rounded-full bg-white/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-sky">3 steps</span></div>
            <h2 className="max-w-[260px] text-[23px] font-bold leading-tight">Get your audience involved.</h2>
            <div className="my-5 space-y-3">
              <QuickStep number="01" title="Create your poll" active />
              <QuickStep number="02" title="Share your code" />
              <QuickStep number="03" title="See the room respond" />
            </div>
            <div className="grid grid-cols-2 gap-2"><Button variant="clay" className="w-full justify-center" onClick={() => void createPresentation("poll")}>New poll</Button><Button variant="secondary" className="w-full justify-center" onClick={() => void createPresentation("quiz")}>New quiz</Button></div>
          </div>
          <div className="rounded-[26px] border border-slate-200/80 bg-white p-5 panel-shadow">
            <div className="mb-4 flex items-center justify-between"><div><h2 className="text-sm font-bold">Recent sessions</h2><p className="mt-1 text-xs text-muted">Your latest audience moments.</p></div><Clock3 size={17} className="text-muted" /></div>
            {!data ? <LoadingRows /> : data.sessions.length === 0 ? (
              <p className="rounded-xl bg-paper p-4 text-xs leading-5 text-muted">No sessions yet. Start presenting and your session history will show up here.</p>
            ) : <div className="space-y-1">
              {data.sessions.slice(0, 4).map((session) => (
                <button key={session.id} onClick={() => go(session.status === "ended" ? `/results/${session.id}` : `/present/${session.id}`)} className="flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-paper">
                  <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${session.status === "live" ? "bg-emerald-50 text-emerald-700" : "bg-sand text-clay-dark"}`}>
                    {session.status === "live" ? <Radio size={16} /> : <Presentation size={16} />}
                  </span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold">{session.presentationTitle}</span><span className="mt-1 block text-[11px] text-muted">{session.participantCount} people · {formatRelative(session.startedAt)}</span></span>
                  <span className={`h-2 w-2 rounded-full ${session.status === "live" ? "bg-emerald-500" : session.status === "paused" ? "bg-amber-400" : "bg-slate-300"}`} />
                </button>
              ))}
            </div>}
          </div>
        </div>
      </section>
      {quickImportOpen && <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink/50 p-4" role="dialog" aria-modal="true" aria-labelledby="quick-import-title">
        <div className="w-full max-w-2xl rounded-[26px] bg-white p-5 shadow-2xl md:p-7">
          <div className="flex items-start justify-between gap-4">
            <div><p className="text-xs font-bold uppercase tracking-wider text-clay">Bulk create</p><h2 id="quick-import-title" className="mt-1 text-xl font-bold capitalize">Import a {quickImportKind} contest</h2><p className="mt-1 text-xs text-muted">All imported questions become questions in one {quickImportKind} contest. Import up to 100 at once.</p></div>
            <button type="button" aria-label="Close import" onClick={() => setQuickImportOpen(false)} className="rounded-lg p-2 text-muted hover:bg-paper"><X size={18} /></button>
          </div>
          <div className="mt-5 flex items-center gap-2 border-b border-slate-200">
            <button type="button" onClick={() => setQuickImportMode("paste")} className={`border-b-2 px-3 py-2 text-sm font-semibold ${quickImportMode === "paste" ? "border-clay text-ink" : "border-transparent text-muted"}`}>Copy and paste</button>
            <button type="button" onClick={() => setQuickImportMode("csv")} className={`border-b-2 px-3 py-2 text-sm font-semibold ${quickImportMode === "csv" ? "border-clay text-ink" : "border-transparent text-muted"}`}>Upload CSV</button>
          </div>
          {quickImportMode === "paste" ? <>
            <p className="mt-4 text-xs leading-5 text-muted">Paste one question per line, separating fields with <code className="rounded bg-paper px-1">|</code>. {quickImportKind === "quiz" ? "Put the correct answer last; it must exactly match an option." : "Use at least two answer options."}</p>
            <pre className="mt-2 overflow-auto rounded-xl bg-paper p-3 text-xs leading-5">{quickImportKind === "quiz" ? "Which planet is red? | Earth | Mars | Venus | Mars\nWhat is 2 + 2? | 3 | 4 | 5 | 4" : "Which topic next? | Planning | Design | Delivery\nHow was the session? | Great | Okay | Needs work"}</pre>
          </> : <div className="mt-4 flex flex-wrap items-center gap-2">
            <input ref={csvInput} type="file" accept=".csv,text/csv" className="hidden" onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) void file.text().then(setQuickImportText).catch(() => notify({ type: "error", message: "Could not read the selected CSV file." }));
              event.currentTarget.value = "";
            }} />
            <Button type="button" variant="secondary" onClick={() => csvInput.current?.click()}><Upload size={15} />Choose CSV</Button>
            <Button type="button" variant="secondary" onClick={downloadQuickImportSample}><Download size={15} />Download sample CSV</Button>
            <span className="text-xs text-muted">Columns: question, options (pipe-separated){quickImportKind === "quiz" ? ", correctAnswer, timerSeconds, basePoints" : ""}.</span>
          </div>}
          <label className="mt-4 block text-xs font-semibold text-ink-soft">Contest title <span className="font-normal text-muted">(optional)</span><input value={quickImportTitle} onChange={(event) => setQuickImportTitle(event.target.value)} maxLength={160} placeholder={`Imported ${quickImportKind} contest`} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-normal text-ink outline-none focus:border-sky-strong" /></label>
          <textarea value={quickImportText} onChange={(event) => setQuickImportText(event.target.value)} rows={8} aria-label={quickImportMode === "paste" ? "Paste questions" : "CSV contents"} placeholder={quickImportMode === "paste" ? "Paste one question per line…" : "Choose a CSV, or paste its contents here…"} className="mt-4 w-full resize-y rounded-xl border border-slate-200 p-3 font-mono text-xs leading-5 outline-none focus:border-sky-strong" />
          {quickImport.error ? <p role="alert" className="mt-2 text-xs font-medium text-red-700">{quickImport.error}</p> : quickImport.items.length > 0 && <p className="mt-2 text-xs font-semibold text-emerald-700">{quickImport.items.length} valid {quickImportKind}{quickImport.items.length === 1 ? "" : "s"} ready to import.</p>}
          <div className="mt-5 flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setQuickImportOpen(false)}>Cancel</Button>
            <Button type="button" disabled={busy || Boolean(quickImport.error) || !quickImport.items.length} onClick={() => void importQuickQuestions()}>{busy ? <LoaderCircle size={16} className="animate-spin" /> : <Upload size={15} />}Import {quickImportKind} contest ({quickImport.items.length})</Button>
          </div>
        </div>
      </div>}
    </Shell>
  );
}

function StatCard({ label, value, hint, icon }: { label: string; value: number | string; hint: string; icon: ReactNode }) {
  return (
    <div className="flex items-center gap-4 rounded-2xl border border-slate-200/80 bg-white p-4 panel-shadow">
      <span className="flex h-11 w-11 items-center justify-center rounded-[14px] bg-sky/65 text-ink">{icon}</span>
      <div className="min-w-0"><div className="text-[11px] font-semibold text-muted">{label}</div><div className="mt-0.5 flex items-baseline gap-2"><span className="text-[24px] font-bold leading-none">{value}</span><span className="truncate text-[10px] text-muted">{hint}</span></div></div>
    </div>
  );
}

function QuickStep({ number, title, active = false }: { number: string; title: string; active?: boolean }) {
  return <div className="flex items-center gap-3"><span className={`flex h-8 w-8 items-center justify-center rounded-full text-[10px] font-bold ${active ? "bg-sky text-ink" : "border border-white/20 text-white/55"}`}>{number}</span><span className={`text-sm ${active ? "font-semibold text-white" : "text-white/65"}`}>{title}</span></div>;
}

function LoadingRows() {
  return <div className="space-y-3" aria-label="Loading"><div className="h-20 animate-pulse rounded-2xl bg-sand" /><div className="h-20 animate-pulse rounded-2xl bg-sand/70" /></div>;
}

function EmptyState({ onCreate, kind = "poll" }: { onCreate: () => void; kind?: "poll" | "quiz" }) {
  return <div className="rounded-2xl border border-dashed border-slate-300 bg-paper px-5 py-10 text-center"><div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-sky text-ink"><BarChart3 size={22} /></div><h3 className="mt-4 font-bold">{kind === "poll" ? "No polls or surveys yet." : "No quizzes yet."}</h3><p className="mt-1 text-sm text-muted">Create one and invite your audience to join in.</p><Button className="mt-5 capitalize" onClick={onCreate}><Plus size={16} />Create {kind === "poll" ? "poll/survey" : "quiz"}</Button></div>;
}

function DocumentPreview({
  presentationId,
  slideId,
  title,
  settings,
}: {
  presentationId: string;
  slideId: string;
  title: string;
  settings: Slide["settings"];
}) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    const token = localStorage.getItem("pollroom.token");
    fetch(`/api/presentations/${presentationId}/slides/${slideId}/document`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }).then(async (response) => {
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Could not load this document page.");
      }
      return response.blob();
    }).then((blob) => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch((err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : "Could not load this document page.");
    });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [presentationId, slideId]);
  if (error) return <p role="alert" className="mt-5 rounded-xl bg-red-50 p-4 text-sm text-red-700">{error}</p>;
  return url
    ? <UniversalDocumentViewer
      url={url}
      title={title}
      filename={settings.filename || title}
      renderType={settings.renderType || "pdf"}
      mimeType={settings.mimeType || "application/pdf"}
      originalUrl={`/api/presentations/${presentationId}/slides/${slideId}/original`}
      powerpointUrl={settings.presentationFormat === "pptx" ? `/api/presentations/${presentationId}/slides/${slideId}/powerpoint` : undefined}
      pageNumber={settings.pdfPage || 1}
      pageCount={settings.pdfPageCount}
      sheetNames={settings.sheetNames}
      className="mt-5"
    />
    : <div className="mt-5 h-[55vh] animate-pulse rounded-xl bg-sand" aria-label="Loading document preview" />;
}

function PdfPageViewer({
  url,
  title,
  className = "",
  pageNumber = 1,
  pageCount,
  onPageChange,
  sheetNames,
  onDownload,
  downloading = false,
  onDownloadPowerPoint,
  downloadingPowerPoint = false,
  heightClass = "h-[min(72vh,900px)] min-h-[420px]",
}: {
  url: string;
  title: string;
  className?: string;
  pageNumber?: number;
  pageCount?: number;
  onPageChange?: (page: number) => void;
  sheetNames?: string[];
  onDownload?: () => void;
  downloading?: boolean;
  onDownloadPowerPoint?: () => void;
  downloadingPowerPoint?: boolean;
  heightClass?: string;
}) {
  const shellRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activeRenderTaskRef = useRef<RenderTask | null>(null);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [loadedPageCount, setLoadedPageCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingProgress, setLoadingProgress] = useState(0);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState("");
  const [zoomMultiplier, setZoomMultiplier] = useState(1);
  const [fitMode, setFitMode] = useState<"page" | "width">("page");
  const [zoomPercent, setZoomPercent] = useState(100);
  const [fullscreen, setFullscreen] = useState(false);
  const [retry, setRetry] = useState(0);
  const totalPages = pageCount ?? loadedPageCount;
  const canNavigate = Boolean(onPageChange && pageCount && pageCount > 1);

  useEffect(() => {
    let active = true;
    let loadingTask: PDFDocumentLoadingTask | null = null;
    setPage(null);
    setError("");
    setLoading(true);
    setLoadingProgress(0);
    setLoadedPageCount(0);
    const load = async () => {
      try {
        const pdfjsLib = await import("pdfjs-dist");
        pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
        const task = pdfjsLib.getDocument({ url, disableFontFace: true });
        loadingTask = task;
        task.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
          if (active && total > 0) setLoadingProgress(Math.min(100, Math.round((loaded / total) * 100)));
        };
        const document = await task.promise;
        const requestedPage = Math.max(1, Math.min(pageNumber, document.numPages));
        const selectedPage = await document.getPage(requestedPage);
        if (!active) return;
        setLoadedPageCount(document.numPages);
        setPage(selectedPage);
        setLoading(false);
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : "Could not load this document. Check your connection and retry.");
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      active = false;
      void loadingTask?.destroy();
    };
  }, [url, pageNumber, retry]);

  useEffect(() => {
    if (!page || error) return;
    let disposed = false;
    let renderQueued = false;
    const viewportElement = viewportRef.current;
    const canvas = canvasRef.current;
    if (!viewportElement || !canvas) return;
    const render = () => {
      if (disposed) return;
      const activeRenderTask = activeRenderTaskRef.current;
      if (activeRenderTask) {
        renderQueued = true;
        activeRenderTask.cancel();
        void activeRenderTask.promise.catch(() => undefined).finally(() => {
          if (activeRenderTaskRef.current === activeRenderTask) activeRenderTaskRef.current = null;
          if (!disposed && renderQueued) {
            renderQueued = false;
            render();
          }
        });
        return;
      }
      const availableWidth = Math.max(100, viewportElement.clientWidth - 32);
      const availableHeight = Math.max(100, viewportElement.clientHeight - 32);
      const baseViewport = page.getViewport({ scale: 1 });
      const widthScale = availableWidth / baseViewport.width;
      const fitScale = fitMode === "width"
        ? widthScale
        : Math.min(widthScale, availableHeight / baseViewport.height);
      const scale = Math.max(0.2, Math.min(8, fitScale * zoomMultiplier));
      const viewport = page.getViewport({ scale });
      const maxCanvasPixels = 20 * 1024 * 1024;
      const maxCanvasEdge = 28000;
      const outputScale = Math.max(0.1, Math.min(
        window.devicePixelRatio || 1,
        3,
        Math.sqrt(maxCanvasPixels / (viewport.width * viewport.height)),
        maxCanvasEdge / viewport.width,
        maxCanvasEdge / viewport.height,
      ));
      canvas.width = Math.ceil(viewport.width * outputScale);
      canvas.height = Math.ceil(viewport.height * outputScale);
      canvas.style.width = `${Math.ceil(viewport.width)}px`;
      canvas.style.height = `${Math.ceil(viewport.height)}px`;
      const context = canvas.getContext("2d");
      if (!context) {
        setError("Could not initialize the document viewer. Try reloading this page.");
        return;
      }
      setRendering(true);
      const task = page.render({
        canvasContext: context,
        viewport,
        canvas,
        transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
      });
      activeRenderTaskRef.current = task;
      setZoomPercent(Math.round(scale * 100));
      void task.promise.catch((renderError: unknown) => {
        if (!disposed && !(renderError instanceof Error && renderError.name === "RenderingCancelledException")) {
          setError(renderError instanceof Error ? renderError.message : "Could not render this document page.");
        }
      }).finally(() => {
        if (activeRenderTaskRef.current === task) activeRenderTaskRef.current = null;
        if (disposed) return;
        setRendering(false);
        if (renderQueued) {
          renderQueued = false;
          render();
        }
      });
    };
    const resizeObserver = new ResizeObserver(render);
    resizeObserver.observe(viewportElement);
    render();
    return () => {
      disposed = true;
      resizeObserver.disconnect();
      activeRenderTaskRef.current?.cancel();
    };
  }, [page, fitMode, zoomMultiplier, error]);

  useEffect(() => {
    const onFullscreenChange = () => setFullscreen(document.fullscreenElement === shellRef.current);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === shellRef.current) await document.exitFullscreen();
      else await shellRef.current?.requestFullscreen();
    } catch (fullscreenError) {
      setError(fullscreenError instanceof Error ? fullscreenError.message : "Fullscreen is not available in this browser.");
    }
  }

  return <div ref={shellRef} className={`flex w-full flex-col overflow-hidden rounded-xl border border-slate-300 bg-slate-900 text-white ${heightClass} ${fullscreen ? "h-screen max-h-none rounded-none" : ""} ${className}`} aria-label={`${title} document viewer`}>
    <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-slate-800 px-2 py-2 sm:px-3">
      <div className="flex items-center gap-1">
        {totalPages > 0 && <>
          {canNavigate && <button type="button" aria-label="Previous document page" title="Previous page" disabled={pageNumber <= 1} onClick={() => onPageChange?.(pageNumber - 1)} className="rounded-lg p-2 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"><ArrowLeft size={16} /></button>}
          <span className="min-w-[74px] text-center text-xs tabular-nums">{pageNumber} / {totalPages}</span>
          {canNavigate && <button type="button" aria-label="Next document page" title="Next page" disabled={pageNumber >= totalPages} onClick={() => onPageChange?.(pageNumber + 1)} className="rounded-lg p-2 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"><ArrowRight size={16} /></button>}
          {canNavigate && <span className="mx-1 h-5 w-px bg-white/15" />}
        </>}
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => setZoomMultiplier((value) => Math.max(0.25, Math.round((value / 1.2) * 100) / 100))} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-40" disabled={zoomMultiplier <= 0.25}><ZoomOut size={16} /></button>
        <span className="min-w-[48px] text-center text-xs tabular-nums">{zoomPercent}%</span>
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => setZoomMultiplier((value) => Math.min(4, Math.round((value * 1.2) * 100) / 100))} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-40" disabled={zoomMultiplier >= 4}><ZoomIn size={16} /></button>
      </div>
      <div className="flex items-center gap-1">
        {canNavigate && sheetNames?.length === pageCount && <label className="flex items-center gap-1.5 text-[11px]"><span className="sr-only">Worksheet</span><select aria-label="Select worksheet" value={pageNumber} onChange={(event) => onPageChange?.(Number(event.target.value))} className="max-w-32 rounded-lg border border-white/15 bg-slate-800 px-2 py-1.5 text-white sm:max-w-44">{sheetNames?.map((name, index) => <option key={`${name}-${index}`} value={index + 1}>{name}</option>)}</select></label>}
        <button type="button" onClick={() => { setFitMode("width"); setZoomMultiplier(1); }} className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium hover:bg-white/10 ${fitMode === "width" && zoomMultiplier === 1 ? "bg-white/10" : ""}`}>Fit width</button>
        <button type="button" onClick={() => { setFitMode("page"); setZoomMultiplier(1); }} className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium hover:bg-white/10 ${fitMode === "page" && zoomMultiplier === 1 ? "bg-white/10" : ""}`}>Fit page</button>
        <button type="button" aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"} title={fullscreen ? "Exit fullscreen" : "Fullscreen"} onClick={() => void toggleFullscreen()} className="rounded-lg p-2 hover:bg-white/10">{fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
        {onDownloadPowerPoint && <button type="button" aria-label="Download converted PowerPoint" title="Download converted PowerPoint" disabled={downloadingPowerPoint} onClick={onDownloadPowerPoint} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-50">{downloadingPowerPoint ? <LoaderCircle size={16} className="animate-spin" /> : <Presentation size={16} />}</button>}
        {onDownload && <button type="button" aria-label="Download original file" title="Download original file" disabled={downloading} onClick={onDownload} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-50">{downloading ? <LoaderCircle size={16} className="animate-spin" /> : <Download size={16} />}</button>}
      </div>
    </div>
    <div ref={viewportRef} className="relative min-h-0 flex-1 overflow-auto bg-slate-900">
      <div className="flex min-h-full min-w-full items-center justify-center p-3">
        <canvas ref={canvasRef} className="bg-white shadow-2xl" />
      </div>
      {(loading || rendering) && <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-900/70 text-sm text-white"><span className="flex items-center"><LoaderCircle size={18} className="mr-2 animate-spin" />{loading ? loadingProgress ? `Loading document… ${loadingProgress}%` : "Loading document…" : "Rendering page…"}</span>{loading && loadingProgress > 0 && <span className="h-1 w-48 overflow-hidden rounded-full bg-white/20"><span className="block h-full bg-sky-300 transition-[width]" style={{ width: `${loadingProgress}%` }} /></span>}</div>}
      {error && <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-900/95 p-6 text-center"><p className="max-w-lg text-sm text-red-200">{error}</p><button type="button" onClick={() => setRetry((value) => value + 1)} className="rounded-lg bg-white/10 px-4 py-2 text-xs font-semibold hover:bg-white/20">Retry loading page</button></div>}
    </div>
  </div>;
}

function UniversalDocumentViewer({
  url,
  originalUrl,
  powerpointUrl,
  title,
  filename,
  renderType,
  mimeType,
  pageNumber = 1,
  pageCount = 1,
  sheetNames,
  onPageChange,
  className = "",
  heightClass,
}: {
  url: string;
  originalUrl: string;
  powerpointUrl?: string;
  title: string;
  filename: string;
  renderType: "pdf" | "image" | "text";
  mimeType: string;
  pageNumber?: number;
  pageCount?: number;
  sheetNames?: string[];
  onPageChange?: (page: number) => void;
  className?: string;
  heightClass?: string;
}) {
  const [downloading, setDownloading] = useState(false);
  const [downloadingPowerPoint, setDownloadingPowerPoint] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [powerPointDownloadError, setPowerPointDownloadError] = useState("");

  async function downloadOriginal() {
    setDownloading(true);
    setDownloadError("");
    try {
      const token = localStorage.getItem("pollroom.token");
      const response = await fetch(originalUrl, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Could not download the original file.");
      }
      const blobUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : "Could not download the original file.");
    } finally { setDownloading(false); }
  }

  async function downloadPowerPoint() {
    if (!powerpointUrl) return;
    setDownloadingPowerPoint(true);
    setPowerPointDownloadError("");
    try {
      const token = localStorage.getItem("pollroom.token");
      const response = await fetch(powerpointUrl, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Could not download the converted PowerPoint.");
      }
      const blobUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = `${filename.replace(/\.[^.]+$/, "")}.pptx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    } catch (error) {
      setPowerPointDownloadError(error instanceof Error ? error.message : "Could not download the converted PowerPoint.");
    } finally { setDownloadingPowerPoint(false); }
  }

  const downloadButton = {
    onDownload: () => void downloadOriginal(),
    downloading,
    onDownloadPowerPoint: powerpointUrl ? () => void downloadPowerPoint() : undefined,
    downloadingPowerPoint,
  };
  const height = heightClass || "h-[min(72vh,900px)] min-h-[420px]";
  return <div className={className}>
    {renderType === "pdf" ? <PdfPageViewer
      url={url}
      title={title}
      pageNumber={pageNumber}
      pageCount={pageCount}
      onPageChange={onPageChange}
      sheetNames={sheetNames}
      heightClass={height}
      {...downloadButton}
    /> : renderType === "image" ? <ImageFileViewer
      url={url}
      title={title}
      mimeType={mimeType}
      heightClass={height}
      {...downloadButton}
    /> : renderType === "text" ? <TextFileViewer
      url={url}
      title={title}
      mimeType={mimeType}
      heightClass={height}
      {...downloadButton}
    /> : <div role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">This file type cannot be rendered safely.</div>}
    {downloadError && <p role="alert" className="mt-2 text-xs text-red-700">{downloadError}</p>}
    {powerPointDownloadError && <p role="alert" className="mt-2 text-xs text-red-700">{powerPointDownloadError}</p>}
  </div>;
}

function ImageFileViewer({
  url,
  title,
  mimeType,
  heightClass,
  onDownload,
  downloading,
}: {
  url: string;
  title: string;
  mimeType: string;
  heightClass: string;
  onDownload: () => void;
  downloading: boolean;
}) {
  const shellRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [zoomMultiplier, setZoomMultiplier] = useState(1);
  const [fitMode, setFitMode] = useState<"page" | "width">("page");
  const [fullscreen, setFullscreen] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewportSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    setViewportSize({ width: element.clientWidth, height: element.clientHeight });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const updateFullscreen = () => setFullscreen(document.fullscreenElement === shellRef.current);
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () => document.removeEventListener("fullscreenchange", updateFullscreen);
  }, []);
  useEffect(() => {
    setNaturalSize({ width: 0, height: 0 });
    setError("");
  }, [url, retry]);

  const baseScale = naturalSize.width && naturalSize.height && viewportSize.width && viewportSize.height
    ? fitMode === "width"
      ? Math.max(0.1, (viewportSize.width - 32) / naturalSize.width)
      : Math.max(0.1, Math.min((viewportSize.width - 32) / naturalSize.width, (viewportSize.height - 32) / naturalSize.height))
    : 1;
  const scale = baseScale * zoomMultiplier;

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === shellRef.current) await document.exitFullscreen();
      else await shellRef.current?.requestFullscreen();
    } catch (fullscreenError) {
      setError(fullscreenError instanceof Error ? fullscreenError.message : "Fullscreen is not available in this browser.");
    }
  }

  return <div ref={shellRef} className={`flex w-full flex-col overflow-hidden rounded-xl border border-slate-300 bg-slate-900 text-white ${heightClass} ${fullscreen ? "h-screen max-h-none rounded-none" : ""}`} aria-label={`${title} image viewer`}>
    <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-slate-800 px-2 py-2 sm:px-3">
      <div className="flex items-center gap-1">
        <button type="button" aria-label="Zoom out" disabled={zoomMultiplier <= 0.25} onClick={() => setZoomMultiplier((value) => Math.max(0.25, Math.round((value / 1.2) * 100) / 100))} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-40"><ZoomOut size={16} /></button>
        <span className="min-w-[48px] text-center text-xs tabular-nums">{Math.round(scale * 100)}%</span>
        <button type="button" aria-label="Zoom in" disabled={zoomMultiplier >= 4} onClick={() => setZoomMultiplier((value) => Math.min(4, Math.round((value * 1.2) * 100) / 100))} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-40"><ZoomIn size={16} /></button>
      </div>
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => { setFitMode("width"); setZoomMultiplier(1); }} className="rounded-lg px-2.5 py-1.5 text-[11px] font-medium hover:bg-white/10">Fit width</button>
        <button type="button" onClick={() => { setFitMode("page"); setZoomMultiplier(1); }} className="rounded-lg px-2.5 py-1.5 text-[11px] font-medium hover:bg-white/10">Fit page</button>
        <button type="button" aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"} onClick={() => void toggleFullscreen()} className="rounded-lg p-2 hover:bg-white/10">{fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
        <button type="button" aria-label="Download original file" disabled={downloading} onClick={onDownload} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-50">{downloading ? <LoaderCircle size={16} className="animate-spin" /> : <Download size={16} />}</button>
      </div>
    </div>
    <div ref={viewportRef} className="relative min-h-0 flex-1 overflow-auto bg-slate-900">
      <div className="flex min-h-full min-w-full items-center justify-center p-4">
        <img
          key={`${url}-${retry}`}
          src={url}
          alt={title}
          draggable={false}
          onLoad={(event) => {
            setNaturalSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight });
            setError("");
          }}
          onError={() => setError("The image could not be loaded. Check the file or your connection, then retry.")}
          style={naturalSize.width ? { width: Math.round(naturalSize.width * scale), height: Math.round(naturalSize.height * scale), maxWidth: "none", maxHeight: "none" } : undefined}
          className="shrink-0 bg-white object-contain shadow-2xl"
        />
      </div>
      {(error || (naturalSize.width === 0)) && <div role={error ? "alert" : "status"} className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-900/90 p-6 text-center">
        {error ? <><p className="text-sm text-red-200">{error}</p><button type="button" onClick={() => { setError(""); setRetry((value) => value + 1); }} className="rounded-lg bg-white/10 px-4 py-2 text-xs font-semibold hover:bg-white/20">Retry</button></> : <span className="flex items-center text-sm"><LoaderCircle size={18} className="mr-2 animate-spin" />Loading image ({mimeType})…</span>}
      </div>}
    </div>
  </div>;
}

function TextFileViewer({
  url,
  title,
  mimeType,
  heightClass,
  onDownload,
  downloading,
}: {
  url: string;
  title: string;
  mimeType: string;
  heightClass: string;
  onDownload: () => void;
  downloading: boolean;
}) {
  const shellRef = useRef<HTMLDivElement>(null);
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [zoomMultiplier, setZoomMultiplier] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch(url, { signal: controller.signal }).then(async (response) => {
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Could not load this file.");
      }
      return response.text();
    }).then((text) => {
      setContent(text);
      setLoading(false);
    }).catch((loadError: unknown) => {
      if (controller.signal.aborted) return;
      setError(loadError instanceof Error ? loadError.message : "Could not load this file.");
      setLoading(false);
    });
    return () => controller.abort();
  }, [url]);
  useEffect(() => {
    const updateFullscreen = () => setFullscreen(document.fullscreenElement === shellRef.current);
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () => document.removeEventListener("fullscreenchange", updateFullscreen);
  }, []);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === shellRef.current) await document.exitFullscreen();
      else await shellRef.current?.requestFullscreen();
    } catch (fullscreenError) {
      setError(fullscreenError instanceof Error ? fullscreenError.message : "Fullscreen is not available in this browser.");
    }
  }

  return <div ref={shellRef} className={`flex w-full flex-col overflow-hidden rounded-xl border border-slate-300 bg-slate-900 text-white ${heightClass} ${fullscreen ? "h-screen max-h-none rounded-none" : ""}`} aria-label={`${title} text viewer`}>
    <div className="flex min-h-12 items-center justify-between border-b border-white/10 bg-slate-800 px-2 py-2 sm:px-3">
      <div className="flex items-center gap-1">
        <button type="button" aria-label="Zoom out" disabled={zoomMultiplier <= 0.7} onClick={() => setZoomMultiplier((value) => Math.max(0.7, Math.round((value / 1.15) * 100) / 100))} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-40"><ZoomOut size={16} /></button>
        <span className="min-w-[48px] text-center text-xs tabular-nums">{Math.round(zoomMultiplier * 100)}%</span>
        <button type="button" aria-label="Zoom in" disabled={zoomMultiplier >= 2.5} onClick={() => setZoomMultiplier((value) => Math.min(2.5, Math.round((value * 1.15) * 100) / 100))} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-40"><ZoomIn size={16} /></button>
      </div>
      <div className="flex items-center gap-1">
        <span className="hidden max-w-[180px] truncate text-[10px] text-white/55 sm:inline">{mimeType}</span>
        <button type="button" aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"} onClick={() => void toggleFullscreen()} className="rounded-lg p-2 hover:bg-white/10">{fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
        <button type="button" aria-label="Download original file" disabled={downloading} onClick={onDownload} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-50">{downloading ? <LoaderCircle size={16} className="animate-spin" /> : <Download size={16} />}</button>
      </div>
    </div>
    <div className="relative min-h-0 flex-1 overflow-auto bg-slate-900 p-4 sm:p-6">
      <pre className="m-0 min-h-full whitespace-pre font-mono leading-relaxed text-slate-100" style={{ fontSize: `${14 * zoomMultiplier}px` }}>{content}</pre>
      {(loading || error) && <div role={error ? "alert" : "status"} className="absolute inset-0 flex items-center justify-center bg-slate-900/90 p-6 text-center text-sm">
        {error ? <p className="text-red-200">{error}</p> : <span className="flex items-center"><LoaderCircle size={18} className="mr-2 animate-spin" />Loading file contents…</span>}
      </div>}
    </div>
  </div>;
}

function ResultsPage({ data }: { data: DashboardData | null }) {
  const [resultsFilter, setResultsFilter] = useState<"poll" | "quiz">("poll");
  const visibleSessions = (data?.sessions || []).filter((session) =>
    resultsFilter === "quiz"
      ? session.presentationKind === "quiz"
      : session.presentationKind === "poll" || !session.presentationKind,
  );
  return (
    <Shell workspaceName={data?.workspace.name}>
      <div className="mb-7"><div className="text-xs font-bold uppercase tracking-[.16em] text-clay">Audience insights</div><h1 className="mt-2 text-3xl font-bold tracking-tight">Poll &amp; quiz results</h1><p className="mt-2 text-sm text-muted">Review results separately by activity type.</p></div>
      <div className="rounded-[26px] border border-slate-200 bg-white p-5 panel-shadow md:p-7">
        <div className="mb-5 flex gap-2" role="tablist" aria-label="Filter results by activity">
          {(["poll", "quiz"] as const).map((kind) => <button key={kind} role="tab" aria-selected={resultsFilter === kind} onClick={() => setResultsFilter(kind)} className={`rounded-full px-4 py-2 text-sm font-semibold ${resultsFilter === kind ? "bg-ink text-white" : "bg-paper text-ink-soft hover:bg-sky/50"}`}>{kind === "poll" ? "Poll/Survey" : "Quizzes"}</button>)}
        </div>
        {!data ? <LoadingRows /> : visibleSessions.length === 0 ? (
          <p className="rounded-xl bg-paper p-5 text-sm text-muted">No {resultsFilter === "poll" ? "poll/survey" : "quiz"} sessions yet.</p>
        ) : <div className="space-y-3">{visibleSessions.map((session) => <button key={session.id} onClick={() => go(`/results/${session.id}`)} className="flex w-full items-center gap-4 rounded-2xl border border-slate-100 p-4 text-left hover:border-sky-strong hover:bg-paper"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky/60"><BarChart3 size={18} /></span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{session.presentationTitle}</span><span className="mt-1 block text-xs text-muted">{formatRelative(session.startedAt)} · {session.participantCount} participants · {session.responseCount} answers</span></span><span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase ${session.status === "live" ? "bg-emerald-50 text-emerald-700" : "bg-sand text-ink-soft"}`}>{session.status}</span><ArrowRight size={16} className="text-muted" /></button>)}</div>}
      </div>
    </Shell>
  );
}

function ReviewsDashboard({
  data,
  error,
  onRefresh,
}: {
  data: DashboardData | null;
  error: string;
  onRefresh: () => Promise<void>;
}) {
  const reviewForms = data?.presentations.filter((item) => item.kind === "poll" || item.kind === "quiz") || [];
  const reviewSessions = data?.sessions.filter((session) =>
    session.presentationKind === "poll" || session.presentationKind === "quiz" || !session.presentationKind,
  ) || [];
  const responseCount = reviewForms.reduce((sum, item) => sum + item.responseCount, 0);

  return (
    <Shell workspaceName={data?.workspace.name} activeSection="reviews" showReviewsLink>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[.18em] text-clay"><Star size={14} /> Customer feedback</div>
          <h1 className="text-3xl font-bold tracking-tight md:text-[38px]">Reviews Dashboard</h1>
          <p className="mt-2 text-sm text-muted">Manage review sessions, collect feedback, and explore audience responses.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => go("/results")}><BarChart3 size={15} /> Review responses</Button>
          <Button onClick={() => go("/app")}><Plus size={16} /> Create review session</Button>
        </div>
      </div>
      {error && <div role="alert" className="mb-6 flex items-center justify-between gap-4 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800"><span>{error}</span><Button variant="secondary" onClick={() => void onRefresh()}>Retry</Button></div>}
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { label: "Review activities", value: data ? reviewForms.length : "—", icon: <MessageCircle size={18} />, tint: "bg-sky/60" },
          { label: "Sessions this month", value: data?.stats.sessionsThisMonth ?? "—", icon: <Users size={18} />, tint: "bg-emerald-100" },
          { label: "Responses collected", value: data ? responseCount : "—", icon: <BarChart3 size={18} />, tint: "bg-sand" },
        ].map((item) => <article key={item.label} className="rounded-2xl border border-slate-200 bg-white p-5 panel-shadow"><div className="flex items-center justify-between"><span className="text-xs font-semibold text-muted">{item.label}</span><span className={`flex h-9 w-9 items-center justify-center rounded-xl ${item.tint}`}>{item.icon}</span></div><div className="mt-3 text-2xl font-bold">{item.value}</div></article>)}
      </div>
      <div className="mt-6 grid gap-5 xl:grid-cols-[1.25fr_.75fr]">
        <section className="rounded-[26px] border border-slate-200 bg-white p-5 panel-shadow md:p-7">
          <div className="mb-5 flex items-center justify-between gap-3"><div><h2 className="text-lg font-bold">Recent review sessions</h2><p className="mt-1 text-xs text-muted">Open a session to review its responses and results.</p></div><span className="rounded-full bg-sky/50 px-3 py-1 text-xs font-semibold">{reviewSessions.length} sessions</span></div>
          {!data ? <LoadingRows /> : reviewSessions.length ? <div className="divide-y divide-slate-100">{reviewSessions.slice(0, 8).map((session) => <button key={session.id} onClick={() => go(`/results/${session.id}`)} className="flex w-full items-center gap-4 py-4 text-left hover:bg-paper/70">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-sky/60"><BarChart3 size={18} /></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{session.presentationTitle}</span><span className="mt-1 block text-xs text-muted">{session.startedAt ? new Date(session.startedAt).toLocaleString() : "Recently created"} · {session.participantCount} participants · {session.responseCount} responses</span></span>
            <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase ${session.status === "live" ? "bg-emerald-50 text-emerald-700" : "bg-sand text-ink-soft"}`}>{session.status}</span><ArrowRight size={16} className="shrink-0 text-muted" />
          </button>)}</div> : <div className="rounded-2xl border border-dashed border-slate-300 bg-paper p-8 text-center"><h3 className="text-sm font-bold">No review sessions yet</h3><p className="mt-2 text-xs leading-5 text-muted">Create a poll or quiz to collect your first round of feedback.</p><Button className="mt-4" onClick={() => go("/app")}><Plus size={15} /> Create a review session</Button></div>}
        </section>
        <section className="rounded-[26px] border border-slate-200 bg-white p-5 panel-shadow md:p-7">
          <div className="mb-5"><h2 className="text-lg font-bold">Review activities</h2><p className="mt-1 text-xs text-muted">Your existing polls and quizzes are available here.</p></div>
          {!data ? <LoadingRows /> : reviewForms.length ? <div className="space-y-2">{reviewForms.slice(0, 6).map((item) => <button key={item.id} onClick={() => go(`/edit/${item.id}`)} className="flex w-full items-center gap-3 rounded-xl border border-slate-100 p-3 text-left hover:border-sky-strong hover:bg-paper"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky/60">{item.kind === "quiz" ? <Check size={17} /> : <MessageCircle size={17} />}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{item.title}</span><span className="mt-1 block text-xs capitalize text-muted">{item.kind} · {item.sessionCount} sessions · {item.responseCount} responses</span></span><ArrowRight size={15} className="text-muted" /></button>)}</div> : <p className="rounded-xl bg-paper p-4 text-sm text-muted">Create a poll or quiz to start managing review activities.</p>}
        </section>
      </div>
    </Shell>
  );
}

function SessionResults({ sessionId }: { sessionId: string }) {
  const [session, setSession] = useState<SessionRecord | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    request<SessionRecord>(`/sessions/${sessionId}`).then(setSession).catch((err) => setError(err instanceof Error ? err.message : "Could not load these results."));
  }, [sessionId]);
  if (!localStorage.getItem("pollroom.token")) {
    return <CenteredState title="Sign in to see results" body="Session reports are available to the presentation owner." action="Sign in" onAction={() => go("/login")} />;
  }
  if (error) return <CenteredState title="Results are unavailable" body={error} action="Back to results" onAction={() => go("/results")} />;
  if (!session) return <CenteredLoading />;
  return (
    <div className="min-h-screen bg-paper px-5 py-8 md:px-10">
      <div className="mx-auto max-w-[980px]">
        <button onClick={() => go("/results")} className="mb-6 flex items-center gap-2 text-sm font-semibold text-ink-soft hover:text-clay-dark"><ArrowLeft size={16} /> All results</button>
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4"><div><div className="text-xs font-bold uppercase tracking-[.16em] text-clay">Session report</div><h1 className="mt-2 text-3xl font-bold">{session.presentationTitle}</h1><p className="mt-2 text-sm text-muted">Join code {session.joinCode} · {session.participantCount} participants · {session.responseCount} answers</p></div>{session.status !== "ended" && <Button onClick={() => go(`/present/${session.id}`)}><Radio size={15} /> Open live session</Button>}</div>
        <div className="space-y-5">{(session.slides || []).map((slide, index) => {
          const options = slide.settings.options || [];
          const total = slide.responseCount || 0;
          return <section key={slide.id} className="rounded-[24px] border border-slate-200 bg-white p-5 panel-shadow md:p-7"><div className="mb-4 flex items-center justify-between"><span className="text-[10px] font-bold uppercase tracking-wider text-clay">{slide.type === "quiz" ? "Quiz" : slide.type === "content" ? "Presentation slide" : "Audience poll"} · {index + 1}</span><span className="text-xs text-muted">{total} {total === 1 ? "answer" : "answers"}</span></div><h2 className="text-xl font-bold">{slide.title}</h2>{slide.type === "content" ? <p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-ink-soft">{slide.settings.body}</p> : <><div className="mt-5 space-y-3">{options.map((option) => {const count = slide.results?.[option] || 0; const width = total ? Math.round(count / total * 100) : 0; const correct = slide.type === "quiz" && slide.settings.correctOption === option; return <div key={option} className={`relative overflow-hidden rounded-xl border p-3 ${correct ? "border-emerald-300" : "border-slate-100"}`}><div className={`absolute inset-y-0 left-0 ${correct ? "bg-emerald-100" : "bg-sky/55"}`} style={{ width: `${width}%` }} /><div className="relative flex items-center justify-between gap-3"><span className="flex items-center gap-2 text-sm font-medium">{correct && <Check size={15} className="text-emerald-700" />}{option}{correct && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[9px] font-bold uppercase text-emerald-700">Correct answer</span>}</span><span className="text-xs font-bold">{count} · {width}%</span></div></div>;})}</div><div className="mt-6 overflow-hidden rounded-xl border border-slate-200"><div className="grid grid-cols-[minmax(100px,.8fr)_minmax(160px,1.4fr)_auto] gap-3 bg-paper px-4 py-2.5 text-[10px] font-bold uppercase tracking-wider text-muted"><span>Participant</span><span>Answer</span><span>{slide.type === "quiz" ? "Result" : "Status"}</span></div>{(slide.participantResponses || []).map((response) => {const correct = slide.type === "quiz" && response.option === slide.settings.correctOption;return <div key={response.participantId} className="grid grid-cols-[minmax(100px,.8fr)_minmax(160px,1.4fr)_auto] items-center gap-3 border-t border-slate-100 px-4 py-3 text-xs"><span className="truncate font-semibold">{response.name}</span><span className={`truncate ${correct ? "font-bold text-emerald-800" : "text-ink-soft"}`}>{response.option || "No answer"}{correct && <span className="ml-2 rounded bg-emerald-50 px-1.5 py-0.5 text-[9px] font-bold uppercase">Correct</span>}</span><span>{slide.type === "quiz" ? response.option ? <span className={`rounded-full px-2 py-1 font-semibold ${correct ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"}`}>{correct ? `Correct · ${response.points} pts` : "Incorrect"}</span> : <span className="text-muted">—</span> : <span className="text-muted">{response.option ? "Answered" : "No answer"}</span>}</span></div>;})}{!slide.participantResponses?.length && <p className="px-4 py-4 text-xs text-muted">No participants joined this session.</p>}</div></>}</section>;
        })}</div>
        {session.leaderboard && session.leaderboard.length > 0 && <section className="mt-6 rounded-[24px] border border-slate-200 bg-white p-5 panel-shadow md:p-7"><h2 className="text-lg font-bold">Quiz leaderboard</h2><ol className="mt-4 divide-y divide-slate-100">{session.leaderboard.map((player, index) => <li key={player.participantId} className="flex items-center gap-3 py-3 text-sm"><span className="w-7 font-bold text-clay">{index + 1}</span><span className="min-w-0 flex-1 truncate font-semibold">{player.name}</span><span className="text-xs text-muted">{player.correctAnswers} correct</span><span className="font-bold">{player.points.toLocaleString()} pts</span></li>)}</ol></section>}
      </div>
    </div>
  );
}

function Editor({
  presentationId,
  notify,
  onStarted,
}: {
  presentationId: string;
  notify: (toast: Toast) => void;
  onStarted: () => Promise<void>;
}) {
  const [presentation, setPresentation] = useState<PresentationRecord | null>(null);
  const [title, setTitle] = useState("");
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>([]);
  const [quiz, setQuiz] = useState(false);
  const [correctOption, setCorrectOption] = useState("");
  const [basePoints, setBasePoints] = useState(1000);
  const [timerSeconds, setTimerSeconds] = useState(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    request<PresentationRecord>(`/presentations/${presentationId}`).then((item) => {
      if (!active) return;
      setPresentation(item);
      setTitle(item.title);
      setQuestion(item.slides[0]?.title || "");
      const nextOptions = item.slides[0]?.settings.options || ["Option one", "Option two"];
      setOptions(nextOptions);
      setQuiz(item.slides[0]?.type === "quiz" || Boolean(item.slides[0]?.settings.quiz));
      setCorrectOption(item.slides[0]?.settings.correctOption || nextOptions[0]);
      setBasePoints(item.slides[0]?.settings.basePoints ?? 1000);
      setTimerSeconds(item.slides[0]?.settings.timerSeconds ?? 30);
    }).catch((err) => setError(err instanceof Error ? err.message : "Could not load this presentation."));
    return () => { active = false; };
  }, [presentationId]);

  async function save() {
    if (!title.trim() || !question.trim() || options.some((option) => !option.trim()) || options.length < 2) {
      throw new Error("Add a presentation title, question, and at least two answer options.");
    }
    if (quiz && !options.includes(correctOption)) throw new Error("Choose one of the answer options as correct.");
    await request(`/presentations/${presentationId}`, {
      method: "PUT",
      body: JSON.stringify({ title: title.trim(), question: question.trim(), options: options.map((option) => option.trim()), quiz, correctOption, basePoints, timerSeconds }),
    });
  }

  async function start() {
    setBusy(true);
    try {
      await save();
      const session = await request<{ id: string }>(`/presentations/${presentationId}/sessions`, { method: "POST" });
      await onStarted();
      go(`/present/${session.id}`);
    } catch (err) {
      const sessionId = getSessionId(err);
      if (sessionId) go(`/present/${sessionId}`);
      else notify({ type: "error", message: err instanceof Error ? err.message : "Could not start the session." });
    } finally { setBusy(false); }
  }

  async function saveAndNotify() {
    setBusy(true);
    try {
      await save();
      notify({ type: "success", message: "Your presentation is saved." });
    } catch (err) {
      notify({ type: "error", message: err instanceof Error ? err.message : "Could not save your presentation." });
    } finally { setBusy(false); }
  }

  if (error) return <CenteredState title="Couldn't open this presentation" body={error} action="Back to dashboard" onAction={() => go("/app")} />;
  if (!presentation) return <CenteredLoading />;
  return <DeckEditor presentation={presentation} notify={notify} onStarted={onStarted} />;

  return (
    <div className="min-h-screen bg-paper">
      <header className="flex h-[68px] items-center justify-between border-b border-slate-200 bg-white px-5 md:px-8">
        <div className="flex items-center gap-3"><button onClick={() => go("/app")} aria-label="Back to dashboard" className="rounded-lg p-2 hover:bg-sand"><ArrowLeft size={18} /></button><span className="hidden h-6 w-px bg-slate-200 sm:block" /><span className="text-sm font-bold">Presentation editor</span><span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700">Draft</span></div>
        <div className="flex items-center gap-2"><span className="mr-2 hidden items-center gap-1.5 text-xs text-muted sm:inline-flex"><Check size={14} className="text-emerald-600" /> Changes save when you choose Save</span><Button variant="secondary" disabled={busy} onClick={saveAndNotify}>Save draft</Button><Button disabled={busy} onClick={start}><Play size={15} fill="currentColor" /> Present</Button></div>
      </header>
      <main className="mx-auto grid max-w-[1200px] gap-6 px-5 py-8 lg:grid-cols-[230px_minmax(0,1fr)_290px] lg:px-8">
        <aside className="hidden lg:block">
          <div className="mb-3 flex items-center justify-between"><h2 className="text-xs font-bold uppercase tracking-[.15em] text-muted">Slides</h2><button aria-label="Add slide" className="rounded-lg p-1.5 text-muted hover:bg-sand"><Plus size={16} /></button></div>
          <div className="rounded-2xl border border-sky-strong bg-white p-3 shadow-sm">
            <div className="soft-grid flex aspect-[1.65] items-center justify-center rounded-xl bg-sky/55"><div className="w-4/5 text-center"><span className="mb-2 block text-[10px] font-bold uppercase tracking-wider text-clay">Question 01</span><span className="block line-clamp-2 text-sm font-bold">{question || "Your question"}</span><span className="mt-2 block text-[10px] text-muted">{options.length} answer options</span></div></div>
            <div className="flex items-center justify-between px-1 pt-3 text-xs font-semibold"><span>01 · Poll</span><MoreHorizontal size={15} className="text-muted" /></div>
          </div>
          <div className="mt-3 rounded-xl border border-dashed border-slate-200 px-3 py-3 text-center text-[11px] text-muted">One interactive poll per presentation in this MVP</div>
        </aside>
        <section>
          <div className="mb-5 flex items-end justify-between"><div><div className="mb-1 text-xs text-muted">My presentations <span className="mx-1">/</span> Edit</div><h1 className="text-2xl font-bold">Make it yours.</h1></div><span className="rounded-full bg-sand px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-clay-dark">Multiple choice</span></div>
          <div className="space-y-5 rounded-[26px] border border-slate-200 bg-white p-5 panel-shadow md:p-8">
            <label className="block"><span className="mb-2 block text-xs font-bold uppercase tracking-wider text-muted">Presentation title</span><input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} className="w-full border-0 border-b border-slate-200 bg-transparent px-0 py-2 text-xl font-bold outline-none placeholder:text-slate-300 focus:border-clay" placeholder="Give your presentation a name" /></label>
            <div className="soft-grid rounded-2xl bg-sky/45 p-5 md:p-7">
              <div className="mb-6 flex items-center justify-between"><span className="rounded-full bg-white/75 px-3 py-1.5 text-[10px] font-bold uppercase tracking-[.15em] text-ink">{quiz ? "Quiz question" : "Audience poll"}</span><span className="text-[10px] font-medium text-ink-soft">Slide 1 of 1</span></div>
              <label className="block"><span className="sr-only">Poll question</span><textarea value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={200} rows={2} className="w-full resize-none border-0 bg-transparent text-2xl font-bold leading-tight text-ink outline-none placeholder:text-ink/35 md:text-[30px]" placeholder="Ask your audience a question..." /></label>
              <div className="mt-5 grid gap-2 sm:grid-cols-2">
                {options.map((option, index) => <div key={index} className="flex items-center gap-2 rounded-xl border border-white/80 bg-white/85 px-3 py-2.5 shadow-sm"><span className={`h-2.5 w-2.5 shrink-0 rounded-full ${["bg-clay", "bg-sky-strong", "bg-ink", "bg-amber-400", "bg-emerald-500"][index % 5]}`} /><input aria-label={`Answer option ${index + 1}`} value={option} maxLength={80} onChange={(event) => { const next = options.map((value, i) => i === index ? event.target.value : value); setOptions(next); if (correctOption === option) setCorrectOption(event.target.value); }} className="min-w-0 flex-1 bg-transparent text-sm font-medium outline-none" /><button aria-label={`Remove answer option ${index + 1}`} disabled={options.length <= 2} onClick={() => { const next = options.filter((_, i) => i !== index); setOptions(next); if (correctOption === option) setCorrectOption(next[0]); }} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"><X size={14} /></button></div>)}
              </div>
              {options.length < 12 && <button onClick={() => setOptions([...options, `Option ${options.length + 1}`])} className="mt-3 inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-ink-soft hover:bg-white/60"><Plus size={14} /> Add answer</button>}
            </div>
            <div className="flex items-start gap-3 rounded-xl bg-paper p-4"><span className="mt-0.5 text-clay"><Sparkles size={17} /></span><div><h3 className="text-xs font-bold">A little prompt, a lot of insight.</h3><p className="mt-1 text-xs leading-5 text-muted">Keep it short and clear. Your audience can answer from any device using a display name.</p></div></div>
          </div>
        </section>
        <aside className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5"><h2 className="flex items-center gap-2 text-sm font-bold"><Settings2 size={16} /> Poll settings</h2><div className="mt-4 space-y-4"><SettingRow label="Allow one answer" value="On" /><SettingRow label="Show live results" value="On" /><SettingRow label="Display name required" value="On" /><label className="flex cursor-pointer items-center justify-between border-t border-slate-100 pt-4 text-xs font-semibold"><span>Make this a quiz</span><input type="checkbox" checked={quiz} onChange={(event) => setQuiz(event.target.checked)} className="h-4 w-4 accent-[#172d4b]" /></label>{quiz && <div className="space-y-3 rounded-xl bg-sky/35 p-3"><p className="text-[10px] font-bold uppercase tracking-wider text-ink-soft">Correct answer</p><div className="space-y-2">{options.map((option) => <label key={option} className="flex cursor-pointer items-center gap-2 text-xs"><input type="radio" name="correct-answer" value={option} checked={correctOption === option} onChange={() => setCorrectOption(option)} className="accent-[#172d4b]" /><span>{option}</span></label>)}</div><label className="block text-xs font-semibold">Timer (seconds)<select value={timerSeconds} onChange={(event) => setTimerSeconds(Number(event.target.value))} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-2">{[5, 10, 15, 30, 45, 60, 90, 120].map((seconds) => <option key={seconds} value={seconds}>{seconds}s</option>)}</select></label><label className="block text-xs font-semibold">Maximum points<select value={basePoints} onChange={(event) => setBasePoints(Number(event.target.value))} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-2">{[0, 500, 1000, 2000].map((points) => <option key={points} value={points}>{points.toLocaleString()} points</option>)}</select></label><p className="text-[10px] leading-4 text-muted">Correct answers earn more points when answered faster.</p></div>}</div></div>
          <div className="rounded-2xl bg-ink p-5 text-white"><div className="flex items-center gap-2 text-sm font-bold"><Sparkles size={16} className="text-sky-strong" /> Ready to go live?</div><p className="mt-2 text-xs leading-5 text-white/70">Your audience will join with a code. No sign-up or download needed.</p><Button variant="clay" className="mt-4 w-full" disabled={busy} onClick={start}><Play size={14} fill="currentColor" /> Start live session</Button></div>
        </aside>
      </main>
    </div>
  );
}

function DeckEditor({
  presentation,
  notify,
  onStarted,
}: {
  presentation: PresentationRecord;
  notify: (toast: Toast) => void;
  onStarted: () => Promise<void>;
}) {
  const [title, setTitle] = useState(presentation.title);
  const [slides, setSlides] = useState<Slide[]>(presentation.slides);
  const [selectedId, setSelectedId] = useState(presentation.slides[0]?.id || "");
  const [theme, setTheme] = useState<PresentationTheme>(presentation.theme || defaultTheme);
  const [busy, setBusy] = useState(false);
  const slide = slides.find((item) => item.id === selectedId) || slides[0];
  const accent = themeStyle(theme);
  const fontSize = titleFontSize(theme);
  const editorKind = presentation.kind || (
    slides.some((item) => item.type === "content")
      ? "presentation"
      : slides.some((item) => item.type === "quiz") ? "quiz" : "poll"
  );
  const editorTitle = editorKind === "presentation"
    ? "Presentation editor"
    : `${editorKind[0].toUpperCase()}${editorKind.slice(1)} editor`;

  function updateSlide(update: (item: Slide) => Slide) {
    setSlides((items) => items.map((item) => item.id === slide?.id ? update(item) : item));
  }
  function addSlide(type: "multiple_choice" | "quiz") {
    const options = ["Option one", "Option two", "Option three"];
    const created: Slide = {
      id: `new-${crypto.randomUUID()}`,
      sortOrder: slides.length,
      type,
      title: type === "quiz" ? "New quiz question" : "New poll question",
      settings: {
        options,
        quiz: type === "quiz",
        correctOption: type === "quiz" ? options[0] : undefined,
        basePoints: 1000,
        timerSeconds: 30,
      },
    };
    setSlides((items) => [...items, created]);
    setSelectedId(created.id);
  }
  function removeSlide(id: string) {
    if (slides.length <= 1) return;
    const index = slides.findIndex((item) => item.id === id);
    const remaining = slides.filter((item) => item.id !== id);
    setSlides(remaining);
    if (selectedId === id) setSelectedId(remaining[Math.max(0, index - 1)].id);
  }
  function moveSlide(id: string, offset: -1 | 1) {
    const index = slides.findIndex((item) => item.id === id);
    const destination = index + offset;
    if (destination < 0 || destination >= slides.length) return;
    const next = [...slides];
    [next[index], next[destination]] = [next[destination], next[index]];
    setSlides(next);
  }
  async function save() {
    if (!title.trim()) throw new Error("Enter a presentation title.");
    if (!slides.length) throw new Error("Add at least one slide.");
    for (const item of slides) {
      if (!item.title.trim()) throw new Error("Every slide needs a question or title.");
      if (item.type !== "content" && (!item.settings.options || item.settings.options.length < 2 || item.settings.options.some((option) => !option.trim()))) {
        throw new Error("Each poll and quiz needs at least two non-empty answer options.");
      }
      if (item.type === "quiz" && !item.settings.options?.includes(item.settings.correctOption || "")) {
        throw new Error(`Choose the correct answer for "${item.title}".`);
      }
    }
    await request(`/presentations/${presentation.id}`, {
      method: "PUT",
      body: JSON.stringify({
        title: title.trim(),
        theme,
        slides: slides.map((item) => ({
          ...item,
          id: item.id.startsWith("new-") ? undefined : item.id,
        })),
      }),
    });
    const saved = await request<PresentationRecord>(`/presentations/${presentation.id}`);
    setSlides(saved.slides);
    setSelectedId(saved.slides[0]?.id || "");
    setTitle(saved.title);
    setTheme(saved.theme || defaultTheme);
  }
  async function saveClick() {
    setBusy(true);
    try {
      await save();
      notify({ type: "success", message: "Presentation and design saved." });
    } catch (error) {
      notify({ type: "error", message: error instanceof Error ? error.message : "Could not save this presentation." });
    } finally { setBusy(false); }
  }
  async function start() {
    setBusy(true);
    try {
      await save();
      const session = await request<{ id: string }>(`/presentations/${presentation.id}/sessions`, { method: "POST" });
      await onStarted();
      go(`/present/${session.id}`);
    } catch (error) {
      const sessionId = getSessionId(error);
      if (sessionId) go(`/present/${sessionId}`);
      else notify({ type: "error", message: error instanceof Error ? error.message : "Could not start this presentation." });
    } finally { setBusy(false); }
  }

  if (!slide) return <CenteredLoading />;
  const options = slide.settings.options || [];
  const isContent = slide.type === "content";
  return (
    <div className="min-h-screen bg-paper">
      <header className="sticky top-0 z-10 flex min-h-[68px] items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 md:px-8">
        <div className="flex items-center gap-3"><button onClick={() => go("/presentations")} aria-label="Back to library" className="rounded-lg p-2 hover:bg-sand"><ArrowLeft size={18} /></button><span className="text-sm font-bold">{editorTitle}</span><span className="hidden text-xs text-muted md:inline">{slides.length} {editorKind === "presentation" ? "slides" : "questions"}</span></div>
        <div className="flex gap-2"><Button variant="secondary" disabled={busy} onClick={() => void saveClick()}>Save</Button><Button disabled={busy} onClick={() => void start()}><Play size={15} fill="currentColor" /> Present</Button></div>
      </header>
      <main className="mx-auto grid max-w-[1440px] gap-5 p-4 md:p-7 xl:grid-cols-[250px_minmax(0,1fr)_290px]">
        <aside className="rounded-[24px] border border-slate-200 bg-white p-4 panel-shadow">
          <label className="block text-xs font-bold uppercase tracking-wider text-muted">{editorKind === "presentation" ? "Presentation" : editorKind}<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-semibold normal-case tracking-normal text-ink outline-none focus:border-sky-strong" /></label>
          <div className="mt-5 flex items-center justify-between"><h2 className="text-xs font-bold uppercase tracking-wider text-muted">{editorKind === "presentation" ? "Slides" : "Questions"}</h2><span className="text-[10px] text-muted">{slides.length}</span></div>
          <div className="mt-3 space-y-2">
            {slides.map((item, index) => <button key={item.id} onClick={() => setSelectedId(item.id)} className={`w-full rounded-xl border p-3 text-left transition ${slide.id === item.id ? "border-sky-strong bg-sky/35" : "border-slate-100 hover:bg-paper"}`}><span className="flex items-center justify-between gap-2"><span className="text-[9px] font-bold uppercase tracking-wider text-clay">{index + 1} · {item.type === "content" ? "Document" : item.type === "quiz" ? "Quiz" : "Poll"}</span><span className="flex gap-1"><span onClick={(event) => { event.stopPropagation(); moveSlide(item.id, -1); }} className="rounded px-1 text-muted hover:bg-white" title="Move up">↑</span><span onClick={(event) => { event.stopPropagation(); moveSlide(item.id, 1); }} className="rounded px-1 text-muted hover:bg-white" title="Move down">↓</span><span onClick={(event) => { event.stopPropagation(); removeSlide(item.id); }} className="rounded px-1 text-red-600 hover:bg-white" title="Remove slide">×</span></span></span><span className="mt-1 block truncate text-xs font-semibold">{item.title || "Untitled slide"}</span></button>)}
          </div>
          <div className="mt-3 grid gap-2">
            {editorKind === "poll" && <Button variant="secondary" className="px-2 text-xs" onClick={() => addSlide("multiple_choice")}><Plus size={14} />Add question</Button>}
            {editorKind === "quiz" && <Button variant="secondary" className="px-2 text-xs" onClick={() => addSlide("quiz")}><Plus size={14} /> Add quiz question</Button>}
          </div>
        </aside>
        <section className="min-w-0 space-y-4">
          <div className="rounded-[24px] border border-slate-200 bg-white p-5 panel-shadow md:p-7">
            <div className="mb-5 flex items-center justify-between"><h1 className="text-lg font-bold">{isContent ? "Imported document page" : slide.type === "quiz" ? "Quiz question" : "Poll question"}</h1><span className="rounded-full bg-sand px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-clay-dark">Slide {slides.findIndex((item) => item.id === slide.id) + 1} of {slides.length}</span></div>
            <label className="block text-xs font-bold uppercase tracking-wider text-muted">{isContent ? "Slide title" : "Question"}<input value={slide.title} disabled={isContent} onChange={(event) => updateSlide((item) => ({ ...item, title: event.target.value }))} maxLength={200} className="mt-2 w-full rounded-xl border border-slate-200 px-4 py-3 text-lg font-bold text-ink outline-none focus:border-sky-strong disabled:bg-sand/60" /></label>
            {isContent ? slide.settings.fileId ? <DocumentPreview presentationId={presentation.id} slideId={slide.id} title={slide.title} settings={slide.settings} /> : <div className="mt-4 whitespace-pre-wrap rounded-xl bg-paper p-4 text-sm leading-6">{slide.settings.body || "No text could be extracted from this page."}</div> : <>
              <p className="mt-5 text-xs font-bold uppercase tracking-wider text-muted">Answer options</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">{options.map((option, index) => <div key={`${slide.id}-${index}`} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2.5"><span className="text-xs font-bold text-clay">{String.fromCharCode(65 + index)}</span>{slide.type === "quiz" && <input type="radio" name={`correct-${slide.id}`} checked={slide.settings.correctOption === option} onChange={() => updateSlide((item) => ({ ...item, settings: { ...item.settings, correctOption: option } }))} aria-label={`Set option ${index + 1} as correct`} className="accent-[#172d4b]" />}<input value={option} maxLength={80} onChange={(event) => updateSlide((item) => {const old = item.settings.options || []; const next = old.map((value, position) => position === index ? event.target.value : value); const correctOption = item.settings.correctOption === option ? event.target.value : item.settings.correctOption; return { ...item, settings: { ...item.settings, options: next, correctOption } };})} className="min-w-0 flex-1 text-sm outline-none" /><button onClick={() => updateSlide((item) => {const next = (item.settings.options || []).filter((_value, position) => position !== index); const correctOption = item.settings.correctOption === option ? next[0] : item.settings.correctOption; return { ...item, settings: { ...item.settings, options: next, correctOption } };})} disabled={options.length <= 2} aria-label={`Remove option ${index + 1}`} className="text-muted hover:text-red-600 disabled:opacity-30">×</button></div>)}</div>
              {options.length < 12 && <button onClick={() => updateSlide((item) => ({ ...item, settings: { ...item.settings, options: [...(item.settings.options || []), `Option ${options.length + 1}`] } }))} className="mt-3 text-xs font-semibold text-clay-dark hover:underline"><Plus size={13} className="mr-1 inline" /> Add option</button>}
              {slide.type === "quiz" && <div className="mt-5 grid gap-3 sm:grid-cols-2"><label className="text-xs font-semibold">Timer<select value={slide.settings.timerSeconds || 30} onChange={(event) => updateSlide((item) => ({ ...item, settings: { ...item.settings, timerSeconds: Number(event.target.value) } }))} className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2">{[5, 10, 15, 30, 45, 60, 90, 120].map((seconds) => <option key={seconds} value={seconds}>{seconds} seconds</option>)}</select></label><label className="text-xs font-semibold">Maximum points<select value={slide.settings.basePoints ?? 1000} onChange={(event) => updateSlide((item) => ({ ...item, settings: { ...item.settings, basePoints: Number(event.target.value) } }))} className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2">{[0, 500, 1000, 2000].map((points) => <option key={points} value={points}>{points.toLocaleString()} points</option>)}</select></label></div>}
            </>}
          </div>
          {!isContent && <div className="rounded-[24px] border border-slate-200 p-6 panel-shadow" style={accent}><p className="text-[10px] font-bold uppercase tracking-wider opacity-70">Live design preview</p><h2 className="mt-3 font-bold leading-tight" style={{ fontSize, fontFamily: accent.fontFamily }}>{slide.title}</h2><div className="mt-4 grid gap-2 sm:grid-cols-2">{options.map((option, index) => <div key={index} className="rounded-xl border border-white bg-white/80 p-3 text-sm">{option}</div>)}</div></div>}
        </section>
        <aside className="h-fit rounded-[24px] border border-slate-200 bg-white p-5 panel-shadow">
          <h2 className="text-sm font-bold">Design & typography</h2><p className="mt-1 text-xs leading-5 text-muted">Preview and apply to the audience and presenter screens.</p>
          <label className="mt-4 block text-xs font-semibold">Font<select value={theme.font} onChange={(event) => setTheme((value) => ({ ...value, font: event.target.value as PresentationTheme["font"] }))} className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2"><option value="sans">Modern sans</option><option value="serif">Classic serif</option><option value="mono">Monospaced</option></select></label>
          <label className="mt-3 block text-xs font-semibold">Question size<select value={theme.size} onChange={(event) => setTheme((value) => ({ ...value, size: event.target.value as PresentationTheme["size"] }))} className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2"><option value="small">Compact</option><option value="medium">Comfortable</option><option value="large">Large</option></select></label>
          <label className="mt-3 block text-xs font-semibold">Color palette<select value={theme.accent} onChange={(event) => setTheme((value) => ({ ...value, accent: event.target.value as PresentationTheme["accent"] }))} className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2"><option value="blue">PollRoom blue</option><option value="brown">Warm brown</option><option value="green">Soft green</option></select></label>
          <p className="mt-4 rounded-xl bg-paper p-3 text-[10px] leading-4 text-muted">Changes are saved with the presentation. Fonts use local system families; no external font service is required.</p>
        </aside>
      </main>
    </div>
  );
}

function SettingRow({ label, value }: { label: string; value: string }) {
  return <div className="flex items-center justify-between text-xs"><span className="text-ink-soft">{label}</span><span className="flex items-center gap-1.5 font-semibold text-emerald-700"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />{value}</span></div>;
}

function Presenter({ sessionId, notify }: { sessionId: string; notify: (toast: Toast) => void }) {
  const [session, setSession] = useState<SessionRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [qrCode, setQrCode] = useState("");
  const load = useCallback(async () => {
    try {
      const next = await request<SessionRecord>(`/sessions/${sessionId}`);
      setSession(next);
      setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not load this live session."); }
    finally { setLoading(false); }
  }, [sessionId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    let active = true;
    if (session?.joinUrl) {
      QRCode.toDataURL(session.joinUrl, { width: 220, margin: 1, color: { dark: "#172d4b", light: "#ffffff" } })
        .then((value) => { if (active) setQrCode(value); })
        .catch((err: unknown) => notify({ type: "error", message: err instanceof Error ? err.message : "Could not create the join QR code." }));
    }
    return () => { active = false; };
  }, [session?.joinUrl, notify]);
  useEffect(() => {
    const socket = io();
    socket.emit("session:watch", sessionId);
    socket.on("session:changed", () => { void load(); });
    return () => { socket.disconnect(); };
  }, [sessionId, load]);
  async function control(action: string, slideIndex?: number) {
    try {
      await request(`/sessions/${sessionId}/control`, { method: "POST", body: JSON.stringify({ action, ...(slideIndex === undefined ? {} : { slideIndex }) }) });
      await load();
    } catch (err) { notify({ type: "error", message: err instanceof Error ? err.message : "That control did not work." }); }
  }
  async function copyJoinLink() {
    const link = session?.joinUrl || `${window.location.origin}/join/${session?.joinCode || ""}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch { notify({ type: "error", message: "Clipboard access was blocked. Share the join code instead." }); }
  }

  if (loading) return <CenteredLoading />;
  if (error || !session) return <CenteredState title="Couldn't open your live session" body={error} action="Back to dashboard" onAction={() => go("/app")} />;
  const slides = session.slides || [];
  const slide = slides[session.currentSlideIndex || 0];
  const documentSlides = slide?.settings.fileId
    ? slides.filter((item) => item.type === "content" && item.settings.fileId === slide.settings.fileId)
    : [];
  const documentPageIndex = documentSlides.findIndex((item) => item.id === slide?.id);
  const options = slide?.settings?.options || [];
  const total = slide?.responseCount || 0;
  const percent = (option: string) => total ? Math.round(((slide?.results?.[option] || 0) / total) * 100) : 0;

  return (
    <div className="flex min-h-screen flex-col bg-paper">
      <header className="flex min-h-[68px] items-center justify-between border-b border-slate-200 bg-white px-4 py-3 md:px-8">
        <div className="flex items-center gap-3"><button onClick={() => go("/app")} aria-label="Back to dashboard" className="rounded-lg p-2 hover:bg-sand"><ArrowLeft size={18} /></button><span className="hidden h-6 w-px bg-slate-200 sm:block" /><span className="hidden text-sm font-bold sm:block">{session.presentationTitle}</span><span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700"><span className={`h-1.5 w-1.5 rounded-full ${session.status === "live" ? "animate-pulse bg-emerald-500" : session.status === "paused" ? "bg-amber-500" : "bg-slate-400"}`} />{session.status === "live" ? "Live now" : session.status}</span></div>
        <div className="flex items-center gap-2"><Button variant="secondary" className="hidden sm:inline-flex" onClick={copyJoinLink}><Copy size={15} />{copied ? "Copied!" : "Copy join link"}</Button><Button variant="secondary" className="sm:hidden" onClick={copyJoinLink}><Copy size={15} /></Button><Button variant="ghost" onClick={() => go("/app")}><LogOut size={15} /><span className="hidden sm:inline">Exit</span></Button></div>
      </header>
      <main className="mx-auto grid w-full max-w-[1440px] flex-1 gap-5 p-4 md:p-7 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section className="flex min-h-[520px] flex-col overflow-hidden rounded-[28px] border border-slate-200 bg-white panel-shadow">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-muted"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky/60 text-ink"><Presentation size={15} /></span> Slide {(session.currentSlideIndex || 0) + 1} of {slides.length}</div>
            <span className="flex items-center gap-1.5 rounded-full bg-paper px-3 py-1.5 text-xs font-semibold text-ink-soft"><Users size={14} /> {session.participantCount} joined</span>
          </div>
          <div className="soft-grid flex flex-1 flex-col items-center justify-center bg-sky/25 px-5 py-10 md:px-10" style={themeStyle(session.theme)}>
            <div className="mb-4 rounded-full bg-white/85 px-3 py-1.5 text-[10px] font-bold uppercase tracking-[.18em] text-clay-dark shadow-sm">{slide?.type === "content" ? "Presentation slide" : slide?.type === "quiz" ? "Knowledge check" : "Audience poll"}</div>
            <h1 className={`max-w-3xl text-center text-3xl font-bold leading-tight tracking-tight ${slide?.type === "content" && slide.settings.fileId ? "mb-4" : "mb-8"} md:text-[42px]`} style={{ fontSize: titleFontSize(session.theme) }}>{slide?.title || "Your next question is ready."}</h1>
            {slide?.type === "content" ? slide.settings.fileId ? <UniversalDocumentViewer
              url={`/api/sessions/${session.id}/slides/${slide.id}/document?code=${encodeURIComponent(session.joinCode)}`}
              originalUrl={`/api/sessions/${session.id}/slides/${slide.id}/original?code=${encodeURIComponent(session.joinCode)}`}
              powerpointUrl={slide.settings.presentationFormat === "pptx" ? `/api/sessions/${session.id}/slides/${slide.id}/powerpoint?code=${encodeURIComponent(session.joinCode)}` : undefined}
              title={slide.title}
              filename={slide.settings.filename || slide.title}
              mimeType={slide.settings.mimeType || "application/pdf"}
              renderType={slide.settings.renderType || "pdf"}
              className="max-w-5xl border-white shadow-sm"
              heightClass="h-[calc(100vh-360px)] min-h-[320px] max-h-[820px]"
              pageNumber={slide.settings.pdfPage || Math.max(1, documentPageIndex + 1)}
              pageCount={slide.settings.pdfPageCount || documentSlides.length}
              sheetNames={slide.settings.sheetNames}
              onPageChange={(requestedPage) => {
                const currentPage = slide.settings.pdfPage || Math.max(1, documentPageIndex + 1);
                const hasPageMetadata = documentSlides.every((item) => item.settings.pdfPage !== undefined);
                const targetSlide = hasPageMetadata
                  ? requestedPage > currentPage
                    ? documentSlides.find((item) => (item.settings.pdfPage || 0) >= requestedPage)
                    : [...documentSlides].reverse().find((item) => (item.settings.pdfPage || 0) <= requestedPage)
                  : documentSlides[requestedPage - 1];
                const targetSlideIndex = targetSlide ? slides.findIndex((item) => item.id === targetSlide.id) : -1;
                if (targetSlideIndex >= 0) void control("goto", targetSlideIndex);
              }}
            /> : <div className="w-full max-w-3xl whitespace-pre-wrap rounded-2xl border border-white bg-white/90 p-6 text-base leading-8 shadow-sm">{slide.settings.body}</div> : <div className="grid w-full max-w-3xl gap-3 sm:grid-cols-2">
              {options.map((option, index) => (
                <div key={option} className="relative overflow-hidden rounded-2xl border border-white bg-white/90 p-4 shadow-sm">
                  <div className="bar-transition absolute inset-y-0 left-0 bg-sky/70" style={{ width: `${percent(option)}%` }} />
                  <div className="relative flex items-center justify-between gap-2"><span className="flex items-center gap-3"><span className={`flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold text-white ${["bg-clay", "bg-ink", "bg-sky-strong", "bg-emerald-600"][index % 4]}`}>{String.fromCharCode(65 + index)}</span><span className="text-sm font-semibold">{option}</span>{session.isLocked && slide?.type === "quiz" && slide.settings.correctOption === option && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[9px] font-bold uppercase text-emerald-700">Correct</span>}</span><span className="text-sm font-bold">{percent(option)}%</span></div>
                  <div className="relative mt-2 pl-10 text-[10px] text-muted">{slide?.results?.[option] || 0} responses</div>
                </div>
              ))}
            </div>}
            <div className="mt-8 text-xs font-medium text-muted">{total} {total === 1 ? "response" : "responses"} received</div>
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-4 md:px-6">
            <Button variant="secondary" disabled={(session.currentSlideIndex || 0) === 0} onClick={() => void control("previous")}><ArrowLeft size={16} /> Previous</Button>
            <div className="flex items-center gap-2">
              {session.status === "live" ? <Button variant="secondary" onClick={() => void control("pause")}>Pause</Button> : session.status === "paused" ? <Button variant="secondary" onClick={() => void control("resume")}><Play size={14} fill="currentColor" /> Resume</Button> : null}
              {session.status !== "ended" && (session.isLocked
                ? <Button variant="secondary" onClick={() => void control("unlock")}><LockKeyhole size={15} /> Unlock poll</Button>
                : <Button variant="secondary" onClick={() => void control("lock")}><LockKeyhole size={15} /> Lock poll</Button>)}
              {session.status !== "ended" && <Button variant="clay" onClick={() => void control("end")}>End session <X size={15} /></Button>}
            </div>
            <Button onClick={() => void control("next")} disabled={(session.currentSlideIndex || 0) >= slides.length - 1}><span className="hidden sm:inline">Next slide</span><ArrowRight size={16} /></Button>
          </div>
        </section>
        <aside className="flex flex-col gap-5">
          <div className="rounded-[26px] border border-slate-200 bg-white p-5 panel-shadow">
            <div className="mb-4 flex items-center justify-between"><div><p className="text-[10px] font-bold uppercase tracking-[.16em] text-muted">Join your audience</p><h2 className="mt-1 text-sm font-bold">One code. Everyone's in.</h2></div><span className="rounded-xl bg-sky/60 p-2 text-ink"><Users size={17} /></span></div>
            <button onClick={copyJoinLink} className="flex w-full items-center justify-center rounded-2xl bg-ink py-5 text-[38px] font-bold tracking-[.25em] text-white transition hover:bg-ink-soft" aria-label={`Join code ${session.joinCode}`}>{session.joinCode}</button>
            <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted"><span>Go to <strong className="text-ink">{session.joinUrl ? new URL(session.joinUrl).host : window.location.host}/join</strong></span><button onClick={copyJoinLink} className="font-bold text-clay-dark hover:underline">Copy link</button></div>
            {qrCode && <div className="mt-4 flex flex-col items-center rounded-2xl bg-paper p-3"><img src={qrCode} alt={`Scan to join session ${session.joinCode}`} className="h-40 w-40 rounded-lg" /><span className="mt-2 text-[10px] font-medium text-muted">Scan to join on your phone</span></div>}
          </div>
          <div className="flex-1 rounded-[26px] border border-slate-200 bg-white p-5 panel-shadow">
            <div className="mb-4 flex items-center justify-between"><div><h2 className="text-sm font-bold">Live activity</h2><p className="mt-1 text-xs text-muted">Updates as your audience answers.</p></div><span className="rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-700">LIVE</span></div>
            <div className="mb-4 rounded-xl bg-paper p-3"><div className="flex items-center justify-between text-xs"><span className="text-muted">People in the room</span><span className="font-bold">{session.participantCount}</span></div><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full bg-sky-strong transition-all" style={{ width: `${Math.min(100, session.participantCount)}%` }} /></div></div>
            <div className="space-y-2.5">
              {slide?.type === "quiz" && <p className="rounded-xl bg-paper p-3 text-xs leading-5 text-muted">Timer: {slide.settings.timerSeconds || 30}s · Up to {slide.settings.basePoints || 1000} points</p>}
              {slide?.type === "content" && <p className="rounded-xl bg-paper p-3 text-xs leading-5 text-muted">This presentation slide is being shown to everyone. Move to the next slide when you’re ready.</p>}
              {options.map((option, index) => <div key={option} className="flex items-center gap-3"><span className={`h-2 w-2 rounded-full ${["bg-clay", "bg-ink", "bg-sky-strong", "bg-emerald-600"][index % 4]}`} /><span className="min-w-0 flex-1 truncate text-xs text-ink-soft">{option}</span><span className="text-xs font-bold">{slide?.results?.[option] || 0}</span></div>)}
              {options.length === 0 && <p className="text-xs text-muted">No active poll on this slide.</p>}
            </div>
          </div>
          <div className="rounded-[26px] border border-slate-200 bg-white p-5 panel-shadow">
            <h2 className="text-sm font-bold">Quiz leaderboard</h2>
            <p className="mt-1 text-xs text-muted">Points from correct answers, fastest first.</p>
            <ol className="mt-3 space-y-2">
              {(session.leaderboard || []).slice(0, 5).map((player, index) => <li key={player.participantId} className="flex items-center gap-2 text-xs"><span className="w-5 font-bold text-clay">{index + 1}.</span><span className="min-w-0 flex-1 truncate">{player.name}</span><span className="font-bold">{player.points.toLocaleString()} pts</span></li>)}
              {!session.leaderboard?.length && <li className="text-xs text-muted">Scores appear as participants answer quizzes.</li>}
            </ol>
          </div>
        </aside>
      </main>
    </div>
  );
}

type JoinState = {
  sessionId: string;
  joinCode: string;
  status: "live" | "paused" | "ended";
  currentSlideIndex: number;
  isLocked: boolean;
  presentationTitle: string;
  slideId?: string;
  question?: string;
  slideType?: string;
  slideBody?: string;
  correctOption?: string | null;
  fileId?: string;
  pdfPage?: number;
  pdfPageCount?: number;
  renderType?: "pdf" | "image" | "text";
  mimeType?: string;
  filename?: string;
  presentationFormat?: "pptx";
  sheetNames?: string[];
  timerSeconds?: number;
  slideStartedAt?: string;
  theme?: PresentationTheme;
  options?: string[];
};

function getDeviceId() {
  const key = "pollroom.device";
  let id = localStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(key, id);
  }
  return id;
}

function Participant({ code, notify }: { code?: string; notify: (toast: Toast) => void }) {
  const [entryCode, setEntryCode] = useState(code || "");
  const [name, setName] = useState("");
  const [activeCode, setActiveCode] = useState(code || "");
  const [joinState, setJoinState] = useState<JoinState | null>(null);
  const [participantId, setParticipantId] = useState("");
  const [selected, setSelected] = useState("");
  const [sent, setSent] = useState(false);
  const [scoreFeedback, setScoreFeedback] = useState<{ isCorrect: boolean; points: number } | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setEntryCode(code || "");
    setActiveCode(code || "");
    setParticipantId("");
    setJoinState(null);
  }, [code]);

  const enter = useCallback(async (value: string) => {
    const normalized = value.replace(/\D/g, "").slice(0, 6);
    if (normalized.length !== 6) { setError("Enter all six digits to join."); return; }
    if (name.trim().length < 2 || name.trim().length > 40) { setError("Enter your name (2 to 40 characters)."); return; }
    setBusy(true);
    setError("");
    try {
      const result = await request<{ sessionId: string; joinCode: string; participantId: string; presentationTitle: string; status: JoinState["status"] }>("/join", {
        method: "POST", body: JSON.stringify({ code: normalized, deviceId: getDeviceId(), name: name.trim() }),
      });
      setParticipantId(result.participantId);
      setEntryCode(normalized);
      setActiveCode(normalized);
      setJoinState(await request<JoinState>(`/join/${normalized}`));
      window.history.replaceState({}, "", `/join/${normalized}`);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not join this session."); }
    finally { setBusy(false); }
  }, [name]);

  const load = useCallback(async () => {
    if (!activeCode) return;
    try {
      const state = await request<JoinState>(`/join/${activeCode}`);
      setJoinState(state);
      setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "This session is unavailable."); }
  }, [activeCode]);
  useEffect(() => {
    if (activeCode) void load();
  }, [activeCode, load]);
  useEffect(() => {
    if (!joinState?.sessionId) return;
    const socket = io();
    socket.emit("session:watch", joinState.sessionId);
    socket.on("session:changed", () => { void load(); });
    return () => { socket.disconnect(); };
  }, [joinState?.sessionId, load]);
  useEffect(() => {
    setSelected("");
    setSent(false);
    setScoreFeedback(null);
  }, [joinState?.slideId]);
  useEffect(() => {
    if (joinState?.slideType !== "quiz" || !joinState.slideStartedAt || !joinState.timerSeconds) {
      setRemainingSeconds(null);
      return;
    }
    const update = () => setRemainingSeconds(Math.max(0, joinState.timerSeconds! - Math.floor((Date.now() - Date.parse(joinState.slideStartedAt!)) / 1000)));
    update();
    const interval = window.setInterval(update, 1000);
    return () => window.clearInterval(interval);
  }, [joinState?.slideId, joinState?.slideStartedAt, joinState?.slideType, joinState?.timerSeconds]);

  async function submit() {
    if (!selected || !joinState?.slideId || !participantId) return;
    setBusy(true);
    try {
      const result = await request<{ isCorrect: boolean | null; points: number }>(`/sessions/${joinState.sessionId}/responses`, {
        method: "POST",
        body: JSON.stringify({ participantId, slideId: joinState.slideId, option: selected }),
      });
      if (result.isCorrect !== null) setScoreFeedback({ isCorrect: result.isCorrect, points: result.points });
      setSent(true);
      notify({ type: "success", message: "Your answer is in. Thanks for joining!" });
      await load();
    } catch (err) { notify({ type: "error", message: err instanceof Error ? err.message : "Your answer could not be sent." }); }
    finally { setBusy(false); }
  }

  if (!activeCode || !participantId) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink px-5 py-10">
        <div className="w-full max-w-[440px] rounded-[30px] bg-white p-7 panel-shadow md:p-9">
          <div className="mb-8 flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-ink text-sky"><Radio size={21} /></span><span className="text-xl font-bold">pollroom<span className="text-clay">.</span></span></div>
          <span className="rounded-full bg-sky/60 px-3 py-1.5 text-[10px] font-bold uppercase tracking-[.16em] text-ink">Join a session</span>
          <h1 className="mt-4 text-3xl font-bold tracking-tight">Your voice belongs <span className="font-serif italic font-medium text-clay">in the room.</span></h1>
          <p className="mt-3 text-sm leading-6 text-muted">Enter the 6-digit code on the presenter screen. No account or app needed.</p>
          <form onSubmit={(event) => { event.preventDefault(); void enter(entryCode); }} className="mt-7">
            <label htmlFor="join-code" className="mb-2 block text-xs font-bold uppercase tracking-wider text-ink-soft">Session code</label>
            <input id="join-code" autoFocus inputMode="numeric" pattern="[0-9]*" maxLength={6} value={entryCode} onChange={(event) => setEntryCode(event.target.value.replace(/\D/g, "").slice(0, 6))} className="w-full rounded-2xl border border-slate-200 bg-paper px-4 py-4 text-center text-3xl font-bold tracking-[.35em] outline-none focus:border-sky-strong focus:ring-4 focus:ring-sky/50" placeholder="000000" />
            <label htmlFor="participant-name" className="mb-2 mt-4 block text-xs font-bold uppercase tracking-wider text-ink-soft">Your name</label>
            <input id="participant-name" autoComplete="name" required minLength={2} maxLength={40} value={name} onChange={(event) => setName(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-paper px-4 py-3 text-sm outline-none focus:border-sky-strong focus:ring-4 focus:ring-sky/50" placeholder="Enter your name" />
            {error && <p role="alert" className="mt-2 text-xs font-medium text-red-700">{error}</p>}
            <Button type="submit" className="mt-4 w-full py-3.5" disabled={busy || entryCode.length !== 6 || name.trim().length < 2}>{busy ? <LoaderCircle size={17} className="animate-spin" /> : <>Join session <ArrowRight size={16} /></>}</Button>
          </form>
          <p className="mt-6 text-center text-[11px] text-muted"><LockKeyhole size={12} className="mr-1 inline" />Your display name appears on quiz leaderboards.</p>
        </div>
      </div>
    );
  }

  if (error && !joinState) return <CenteredState title="Session not available" body={error} action="Try another code" onAction={() => go("/join")} />;
  if (!joinState) return <CenteredLoading />;
  const options = joinState.options || [];
  return (
    <div className="min-h-screen bg-paper">
      <header className="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-5 md:px-8"><button onClick={() => go("/")} className="flex items-center gap-2"><span className="flex h-8 w-8 items-center justify-center rounded-xl bg-ink text-sky"><Radio size={17} /></span><span className="font-bold">pollroom<span className="text-clay">.</span></span></button><span className="rounded-full bg-sky/55 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-ink">{joinState.presentationTitle}</span></header>
      <main className="mx-auto flex min-h-[calc(100vh-64px)] max-w-[720px] flex-col justify-center px-5 py-10">
        {joinState.status === "ended" ? (
          <div className="rounded-[28px] border border-slate-200 bg-white p-8 text-center panel-shadow md:p-12"><span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-sky text-ink"><Check size={25} /></span><h1 className="mt-5 text-3xl font-bold">Thanks for being here.</h1><p className="mt-2 text-sm text-muted">The presenter has ended this session.</p></div>
        ) : joinState.status === "paused" ? (
          <div className="rounded-[28px] border border-slate-200 bg-white p-8 text-center panel-shadow md:p-12"><span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-sand text-clay"><Clock3 size={24} /></span><h1 className="mt-5 text-3xl font-bold">Take a breath.</h1><p className="mt-2 text-sm text-muted">The presenter will be right back with the next question.</p></div>
        ) : (
          <div className="rounded-[28px] border border-slate-200 bg-white p-6 panel-shadow md:p-10" style={themeStyle(joinState.theme)}>
            <div className="mb-6 flex items-center justify-between"><span className="rounded-full bg-sky/55 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-ink">Question {joinState.currentSlideIndex + 1}</span><span className="flex items-center gap-1.5 text-[11px] font-medium text-muted"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> {name.trim()}</span></div>
            <h1 className="text-[28px] font-bold leading-tight tracking-tight md:text-4xl" style={{ fontSize: titleFontSize(joinState.theme) }}>{joinState.question || "Waiting for the next question"}</h1>
              {joinState.slideType === "content" ? joinState.fileId && joinState.slideId ? <UniversalDocumentViewer
                url={`/api/sessions/${joinState.sessionId}/slides/${joinState.slideId}/document?code=${encodeURIComponent(joinState.joinCode)}`}
                originalUrl={`/api/sessions/${joinState.sessionId}/slides/${joinState.slideId}/original?code=${encodeURIComponent(joinState.joinCode)}`}
                powerpointUrl={joinState.presentationFormat === "pptx" ? `/api/sessions/${joinState.sessionId}/slides/${joinState.slideId}/powerpoint?code=${encodeURIComponent(joinState.joinCode)}` : undefined}
                title={joinState.question || "Presentation slide"}
                filename={joinState.filename || joinState.question || "Presentation slide"}
                mimeType={joinState.mimeType || "application/pdf"}
                renderType={joinState.renderType || "pdf"}
                className="mt-6"
                heightClass="h-[min(68vh,820px)] min-h-[300px] sm:min-h-[420px]"
                pageNumber={joinState.pdfPage || 1}
                pageCount={joinState.pdfPageCount}
                sheetNames={joinState.sheetNames}
              /> : <div className="mt-6 rounded-2xl bg-sky/35 p-5 text-sm leading-7 text-ink-soft"><p className="whitespace-pre-wrap">{joinState.slideBody}</p><p className="mt-5 border-t border-white/70 pt-4 text-xs font-medium text-muted">Follow along—the presenter will move to the next slide.</p></div> : joinState.isLocked ? <div className="mt-8 rounded-2xl bg-sand p-5 text-center text-sm font-medium text-ink-soft"><LockKeyhole size={17} className="mr-2 inline text-clay" />This poll is closed. {joinState.correctOption ? <>Correct answer: <strong>{joinState.correctOption}</strong>.</> : "Stay tuned for the next question."}</div> : (
              <>
                <p className="mt-3 flex items-center justify-between text-sm text-muted"><span>{joinState.slideType === "quiz" ? "Answer before the timer runs out." : "Choose the answer that feels right to you."}</span>{remainingSeconds !== null && <strong className={remainingSeconds <= 5 ? "text-red-600" : "text-ink"}>{remainingSeconds}s</strong>}</p>
                <div className="mt-7 space-y-3">
                  {options.map((option, index) => {
                    const active = selected === option;
                    return <button key={option} onClick={() => !sent && remainingSeconds !== 0 && setSelected(option)} disabled={sent || remainingSeconds === 0} className={`flex w-full items-center gap-4 rounded-2xl border px-4 py-4 text-left transition ${active ? "border-ink bg-sky/45 ring-2 ring-ink/10" : "border-slate-200 bg-white hover:border-sky-strong hover:bg-paper"} ${sent || remainingSeconds === 0 ? "cursor-default" : ""}`}>
                      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold ${active ? "bg-ink text-white" : "bg-sand text-ink-soft"}`}>{String.fromCharCode(65 + index)}</span>
                      <span className="flex-1 text-sm font-semibold">{option}</span>
                      {active && <span className="flex h-6 w-6 items-center justify-center rounded-full bg-ink text-white"><Check size={14} /></span>}
                    </button>;
                  })}
                </div>
                {!sent && remainingSeconds === 0 ? <div className="mt-6 rounded-xl bg-sand px-4 py-3 text-center text-sm font-semibold text-ink-soft">Time is up. Wait for the next question.</div> : !sent ? <Button className="mt-6 w-full py-3.5" disabled={!selected || busy || options.length === 0} onClick={submit}>{busy ? <LoaderCircle size={17} className="animate-spin" /> : <>Send my answer <ArrowRight size={16} /></>}</Button> : <div className={`mt-6 rounded-xl px-4 py-3 text-center text-sm font-semibold ${scoreFeedback?.isCorrect ? "bg-emerald-50 text-emerald-800" : "bg-sky/40 text-ink"}`}><Check size={16} className="mr-1.5 inline" />{scoreFeedback ? scoreFeedback.isCorrect ? `Correct! You earned ${scoreFeedback.points.toLocaleString()} points.` : "Not quite. No points this time." : "Answer received. You're all set!"}</div>}
              </>
            )}
          </div>
        )}
        <div className="mt-5 flex items-center justify-center gap-1.5 text-[11px] text-muted"><Sparkles size={12} className="text-clay" /> Powered by PollRoom</div>
      </main>
    </div>
  );
}

function CenteredLoading() {
  return <div className="flex min-h-screen items-center justify-center bg-paper"><LoaderCircle size={28} className="animate-spin text-clay" /><span className="sr-only">Loading</span></div>;
}

function CenteredState({ title, body, action, onAction }: { title: string; body: string; action: string; onAction: () => void }) {
  return <div className="flex min-h-screen items-center justify-center bg-paper px-5"><div className="max-w-md rounded-[28px] border border-slate-200 bg-white p-8 text-center panel-shadow"><span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-sand text-clay"><CircleHelp size={22} /></span><h1 className="mt-4 text-xl font-bold">{title}</h1><p className="mt-2 text-sm leading-6 text-muted">{body}</p><Button className="mt-5" onClick={onAction}>{action}</Button></div></div>;
}

export default App;
