// The Herdr pane in a real browser page on a real Pi, against a fake Herdr CLI: a component test, because it drives the
// real component and its server routes as a person does, without opening a session or a real Herdr. It proves selection
// by pane ID, sending a line with and without Enter in one request, a quick key button, and ordered direct keyboard
// input, checking both what the page posts and what the server asks Herdr to do.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PAGE_SIGN_IN_STORAGE, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PreferenceViews } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	ComposerParts,
	OpenConversationProvider,
	SessionParts,
	SessionSideProvider,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useState } from "react";
import { HerdrPane } from "../contract.web.ts";
import { INPUT_PATH, STATE_PATH } from "../paths.ts";
import { useHerdrFiles } from "../pi-files.tsx";
import { HerdrAppearance, HerdrPins } from "../settings.ts";
import { AppearancePicker } from "../settings-view.tsx";
import {
	addPane,
	autoStartSetting,
	clearLocalRun,
	eventSubscriptions,
	finishLocalRun,
	herdrCalls,
	ownerToken,
	patchHerdrSnapshot,
	recordFailure,
	recordRecheckRuns,
	recordUncollected,
	removePane,
	sendHerdrEvent,
	setAutoStart,
	setHerdrFailure,
	setHerdrOffline,
	setPaneTokens,
	setupHerdr,
	startEventSocket,
	startLocalRun,
	stopEventSocket,
} from "./herdr-page.node.ts";

type Posted = {
	readonly pane: string;
	readonly terminal?: string;
	readonly text?: string;
	readonly keys?: readonly string[];
};

const SCREENS: Readonly<Record<string, string>> = { "w1:p1": "one\n", "w1:p2": "npm test" };
const WAIT = { timeout: 5000 };

/** Draws the plugin's own side entry, as a session's side area hosts it. */
function HerdrPaneHost({
	session,
	draftEnabled = true,
}: {
	readonly session: SessionId;
	readonly draftEnabled?: boolean;
}) {
	const [piece, setPiece] = useState<readonly string[]>([]);
	const parts = useRegistry(SessionParts);
	const [draft, add] = useState("");
	const [opener, opened] = useState("");
	const [target, setTarget] = useState<string>();
	const composer = useRegistry(ComposerParts)?.get("pi-roam-herdr.composer")?.value;
	const Footer = composer?.slot === "footer" ? composer.component : undefined;
	const entry = parts?.find((part) => part.slot === "side" && part.part === HerdrPane.part);
	if (entry === undefined || entry.slot !== "side") return null;
	const Component = entry.component;
	return (
		<SessionSideProvider
			value={{
				area: "testing",
				open: (entry: string | { part: string }, value?: unknown) => {
					opened(typeof entry === "string" ? entry : entry.part);
					setTarget(typeof value === "string" ? value : undefined);
				},
			}}
		>
			<OpenConversationProvider value={opened}>
				<div
					style={{ position: "absolute", left: "-500px" }}
					data-opener={opener}
					data-opener-target={target}
					data-draft={draft}
				>
					{draftEnabled && Footer && (
						<Footer
							where={{ workspace: session, session, conversation: ROOT_MAIN }}
							insert={(value) => add(String(value))}
							focus={() => {}}
						/>
					)}
				</div>
				<div
					data-placement={entry.placement}
					data-herdr-host=""
					style={{ display: "flex", width: "100vw", height: "100vh", flexDirection: "column" }}
				>
					<Component session={session} conversation={ROOT_MAIN} piece={piece} onPiece={setPiece} />
				</div>
			</OpenConversationProvider>
		</SessionSideProvider>
	);
}

type Page = Awaited<ReturnType<typeof componentPage>>;

/** Opens the owner's page and creates its real session, before pointing the plugin at the fake Herdr. */
async function preparedPage({ unrelatedBlocked = false } = {}) {
	const page = await componentPage({ as: "owner" });
	sessionStorage.setItem(PAGE_SIGN_IN_STORAGE, await ownerToken(page.person));
	const workspace = await page.things.makeWorkspace({
		kind: SessionWorkspace.name,
		workspace: page.pi,
		name: "Herdr page session",
		input: { model: null, location: null },
		by: { kind: "person", person: page.person },
	});
	const session = sessionOf(workspace);
	await setupHerdr(session);
	if (unrelatedBlocked) {
		await addPane({
			pane_id: "w2:p2",
			terminal_id: "term_06",
			workspace_id: "w2",
			tab_id: "w2:t1",
			title: "Unrelated reviewer",
			agent: "codex",
			agent_status: "blocked",
			cwd: "/work/unrelated",
		});
	}
	return { page, session };
}

/** Opens the page with the fake Herdr ready and the page's input requests recorded. */
async function herdrPage() {
	const { page, session } = await preparedPage();
	const posts: Posted[] = [];

	const originalFetch = window.fetch.bind(window);
	window.fetch = async (input, init) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
		const method = init?.method ?? (input instanceof Request ? input.method : "GET");
		if (method === "POST" && url.includes(INPUT_PATH) && typeof init?.body === "string") {
			posts.push(JSON.parse(init.body) as Posted);
		}
		return originalFetch(input, init);
	};
	page.render(<HerdrPaneHost session={session} />);
	await waitFor(
		() => assert.ok(document.querySelector("pre")?.textContent?.includes("npm test"), "the snapshot is drawn"),
		WAIT,
	);
	return { page, posts, session };
}

/** Clicks the pane's button by its pane ID and waits for its terminal to show its screen. */
async function selectPane(page: Page, paneId: string) {
	await page.user.click(await page.screen.findByRole("button", { name: new RegExp(paneId) }));
	await waitFor(() => assert.ok(document.querySelector("pre")?.textContent?.includes(SCREENS[paneId])), WAIT);
}

/** One token of what reached Herdr, or what the page posted. */
type Token = { readonly text: string } | { readonly key: string };

/** Merges adjacent text tokens, so batching or splitting typed characters reads the same. */
function coalesce(tokens: readonly Token[]): Token[] {
	const out: Token[] = [];
	for (const token of tokens) {
		if ("text" in token) {
			if (token.text === "") continue;
			const last = out.at(-1);
			if (last !== undefined && "text" in last) out[out.length - 1] = { text: last.text + token.text };
			else out.push(token);
		} else {
			out.push(token);
		}
	}
	return out;
}

/** The tokens a list of page input requests sends to `pane`, in order. */
function postedTokens(posts: readonly Posted[], pane: string): Token[] {
	const tokens: Token[] = [];
	for (const post of posts) {
		if (post.pane !== pane) continue;
		if (post.text !== undefined) tokens.push({ text: post.text });
		for (const key of post.keys ?? []) tokens.push({ key });
	}
	return coalesce(tokens);
}

/** The tokens the fake Herdr CLI received for `pane`, in order. */
function herdrTokens(calls: readonly string[][], pane: string): Token[] {
	const tokens: Token[] = [];
	for (const args of calls) {
		if (args[0] !== "pane" || args[2] !== pane) continue;
		if (args[1] === "run") {
			tokens.push({ text: args.slice(3).join(" ") });
			tokens.push({ key: "enter" });
		} else if (args[1] === "send-text") {
			tokens.push({ text: args.slice(3).join(" ") });
		} else if (args[1] === "send-keys") {
			for (const key of args.slice(3)) tokens.push({ key });
		}
	}
	return coalesce(tokens);
}

describe("the Herdr pane", () => {
	it("selects a pane by its ID and reads that pane", async () => {
		const { page } = await herdrPage();
		assert.equal(document.querySelector("code")?.textContent, "w1:p2", "prefers this session over Herdr focus");
		await selectPane(page, "w1:p2");
		assert.equal(document.querySelector("code")?.textContent, "w1:p2");
		assert.equal(page.screen.getByRole("button", { name: /w1:p2/ }).getAttribute("aria-current"), "true");
		await waitFor(
			async () =>
				assert.ok(
					(await herdrCalls()).some((args) => args[0] === "pane" && args[1] === "read" && args[2] === "w1:p2"),
					"reads the picked pane",
				),
			WAIT,
		);
		await page.user.click(page.screen.getByRole("button", { name: /w1:p1/ }));
		await waitFor(() => assert.equal(document.querySelector("pre")?.textContent, "one\n"), WAIT);
		assert.equal(document.querySelector("code")?.textContent, "w1:p1");
		await waitFor(
			async () =>
				assert.ok(
					(await herdrCalls()).some((args) => args[0] === "pane" && args[1] === "read" && args[2] === "w1:p1"),
					"reads the other pane after picking it",
				),
			WAIT,
		);
	});

	it("types directly into the screen, sends keys, and copies the screen without a second composer", async () => {
		const { page, posts } = await herdrPage();
		await selectPane(page, "w1:p2");
		assert.equal(document.querySelector('textarea[aria-label="Type a command or message"]'), null);
		assert.equal(page.screen.queryByRole("button", { name: "Send" }), null);
		await page.user.click(document.querySelector("pre")!);
		await page.user.keyboard("echo hi{Enter}");
		await waitFor(
			() => assert.deepEqual(postedTokens(posts, "w1:p2"), [{ text: "echo hi" }, { key: "enter" }]),
			WAIT,
		);
		assert.ok(posts.every((post) => post.terminal === "term_02"));
		assert.equal(page.screen.getByRole("button", { name: "Copy output" }).hasAttribute("disabled"), false);
	});
	it("sends a quick key button as one key to the picked pane", async () => {
		const { page, posts } = await herdrPage();
		await selectPane(page, "w1:p2");
		await page.user.click(page.screen.getByRole("button", { name: "Extra keys" }));
		await page.user.click(page.screen.getByRole("button", { name: "Esc" }));
		await waitFor(() => assert.equal(posts.length, 1), WAIT);
		assert.deepEqual(posts[0], { pane: "w1:p2", terminal: "term_02", keys: ["esc"] });
		await waitFor(async () => assert.deepEqual(herdrTokens(await herdrCalls(), "w1:p2"), [{ key: "esc" }]), WAIT);
	});

	it("sends direct keyboard input to the picked pane in the order it was typed", async () => {
		const { page, posts } = await herdrPage();
		await selectPane(page, "w1:p2");
		const terminal = document.querySelector("pre")!;
		await page.user.click(terminal);
		await page.user.keyboard("ab{Enter}cd");
		const expected = [{ text: "ab" }, { key: "enter" }, { text: "cd" }];
		await waitFor(() => assert.deepEqual(postedTokens(posts, "w1:p2"), expected), WAIT);
		await waitFor(async () => assert.deepEqual(herdrTokens(await herdrCalls(), "w1:p2"), expected), WAIT);
		assert.ok(
			posts.every((post) => post.pane === "w1:p2"),
			"every request targets the picked pane",
		);
	});

	it("uses a compact switcher and filters by session without a second input surface", async () => {
		const { page } = await herdrPage();
		const host = document.querySelector<HTMLElement>("[data-herdr-host]")!;
		host.style.width = "356px";
		host.style.height = "420px";
		await waitFor(() => assert.equal(document.querySelector("nav"), null), WAIT);
		assert.ok(document.querySelector("pre")!.clientHeight > 240);
		assert.equal(document.querySelector('textarea[aria-label="Type a command or message"]'), null);
		const open = async () => page.user.click(page.screen.getByRole("button", { name: "Switch pane" }));
		await open();
		await page.user.click(page.screen.getByRole("button", { name: "This session" }));
		assert.equal(page.screen.queryByRole("button", { name: /w1:p1/ }), null);
		await page.user.click(page.screen.getByRole("button", { name: "All" }));
		await selectPane(page, "w1:p1");
		assert.equal(document.querySelector("code")?.textContent, "w1:p1");
	});
	it("receives a full observer frame and applies a delta, then opens history", async () => {
		const { page } = await herdrPage();
		await page.user.click(page.screen.getByRole("button", { name: "Needs input" }));
		await page.user.click(page.screen.getByRole("button", { name: /w1:p3/ }));
		await waitFor(
			() => assert.ok(document.querySelector("pre[data-stream=true]")?.textContent?.includes("Build\nFinished")),
			WAIT,
		);
		await page.user.click(page.screen.getByRole("button", { name: "History" }));
		await waitFor(() => assert.ok(document.querySelector("pre")?.textContent?.includes("ready")), WAIT);
		await page.user.click(page.screen.getByRole("button", { name: "Jump to latest" }));
		await waitFor(() => assert.ok(document.querySelector("pre")?.textContent?.includes("Finished")), WAIT);
	});
	it("finds matching output, reviews multiline paste before sending, and selects the newly created split", async () => {
		const { page, posts } = await herdrPage();
		const button = (name: string) => page.screen.getByRole("button", { name });
		await page.user.click(button("Find in output"));
		await page.user.keyboard("npm");
		assert.equal(document.querySelectorAll("[data-hit]").length, 2);
		await page.user.keyboard("{Enter}");
		assert.match(document.querySelector("[data-hit=current]")!.textContent ?? "", /npm test/);
		await page.user.keyboard("{Escape}");
		await page.user.click(document.querySelector("pre")!);
		const clipboardData = new DataTransfer();
		clipboardData.setData("text/plain", "echo a\necho b");
		document.activeElement?.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
		);
		const pastePreview = (await page.screen.findByRole("textbox", { name: "Text to paste" })) as HTMLTextAreaElement;
		assert.equal(pastePreview.value, "echo a\necho b");
		assert.equal(posts.length, 0, "multiline paste waits for confirmation");
		await page.user.click(button("Insert into terminal"));
		await waitFor(
			() => assert.deepEqual(posts, [{ pane: "w1:p2", terminal: "term_02", text: "echo a\necho b" }]),
			WAIT,
		);
		await page.user.click(button("Create in Herdr"));
		await page.user.click(button("Split right"));
		await waitFor(() => assert.equal(document.querySelector("pre")?.textContent, "fresh shell"), WAIT);
		assert.equal(document.querySelector("code")?.textContent, "w1:p4");
	});

	it("commits direct IME text once, supports mobile deletion and leaves a closed pane disconnected", async () => {
		const { page, posts } = await herdrPage();
		await page.user.click(document.querySelector("pre")!);
		const field = document.activeElement as HTMLTextAreaElement;
		assert.equal(field.getAttribute("aria-label"), "Direct input");
		field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
		field.value = "pin";
		field.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
		field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
		assert.equal(posts.length, 0);
		field.value = "拼";
		field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "拼" }));
		field.dispatchEvent(new InputEvent("input", { bubbles: true }));
		field.value = "";
		field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
		await waitFor(() => assert.deepEqual(postedTokens(posts, "w1:p2"), [{ text: "拼" }, { key: "backspace" }]), WAIT);
		await removePane("w1:p2");
		await page.user.click(page.screen.getByRole("button", { name: "More actions" }));
		await page.user.click(page.screen.getByRole("button", { name: "Refresh pane list" }));
		await waitFor(() => assert.ok(page.screen.queryByText("This pane is no longer available")), WAIT);
		assert.equal(document.querySelector("textarea"), null);
		assert.equal(posts.length, 2);
	});
	it("opens beside chat, previews a quote, and inserts only reviewed text into the same conversation", async () => {
		const { page, posts } = await herdrPage();
		assert.equal(document.querySelector("[data-herdr-host]")?.getAttribute("data-placement"), "beside");
		// The host keeps the composer footer off-screen; a direct click exercises the plugin, not pointer hit testing.
		page.screen.getByRole("button", { name: /^Open Herdr/ }).click();
		await waitFor(() =>
			assert.equal(document.querySelector("[data-opener]")?.getAttribute("data-opener"), HerdrPane.part),
		);
		const range = document.createRange();
		const text = Array.from(document.querySelectorAll("pre span span")).find((el) =>
			el.textContent?.includes("npm test"),
		)!;
		range.selectNodeContents(text);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(range);
		await page.user.click(await page.screen.findByRole("button", { name: "Quote selection" }));
		const preview = (await page.screen.findByRole("textbox", {
			name: "Text to add to the draft",
		})) as HTMLTextAreaElement;
		assert.match(preview.value, /Herdr · build \(w1:p2\)/);
		assert.match(preview.value, /```text\n\s*npm test\n```/);
		assert.equal(document.querySelector("[data-draft]")?.getAttribute("data-draft"), "");
		await page.user.clear(preview);
		await page.user.type(preview, "just this");
		assert.equal(document.querySelector("[data-draft]")?.getAttribute("data-draft"), "", "typing does not insert");
		assert.equal(posts.length, 0);
		const add = await page.screen.findByRole("button", { name: "Add to draft" });
		await waitFor(() => assert.equal(add.hasAttribute("disabled"), false), WAIT);
		await page.user.click(add);
		assert.equal(document.querySelector("[data-draft]")?.getAttribute("data-draft"), "just this");
		assert.equal(document.querySelector("[data-opener]")?.getAttribute("data-opener"), ROOT_MAIN);
		assert.equal(posts.length, 0);
	});
	it("keeps an edited quote out of the draft when no target composer can receive it", async () => {
		const { page, session } = await preparedPage();
		page.render(<HerdrPaneHost session={session} draftEnabled={false} />);
		await waitFor(
			() => assert.ok(document.querySelector("pre")?.textContent?.includes("npm test"), "the snapshot is drawn"),
			WAIT,
		);
		await page.user.click(await page.screen.findByRole("button", { name: "Quote in session" }));
		const preview = (await page.screen.findByRole("textbox", {
			name: "Text to add to the draft",
		})) as HTMLTextAreaElement;
		assert.match(preview.value, /npm test/);
		await page.user.clear(preview);
		await page.user.type(preview, "unsent review");
		await page.screen.findByRole("button", { name: "Open conversation" }, WAIT);
		assert.equal(preview.value, "unsent review", "the edited text stays in the review");
		assert.equal(page.screen.queryByRole("button", { name: "Add to draft" }), null);
		assert.ok(
			await page.screen.findByText("Open the selected conversation to add this to its draft.", undefined, WAIT),
		);
		assert.equal(document.querySelector("[data-draft]")?.getAttribute("data-draft"), "");
		await page.user.click(page.screen.getByRole("button", { name: "Open conversation" }));
		assert.equal(document.querySelector("[data-opener]")?.getAttribute("data-opener"), ROOT_MAIN);
		assert.equal(document.querySelector("[data-draft]")?.getAttribute("data-draft"), "");
	});
	it("returns from a blocked agent, pins the shell, and changes appearance in a narrow side pane", async () => {
		const { page, posts } = await herdrPage();
		const button = (name: string | RegExp) => page.screen.getByRole("button", { name });
		const host = document.querySelector<HTMLElement>("[data-herdr-host]")!;
		host.style.width = "390px";
		host.style.height = "620px";
		await waitFor(() => assert.equal(document.querySelector("nav"), null), WAIT);
		await page.user.click(button(/^Next waiting agent/));
		await waitFor(() => assert.equal(document.querySelector("code")?.textContent, "w1:p3"));
		await page.user.click(button("Previous pane"));
		await waitFor(() => assert.equal(document.querySelector("code")?.textContent, "w1:p2"));
		await page.user.click(button("More actions"));
		await page.user.click(button("Pin pane"));
		await page.user.click(button("More actions"));
		assert.ok(button("Unpin pane"));
		await page.user.click(button("Appearance"));
		await page.user.click(button("Dark"));
		assert.equal(getComputedStyle(document.querySelector("[data-herdr]")!).colorScheme, "dark");
		await page.user.click(button("Light"));
		assert.equal(getComputedStyle(document.querySelector("[data-herdr]")!).colorScheme, "light");
		await page.user.keyboard("{Escape}");
		await page.user.click(button(/^Next waiting agent/));
		await waitFor(() => assert.equal(document.querySelector("code")?.textContent, "w1:p3"));
		await page.user.click(button("Switch pane"));
		await page.user.click(button("Needs input"));
		await waitFor(() => assert.match(document.querySelector("nav")?.textContent ?? "", /Test runner/));
		await page.user.keyboard("{Escape}");
		await waitFor(() => assert.equal(document.querySelector("nav"), null));
		assert.equal(posts.length, 0);
	});
	it("renames the visible shell, cancels a close, then confirms it and leaves input disconnected", async () => {
		const { page } = await herdrPage();
		const button = (name: string) => page.screen.getByRole("button", { name });
		await page.user.click(button("More actions"));
		await page.user.click(button("Rename"));
		const name = page.screen.getByRole("textbox", { name: "New name" });
		await page.user.clear(name);
		await page.user.type(name, "checks");
		await page.user.click(button("Save"));
		await waitFor(() => assert.ok(button("Switch pane").textContent?.includes("checks")), WAIT);
		await page.user.click(button("More actions"));
		await page.user.click(button("Close pane"));
		assert.match(document.querySelector("[data-pop]")?.textContent ?? "", /named shell “build”/);
		await page.user.click(button("Cancel"));
		assert.equal(
			(await herdrCalls()).some((a) => a[1] === "close"),
			false,
		);
		await page.user.click(button("More actions"));
		await page.user.click(button("Close pane"));
		await page.user.click(button("Close and stop"));
		await waitFor(() => assert.ok(page.screen.queryByText("This pane is no longer available")), WAIT);
		assert.equal(document.querySelector("textarea"), null);
	});
	it("shares a newly created named shell with this session without sending a command", async () => {
		const { page, posts, session } = await herdrPage();
		const button = (name: string) => page.screen.getByRole("button", { name });
		await page.user.click(button("Create in Herdr"));
		await page.user.click(button("New session shell"));
		const field = page.screen.getByRole("textbox", { name: "Name (optional)" });
		await page.user.type(field, "lint");
		await page.user.click(button("Create"));
		await waitFor(() => assert.equal(document.querySelector("code")?.textContent, "w3:p1"), WAIT);
		assert.ok(button("Switch pane").textContent?.includes("lint"));
		assert.equal(posts.length, 0);
		assert.ok(
			(await herdrCalls()).some(
				(args) => args.includes(`pi_roam_session=${session}`) && args.includes("pi_roam_shell=lint"),
			),
		);
	});
	it("keeps output readable with the Chinese touch keyboard open", async () => {
		const { page, posts } = await herdrPage();
		await page.setViewport({ width: 390, height: 844, phone: true });
		page.setLanguage("zh-Hans");
		const host = document.querySelector<HTMLElement>("[data-herdr-host]")!;
		host.style.height = "315px";
		const keys = await page.screen.findByRole("button", { name: "额外按键" });
		await waitFor(() => assert.equal(document.querySelector("nav"), null));
		if (keys.getAttribute("aria-pressed") !== "true") await page.user.click(keys);
		const esc = await page.screen.findByRole("button", { name: "Esc" });
		assert.ok(document.querySelector("pre")!.clientHeight >= 140);
		assert.equal(host.scrollWidth, host.clientWidth);
		await page.user.click(esc);
		await waitFor(() => assert.deepEqual(posts, [{ pane: "w1:p2", terminal: "term_02", keys: ["esc"] }]), WAIT);
	});
	it("uses the terminal action row to toggle keys, copy output and open history", async () => {
		const { page } = await herdrPage();
		await selectPane(page, "w1:p2");
		const button = (name: string) => page.screen.getByRole("button", { name });
		await page.user.click(button("Extra keys"));
		assert.ok(page.screen.getByRole("button", { name: "Ctrl+C" }));
		await page.user.click(button("Extra keys"));
		assert.equal(page.screen.queryByRole("button", { name: "Ctrl+C" }), null);
		await page.user.click(button("Copy output"));
		await page.user.click(button("Refresh output"));
		await waitFor(() => assert.ok(document.querySelector("pre")?.textContent?.includes("npm test")), WAIT);
	});
	it("shows a history toolbar with a filtered quote path and clears history", async () => {
		const { page } = await herdrPage();
		const button = (name: string) => page.screen.getByRole("button", { name });
		await page.user.click(button("Needs input"));
		await page.user.click(page.screen.getByRole("button", { name: /w1:p3/ }));
		await waitFor(
			() => assert.ok(document.querySelector("pre[data-stream=true]")?.textContent?.includes("Build\nFinished")),
			WAIT,
		);
		await page.user.click(button("History"));
		await page.user.click(button("Find in output"));
		await page.user.keyboard("ready");
		await waitFor(
			() => assert.ok(document.querySelector("[data-herdr-host]")?.textContent?.includes("Quote filtered")),
			WAIT,
		);
		await page.user.click(button("Quote filtered"));
		const preview = page.screen.getByRole("textbox", {
			name: "Text to add to the draft",
		}) as HTMLTextAreaElement;
		assert.match(preview.value, /ready/);
		assert.doesNotMatch(preview.value, /Finished/);
		await page.user.click(button("Cancel"));
		await page.user.click(button("Clear history filter"));
		await waitFor(() => assert.equal(document.querySelector("[class*=historyBar]"), null), WAIT);
	});
});

function FilesProbe({ workspace, local }: { workspace: string; local: boolean }) {
	const files = useHerdrFiles(workspace as never, "test" as never, local, "/work/demo");
	return files.openFolder && files.openFile ? (
		<>
			<button type="button" onClick={files.openFolder}>
				folder
			</button>
			<button type="button" onClick={() => files.openFile?.("src/page.ts", 12)}>
				file
			</button>
		</>
	) : null;
}
it("opens local folders and relative paths via Pi Files and hides remote links", async () => {
	const page = await componentPage({ as: "owner" });
	const routes: unknown[] = [];
	page.render(
		<SessionSideProvider
			value={{
				area: "files",
				open: (entry: string | { part: string }, value?: unknown) => {
					routes.push([typeof entry === "string" ? entry : entry.part, value]);
				},
			}}
		>
			<FilesProbe workspace={page.team} local />
			<FilesProbe workspace={page.team} local={false} />
		</SessionSideProvider>,
	);
	await page.loaded();
	const button = (name: string) => page.screen.getByRole("button", { name });
	await page.user.click(button("folder"));
	await page.user.click(button("file"));
	assert.match(JSON.stringify(routes[0]), /pi.files.pane.*\/work\/demo/);
	assert.match(JSON.stringify(routes[1]), /pi.files.file.*\/work\/demo\/src\/page.ts/);
});

let seenViews: readonly { preference: { name: string } }[] = [];
it("shows only this session's waiting agent on the Pi composer button", async () => {
	const { page, session } = await preparedPage({ unrelatedBlocked: true });
	page.render(<HerdrPaneHost session={session} />);
	await waitFor(() => {
		const button = document.querySelector<HTMLElement>('[data-herdr-attention="1"]');
		assert.ok(button, "this session's blocked agent appears on the composer button");
		assert.equal(button.getAttribute("title"), "Open Herdr · Needs input 1");
		assert.equal(button.getAttribute("aria-label"), "Open Herdr · Needs input 1");
	}, WAIT);
	const opener = document.querySelector<HTMLElement>('[data-herdr-attention="1"]')!;
	// The footer is outside the visible layout; its DOM click still goes through the composer button's handler.
	opener.click();
	await waitFor(
		() => assert.equal(document.querySelector("[data-opener]")?.getAttribute("data-opener"), HerdrPane.part),
		WAIT,
	);
	assert.equal(document.querySelector("[data-opener]")?.getAttribute("data-opener-target"), "term_03");
	await removePane("w1:p3");
	await waitFor(() => assert.equal(document.querySelector("[data-herdr-attention]"), null), { timeout: 7000 });
	assert.equal(document.querySelector("[data-opener]")?.getAttribute("data-opener"), HerdrPane.part);
	assert.ok(
		document.querySelector<HTMLElement>('button[aria-label="Open Herdr"]'),
		"the unrelated blocked pane never reaches the composer badge",
	);
});

function NativePreferences() {
	const views = useRegistry(PreferenceViews) ?? [];
	seenViews = views;
	return views.filter((view) => view.preference.name === HerdrAppearance.name).length === 1 ? (
		<AppearancePicker label="Herdr" description={undefined} />
	) : null;
}
it("uses one native preference row, saves appearance in Pi, and shares the saved values", async () => {
	const page = await componentPage({ as: "owner" });
	sessionStorage.setItem(PAGE_SIGN_IN_STORAGE, await ownerToken(page.person));
	page.render(<NativePreferences />);
	await page.loaded();
	assert.equal(seenViews.filter((view) => view.preference.name === HerdrAppearance.name).length, 1);
	const button = (name: string | RegExp) => page.screen.getByRole("button", { name });
	assert.ok(button(/Herdr Follow Pi/));
	await page.user.click(button(/Herdr Follow Pi/));
	await page.user.click(await page.screen.findByRole("menuitemradio", { name: "Dark" }));
	await waitFor(() => assert.ok(button(/Herdr Dark/)), WAIT);
	await page.user.click(button(/Terminal text size/));
	await page.user.click(await page.screen.findByRole("menuitemradio", { name: "15 px" }));
	await waitFor(() => assert.ok(button(/Terminal text size.*15 px/)), WAIT);
	await page.user.click(page.screen.getByRole("switch", { name: /Wrap long lines/ }));
	await waitFor(
		() =>
			assert.equal(
				page.screen.getByRole("switch", { name: /Wrap long lines/ }).getAttribute("aria-checked"),
				"false",
			),
		WAIT,
	);
	assert.equal(HerdrPins.name, "zero.herdr.pins");
	assert.equal(HerdrAppearance.name, "zero.herdr.appearance");
	const auto = page.screen.getByRole("switch", { name: /Start local Herdr automatically/ });
	await waitFor(() => assert.equal(auto.getAttribute("aria-checked"), "true"), WAIT);
	await page.user.click(auto);
	await waitFor(() => assert.equal(auto.getAttribute("aria-checked"), "false"), WAIT);
	await waitFor(async () => assert.equal(await autoStartSetting(), false), WAIT);
	await page.user.click(auto);
	await waitFor(async () => assert.equal(await autoStartSetting(), true), WAIT);
});

it("links and unlinks an existing terminal without sending input or changing its layout", async () => {
	const { page, posts } = await herdrPage();
	await selectPane(page, "w1:p1");
	const click = async (name: string | RegExp) =>
		page.user.click(await page.screen.findByRole("button", { name }, WAIT));
	await click("More actions");
	await click("Link to this conversation");
	assert.ok(page.screen.getByText(/For 24 hours/));
	assert.equal(page.screen.queryByRole("checkbox", { name: /allow prompts/ }), null);
	await click("Link terminal");
	await click(/Unlink · pi/);
	await waitFor(() => assert.equal(page.screen.queryByRole("button", { name: /Unlink · pi/ }), null), WAIT);
	assert.deepEqual(posts, []);
	assert.equal(
		(await herdrCalls()).some(
			([group, action]) => group === "pane" && ["close", "move", "report-metadata", "run"].includes(action),
		),
		false,
	);
});

it("assigns a tracked task, keeps criteria out of the prompt and verifies saved evidence", async () => {
	const { page, session } = await preparedPage();
	await patchHerdrSnapshot({
		pane: { id: "w1:p1", changes: { agent: "codex", agent_status: "idle" } },
		agents: [
			{
				pane_id: "w1:p1",
				terminal_id: "term_01",
				agent: "codex",
				name: "reviewer",
				agent_status: "idle",
			},
		],
	});
	page.render(<HerdrPaneHost session={session} />);
	const button = async (name: string | RegExp) => page.screen.findByRole("button", { name }, WAIT);
	await selectPane(page, "w1:p1");
	await page.user.click(await button("More actions"));
	await page.user.click(await button("Link to this conversation"));
	await page.user.click(page.screen.getByRole("checkbox", { name: /allow prompts/ }));
	await page.user.click(await button("Link terminal"));
	await page.screen.findByRole("button", { name: /Unlink · reviewer/ }, WAIT);
	await waitFor(() => assert.ok(document.body.textContent?.includes("Agent tasks")), WAIT);
	await page.user.click(await button(/Agent tasks/));
	const assign = (await button("Assign task")) as HTMLButtonElement;
	await waitFor(() => assert.equal(assign.disabled, false), WAIT);
	await page.user.click(assign);
	await page.user.type(
		(await page.screen.findByRole("textbox", { name: "Prompt to send" })) as HTMLTextAreaElement,
		"run the test suite",
	);
	await page.user.type(
		(await page.screen.findByRole("textbox", { name: "Acceptance criteria" })) as HTMLTextAreaElement,
		"tests pass",
	);
	await page.user.click(await button("Send prompt"));
	await waitFor(() => assert.ok(document.body.textContent?.includes("Task history · 1")), WAIT);
	await waitFor(() => assert.ok(document.querySelector("summary [data-phase='sent']")), WAIT);
	const calls = await herdrCalls();
	assert.deepEqual(
		calls.filter(([group, action]) => group === "agent" && action === "prompt"),
		[["agent", "prompt", "w1:p1", "run the test suite"]],
	);
	assert.equal(
		calls.some((args) => args.some((value) => value.includes("tests pass"))),
		false,
	);
	const summary = Array.from(document.querySelectorAll("summary")).find((item) =>
		item.textContent?.includes("run the test suite"),
	);
	assert.ok(summary, "task summary");
	await page.user.click(summary);
	await page.user.type(
		(await page.screen.findByRole("textbox", { name: "Record a note" })) as HTMLTextAreaElement,
		"I believe the suite passed",
	);
	await page.user.click(await button("Save note"));
	await waitFor(() => assert.ok(document.querySelector("summary [data-phase='reported']")), WAIT);
	fireEvent.change(page.screen.getByRole("combobox", { name: "Record a note" }), {
		target: { value: "evidence" },
	});
	await page.user.type(
		(await page.screen.findByRole("textbox", { name: "Record a note" })) as HTMLTextAreaElement,
		"ran npm test: all passed",
	);
	await page.user.click(await button("Save note"));
	await waitFor(() => assert.ok(document.querySelector("summary [data-phase='evidence']")), WAIT);
	const review = (await page.screen.findByRole("textbox", {
		name: /Review the artifact/,
	})) as HTMLTextAreaElement;
	await page.user.type(review, "checked the passing test output");
	await page.user.click(await button("Accept"));
	await waitFor(() => assert.ok(document.querySelector("summary [data-phase='verified']")), WAIT);
	assert.equal(page.screen.queryByRole("button", { name: "Accept" }), null);
});

it("shows an agent waiting for input as unavailable for tracked prompts", async () => {
	const { page, session } = await preparedPage();
	await patchHerdrSnapshot({
		pane: { id: "w1:p1", changes: { agent: "codex", agent_status: "blocked" } },
		agents: [
			{
				pane_id: "w1:p1",
				terminal_id: "term_01",
				agent: "codex",
				name: "reviewer",
				agent_status: "blocked",
			},
		],
	});
	page.render(<HerdrPaneHost session={session} />);
	const button = async (name: string | RegExp) => page.screen.findByRole("button", { name }, WAIT);
	await selectPane(page, "w1:p1");
	await page.user.click(await button("More actions"));
	await page.user.click(await button("Link to this conversation"));
	await page.user.click(page.screen.getByRole("checkbox", { name: /allow prompts/ }));
	await page.user.click(await button("Link terminal"));
	await page.screen.findByRole("button", { name: /Unlink · reviewer/ }, WAIT);
	await page.user.click(await button(/Agent tasks/));
	await waitFor(() => {
		const section = document.querySelector('section[aria-label="Agent tasks"]');
		assert.ok(section?.textContent?.includes("Waiting for input"));
		assert.ok(section?.textContent?.includes("Agent is waiting for input"));
	}, WAIT);
	const assign = page.screen.getByRole("button", { name: "Assign task" }) as HTMLButtonElement;
	assert.equal(assign.disabled, true);
});

it("reviews a recheck with its original ID, command and directory without leaking logs or sending it", async () => {
	const { page, session } = await preparedPage();
	await recordFailure();
	page.render(<HerdrPaneHost session={session} />);
	await page.user.click(await page.screen.findByRole("button", { name: /npm run verify/ }, WAIT));
	const review = await page.screen.findByRole("button", { name: "Ask Pi to recheck" }, WAIT);
	assert.ok(page.screen.getByText(/Earlier results in this folder/));
	await page.user.click(review);
	const preview = (await page.screen.findByRole("textbox", {
		name: "Text to add to the draft",
	})) as HTMLTextAreaElement;
	for (const text of ["run-failed", "npm run verify", "/work/package", "exit 1"])
		assert.ok(preview.value.includes(text), preview.value);
	assert.doesNotMatch(preview.value, /private test output|run-past/);
	assert.equal(document.querySelector("[data-draft]")?.getAttribute("data-draft"), "");
	assert.equal(
		(await herdrCalls()).some(
			([group, action]) => group === "pane" && ["send-text", "send-keys", "run"].includes(action),
		),
		false,
	);
});

it("records a failed run, links rechecks and separates passing from owner acceptance", async () => {
	const { page, session } = await preparedPage();
	await recordRecheckRuns();
	page.render(<HerdrPaneHost session={session} />);
	await page.user.click(await page.screen.findByRole("button", { name: /npm run verify/ }, WAIT));
	const failedArticle = () => {
		const element = document.querySelector<HTMLElement>('[data-run="run-failed"]');
		assert.ok(element, "failed run is listed");
		return element;
	};
	const caseElement = () => {
		const element = document.querySelector<HTMLElement>("[data-case]");
		assert.ok(element, "recheck case is shown");
		return element;
	};
	await waitFor(() => assert.ok(failedArticle()), WAIT);
	await page.user.click(within(failedArticle()).getByRole("button", { name: "Record failure evidence" }));
	await waitFor(() => {
		const item = caseElement();
		assert.equal(item.getAttribute("data-status"), "awaiting");
		assert.ok(item.textContent?.includes("Awaiting recheck"));
		assert.ok(item.textContent?.includes("boom: expected 2"));
		assert.ok(item.textContent?.includes("main@aaaaaaa"));
		assert.ok(within(item).getByRole("button", { name: "app.js:12" }), "line evidence becomes a Pi Files button");
		assert.equal(within(item).queryByRole("button", { name: /no-line/ }), null, "paths without lines stay text");
	}, WAIT);
	assert.ok(failedArticle().textContent?.includes("Recorded for recheck"));
	const select = (await page.screen.findByRole(
		"combobox",
		{ name: "Later run in this shell" },
		WAIT,
	)) as HTMLSelectElement;
	fireEvent.change(select, { target: { value: "run-pass" } });
	await page.user.click(await page.screen.findByRole("button", { name: "Link as recheck" }, WAIT));
	await waitFor(() => {
		const item = caseElement();
		assert.equal(item.getAttribute("data-status"), "recheck-passed");
		assert.ok(item.textContent?.includes("Recheck passed · awaiting owner confirmation"));
		assert.ok(item.textContent?.includes("branch main → fix"));
		assert.ok(item.textContent?.includes("commit aaaaaaa → ccccccc"));
		assert.equal(item.querySelector("[data-check='run-pass']")?.getAttribute("data-passed"), "true");
	}, WAIT);
	assert.ok(page.screen.getByRole("button", { name: "Owner confirms resolved" }));
	assert.equal(document.querySelector("[data-case]")?.getAttribute("data-status"), "recheck-passed");
	await page.user.click(page.screen.getByRole("button", { name: "Owner confirms resolved" }));
	await waitFor(() => {
		assert.equal(caseElement().getAttribute("data-status"), "accepted");
		assert.ok(caseElement().textContent?.includes("Owner confirmed resolved"));
	}, WAIT);
	assert.equal(page.screen.queryByRole("button", { name: "Owner confirms resolved" }), null);
	await page.user.click(await page.screen.findByRole("button", { name: "Reopen for review" }, WAIT));
	await waitFor(() => assert.equal(caseElement().getAttribute("data-status"), "recheck-passed"), WAIT);
	await page.user.click(await page.screen.findByRole("button", { name: "Link as recheck" }, WAIT));
	await waitFor(() => {
		const item = caseElement();
		assert.equal(item.getAttribute("data-status"), "recheck-failed");
		assert.ok(item.textContent?.includes("Recheck still fails"));
		assert.ok(item.textContent?.includes("commit aaaaaaa → bbbbbbb"));
		assert.equal(page.screen.queryByRole("button", { name: "Owner confirms resolved" }), null);
	}, WAIT);
	assert.equal(
		(await herdrCalls()).some(
			([group, action]) => group === "pane" && ["run", "send-text", "send-keys", "close"].includes(action),
		),
		false,
	);
});

it("shows an explicit unknown Git state for older runs and still requires owner confirmation", async () => {
	const { page, session } = await preparedPage();
	await recordRecheckRuns({ git: false });
	page.render(<HerdrPaneHost session={session} />);
	await page.user.click(await page.screen.findByRole("button", { name: /npm run verify/ }, WAIT));
	const failedArticle = () => {
		const element = document.querySelector<HTMLElement>('[data-run="run-failed"]');
		assert.ok(element);
		return element;
	};
	await waitFor(() => assert.ok(failedArticle()), WAIT);
	await page.user.click(within(failedArticle()).getByRole("button", { name: "Record failure evidence" }));
	await waitFor(() => {
		const item = document.querySelector<HTMLElement>("[data-case]");
		assert.ok(item?.textContent?.includes("Git unavailable: no Git snapshot was recorded for this run"));
	}, WAIT);
	await page.user.click(await page.screen.findByRole("button", { name: "Link as recheck" }, WAIT));
	await waitFor(() => {
		const item = document.querySelector<HTMLElement>("[data-case]");
		assert.equal(item?.getAttribute("data-status"), "recheck-passed");
		assert.ok(
			item?.textContent?.includes(
				"Git state unavailable; cannot tell what changed between runs (failure record: no Git snapshot was recorded for this run; recheck: no Git snapshot was recorded for this run)",
			),
		);
	}, WAIT);
	assert.ok(page.screen.getByRole("button", { name: "Owner confirms resolved" }));
});
it("filters session jobs and gives up one result only after owner confirmation", async () => {
	const { page, session } = await preparedPage();
	const id = await recordUncollected();
	page.render(<HerdrPaneHost session={session} />);
	const click = async (name: string | RegExp) =>
		page.user.click(await page.screen.findByRole("button", { name }, WAIT));
	await click(/^Session jobs/);
	const search = await page.screen.findByRole("searchbox", { name: "Shell, source or run ID" }, WAIT);
	await page.user.type(search, "missing");
	assert.ok(page.screen.getByText("No matching jobs."));
	await page.user.clear(search);
	await page.user.type(search, id);
	fireEvent.change(page.screen.getByRole("combobox", { name: "Job status" }), { target: { value: "ready" } });
	await click(new RegExp(id));
	await click("Discard result");
	assert.ok(page.screen.getByText(new RegExp(`Give up collection of ${id}`)));
	await click("Cancel");
	await click("Discard result");
	await click("Confirm discard");
	await waitFor(
		() =>
			assert.ok(document.querySelector(`[data-run="${id}"]`)?.textContent?.includes("Completed · Result discarded")),
		WAIT,
	);
	assert.equal(page.screen.queryByRole("button", { name: "Discard result" }), null);
	assert.equal(
		(await herdrCalls()).some(
			([group, action]) => group === "pane" && ["run", "send-text", "send-keys", "close"].includes(action),
		),
		false,
	);
});

it("refreshes from local TUI events, slows idle polling and still updates local shell tasks", async () => {
	const { page, session } = await preparedPage();
	await startEventSocket();
	let states = 0;
	const originalFetch = window.fetch.bind(window);
	window.fetch = async (input, init) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const method = init?.method ?? (input instanceof Request ? input.method : "GET");
		if (method === "GET" && new URL(url, location.href).pathname === STATE_PATH) states++;
		return originalFetch(input, init);
	};
	try {
		page.render(<HerdrPaneHost session={session} />);
		await waitFor(() => assert.ok(document.querySelector("pre")?.textContent?.includes("npm test")), WAIT);
		await waitFor(async () => assert.equal(await eventSubscriptions(), 1), WAIT);
		await waitFor(() => assert.ok(states >= 2), WAIT);
		await setPaneTokens("w1:p2", { pi_roam_shell: "event-shell", pi_roam_session: session });
		await sendHerdrEvent("pane_updated", { title: "secret" });
		await waitFor(
			() => assert.match(page.screen.getByRole("button", { name: "Switch pane" }).textContent ?? "", /event-shell/),
			{ timeout: 2000 },
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
		const idle = states;
		await new Promise((resolve) => setTimeout(resolve, 3600));
		assert.equal(states, idle, "an idle live page does not keep polling every 3 seconds");
		await startLocalRun("w1:p2", "run-active1", "sleep 30");
		await sendHerdrEvent("pane_updated");
		await waitFor(() => assert.match(document.body.textContent ?? "", /sleep 30/), { timeout: 3000 });
		await finishLocalRun("run-active1", 0);
		await waitFor(() => assert.ok(document.body.textContent?.includes("Awaiting collection")), { timeout: 6000 });
	} finally {
		window.fetch = originalFetch;
		await clearLocalRun();
		await stopEventSocket();
	}
});

it("auto-starts a stopped local Herdr once on panel open, recovers, and never restarts it from polling after a manual stop", async () => {
	const { page, session } = await preparedPage();
	await page.setViewport({ width: 390, height: 844, phone: true });
	let states = 0;
	const originalFetch = window.fetch.bind(window);
	window.fetch = async (input, init) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const method = init?.method ?? (input instanceof Request ? input.method : "GET");
		if (method === "GET" && new URL(url, location.href).pathname === STATE_PATH) states++;
		return originalFetch(input, init);
	};
	await setHerdrOffline(true);
	page.render(<HerdrPaneHost session={session} />);
	page.setLanguage("zh-Hans");
	try {
		await waitFor(() => assert.ok(document.querySelector("pre")?.textContent?.includes("npm test")), {
			timeout: 9000,
		});
		assert.equal(document.querySelector('[data-connection="offline"]'), null);
		const started = await herdrCalls();
		assert.equal(started.filter((args) => args[0] === "server").length, 1, "one automatic local start on open");
		await waitFor(() => assert.ok(states >= 1), WAIT);
		// A person stops the server: polling reports it, but must not pull it up again.
		await setHerdrOffline(true);
		await waitFor(() => assert.ok(document.querySelector('[data-connection="offline"]')), { timeout: 6000 });
		assert.ok(document.body.innerText.includes("Herdr 连接已中断"));
		assert.ok(page.screen.getByRole("button", { name: "启动本机 Herdr" }));
		assert.ok(page.screen.getByRole("button", { name: "立即重试" }));
		const notice = document.querySelector('[data-connection="offline"]')!;
		const details = notice.querySelector("details")!;
		assert.equal(details.hasAttribute("open"), false);
		assert.doesNotMatch(document.body.innerText, /no herdr server is running|server_not_running/i);
		const host = document.querySelector<HTMLElement>("[data-herdr-host]")!;
		await waitFor(
			() =>
				assert.ok((notice as HTMLElement).getBoundingClientRect().right <= host.getBoundingClientRect().right + 1),
			WAIT,
		);
		await waitFor(() => assert.ok(host.scrollWidth <= host.clientWidth + 1), WAIT);
		await new Promise((resolve) => setTimeout(resolve, 700));
		assert.equal(
			(await herdrCalls()).filter((args) => args[0] === "server").length,
			1,
			"polling never auto-starts after a manual stop",
		);
		// The one-click start is explicit and recovers the page.
		await page.user.click(page.screen.getByRole("button", { name: "启动本机 Herdr" }));
		await waitFor(() => assert.equal(document.querySelector('[data-connection="offline"]'), null), { timeout: 6000 });
		await waitFor(() => assert.ok(document.querySelector("pre")?.textContent?.includes("npm test")), WAIT);
		assert.equal((await herdrCalls()).filter((args) => args[0] === "server").length, 2);
		const calls = await herdrCalls();
		assert.equal(
			calls.some((args) => args[0] === "pane" && ["run", "send-text", "send-keys"].includes(args[1] ?? "")),
			false,
			"no command is replayed during recovery",
		);
	} finally {
		window.fetch = originalFetch;
		await setHerdrFailure(null).catch(() => {});
		await setHerdrOffline(false).catch(() => {});
		await stopEventSocket();
	}
});

it("keeps the automatic start off when disabled and still offers an explicit one-click start", async () => {
	const { page, session } = await preparedPage();
	await setAutoStart(false);
	await setHerdrOffline(true);
	page.render(<HerdrPaneHost session={session} />);
	page.setLanguage("zh-Hans");
	try {
		await waitFor(() => assert.ok(document.querySelector('[data-connection="offline"]')), WAIT);
		await new Promise((resolve) => setTimeout(resolve, 700));
		assert.equal(
			(await herdrCalls()).some((args) => args[0] === "server"),
			false,
			"automatic start stays off",
		);
		assert.ok(page.screen.getByRole("button", { name: "启动本机 Herdr" }));
		await page.user.click(page.screen.getByRole("button", { name: "启动本机 Herdr" }));
		await waitFor(() => assert.ok(document.querySelector("pre")?.textContent?.includes("npm test")), {
			timeout: 6000,
		});
		assert.equal((await herdrCalls()).filter((args) => args[0] === "server").length, 1);
		assert.equal(await autoStartSetting(), false, "a manual start does not change the setting");
	} finally {
		await setAutoStart(true).catch(() => {});
		await setHerdrFailure(null).catch(() => {});
		await setHerdrOffline(false).catch(() => {});
		await stopEventSocket();
	}
});

it("never starts on ambiguous timeout errors and reports start failures with concrete diagnostics", async () => {
	const { page, session } = await preparedPage();
	await setHerdrFailure({ code: "timeout", message: "herdr api snapshot timed out after 5000 ms" });
	page.render(<HerdrPaneHost session={session} />);
	page.setLanguage("zh-Hans");
	try {
		await waitFor(() => assert.ok(document.querySelector('[data-connection="offline"]')), WAIT);
		await new Promise((resolve) => setTimeout(resolve, 700));
		assert.equal(
			(await herdrCalls()).some((args) => args[0] === "server"),
			false,
			"timeout is ambiguous",
		);
		assert.equal(page.screen.queryByRole("button", { name: "启动本机 Herdr" }), null);
		// A concrete failure from the start route is shown in the notice with its sanitized diagnostic.
		await setHerdrFailure(null);
		await setHerdrOffline(true);
		const originalFetch = window.fetch.bind(window);
		window.fetch = async (input, init) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (init?.method === "POST" && new URL(url, location.href).pathname.endsWith("/server")) {
				return new Response(
					JSON.stringify({
						ok: true,
						state: "failed",
						code: "cli_missing",
						diagnostic: "the Herdr command could not be found",
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return originalFetch(input, init);
		};
		try {
			window.dispatchEvent(new Event("online"));
			await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "启动本机 Herdr" })), WAIT);
			await page.user.click(page.screen.getByRole("button", { name: "启动本机 Herdr" }));
			await waitFor(() => assert.ok(document.querySelector('[data-start-error="cli_missing"]')), WAIT);
			assert.match(document.body.innerText, /找不到 herdr 命令/);
		} finally {
			window.fetch = originalFetch;
		}
	} finally {
		await setHerdrFailure(null).catch(() => {});
		await setHerdrOffline(false).catch(() => {});
		await stopEventSocket();
	}
});

it("shows sign-in and owner permission messages instead of raw API errors", async () => {
	const page = await componentPage({ as: "outsider" });
	const token = await ownerToken(page.person);
	sessionStorage.setItem(PAGE_SIGN_IN_STORAGE, token);
	const session = "00000000-0000-7000-8000-000000000001" as SessionId;
	page.render(<HerdrPaneHost session={session} />);
	page.setLanguage("zh-Hans");
	await waitFor(() => assert.ok(document.body.innerText.includes("无法访问 Herdr")), WAIT);
	const notice = document.querySelector('[data-connection="auth"][data-connection-reason="forbidden"]');
	assert.ok(notice, "owner permission notice shown");
	assert.equal(notice.querySelector("details")?.hasAttribute("open"), false);
	assert.doesNotMatch(document.body.innerText, /Only a Pi owner/);
	await page.user.click(notice.querySelector("summary")!);
	assert.ok(document.body.innerText.includes("Only a Pi owner"), "raw message is available when expanded");
	sessionStorage.removeItem(PAGE_SIGN_IN_STORAGE);
	await page.user.click(page.screen.getByRole("button", { name: "立即重试" }));
	await waitFor(() => assert.ok(document.body.innerText.includes("需要登录 Pi Roam")), WAIT);
	assert.ok(document.querySelector('[data-connection-reason="sign-in"]'));
	sessionStorage.setItem(PAGE_SIGN_IN_STORAGE, token);
	await page.user.click(page.screen.getByRole("button", { name: "立即重试" }));
	await waitFor(() => assert.ok(document.body.innerText.includes("无法访问 Herdr")), WAIT);
});
