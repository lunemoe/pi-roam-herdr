// The Herdr pane in a real browser page on a real Pi, against a fake Herdr CLI: a component test, because it drives the
// real component and its server routes as a person does, without opening a session or a real Herdr. It proves selection
// by pane ID, sending a line with and without Enter in one request, a quick key button, and ordered direct keyboard
// input, checking both what the page posts and what the server asks Herdr to do.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PAGE_SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { useState } from "react";
import { HerdrPane } from "../contract.web.ts";
import { INPUT_PATH } from "../paths.ts";
import { herdrCalls, ownerToken, removePane, setupHerdr } from "./herdr-page.node.ts";

type Posted = { readonly pane: string; readonly text?: string; readonly keys?: readonly string[] };

const SCREENS: Readonly<Record<string, string>> = { "w1:p1": "one\n", "w1:p2": "npm test" };
const WAIT = { timeout: 5000 };

/** Draws the plugin's own side entry, as a session's side area hosts it. */
function HerdrPaneHost() {
	const [piece, setPiece] = useState<readonly string[]>([]);
	const parts = useRegistry(SessionParts);
	const entry = parts?.find((part) => part.slot === "side" && part.part === HerdrPane.part);
	if (entry === undefined || entry.slot !== "side") return null;
	const Component = entry.component;
	return (
		<div data-herdr-host="" style={{ display: "flex", width: "100vw", height: "100vh", flexDirection: "column" }}>
			<Component
				session={"session:test" as never}
				conversation={"conversation:test" as never}
				piece={piece}
				onPiece={setPiece}
			/>
		</div>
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

	it("sends a line and Enter in one request, and a line alone when Enter after text is off", async () => {
		const { page, posts } = await herdrPage();
		await selectPane(page, "w1:p2");
		const input = () =>
			document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Type a command or message"]')!;
		const send = page.screen.getByRole("button", { name: "Send" });
		await page.user.type(input(), "echo hi");
		input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
		assert.equal(posts.length, 0, "confirming an IME candidate must not submit the command");
		await page.user.click(send);
		await waitFor(() => assert.equal(posts.length, 1), WAIT);
		assert.deepEqual(posts[0], { pane: "w1:p2", text: "echo hi", keys: ["enter"] });
		await waitFor(() => assert.equal(input().value, ""), WAIT);
		await waitFor(
			async () =>
				assert.deepEqual(herdrTokens(await herdrCalls(), "w1:p2"), [{ text: "echo hi" }, { key: "enter" }]),
			WAIT,
		);

		await page.user.click(page.screen.getByRole("button", { name: /Enter after text/ }));
		await page.user.type(input(), "second line");
		await page.user.keyboard("{Enter}");
		await waitFor(() => assert.equal(posts.length, 2), WAIT);
		assert.deepEqual(posts[1], { pane: "w1:p2", text: "second line" });
		await waitFor(
			async () =>
				assert.deepEqual(herdrTokens(await herdrCalls(), "w1:p2"), [
					{ text: "echo hi" },
					{ key: "enter" },
					{ text: "second line" },
				]),
			WAIT,
		);
	});

	it("sends a quick key button as one key to the picked pane", async () => {
		const { page, posts } = await herdrPage();
		await selectPane(page, "w1:p2");
		await page.user.click(page.screen.getByRole("button", { name: "Extra keys" }));
		await page.user.click(page.screen.getByRole("button", { name: "Esc" }));
		await waitFor(() => assert.equal(posts.length, 1), WAIT);
		assert.deepEqual(posts[0], { pane: "w1:p2", keys: ["esc"] });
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

	it("uses a compact switcher, keeps separate drafts and filters by session", async () => {
		const { page } = await herdrPage();
		const input = () =>
			page.screen.getByRole("textbox", { name: "Type a command or message" }) as HTMLTextAreaElement;
		await page.user.type(input(), "echo private");
		const host = document.querySelector<HTMLElement>("[data-herdr-host]")!;
		host.style.width = "356px";
		host.style.height = "420px";
		await waitFor(() => assert.equal(document.querySelector("nav"), null), WAIT);
		assert.ok(document.querySelector("pre")!.clientHeight > 240);
		const open = async () => page.user.click(page.screen.getByRole("button", { name: "Switch pane" }));
		await open();
		await page.user.click(page.screen.getByRole("button", { name: "This session" }));
		assert.equal(page.screen.queryByRole("button", { name: /w1:p1/ }), null);
		await page.user.click(page.screen.getByRole("button", { name: "All" }));
		await selectPane(page, "w1:p1");
		assert.equal(input().value, "");
		await open();
		await selectPane(page, "w1:p2");
		assert.equal(input().value, "echo private");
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
		await waitFor(
			() =>
				assert.equal(
					(page.screen.getByRole("textbox", { name: "Type a command or message" }) as HTMLTextAreaElement).value,
					"echo a\necho b",
				),
			WAIT,
		);
		assert.equal(posts.length, 0);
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
});
