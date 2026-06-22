import { Router, type IRouter } from "express";
import Groq from "groq-sdk";
import multer from "multer";
import ffmpeg from "fluent-ffmpeg";
import { YoutubeTranscript } from "youtube-transcript";
import { AnalyzeShortBody, AnalyzeShortResponse, AnalyzeShortFromUrlBody } from "@workspace/api-zod";
import { tmpdir } from "os";
import { join } from "path";
import { writeFile, readFile, unlink } from "fs/promises";
import { randomUUID } from "crypto";

if (!process.env.GROQ_API_KEY) {
  throw new Error("GROQ_API_KEY must be set.");
}

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
const gemini = process.env.GEMINI_API_KEY
  ? new Groq({ apiKey: process.env.GEMINI_API_KEY, baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/" })
  : null;

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });
const router: IRouter = Router();

function getClient() { return gemini ?? groq; }
function getModel() { return gemini ? "gemini-1.5-flash" : "llama-3.3-70b-versatile"; }

type VideoStats = {
  title: string;
  channel: string;
  views: string;
  likes: string | null;
  comments: string | null;
  publishedAt: string;
  thumbnail: string | null;
};

const ANALYZE_SYSTEM_PROMPT = `You are an expert YouTube Shorts content strategist and scriptwriter. You deeply understand viral content, retention psychology, and the YouTube Shorts algorithm.

Analyze the provided script/transcript and return a JSON object with this exact structure:
{
  "overallScore": <integer 0-100>,
  "overallVerdict": "<2-3 sentence summary of the overall quality. If real performance stats are provided, reference the actual view/like counts and explain why the video achieved those numbers.>",
  "hook": {
    "rating": "<one of: best, good, average, not_good>",
    "verdict": "<one sentence verdict on the hook>",
    "explanation": "<detailed explanation of why the hook works or doesn't>"
  },
  "strengths": [
    { "title": "<strength title>", "description": "<detailed explanation>" }
  ],
  "weakPoints": [
    { "title": "<weak point title>", "description": "<what's wrong>", "suggestion": "<specific fix>" }
  ],
  "improvements": [
    { "area": "<area to improve>", "tip": "<actionable, specific tip>" }
  ],
  "improvedScript": "<full rewritten optimized script>",
  "scriptBreakdown": "<explanation of why the improved script works>"
}

Rules:
- ALWAYS respond in English, regardless of the language of the input
- strengths: 2-4 items, weakPoints: 2-4 items, improvements: 3-5 items
- Be brutally honest but constructive
- Focus on hook power, pacing, retention, call-to-action, emotional triggers
- When real stats are provided, explain specifically WHY this video got those results (algorithm triggers, emotional hooks, shareability factors, etc.)
- Return ONLY valid JSON, no markdown fences`;

const GENERATE_SYSTEM_PROMPT = `You are a YouTube Shorts viral content expert. Given a description of a video (which has no audio/voiceover), generate the most engaging script possible for the creator to record.

Return a JSON object with this exact structure:
{
  "script": "<complete viral script optimized for YouTube Shorts, 30-60 seconds when spoken>",
  "breakdown": "<section-by-section explanation of why each part works>",
  "hooks": ["<alternative hook idea 1>", "<alternative hook idea 2>", "<alternative hook idea 3>"]
}

Rules:
- ALWAYS respond in English
- Open with an incredibly strong hook (first 3 seconds are everything)
- Include 1-2 pattern interrupts to maintain retention
- End with a strong call-to-action
- Return ONLY valid JSON, no markdown fences`;

function getAIErrorMessage(err: unknown): string {
  if (err && typeof err === "object" && "status" in err) {
    const status = (err as { status: number }).status;
    const code = (err as { code?: string }).code;
    if (status === 401 || code === "invalid_api_key") return "Invalid API key. Please check your GROQ_API_KEY or GEMINI_API_KEY.";
    if (status === 429 || code === "insufficient_quota") return "API quota exceeded. Please check your plan.";
    if (status === 503 || status === 500) return "AI service temporarily unavailable. Please try again.";
  }
  return "AI analysis failed. Please try again.";
}

function fmt(n: string | null): string {
  if (!n) return "Hidden";
  const num = Number(n);
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(1) + "M";
  if (num >= 1_000) return (num / 1_000).toFixed(1) + "K";
  return num.toLocaleString();
}

async function runAnalysis(script: string, topic?: string | null, stats?: VideoStats | null): Promise<unknown> {
  let userMessage = `Script/transcript to analyze:\n${script}`;
  if (topic) userMessage += `\n\nNiche/Topic: ${topic}`;
  if (stats) {
    const engagementRate = stats.likes && stats.views
      ? ((Number(stats.likes) / Number(stats.views)) * 100).toFixed(2) + "%"
      : "N/A";
    const publishedDate = new Date(stats.publishedAt).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
    userMessage += `\n\n=== REAL YOUTUBE PERFORMANCE DATA ===
Video: "${stats.title}"
Channel: ${stats.channel}
Published: ${publishedDate}
Views: ${fmt(stats.views)} (${stats.views})
Likes: ${fmt(stats.likes)}
Comments: ${fmt(stats.comments)}
Engagement Rate: ${engagementRate}

Your overallVerdict MUST explain WHY this video got ${fmt(stats.views)} views. Identify the specific viral triggers, algorithm signals, and audience psychology elements that drove this exact performance.`;
  }

  const response = await getClient().chat.completions.create({
    model: getModel(),
    temperature: 0,
    max_tokens: 4096,
    messages: [
      { role: "system", content: ANALYZE_SYSTEM_PROMPT },
      { role: "user", content: userMessage },
    ],
    response_format: { type: "json_object" },
  });
  const content = response.choices[0]?.message?.content;
  if (!content) throw new Error("No response from AI");
  return JSON.parse(content);
}

async function runGenerate(description: string, topic?: string | null): Promise<unknown> {
  const response = await getClient().chat.completions.create({
    model: getModel(),
    temperature: 0.7,
    max_tokens: 2048,
    messages: [
      { role: "system", content: GENERATE_SYSTEM_PROMPT },
      { role: "user", content: `Video description:\n${description}${topic ? `\n\nNiche/Topic: ${topic}` : ""}` },
    ],
    response_format: { type: "json_object" },
  });
  const content = response.choices[0]?.message?.content;
  if (!content) throw new Error("No response from AI");
  return JSON.parse(content);
}

async function extractAudioBuffer(videoBuffer: Buffer, mimeType: string): Promise<Buffer> {
  const id = randomUUID();
  const ext = mimeType.includes("webm") ? "webm" : mimeType.includes("mov") ? "mov" : "mp4";
  const inputPath = join(tmpdir(), `${id}.${ext}`);
  const outputPath = join(tmpdir(), `${id}.mp3`);
  await writeFile(inputPath, videoBuffer);
  await new Promise<void>((resolve, reject) => {
    ffmpeg(inputPath).noVideo().audioCodec("libmp3lame").audioBitrate(32).audioFrequency(16000).audioChannels(1)
      .output(outputPath).on("end", resolve).on("error", reject).run();
  });
  const audio = await readFile(outputPath);
  await Promise.all([unlink(inputPath).catch(() => {}), unlink(outputPath).catch(() => {})]);
  return audio;
}

function extractVideoId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "youtu.be") return parsed.pathname.slice(1).split("?")[0];
    if (parsed.hostname.includes("youtube.com")) {
      const shorts = parsed.pathname.match(/\/shorts\/([^/?]+)/);
      if (shorts) return shorts[1];
      return parsed.searchParams.get("v");
    }
    return null;
  } catch { return null; }
}

async function fetchVideoStats(videoId: string): Promise<VideoStats | null> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return null;
  try {
    const url = `https://www.googleapis.com/youtube/v3/videos?part=statistics,snippet&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(key)}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json() as { items?: { snippet: { title: string; channelTitle: string; publishedAt: string; thumbnails?: { high?: { url: string } } }; statistics: { viewCount?: string; likeCount?: string; commentCount?: string } }[] };
    const item = data.items?.[0];
    if (!item) return null;
    return {
      title: item.snippet.title,
      channel: item.snippet.channelTitle,
      views: item.statistics.viewCount ?? "0",
      likes: item.statistics.likeCount ?? null,
      comments: item.statistics.commentCount ?? null,
      publishedAt: item.snippet.publishedAt,
      thumbnail: item.snippet.thumbnails?.high?.url ?? null,
    };
  } catch { return null; }
}

// GET /api/shorts/video-stats?videoId=xxx — returns video metadata and stats
router.get("/shorts/video-stats", async (req, res): Promise<void> => {
  if (!process.env.YOUTUBE_API_KEY) {
    res.json({ available: false, reason: "YOUTUBE_API_KEY not configured" });
    return;
  }
  const videoId = typeof req.query.videoId === "string" ? req.query.videoId : null;
  if (!videoId) { res.status(400).json({ error: "videoId query param required" }); return; }

  const stats = await fetchVideoStats(videoId);
  if (!stats) {
    res.status(404).json({ available: false, reason: "Video not found or stats unavailable" });
    return;
  }
  res.json({ available: true, ...stats });
});

// POST /api/shorts/analyze — analyze from pasted script
router.post("/shorts/analyze", async (req, res): Promise<void> => {
  const parsed = AnalyzeShortBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  let raw: unknown;
  try { raw = await runAnalysis(parsed.data.script, parsed.data.topic); }
  catch (err) { req.log.error(err, "AI analysis failed"); res.status(500).json({ error: getAIErrorMessage(err) }); return; }

  const validated = AnalyzeShortResponse.safeParse(raw);
  if (!validated.success) { req.log.error({ error: validated.error.message }, "Validation failed"); res.status(500).json({ error: "Invalid AI response structure" }); return; }
  res.json(validated.data);
});

// POST /api/shorts/analyze-url — fetch YouTube captions + stats, then analyze
router.post("/shorts/analyze-url", async (req, res): Promise<void> => {
  const parsed = AnalyzeShortFromUrlBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const { youtubeUrl, topic } = parsed.data;
  const videoId = extractVideoId(youtubeUrl);
  if (!videoId) { res.status(400).json({ error: "Invalid YouTube URL. Please provide a valid YouTube Shorts link." }); return; }

  // Fetch transcript and stats in parallel
  const [transcriptResult, stats] = await Promise.allSettled([
    YoutubeTranscript.fetchTranscript(videoId),
    fetchVideoStats(videoId),
  ]);

  if (transcriptResult.status === "rejected") {
    req.log.error(transcriptResult.reason, "Failed to fetch transcript");
    res.status(400).json({ error: "Could not fetch transcript. The video may be private, unavailable, or have no captions." });
    return;
  }

  const transcript = transcriptResult.value.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
  if (!transcript || transcript.length < 10) {
    res.status(400).json({ error: "Could not extract transcript. The video may not have captions enabled." });
    return;
  }

  const videoStats = stats.status === "fulfilled" ? stats.value : null;

  let raw: unknown;
  try { raw = await runAnalysis(transcript, topic, videoStats); }
  catch (err) { req.log.error(err, "AI analysis failed"); res.status(500).json({ error: getAIErrorMessage(err) }); return; }

  const validated = AnalyzeShortResponse.safeParse(raw);
  if (!validated.success) { req.log.error({ error: validated.error.message }, "Validation failed"); res.status(500).json({ error: "Invalid AI response structure" }); return; }

  // Return analysis + stats so the frontend can display them
  res.json({ ...validated.data, videoStats: videoStats ?? null });
});

// POST /api/shorts/analyze-audio — accept pre-extracted audio (WAV/MP3) from browser
router.post("/shorts/analyze-audio", upload.single("audio"), async (req, res): Promise<void> => {
  if (!req.file) { res.status(400).json({ error: "No audio file uploaded." }); return; }
  const topic = typeof req.body.topic === "string" ? req.body.topic : undefined;

  let transcript: string;
  try {
    const transcription = await groq.audio.transcriptions.create({
      file: new File([req.file.buffer], req.file.originalname || "audio.wav", { type: req.file.mimetype || "audio/wav" }),
      model: "whisper-large-v3",
      response_format: "text",
    });
    transcript = typeof transcription === "string" ? transcription : (transcription as { text: string }).text;
    if (!transcript || transcript.length < 10) { res.status(400).json({ error: "Could not transcribe audio. Please ensure the video has clear speech." }); return; }
  } catch (err) {
    req.log.error(err, "Transcription failed");
    res.status(500).json({ error: getAIErrorMessage(err) });
    return;
  }

  let raw: unknown;
  try { raw = await runAnalysis(transcript, topic); }
  catch (err) { req.log.error(err, "AI analysis failed"); res.status(500).json({ error: getAIErrorMessage(err) }); return; }

  const validated = AnalyzeShortResponse.safeParse(raw);
  if (!validated.success) { req.log.error({ error: validated.error.message }, "Validation failed"); res.status(500).json({ error: "Invalid AI response structure" }); return; }
  res.json(validated.data);
});

// POST /api/shorts/analyze-video — upload video, extract audio, transcribe, analyze
router.post("/shorts/analyze-video", upload.single("video"), async (req, res): Promise<void> => {
  if (!req.file) { res.status(400).json({ error: "No video file uploaded." }); return; }
  const topic = typeof req.body.topic === "string" ? req.body.topic : undefined;

  let transcript: string;
  try {
    const audioBuffer = await extractAudioBuffer(req.file.buffer, req.file.mimetype);
    const transcription = await groq.audio.transcriptions.create({
      file: new File([audioBuffer], "audio.mp3", { type: "audio/mpeg" }),
      model: "whisper-large-v3",
      response_format: "text",
    });
    transcript = typeof transcription === "string" ? transcription : (transcription as { text: string }).text;
    if (!transcript || transcript.length < 10) { res.status(400).json({ error: "Could not transcribe audio. Please ensure the video has clear speech." }); return; }
  } catch (err) {
    req.log.error(err, "Transcription failed");
    res.status(500).json({ error: getAIErrorMessage(err) });
    return;
  }

  let raw: unknown;
  try { raw = await runAnalysis(transcript, topic); }
  catch (err) { req.log.error(err, "AI analysis failed"); res.status(500).json({ error: getAIErrorMessage(err) }); return; }

  const validated = AnalyzeShortResponse.safeParse(raw);
  if (!validated.success) { req.log.error({ error: validated.error.message }, "Validation failed"); res.status(500).json({ error: "Invalid AI response structure" }); return; }
  res.json(validated.data);
});

// POST /api/shorts/generate-script — generate viral script for silent video
router.post("/shorts/generate-script", async (req, res): Promise<void> => {
  const { description, topic } = req.body as { description?: string; topic?: string };
  if (!description || description.trim().length < 10) {
    res.status(400).json({ error: "Please describe your video (at least 10 characters)." });
    return;
  }

  let raw: unknown;
  try { raw = await runGenerate(description.trim(), topic || null); }
  catch (err) { req.log.error(err, "Script generation failed"); res.status(500).json({ error: getAIErrorMessage(err) }); return; }

  const data = raw as { script?: string; breakdown?: string; hooks?: string[] };
  if (!data.script) { res.status(500).json({ error: "AI did not return a valid script." }); return; }
  res.json({ script: data.script, breakdown: data.breakdown ?? "", hooks: data.hooks ?? [] });
});

export default router;
