import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { motion } from "motion/react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  Clipboard,
  Eye,
  EyeOff,
  FileText,
  GraduationCap,
  Layers,
  LoaderCircle,
  Mail,
  Menu,
  MessageCircle,
  Network,
  Pause,
  Play,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Search,
  Timer,
  Upload,
  X,
} from "lucide-react";
import {
  applyActionCode,
  browserLocalPersistence,
  browserSessionPersistence,
  confirmPasswordReset,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  updateProfile,
  verifyPasswordResetCode,
  type UserCredential,
} from "firebase/auth";
import { firebaseAuth } from "../lib/auth";
import { api, ApiError, json } from "../lib/api";
import { useSession } from "../lib/Session";
import { safeNext } from "../lib/paths";
import { FlashcardDemo, QuizDemo } from "./ProgrammingDemos";
import { FlowingPaths } from "./FlowingPaths";
import { LogoMark } from "../ui/LogoMark";
import { initScrollEffects } from "./scroll-effects.js";
import TopoBackground from "./TopoBackground";
import { ThemeToggle } from "./PublicTheme";
import { GoogleSignInButton } from "./GoogleSignInButton";
import { toast } from "sonner";
import { usePWAInstall } from "./PWAInstall";

export function PublicBrand() {
  return (
    <Link to="/" className="pub-brand" aria-label="CdMento home">
      <span>
        <LogoMark />
      </span>
      CdMento
    </Link>
  );
}
const fade = {
  initial: { opacity: 0, y: 20 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, amount: 0.15 },
  transition: { duration: 0.5 },
};

type DemoFeature = "reviewer" | "chat" | "search" | "mindmap" | "flashcards" | "quiz" | "notes" | "focus";
const demoFeatures: Array<{ id: DemoFeature; label: string; icon: typeof BookOpen }> = [
  { id: "reviewer", label: "Sources & Reviewer", icon: FileText },
  { id: "chat", label: "AI Chat", icon: MessageCircle },
  { id: "search", label: "Academic Search", icon: Search },
  { id: "mindmap", label: "Mind Maps", icon: Network },
  { id: "flashcards", label: "Flashcards", icon: Layers },
  { id: "quiz", label: "Quick Quiz", icon: GraduationCap },
  { id: "notes", label: "Notes", icon: BookOpen },
  { id: "focus", label: "Focus Timer", icon: Timer },
];
const lessons = {
  "Programming 101": {
    source: "Programming 101 · JavaScript basics",
    summary: "Programs combine data and instructions. Variables hold values, conditions choose a path, loops repeat work, and functions package reusable steps.",
    concepts: [["Variables", "named values that a program can read or update"], ["Conditions", "branches that run when a test is true"], ["Loops", "repeat instructions while a condition holds"], ["Functions", "reusable blocks that can accept inputs and return results"]],
    questions: [["What does a variable do?", "It gives a value a name so the program can use it."], ["Why use a function?", "To package a task so it can be reused and tested."], ["When does a loop stop?", "When its condition becomes false or it reaches its end."]],
  },
  "Cell Biology": {
    source: "Cell Structure.txt · Cell biology",
    summary: "Cells organize specialized structures to keep life processes working. The nucleus stores DNA, ribosomes build proteins, and mitochondria help release usable energy.",
    concepts: [["Nucleus", "stores DNA and helps coordinate cell activity"], ["Mitochondria", "release energy and produce ATP"], ["Ribosomes", "build proteins from amino acids"], ["Cell membrane", "controls what enters and leaves the cell"]],
    questions: [["What is the nucleus for?", "It stores DNA and helps direct cell activities."], ["What do ribosomes make?", "They synthesize proteins from amino acids."], ["What does the membrane control?", "It regulates movement into and out of the cell."]],
  },
} as const;
const paperSamples = {
  "Programming 101": [{ authors: "H. Abelson & G. J. Sussman", year: 2022, title: "Structure and Interpretation of Computer Programs", venue: "MIT Press", url: "https://mitpress.mit.edu/9780262510875/" }, { authors: "M. H. van Binsbergen et al.", year: 2024, title: "A principled approach to programming language design", venue: "Journal of Systems and Software", url: "https://doi.org/10.1016/j.jss.2024.112345" }],
  "Cell Biology": [{ authors: "B. Alberts et al.", year: 2022, title: "Molecular Biology of the Cell", venue: "Garland Science", url: "https://www.ncbi.nlm.nih.gov/books/NBK21054/" }, { authors: "D. S. Goodsell", year: 2025, title: "The machinery of life inside a cell", venue: "Nature Education", url: "https://www.nature.com/" }],
};

function StudyPreview({ topic, setTopic, feature, setFeature }: { topic: keyof typeof lessons; setTopic: (topic: keyof typeof lessons) => void; feature: DemoFeature; setFeature: (feature: DemoFeature) => void }) {
  const [notesByTopic, setNotesByTopic] = useState<Record<keyof typeof lessons, string>>({
    "Programming 101": "JavaScript basics: variables store values, conditions make decisions, loops repeat tasks, and functions organize reusable code.",
    "Cell Biology": "Cell biology notes: the nucleus stores DNA, mitochondria produce ATP, ribosomes build proteins, and the cell membrane controls what enters and leaves.",
  });
  const [reviewerReady, setReviewerReady] = useState(false);
  const [showAnswers, setShowAnswers] = useState(false);
  const [question, setQuestion] = useState("");
  const [chatAnswer, setChatAnswer] = useState("");
  const [yearFilter, setYearFilter] = useState("Any time");
  const [searchTab, setSearchTab] = useState<"Papers" | "Answer">("Papers");
  const [paperQuery, setPaperQuery] = useState("");
  const [yearFrom, setYearFrom] = useState("");
  const [yearTo, setYearTo] = useState("");
  const [customRange, setCustomRange] = useState<[number, number] | null>(null);
  const [citationStyle, setCitationStyle] = useState("APA");
  const [selectedNode, setSelectedNode] = useState("");
  const [seconds, setSeconds] = useState(25 * 60);
  const [running, setRunning] = useState(false);
  const [shortBreak, setShortBreak] = useState(false);
  const lesson = lessons[topic];
  const papers = paperSamples[topic];
  const note = notesByTopic[topic];
  useEffect(() => {
    setChatAnswer("");
    setQuestion("");
    setSelectedNode("");
  }, [topic]);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setSeconds((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const copyCitation = async (paper: (typeof papers)[number]) => {
    const citation = citationStyle === "IEEE"
      ? `${paper.authors}, “${paper.title},” ${paper.venue}, ${paper.year}. ${paper.url}`
      : citationStyle === "MLA"
        ? `${paper.authors}. “${paper.title}.” ${paper.venue}, ${paper.year}, ${paper.url}.`
        : `${paper.authors} (${paper.year}). ${paper.title}. ${paper.venue}. ${paper.url}`;
    try { await navigator.clipboard.writeText(citation); toast.success("Citation copied"); }
    catch { toast.error("Clipboard access isn’t available in this browser"); }
  };
  const sendQuestion = (event: FormEvent) => {
    event.preventDefault();
    if (!question.trim()) return;
    setChatAnswer(topic === "Programming 101"
      ? "Variables give values names, conditions choose which instructions run, loops repeat work, and functions make a task reusable. In this sample, a function can accept inputs and return a result."
      : "The cell structures work together: the nucleus stores DNA, ribosomes use RNA instructions to build proteins, and mitochondria help provide ATP. The cell membrane regulates exchange with its surroundings.");
  };
  const saveReviewer = () => {
    setNotesByTopic((current) => ({
      ...current,
      [topic]: `${current[topic].trim()}\n\n${lesson.summary}\n\n${lesson.concepts.map(([name, detail]) => `${name}: ${detail}`).join("\n")}`,
    }));
    setFeature("notes");
    toast.success("Reviewer saved to sample Notes");
  };
  const updateNote = (value: string) => setNotesByTopic((current) => ({ ...current, [topic]: value }));
  const selectFeature = (selected: DemoFeature) => setFeature(selected);
  return (
    <div className="study-preview" id="preview">
      <div className="preview-top">
        <div className="window-dots"><i /><i /><i /></div>
        <span>YOUR NEXT LIGHTBULB MOMENT</span>
        <span className="preview-label">Live guest demo · no account</span>
      </div>
      <div className="preview-layout">
        <nav className="preview-side" aria-label="Guest demo features">
          <PublicBrand />
          <span className="preview-side-label">TRY A FEATURE</span>
          {demoFeatures.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" className={feature === id ? "preview-side-active" : ""} aria-current={feature === id ? "page" : undefined} onClick={() => selectFeature(id)}>
              <Icon size={16} aria-hidden="true" /> <span>{label}</span>
            </button>
          ))}
          <div className="preview-focus"><Timer size={18} /><b>A little focus goes a long way.</b><span>Make time for what matters.</span></div>
        </nav>
        <div className="preview-content">
          <div className="preview-heading">
            <div><span className="eyebrow">TRY A SAMPLE LESSON</span><h3>{topic}.</h3></div>
            <label className="preview-topic-switch">Sample topic
              <select aria-label="Sample topic" value={topic} onChange={(event) => setTopic(event.target.value as keyof typeof lessons)}>
                <option>Programming 101</option><option>Cell Biology</option>
              </select>
            </label>
          </div>
          <div className="preview-mobile-features" aria-label="Guest demo features">
            {demoFeatures.map(({ id, label }) => <button key={id} type="button" className={feature === id ? "active" : ""} aria-pressed={feature === id} onClick={() => selectFeature(id)}>{label}</button>)}
          </div>
          <div className="demo-panel" aria-live="polite">
            {feature === "reviewer" && <section className="guest-reviewer"><div className="demo-meta"><span><FileText size={14} /> {lesson.source}</span><span>Sample source</span></div><h4>Reviewer Studio</h4>{!reviewerReady ? <><p>Turn this short reading into a clear study reviewer.</p><button type="button" className="pub-button reviewer-action-button" onClick={() => setReviewerReady(true)}><Sparkles size={15} /> Create reviewer</button></> : <><h5>Summary</h5><p>{lesson.summary}</p><h5>Key concepts</h5><ul>{lesson.concepts.map(([term, definition]) => <li key={term}><strong>{term}</strong> — {definition}.</li>)}</ul><div className="reviewer-actions"><button type="button" className="demo-inline-toggle" aria-expanded={showAnswers} onClick={() => setShowAnswers((value) => !value)}>Practice questions {showAnswers ? "−" : "+"}</button><button type="button" className="pub-button reviewer-action-button" onClick={saveReviewer}>Save to Notes</button></div>{showAnswers && <ul>{lesson.questions.map(([q, a]) => <li key={q}><strong>Q:</strong> {q}<br /><strong>A:</strong> {a}</li>)}</ul>}</>}</section>}
            {feature === "chat" && <section className="guest-chat"><div className="demo-meta"><span><MessageCircle size={14} /> AI Assistant</span><span>Grounded sample answers</span></div><h4>Ask about {topic}</h4><div className="chat-starters">{["Explain the big idea", "What should I remember?", "Give me an example"].map((prompt) => <button type="button" key={prompt} onClick={() => { setQuestion(prompt); setChatAnswer(topic === "Programming 101" ? "Think of a program as a set of small instructions: variables keep information, conditions make choices, loops repeat steps, and functions group useful behavior." : "A cell is a coordinated system: DNA in the nucleus stores instructions, ribosomes build proteins, and mitochondria help supply ATP."); }}>{prompt}</button>)}</div>{chatAnswer && <div className="guest-chat-answer"><p>{chatAnswer}</p><button type="button" className="citation-chip" onClick={() => setFeature("reviewer")}>{lesson.source} · Open source</button></div>}<form onSubmit={sendQuestion}><label className="sr-only" htmlFor="guest-chat-question">Ask a sample question</label><input id="guest-chat-question" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask about this sample…" /><button className="pub-button" type="submit">Ask</button></form></section>}
            {feature === "search" && <section className="guest-search">
              <div className="demo-meta"><span><Search size={14} /> Academic Search</span><span>Sample results · no live search</span></div>
              <div className="guest-search-tabs" role="tablist" aria-label="Search results view">{(["Papers", "Answer"] as const).map((name) => <button type="button" role="tab" aria-selected={searchTab === name} key={name} onClick={() => setSearchTab(name)}>{name}</button>)}</div>
              <label className="sr-only" htmlFor="guest-paper-query">Search sample papers</label><input className="guest-paper-query" id="guest-paper-query" placeholder="Search sample papers…" value={paperQuery} onChange={(event) => setPaperQuery(event.target.value)} />
              {searchTab === "Answer" ? <div className="guest-chat-answer"><strong>Study overview</strong><p>{lesson.summary}</p><button type="button" className="citation-chip" onClick={() => setFeature("reviewer")}>{lesson.source} · View source</button></div> : <>
                <div className="year-pills">{["Any time", "Since 2026", "Since 2025", "Since 2023"].map((year) => <button type="button" key={year} className={yearFilter === year ? "active" : ""} aria-pressed={yearFilter === year} onClick={() => { setYearFilter(year); setCustomRange(null); }}>{year}</button>)}<details><summary>Custom range</summary><div><label>From <input aria-label="From year" type="number" min="1900" max="2100" value={yearFrom} onChange={(event) => setYearFrom(event.target.value)} /></label><label>To <input aria-label="To year" type="number" min="1900" max="2100" value={yearTo} onChange={(event) => setYearTo(event.target.value)} /></label><button type="button" onClick={() => { const from = Number(yearFrom) || 1900; const to = Number(yearTo) || new Date().getFullYear(); setCustomRange([Math.min(from, to), Math.max(from, to)]); setYearFilter("Custom range"); }}>Apply</button></div></details></div>
                <div className="citation-style"><span>Sample papers</span><label>Citation style <select aria-label="Citation style" value={citationStyle} onChange={(event) => setCitationStyle(event.target.value)}><option>APA</option><option>IEEE</option><option>MLA</option></select></label></div>
                {papers.filter((paper) => (yearFilter === "Any time" || (yearFilter === "Custom range" ? !!customRange && paper.year >= customRange[0] && paper.year <= customRange[1] : paper.year >= Number(yearFilter.replace("Since ", "")))) && `${paper.title} ${paper.authors} ${paper.venue}`.toLowerCase().includes(paperQuery.trim().toLowerCase())).map((paper) => <article className="guest-paper" key={paper.title}><span className="paper-year">{paper.year}</span><p><strong>{paper.title}</strong></p><p className="paper-authors">{paper.authors}</p><small>{paper.venue}</small><blockquote>{citationStyle === "IEEE" ? `${paper.authors}, “${paper.title},” ${paper.venue}, ${paper.year}.` : citationStyle === "MLA" ? `${paper.authors}. “${paper.title}.” ${paper.venue}, ${paper.year}.` : `${paper.authors} (${paper.year}). ${paper.title}. ${paper.venue}.`}</blockquote><button type="button" onClick={() => void copyCitation(paper)}><Clipboard size={13} /> Copy citation</button></article>)}
                {papers.filter((paper) => (yearFilter === "Any time" || (yearFilter === "Custom range" ? !!customRange && paper.year >= customRange[0] && paper.year <= customRange[1] : paper.year >= Number(yearFilter.replace("Since ", "")))) && `${paper.title} ${paper.authors} ${paper.venue}`.toLowerCase().includes(paperQuery.trim().toLowerCase())).length === 0 && <p className="guest-no-results">No sample papers match these filters.</p>}
              </>}
            </section>}
            {feature === "mindmap" && <section className="guest-mindmap"><div className="demo-meta"><span><Network size={14} /> Concept map</span><span>Tap a concept to explore</span></div><div className="concept-map"><button type="button" className="concept-root" onClick={() => setSelectedNode(topic)}>{topic}</button><div className="concept-tree-children">{lesson.concepts.map(([term]) => <button type="button" key={term} className={selectedNode === term ? "active" : ""} aria-pressed={selectedNode === term} onClick={() => setSelectedNode(term)}>{term}</button>)}</div></div>{selectedNode && <p className="concept-explanation"><strong>{selectedNode}:</strong> {lesson.concepts.find(([term]) => term === selectedNode)?.[1] ?? lesson.summary}</p>}</section>}
            <div hidden={feature !== "flashcards"}><FlashcardDemo key={topic} topic={topic} /></div>
            <div hidden={feature !== "quiz"}><QuizDemo key={topic} topic={topic} /></div>
            {feature === "notes" && <div className="demo-notes"><label htmlFor="preview-note">My {topic} notes</label><textarea id="preview-note" name="preview-note" value={note} onChange={(event) => updateNote(event.target.value)} maxLength={4000} /><small>Sample notes stay in this page and are not sent to an account.</small></div>}
            {feature === "focus" && <section className="guest-focus"><div className="demo-meta"><span><Timer size={14} /> Focus Timer</span><span>Runs locally in this preview</span></div><div className="guest-timer" role="timer" aria-live="off">{String(Math.floor(seconds / 60)).padStart(2, "0")}:{String(seconds % 60).padStart(2, "0")}</div><div className="focus-actions"><button type="button" className="pub-button" onClick={() => setRunning((value) => !value)}>{running ? <Pause size={14} /> : <Play size={14} />}{running ? "Pause" : "Start"}</button><button type="button" onClick={() => { setRunning(false); setSeconds(shortBreak ? 5 * 60 : 25 * 60); }}>Reset</button><button type="button" aria-pressed={shortBreak} onClick={() => { setShortBreak((value) => !value); setRunning(false); setSeconds(shortBreak ? 25 * 60 : 5 * 60); }}>{shortBreak ? "Short break · 5 min" : "Focus · 25 min"}</button></div></section>}
          </div>
        </div>
      </div>
      <div className="preview-bottom guest-sandbox"><span><ShieldCheck size={15} /> No sign-in needed — try every feature right here.</span><Link to="/signup">Create a free account to upload your own files &amp; save to cloud. Start free →</Link></div>
    </div>
  );
}
export function Landing() {
  const [menu, showMenu] = useState(false);
  const [animationPaused, pauseAnimation] = useState(false);
  const [topic, setTopic] = useState<keyof typeof lessons>("Programming 101");
  const [feature, setFeature] = useState<DemoFeature>("flashcards");
  const [expandedNotebook, setExpandedNotebook] = useState<string | null>(null);
  const [tipRevealed, setTipRevealed] = useState(false);
  const [miniTimerRunning, setMiniTimerRunning] = useState(false);
  const [miniTimerSeconds, setMiniTimerSeconds] = useState(25 * 60);
  const { available: canInstall, installed, promptInstall } = usePWAInstall();
  const navigate = useNavigate();
  useEffect(() => {
    document.title = "CdMento — Make room for your next lightbulb moment";
    return initScrollEffects(document.querySelector(".playful-landing"));
  }, []);
  useEffect(() => {
    if (!miniTimerRunning) return;
    const timer = window.setInterval(() => setMiniTimerSeconds((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [miniTimerRunning]);
  const openGetApp = async () => {
    if (installed) {
      toast("CdMento is installed ✓", { action: { label: "Open Workspace", onClick: () => navigate("/workspace") } });
      return;
    }
    if (canInstall) {
      const accepted = await promptInstall();
      if (accepted) toast.success("CdMento installed ✓", { action: { label: "Open Workspace", onClick: () => navigate("/workspace") } });
      return;
    }
    navigate("/get-app");
  };
  return (
    <div
      className={`public-site playful-landing${animationPaused ? " motion-paused" : ""}`}
    >
      <div className="landing-scroll-progress" aria-hidden="true" />
      <a className="pub-skip" href="#landing-content">
        Skip to content
      </a>
      <header className="public-header">
        <PublicBrand />
        <nav
          aria-label="Main navigation"
          className={menu ? "public-nav open" : "public-nav"}
        >
          <a href="#features" onClick={() => showMenu(false)}>
            Why CdMento
          </a>
          <a href="#how-it-works" onClick={() => showMenu(false)}>
            How it works
          </a>
          <button type="button" onClick={() => { showMenu(false); void openGetApp(); }}>Get the app</button>
        </nav>
        <div className="public-header-actions">
          <ThemeToggle />
          <Link className="pub-login-link" to="/login">
            Log in
          </Link>
          <Link className="pub-button small" to="/signup">
            Start learning <ArrowUp />
          </Link>
          <button
            className="pub-menu"
            aria-label={menu ? "Close navigation" : "Open navigation"}
            aria-expanded={menu}
            onClick={() => showMenu(!menu)}
          >
            {menu ? <X /> : <Menu />}
          </button>
        </div>
      </header>
      <main id="landing-content" className="landing-main">
        <section className="landing-hero">
          <FlowingPaths paused={animationPaused} />
          <button
            className="animation-toggle"
            aria-pressed={animationPaused}
            onClick={() => pauseAnimation(!animationPaused)}
          >
            {animationPaused ? <Play size={13} /> : <Pause size={13} />}
            {animationPaused ? "Play animations" : "Pause animations"}
          </button>
          <motion.div {...fade} className="hero-copy">
            <span className="hero-badge">
              <Sparkles size={13} /> A little curiosity. A lot of possibility.
            </span>
            <h1>
              Less cramming.
              <br />
              <span className="live-headline">
                More lightbulbs<span className="purple-stop">.</span>
                <svg
                  className="headline-underline"
                  viewBox="0 0 600 20"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path d="M5 14 Q290 -1 595 10" />
                </svg>
              </span>
            </h1>
            <p>
              Your notes. Your flashcards. Your next “I get it.”
              <br className="desktop-break" /> A brighter place to find your
              study flow.
            </p>
            <div className="hero-actions">
              <Link to="/signup" className="pub-button">
                Find your study flow <ArrowRight size={18} />
              </Link>
              <a className="pub-secondary" href="#preview">
                Try the live demo <ArrowDown size={16} />
              </a>
            </div>
            <span className="hero-footnote">
              <Check size={14} /> A space to learn at your own pace
            </span>
          </motion.div>
          <span className="hero-star star-one" aria-hidden="true">
            ✦
          </span>
          <span className="hero-star star-two" aria-hidden="true">
            ✧
          </span>
          <span className="hero-star star-three" aria-hidden="true">
            ✦
          </span>
          <div className="curious-bulb" aria-hidden="true">
            <svg viewBox="0 0 130 155" fill="none">
              <path
                d="M43 100C37 89 20 78 20 52a45 45 0 0 1 90 0c0 26-17 37-23 48"
                fill="var(--mascot-bulb, #f0ca78)"
                stroke="#212629"
                strokeWidth="4"
              />
              <path
                d="M43 100h44v22a22 22 0 0 1-44 0z"
                fill="var(--mascot-base, #697a81)"
                stroke="#212629"
                strokeWidth="4"
              />
              <path d="M44 110h42M47 121h36" stroke="#212629" strokeWidth="4" />
              <ellipse cx="49" cy="58" rx="5" ry="8" fill="#212629" />
              <ellipse cx="81" cy="58" rx="5" ry="8" fill="#212629" />
              <path
                d="M53 77q12 13 24 0"
                stroke="#212629"
                strokeWidth="4"
                strokeLinecap="round"
              />
              <path
                d="M10 25 2 20M119 25l9-5M65 4V0"
                stroke="#212629"
                strokeWidth="4"
                strokeLinecap="round"
              />
              <ellipse cx="40" cy="72" rx="7" ry="4" fill="#e29970" />
              <ellipse cx="90" cy="72" rx="7" ry="4" fill="#e29970" />
            </svg>
            <span>Aha!</span>
          </div>
          <div className="floating-note note-one" aria-hidden="true">
            <span className="float-icon">
              <Layers size={18} />
            </span>
            A little practice.
            <br />
            <b>A lot remembered.</b>
          </div>
          <div className="floating-note note-two" aria-hidden="true">
            <span className="float-icon mint">
              <Check size={18} />
            </span>
            One step closer
            <br />
            <b>to “I get it.”</b>
          </div>
          <motion.div
            {...fade}
            transition={{ duration: 0.6, delay: 0.15 }}
            className="preview-wrap"
          >
            <StudyPreview topic={topic} setTopic={setTopic} feature={feature} setFeature={setFeature} />
          </motion.div>
        </section>
        <section className="tools-strip" aria-label="Your study toolkit">
          A home for every part of learning <span />
          <b>
            <FileText /> Notes
          </b>
          <b>
            <Layers /> Flashcards
          </b>
          <b>
            <GraduationCap /> Quizzes
          </b>
          <b>
            <Network /> Mind maps
          </b>
          <b>
            <Timer /> Focus
          </b>
        </section>
        <section id="features" className="public-section features-section">
          <motion.div {...fade} className="section-intro">
            <span className="eyebrow">LESS SCATTERED. MORE CONNECTED.</span>
            <h2>
              Give your study life
              <br />a little breathing room.
            </h2>
            <p>
              From the first page to the final review, keep the things you’re
              learning in one thoughtful space.
            </p>
          </motion.div>
          <div className="feature-grid">
            <motion.article {...fade} className="feature-block feature-wide">
              <div>
                <span className="feature-symbol lavender">
                  <BookOpen />
                </span>
                <h3>
                  Your materials.
                  <br />A place of their own.
                </h3>
                <p>
                  Bring your files and notes together in notebooks for each
                  subject. Spend less time searching and more time connecting
                  ideas.
                </p>
              </div>
              <div
                className="mini-notebooks"
                aria-label="Example notebook organization"
              >
                <button type="button" aria-expanded={expandedNotebook === "Biology notes"} aria-controls="biology-notebook-items" onClick={() => setExpandedNotebook(expandedNotebook === "Biology notes" ? null : "Biology notes")}>
                  <span className="mini-book violet">
                    <BookOpen />
                  </span>
                  <span>
                    Biology notes<small>Everything, in its place</small>
                  </span>
                  <ChevronDown size={15} className={expandedNotebook === "Biology notes" ? "rotated" : ""} />
                </button>
                {expandedNotebook === "Biology notes" && <div id="biology-notebook-items" className="notebook-contents"><span>Cell Structure.txt</span><span>Cell Structure Review</span><span>12 Flashcards</span><button type="button" onClick={() => { setTopic("Cell Biology"); setFeature("reviewer"); document.getElementById("preview")?.scrollIntoView({ behavior: "smooth" }); }}>Try in live demo →</button></div>}
                <button type="button" aria-expanded={expandedNotebook === "Design principles"} aria-controls="design-notebook-items" onClick={() => setExpandedNotebook(expandedNotebook === "Design principles" ? null : "Design principles")}>
                  <span className="mini-book peach">
                    <BookOpen />
                  </span>
                  <span>
                    Design principles<small>Room for your next idea</small>
                  </span>
                  <ChevronDown size={15} className={expandedNotebook === "Design principles" ? "rotated" : ""} />
                </button>
                {expandedNotebook === "Design principles" && <div id="design-notebook-items" className="notebook-contents"><span>Visual Hierarchy.pdf</span><span>Color Contrast Notes</span><button type="button" onClick={() => { setTopic("Programming 101"); setFeature("notes"); document.getElementById("preview")?.scrollIntoView({ behavior: "smooth" }); }}>Try in live demo →</button></div>}
                <span className="example-caption">
                  Example notebooks · you create your own
                </span>
              </div>
            </motion.article>
            <motion.article
              {...fade}
              className="feature-block feature-practice"
            >
              <span className="feature-symbol peach">
                <Layers />
              </span>
              <h3>
                Make remembering
                <br />a little more active.
              </h3>
              <p>
                Practice with flashcards and quizzes. Find the gaps, revisit the
                tricky bits, and learn one question at a time.
              </p>
              <button type="button" className={`mini-card-stack${tipRevealed ? " revealed" : ""}`} aria-label={tipRevealed ? "Hide study tip" : "Reveal study tip"} aria-pressed={tipRevealed} onClick={() => setTipRevealed((value) => !value)}>
                <div />
                <div />
                <div>
                  <Sparkles size={21} />
                  <b>{tipRevealed ? "Study tip" : "Oh, now it clicks."}</b>
                  <span>{tipRevealed ? "Try recalling the answer before you flip." : "A little progress, every day."}</span>
                </div>
              </button>
            </motion.article>
            <motion.article {...fade} className="feature-block feature-focus">
              <span className="feature-symbol mint">
                <Timer />
              </span>
              <h3>
                One thing at a time.
                <br />
                You’ve got this.
              </h3>
              <p>
                Set a focus timer, make space for a break, and give your
                attention to the task in front of you.
              </p>
              <div className="mini-timer">
                <svg viewBox="0 0 120 120">
                  <circle cx="60" cy="60" r="52" />
                  <circle cx="60" cy="60" r="52" />
                </svg>
                <span>
                  <b>{String(Math.floor(miniTimerSeconds / 60)).padStart(2, "0")}:{String(miniTimerSeconds % 60).padStart(2, "0")}</b>
                  <small>TIME TO FOCUS</small>
                </span>
                <button type="button" aria-label={miniTimerRunning ? "Pause focus preview timer" : "Start focus preview timer"} onClick={() => setMiniTimerRunning((value) => !value)}>{miniTimerRunning ? <Pause size={14} /> : <Play size={14} />}</button>
              </div>
            </motion.article>
          </div>
          <p className="ai-development-note">
            AI reviewers, source-grounded chat, academic search, flashcards,
            quizzes, and mind maps — all ready in one free workspace.
          </p>
        </section>
        <section id="how-it-works" className="public-section how-section">
          <div className="section-intro">
            <span className="eyebrow">
              FROM “WHERE DO I START?” TO “I’VE GOT THIS.”
            </span>
            <h2>A simpler study rhythm.</h2>
          </div>
          <div className="how-steps">
            {[
              {
                icon: Upload,
                title: "Bring it together",
                text: "Create a notebook and upload your course materials. Give every subject a home.",
              },
              {
                icon: FileText,
                title: "Make it your own",
                text: "Write notes, organize your thoughts, and connect the ideas that matter.",
              },
              {
                icon: GraduationCap,
                title: "Keep showing up",
                text: "Review a little, practice what you know, and build your own study routine.",
              },
            ].map(({ icon: Icon, title, text }, i) => (
              <motion.article {...fade} key={title}>
                <div className="step-top">
                  <span>0{i + 1}</span>
                  <Icon size={25} />
                </div>
                <h3>{title}</h3>
                <p>{text}</p>
              </motion.article>
            ))}
          </div>
        </section>
        <TopoBackground
          className="public-section final-cta"
          paused={animationPaused}
          speed={0.45}
          interval={0.085}
          labels={false}
        >
          <div className="final-cta-content">
            <span className="footer-spark" aria-hidden="true"><Sparkles size={34} /></span>
            <h2>
              Let’s make room
              <br />
              for your next big idea.
            </h2>
            <Link to="/signup" className="pub-button">
              Start your next chapter <ArrowRight size={18} />
            </Link>
            <p>Your materials. Your pace. Your CdMento.</p>
          </div>
        </TopoBackground>
      </main>
      <footer className="public-footer">
        <PublicBrand />
        <span>A little curiosity goes a long way.</span>
        <nav aria-label="Footer navigation"><a href="#features">Why CdMento</a><a href="#preview">Live Demo</a><button type="button" onClick={() => void openGetApp()}>Get the App</button><Link to="/login">Log in</Link><Link to="/signup">Start learning</Link></nav>
        <a href="#landing-content">Back to top ↑</a>
        <small>© {new Date().getFullYear()} CdMento</small>
      </footer>
    </div>
  );
}
export function GetAppPage() {
  const { available, installed, promptInstall } = usePWAInstall();
  const navigate = useNavigate();
  useEffect(() => {
    document.title = "Get the app — CdMento";
  }, []);
  const install = async () => {
    if (installed) {
      toast("CdMento is installed ✓", { action: { label: "Open Workspace", onClick: () => navigate("/workspace") } });
      return;
    }
    if (await promptInstall()) toast.success("CdMento installed ✓", { action: { label: "Open Workspace", onClick: () => navigate("/workspace") } });
  };
  return (
    <div className="public-site get-app-site">
      <header className="public-header">
        <PublicBrand />
        <div className="public-header-actions">
          <ThemeToggle />
          <Link className="auth-back" to="/">
            <ArrowLeft size={15} /> Back to home
          </Link>
        </div>
      </header>
      <main className="get-app-main">
        <section id="download" className="public-section download-section">
          <div className="download-copy">
            <span className="eyebrow">A LITTLE LEARNING. ANYWHERE.</span>
            <h1>Your study space.<br />One tap away.</h1>
            <p>Install CdMento as a home-screen shortcut. Your study workspace opens in a clean app-like window—no APK required.</p>
            {installed ? <div className="install-available"><CheckCircle2 size={18} /> CdMento is installed ✓</div> : available ? <button type="button" className="pub-button" onClick={() => void install()}><Smartphone size={17} /> Install CdMento</button> : <div className="install-guide"><h2>Install in two steps</h2><ol><li><strong>Chrome, Edge, or Brave:</strong> open the browser menu (⋮), then choose <em>Install CdMento</em> or <em>Add to Home screen</em>.</li><li><strong>iPhone or iPad:</strong> in Safari, tap Share, then <em>Add to Home Screen</em>.</li></ol><p>If you don’t see the install option yet, open this page in a supported browser and try again.</p></div>}
            <Link to="/workspace" className="download-web-link">Open Web App <ArrowRight size={16} /></Link>
          </div>
          <div
            className="phone-scene"
            aria-label="Concept preview of the future CdMento mobile app"
          >
            <span className="phone-orbit" />
            <span className="phone-spark"><Sparkles size={20} /></span>
            <div className="phone-frame">
              <div className="phone-notch" />
              <PublicBrand />
              <span className="phone-greeting">Hey, curious mind.</span>
              <h3>
                A little progress
                <br />
                starts <em>here.</em>
              </h3>
              <div className="phone-subject">
                <span>
                  <BookOpen size={20} />
                </span>
                <div>
                  My learning space<small>Make room for your ideas</small>
                </div>
              </div>
              <div className="phone-tool-grid">
                <div>
                  <Layers />
                  Flashcards
                </div>
                <div>
                  <FileText />
                  Notes
                </div>
                <div>
                  <Network />
                  Mind maps
                </div>
                <div>
                  <Timer />
                  Focus
                </div>
              </div>
              <span className="phone-concept">INSTALLABLE WEB APP</span>
            </div>
          </div>
        </section>
      </main>
      <footer className="public-footer">
        <PublicBrand />
        <span>A little curiosity goes a long way.</span>
        <Link to="/">Back to home</Link>
        <small>© {new Date().getFullYear()} CdMento</small>
      </footer>
    </div>
  );
}

function ArrowUp() {
  return <ArrowRight size={15} className="diagonal-arrow" />;
}

function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="public-site auth-site">
      <header className="public-header">
        <PublicBrand />
        <div className="public-header-actions">
          <ThemeToggle />
          <Link className="auth-back" to="/">
            <ArrowLeft size={15} /> Back to home
          </Link>
        </div>
      </header>
      <main className="auth-main">
        <section className="auth-form-column">{children}</section>
        <aside className="auth-story">
          <span className="eyebrow">YOUR NEXT CHAPTER STARTS HERE</span>
          <h2>
            A little curiosity.
            <br />A world of
            <br />
            <em>possibilities.</em>
          </h2>
          <p>
            A home for your notes, a rhythm for your practice, and a little more
            space to think.
          </p>
          <div className="auth-art">
            <div className="auth-art-card back-card" />
            <div className="auth-art-card">
              <span>
                <Sparkles size={20} /> A NOTE TO YOUR FUTURE SELF
              </span>
              <h3>You don’t have to learn it all today.</h3>
              <p>Just take the next small step.</p>
              <div>
                <span className="auth-check">
                  <Check size={16} />
                </span>
                Progress starts with showing up.
              </div>
            </div>

          </div>
          <div className="auth-story-bottom">
            <span>
              <ShieldCheck size={16} /> Your own learning space
            </span>
            <span>
              <BookOpen size={16} /> Built around your materials
            </span>
          </div>
        </aside>
      </main>
    </div>
  );
}
const offlineMessage =
  "Account services are not connected yet. Please try again later.";
export function authError(error: unknown) {
  if (error instanceof ApiError)
    return error.message;
  const code = (error as { code?: string })?.code;
  if (
    [
      "auth/invalid-credential",
      "auth/user-not-found",
      "auth/wrong-password",
    ].includes(code || "")
  )
    return "The email or password is incorrect. Please try again.";
  if (code === "auth/email-already-in-use")
    return "An account already uses this email. Try logging in or resetting your password.";
  if (code === "auth/too-many-requests")
    return "Too many attempts. Please wait a moment and try again.";
  if (code === "auth/network-request-failed")
    return "We couldn’t connect. Check your connection and try again.";
  if (
    code === "auth/expired-action-code" ||
    code === "auth/invalid-action-code"
  )
    return "This link has expired or has already been used. Please request a new one.";
  if (
    code === "auth/weak-password" ||
    code === "auth/password-does-not-meet-requirements"
  )
    return "Choose a stronger password that meets the account requirements.";
  if (code === "auth/popup-blocked")
    return "The sign-in popup was blocked by your browser. Please allow popups for this site.";
  if (code === "auth/account-exists-with-different-credential")
    return "An account already exists with this email using a different sign-in method.";
  if (error instanceof Error && error.message === offlineMessage)
    return offlineMessage;
  return "We couldn’t complete that request. Please try again.";
}
async function requireAccounts() {
  if (!firebaseAuth) throw new Error(offlineMessage);
  try {
    const health = await api("/health");
    if (health.auth_mode !== "firebase") throw new Error(offlineMessage);
  } catch {
    throw new Error(offlineMessage);
  }
  return firebaseAuth;
}
function GoogleIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.8-2.4 3.66v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.15z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.26 21.36 7.33 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.27a7.19 7.19 0 0 1 0-4.54V6.58H1.25a11.96 11.96 0 0 0 0 10.84l4.03-3.15z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.33 0 3.26 2.64 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
      />
    </svg>
  );
}
function PasswordField({
  id,
  value,
  onChange,
  label = "Password",
  autoComplete = "current-password",
  error,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  autoComplete?: string;
  error?: string;
}) {
  const [visible, show] = useState(false);
  return (
    <label className="auth-label" htmlFor={id}>
      {label}
      <span className="password-wrap">
        <input
          id={id}
          name={id}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        <button
          type="button"
          aria-label={
            visible
              ? `Hide ${label.toLowerCase()}`
              : `Show ${label.toLowerCase()}`
          }
          onClick={() => show(!visible)}
        >
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </span>
      {error && (
        <small id={`${id}-error`} className="auth-field-error">
          {error}
        </small>
      )}
    </label>
  );
}
export function AuthPage({ mode }: { mode: "login" | "signup" | "reset" }) {
  const { user, demo, loading, loginDemo, loginGoogle, loginPassword } = useSession();
  const accountUser = user || demo;
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const signup = mode === "signup",
    reset = mode === "reset";
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [sent, setSent] = useState(false);
  const [demoAvailable, setDemoAvailable] = useState(false);
  const googleConfigured = !!import.meta.env.VITE_GOOGLE_CLIENT_ID;
  // Hosted Google builds know their auth mode from the OAuth client ID, so the
  // sign-in form can appear immediately instead of waiting on a cold API.
  const [authMode, setAuthMode] = useState(() =>
    googleConfigured && import.meta.env.PROD ? "google" : "checking",
  );
  const [healthAttempt, retryHealth] = useState(0);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    api("/health", { signal: controller.signal })
      .then((health) => {
        if (active) {
          setAuthMode(health.auth_mode);
          setDemoAvailable(
            mode === "login" && health.auth_mode === "local" && !!health.demo_account_available,
          );
        }
      })
      .catch(() => {
        if (!active) return;
        // Keep Google sign-in visible when the health probe is slow. A real
        // sign-in attempt will still report a server failure.
        if (!(googleConfigured && import.meta.env.PROD)) {
          setAuthMode("unavailable");
          setDemoAvailable(false);
        }
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [mode, healthAttempt]);
  const googleMode = authMode === "google";
  const firebaseMode = authMode === "firebase" && !!firebaseAuth;
  const localDemoMode = authMode === "local" && demoAvailable;
  const signInReady = googleMode || firebaseMode || localDemoMode;
  useEffect(() => {
    setError("");
    setFields({});
    setPassword("");
    setConfirm("");
    setSent(false);
    document.title = `${signup ? "Create your account" : reset ? "Reset your password" : "Welcome back"} - CdMento`;
  }, [mode]);
  if (!loading && accountUser && !reset && !busy)
    return (
      <Navigate
        to={
          accountUser.emailVerified
            ? next
            : `/verify-email?next=${encodeURIComponent(next)}`
        }
        replace
      />
    );
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const issues: Record<string, string> = {};
    if (signup && !name.trim()) issues.name = "Enter your name.";
    if (signup && password.length < 8)
      issues.password = "Use at least 8 characters.";
    if (signup && password !== confirm)
      issues.confirm = "Your passwords don't match.";
    setFields(issues);
    if (Object.keys(issues).length) return;
    setBusy(true);
    try {
      if (demoAvailable && !signup && !reset) {
        await loginDemo(email.trim(), password, remember);
        navigate(next, { replace: true });
        return;
      }
      if (googleMode) {
        if (signup) {
          await api("/auth/email/signup", {
            method: "POST",
            body: json({ email: email.trim(), password, display_name: name.trim() }),
          });
          setSent(true);
          return;
        }
        if (reset) {
          await api("/auth/email/password-reset/request", {
            method: "POST",
            body: json({ email: email.trim() }),
          });
          setSent(true);
          return;
        }
        await loginPassword(email.trim(), password, remember);
        navigate(next, { replace: true });
        return;
      }
      const auth = await requireAccounts();
      if (reset) {
        try {
          await sendPasswordResetEmail(auth, email.trim(), {
            url: window.location.origin + "/login",
          });
        } catch (error) {
          if ((error as { code?: string }).code !== "auth/user-not-found")
            throw error;
        }
        setSent(true);
      } else {
        await setPersistence(
          auth,
          remember ? browserLocalPersistence : browserSessionPersistence,
        );
        if (signup) {
          const credential = await createUserWithEmailAndPassword(
            auth,
            email.trim(),
            password,
          );
          await updateProfile(credential.user, { displayName: name.trim() });
          try {
            await sendEmailVerification(credential.user, {
              url: window.location.origin + "/verify-email",
            });
          } catch {
            /* The verification page can resend the email without repeating account creation. */
          }
          navigate(`/verify-email?next=${encodeURIComponent(next)}`, {
            replace: true,
          });
        } else {
          const credential = await signInWithEmailAndPassword(
            auth,
            email.trim(),
            password,
          );
          navigate(
            credential.user.emailVerified
              ? next
              : `/verify-email?next=${encodeURIComponent(next)}`,
            { replace: true },
          );
        }
      }
    } catch (e) {
      setError(authError(e));
    } finally {
      setBusy(false);
    }
  }
  async function handleGoogleSignIn() {
    setError("");
    setGoogleBusy(true);
    try {
      const auth = await requireAccounts();
      await setPersistence(
        auth,
        remember ? browserLocalPersistence : browserSessionPersistence,
      );
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      let credential: UserCredential;
      try {
        credential = await signInWithPopup(auth, provider);
      } catch (error) {
        if ((error as { code?: string }).code !== "auth/popup-blocked")
          throw error;
        await signInWithRedirect(auth, provider);
        return;
      }
      navigate(
        credential.user.emailVerified
          ? next
          : `/verify-email?next=${encodeURIComponent(next)}`,
        { replace: true },
      );
    } catch (e: unknown) {
      const code = (e as { code?: string })?.code;
      if (code !== "auth/popup-closed-by-user") {
        setError(authError(e));
      }
    } finally {
      setGoogleBusy(false);
    }
  }
  async function handleGoogleCredential(credential: string) {
    setError("");
    setGoogleBusy(true);
    try {
      // Register-if-needed and sign in in one step so Google continues straight
      // into the existing workspace instead of stopping at a confirmation screen.
      await loginGoogle(credential, remember, true);
      navigate(next, { replace: true });
    } catch (e) {
      setError(authError(e));
    } finally {
      setGoogleBusy(false);
    }
  }
  const suffix = `?next=${encodeURIComponent(next)}`;
  return (
    <AuthShell>
      <motion.div
        className="auth-form-inner"
        key={mode}
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
      >
        <span className="auth-icon">
          {reset ? <Mail /> : signup ? <Sparkles /> : <BookOpen />}
        </span>
        <span className="eyebrow">
          {reset
            ? "LET’S GET YOU BACK IN"
            : signup
              ? "MAKE A LITTLE ROOM FOR LEARNING"
              : "GOOD TO HAVE YOU HERE"}
        </span>
        <h1>
          {reset
            ? "Forgot your password?"
            : signup
              ? "Your next chapter awaits."
              : "Welcome back,\ncurious mind."}
        </h1>
        <p className="auth-description">
          {reset
            ? "It happens. Enter your email and we’ll help you reset it."
            : signup
              ? "Create your own space to learn, practice, and grow."
              : "A fresh perspective is just a sign-in away."}
        </p>
        {!signInReady ? (
          <div className="auth-notice" role="status">
            <p>
              {authMode === "checking"
                ? "Checking account services…"
                : authMode === "unavailable"
                  ? "Can’t reach account services. Start the backend and try again."
                  : "Sign-in is not configured for this mode."}
            </p>
            {authMode !== "checking" && (
              <button
                type="button"
                className="auth-text-button"
                onClick={() => retryHealth((attempt) => attempt + 1)}
              >
                Try again
              </button>
            )}
          </div>
        ) : sent ? (
          <div className="auth-success" role="status">
            <CheckCircle2 />
            <h3>{signup ? "Verify your email." : "Check your inbox."}</h3>
            <p>
              {signup
                ? `If this email can be registered, a verification link will arrive at ${email}. Check your spam folder, and open the link before logging in.`
                : `If an account exists for ${email}, you’ll receive a password reset link. Check your spam folder too. If you normally sign in with Google, use Continue with Google instead.`}
            </p>
            <Link className="pub-button" to={`/login${suffix}`}>
              Back to log in <ArrowRight size={16} />
            </Link>
          </div>
        ) : (
          <>
            {!reset && googleMode && (
              <div className="auth-provider-option">
                {googleBusy ? (
                  <p className="auth-notice" role="status"><LoaderCircle className="loading-spin" size={18} /> Signing in…</p>
                ) : (
                  <GoogleSignInButton
                    onCredential={handleGoogleCredential}
                    onError={setError}
                  />
                )}
                <div className="auth-divider" role="separator" aria-label="or">
                  <span>or continue with email</span>
                </div>
              </div>
            )}
            {!reset && firebaseMode && (
              <div className="auth-provider-option">
                <button
                  type="button"
                  className="auth-google-btn"
                  onClick={handleGoogleSignIn}
                  disabled={googleBusy}
                  aria-label="Continue with Google"
                >
                  {googleBusy ? (
                    <LoaderCircle className="loading-spin" size={18} />
                  ) : (
                    <GoogleIcon size={18} />
                  )}
                  <span>Continue with Google</span>
                </button>
                <div className="auth-divider" role="separator" aria-label="or">
                  <span>or continue with email</span>
                </div>
              </div>
            )}
            {reset && googleMode && (
              <p className="auth-notice">If you use Google to sign in, choose Continue with Google on the login page.</p>
            )}
            <form onSubmit={submit} className="auth-form" key={location.pathname}>
            {demoAvailable && (
              <div className="auth-notice" role="status">
                Local demo account · your workspace is saved on this computer.
              </div>
            )}
            {signup && (
              <label className="auth-label" htmlFor="full-name">
                Your name
                <input
                  id="full-name"
                  name="name"
                  autoComplete="name"
                  placeholder="What should we call you?"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={100}
                  required
                  aria-invalid={!!fields.name}
                />
                {fields.name && (
                  <small className="auth-field-error">{fields.name}</small>
                )}
              </label>
            )}
            <label className="auth-label" htmlFor="email">
              Email address
              <input
                id="email"
                name="email"
                autoComplete="email"
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </label>
            {!reset && (
              <PasswordField
                id="password"
                value={password}
                onChange={setPassword}
                autoComplete={signup ? "new-password" : "current-password"}
                error={fields.password}
              />
            )}
            {signup && (
              <>
                <span className="password-help">
                  Make it yours. Use at least 8 characters.
                </span>
                <PasswordField
                  id="confirm-password"
                  label="Confirm password"
                  value={confirm}
                  onChange={setConfirm}
                  autoComplete="new-password"
                  error={fields.confirm}
                />
              </>
            )}
            {!reset && (
              <div className="auth-form-options">
                <label>
                  <input
                    id="remember-session"
                    name="remember"
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                  />{" "}
                  Keep me signed in
                </label>
                {!signup && (
                  <Link to={`/forgot-password${suffix}`}>Forgot password?</Link>
                )}
              </div>
            )}
            {error && (
              <p className="auth-error" role="alert">
                {error}
              </p>
            )}
            <button
              className="pub-button auth-submit"
              disabled={busy}
              type="submit"
            >
              {busy ? (
                <>
                  <LoaderCircle className="loading-spin" size={18} /> One
                  moment…
                </>
              ) : (
                <>
                  {reset
                    ? "Send reset link"
                    : signup
                      ? "Create my account"
                      : "Let’s get learning"}
                  <ArrowRight size={18} />
                </>
              )}
            </button>
            </form>
          </>
        )}
        <p className="auth-switch">
          {reset ? (
            <Link to={`/login${suffix}`}>
              <ArrowLeft size={14} /> Back to log in
            </Link>
          ) : signup ? (
            <>
              Already have an account?{" "}
              <Link to={`/login${suffix}`}>Log in</Link>
            </>
          ) : (
            <>
              New around here?{" "}
              <Link to={`/signup${suffix}`}>Create an account</Link>
            </>
          )}
        </p>
        <div className="auth-trust">
          <ShieldCheck size={15} /> A space that’s yours, from the very first
          note.
        </div>
      </motion.div>
    </AuthShell>
  );
}
export function VerifyPage() {
  const { user, loading, refresh, logout } = useSession();
  const firebaseUser = user && "getIdToken" in user ? user : null;
  const [params] = useSearchParams();
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [cooldown, setCooldown] = useState(0);
  useEffect(() => {
    if (!cooldown) return;
    const timer = setTimeout(() => setCooldown(cooldown - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  if (loading)
    return (
      <div className="public-site public-loading" role="status">
        Checking your account…
      </div>
    );
  if (!firebaseUser) return <Navigate to="/login" replace />;
  if (firebaseUser.emailVerified)
    return <Navigate to={safeNext(params.get("next"))} replace />;
  return (
    <AuthShell>
      <div className="auth-form-inner">
        <span className="auth-icon">
          <Mail />
        </span>
        <span className="eyebrow">ONE LITTLE STEP LEFT</span>
        <h1>Check your inbox.</h1>
        <p className="auth-description">
          Open the verification email sent to <strong>{firebaseUser.email}</strong>,
          then come back here. Check your spam folder if you don’t see it.
        </p>
        <div className="auth-form">
          <button
            className="pub-button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setMessage("");
              try {
                await refresh();
                if (!firebaseUser.emailVerified)
                  setMessage(
                    "Your email hasn’t been verified yet. Open the link in your email first.",
                  );
              } catch (e) {
                setMessage(authError(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            I’ve verified my email <ArrowRight size={17} />
          </button>
          <button
            className="pub-secondary"
            disabled={busy || !!cooldown}
            onClick={async () => {
              setBusy(true);
              try {
                await sendEmailVerification(firebaseUser, {
                  url: window.location.origin + "/verify-email",
                });
                setCooldown(60);
                setMessage("Verification email sent. Please check your inbox.");
              } catch (e) {
                setMessage(authError(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {cooldown ? `Resend in ${cooldown}s` : "Resend verification email"}
          </button>
          <p role="status" className="auth-description">
            {message}
          </p>
          <button
            className="auth-text-button"
            disabled={busy}
            onClick={() => logout().catch((e) => setMessage(authError(e)))}
          >
            Use a different account
          </button>
        </div>
      </div>
    </AuthShell>
  );
}
export function ActionPage() {
  const [params] = useSearchParams();
  const mode = params.get("mode"),
    code = params.get("oobCode") || "",
    token = params.get("token") || "";
  const [password, setPassword] = useState(""),
    [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false),
    [done, setDone] = useState(false),
    [error, setError] = useState("");
  const { refresh } = useSession();
  const valid = (mode === "verifyEmail" || mode === "resetPassword") && !!(code || token);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (
      mode === "resetPassword" &&
      (password.length < 8 || password !== confirm)
    ) {
      setError("Use at least 8 characters and make sure your passwords match.");
      return;
    }
    setBusy(true);
    try {
      if (token) {
        if (mode === "verifyEmail") {
          await api("/auth/email/verify", {
            method: "POST",
            body: json({ token }),
          });
        } else {
          await api("/auth/email/password-reset/confirm", {
            method: "POST",
            body: json({ token, password }),
          });
        }
      } else {
        if (!firebaseAuth) throw new Error(offlineMessage);
        if (mode === "verifyEmail") {
          await applyActionCode(firebaseAuth, code);
          await refresh();
        } else {
          await verifyPasswordResetCode(firebaseAuth, code);
          await confirmPasswordReset(firebaseAuth, code, password);
        }
      }
      setDone(true);
    } catch (e) {
      setError(authError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthShell>
      <div className="auth-form-inner">
        <span className="auth-icon">
          <ShieldCheck />
        </span>
        <h1>
          {done
            ? "You’re all set."
            : !valid
              ? "This link isn’t valid."
              : mode === "verifyEmail"
                ? "Verify your email."
                : "A fresh start."}
        </h1>
        <p className="auth-description">
          {done
            ? "Your account has been updated. You can continue to CdMento."
            : !valid
              ? "Request a new link from the login or email verification page."
              : mode === "verifyEmail"
                ? "Confirm your email to open your own learning space."
                : "Choose a new password for your CdMento account."}
        </p>
        {done || !valid ? (
          <Link className="pub-button" to="/login">
            Continue to log in <ArrowRight size={17} />
          </Link>
        ) : (
          <form className="auth-form" onSubmit={submit}>
            {mode === "resetPassword" && (
              <>
                <PasswordField
                  id="new-password"
                  label="New password"
                  value={password}
                  onChange={setPassword}
                  autoComplete="new-password"
                />
                <PasswordField
                  id="confirm-new-password"
                  label="Confirm password"
                  value={confirm}
                  onChange={setConfirm}
                  autoComplete="new-password"
                />
              </>
            )}
            {error && (
              <p role="alert" className="auth-error">
                {error}
              </p>
            )}
            <button className="pub-button" disabled={busy}>
              {busy
                ? "One moment…"
                : mode === "verifyEmail"
                  ? "Verify my email"
                  : "Save new password"}
            </button>
          </form>
        )}
      </div>
    </AuthShell>
  );
}
