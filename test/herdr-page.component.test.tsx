// The Herdr pane in a real browser page on a real Pi, against a fake Herdr CLI: a component test, because it drives the
// real component and its server routes as a person does, without opening a session or a real Herdr. It proves selection
// by pane ID, sending a line with and without Enter in one request, a quick key button, and ordered direct keyboard
// input, checking both what the page posts and what the server asks Herdr to do.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PAGE_SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PreferenceViews } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	ComposerParts,
	OpenConversationProvider,
	SessionParts,
	SessionSideProvider,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { useState } from "react";
import { HerdrPane } from "../contract.web.ts";
import { INPUT_PATH } from "../paths.ts";
import { useHerdrFiles } from "../pi-files.tsx";
import { HerdrAppearance, HerdrPins } from "../settings.ts";
import { AppearancePicker } from "../settings-view.tsx";
import { herdrCalls, ownerToken, removePane, setupHerdr } from "./herdr-page.node.ts";

type Posted = {
	readonly pane: string;
	readonly terminal?: string;
	readonly text?: string;
	readonly keys?: readonly string[];
};

const SCREENS: Readonly<Record<string, string>> = { "w1:p1": "one\n", "w1:p2": "npm test" };
const WAIT = { timeout: 5000 };

/** Draws the plugin's own side entry, as a session's side area hosts it. */
function HerdrPaneHost() {
	const [piece, setPiece] = useState<readonly string[]>([]);
	const parts = useRegistry(SessionParts);
	const [draft, add] = useState("");
	const [opener, opened] = useState("");
	const composer = useRegistry(ComposerParts)?.get("pi-roam-herdr.composer")?.value;
	const Footer = composer?.slot === "footer" ? composer.component : undefined;
	const entry = parts?.find((part) => part.slot === "side" && part.part === HerdrPane.part);
	if (entry === undefined || entry.slot !== "side") return null;
	const Component = entry.component;
	return (
		<SessionSideProvider
			value={{
				area: "testing",
				open: (entry: string | { part: string }) => opened(typeof entry === "string" ? entry : entry.part),
			}}
		>
			<OpenConversationProvider value={opened}>
				<div style={{ position: "absolute", left: "-500px" }} data-opener={opener} data-draft={draft}>
					{Footer && (
						<Footer
							where={{
								workspace: "workspace:test" as never,
								session: "session:test" as never,
								conversation: "conversation:test" as never,
							}}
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
					<Component
						session={"session:test" as never}
						conversation={"conversation:test" as never}
						piece={piece}
						onPiece={setPiece}
					/>
				</div>
			</OpenConversationProvider>
		</SessionSideProvider>
	);
}

/** Opens the page as the owner, with the fake Herdr ready and the page's input requests recorded. */
async function herdrPage() {
	await setupHerdr();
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
	const page = await componentPage({ as: "owner" });
	sessionStorage.setItem(PAGE_SIGN_IN_STORAGE, await ownerToken(page.person));
	page.render(<HerdrPaneHost />);
	await waitFor(
		() => assert.ok(document.querySelector("pre")?.textContent?.includes("npm test"), "the snapshot is drawn"),
		WAIT,
	);
	return { page, posts };
}

/** Clicks the pane's button by its pane ID and waits for its terminal to show its screen. */
async function selectPane(page: Awaited<ReturnType<typeof componentPage>>, paneId: string) {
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
		const button = (name: string) => page.screen.getByRole("button", { name });
		assert.equal(document.querySelector("[data-herdr-host]")?.getAttribute("data-placement"), "beside");
		button("Open pi-roam-herdr").click();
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
		const preview = page.screen.getByRole("textbox", { name: "Output" }) as HTMLTextAreaElement;
		assert.equal(preview.value.trim(), "npm test");
		assert.equal(document.querySelector("[data-draft]")?.getAttribute("data-draft"), "");
		await page.user.clear(preview);
		await page.user.type(preview, "just this");
		await page.user.click(button("Add to draft"));
		assert.match(
			document.querySelector("[data-draft]")?.getAttribute("data-draft") ?? "",
			/build \(w1:p2\)\n```text\njust this\n```/,
		);
		assert.equal(document.querySelector("[data-opener]")?.getAttribute("data-opener"), "conversation:test");
		assert.equal(posts.length, 0);
	});
	it("returns from a blocked agent, pins the shell, and changes appearance in a narrow side pane", async () => {
		const { page, posts } = await herdrPage();
		const button = (name: string) => page.screen.getByRole("button", { name });
		const host = document.querySelector<HTMLElement>("[data-herdr-host]")!;
		host.style.width = "390px";
		host.style.height = "620px";
		await waitFor(() => assert.equal(document.querySelector("nav"), null), WAIT);
		await page.user.click(button("Next waiting agent"));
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
		await page.user.click(button("Next waiting agent"));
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
		const { page, posts } = await herdrPage();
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
				(args) => args.includes("pi_roam_session=session:test") && args.includes("pi_roam_shell=lint"),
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
		const preview = page.screen.getByRole("textbox", { name: "Output" }) as HTMLTextAreaElement;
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
it("shows waiting agents on the Pi composer button without opening the panel", async () => {
	await setupHerdr();
	const page = await componentPage({ as: "owner" });
	sessionStorage.setItem(PAGE_SIGN_IN_STORAGE, await ownerToken(page.person));
	page.render(<HerdrPaneHost />);
	await waitFor(() => {
		const button = document.querySelector<HTMLElement>('[data-herdr-attention="1"]');
		assert.ok(button, "blocked agent appears on the composer button");
		assert.match(button.getAttribute("title") ?? "", /Needs input 1/);
		assert.equal(button.getAttribute("aria-label"), "Open pi-roam-herdr");
	}, WAIT);
	const opener = document.querySelector<HTMLElement>('[data-herdr-attention="1"]')!;
	opener.click();
	await waitFor(
		() => assert.equal(document.querySelector("[data-opener]")?.getAttribute("data-opener"), HerdrPane.part),
		WAIT,
	);
	await removePane("w1:p3");
	await waitFor(() => assert.equal(document.querySelector("[data-herdr-attention]"), null), { timeout: 7000 });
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
});
