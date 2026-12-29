import { PAGE_SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { useEffect, useRef, useState } from "react";

type ResponseBody = Record<string, unknown>;
async function readJson(address: string, init?: RequestInit): Promise<ResponseBody> {
	// Pi Roam signs the current tab in with a bearer token. HTTP routes have no ambient cookie.
	const token = sessionStorage.getItem(PAGE_SIGN_IN_STORAGE);
	if (!token) throw new Error("Sign in to Pi Roam to connect to Herdr.");
	const headers = new Headers(init?.headers);
	headers.set("Authorization", `Bearer ${token}`);
	const response = await fetch(address, { ...init, mode: "same-origin", redirect: "error", headers });
	if (response.status === 403) throw new Error("Only a Pi owner can access Herdr.");
	if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
	const body = await response.json();
	if (body?.ok !== true) throw new Error(body?.error ?? "Unexpected response from Herdr");
	return body;
}
export function postJson(address: string, payload: ResponseBody) {
	return readJson(address, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(payload),
	});
}

/** Keep at most one request in flight and coalesce refreshes during it. */
export function usePoll(address: string, interval: number) {
	const [body, setBody] = useState<ResponseBody>();
	const [error, setError] = useState("");
	const refresh = useRef(() => {});
	useEffect(() => {
		const controller = new AbortController();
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
				const data = await readJson(address, { signal: controller.signal, cache: "no-store" });
				if (controller.signal.aborted) return;
				setBody(data);
				setError("");
			} catch (err) {
				if (controller.signal.aborted) return;
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				running = false;
				if (!controller.signal.aborted) timer = setTimeout(load, again ? 0 : interval);
				again = false;
			}
		};
		refresh.current = load;
		document.addEventListener("visibilitychange", load);
		void load();
		return () => {
			controller.abort();
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", load);
		};
	}, [address, interval]);
	return { body, error, refresh };
}
