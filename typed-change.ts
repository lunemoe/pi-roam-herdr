/** Convert edits by a mobile keyboard into deletions at the shell cursor and replacement text. */
export function typedChange(before: string, after: string) {
	let offset = 0;
	for (const character of before) {
		if (!after.startsWith(character, offset)) break;
		offset += character.length;
	}
	return { deleted: Array.from(before.slice(offset)).length, inserted: after.slice(offset).replace(/\r?\n/g, "\r") };
}
