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
  EyeOff, Lightbulb, Flame, ScrollText, ChevronDown, ChevronUp, Sparkles
} from "lucide-react";
import { useAnalyzeShort, useAnalyzeShortFromUrl } from "@workspace/api-client-react";
import NotFound from "@/pages/not-found";

const queryClient = new QueryClient();

function getApiErrorMessage(err: unknown, fallback = "Something went wrong. Please try again."): string {
  if (!err) return fallback;
  // ApiError from custom-fetch: parsed JSON body is in `.data`
  const data = (err as { data?: { error?: string } }).data;
  if (data?.error) return data.error;
  // Plain Error with message
  const msg = (err as { message?: string }).message;
  if (msg) return msg;
  return fallback;
}

type ShortAnalysis = {
  overallScore: number;
  overallVerdict: string;
  viralTitles?: string[];
  hashtags?: string[];
  viralDescription?: string;
  hook: { rating: "best" | "good" | "average" | "not_good"; verdict: string; explanation: string };
  strengths: { title: string; description: string }[];
  weakPoints: { title: string; description: string; suggestion: string }[];
  improvements: { area: string; tip: string }[];
  improvedScript: string;
  scriptBreakdown: string;
  originalTranscript?: string | null;
  transcriptSource?: "captions" | "title";
  videoTitle?: string | null;
  videoAuthor?: string | null;
  videoStats?: null | {
    title: string; channel: string; views: string; likes: string | null;
    comments: string | null; publishedAt: string; thumbnail: string | null;
  };
};

type GeneratedScript = { script: string; breakdown: string; hooks: string[] };

type VideoStep = "extracting" | "transcribing" | "analyzing" | null;

const VIDEO_STEPS: { key: VideoStep; label: string; sub: string }[] = [
  { key: "extracting",  label: "Extracting audio",   sub: "Pulling audio track in your browser — instant" },
  { key: "transcribing",label: "Transcribing speech",sub: "Whisper AI converting speech to text" },
  { key: "analyzing",   label: "Analyzing with AI",  sub: "Generating feedback, viral titles & rewrite" },
];

// ---------------------------------------------------------------------------
// Extract audio from a video file entirely in the browser.
// Returns a WAV blob at 16 kHz mono, capped at 30 seconds.
// Sending ~1 MB audio instead of a 50-200 MB video makes analysis 10× faster.
// ---------------------------------------------------------------------------
async function extractAudioInBrowser(file: File): Promise<Blob> {
  const arrayBuffer = await file.arrayBuffer();
  const audioCtx = new AudioContext({ sampleRate: 16000 });
  let audioBuffer: AudioBuffer;
  try {
    audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
  } finally {
    audioCtx.close();
  }

  // Cap at 30 seconds (Shorts are ≤60s; first 30s contains hook + body)
  const sampleRate = 16000;
  const maxSamples = sampleRate * 30;
  const srcSamples = audioBuffer.getChannelData(0); // mono — channel 0
  const samples = srcSamples.length > maxSamples ? srcSamples.slice(0, maxSamples) : srcSamples;

  // Encode raw PCM into a WAV blob
  const numSamples = samples.length;
  const wavBuffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(wavBuffer);
  const write = (off: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  write(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);   // PCM chunk size
  view.setUint16(20, 1, true);    // PCM format
  view.setUint16(22, 1, true);    // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true);    // block align
  view.setUint16(34, 16, true);   // bits per sample
  write(36, "data");
  view.setUint32(40, numSamples * 2, true);
  for (let i = 0; i < numSamples; i++) {
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  }
  return new Blob([wavBuffer], { type: "audio/wav" });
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

const URL_STEPS = [
  { key: "captions",  label: "Fetching captions",   sub: "Pulling transcript from YouTube" },
  { key: "analyzing", label: "Analyzing with AI",    sub: "Generating titles, hashtags & viral rewrite" },
] as const;

function UrlProgress() {
  const [stepIdx, setStepIdx] = useState(0);
  useEffect(() => {
    // Move to "analyzing" after 2s — captions fetch is almost instant
    const t = setTimeout(() => setStepIdx(1), 2000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="w-full py-10 flex flex-col items-center gap-8 border border-border/40 rounded-xl bg-card/20 px-6">
      <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center border border-primary/20 animate-pulse">
        <Zap className="w-8 h-8 text-primary animate-bounce" />
      </div>
      <div className="w-full max-w-sm flex flex-col gap-3">
        {URL_STEPS.map((s, i) => {
          const isDone = i < stepIdx;
          const isActive = i === stepIdx;
          return (
            <div key={s.key} className={`flex items-center gap-3 p-3 rounded-lg transition-all ${isActive ? "bg-primary/10 border border-primary/20" : isDone ? "opacity-50" : "opacity-30"}`}>
              <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${isDone ? "bg-emerald-500" : isActive ? "bg-primary animate-pulse" : "bg-muted"}`}>
                {isDone ? <Check className="w-3 h-3 text-white" /> : <span className="text-xs font-bold text-white">{i + 1}</span>}
              </div>
              <div>
                <p className={`text-sm font-semibold ${isActive ? "text-primary" : "text-foreground"}`}>{s.label}</p>
                {isActive && <p className="text-xs text-muted-foreground">{s.sub}</p>}
              </div>
            </div>
          );
        })}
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
      <p className="text-xs text-muted-foreground">Typically 20–40 seconds — audio is capped at 90s</p>
    </div>
  );
}

// --- Viral Content Card (titles + hashtags + description) ---
function ViralTitlesCard({ titles, hashtags, viralDescription, copied, onCopy }: {
  titles?: string[]; hashtags?: string[]; viralDescription?: string;
  copied: boolean; onCopy: (t: string) => void;
}) {
  if (!titles?.length && !hashtags?.length && !viralDescription) return null;
  return (
    <div className="flex flex-col gap-4">
      {/* Viral Titles */}
      {titles && titles.length > 0 && (
        <Card className="bg-gradient-to-br from-primary/10 to-primary/5 border-primary/25">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-primary">
              <Sparkles className="w-5 h-5" />
              Ultra-Viral Title Ideas
            </CardTitle>
            <p className="text-xs text-muted-foreground">5 ready-to-use titles engineered for maximum clicks — pick your favourite</p>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {titles.map((title, i) => (
              <div key={i} className="group flex items-center gap-3 p-3 bg-card/60 rounded-lg border border-border/40 hover:border-primary/30 transition-colors">
                <div className="w-6 h-6 rounded-full bg-primary/20 text-primary flex items-center justify-center shrink-0 text-xs font-bold">{i + 1}</div>
                <p className="text-sm font-medium flex-1">{title}</p>
                <button className="opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded hover:bg-primary/10" onClick={() => onCopy(title)} title="Copy title">
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5 text-muted-foreground" />}
                </button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Hashtags + Viral Description side by side on md+ */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Hashtags */}
        {hashtags && hashtags.length > 0 && (
          <Card className="bg-blue-500/5 border-blue-500/15">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-blue-400 text-base">
                <TrendingUp className="w-4 h-4" />
                Hashtags
              </CardTitle>
              <p className="text-xs text-muted-foreground">Copy and paste into your video description</p>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-2 mb-3">
                {hashtags.map((tag, i) => (
                  <span key={i} className="text-xs font-medium px-2 py-1 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20">{tag}</span>
                ))}
              </div>
              <Button variant="outline" size="sm" className="bg-card/50 text-xs w-full" onClick={() => onCopy(hashtags.join(" "))}>
                {copied ? <><Check className="w-3 h-3 mr-1 text-emerald-500" />Copied</> : <><Copy className="w-3 h-3 mr-1" />Copy all hashtags</>}
              </Button>
            </CardContent>
          </Card>
        )}

        {/* Viral Description */}
        {viralDescription && (
          <Card className="bg-emerald-500/5 border-emerald-500/15">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-emerald-400 text-base">
                <Flame className="w-4 h-4" />
                Ultra-Viral Description
              </CardTitle>
              <p className="text-xs text-muted-foreground">Drop this straight into YouTube</p>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground leading-relaxed whitespace-pre-wrap mb-3">{viralDescription}</p>
              <Button variant="outline" size="sm" className="bg-card/50 text-xs w-full" onClick={() => onCopy(viralDescription)}>
                {copied ? <><Check className="w-3 h-3 mr-1 text-emerald-500" />Copied</> : <><Copy className="w-3 h-3 mr-1" />Copy description</>}
              </Button>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

// --- URL Results: dual-script view + collapsible full analysis ---
function UrlResultsView({ result, copied, onCopy, topic }: { result: ShortAnalysis; copied: boolean; onCopy: (t: string) => void; topic?: string }) {
  const { isSpeaking, speak, stop, supported } = useTTS();
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [originalExpanded, setOriginalExpanded] = useState(false);

  // Inline audio upload state (for when there are no captions)
  const [audioResult, setAudioResult] = useState<ShortAnalysis | null>(null);
  const [audioStep, setAudioStep] = useState<VideoStep>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const audioFileRef = useRef<HTMLInputElement>(null);
  const audioTimerRefs = useRef<ReturnType<typeof setTimeout>[]>([]);

  const displayResult = audioResult ?? result;
  const isTitleBased = !audioResult && result.transcriptSource === "title";
  const transcript = displayResult.originalTranscript ?? "";
  const truncated = transcript.length > 400;
  const displayTranscript = truncated && !originalExpanded ? transcript.slice(0, 400) + "…" : transcript;

  async function handleAudioUpload(file: File) {
    audioTimerRefs.current.forEach(clearTimeout);
    audioTimerRefs.current = [];
    setAudioError(null);
    setAudioResult(null);
    setAudioStep("uploading");
    const t1 = setTimeout(() => setAudioStep("extracting"),   4000);
    const t2 = setTimeout(() => setAudioStep("transcribing"), 15000);
    const t3 = setTimeout(() => setAudioStep("analyzing"),    40000);
    audioTimerRefs.current = [t1, t2, t3];
    try {
      const formData = new FormData();
      formData.append("video", file);
      if (topic) formData.append("topic", topic);
      const res = await fetch(`${import.meta.env.BASE_URL}api/shorts/analyze-video`, { method: "POST", body: formData });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Analysis failed");
      setAudioResult(data as ShortAnalysis);
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      audioTimerRefs.current.forEach(clearTimeout);
      audioTimerRefs.current = [];
      setAudioStep(null);
    }
  }

  return (
    <div className="flex flex-col gap-6 animate-in fade-in slide-in-from-bottom-4 duration-700">

      {/* Title-based notice + inline audio upload */}
      {isTitleBased && !audioStep && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 p-5 flex flex-col gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-amber-300 text-sm">No captions found — analysis based on video title only</p>
              <p className="text-xs text-muted-foreground mt-1">
                YouTube blocks audio extraction from servers. The script below is an AI estimate based on the title
                {result.videoTitle ? <> <strong>"{result.videoTitle}"</strong></> : ""}. For an accurate analysis, upload the actual video file:
              </p>
            </div>
          </div>
          <div
            className="border-2 border-dashed border-amber-500/30 rounded-lg p-5 flex flex-col items-center gap-3 cursor-pointer hover:border-amber-500/60 hover:bg-amber-500/5 transition-colors"
            onClick={() => audioFileRef.current?.click()}
            onDragOver={e => e.preventDefault()}
            onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) handleAudioUpload(f); }}
          >
            <Upload className="w-8 h-8 text-amber-400" />
            <div className="text-center">
              <p className="font-semibold text-sm text-amber-300">Upload the video file for real audio analysis</p>
              <p className="text-xs text-muted-foreground mt-0.5">Drop here or click to select · MP4, MOV, WebM, MP3</p>
            </div>
            <input ref={audioFileRef} type="file" accept="video/*,audio/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) handleAudioUpload(f); }} />
          </div>
          {audioError && <p className="text-xs text-rose-400 flex items-center gap-1"><AlertTriangle className="w-3 h-3" />{audioError}</p>}
        </div>
      )}

      {/* Upload progress */}
      {audioStep && <VideoProgress step={audioStep} />}

      {/* Success notice after audio analysis */}
      {audioResult && (
        <div className="flex items-center gap-2 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <p className="text-xs text-emerald-300 font-medium">Audio analysed — showing results from actual video audio</p>
        </div>
      )}

      {/* Viral content — titles, hashtags, description */}
      <ViralTitlesCard
        titles={displayResult.viralTitles}
        hashtags={displayResult.hashtags}
        viralDescription={displayResult.viralDescription}
        copied={copied}
        onCopy={onCopy}
      />

      {/* Script comparison heading */}
      <div className="text-center">
        <h2 className="text-2xl font-bold">Script Comparison</h2>
        <p className="text-muted-foreground mt-1">
          {isTitleBased
            ? "Reconstructed script vs. viral rewrite — both crafted from the video title."
            : "See exactly what changed — and why the rewrite will perform better."}
        </p>
      </div>

      {/* Two-column script cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

        {/* Original transcript / reconstructed script */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-muted/60 flex items-center justify-center border border-border/50">
              <ScrollText className="w-4 h-4 text-muted-foreground" />
            </div>
            <div>
              <h3 className="font-bold text-base">{isTitleBased ? "Reconstructed Script" : "Original Script"}</h3>
              <p className="text-xs text-muted-foreground">{isTitleBased ? "AI's best guess of what the video says" : "What the video actually says"}</p>
            </div>
          </div>
          <div className="bg-card/60 border border-border/40 rounded-xl p-5 text-sm leading-relaxed whitespace-pre-wrap font-mono text-muted-foreground flex-1 min-h-[200px]">
            {transcript ? (
              <>
                {displayTranscript}
                {truncated && (
                  <button
                    className="block mt-2 text-xs text-primary hover:underline"
                    onClick={() => setOriginalExpanded(!originalExpanded)}
                  >
                    {originalExpanded ? "Show less" : `Show ${transcript.length - 400} more characters`}
                  </button>
                )}
              </>
            ) : (
              <span className="text-muted-foreground/50 italic">
                {isTitleBased ? "The AI inferred the script from the video title — see the viral rewrite for the full optimized version." : "Transcript not available"}
              </span>
            )}
          </div>
          <div className="flex gap-2">
            {transcript && (
              <Button variant="outline" size="sm" className="bg-card/50 text-xs" onClick={() => onCopy(transcript)}>
                {copied ? <><Check className="w-3 h-3 mr-1 text-emerald-500" />Copied</> : <><Copy className="w-3 h-3 mr-1" />Copy</>}
              </Button>
            )}
          </div>
        </div>

        {/* Viral rewrite */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center border border-primary/20">
              <Flame className="w-4 h-4 text-primary" />
            </div>
            <div>
              <h3 className="font-bold text-base text-primary">Ultra-Viral Rewrite</h3>
              <p className="text-xs text-muted-foreground">Engineered for maximum engagement</p>
            </div>
          </div>
          <div className="relative group flex-1 min-h-[200px]">
            <div className="absolute -inset-1 bg-gradient-to-br from-primary/20 to-primary/0 rounded-xl blur opacity-30 group-hover:opacity-60 transition duration-700" />
            <div className="relative bg-card/80 border border-primary/25 rounded-xl p-5 text-sm leading-relaxed whitespace-pre-wrap font-mono h-full">
              {displayResult.improvedScript}
            </div>
          </div>
          <div className="flex gap-2 flex-wrap">
            <Button variant="outline" size="sm" className="bg-card/50 text-xs" onClick={() => onCopy(displayResult.improvedScript)}>
              {copied ? <><Check className="w-3 h-3 mr-1 text-emerald-500" />Copied</> : <><Copy className="w-3 h-3 mr-1" />Copy Script</>}
            </Button>
            {supported && (
              <Button variant="outline" size="sm" className="bg-card/50 text-xs" onClick={() => isSpeaking ? stop() : speak(displayResult.improvedScript)}>
                {isSpeaking ? <><VolumeX className="w-3 h-3 mr-1" />Stop</> : <><Volume2 className="w-3 h-3 mr-1" />Read Aloud</>}
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Why this works */}
      {displayResult.scriptBreakdown && (
        <Card className="bg-primary/5 border-primary/10">
          <CardHeader><CardTitle className="text-base flex items-center gap-2"><Zap className="w-4 h-4 text-primary" />Why the rewrite works</CardTitle></CardHeader>
          <CardContent><p className="text-sm text-muted-foreground leading-relaxed">{displayResult.scriptBreakdown}</p></CardContent>
        </Card>
      )}

      <Separator className="opacity-40" />

      {/* Toggle full analysis */}
      <button
        className="flex items-center justify-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors mx-auto"
        onClick={() => setShowAnalysis(!showAnalysis)}
      >
        {showAnalysis ? <><ChevronUp className="w-4 h-4" />Hide full analysis</> : <><ChevronDown className="w-4 h-4" />Show full analysis (score, hook, strengths, fixes)</>}
      </button>

      {showAnalysis && <ResultsPanel result={displayResult} copied={copied} onCopy={onCopy} />}
    </div>
  );
}

// --- Results panel for analysis ---
function ResultsPanel({ result, copied, onCopy }: { result: ShortAnalysis; copied: boolean; onCopy: (t: string) => void }) {
  const { isSpeaking, speak, stop, supported } = useTTS();

  return (
    <div className="flex flex-col gap-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
      {/* Viral content — titles, hashtags, description */}
      <ViralTitlesCard
        titles={result.viralTitles}
        hashtags={result.hashtags}
        viralDescription={result.viralDescription}
        copied={copied}
        onCopy={onCopy}
      />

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
  const [activeTab, setActiveTab] = useState("url");

  // Script tab
  const [script, setScript] = useState("");
  const scriptMutation = useAnalyzeShort();

  // URL tab
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const urlMutation = useAnalyzeShortFromUrl();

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
    setVideoStep("extracting");

    try {
      // Step 1 — extract audio in the browser (fast, no upload of full video)
      let audioBlob: Blob;
      try {
        audioBlob = await extractAudioInBrowser(videoFile);
      } catch {
        throw new Error("Could not read audio from this video. Please try a different file.");
      }

      // Step 2 — transcribe
      setVideoStep("transcribing");
      const formData = new FormData();
      formData.append("audio", audioBlob, "audio.wav");
      if (topic) formData.append("topic", topic);

      // Step 3 — after a beat, show analyzing
      const t1 = setTimeout(() => setVideoStep("analyzing"), 5000);
      videoStepTimerRefs.current = [t1];

      // 90-second timeout — audio is tiny so this is plenty
      const timeout = setTimeout(() => abort.abort(), 90 * 1000);

      try {
        const res = await fetch(`${import.meta.env.BASE_URL}api/shorts/analyze-audio`, {
          method: "POST",
          body: formData,
          signal: abort.signal,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Analysis failed");
        setVideoResult(data as ShortAnalysis);
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        setVideoError("Request timed out. Please try again.");
      } else {
        setVideoError(err instanceof Error ? err.message : "Something went wrong");
      }
    } finally {
      clearVideoStepTimers();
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
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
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
              <Input id="yt-url" placeholder="https://www.youtube.com/shorts/..." className="bg-card/50 border-border/50 focus:border-primary/50 h-12 text-base" value={youtubeUrl} onChange={(e) => setYoutubeUrl(e.target.value)} />
              <p className="text-xs text-muted-foreground">Works with any public YouTube video or Shorts link.</p>
            </div>
            {topicInput}
            {analyzeBtn(!youtubeUrl.trim() || urlMutation.isPending, urlMutation.isPending, () => urlMutation.mutate({ data: { youtubeUrl, topic: topic || null } }), "Analyze Video")}
            {urlMutation.isError && <ErrorBanner message={getApiErrorMessage(urlMutation.error, "Could not analyze the video.")} />}
            {urlMutation.isPending && <UrlProgress />}
            {urlMutation.data && !urlMutation.isPending && <UrlResultsView result={urlMutation.data as ShortAnalysis} copied={copied} onCopy={copyToClipboard} topic={topic || undefined} />}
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
                      <p className="text-sm text-muted-foreground mt-1">MP4, MOV, WebM — up to 200 MB</p>
                    </div>
                  </>
                )}
              </div>
              <p className="text-xs text-muted-foreground">Audio is extracted (first 90s only) and transcribed with Whisper, then analyzed by AI. Usually 20–40 seconds.</p>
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
            {scriptMutation.isError && <ErrorBanner message={getApiErrorMessage(scriptMutation.error)} />}
            {scriptMutation.isPending && <SimpleLoading label="Analyzing your script..." sub="Usually done in under 15 seconds." />}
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
