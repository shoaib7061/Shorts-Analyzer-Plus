import { useState, useRef, useEffect, useCallback } from "react";
import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Loader2, Zap, Target, TrendingUp, AlertTriangle, CheckCircle2,
  XCircle, Copy, Check, Link, Upload, FileText, X, Volume2, VolumeX,
  EyeOff, Lightbulb, Eye, Heart, MessageCircle, BarChart3, Calendar
} from "lucide-react";
import { useAnalyzeShort, useAnalyzeShortFromUrl } from "@workspace/api-client-react";
import NotFound from "@/pages/not-found";

const queryClient = new QueryClient();

type ShortAnalysis = {
  overallScore: number;
  overallVerdict: string;
  hook: { rating: "best" | "good" | "average" | "not_good"; verdict: string; explanation: string };
  strengths: { title: string; description: string }[];
  weakPoints: { title: string; description: string; suggestion: string }[];
  improvements: { area: string; tip: string }[];
  improvedScript: string;
  scriptBreakdown: string;
  videoStats?: VideoStats | null;
};

type VideoStats = {
  available: boolean;
  title?: string;
  channel?: string;
  views?: string;
  likes?: string | null;
  comments?: string | null;
  publishedAt?: string;
  thumbnail?: string | null;
};

type GeneratedScript = { script: string; breakdown: string; hooks: string[] };

function extractVideoId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "youtu.be") return parsed.pathname.slice(1).split("?")[0];
    if (parsed.hostname.includes("youtube.com")) {
      const m = parsed.pathname.match(/\/shorts\/([^/?]+)/);
      if (m) return m[1];
      return parsed.searchParams.get("v");
    }
    return null;
  } catch { return null; }
}

function fmtNum(n: string | null | undefined): string {
  if (!n) return "—";
  const num = Number(n);
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(1) + "M";
  if (num >= 1_000) return (num / 1_000).toFixed(1) + "K";
  return num.toLocaleString();
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const d = Math.floor(diff / 86400000);
  if (d < 1) return "today";
  if (d === 1) return "yesterday";
  if (d < 30) return `${d} days ago`;
  if (d < 365) return `${Math.floor(d / 30)} months ago`;
  return `${Math.floor(d / 365)} years ago`;
}

type VideoStep = "extracting" | "uploading" | "transcribing" | "analyzing" | null;

const VIDEO_STEPS: { key: VideoStep; label: string; sub: string }[] = [
  { key: "extracting",   label: "Extracting audio",   sub: "Processing video locally in your browser" },
  { key: "uploading",    label: "Uploading audio",     sub: "Sending ~2 MB to server — very fast" },
  { key: "transcribing", label: "Transcribing speech", sub: "Running Whisper AI on the audio" },
  { key: "analyzing",    label: "Analyzing with AI",   sub: "Generating feedback and rewrite" },
];

// ---- Browser-side audio extraction (avoids uploading the large video file) ----
function wavBlobFromAudioBuffer(buffer: AudioBuffer): Blob {
  const numSamples = buffer.length;
  const sampleRate = buffer.sampleRate;
  const dataLength = numSamples * 2; // 16-bit mono
  const ab = new ArrayBuffer(44 + dataLength);
  const v = new DataView(ab);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + dataLength, true);
  str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, dataLength, true);
  const ch = buffer.getChannelData(0);
  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, ch[i]));
    v.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Blob([ab], { type: "audio/wav" });
}

async function extractAudioInBrowser(file: File): Promise<Blob> {
  const arrayBuffer = await file.arrayBuffer();
  const audioCtx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await audioCtx.decodeAudioData(arrayBuffer);
  } finally {
    audioCtx.close().catch(() => {});
  }
  const targetSR = 16000;
  const length = Math.ceil(decoded.duration * targetSR);
  const offline = new OfflineAudioContext(1, length, targetSR);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start();
  const rendered = await offline.startRendering();
  return wavBlobFromAudioBuffer(rendered);
}

function getScoreColor(score: number) {
  if (score >= 80) return "text-emerald-500";
  if (score >= 60) return "text-amber-500";
  return "text-rose-500";
}

function getRatingBadgeProps(rating: "best" | "good" | "average" | "not_good") {
  switch (rating) {
    case "best":     return { className: "bg-emerald-500/10 text-emerald-500 border-emerald-500/20", icon: <CheckCircle2 className="w-4 h-4 mr-1" /> };
    case "good":     return { className: "bg-teal-500/10 text-teal-500 border-teal-500/20",         icon: <CheckCircle2 className="w-4 h-4 mr-1" /> };
    case "average":  return { className: "bg-amber-500/10 text-amber-500 border-amber-500/20",      icon: <AlertTriangle className="w-4 h-4 mr-1" /> };
    case "not_good": return { className: "bg-rose-500/10 text-rose-500 border-rose-500/20",         icon: <XCircle className="w-4 h-4 mr-1" /> };
  }
}

// --- TTS hook ---
function useTTS() {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const supported = typeof window !== "undefined" && "speechSynthesis" in window;

  const speak = useCallback((text: string) => {
    if (!supported) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.rate = 0.95;
    utterance.onstart = () => setIsSpeaking(true);
    utterance.onend = () => setIsSpeaking(false);
    utterance.onerror = () => setIsSpeaking(false);
    window.speechSynthesis.speak(utterance);
  }, [supported]);

  const stop = useCallback(() => {
    if (!supported) return;
    window.speechSynthesis.cancel();
    setIsSpeaking(false);
  }, [supported]);

  useEffect(() => () => { if (supported) window.speechSynthesis.cancel(); }, [supported]);

  return { isSpeaking, speak, stop, supported };
}

// --- Shared components ---
function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="p-4 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive flex items-start gap-3">
      <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
      <div>
        <h4 className="font-semibold">Analysis Failed</h4>
        <p className="text-sm opacity-90">{message}</p>
      </div>
    </div>
  );
}

function SimpleLoading({ label, sub }: { label: string; sub?: string }) {
  return (
    <div className="w-full py-16 flex flex-col items-center gap-6 border border-border/40 rounded-xl bg-card/20">
      <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center border border-primary/20 animate-pulse">
        <Zap className="w-8 h-8 text-primary animate-bounce" />
      </div>
      <div className="text-center">
        <h3 className="text-xl font-bold">{label}</h3>
        {sub && <p className="text-muted-foreground mt-1">{sub}</p>}
      </div>
    </div>
  );
}

function VideoProgress({ step }: { step: VideoStep }) {
  return (
    <div className="w-full py-10 flex flex-col items-center gap-8 border border-border/40 rounded-xl bg-card/20 px-6">
      <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center border border-primary/20 animate-pulse">
        <Zap className="w-8 h-8 text-primary animate-bounce" />
      </div>
      <div className="w-full max-w-sm flex flex-col gap-3">
        {VIDEO_STEPS.map((s, i) => {
          const stepIdx = VIDEO_STEPS.findIndex((x) => x.key === step);
          const isDone = i < stepIdx;
          const isActive = s.key === step;
          return (
            <div key={s.key} className={`flex items-center gap-3 p-3 rounded-lg transition-all ${isActive ? "bg-primary/10 border border-primary/20" : isDone ? "opacity-50" : "opacity-30"}`}>
              <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${isDone ? "bg-emerald-500" : isActive ? "bg-primary animate-pulse" : "bg-muted"}`}>
                {isDone ? <Check className="w-3 h-3 text-white" /> : <span className="text-xs font-bold text-white">{i + 1}</span>}
              </div>
              <div>
                <p className={`text-sm font-semibold ${isActive ? "text-primary" : "text-foreground"}`}>{s.label}</p>
                {isActive && <p className="text-xs text-muted-foreground">{s.sub}</p>}
              </div>
              {isActive && <Loader2 className="w-4 h-4 ml-auto text-primary animate-spin" />}
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">This can take 30–90 seconds for longer videos</p>
    </div>
  );
}

// --- Video stats card ---
function VideoStatsCard({ stats, loading }: { stats: VideoStats | null; loading: boolean }) {
  if (!loading && !stats) return null;
  if (loading) {
    return (
      <div className="flex items-center gap-3 p-4 rounded-xl border border-border/40 bg-card/30 animate-pulse">
        <div className="w-24 h-14 rounded-lg bg-muted/50 shrink-0" />
        <div className="flex flex-col gap-2 flex-1">
          <div className="h-4 bg-muted/50 rounded w-3/4" />
          <div className="h-3 bg-muted/50 rounded w-1/2" />
          <div className="flex gap-4 mt-1">
            <div className="h-3 bg-muted/50 rounded w-16" />
            <div className="h-3 bg-muted/50 rounded w-16" />
            <div className="h-3 bg-muted/50 rounded w-16" />
          </div>
        </div>
      </div>
    );
  }
  if (!stats) return null;

  const engagementRate = stats.likes && stats.views && Number(stats.views) > 0
    ? ((Number(stats.likes) / Number(stats.views)) * 100).toFixed(2) + "%"
    : null;

  return (
    <div className="rounded-xl border border-border/40 bg-card/30 overflow-hidden">
      <div className="flex gap-4 p-4">
        {stats.thumbnail && (
          <img src={stats.thumbnail} alt={stats.title} className="w-28 h-16 object-cover rounded-lg shrink-0 border border-border/30" />
        )}
        <div className="flex flex-col justify-between flex-1 min-w-0">
          <div>
            <p className="font-semibold text-sm leading-snug line-clamp-2">{stats.title}</p>
            <div className="flex items-center gap-2 mt-1 text-xs text-muted-foreground">
              <span>{stats.channel}</span>
              {stats.publishedAt && <><span>•</span><span className="flex items-center gap-1"><Calendar className="w-3 h-3" />{timeAgo(stats.publishedAt)}</span></>}
            </div>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-3 border-t border-border/30 divide-x divide-border/30">
        <div className="flex flex-col items-center py-3 gap-1">
          <Eye className="w-4 h-4 text-primary" />
          <span className="text-lg font-bold">{fmtNum(stats.views)}</span>
          <span className="text-xs text-muted-foreground">Views</span>
        </div>
        <div className="flex flex-col items-center py-3 gap-1">
          <Heart className="w-4 h-4 text-rose-500" />
          <span className="text-lg font-bold">{fmtNum(stats.likes)}</span>
          <span className="text-xs text-muted-foreground">Likes</span>
        </div>
        <div className="flex flex-col items-center py-3 gap-1">
          <MessageCircle className="w-4 h-4 text-amber-500" />
          <span className="text-lg font-bold">{fmtNum(stats.comments)}</span>
          <span className="text-xs text-muted-foreground">Comments</span>
        </div>
      </div>
      {engagementRate && (
        <div className="px-4 py-2 bg-emerald-500/5 border-t border-emerald-500/10 flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-emerald-500" />
          <span className="text-xs text-emerald-500 font-medium">Engagement rate: {engagementRate}</span>
          <span className="text-xs text-muted-foreground ml-auto">AI will explain why this video got these numbers</span>
        </div>
      )}
    </div>
  );
}

// --- Results panel for analysis ---
function ResultsPanel({ result, copied, onCopy }: { result: ShortAnalysis; copied: boolean; onCopy: (t: string) => void }) {
  const { isSpeaking, speak, stop, supported } = useTTS();

  return (
    <div className="flex flex-col gap-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="md:col-span-1 bg-card/40 border-border/40 overflow-hidden relative">
          <div className="absolute top-0 right-0 w-32 h-32 bg-primary/5 rounded-full blur-3xl -mr-10 -mt-10 pointer-events-none" />
          <CardHeader className="pb-2">
            <CardTitle className="text-muted-foreground text-sm uppercase tracking-wider font-semibold">Overall Score</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-1">
              <span className={`text-6xl font-black tracking-tighter ${getScoreColor(result.overallScore)}`}>{result.overallScore}</span>
              <span className="text-xl text-muted-foreground font-semibold">/100</span>
            </div>
            <p className="text-sm font-medium mt-2">{result.overallVerdict}</p>
          </CardContent>
        </Card>

        <Card className="md:col-span-2 bg-card/40 border-border/40">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-muted-foreground text-sm uppercase tracking-wider font-semibold">Hook Analysis</CardTitle>
            {(() => {
              const p = getRatingBadgeProps(result.hook.rating);
              return (
                <Badge variant="outline" className={`capitalize px-3 py-1 ${p.className}`}>
                  {p.icon}{result.hook.rating.replace("_", " ")}
                </Badge>
              );
            })()}
          </CardHeader>
          <CardContent>
            <h4 className="text-lg font-bold mb-2">{result.hook.verdict}</h4>
            <p className="text-muted-foreground">{result.hook.explanation}</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card className="bg-emerald-500/5 border-emerald-500/10">
          <CardHeader><CardTitle className="flex items-center gap-2 text-emerald-500"><CheckCircle2 className="w-5 h-5" />Strengths</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-4">
            {result.strengths.map((item, i) => (
              <div key={i}><h5 className="font-semibold text-emerald-400">{item.title}</h5><p className="text-sm text-muted-foreground">{item.description}</p></div>
            ))}
          </CardContent>
        </Card>
        <Card className="bg-rose-500/5 border-rose-500/10">
          <CardHeader><CardTitle className="flex items-center gap-2 text-rose-500"><AlertTriangle className="w-5 h-5" />Weak Points</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-4">
            {result.weakPoints.map((item, i) => (
              <div key={i} className="space-y-2">
                <h5 className="font-semibold text-rose-400">{item.title}</h5>
                <p className="text-sm text-muted-foreground">{item.description}</p>
                <div className="text-sm bg-rose-500/10 text-rose-300 p-2 rounded-md border border-rose-500/20"><span className="font-semibold">Fix: </span>{item.suggestion}</div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card className="bg-primary/5 border-primary/10">
        <CardHeader><CardTitle className="flex items-center gap-2 text-primary"><TrendingUp className="w-5 h-5" />Actionable Improvements</CardTitle></CardHeader>
        <CardContent>
          <ul className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {result.improvements.map((item, i) => (
              <li key={i} className="flex items-start gap-3 bg-card/50 p-4 rounded-lg border border-border/50">
                <div className="w-6 h-6 rounded-full bg-primary/20 text-primary flex items-center justify-center shrink-0 mt-0.5"><span className="text-xs font-bold">{i + 1}</span></div>
                <div><h5 className="font-semibold">{item.area}</h5><p className="text-sm text-muted-foreground mt-1">{item.tip}</p></div>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Separator className="opacity-50" />

      <OptimizedScriptBlock
        script={result.improvedScript}
        breakdown={result.scriptBreakdown}
        copied={copied}
        onCopy={onCopy}
        isSpeaking={isSpeaking}
        onSpeak={() => isSpeaking ? stop() : speak(result.improvedScript)}
        ttsSupported={supported}
      />
    </div>
  );
}

function OptimizedScriptBlock({
  script, breakdown, copied, onCopy, isSpeaking, onSpeak, ttsSupported,
  title = "The Optimized Script", subtitle = "A higher-retention rewrite based on the analysis."
}: {
  script: string; breakdown: string; copied: boolean; onCopy: (t: string) => void;
  isSpeaking: boolean; onSpeak: () => void; ttsSupported: boolean;
  title?: string; subtitle?: string;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h3 className="text-2xl font-bold flex items-center gap-2"><Zap className="w-6 h-6 text-primary" />{title}</h3>
          <p className="text-muted-foreground mt-1">{subtitle}</p>
        </div>
        <div className="flex gap-2">
          {ttsSupported && (
            <Button variant="outline" className="bg-card/50" onClick={onSpeak}>
              {isSpeaking ? <><VolumeX className="w-4 h-4 mr-2" />Stop</> : <><Volume2 className="w-4 h-4 mr-2" />Read Aloud</>}
            </Button>
          )}
          <Button variant="outline" className="bg-card/50" onClick={() => onCopy(script)}>
            {copied ? <><Check className="w-4 h-4 mr-2 text-emerald-500" />Copied</> : <><Copy className="w-4 h-4 mr-2" />Copy</>}
          </Button>
        </div>
      </div>
      <div className="relative group">
        <div className="absolute -inset-1 bg-gradient-to-r from-primary/20 to-primary/0 rounded-xl blur opacity-25 group-hover:opacity-50 transition duration-1000 group-hover:duration-200" />
        <div className="relative bg-card/80 border border-primary/20 rounded-xl p-6 md:p-8 font-mono text-base leading-relaxed whitespace-pre-wrap shadow-2xl">
          {script}
        </div>
      </div>
      {breakdown && (
        <Card className="mt-2 bg-card/40 border-border/40">
          <CardHeader><CardTitle className="text-lg">Why this works</CardTitle></CardHeader>
          <CardContent><p className="text-muted-foreground leading-relaxed">{breakdown}</p></CardContent>
        </Card>
      )}
    </div>
  );
}

// --- Main Analyzer component ---
function Analyzer() {
  const [topic, setTopic] = useState("");
  const [copied, setCopied] = useState(false);

  // Script tab
  const [script, setScript] = useState("");
  const scriptMutation = useAnalyzeShort();

  // URL tab
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [urlStats, setUrlStats] = useState<VideoStats | null>(null);
  const [urlStatsLoading, setUrlStatsLoading] = useState(false);
  const urlMutation = useAnalyzeShortFromUrl();

  // Auto-fetch stats when a valid YouTube URL is typed (debounced 600ms)
  useEffect(() => {
    const videoId = extractVideoId(youtubeUrl);
    if (!videoId) { setUrlStats(null); return; }
    const timer = setTimeout(async () => {
      setUrlStatsLoading(true);
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}api/shorts/video-stats?videoId=${encodeURIComponent(videoId)}`);
        const data = await res.json() as VideoStats;
        setUrlStats(data.available ? data : null);
      } catch { setUrlStats(null); }
      finally { setUrlStatsLoading(false); }
    }, 600);
    return () => clearTimeout(timer);
  }, [youtubeUrl]);

  // Video upload tab
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [videoResult, setVideoResult] = useState<ShortAnalysis | null>(null);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [videoStep, setVideoStep] = useState<VideoStep>(null);
  const videoAbortRef = useRef<AbortController | null>(null);
  const videoStepTimerRefs = useRef<ReturnType<typeof setTimeout>[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Silent video tab
  const [silentDesc, setSilentDesc] = useState("");
  const [silentResult, setSilentResult] = useState<GeneratedScript | null>(null);
  const [silentError, setSilentError] = useState<string | null>(null);
  const [silentLoading, setSilentLoading] = useState(false);

  const { isSpeaking: silentSpeaking, speak: silentSpeak, stop: silentStop, supported: ttsSupported } = useTTS();

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  function clearVideoStepTimers() {
    videoStepTimerRefs.current.forEach(clearTimeout);
    videoStepTimerRefs.current = [];
  }

  const handleVideoAnalyze = async () => {
    if (!videoFile) return;
    clearVideoStepTimers();
    videoAbortRef.current?.abort();
    const abort = new AbortController();
    videoAbortRef.current = abort;

    setVideoError(null);
    setVideoResult(null);

    // 3-minute total timeout
    const timeout = setTimeout(() => abort.abort(), 3 * 60 * 1000);

    try {
      // Step 1: Extract audio IN THE BROWSER (no large upload needed)
      setVideoStep("extracting");
      let audioBlob: Blob | null = null;
      try {
        audioBlob = await extractAudioInBrowser(videoFile);
      } catch {
        // Browser couldn't decode — fall back to server-side ffmpeg
      }

      // Step 2: Upload only the tiny audio file (~2 MB) or full video as fallback
      setVideoStep("uploading");
      const formData = new FormData();
      if (topic) formData.append("topic", topic);

      let endpoint: string;
      if (audioBlob) {
        formData.append("audio", audioBlob, "audio.wav");
        endpoint = `${import.meta.env.BASE_URL}api/shorts/analyze-audio`;
      } else {
        formData.append("video", videoFile);
        endpoint = `${import.meta.env.BASE_URL}api/shorts/analyze-video`;
      }

      // Step 3 & 4 shown via timer while waiting for server
      const t1 = setTimeout(() => setVideoStep("transcribing"), 3000);
      const t2 = setTimeout(() => setVideoStep("analyzing"),    18000);
      videoStepTimerRefs.current = [t1, t2];

      const res = await fetch(endpoint, { method: "POST", body: formData, signal: abort.signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Analysis failed");
      setVideoResult(data as ShortAnalysis);
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        setVideoError("Request timed out after 3 minutes. Please try a shorter clip or use the Script tab to paste your text directly.");
      } else {
        setVideoError(err instanceof Error ? err.message : "Something went wrong");
      }
    } finally {
      clearVideoStepTimers();
      clearTimeout(timeout);
      setVideoStep(null);
    }
  };

  const handleSilentGenerate = async () => {
    if (silentDesc.trim().length < 10) return;
    setSilentError(null);
    setSilentResult(null);
    setSilentLoading(true);
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}api/shorts/generate-script`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: silentDesc, topic: topic || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Generation failed");
      setSilentResult(data as GeneratedScript);
    } catch (err) {
      setSilentError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSilentLoading(false);
    }
  };

  const topicInput = (
    <div className="flex-1 flex flex-col gap-2 w-full">
      <Label htmlFor="topic" className="text-base font-semibold text-muted-foreground">Topic / Niche (Optional)</Label>
      <Input id="topic" placeholder="e.g., Tech review, Finance, Gaming..." className="bg-card/50 border-border/50 focus:border-primary/50" value={topic} onChange={(e) => setTopic(e.target.value)} />
    </div>
  );

  const analyzeBtn = (disabled: boolean, pending: boolean, onPress: () => void, label = "Analyze") => (
    <Button size="lg" className="w-full md:w-auto md:self-end px-8 h-10 font-semibold text-primary-foreground" disabled={disabled} onClick={onPress}>
      {pending ? <><Loader2 className="w-5 h-5 mr-2 animate-spin" />Processing...</> : <><Target className="w-5 h-5 mr-2" />{label}</>}
    </Button>
  );

  return (
    <div className="min-h-[100dvh] w-full bg-background text-foreground flex flex-col items-center selection:bg-primary/30">
      <header className="w-full max-w-4xl px-6 py-8 md:py-12">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center border border-primary/20">
            <Zap className="w-5 h-5 text-primary" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">Shorts Analyzer</h1>
        </div>
        <p className="text-muted-foreground text-lg max-w-2xl">
          Upload a video, paste a YouTube link, or type your script. Get brutally honest AI feedback plus a viral rewrite.
        </p>
      </header>

      <main className="w-full max-w-4xl px-6 pb-24 flex flex-col gap-8">
        <Tabs defaultValue="video" className="w-full">
          <TabsList className="grid w-full grid-cols-4 mb-6">
            <TabsTrigger value="url"    className="flex items-center gap-1.5 text-xs sm:text-sm"><Link className="w-4 h-4" /><span className="hidden sm:inline">YouTube </span>URL</TabsTrigger>
            <TabsTrigger value="video"  className="flex items-center gap-1.5 text-xs sm:text-sm"><Upload className="w-4 h-4" />Upload</TabsTrigger>
            <TabsTrigger value="script" className="flex items-center gap-1.5 text-xs sm:text-sm"><FileText className="w-4 h-4" />Script</TabsTrigger>
            <TabsTrigger value="silent" className="flex items-center gap-1.5 text-xs sm:text-sm"><EyeOff className="w-4 h-4" />Silent</TabsTrigger>
          </TabsList>

          {/* --- YouTube URL Tab --- */}
          <TabsContent value="url" className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="yt-url" className="text-base font-semibold">YouTube Shorts URL</Label>
              <Input id="yt-url" placeholder="https://www.youtube.com/shorts/..." className="bg-card/50 border-border/50 focus:border-primary/50 h-12 text-base" value={youtubeUrl} onChange={(e) => { setYoutubeUrl(e.target.value); }} />
              <p className="text-xs text-muted-foreground">Works with public videos that have auto-generated or manual captions.</p>
            </div>

            {/* Stats card — auto-loads when URL is valid */}
            <VideoStatsCard stats={urlStats} loading={urlStatsLoading} />

            {/* No API key notice */}
            {extractVideoId(youtubeUrl) && !urlStatsLoading && !urlStats && (
              <div className="flex items-start gap-3 p-3 rounded-lg bg-amber-500/5 border border-amber-500/20 text-xs text-amber-500">
                <BarChart3 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>Add a <strong>YOUTUBE_API_KEY</strong> secret to see views, likes &amp; comments and get deeper viral analysis. Get one free at <a href="https://console.cloud.google.com" target="_blank" rel="noreferrer" className="underline">console.cloud.google.com</a> → YouTube Data API v3.</span>
              </div>
            )}

            {topicInput}
            {analyzeBtn(!youtubeUrl.trim() || urlMutation.isPending, urlMutation.isPending, () => urlMutation.mutate({ data: { youtubeUrl, topic: topic || null } }), "Analyze & Explain Views")}
            {urlMutation.isError && <ErrorBanner message={(urlMutation.error as { error?: string })?.error ?? "Could not analyze the video."} />}
            {urlMutation.isPending && <SimpleLoading label="Fetching transcript & analyzing..." sub="This usually takes 10–30 seconds." />}
            {urlMutation.data && !urlMutation.isPending && (
              <>
                {/* Show stats from the analysis response if not already shown above */}
                {!(urlStats) && (urlMutation.data as ShortAnalysis).videoStats && (
                  <VideoStatsCard stats={(urlMutation.data as ShortAnalysis).videoStats!} loading={false} />
                )}
                <ResultsPanel result={urlMutation.data as ShortAnalysis} copied={copied} onCopy={copyToClipboard} />
              </>
            )}
          </TabsContent>

          {/* --- Upload Video Tab --- */}
          <TabsContent value="video" className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label className="text-base font-semibold">Video File</Label>
              <div
                className={`relative border-2 border-dashed rounded-xl p-10 flex flex-col items-center gap-4 cursor-pointer transition-colors ${isDragging ? "border-primary bg-primary/5" : "border-border/50 hover:border-primary/40 hover:bg-card/30"} ${videoFile ? "border-primary/30 bg-primary/5" : ""}`}
                onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => { e.preventDefault(); setIsDragging(false); const f = e.dataTransfer.files[0]; if (f?.type.startsWith("video/")) { setVideoFile(f); setVideoResult(null); setVideoError(null); } }}
                onClick={() => fileInputRef.current?.click()}
              >
                <input ref={fileInputRef} type="file" accept="video/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) { setVideoFile(f); setVideoResult(null); setVideoError(null); } }} />
                {videoFile ? (
                  <>
                    <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center border border-primary/20"><CheckCircle2 className="w-6 h-6 text-primary" /></div>
                    <div className="text-center">
                      <p className="font-semibold">{videoFile.name}</p>
                      <p className="text-sm text-muted-foreground mt-1">{(videoFile.size / (1024 * 1024)).toFixed(1)} MB</p>
                    </div>
                    <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={(e) => { e.stopPropagation(); setVideoFile(null); setVideoResult(null); setVideoError(null); }}>
                      <X className="w-4 h-4 mr-1" />Remove
                    </Button>
                  </>
                ) : (
                  <>
                    <div className="w-12 h-12 rounded-full bg-muted/50 flex items-center justify-center border border-border/50"><Upload className="w-6 h-6 text-muted-foreground" /></div>
                    <div className="text-center">
                      <p className="font-semibold">Drop your video here, or click to browse</p>
                      <p className="text-sm text-muted-foreground mt-1">MP4, MOV, WebM — any size</p>
                    </div>
                  </>
                )}
              </div>
              <p className="text-xs text-muted-foreground">Audio is extracted and transcribed with Whisper, then analyzed by AI. Takes 30–90 seconds.</p>
            </div>
            {topicInput}
            {analyzeBtn(!videoFile || !!videoStep, !!videoStep, handleVideoAnalyze, "Analyze Video")}
            {videoError && <ErrorBanner message={videoError} />}
            {videoStep && <VideoProgress step={videoStep} />}
            {videoResult && !videoStep && <ResultsPanel result={videoResult} copied={copied} onCopy={copyToClipboard} />}
          </TabsContent>

          {/* --- Paste Script Tab --- */}
          <TabsContent value="script" className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="script" className="text-base font-semibold">Your Script</Label>
              <Textarea id="script" placeholder="Paste your script here... (minimum 10 characters)" className="min-h-[200px] resize-y text-base p-4 bg-card/50 border-border/50 focus:border-primary/50 font-mono" value={script} onChange={(e) => setScript(e.target.value)} />
            </div>
            {topicInput}
            {analyzeBtn(script.length < 10 || scriptMutation.isPending, scriptMutation.isPending, () => scriptMutation.mutate({ data: { script, topic: topic || null } }), "Analyze Script")}
            {scriptMutation.isError && <ErrorBanner message={(scriptMutation.error as { error?: string })?.error ?? "Something went wrong."} />}
            {scriptMutation.isPending && <SimpleLoading label="Analyzing your script..." sub="Usually takes 10–20 seconds." />}
            {scriptMutation.data && !scriptMutation.isPending && <ResultsPanel result={scriptMutation.data as ShortAnalysis} copied={copied} onCopy={copyToClipboard} />}
          </TabsContent>

          {/* --- Silent Video Tab --- */}
          <TabsContent value="silent" className="flex flex-col gap-4">
            <Card className="bg-primary/5 border-primary/10 p-4">
              <div className="flex items-start gap-3">
                <Lightbulb className="w-5 h-5 text-primary shrink-0 mt-0.5" />
                <p className="text-sm text-muted-foreground">Have a silent video with no voiceover? Describe what happens in it and the AI will write the perfect viral script for you to record.</p>
              </div>
            </Card>
            <div className="flex flex-col gap-2">
              <Label htmlFor="silent-desc" className="text-base font-semibold">What's in your video?</Label>
              <Textarea
                id="silent-desc"
                placeholder={"Example: I'm showing a timelapse of me building a PC from scratch. The video shows unboxing components, cable management, and first boot..."}
                className="min-h-[160px] resize-y text-base p-4 bg-card/50 border-border/50 focus:border-primary/50"
                value={silentDesc}
                onChange={(e) => { setSilentDesc(e.target.value); setSilentResult(null); setSilentError(null); }}
              />
            </div>
            {topicInput}
            {analyzeBtn(silentDesc.trim().length < 10 || silentLoading, silentLoading, handleSilentGenerate, "Generate Script")}
            {silentError && <ErrorBanner message={silentError} />}
            {silentLoading && <SimpleLoading label="Crafting your viral script..." sub="AI is writing the perfect hook and structure." />}
            {silentResult && !silentLoading && (
              <div className="flex flex-col gap-6 animate-in fade-in slide-in-from-bottom-4 duration-700">
                {silentResult.hooks.length > 0 && (
                  <Card className="bg-amber-500/5 border-amber-500/10">
                    <CardHeader><CardTitle className="flex items-center gap-2 text-amber-500"><Lightbulb className="w-5 h-5" />Alternative Hook Ideas</CardTitle></CardHeader>
                    <CardContent className="flex flex-col gap-2">
                      {silentResult.hooks.map((hook, i) => (
                        <div key={i} className="flex items-start gap-3 p-3 bg-card/50 rounded-lg border border-border/50">
                          <div className="w-5 h-5 rounded-full bg-amber-500/20 text-amber-500 flex items-center justify-center shrink-0 text-xs font-bold">{i + 1}</div>
                          <p className="text-sm">{hook}</p>
                        </div>
                      ))}
                    </CardContent>
                  </Card>
                )}
                <Separator className="opacity-50" />
                <OptimizedScriptBlock
                  script={silentResult.script}
                  breakdown={silentResult.breakdown}
                  copied={copied}
                  onCopy={copyToClipboard}
                  isSpeaking={silentSpeaking}
                  onSpeak={() => silentSpeaking ? silentStop() : silentSpeak(silentResult.script)}
                  ttsSupported={ttsSupported}
                  title="Your Generated Script"
                  subtitle="Record this over your video for maximum retention."
                />
              </div>
            )}
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}

function Router() {
  return <Switch><Route path="/" component={Analyzer} /><Route component={NotFound} /></Switch>;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
