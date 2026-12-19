import { acceptedQuote, echoMessages, InvalidEchoRequest } from "./echoPrompt.js";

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
    if (typeof parsed?.title !== "string" || !parsed.title.trim() ||
        typeof parsed.echo !== "string" || !parsed.echo.trim() ||
        completion.choices[0].finish_reason === "length") {
      return res.status(502).json({ error: "Incomplete Echo response." });
    }

    const profileUpdate = parsed.profileUpdate && typeof parsed.profileUpdate === "object"
      ? parsed.profileUpdate
      : {};

    // Private background must never supply people, places or dates to the book.
    // Accept only verbatim source spans for these fields when a reference is used.
    const source = req.body.biography?.trim() ? req.body.transcript.normalize().toLowerCase() : null;
    const fromSource = value => typeof value === "string" &&
      (!source || (value.trim() && source.includes(value.normalize().toLowerCase())));
    const mentions = values => Array.isArray(values) ? values.filter(fromSource) : [];

    return res.json({
      biographySuggestion: acceptedQuote(parsed.biographySuggestion, req.body),
      title: parsed.title,
      echo: parsed.echo,
      summary: parsed.summary ?? "",
      tags: Array.isArray(parsed.tags) ? parsed.tags : [],
      people: mentions(parsed.people),
      places: mentions(parsed.places),
      timePeriod: fromSource(parsed.timePeriod) ? parsed.timePeriod : "",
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
