import { echoMessages, InvalidEchoRequest } from "./echoPrompt.js";

// A date in one scene does not date the other scenes in the same memory.
// When a dated summary imports details from another sentence, prefer the
// short dated sentence the reader can already see. Never splice the story.
function datedSummary(summary, echo) {
  const years = summary.match(/\b\d{4}\b/g);
  if (years?.length !== 1) return summary;
  const [year] = years;
  const sentences = Array.from(new Intl.Segmenter("und", { granularity: "sentence" }).segment(echo),
    part => part.segment.trim());
  const dated = sentences.filter(line => line.includes(year));
  if (dated.length !== 1 || dated[0].length > 220 || dated[0].match(/\b\d{4}\b/g)?.length !== 1) return summary;
  const words = text => new Set(text.normalize().toLowerCase().match(/\p{L}{4,}/gu));
  const local = words(dated[0]);
  const story = words(echo);
  const mentioned = [...words(summary)].filter(word => story.has(word));
  const outside = mentioned.filter(word => !local.has(word));
  return outside.length > mentioned.length / 2 ? dated[0] : summary;
}

export async function generateEcho(req, res, openai) {
  res.set("Cache-Control", "no-store");
  try {
    const messages = echoMessages(req.body ?? {}, req.path === "/v2/generate-echo");
    const completion = await openai.chat.completions.create({
      model: "gpt-4.1-mini",
      temperature: req.body.narrativeStyle ? 0.2 : 0.75,
      response_format: { type: "json_object" },
      messages,
    }, { maxRetries: 0 });

    const content = completion.choices?.[0]?.message?.content;

    if (!content) {
      return res.status(502).json({
        error: "OpenAI returned an empty response.",
      });
    }

    const parsed = JSON.parse(content);
    // Keep the established wire response even when the model only supplies metadata.
    const metadataOnly = req.body.metadataOnly === true;
    const narrative = metadataOnly ? req.body.transcript : parsed?.echo;
    if (typeof parsed?.title !== "string" || !parsed.title.trim() ||
        typeof narrative !== "string" || !narrative.trim() ||
        completion.choices[0].finish_reason === "length") {
      return res.status(502).json({ error: "Incomplete Echo response." });
    }

    const profileUpdate = parsed.profileUpdate && typeof parsed.profileUpdate === "object"
      ? parsed.profileUpdate
      : {};

    // A translated name can occur only in the edited text. Keep either spelling
    // without admitting unrelated metadata or fragments of longer words.
    const fold = value => value.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
    const sources = [fold(req.body.transcript), fold(narrative)];
    const summary = typeof parsed.summary === "string" ? parsed.summary : "";
    const present = value => {
      if (typeof value !== "string" || !value.trim()) return false;
      const term = fold(value);
      if (/\p{Script=Han}/u.test(term)) return sources.some(text => text.includes(term));
      const escaped = term.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
      const pattern = new RegExp("(?<![\\p{L}\\p{N}])" + escaped + "(?![\\p{L}\\p{N}])", "u");
      return sources.some(text => pattern.test(text));
    };
    const mentions = values => {
      const seen = new Set();
      return Array.isArray(values) ? values.filter(present).map(value => value.trim()).filter(value => {
        const key = fold(value);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }) : [];
    };

    return res.json({
      title: parsed.title,
      echo: narrative,
      summary: req.body.narrativeStyle && !metadataOnly ? datedSummary(summary, narrative) : summary,
      tags: Array.isArray(parsed.tags) ? parsed.tags : [],
      people: mentions(parsed.people),
      places: mentions(parsed.places),
      timePeriod: present(parsed.timePeriod) ? parsed.timePeriod : "",
      narratorObservation: parsed.narratorObservation ?? "",
      profileUpdate: {
        addNaturalTone: Array.isArray(profileUpdate.addNaturalTone) ? profileUpdate.addNaturalTone : [],
        addSentenceStyle: Array.isArray(profileUpdate.addSentenceStyle) ? profileUpdate.addSentenceStyle : [],
        addHumorStyle: Array.isArray(profileUpdate.addHumorStyle) ? profileUpdate.addHumorStyle : [],
        addStoryStructure: Array.isArray(profileUpdate.addStoryStructure) ? profileUpdate.addStoryStructure : [],
        addFavoriteSubjects: Array.isArray(profileUpdate.addFavoriteSubjects) ? profileUpdate.addFavoriteSubjects : [],
        addStrengths: Array.isArray(profileUpdate.addStrengths) ? profileUpdate.addStrengths : [],
        smallObservation: typeof profileUpdate.smallObservation === "string" && profileUpdate.smallObservation.trim().length > 0
          ? profileUpdate.smallObservation.trim()
          : null,
        addAvoidStyle: Array.isArray(profileUpdate.addAvoidStyle) ? profileUpdate.addAvoidStyle : [],
      },
      chapterAction: parsed.chapterAction ?? "",
      chapterTitle: parsed.chapterTitle ?? "",
      chapterSummary: parsed.chapterSummary ?? "",
    });
  } catch (error) {
    // Provider and parser exceptions can contain the full private request.
    if (error instanceof InvalidEchoRequest) {
      return res.status(400).json({ error: "Invalid Echo request." });
    }

    return res.status(500).json({
      error: "Failed to generate Echo.",
    });
  }
}
