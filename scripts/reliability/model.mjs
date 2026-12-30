// Scripted local OpenAI-compatible model endpoint for isolated reliability checks.
// It only drives codemode tool calls in test workers; it is NOT a hosted model and makes no network calls.

import { once } from "node:events";
import { createServer } from "node:http";

const MARKER = /PROBE:([a-zA-Z0-9_-]+)/;
const WAKE = /Herdr job (run-[a-zA-Z0-9]+)/;

function textOf(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((part) => (part && typeof part.text === "string" ? part.text : "")).join("");
}

export class ScriptedModel {
	#server;
	#resolvers = new Map();
	#wakeResolvers = new Map();
	plans = new Map();
	results = new Map();
	wakePlans = new Map();
	wakeResults = new Map();
	wakeEvents = [];
	requestCount = 0;
	trace = [];

	constructor() {
		this.#server = createServer((req, res) => {
			void this.#handle(req, res).catch((error) => {
				if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
				res.end(String(error));
			});
		});
	}

	async start() {
		this.#server.listen(0, "127.0.0.1");
		await once(this.#server, "listening");
		return `http://127.0.0.1:${this.#server.address().port}/v1`;
	}

	async stop() {
		this.#server.closeAllConnections();
		await new Promise((resolve) => this.#server.close(resolve));
	}

	plan(marker, steps) {
		this.plans.set(marker, Array.isArray(steps) ? steps : [steps]);
	}

	wakePlan(runId, steps) {
		this.wakePlans.set(runId, Array.isArray(steps) ? steps : [steps]);
	}

	waitWakeResult(runId, timeoutMs = 120000) {
		if (this.wakeResults.has(runId)) return Promise.resolve(this.wakeResults.get(runId));
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#wakeResolvers.delete(runId);
				reject(
					new Error(
						`scripted model: no wake result for ${runId}; events ${JSON.stringify(this.wakeEvents)} trace ${JSON.stringify(this.trace.slice(-8))}`,
					),
				);
			}, timeoutMs);
			this.#wakeResolvers.set(runId, (text) => {
				clearTimeout(timer);
				resolve(text);
			});
		});
	}

	#recordWakeResult(runId, text) {
		this.wakeResults.set(runId, text);
		const resolve = this.#wakeResolvers.get(runId);
		if (resolve) {
			this.#wakeResolvers.delete(runId);
			resolve(text);
		}
	}

	result(marker) {
		return this.results.get(marker);
	}

	waitResult(marker, timeoutMs = 120000) {
		if (this.results.has(marker)) return Promise.resolve(this.results.get(marker));
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#resolvers.delete(marker);
				reject(
					new Error(`scripted model: no tool result for ${marker}; trace ${JSON.stringify(this.trace.slice(-8))}`),
				);
			}, timeoutMs);
			this.#resolvers.set(marker, (text) => {
				clearTimeout(timer);
				resolve(text);
			});
		});
	}

	#recordResult(marker, text) {
		if (!marker) return;
		this.results.set(marker, text);
		const resolve = this.#resolvers.get(marker);
		if (resolve) {
			this.#resolvers.delete(marker);
			resolve(text);
		}
	}

	async #handle(req, res) {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const bodyText = Buffer.concat(chunks).toString("utf8");
		if (req.url?.endsWith("/models")) {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ object: "list", data: [{ id: "scripted", object: "model" }] }));
			return;
		}
		if (!req.url?.includes("/chat/completions")) {
			res.writeHead(404);
			res.end();
			return;
		}
		let body = {};
		try {
			body = JSON.parse(bodyText);
		} catch {
			res.writeHead(400);
			res.end();
			return;
		}
		this.requestCount += 1;
		const messages = Array.isArray(body.messages) ? body.messages : [];
		let userIndex = -1;
		let marker = null;
		let wakeRunId = null;
		for (let i = messages.length - 1; i >= 0; i -= 1) {
			if (messages[i]?.role !== "user") continue;
			userIndex = i;
			const said = textOf(messages[i].content);
			marker = MARKER.exec(said)?.[1] ?? null;
			if (!marker) wakeRunId = WAKE.exec(said)?.[1] ?? null;
			break;
		}
		const after = userIndex === -1 ? [] : messages.slice(userIndex + 1);
		const toolMessage = after.filter((message) => message?.role === "tool").at(-1);
		const toolTurns = after.filter(
			(message) =>
				message?.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length > 0,
		).length;
		if (toolMessage && marker) this.#recordResult(marker, textOf(toolMessage.content));
		if (wakeRunId) {
			if (toolTurns === 0) this.wakeEvents.push({ request: this.requestCount, runId: wakeRunId, at: Date.now() });
			else if (toolMessage) this.#recordWakeResult(wakeRunId, textOf(toolMessage.content));
		}
		const plan = marker ? this.plans.get(marker) : wakeRunId ? this.wakePlans.get(wakeRunId) : undefined;
		this.trace.push({
			request: this.requestCount,
			marker,
			wakeRunId,
			toolTurns,
			planned: plan?.length ?? 0,
		});
		if (this.trace.length > 200) this.trace.shift();
		res.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive",
		});
		const id = `chatcmpl-${this.requestCount}`;
		const model = typeof body.model === "string" ? body.model : "scripted";
		const created = Math.floor(Date.now() / 1000);
		const send = (delta, finish = null, extra = {}) => {
			res.write(
				`data: ${JSON.stringify({
					id,
					object: "chat.completion.chunk",
					created,
					model,
					choices: [{ index: 0, delta, finish_reason: finish }],
					...extra,
				})}\n\n`,
			);
		};
		if (plan && toolTurns < plan.length) {
			const code = plan[toolTurns];
			const args = JSON.stringify({ code });
			send({
				role: "assistant",
				content: null,
				tool_calls: [
					{
						index: 0,
						id: `call_${this.requestCount}`,
						type: "function",
						function: { name: "codemode", arguments: args },
					},
				],
			});
			send({}, "tool_calls", { usage: { prompt_tokens: 8, completion_tokens: 8, total_tokens: 16 } });
		} else {
			const final = marker ? `done:${marker}` : wakeRunId ? `wake-done:${wakeRunId}` : "done:none";
			send({ role: "assistant", content: final });
			send({}, "stop", { usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 } });
		}
		res.write("data: [DONE]\n\n");
		res.end();
	}
}

/** The JSON value a successful codemode tool returned, or the raw text. */
export function parseToolOutput(raw) {
	if (typeof raw !== "string") return raw;
	const marker = "\nOutput:\n";
	const index = raw.indexOf(marker);
	if (index === -1) return raw;
	const text = raw.slice(index + marker.length).trim();
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}
