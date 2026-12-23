// GitHub Copilot's decision models, served through the same sign-in and
// token as the chat models. magpie posts each question as POST
// {baseURL}/systemone with the body {"model", "questions", "state"} (the
// OpenRouter Decisions schema); a model marked `decides` is offered as a
// routing group's classifier and kept from agents. The Copilot API serves
// each decision model on its own endpoint and wire:
//
//   microsoft-decision-1-1   POST /v1/systemone   the same System One schema, passed through
//   gpt-6-luna-decisions     POST /v1/decisions   OpenAI's native Decisions API, translated both ways
//
// A model sent to the other endpoint answers 400 "no model endpoints
// available given user constraints" (checked 2026-12-22).
//
// The System One ↔ OpenAI translation is adapted from this repository's
// openai-decisions package (packages/openai-decisions/adapter.mjs, MIT).

import { HEADERS } from "./endpoints.mjs";

const MAX_QUESTIONS = 32; // GitHub's decisions.ask limit, which its proxy enforces
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export const DECISION_MODEL_IDS = ["microsoft-decision-1-1", "gpt-6-luna-decisions"];

/** Fresh entries for the config hook, so the host may write on them. `decides` keeps magpie from offering them to agents. */
export function decisionModels() {
  return {
    "microsoft-decision-1-1": { name: "Microsoft Decision 1.1 (Copilot)", decides: true },
    "gpt-6-luna-decisions": { name: "GPT-6 Luna Decisions (Copilot)", decides: true },
  };
}

/** The endpoint and wire a model speaks; null for one Copilot has no decision endpoint for. */
export function decisionRoute(model) {
  const id = typeof model === "string" ? model.trim() : "";
  if (/^microsoft-decision/.test(id)) return { model: id, path: "/systemone", wire: "systemone" };
  if (/^gpt-6-luna/.test(id)) return { model: id, path: "/decisions", wire: "openai" };
  return null;
}

/** Whether a request is magpie posting a decision (POST {baseURL}/systemone). */
export function isDecisionCall(input) {
  try {
    return new URL(typeof input === "string" ? input : input.url).pathname.endsWith("/systemone");
  } catch {
    return false;
  }
}

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function fields(value, allowed, name) {
  requireValue(record(value), `${name} must be an object`);
  requireValue(Object.keys(value).every((key) => allowed.includes(key)), `${name} contains an unsupported field`);
}

function description(value) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function questionInstructions(question) {
  const supplied = question.instructions == null ? "" : description(question.instructions);
  const instructions = supplied.trim() ? supplied : "Answer this question using the supplied input and criteria.";
  if (question.type === "noul" && record(question.criteria)) {
    return JSON.stringify({ instructions, criteria: question.criteria });
  }
  return instructions;
}

function choiceEntries(question) {
  if (question.choices !== undefined) {
    requireValue(question.criteria === undefined, "choice accepts criteria or choices, not both");
    requireValue(Array.isArray(question.choices) && question.choices.every((value) => typeof value === "string"), "choices must be strings");
    requireValue(new Set(question.choices).size === question.choices.length, "choices must be unique");
    return question.choices.map((value) => [value, null]);
  }
  requireValue(record(question.criteria), "choice requires a criteria object");
  return Object.entries(question.criteria);
}

/** A System One request body, as magpie posts it, as OpenAI's Decisions request for `model`. */
export function toOpenAIRequest(body, model) {
  requireValue(record(body), "request must be an object");
  requireValue(Object.hasOwn(body, "state") && body.state !== null, "state is required");
  requireValue(record(body.questions), "questions must be an object");
  const entries = Object.entries(body.questions);
  requireValue(entries.length > 0 && entries.length <= MAX_QUESTIONS, `Expected 1–${MAX_QUESTIONS} questions`);
  const questions = entries.map(([name, question]) => {
    requireValue(name.length > 0, "Question IDs must not be empty");
    fields(question, ["type", "instructions", "criteria", "choices"], "question");
    requireValue(question.instructions == null || typeof question.instructions === "string" || typeof question.instructions === "object", "instructions must be text or structured JSON");
    const common = { name, type: question.type, instructions: questionInstructions(question) };
    switch (question.type) {
      case "choice": {
        const criteria = choiceEntries(question);
        requireValue(criteria.length >= 2 && criteria.length <= 255, "choice requires 2–255 options");
        requireValue(criteria.every(([key]) => key.length > 0), "Choice names must not be empty");
        return { ...common, choices: criteria.map(([value, text]) => ({ value, ...(text != null ? { description: description(text) } : {}) })) };
      }
      case "score":
        requireValue(question.choices === undefined, "score does not accept choices");
        requireValue(Array.isArray(question.criteria) && question.criteria.length >= 2 && question.criteria.length <= 10, "score requires 2–10 ordered criteria");
        return { ...common, levels: question.criteria.map((value, index) => ({ label: String(index), ...(value != null ? { description: description(value) } : {}) })) };
      case "noul":
        requireValue(question.choices === undefined, "noul does not accept choices");
        requireValue(question.criteria == null || record(question.criteria) && Object.keys(question.criteria).every((key) => key === "true" || key === "false"), "noul criteria accept true and false only");
        return { ...common, type: "predicate" };
      default:
        throw new Error("Unsupported question type; use choice, score or noul");
    }
  });
  // Unknown top-level fields (ones magpie may add) are left out, not refused.
  const input = typeof body.state === "string"
    ? body.state
    : typeof body.state === "object"
      ? [{ role: "user", content: [{ type: "input_json", data: body.state }] }]
      : JSON.stringify(body.state);
  return { model, input, questions };
}

function probability(value) {
  requireValue(typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1, "Invalid upstream probability or confidence");
  return value;
}

function distribution(values, expected, score) {
  requireValue(Array.isArray(values) && values.length === expected.length, "Incomplete upstream probability distribution");
  const seen = new Set();
  const result = values.map((item) => {
    requireValue(record(item), "Invalid upstream probability entry");
    requireValue(score ? Number.isInteger(item.value) : typeof item.value === "string", "Invalid upstream probability value");
    const key = String(item.value);
    requireValue(expected.includes(key) && !seen.has(key), "Unexpected or duplicate upstream probability value");
    seen.add(key);
    return [key, probability(item.probability)];
  });
  requireValue(Math.abs(result.reduce((sum, [, value]) => sum + value, 0) - 1) <= 0.02, "Upstream probabilities do not sum to one");
  return Object.fromEntries(result);
}

/**
 * OpenAI's answers to `request` (as toOpenAIRequest built it), as the System
 * One answers magpie expects: an object keyed by question name, in request
 * order. A refused question is left out rather than answered.
 */
export function fromOpenAIResponse(upstream, request) {
  requireValue(record(upstream) && typeof upstream.model === "string", "Invalid upstream decision response");
  requireValue(Array.isArray(upstream.answers) && upstream.answers.length === request.questions.length, "Incomplete upstream answers");
  const byName = new Map(request.questions.map((question) => [question.name, question]));
  const answers = new Map();
  const seen = new Set();
  for (const answer of upstream.answers) {
    requireValue(record(answer) && byName.has(answer.name) && !seen.has(answer.name), "Unexpected or duplicate upstream answer");
    seen.add(answer.name);
    if (answer.type === "refusal") continue;
    const question = byName.get(answer.name);
    requireValue(answer.type === question.type, "Wrong upstream answer type");
    let result;
    if (answer.type === "predicate") {
      result = { type: "noul", noul: probability(answer.probability) };
    } else if (answer.type === "choice") {
      const keys = question.choices.map((choice) => choice.value);
      requireValue(keys.includes(answer.choice), "Upstream chose an unknown option");
      result = { type: "choice", choice: answer.choice, probabilities: distribution(answer.probabilities, keys, false), confidence: probability(answer.confidence) };
    } else {
      requireValue(typeof answer.score === "number" && Number.isFinite(answer.score) && answer.score >= 0 && answer.score <= question.levels.length - 1, "Invalid upstream score");
      result = {
        type: "score", score: answer.score,
        legend: Object.fromEntries(question.levels.map((level, index) => [String(index), level.description ?? level.label])),
        probabilities: distribution(answer.probabilities, question.levels.map((_, index) => String(index)), true),
        confidence: probability(answer.confidence),
      };
    }
    answers.set(answer.name, result);
  }
  return { ...upstream, answers: Object.fromEntries(request.questions.filter(({ name }) => answers.has(name)).map(({ name }) => [name, answers.get(name)])) };
}

function refusal(status, message, headers) {
  const type = status === 400 ? "invalid_request_error"
    : status === 401 ? "authentication_error"
    : status === 404 ? "not_found_error"
    : status === 429 ? "rate_limit_error"
    : "api_error";
  return Response.json({ error: { type, message: `GitHub Copilot: ${message}` } }, { status, headers });
}

function keptHeaders(headers) {
  const kept = new Headers({ "content-type": headers.get("content-type") || "application/json" });
  for (const [key, value] of headers) {
    if (key === "retry-after" || key === "x-request-id" || key === "x-github-request-id" || key.startsWith("x-ratelimit-")) kept.set(key, value);
  }
  return kept;
}

async function upstreamError(upstream, headers, target) {
  const text = (await upstream.text()).trim().slice(0, 300);
  const where = `GitHub Copilot answered ${upstream.status} on /v1${target.path} for ${target.model}`;
  return refusal(upstream.status, text ? `${where}: ${text}` : where, headers);
}

/**
 * Answer magpie's POST {baseURL}/systemone with the account's Copilot token:
 * by the model named, passed through to /v1/systemone or translated to and
 * from /v1/decisions on the same host. Signed with the client headers alone,
 * as the decisions endpoints were checked with; the chat path's initiator
 * headers are not sent.
 *
 * A 401 is this short-lived token turned away, not the sign-in: `renew` gives
 * a new one and the question is asked once more. GitHub turning the sign-in
 * itself away is the token exchange's 401, which `renew` throws. A second 401
 * is the endpoint's own answer and is passed on, so an experimental endpoint
 * can't sign out an account whose chat models work.
 */
export async function decisionFetch({ input, init, access, renew }) {
  const request = new Request(input, init);
  if (request.method !== "POST") return refusal(405, "Only POST /v1/systemone is supported");
  let body;
  try {
    body = await request.json();
  } catch (error) {
    if (request.signal.aborted) throw error;
    return refusal(400, "Invalid JSON request");
  }
  // magpie names the model without the provider prefix; the prefixed form is taken too.
  const named = typeof body?.model === "string" ? body.model.trim().replace(/^github-copilot\//, "") : "";
  const target = decisionRoute(named);
  if (!target) {
    return refusal(400, `Unknown decision model ${JSON.stringify(body?.model ?? null)}; this provider serves ${DECISION_MODEL_IDS.join(", ")}`);
  }
  let payload = { ...body, model: target.model };
  if (target.wire === "openai") {
    try {
      payload = toOpenAIRequest(body, target.model);
    } catch (error) {
      if (request.signal.aborted) throw error;
      return refusal(400, error.message);
    }
  }
  // the request's own host, as magpie posted it; the endpoint is GitHub's,
  // under /v1 (the loader's base has no /v1, as the chat endpoints sit at the root)
  const url = new URL(request.url);
  url.pathname = `/v1${target.path}`;
  const ask = (token) => fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", Authorization: `Bearer ${token}`, ...HEADERS },
    body: JSON.stringify(payload), signal: request.signal, redirect: "error",
  });
  let upstream;
  try {
    upstream = await ask(access);
  } catch (error) {
    if (request.signal.aborted) throw error;
    return refusal(502, `Could not reach GitHub Copilot on /v1${target.path}`);
  }
  if (upstream.status === 401 && renew) {
    await upstream.body?.cancel();
    const renewed = await renew(access);
    try {
      upstream = await ask(renewed);
    } catch (error) {
      if (request.signal.aborted) throw error;
      return refusal(502, `Could not reach GitHub Copilot on /v1${target.path}`);
    }
  }
  const kept = keptHeaders(upstream.headers);
  if (!upstream.ok) return upstreamError(upstream, kept, target);
  let data;
  try {
    data = await upstream.json();
  } catch (error) {
    if (request.signal.aborted) throw error;
    return refusal(502, `GitHub Copilot answered /v1${target.path} with something that is not JSON`, kept);
  }
  if (target.wire === "openai") {
    try {
      data = fromOpenAIResponse(data, payload);
    } catch (error) {
      return refusal(502, `GitHub Copilot returned an invalid or incomplete decision answer: ${error.message}`, kept);
    }
  }
  return Response.json(data, { status: upstream.status, headers: kept });
}
