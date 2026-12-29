import { PAGE_SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { useEffect, useRef, useState } from "react";

export class AccessDenied extends Error {}
type ResponseBody = Record<string, unknown>;
// Leave room for a snapshot (5 s) and a pane read (10 s). A stalled GET must not block all future polls.
export function readJson(address: string, signal: AbortSignal) {
	return requestJson(address, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
}

async function requestJson(address: string, init: RequestInit): Promise<ResponseBody> {
	// Pi Roam signs the current tab in with a bearer token. HTTP routes have no ambient cookie.
	const token = sessionStorage.getItem(PAGE_SIGN_IN_STORAGE);
	if (!token) throw new AccessDenied("Sign in to Pi Roam to connect to Herdr.");
	const headers = new Headers(init.headers);
	headers.set("Authorization", `Bearer ${token}`);
	const response = await fetch(address, { ...init, mode: "same-origin", redirect: "error", headers });
	if (response.status === 401) throw new AccessDenied("Sign in to Pi Roam to connect to Herdr.");
	if (response.status === 403) throw new AccessDenied("Only a Pi owner can access Herdr.");
	if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
	const body = await response.json();
	if (body?.ok !== true) throw new Error(body?.error ?? "Unexpected response from Herdr");
	return body;
}
export function postJson(address: string, payload: ResponseBody, signal?: AbortSignal) {
	return requestJson(address, {
		method: "POST",
		signal,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(payload),
	});
}

/** Keep at most one request in flight and coalesce refreshes during it. */
export function usePoll(address: string, interval: number, visible: boolean) {
	const [body, setBody] = useState<ResponseBody>();
	const [error, setError] = useState("");
	const refresh = useRef(() => {});
	useEffect(() => {
		if (!visible) return;
		const controller = new AbortController();
		let next = interval;
		let previous: string | undefined;
		let activeUntil = 0;
		let running = false;
		let again = false;
		let timer: ReturnType<typeof setTimeout>;
		const load = async () => {
			clearTimeout(timer);
			if (document.hidden || controller.signal.aborted) return;
			if (running) {
				again = true;
				return;
			}
			running = true;
			try {
				const data = await readJson(address, controller.signal);
				if (controller.signal.aborted) return;
				const value = typeof data.text === "string" ? data.text : JSON.stringify(data.snapshot ?? data);
				const changed = value !== previous;
				if (changed) {
					setBody(data);
					previous = value;
				}
				if (changed && typeof data.text === "string") activeUntil = Date.now() + 1600;
				next = Date.now() < activeUntil ? 260 : interval;
				setError("");
			} catch (err) {
				if (controller.signal.aborted) return;
				if (err instanceof AccessDenied) {
					setBody(undefined);
					previous = undefined;
				}
				next = Math.min(15000, Math.max(1000, interval, next) * 2);
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				running = false;
				if (!controller.signal.aborted && (again || next > 0)) timer = setTimeout(load, again ? 0 : next);
				again = false;
			}
		};
		refresh.current = () => {
			activeUntil = Date.now() + 1600;
			void load();
		};
		document.addEventListener("visibilitychange", load);
		window.addEventListener("online", load);
		void load();
		return () => {
			controller.abort();
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", load);
			window.removeEventListener("online", load);
		};
	}, [address, interval, visible]);
	return { body, error, refresh };
}
