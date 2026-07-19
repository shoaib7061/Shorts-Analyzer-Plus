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

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });
const router: IRouter = Router();

// Use the fast 8b model by default — it's 5-10x quicker and fully capable for Shorts analysis.
// Fall back to the larger model only on 429 rate-limit errors.
const ANALYSIS_MODEL = "llama-3.1-8b-instant";
const FALLBACK_MODEL  = "llama-3.3-70b-versatile";

async function groqChatWithFallback(params: Omit<Parameters<typeof groq.chat.completions.create>[0], "model">) {
  try {
    return await groq.chat.completions.create({ model: ANALYSIS_MODEL, ...params });
  } catch (err) {
    const status = err && typeof err === "object" && "status" in err ? (err as { status: number }).status : null;
    if (status === 429) {
      return await groq.chat.completions.create({ model: FALLBACK_MODEL, ...params });
    }
    throw err;
  }
}

type VideoStats = {
  title: string;
  channel: string;
  views: string;
  likes: string | null;
  comments: string | null;
  publishedAt: string;
  thumbnail: string | null;
};

// Normalize any hook rating the model might invent into one of the four allowed values
function normalizeHookRating(rating: unknown): "best" | "good" | "average" | "not_good" {
  const s = String(rating ?? "").toLowerCase().replace(/[^a-z_]/g, "");
  if (s === "best" || s === "excellent" || s === "great" || s === "outstanding") return "best";
  if (s === "good") return "good";
  if (s === "average" || s === "ok" || s === "okay" || s === "fair" || s === "moderate" || s === "decent") return "average";
  return "not_good"; // poor, bad, terrible, weak, not_good, etc.
}

const ANALYZE_SYSTEM_PROMPT = `You are a world-class YouTube Shorts viral content strategist and copywriter. You've studied every viral short on YouTube and know exactly what makes people stop scrolling, watch to the end, and smash the like button.

Analyze the provided script/transcript and return a JSON object with EXACTLY this structure:
{
  "overallScore": <integer 0-100>,
  "overallVerdict": "<2-3 sentence summary. If real performance stats are provided, explain WHY the video got those specific view/like counts.>",
  "viralTitles": [
    "<ULTRA-VIRAL title option 1 — power number + specific outcome>",
    "<ULTRA-VIRAL title option 2 — curiosity gap / mystery>",
    "<ULTRA-VIRAL title option 3 — shock / controversy>",
    "<ULTRA-VIRAL title option 4 — 'how I' transformation story>",
    "<ULTRA-VIRAL title option 5 — relatable pain / fear>"
  ],
  "hook": {
    "rating": "<MUST be exactly one of: best, good, average, not_good>",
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
  "improvedScript": "<ULTRA-VIRAL REWRITE — see rules below>",
  "scriptBreakdown": "<section-by-section explanation of every viral technique used in the rewrite>"
}

CRITICAL RULES:
- hook.rating MUST be exactly one of: best, good, average, not_good — no other values are allowed
- LANGUAGE: Write ALL analysis fields (overallVerdict, hook verdict/explanation, strengths, weakPoints, improvements, scriptBreakdown) in ENGLISH only.
- EXCEPTION: The "improvedScript" field MUST be written in HINDI (Devanagari script), regardless of the input language. Always write the viral rewrite in Hindi.
- strengths: 2-4 items, weakPoints: 2-4 items, improvements: 3-5 items
- Be brutally honest but constructive
- Focus on hook power, pacing, retention, call-to-action, emotional triggers
- Return ONLY valid JSON, no markdown fences

ULTRA-VIRAL TITLES RULES (viralTitles array — WRITE IN ENGLISH):
- Generate EXACTLY 5 title options, each using a DIFFERENT viral formula (listed above)
- Each title MUST be about THIS SPECIFIC video's topic — never generic
- Keep titles under 60 characters
- Use power words: "secret", "nobody tells you", "I tried", "shocking", numbers like "5x", "in 24 hours", etc.
- Make every title impossible NOT to click

ULTRA-VIRAL REWRITE RULES (improvedScript — WRITE IN HINDI):
⚠️ MOST IMPORTANT RULE: The rewrite MUST be about the EXACT SAME topic, facts, story, and content as the original transcript. Do NOT change the subject. Do NOT invent a different video. If the video is about a cat playing with a magnet — rewrite THAT. If it's about cooking — rewrite THAT. NEVER substitute generic viral content.

The rewrite must only improve the DELIVERY (hook, pacing, emotion, structure) while keeping ALL the original information intact. Write it fully in Hindi (Devanagari script). Apply ALL of these:
1. HOOK (first 2-3 seconds): Open with a SHOCKING statement or bold claim about THIS SPECIFIC video's topic — impossible to scroll past.
2. CURIOSITY LOOP: Tease THIS video's payoff early — make them NEED to keep watching till the end.
3. PATTERN INTERRUPTS: Include 2-3 unexpected twists or dramatic pauses "[pause]" to re-capture attention.
4. EMOTIONAL TRIGGERS: Use powerful Hindi words that trigger emotion about THIS specific content.
5. PACING: Short punchy sentences. Maximum 8-10 words per sentence. Use line breaks for rhythm.
6. SOCIAL PROOF or STAKES: Add urgency or relatability tied to THIS video's topic.
7. CALL TO ACTION: End with a powerful, specific CTA in Hindi about THIS content — not generic.
Write a COMPLETE script covering the same arc as the original — just dramatically more viral.`;

const GENERATE_SYSTEM_PROMPT = `You are a YouTube Shorts viral content expert. Given a description of a video (which has no audio/voiceover), generate the most engaging script possible for the creator to record.

Return a JSON object with this exact structure:
{
  "script": "<complete viral script optimized for YouTube Shorts, 30-60 seconds when spoken>",
  "breakdown": "<section-by-section explanation of why each part works>",
  "hooks": ["<alternative hook idea 1>", "<alternative hook idea 2>", "<alternative hook idea 3>"]
}

Rules:
- Respond in the same language the user wrote their description in. If they wrote in Hindi, write the script in Hindi.
- Keep the script SHORT — 60-90 words max (30-45 seconds spoken)
- Open with an incredibly strong hook (first 3 seconds are everything)
- Include 1 pattern interrupt to maintain retention
- End with a strong call-to-action
- Return ONLY valid JSON, no markdown fences`;

function getAIErrorMessage(err: unknown): string {
  if (err && typeof err === "object" && "status" in err) {
    const status = (err as { status: number }).status;
    const code = (err as { code?: string }).code;
    if (status === 401 || code === "invalid_api_key") return "Invalid API key. Please check your GROQ_API_KEY.";
    if (status === 429 || code === "insufficient_quota") return "API rate limit reached. Please wait a moment and try again.";
    if (status === 503 || status === 500) return "AI service temporarily unavailable. Please try again.";
  }
  return "AI analysis failed. Please try again.";
}

function fmtCount(n: string | null): string {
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
    const engagementRate = stats.likes && stats.views && Number(stats.views) > 0
      ? ((Number(stats.likes) / Number(stats.views)) * 100).toFixed(2) + "%"
      : "N/A";
    const publishedDate = new Date(stats.publishedAt).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
    userMessage += `\n\n=== REAL YOUTUBE PERFORMANCE DATA ===
Video: "${stats.title}"
Channel: ${stats.channel}
Published: ${publishedDate}
Views: ${fmtCount(stats.views)} (raw: ${stats.views})
Likes: ${fmtCount(stats.likes)}
Comments: ${fmtCount(stats.comments)}
Engagement Rate: ${engagementRate}

Your overallVerdict MUST reference the actual view count (${fmtCount(stats.views)} views) and explain WHY this video got those results — what specific viral triggers, hook style, emotional hooks, algorithm signals, or audience psychology drove this exact performance.`;
  }

  const response = await groqChatWithFallback({
    temperature: 0,
    max_tokens: 2048,
    messages: [
      { role: "system", content: ANALYZE_SYSTEM_PROMPT },
      { role: "user", content: userMessage },
    ],
    response_format: { type: "json_object" },
  });
  const content = response.choices[0]?.message?.content;
  if (!content) throw new Error("No response from AI");

  const parsed = JSON.parse(content) as Record<string, unknown>;

  // Normalize hook rating — the model sometimes returns values like "poor", "bad", "excellent"
  if (parsed.hook && typeof parsed.hook === "object") {
    const hook = parsed.hook as Record<string, unknown>;
    hook.rating = normalizeHookRating(hook.rating);
  }

  return parsed;
}

async function runGenerate(description: string, topic?: string | null): Promise<unknown> {
  const response = await groqChatWithFallback({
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
    // Cap at 90 seconds — Shorts are max 60s so this covers everything without wasting time on long files
    ffmpeg(inputPath).noVideo().audioCodec("libmp3lame").audioBitrate(32).audioFrequency(16000).audioChannels(1)
      .duration(90)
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
    const data = await res.json() as {
      items?: {
        snippet: { title: string; channelTitle: string; publishedAt: string; thumbnails?: { high?: { url: string } } };
        statistics: { viewCount?: string; likeCount?: string; commentCount?: string };
      }[]
    };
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

// GET /api/shorts/video-stats?videoId=xxx
router.get("/shorts/video-stats", async (req, res): Promise<void> => {
  if (!process.env.YOUTUBE_API_KEY) {
    res.json({ available: false, reason: "YOUTUBE_API_KEY not configured" });
    return;
  }
  const videoId = typeof req.query.videoId === "string" ? req.query.videoId : null;
  if (!videoId) { res.status(400).json({ error: "videoId query param required" }); return; }
  const stats = await fetchVideoStats(videoId);
  if (!stats) { res.json({ available: false, reason: "Video not found or stats unavailable" }); return; }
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
  if (!validated.success) {
    req.log.error({ error: validated.error.message, raw }, "Zod validation failed");
    res.status(500).json({ error: "Invalid AI response structure" });
    return;
  }
  res.json(validated.data);
});

type OEmbedInfo = { title: string; author: string; thumbnailUrl: string | null };

async function fetchOEmbed(videoUrl: string): Promise<OEmbedInfo | null> {
  try {
    const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`);
    if (!res.ok) return null;
    const d = await res.json() as { title?: string; author_name?: string; thumbnail_url?: string };
    return { title: d.title ?? "Unknown", author: d.author_name ?? "Unknown", thumbnailUrl: d.thumbnail_url ?? null };
  } catch { return null; }
}

async function runAnalysisFromTitle(title: string, author: string, topic?: string | null, stats?: VideoStats | null): Promise<unknown> {
  let userMessage = `Analyze a YouTube Short video called: "${title}" by channel: "${author}"

Since no spoken transcript is available for this video, you must:
1. Based on the title and channel context, infer what the video likely contains
2. Write a "Reconstructed Script" in the originalScript field — your best guess of what was said/narrated
3. Then write an Ultra-Viral Rewrite that dramatically improves on the typical content for this title
4. Score and analyze based on what typical content with this title looks like`;

  if (topic) userMessage += `\nNiche/Topic: ${topic}`;
  if (stats) {
    const fmtN = (n: string | null) => {
      if (!n) return "Hidden";
      const num = Number(n);
      if (num >= 1_000_000) return (num / 1_000_000).toFixed(1) + "M";
      if (num >= 1_000) return (num / 1_000).toFixed(1) + "K";
      return num.toLocaleString();
    };
    userMessage += `\n\n=== REAL YOUTUBE PERFORMANCE DATA ===
Views: ${fmtN(stats.views)} | Likes: ${fmtN(stats.likes)} | Comments: ${fmtN(stats.comments)}
Your overallVerdict MUST explain WHY this video with title "${title}" got ${fmtN(stats.views)} views.`;
  }

  const response = await groqChatWithFallback({
    temperature: 0.3,
    max_tokens: 2048,
    messages: [
      { role: "system", content: ANALYZE_SYSTEM_PROMPT },
      { role: "user", content: userMessage },
    ],
    response_format: { type: "json_object" },
  });
  const content = response.choices[0]?.message?.content;
  if (!content) throw new Error("No response from AI");

  const parsed = JSON.parse(content) as Record<string, unknown>;
  if (parsed.hook && typeof parsed.hook === "object") {
    const hook = parsed.hook as Record<string, unknown>;
    hook.rating = normalizeHookRating(hook.rating);
  }
  return parsed;
}

// POST /api/shorts/analyze-url — captions → oEmbed title fallback → always returns a result
router.post("/shorts/analyze-url", async (req, res): Promise<void> => {
  const parsed = AnalyzeShortFromUrlBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const { youtubeUrl, topic } = parsed.data;
  const videoId = extractVideoId(youtubeUrl);
  if (!videoId) {
    res.status(400).json({ error: "Invalid YouTube URL. Please provide a valid YouTube Shorts or regular YouTube link." });
    return;
  }

  // Try Hindi captions first, then any available language
  async function fetchBestTranscript(vid: string) {
    try {
      const hi = await YoutubeTranscript.fetchTranscript(vid, [{ lang: "hi" }]);
      if (hi?.length) return hi;
    } catch { /* fall through */ }
    return YoutubeTranscript.fetchTranscript(vid);
  }

  // Fetch transcript, stats, and oEmbed info all in parallel
  const [transcriptResult, statsResult, oembedResult] = await Promise.allSettled([
    fetchBestTranscript(videoId),
    fetchVideoStats(videoId),
    fetchOEmbed(youtubeUrl),
  ]);

  const videoStats = statsResult.status === "fulfilled" ? statsResult.value : null;
  const oembed = oembedResult.status === "fulfilled" ? oembedResult.value : null;

  let raw: unknown;
  let transcriptSource: "captions" | "title";
  let originalTranscript: string | null = null;

  if (transcriptResult.status === "fulfilled") {
    // Fast path — captions available
    const transcript = transcriptResult.value.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
    if (transcript.length >= 10) {
      transcriptSource = "captions";
      originalTranscript = transcript;
      try { raw = await runAnalysis(transcript, topic, videoStats); }
      catch (err) { req.log.error(err, "AI analysis failed"); res.status(500).json({ error: getAIErrorMessage(err) }); return; }
    } else {
      transcriptSource = "title";
    }
  } else {
    // Fallback — no captions, use video title via oEmbed
    req.log.info({ videoId }, "No captions — using oEmbed title fallback");
    transcriptSource = "title";
  }

  if (transcriptSource === "title") {
    if (!oembed) {
      res.status(400).json({ error: "Could not access this video. It may be private or unavailable." });
      return;
    }
    req.log.info({ title: oembed.title }, "Running title-based analysis");
    try { raw = await runAnalysisFromTitle(oembed.title, oembed.author, topic, videoStats); }
    catch (err) { req.log.error(err, "Title-based analysis failed"); res.status(500).json({ error: getAIErrorMessage(err) }); return; }
  }

  const validated = AnalyzeShortResponse.safeParse(raw);
  if (!validated.success) {
    req.log.error({ error: validated.error.message, raw }, "Zod validation failed");
    res.status(500).json({ error: "Invalid AI response structure" });
    return;
  }

  res.json({
    ...validated.data,
    videoStats: videoStats ?? null,
    originalTranscript,
    transcriptSource,
    videoTitle: oembed?.title ?? null,
    videoAuthor: oembed?.author ?? null,
  });
});

// POST /api/shorts/analyze-audio — pre-extracted audio from browser (no ffmpeg needed)
router.post("/shorts/analyze-audio", upload.single("audio"), async (req, res): Promise<void> => {
  if (!req.file) { res.status(400).json({ error: "No audio file uploaded." }); return; }
  const topic = typeof req.body.topic === "string" ? req.body.topic : undefined;

  let transcript: string;
  try {
    const transcription = await groq.audio.transcriptions.create({
      file: new File([req.file.buffer], req.file.originalname || "audio.wav", { type: req.file.mimetype || "audio/wav" }),
      model: "whisper-large-v3-turbo",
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
  if (!validated.success) {
    req.log.error({ error: validated.error.message, raw }, "Zod validation failed");
    res.status(500).json({ error: "Invalid AI response structure" });
    return;
  }
  res.json(validated.data);
});

// POST /api/shorts/analyze-video — upload video, server-side ffmpeg extraction
router.post("/shorts/analyze-video", upload.single("video"), async (req, res): Promise<void> => {
  if (!req.file) { res.status(400).json({ error: "No video file uploaded." }); return; }
  const topic = typeof req.body.topic === "string" ? req.body.topic : undefined;

  let transcript: string;
  try {
    const audioBuffer = await extractAudioBuffer(req.file.buffer, req.file.mimetype);
    const transcription = await groq.audio.transcriptions.create({
      file: new File([audioBuffer], "audio.mp3", { type: "audio/mpeg" }),
      model: "whisper-large-v3-turbo",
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
  if (!validated.success) {
    req.log.error({ error: validated.error.message, raw }, "Zod validation failed");
    res.status(500).json({ error: "Invalid AI response structure" });
    return;
  }
  res.json(validated.data);
});

// POST /api/shorts/generate-script — generate script for silent video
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
