import { Router, type IRouter } from "express";
import OpenAI from "openai";
import { AnalyzeShortBody, AnalyzeShortResponse } from "@workspace/api-zod";

if (!process.env.OPENAI_API_KEY) {
  throw new Error("OPENAI_API_KEY must be set.");
}

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const router: IRouter = Router();

router.post("/shorts/analyze", async (req, res): Promise<void> => {
  const parsed = AnalyzeShortBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { script, topic } = parsed.data;

  const systemPrompt = `You are an expert YouTube Shorts content strategist and scriptwriter. You deeply understand viral content, retention psychology, and the YouTube Shorts algorithm.

Analyze the provided script and return a JSON object with this exact structure:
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
- strengths: 2-4 items
- weakPoints: 2-4 items  
- improvements: 3-5 items
- Be brutally honest but constructive
- The improvedScript should be fully usable, natural, and optimized for the platform
- Focus on hook power, pacing, retention, call-to-action, and emotional triggers
- Return ONLY valid JSON, no markdown fences`;

  const userMessage = `Script to analyze:
${script}${topic ? `\n\nNiche/Topic: ${topic}` : ""}`;

  const response = await openai.chat.completions.create({
    model: "gpt-5.1",
    max_completion_tokens: 4096,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userMessage },
    ],
    response_format: { type: "json_object" },
  });

  const content = response.choices[0]?.message?.content;
  if (!content) {
    res.status(500).json({ error: "No response from AI" });
    return;
  }

  let parsed2: unknown;
  try {
    parsed2 = JSON.parse(content);
  } catch {
    res.status(500).json({ error: "Failed to parse AI response" });
    return;
  }

  const validated = AnalyzeShortResponse.safeParse(parsed2);
  if (!validated.success) {
    req.log.error({ error: validated.error.message }, "AI response validation failed");
    res.status(500).json({ error: "Invalid AI response structure" });
    return;
  }

  res.json(validated.data);
});

export default router;
