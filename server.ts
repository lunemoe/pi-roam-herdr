// Owner-only HTTP routes. Herdr exposes all terminals on this machine, across Pi Roam sessions.
import {
	type Ctx,
	contribute,
	defineFacet,
	type JsonObject,
	type PiRoamPrincipal,
	type Principal,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, Http, type HttpResponse, OwnerAccess } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { HERDR_SWITCHES, HerdrToolsKind } from "./contract.ts";
import { errorText, herdr, herdrSnapshot } from "./herdr-cli.ts";
import { PANE_ID, sendPaneInput, validAgent, validInput, WORKSPACE_ID } from "./pane-input.ts";
import { FOCUS_PATH, INPUT_PATH, PANE_PATH, STATE_PATH } from "./paths.ts";
import { herdrPlugin } from "./plugin.ts";

/** The Herdr tools' switches, a value per thing (`switchesValue`). */
const HerdrSwitches = herdrPlugin.thingValue(HerdrToolsKind, "switches", switchesValue(HERDR_SWITCHES));

async function owner(ctx: Ctx<Principal>) {
	if (ctx.principal?.kind !== "person") return false;
	return (await ctx.get(OwnerAccess, { callerKey: callerKey(ctx.principal as PiRoamPrincipal) })).owner.value;
}

function json(value: Record<string, unknown>): HttpResponse {
	return { kind: "json", value: value as JsonObject };
}

export default defineFacet((host) => {
	serveToolSwitches(host, HerdrToolsKind, HERDR_SWITCHES, HerdrSwitches);
	contribute(host, herdrPlugin.id("routes"), (self) => {
		self.contribute(Http, {
			routes: {
				/** The live Herdr snapshot, or why it could not be read (Herdr not running, CLI not found). */
				[`GET ${STATE_PATH}`]: {
					handler: async (_request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						try {
							return json({ ok: true, snapshot: await herdrSnapshot(10_000) });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				/** A pane's screen text, read-only: `?pane=<pane id>&lines=<n>&source=visible|recent`. */
				[`GET ${PANE_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const pane = request.query.get("pane") ?? "";
						if (!PANE_ID.test(pane)) return { kind: "error", status: 400 };
						const source = request.query.get("source") === "visible" ? "visible" : "recent";
						const asked = Number(request.query.get("lines") ?? "120");
						const lines = Number.isSafeInteger(asked) ? Math.min(1000, Math.max(10, asked)) : 120;
						try {
							const args = ["pane", "read", pane, "--source", source];
							if (source !== "visible") args.push("--lines", String(lines));
							const text = await herdr(args, { timeoutMs: 10_000 });
							return json({ ok: true, text: typeof text === "string" ? text : "" });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				/** Type into a Herdr pane from the page: `{ pane, text?, keys? }` (text literal, keys Herdr key names). */
				[`POST ${INPUT_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						const body = await request.json(420_000);
						if (!validInput(body)) return { kind: "error", status: 400 };
						try {
							await sendPaneInput(body);
							return json({ ok: true });
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
				/** Focus a workspace or an agent in Herdr: `{ workspace }` or `{ agent }`. */
				[`POST ${FOCUS_PATH}`]: {
					handler: async (request, ctx) => {
						if (!(await owner(ctx))) return { kind: "error", status: 403 };
						let body: unknown;
						try {
							body = await request.json();
						} catch {
							return { kind: "error", status: 400 };
						}
						if (body === null || typeof body !== "object") return { kind: "error", status: 400 };
						const { workspace, agent } = body as { workspace?: unknown; agent?: unknown };
						try {
							if (typeof agent === "string" && validAgent(agent)) {
								await herdr(["agent", "focus", agent], { timeoutMs: 10_000 });
								return json({ ok: true, focused: { agent } });
							}
							if (typeof workspace === "string" && WORKSPACE_ID.test(workspace)) {
								await herdr(["workspace", "focus", workspace], { timeoutMs: 10_000 });
								return json({ ok: true, focused: { workspace } });
							}
							return { kind: "error", status: 400 };
						} catch (error) {
							return json({ ok: false, error: errorText(error) });
						}
					},
				},
			},
		});
	});
});
