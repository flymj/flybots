export type EditableTarget = HTMLTextAreaElement | HTMLInputElement;

export type TextInserter = (target: EditableTarget, text: string) => void;

/**
 * Inserts committed candidates at the caret of a controlled React control.
 * execCommand keeps the native undo stack where available; the setter fallback
 * covers jsdom and browsers without it, notifying React through an input event.
 */
export const defaultTextInserter: TextInserter = (target, text) => {
	target.focus();
	if (typeof document.execCommand === "function" && document.execCommand("insertText", false, text)) return;
	const start = target.selectionStart ?? target.value.length;
	const end = target.selectionEnd ?? start;
	const next = `${target.value.slice(0, start)}${text}${target.value.slice(end)}`;
	const prototype = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
	if (setter) setter.call(target, next);
	else target.value = next;
	const caret = start + text.length;
	target.setSelectionRange(caret, caret);
	target.dispatchEvent(new InputEvent("input", { bubbles: true }));
};
