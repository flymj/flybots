import type { WebImeController } from "./controller";
import type { EditableTarget, TextInserter } from "./insert-text";

const INPUT_TYPES = new Set(["text", "search", "url", "tel", ""]);

export function editableTarget(doc: Document): EditableTarget | null {
	const element = doc.activeElement;
	if (!(element instanceof HTMLTextAreaElement) && !(element instanceof HTMLInputElement)) return null;
	if (element instanceof HTMLInputElement && !INPUT_TYPES.has(element.type)) return null;
	if (element.disabled || element.readOnly) return null;
	if (element.closest('[data-web-wubi="off"]')) return null;
	return element;
}

/**
 * One document-level adapter covers every current or dynamically created text
 * control: eligibility is re-evaluated per event, and only handled keys are
 * swallowed so page shortcuts and control handlers keep working.
 */
export class WebImeAdapter {
	constructor(
		private readonly doc: Document,
		private readonly controller: WebImeController,
		private readonly inserter: TextInserter,
	) {}

	private shiftBare = false;

	attach(): void {
		this.doc.addEventListener("keydown", this.onKeyDown, true);
		this.doc.addEventListener("keyup", this.onKeyUp, true);
		this.doc.addEventListener("beforeinput", this.onBeforeInput, true);
		this.doc.addEventListener("paste", this.onExternalText, true);
		this.doc.addEventListener("compositionstart", this.onExternalText, true);
	}

	detach(): void {
		this.doc.removeEventListener("keydown", this.onKeyDown, true);
		this.doc.removeEventListener("keyup", this.onKeyUp, true);
		this.doc.removeEventListener("beforeinput", this.onBeforeInput, true);
		this.doc.removeEventListener("paste", this.onExternalText, true);
		this.doc.removeEventListener("compositionstart", this.onExternalText, true);
	}

	private onExternalText = (): void => {
		this.controller.reset();
	};

	private onKeyUp = (event: KeyboardEvent): void => {
		if (event.code === "Space" || event.key === " " || event.key === "\u00a0") this.chordSeen = false;
		if (event.key !== "Shift" || !this.shiftBare) return;
		this.shiftBare = false;
		if (!editableTarget(this.doc) || !this.controller.toggleLatin()) return;
		event.preventDefault();
		event.stopPropagation();
	};

	private chordSeen = false;

	private onBeforeInput = (event: InputEvent): void => {
		// Linux delivers Ctrl+Shift+Space as a non-breaking space and may skip keydown.
		if (event.data !== "\u00a0" || this.chordSeen) return;
		const target = editableTarget(this.doc);
		const result = this.controller.feedKey({
			key: "\u00a0",
			ctrlKey: true,
			shiftKey: true,
			metaKey: false,
			altKey: false,
			isComposing: false,
			keyCode: 160,
		}, { text: target?.value ?? "", caret: target?.selectionStart ?? 0, compositionAllowed: target !== null });
		if (!result.handled) return;
		event.preventDefault();
		event.stopPropagation();
	};

	private onKeyDown = (event: KeyboardEvent): void => {
		if (event.isComposing || !editableTarget(this.doc)) { this.shiftBare = false; return; }
		if (event.key === "Shift" && !event.ctrlKey && !event.altKey && !event.metaKey) {
			this.shiftBare = true;
			return;
		}
		this.shiftBare = false;
		const target = editableTarget(this.doc);
		const result = this.controller.feedKey({
			key: event.key,
			ctrlKey: event.ctrlKey,
			shiftKey: event.shiftKey,
			metaKey: event.metaKey,
			altKey: event.altKey,
			isComposing: event.isComposing,
			keyCode: event.keyCode,
			code: event.code,
			repeat: event.repeat,
		}, { text: target?.value ?? "", caret: target?.selectionStart ?? 0, compositionAllowed: target !== null });
		if (!result.handled) return;
		if (event.ctrlKey && event.shiftKey && (event.key === " " || event.key === "\u00a0" || event.code === "Space" || event.keyCode === 32 || event.keyCode === 160)) {
			this.chordSeen = true;
		}
		event.preventDefault();
		// A dialog may listen on the document in the capture phase too: Escape that drops a composition must not also close it.
		event.stopImmediatePropagation();
		if (result.commit && target) this.inserter(target, result.commit);
	};
}
