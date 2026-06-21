import { useState, useRef } from "react";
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
  Loader2, Zap, Target, TrendingUp, AlertTriangle,
  CheckCircle2, XCircle, Copy, Check, Link, Upload, FileText, X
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
};

function getScoreColor(score: number) {
  if (score >= 80) return "text-emerald-500";
  if (score >= 60) return "text-amber-500";
  return "text-rose-500";
}

function getRatingBadgeProps(rating: "best" | "good" | "average" | "not_good") {
  switch (rating) {
    case "best": return { className: "bg-emerald-500/10 text-emerald-500 border-emerald-500/20 hover:bg-emerald-500/20", icon: <CheckCircle2 className="w-4 h-4 mr-1" /> };
    case "good": return { className: "bg-teal-500/10 text-teal-500 border-teal-500/20 hover:bg-teal-500/20", icon: <CheckCircle2 className="w-4 h-4 mr-1" /> };
    case "average": return { className: "bg-amber-500/10 text-amber-500 border-amber-500/20 hover:bg-amber-500/20", icon: <AlertTriangle className="w-4 h-4 mr-1" /> };
    case "not_good": return { className: "bg-rose-500/10 text-rose-500 border-rose-500/20 hover:bg-rose-500/20", icon: <XCircle className="w-4 h-4 mr-1" /> };
  }
}

function ResultsPanel({ result, copied, onCopy }: { result: ShortAnalysis; copied: boolean; onCopy: (text: string) => void }) {
  return (
    <div className="flex flex-col gap-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="md:col-span-1 bg-card/40 border-border/40 overflow-hidden relative">
          <div className="absolute top-0 right-0 w-32 h-32 bg-primary/5 rounded-full blur-3xl -mr-10 -mt-10 pointer-events-none" />
          <CardHeader className="pb-2">
            <CardTitle className="text-muted-foreground text-sm uppercase tracking-wider font-semibold">Overall Score</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col items-start">
            <div className="flex items-baseline gap-1">
              <span className={`text-6xl font-black tracking-tighter ${getScoreColor(result.overallScore)}`}>
                {result.overallScore}
              </span>
              <span className="text-xl text-muted-foreground font-semibold">/100</span>
            </div>
            <p className="text-sm font-medium mt-2">{result.overallVerdict}</p>
          </CardContent>
        </Card>

        <Card className="md:col-span-2 bg-card/40 border-border/40">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-muted-foreground text-sm uppercase tracking-wider font-semibold">Hook Analysis</CardTitle>
            {(() => {
              const badgeProps = getRatingBadgeProps(result.hook.rating);
              return (
                <Badge variant="outline" className={`capitalize px-3 py-1 ${badgeProps.className}`}>
                  {badgeProps.icon}
                  {result.hook.rating.replace("_", " ")}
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
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-emerald-500">
              <CheckCircle2 className="w-5 h-5" />
              Strengths
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {result.strengths.map((item, i) => (
              <div key={i} className="space-y-1">
                <h5 className="font-semibold text-emerald-400">{item.title}</h5>
                <p className="text-sm text-muted-foreground">{item.description}</p>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card className="bg-rose-500/5 border-rose-500/10">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-rose-500">
              <AlertTriangle className="w-5 h-5" />
              Weak Points
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {result.weakPoints.map((item, i) => (
              <div key={i} className="space-y-2">
                <h5 className="font-semibold text-rose-400">{item.title}</h5>
                <p className="text-sm text-muted-foreground">{item.description}</p>
                <div className="text-sm bg-rose-500/10 text-rose-300 p-2 rounded-md border border-rose-500/20">
                  <span className="font-semibold">Fix: </span>{item.suggestion}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card className="bg-primary/5 border-primary/10">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-primary">
            <TrendingUp className="w-5 h-5" />
            Actionable Improvements
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {result.improvements.map((item, i) => (
              <li key={i} className="flex items-start gap-3 bg-card/50 p-4 rounded-lg border border-border/50">
                <div className="w-6 h-6 rounded-full bg-primary/20 text-primary flex items-center justify-center shrink-0 mt-0.5">
                  <span className="text-xs font-bold">{i + 1}</span>
                </div>
                <div>
                  <h5 className="font-semibold text-foreground">{item.area}</h5>
                  <p className="text-sm text-muted-foreground mt-1">{item.tip}</p>
                </div>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Separator className="opacity-50" />

      <div className="flex flex-col gap-4">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h3 className="text-2xl font-bold flex items-center gap-2">
              <Zap className="w-6 h-6 text-primary" />
              The Optimized Script
            </h3>
            <p className="text-muted-foreground mt-1">A higher-retention rewrite based on the analysis.</p>
          </div>
          <Button variant="outline" className="bg-card/50" onClick={() => onCopy(result.improvedScript)}>
            {copied ? (
              <><Check className="w-4 h-4 mr-2 text-emerald-500" />Copied</>
            ) : (
              <><Copy className="w-4 h-4 mr-2" />Copy Script</>
            )}
          </Button>
        </div>

        <div className="relative group">
          <div className="absolute -inset-1 bg-gradient-to-r from-primary/20 to-primary/0 rounded-xl blur opacity-25 group-hover:opacity-50 transition duration-1000 group-hover:duration-200" />
          <div className="relative bg-card/80 border border-primary/20 rounded-xl p-6 md:p-8 font-mono text-base md:text-lg leading-relaxed whitespace-pre-wrap shadow-2xl">
            {result.improvedScript}
          </div>
        </div>

        <Card className="mt-4 bg-card/40 border-border/40">
          <CardHeader>
            <CardTitle className="text-lg">Why this works better</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground leading-relaxed">{result.scriptBreakdown}</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function LoadingState({ label }: { label: string }) {
  return (
    <div className="w-full py-16 flex flex-col items-center justify-center gap-6 border border-border/40 rounded-xl bg-card/20">
      <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center border border-primary/20 animate-pulse">
        <Zap className="w-8 h-8 text-primary animate-bounce" />
      </div>
      <div className="text-center space-y-2">
        <h3 className="text-xl font-bold">{label}</h3>
        <p className="text-muted-foreground">Analyzing hooks, pacing, and retention loops.</p>
      </div>
    </div>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="p-4 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive flex items-start gap-3 mt-2">
      <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
      <div>
        <h4 className="font-semibold">Analysis Failed</h4>
        <p className="text-sm opacity-90">{message}</p>
      </div>
    </div>
  );
}

function Analyzer() {
  const [topic, setTopic] = useState("");
  const [copied, setCopied] = useState(false);

  const [script, setScript] = useState("");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [videoResult, setVideoResult] = useState<ShortAnalysis | null>(null);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [videoLoading, setVideoLoading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const scriptMutation = useAnalyzeShort();
  const urlMutation = useAnalyzeShortFromUrl();

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleVideoAnalyze = async () => {
    if (!videoFile) return;
    setVideoError(null);
    setVideoResult(null);
    setVideoLoading(true);
    try {
      const formData = new FormData();
      formData.append("video", videoFile);
      if (topic) formData.append("topic", topic);
      const res = await fetch(`${import.meta.env.BASE_URL}api/shorts/analyze-video`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Analysis failed");
      setVideoResult(data as ShortAnalysis);
    } catch (err) {
      setVideoError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setVideoLoading(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith("video/")) {
      setVideoFile(file);
      setVideoResult(null);
      setVideoError(null);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setVideoFile(file);
      setVideoResult(null);
      setVideoError(null);
    }
  };

  const topicInput = (
    <div className="flex flex-col md:flex-row gap-4 items-end">
      <div className="flex-1 flex flex-col gap-2 w-full">
        <Label htmlFor="topic" className="text-base font-semibold text-muted-foreground">Topic / Niche (Optional)</Label>
        <Input
          id="topic"
          placeholder="e.g., Tech review, Finance, Gaming..."
          className="bg-card/50 border-border/50 focus:border-primary/50"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        />
      </div>
    </div>
  );

  return (
    <div className="min-h-[100dvh] w-full bg-background text-foreground flex flex-col items-center selection:bg-primary/30">
      <header className="w-full max-w-4xl px-6 py-8 md:py-12">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center border border-primary/20">
            <Zap className="w-5 h-5 text-primary" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Shorts Analyzer</h1>
        </div>
        <p className="text-muted-foreground text-lg max-w-2xl">
          Upload a video, paste a YouTube link, or type your script. Get a brutally honest AI breakdown of your hook, pacing, and retention killers — plus an optimized rewrite.
        </p>
      </header>

      <main className="w-full max-w-4xl px-6 pb-24 flex flex-col gap-8">
        <Tabs defaultValue="url" className="w-full">
          <TabsList className="grid w-full grid-cols-3 mb-6">
            <TabsTrigger value="url" className="flex items-center gap-2">
              <Link className="w-4 h-4" />
              YouTube URL
            </TabsTrigger>
            <TabsTrigger value="video" className="flex items-center gap-2">
              <Upload className="w-4 h-4" />
              Upload Video
            </TabsTrigger>
            <TabsTrigger value="script" className="flex items-center gap-2">
              <FileText className="w-4 h-4" />
              Paste Script
            </TabsTrigger>
          </TabsList>

          {/* YouTube URL Tab */}
          <TabsContent value="url" className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="youtube-url" className="text-base font-semibold">YouTube Shorts URL</Label>
              <Input
                id="youtube-url"
                placeholder="https://www.youtube.com/shorts/..."
                className="bg-card/50 border-border/50 focus:border-primary/50 text-base h-12"
                value={youtubeUrl}
                onChange={(e) => setYoutubeUrl(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">Works with public videos that have auto-generated or manual captions.</p>
            </div>
            {topicInput}
            <Button
              size="lg"
              className="w-full md:w-auto md:self-end px-8 h-10 font-semibold tracking-wide text-primary-foreground"
              disabled={!youtubeUrl.trim() || urlMutation.isPending}
              onClick={() => urlMutation.mutate({ data: { youtubeUrl, topic: topic || null } })}
            >
              {urlMutation.isPending ? (
                <><Loader2 className="w-5 h-5 mr-2 animate-spin" />Fetching & Analyzing...</>
              ) : (
                <><Target className="w-5 h-5 mr-2" />Analyze Video</>
              )}
            </Button>
            {urlMutation.isError && (
              <ErrorBanner message={(urlMutation.error as { error?: string })?.error || "Could not analyze the video. Make sure it's a public YouTube Short with captions."} />
            )}
            {urlMutation.isPending && <LoadingState label="Fetching transcript & analyzing..." />}
            {urlMutation.data && !urlMutation.isPending && (
              <ResultsPanel result={urlMutation.data as ShortAnalysis} copied={copied} onCopy={copyToClipboard} />
            )}
          </TabsContent>

          {/* Upload Video Tab */}
          <TabsContent value="video" className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label className="text-base font-semibold">Video File</Label>
              <div
                className={`relative border-2 border-dashed rounded-xl p-10 flex flex-col items-center justify-center gap-4 cursor-pointer transition-colors ${isDragging ? "border-primary bg-primary/5" : "border-border/50 hover:border-primary/40 hover:bg-card/30"} ${videoFile ? "border-primary/30 bg-primary/5" : ""}`}
                onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
              >
                <input ref={fileInputRef} type="file" accept="video/*" className="hidden" onChange={handleFileChange} />
                {videoFile ? (
                  <>
                    <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center border border-primary/20">
                      <CheckCircle2 className="w-6 h-6 text-primary" />
                    </div>
                    <div className="text-center">
                      <p className="font-semibold text-foreground">{videoFile.name}</p>
                      <p className="text-sm text-muted-foreground mt-1">{(videoFile.size / (1024 * 1024)).toFixed(1)} MB</p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground hover:text-foreground"
                      onClick={(e) => { e.stopPropagation(); setVideoFile(null); setVideoResult(null); setVideoError(null); }}
                    >
                      <X className="w-4 h-4 mr-1" />Remove
                    </Button>
                  </>
                ) : (
                  <>
                    <div className="w-12 h-12 rounded-full bg-muted/50 flex items-center justify-center border border-border/50">
                      <Upload className="w-6 h-6 text-muted-foreground" />
                    </div>
                    <div className="text-center">
                      <p className="font-semibold text-foreground">Drop your video here, or click to browse</p>
                      <p className="text-sm text-muted-foreground mt-1">MP4, MOV, WebM — up to 100MB</p>
                    </div>
                  </>
                )}
              </div>
              <p className="text-xs text-muted-foreground">The audio will be transcribed using Whisper AI, then analyzed.</p>
            </div>
            {topicInput}
            <Button
              size="lg"
              className="w-full md:w-auto md:self-end px-8 h-10 font-semibold tracking-wide text-primary-foreground"
              disabled={!videoFile || videoLoading}
              onClick={handleVideoAnalyze}
            >
              {videoLoading ? (
                <><Loader2 className="w-5 h-5 mr-2 animate-spin" />Transcribing & Analyzing...</>
              ) : (
                <><Target className="w-5 h-5 mr-2" />Analyze Video</>
              )}
            </Button>
            {videoError && <ErrorBanner message={videoError} />}
            {videoLoading && <LoadingState label="Transcribing audio & analyzing..." />}
            {videoResult && !videoLoading && (
              <ResultsPanel result={videoResult} copied={copied} onCopy={copyToClipboard} />
            )}
          </TabsContent>

          {/* Paste Script Tab */}
          <TabsContent value="script" className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="script" className="text-base font-semibold">Your Script</Label>
              <Textarea
                id="script"
                placeholder="Paste your script here... (minimum 10 characters)"
                className="min-h-[200px] resize-y text-base p-4 bg-card/50 border-border/50 focus:border-primary/50 transition-colors font-mono"
                value={script}
                onChange={(e) => setScript(e.target.value)}
              />
            </div>
            {topicInput}
            <Button
              size="lg"
              className="w-full md:w-auto md:self-end px-8 h-10 font-semibold tracking-wide text-primary-foreground"
              disabled={script.length < 10 || scriptMutation.isPending}
              onClick={() => scriptMutation.mutate({ data: { script, topic: topic || null } })}
            >
              {scriptMutation.isPending ? (
                <><Loader2 className="w-5 h-5 mr-2 animate-spin" />Analyzing...</>
              ) : (
                <><Target className="w-5 h-5 mr-2" />Analyze Script</>
              )}
            </Button>
            {scriptMutation.isError && (
              <ErrorBanner message={(scriptMutation.error as { error?: string })?.error || "Something went wrong while analyzing the script. Please try again."} />
            )}
            {scriptMutation.isPending && <LoadingState label="Decoding your script..." />}
            {scriptMutation.data && !scriptMutation.isPending && (
              <ResultsPanel result={scriptMutation.data as ShortAnalysis} copied={copied} onCopy={copyToClipboard} />
            )}
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={Analyzer} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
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

export default App;
