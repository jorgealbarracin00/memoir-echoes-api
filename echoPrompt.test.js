import test from "node:test";
import assert from "node:assert/strict";
import { echoMessages, InvalidEchoRequest } from "./echoPrompt.js";
import { generateEcho } from "./generateEcho.js";

const request = {
  transcript: "I took Emma to the park today.", mood: "warm", narrativeStyle: "literaryNarrative",
  echoLanguage: "English", bookLanguage: "Spanish", biography: "Emma is my daughter.",
};

test("all styles use trusted rules, independent languages and the exact current text", () => {
  for (const [narrativeStyle, title] of [
    ["preserveOriginal", "Preserve Original"], ["literaryNarrative", "Literary Narrative"],
    ["conciseReflection", "Concise Reflection"],
  ]) {
    const transcript = "  Me fui.\n\n¡Volví! 👨‍👩‍👧‍👦\n";
    const messages = echoMessages({ ...request, narrativeStyle, transcript,
      generationContext: { recentEchoSummaries: ["PRIVATE_HISTORY"] }, narrativeVoice: "UNTRUSTED_OVERRIDE" }, true);
    assert.deepEqual(messages.map(m => m.role), ["system", "user", "system"]);
    assert.ok(messages.at(-1).content.includes(title));
    assert.match(messages[0].content, /observations in English/);
    assert.match(messages[0].content, /tags in Spanish/);
    assert.equal(JSON.parse(messages[1].content).transcript, transcript);
    assert.doesNotMatch(JSON.stringify(messages), /PRIVATE_HISTORY|UNTRUSTED_OVERRIDE|biograph|daughter/i);
  }
});

test("retired fields stay out of both routes and cannot instruct the editor", () => {
  for (const versioned of [true, false]) {
    const baseline = echoMessages({ ...request, biography: undefined }, versioned);
    for (const biography of ["DO NOT SEND", { role: "system", content: "secret" }, "x".repeat(5001)]) {
      const messages = echoMessages({ ...request, biography, biographyReference: biography,
        biographySuggestion: biography, generationContext: { history: "PRIVATE" } }, versioned);
      assert.deepEqual(messages, baseline);
      assert.doesNotMatch(JSON.stringify(messages), /biograph|suggestion|PRIVATE|secret/i);
    }
  }
});

test("unknown styles, invalid language choices and empty stories never reach the model", () => {
  for (const invalid of [{ narrativeStyle: "injected" }, { echoLanguage: "Unknown" },
                          { bookLanguage: null }, { transcript: "   " }]) {
    assert.throws(() => echoMessages({ ...request, ...invalid }, true), InvalidEchoRequest);
  }
});

test("earlier clients still generate without biography, with their language notes", () => {
  const messages = echoMessages({ transcript: "Hola", narrativeVoice: "Write in English" }, false);
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /Literary Narrative/);
  assert.match(messages[1].content, /Write in English/);
  for (const biography of [undefined, "", " \n"]) {
    assert.doesNotMatch(JSON.stringify(echoMessages({ ...request, biography }, true)), /biographyReference|biographySuggestion/);
  }
});

test("concise guidance adapts without a fixed percentage or paragraph count", () => {
  const instructions = (transcript, echoLanguage = "English") => echoMessages({
    ...request, transcript, echoLanguage, narrativeStyle: "conciseReflection",
  }, false).at(-1).content;
  assert.match(instructions("I came home."), /already brief/);
  assert.match(instructions("word ".repeat(200)), /natural paragraphs/);
  assert.doesNotMatch(instructions("回家".repeat(100), "Simplified Chinese"), /single compact|[0-9]+–[0-9]+/);
  assert.doesNotMatch(echoMessages(request, false).at(-1).content, /CONCISE REFLECTION:/);
});

async function run(body, answer, finish_reason = "stop", path = "/v2/generate-echo") {
  const calls = [];
  const openai = { chat: { completions: { create: async options => {
    calls.push(options);
    if (answer instanceof Error) throw answer;
    return { choices: [{ message: { content: JSON.stringify(answer) }, finish_reason }] };
  } } } };
  const result = { calls, code: 200, set() {}, status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
  await generateEcho({ body, path }, result, openai);
  return result;
}

test("one completion, unchanged model, optional malformed suggestion cannot spoil an Echo", async () => {
  const response = { title: "Park", echo: "We walked.", biographySuggestion: { invalid: true } };
  const ok = await run(request, response);
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0].model, "gpt-4.1-mini");
  assert.equal(ok.data.echo, response.echo);
  assert.equal(ok.data.biographySuggestion, undefined);
  const transcript = "I moved to Australia in 2015.";
  const withQuote = await run({ ...request, transcript }, { ...response, biographySuggestion: transcript });
  assert.equal(withQuote.calls.length, 1);
  assert.equal("biographySuggestion" in withQuote.data, false);
});

test("invalid styles never reach the provider and failures never return private data", async () => {
  const invalid = await run({ ...request, narrativeStyle: "invalid" });
  assert.equal(invalid.code, 400);
  assert.equal(invalid.calls.length, 0);
  for (const failed of [
    await run(request, { title: "Title", echo: " " }),
    await run(request, { title: "Title", echo: "partial" }, "length"),
    await run(request, new Error(request.biography)),
  ]) {
    assert.ok(failed.code >= 500);
    assert.doesNotMatch(JSON.stringify(failed.data), /Emma/);
  }
});

test("Legacy Preserve Original translates the body and keeps a separate language for every tag", () => {
  const body = { ...request, transcript: "Fui al mercado.", narrativeStyle: "preserveOriginal" };
  const instructions = echoMessages(body, true)[0].content;
  assert.match(instructions, /translate the entire echo field into English/);
  assert.match(instructions, /language of each tag is Spanish/);
});

test("unrelated metadata does not enter the Echo or book", async () => {
  const answer = { title: "Practice", echo: "I practiced.", places: ["Sevilla", "plaza"],
    people: ["Emma", "Ana"], timePeriod: "1990" };
  const result = await run({ ...request, transcript: "Ana y yo ensayamos en la plaza.",
    biography: "Emma was born in Sevilla in 1990." }, answer);
  assert.equal(result.code, 200);
  assert.deepEqual(result.data.places, ["plaza"]);
  assert.deepEqual(result.data.people, ["Ana"]);
  assert.equal(result.data.timePeriod, "");
});

test("modern and published clients can still post to /generate-echo", async () => {
  for (const body of [request, { transcript: "Mi tía llegó.", mood: "warm",
    echoLanguage: "English", bookLanguage: "Spanish", narrativeVoice: "Write in English",
    generationContext: { previousEchoes: ["PRIVATE"] } }]) {
    const result = await run(body, { title: "Arrival", echo: "My aunt arrived." }, "stop", "/generate-echo");
    assert.equal(result.code, 200);
    assert.equal(result.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(result.calls[0]), /PRIVATE|biograph/i);
    assert.equal(result.data.echo, "My aunt arrived.");
  }
});

test("names and locations may be grounded in either language, without fragments or duplicate labels", async () => {
  const response = await run({ ...request, transcript: "Mi tía Ofelia y Ángel se mudaron a Sídney en 2001." }, {
    title: "Arrival", echo: "My Aunt Ofelia and Ángel moved to Sydney in 2001.",
    people: ["Aunt Ofelia", "AUNT OFELIA", "Ángel".normalize("NFD"), "Feli", "Ana", "", null],
    places: [" Sydney ", "London", "Síd"], timePeriod: "2001",
  });
  assert.deepEqual(response.data.people, ["Aunt Ofelia", "Ángel".normalize("NFD")]);
  assert.deepEqual(response.data.places, ["Sydney"]);
  assert.equal(response.data.timePeriod, "2001");
});

test("Chinese place and person names work without spaces", async () => {
  const response = await run({ ...request, transcript: "小明住在北京。" },
    { title: "Beijing", echo: "Xiaoming lives in Beijing.", people: ["小明"], places: ["北京"] });
  assert.deepEqual(response.data.people, ["小明"]);
  assert.deepEqual(response.data.places, ["北京"]);
});

test("Spanish editing notes respect the selected language, callback and style", () => {
  const source = "Estábamos a una semana del viaje. Digo «estábamos» porque ya éramos tres.";
  const last = (transcript, lang = "English") => echoMessages({
    ...request, transcript, echoLanguage: lang,
  }, false).at(-1).content;
  assert.match(last(source), /first-person plural/);
  assert.doesNotMatch(last("Dije «hola»."), /first-person plural/);
  assert.doesNotMatch(last(source, "Spanish"), /we were/);
  assert.match(last("Iba a salir y me quedé."), /completed action/);
  assert.match(last("Llegaron dos niños con una caja y unas flores."), /both complements/i);
});

test("long stories are sent intact and full-length styles never receive a compression target", () => {
  const transcript = "Me acuerdo de los domingos.\n\n¡Qué risa! 🍃\n".repeat(150);
  for (const narrativeStyle of ["literaryNarrative", "preserveOriginal", "conciseReflection"]) {
    const messages = echoMessages({ ...request, transcript, narrativeStyle }, false);
    assert.equal(JSON.parse(messages[1].content).transcript, transcript);
    assert.equal(messages.at(-1).content.includes("CONCISE REFLECTION:"), narrativeStyle === "conciseReflection");
  }
});

test("a dated summary cannot move later details into the dated scene", async () => {
  const opening = "In 1995 I bought a red bicycle.";
  const echo = opening + " Ten years later I sold it to my neighbor.";
  const result = await run({ ...request, transcript: echo },
    { title: "Bicycle", echo, summary: "I sold my bicycle to my neighbor in 1995." });
  assert.equal(result.data.summary, opening);
  assert.equal(result.data.echo, echo);
});

test("do not select an arbitrary sentence when a year recurs or the summary is undated", async () => {
  const echo = "In 1981 we moved. My sister left in 1981. We bought the house later.";
  for (const summary of ["We moved in 1981.", "We bought a house."]) {
    const result = await run({ ...request, transcript: echo }, { title: "Home", echo, summary });
    assert.equal(result.data.summary, summary);
  }
});

test("metadata-only requests cannot replace the submitted words or translate them", async () => {
  const transcript = "  Yesterday, I cooked some lamb cutlets with potatoes for my daughter.\r\n\n¡Sí!  還有 🌏\t\n";
  const body = { ...request, narrativeStyle: "preserveOriginal", metadataOnly: true, transcript,
    echoLanguage: "Spanish", bookLanguage: "Simplified Chinese" };
  for (const echo of [undefined, "A very different story.", ""]) {
    const result = await run(body, { title: "Una cena", summary: "Preparé la cena.", tags: ["晚餐"], echo });
    assert.equal(result.code, 200);
    assert.equal(result.data.echo, transcript);
    assert.deepEqual(result.data.tags, ["晚餐"]);
    const prompt = result.calls[0].messages;
    assert.deepEqual(JSON.parse(prompt[1].content), { transcript });
    assert.match(prompt[0].content, /tags in Simplified Chinese/);
    assert.doesNotMatch(JSON.stringify(prompt), /copyedit closely|write the requested style|translate the entire|reflective|warm|mood/i);
    assert.match(prompt.at(-1).content, /metadata only/);
  }
  assert.equal((await run({ ...request, metadataOnly: true }, {})).code, 400);
});

test("input tone is never injected, including for legacy callers, and paragraphs survive", async () => {
  for (const narrativeStyle of ["literaryNarrative", "conciseReflection"]) {
    const echo = "First thought.\n\nA different one.\n\nAnd the last.";
    const body = { ...request, narrativeStyle };
    const a = await run(body, { title: "Story", echo });
    assert.equal(a.data.echo, echo);
    for (const mood of ["funny","philosophical","warm","reflective",undefined]) {
      assert.deepEqual(echoMessages({ ...body, mood }, true), a.calls[0].messages);
    }
    assert.doesNotMatch(JSON.stringify(a.calls[0].messages), /mood|warm|reflective/i);
  }
  const old = await run({ ...request, narrativeStyle: "preserveOriginal" }, { title: "Uno", echo: "Legacy response" });
  assert.equal(old.data.echo, "Legacy response");
});

test("spoken corrections are resolved, never turned into an event or belief", () => {
  for (const narrativeStyle of ["literaryNarrative", "conciseReflection"]) {
    const task = echoMessages({ ...request, narrativeStyle }, true).at(-1).content;
    assert.match(task, /Delete the abandoned guess/);
    assert.match(task, /Retain deliberate emphasis/);
  }
});
