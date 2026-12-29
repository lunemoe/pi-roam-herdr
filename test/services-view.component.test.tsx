// The managed dev services section in the real Herdr panel, in Chromium on a real Pi test server against the fake
// Herdr CLI. It enters through the plugin's actual side-panel entry, checks the empty state, form validation, real
// service states/logs/verified port preview button and its real Pi Ports refusal, then checks the 390px drawer layout
// stays reachable without horizontal overflow. The Node helper runs real local service processes on disposable ports;
// no fake URL is made.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PAGE_SIGN_IN_STORAGE, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { OpenConversationProvider, SessionParts, SessionSideProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor, within } from "@testing-library/dom";
import { useState } from "react";
import { HerdrPane } from "../contract.web.ts";
import { ownerToken, setupHerdr } from "./herdr-page.node.ts";
import {
	cleanupViewFixture,
	detachedStoppedService,
	failedViewService,
	freeDisposablePort,
	serviceCommand,
	setFakeHerdrIdle,
	startViewService,
	viewFixture,
} from "./services-view.node.ts";

const WAIT = { timeout: 8000 };

/** Draws the plugin side entry as a session's side area hosts it, through SessionParts like Pi does. */
function HerdrPaneHost({ session }: { readonly session: SessionId }) {
	const parts = useRegistry(SessionParts);
	const [piece, onPiece] = useState<readonly string[]>([]);
	const entry = parts?.find((part) => part.slot === "side" && part.part === HerdrPane.part);
	if (entry === undefined || entry.slot !== "side") return null;
	const Component = entry.component;
	return (
		<SessionSideProvider value={{ area: "testing", open: () => {} }}>
			<OpenConversationProvider value={() => {}}>
				<div
					data-placement={entry.placement}
					data-herdr-host=""
					style={{ display: "flex", width: "100vw", height: "100vh", flexDirection: "column" }}
				>
					<Component session={session} conversation={ROOT_MAIN} piece={piece} onPiece={onPiece} />
				</div>
			</OpenConversationProvider>
		</SessionSideProvider>
	);
}

async function mounted() {
	const page = await componentPage({ as: "owner" });
	sessionStorage.setItem(PAGE_SIGN_IN_STORAGE, await ownerToken(page.person));
	const workspace = await page.things.makeWorkspace({
		kind: SessionWorkspace.name,
		workspace: page.pi,
		name: "Services page session",
		input: { model: null, location: null },
		by: { kind: "person", person: page.person },
	});
	const session = sessionOf(workspace);
	await setupHerdr(session);
	await setFakeHerdrIdle();
	const host = () => document.querySelector<HTMLElement>("[data-herdr-host]")!;
	return { page, session, host };
}

function cardFor(id: string): HTMLElement {
	const card = document.querySelector<HTMLElement>(`[data-service="${id}"]`);
	assert.ok(card, `service card for ${id} is drawn`);
	return card;
}

function buttonNamed(root: HTMLElement, name: string | RegExp): HTMLButtonElement {
	return within(root).getByRole("button", { name }) as HTMLButtonElement;
}

describe("the managed dev services panel", () => {
	it("opens from the real side panel with an empty state, validates the form, and shows real service states, logs and verified preview logic", async () => {
		const { page, session, host } = await mounted();
		const fixture = await viewFixture(session);
		try {
			page.render(<HerdrPaneHost session={session} />);
			await waitFor(() => assert.ok(host()), WAIT);
			await waitFor(() => assert.ok(document.querySelector("pre")?.textContent?.includes("npm test")), WAIT);
			const toggle = await page.screen.findByRole("button", { name: /^Dev services/ });
			await page.user.click(toggle);
			assert.equal(toggle.getAttribute("aria-expanded"), "true");
			await waitFor(() => assert.ok(document.body.innerText.includes("No managed services yet.")), WAIT);
			// Shell select comes from this session's real snapshot shell tokens.
			const shellSelect = page.screen.getByRole("combobox", { name: "Shell" }) as HTMLSelectElement;
			assert.equal(shellSelect.value, "build");
			assert.ok(page.screen.getByRole("textbox", { name: "Name" }));
			assert.ok(page.screen.getByRole("textbox", { name: "Command" }));
			assert.ok(page.screen.getByRole("button", { name: "Start service" }));
			// Empty required fields are refused by the form itself.
			await page.user.click(page.screen.getByRole("button", { name: "Start service" }));
			assert.equal(host().querySelectorAll("[data-service]").length, 0);
			// A relative folder reaches the server validation and shows its error without creating a card.
			await page.user.type(page.screen.getByRole("textbox", { name: "Name" }), "bad");
			await page.user.type(page.screen.getByRole("textbox", { name: "Folder (optional)" }), "relative/folder");
			await page.user.type(page.screen.getByRole("textbox", { name: "Command" }), "echo nope");
			await page.user.click(page.screen.getByRole("button", { name: "Start service" }));
			await waitFor(
				() =>
					assert.match(host().querySelector('[role="alert"]')?.textContent ?? "", /absolute existing directory/),
				WAIT,
			);
			assert.equal(host().querySelectorAll("[data-service]").length, 0);

			const port = await freeDisposablePort();
			const web = await startViewService(fixture, "web", await serviceCommand(port, "view-log-marker", 180), port);
			// Toggle closed and open to fetch immediately instead of waiting for the slow poll.
			const toggleAgain = page.screen.getByRole("button", { name: /^Dev services/ });
			await page.user.click(toggleAgain);
			await page.user.click(toggleAgain);
			await waitFor(() => assert.ok(cardFor(web)), WAIT);
			const card = cardFor(web);
			assert.match(card.textContent ?? "", /Running/);
			assert.match(card.textContent ?? "", /Health check passed/);
			assert.match(card.textContent ?? "", new RegExp(`Expected port :${port}`));
			assert.match(card.textContent ?? "", new RegExp(`Verified listening ports:${port}`));
			assert.equal(buttonNamed(card, "Stop").disabled, false);
			assert.equal(buttonNamed(card, "Restart").disabled, false);
			const preview = buttonNamed(card, `Open private preview · :${port}`);
			assert.equal(preview.disabled, false);
			assert.equal(within(card).queryByRole("button", { name: "Forget" }), null);
			// Logs load through the owner-only route and render inside the card.
			await page.user.click(buttonNamed(card, "Logs"));
			await waitFor(() => assert.match(card.querySelector("pre")?.textContent ?? "", /view-log-marker/), WAIT);
			assert.ok(buttonNamed(card, "Refresh logs"));
			// The verified port preview button reaches the real Pi Ports API; this isolated Pi is not signed in to
			// Radius, so the real refusal is shown and no fake address/link is fabricated.
			await page.user.click(preview);
			await waitFor(
				() =>
					assert.match(
						host().querySelector('[role="alert"]')?.textContent ?? "",
						/Radius|signed in|forward ports/i,
					),
				WAIT,
			);
			assert.equal(card.querySelector("a[href]"), null);
			assert.doesNotMatch(card.textContent ?? "", /Forwarded port/);
			// Stop is explicit, stops the real process through the route, and switches to the stopped state actions.
			await page.user.click(buttonNamed(card, "Stop"));
			await waitFor(() => assert.equal(cardFor(web).dataset.state, "stopped"), WAIT);
			const stopped = cardFor(web);
			assert.match(stopped.textContent ?? "", /Stopped/);
			assert.equal(buttonNamed(stopped, "Start").disabled, false);
			assert.equal(buttonNamed(stopped, "Forget").disabled, false);
			assert.equal(within(stopped).queryByRole("button", { name: "Restart" }), null);
			assert.equal(within(stopped).queryByRole("button", { name: /Open private preview/ }), null);
			assert.match(stopped.textContent ?? "", /No verified listening port/);

			// A real failed start shows its exit code and log, with Start and Forget but no preview/Stop/Restart.
			const broken = await failedViewService(fixture, "broken", "echo live-broken >&2; exit 5");
			await page.user.click(toggleAgain);
			await page.user.click(toggleAgain);
			await waitFor(() => assert.ok(cardFor(broken)), WAIT);
			const failedCard = cardFor(broken);
			assert.equal(failedCard.dataset.state, "start_failed");
			assert.match(failedCard.textContent ?? "", /Start failed/);
			assert.match(failedCard.textContent ?? "", /exit code 5/);
			assert.equal(within(failedCard).queryByRole("button", { name: "Stop" }), null);
			assert.equal(within(failedCard).queryByRole("button", { name: "Restart" }), null);
			assert.equal(within(failedCard).queryByRole("button", { name: /Open private preview/ }), null);
			assert.equal(buttonNamed(failedCard, "Start").disabled, false);
			assert.equal(buttonNamed(failedCard, "Forget").disabled, false);
			await page.user.click(buttonNamed(failedCard, "Logs"));
			await waitFor(() => assert.match(failedCard.querySelector("pre")?.textContent ?? "", /live-broken/), WAIT);
			await page.user.click(buttonNamed(failedCard, "Forget"));
			await waitFor(() => assert.equal(document.querySelector(`[data-service="${broken}"]`), null), WAIT);

			// A stopped record whose recorded Herdr terminal is gone is marked detached and offers no Start/Restart.
			const old = await detachedStoppedService(fixture, "old");
			await page.user.click(toggleAgain);
			await page.user.click(toggleAgain);
			await waitFor(() => assert.ok(cardFor(old)), WAIT);
			const oldCard = cardFor(old);
			assert.match(oldCard.textContent ?? "", /Herdr shell gone/);
			assert.equal(within(oldCard).queryByRole("button", { name: "Start" }), null);
			assert.equal(within(oldCard).queryByRole("button", { name: /Open private preview/ }), null);
			assert.equal(buttonNamed(oldCard, "Forget").disabled, false);
		} finally {
			await cleanupViewFixture(fixture);
		}
	});

	it("is reachable through the 390px switcher drawer, keeps the form and long logs inside the width, and exposes the verified preview", async () => {
		const { page, session, host } = await mounted();
		const fixture = await viewFixture(session);
		try {
			const port = await freeDisposablePort();
			const web = await startViewService(fixture, "web", await serviceCommand(port, "narrow-log", 400), port);
			page.render(<HerdrPaneHost session={session} />);
			await waitFor(() => assert.ok(host()), WAIT);
			await page.setViewport({ width: 390, height: 844, phone: true });
			await waitFor(() => assert.equal(document.querySelector("nav"), null), WAIT);
			// The compact panel opens its navigator drawer from the title button, the real user entry.
			await page.user.click(page.screen.getByRole("button", { name: "Switch pane" }));
			await waitFor(() => assert.ok(document.querySelector('nav[data-drawer="true"]')), WAIT);
			const toggle = page.screen.getByRole("button", { name: /^Dev services/ });
			await page.user.click(toggle);
			await waitFor(() => assert.ok(cardFor(web)), WAIT);
			const card = cardFor(web);
			assert.match(card.textContent ?? "", /Running/);
			const preview = buttonNamed(card, `Open private preview · :${port}`);
			assert.equal(preview.disabled, false);
			await page.user.click(buttonNamed(card, "Logs"));
			await waitFor(() => assert.match(card.querySelector("pre")?.textContent ?? "", /narrow-log/), WAIT);
			const rect = (element: Element) => element.getBoundingClientRect();
			const hostRect = rect(host());
			for (const element of [card, card.querySelector("pre")!, preview, toggle]) {
				assert.ok(rect(element).right <= hostRect.right + 1, "service content stays within the 390px host");
			}
			assert.ok(host().scrollWidth <= host().clientWidth + 1, "no horizontal overflow in the 390px panel");
			// The new-service form is reachable in the drawer; its labelled fields fit and remain operable.
			const name = page.screen.getByRole("textbox", { name: "Name" });
			const commandField = page.screen.getByRole("textbox", { name: "Command" });
			await name.scrollIntoView();
			await page.user.type(name, "api");
			await page.user.type(commandField, "npm run dev");
			assert.equal((name as HTMLInputElement).value, "api");
			for (const element of [name, commandField, page.screen.getByRole("button", { name: "Start service" })]) {
				const box = rect(element);
				assert.ok(box.left >= hostRect.left - 1 && box.right <= hostRect.right + 1, "form controls fit the width");
			}
			assert.ok(host().scrollWidth <= host().clientWidth + 1, "form does not overflow horizontally");
		} finally {
			await cleanupViewFixture(fixture);
		}
	});
});
