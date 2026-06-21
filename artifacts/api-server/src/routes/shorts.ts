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
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

const router: IRouter = Router();

const SYSTEM_PROMPT = `You are an expert YouTube Shorts content strategist and scriptwriter. You deeply understand viral content, retention psychology, and the YouTube Shorts algorithm.

Analyze the provided script/transcript and return a JSON object with this exact structure:
{
  "overallScore": <integer 0-100>,
  "overallVerdict": "<2-3 sentence summary of the overall quality>",
  "hook": {
    "rating": "<one of: best, good, average, not_good>",
    "verdict": "<one sentence verdict on the hook>",
    "explanation": "<detailed explanation of why the hook works or doesn't, and what makes a great hook for this niche>"
  },
  "strengths": [
    { "title": "<strength title>", "description": "<detailed explanation>" }
  ],
  "weakPoints": [
    { "title": "<weak point title>", "description": "<what's wrong and why it hurts performance>", "suggestion": "<specific fix>" }
  ],
  "improvements": [
    { "area": "<area to improve>", "tip": "<actionable, specific tip>" }
  ],
  "improvedScript": "<full rewritten optimized script that fixes all weak points and maximizes virality, retention, and engagement>",
  "scriptBreakdown": "<line-by-line or section-by-section explanation of why the improved script works>"
}

Rules:
- ALWAYS respond in English, regardless of the language of the input script or transcript
- strengths: 2-4 items
- weakPoints: 2-4 items
- improvements: 3-5 items
- Be brutally honest but constructive
- The improvedScript should be fully usable, natural, and optimized for the platform
- Focus on hook power, pacing, retention, call-to-action, and emotional triggers
- Return ONLY valid JSON, no markdown fences`;

function getGroqErrorMessage(err: unknown): string {
  if (err && typeof err === "object" && "status" in err) {
    const status = (err as { status: number }).status;
    const code = (err as { code?: string }).code;
    if (status === 401 || code === "invalid_api_key") return "Invalid Groq API key. Please update your GROQ_API_KEY secret.";
    if (status === 429) return "Groq rate limit reached. Please wait a moment and try again.";
    if (status === 503 || status === 500) return "Groq is temporarily unavailable. Please try again in a moment.";
  }
  return "AI analysis failed. Please try again.";
}

async function runAnalysis(script: string, topic?: string | null): Promise<unknown> {
  const userMessage = `Script to analyze:\n${script}${topic ? `\n\nNiche/Topic: ${topic}` : ""}`;

  const response = await groq.chat.completions.create({
    model: "llama-3.3-70b-versatile",
    max_tokens: 4096,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userMessage },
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
    ffmpeg(inputPath)
      .noVideo()
      .audioCodec("libmp3lame")
      .audioBitrate(64)
      .output(outputPath)
      .on("end", () => resolve())
      .on("error", (err) => reject(err))
      .run();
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
  } catch {
    return null;
  }
}

router.post("/shorts/analyze", async (req, res): Promise<void> => {
  const parsed = AnalyzeShortBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { script, topic } = parsed.data;

  let raw: unknown;
  try {
    raw = await runAnalysis(script, topic);
  } catch (err) {
    req.log.error(err, "AI analysis failed");
    res.status(500).json({ error: getGroqErrorMessage(err) });
    return;
  }

  const validated = AnalyzeShortResponse.safeParse(raw);
  if (!validated.success) {
    req.log.error({ error: validated.error.message }, "AI response validation failed");
    res.status(500).json({ error: "Invalid AI response structure" });
    return;
  }

  res.json(validated.data);
});

router.post("/shorts/analyze-url", async (req, res): Promise<void> => {
  const parsed = AnalyzeShortFromUrlBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { youtubeUrl, topic } = parsed.data;

  const videoId = extractVideoId(youtubeUrl);
  if (!videoId) {
    res.status(400).json({ error: "Invalid YouTube URL. Please provide a valid YouTube Shorts link." });
    return;
  }

  let transcript: string;
  try {
    const segments = await YoutubeTranscript.fetchTranscript(videoId);
    transcript = segments.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
    if (!transcript || transcript.length < 10) {
      res.status(400).json({ error: "Could not extract transcript. The video may not have captions available." });
      return;
    }
  } catch (err) {
    req.log.error(err, "Failed to fetch YouTube transcript");
    res.status(400).json({ error: "Could not fetch transcript. The video may be private, unavailable, or have no captions." });
    return;
  }

  let raw: unknown;
  try {
    raw = await runAnalysis(transcript, topic);
  } catch (err) {
    req.log.error(err, "AI analysis failed");
    res.status(500).json({ error: getGroqErrorMessage(err) });
    return;
  }

  const validated = AnalyzeShortResponse.safeParse(raw);
  if (!validated.success) {
    req.log.error({ error: validated.error.message }, "AI response validation failed");
    res.status(500).json({ error: "Invalid AI response structure" });
    return;
  }

  res.json(validated.data);
});

router.post("/shorts/analyze-video", upload.single("video"), async (req, res): Promise<void> => {
  if (!req.file) {
    res.status(400).json({ error: "No video file uploaded." });
    return;
  }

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
    if (!transcript || transcript.length < 10) {
      res.status(400).json({ error: "Could not transcribe audio from the video. Please ensure the video has clear speech." });
      return;
    }
  } catch (err) {
    req.log.error(err, "Whisper transcription failed");
    res.status(500).json({ error: getGroqErrorMessage(err) });
    return;
  }

  let raw: unknown;
  try {
    raw = await runAnalysis(transcript, topic);
  } catch (err) {
    req.log.error(err, "AI analysis failed");
    res.status(500).json({ error: getGroqErrorMessage(err) });
    return;
  }

  const validated = AnalyzeShortResponse.safeParse(raw);
  if (!validated.success) {
    req.log.error({ error: validated.error.message }, "AI response validation failed");
    res.status(500).json({ error: "Invalid AI response structure" });
    return;
  }

  res.json(validated.data);
});

export default router;
