// Where a one-request block goes: just before the newest user message, the way nous does it.
// The block is never written to the session, so a snapshot cannot pile up turn after turn and a
// board edit cannot shift the provider's cache prefix.

export interface InjectionMessage {
	role: "user";
	content: { type: "text"; text: string }[];
	timestamp: number;
}

/**
 * `messages` with `injection` spliced in immediately before the newest user message, or
 * appended when the request carries none. The input is not mutated; an empty injection
 * returns it untouched.
 */
export function withInjection<T extends { role: string }>(messages: T[], injection: string): (T | InjectionMessage)[] {
	if (injection === "") return messages;
	let at = messages.length;
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		if (messages[i]?.role === "user") {
			at = i;
			break;
		}
	}
	const block: InjectionMessage = { role: "user", content: [{ type: "text", text: injection }], timestamp: Date.now() };
	return [...messages.slice(0, at), block, ...messages.slice(at)];
}
