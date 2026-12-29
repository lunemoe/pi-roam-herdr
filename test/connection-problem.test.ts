import assert from "node:assert/strict";
import { it } from "node:test";
import { AccessDenied, connectionProblem, RequestError } from "../use-poll.ts";

it("distinguishes offline, sign-in and owner permission failures from ordinary errors", () => {
	assert.deepEqual(connectionProblem(new AccessDenied("Sign in to Pi Roam to connect to Herdr.", "sign-in", 401)), {
		kind: "auth",
		reason: "sign-in",
		status: 401,
		message: "Sign in to Pi Roam to connect to Herdr.",
	});
	assert.deepEqual(connectionProblem(new AccessDenied("Only a Pi owner can access Herdr.", "forbidden", 403)), {
		kind: "auth",
		reason: "forbidden",
		status: 403,
		message: "Only a Pi owner can access Herdr.",
	});
	assert.equal(connectionProblem(new AccessDenied("Sign in", "sign-in")).reason, "sign-in");
	const stopped =
		"no herdr server is running at /home/example/.config/herdr/herdr.sock; run herdr to start or attach it";
	assert.deepEqual(connectionProblem(new RequestError(stopped, "server_not_running")), {
		kind: "offline",
		code: "server_not_running",
		message: stopped,
	});
	assert.deepEqual(connectionProblem(new Error("no herdr server is responding for session test")), {
		kind: "offline",
		message: "no herdr server is responding for session test",
	});
	assert.deepEqual(connectionProblem(new RequestError("herdr api snapshot timed out after 5000 ms", "timeout")), {
		kind: "offline",
		code: "timeout",
		message: "herdr api snapshot timed out after 5000 ms",
	});
	assert.deepEqual(connectionProblem(new TypeError("Failed to fetch")), {
		kind: "offline",
		message: "Failed to fetch",
	});
	assert.deepEqual(connectionProblem(new RequestError("label refused", "bad_label")), {
		kind: "error",
		code: "bad_label",
		message: "label refused",
	});
	assert.deepEqual(connectionProblem(new Error("Unexpected response from Herdr")), {
		kind: "error",
		message: "Unexpected response from Herdr",
	});
});
