import { PinyinLearningStore } from "../../../vendor/ime-core/src/index.ts";

/**
 * Browser-side persistence for smart pinyin user learning. Everything is best effort and local:
 * snapshots live in this browser's IndexedDB (one record per pinyin dictionary) and are never
 * uploaded. Storage failures only mean the learning is not remembered.
 */
export interface ImeLearningStorage {
	load(dictionary: string): Promise<unknown | null>;
	save(dictionary: string, snapshot: unknown): Promise<void>;
	clear(dictionary: string): Promise<void>;
	exportAll(): Promise<Array<{ dictionary: string; snapshot: unknown }>>;
	importAll(
		records: Array<{ dictionary: string; snapshot: unknown }>,
		options?: { overwrite?: boolean },
	): Promise<number>;
}

const DB_NAME = "flybots-ime";
const STORE_NAME = "learning";

function request<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

/** Null when IndexedDB is unavailable (old webviews, blocked site data); callers then skip persistence. */
export function createIndexedDbLearningStorage(): ImeLearningStorage | null {
	let factory: IDBFactory | undefined;
	try {
		factory = typeof indexedDB === "undefined" ? undefined : indexedDB;
	} catch {
		factory = undefined;
	}
	if (!factory) return null;
	const idb = factory;
	let opened: Promise<IDBDatabase> | null = null;
	const open = (): Promise<IDBDatabase> => {
		if (!opened) {
			opened = new Promise<IDBDatabase>((resolve, reject) => {
				const req = idb.open(DB_NAME, 1);
				req.onupgradeneeded = () => {
					if (!req.result.objectStoreNames.contains(STORE_NAME)) req.result.createObjectStore(STORE_NAME);
				};
				req.onsuccess = () => resolve(req.result);
				req.onerror = () => reject(req.error);
				req.onblocked = () => reject(new Error("indexedDB open blocked"));
			});
			opened.catch(() => {
				opened = null;
			});
		}
		return opened;
	};
	const run = async <T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
		const db = await open();
		const tx = db.transaction(STORE_NAME, mode);
		const result = request(work(tx.objectStore(STORE_NAME)));
		return result;
	};
	return {
		async load(dictionary) {
			try {
				const value = await run("readonly", (store) => store.get(dictionary));
				return value ?? null;
			} catch {
				return null;
			}
		},
		async save(dictionary, snapshot) {
			try {
				await run("readwrite", (store) => store.put(snapshot, dictionary));
			} catch {
				// Best effort.
			}
		},
		async clear(dictionary) {
			try {
				await run("readwrite", (store) => store.delete(dictionary));
			} catch {
				// Best effort.
			}
		},
		async exportAll() {
			try {
				const db = await open();
				return await new Promise((resolve) => {
					const tx = db.transaction(STORE_NAME, "readonly");
					const store = tx.objectStore(STORE_NAME);
					const keys = store.getAllKeys();
					const values = store.getAll();
					tx.oncomplete = () => {
						resolve(
							(keys.result as IDBValidKey[]).map((key, index) => ({
								dictionary: String(key),
								snapshot: values.result[index],
							})),
						);
					};
					tx.onerror = () => resolve([]);
					tx.onabort = () => resolve([]);
				});
			} catch {
				return [];
			}
		},
		async importAll(records, options = {}) {
			try {
				const db = await open();
				return await new Promise((resolve) => {
					const tx = db.transaction(STORE_NAME, "readwrite");
					const store = tx.objectStore(STORE_NAME);
					let imported = 0;
					for (const record of records) {
						const put = () => {
							store.put(record.snapshot, record.dictionary);
							imported += 1;
						};
						if (options.overwrite) {
							put();
						} else {
							const existing = store.get(record.dictionary);
							existing.onsuccess = () => {
								if (existing.result === undefined) put();
							};
						}
					}
					tx.oncomplete = () => resolve(imported);
					tx.onerror = () => resolve(imported);
					tx.onabort = () => resolve(imported);
				});
			} catch {
				return 0;
			}
		},
	};
}

export function createMemoryLearningStorage(): ImeLearningStorage {
	const data = new Map<string, unknown>();
	return {
		async load(dictionary) {
			return data.has(dictionary) ? structuredClone(data.get(dictionary)) : null;
		},
		async save(dictionary, snapshot) {
			data.set(dictionary, structuredClone(snapshot));
		},
		async clear(dictionary) {
			data.delete(dictionary);
		},
		async exportAll() {
			return [...data.entries()].map(([dictionary, snapshot]) => ({
				dictionary,
				snapshot: structuredClone(snapshot),
			}));
		},
		async importAll(records, options = {}) {
			let imported = 0;
			for (const record of records) {
				if (!options.overwrite && data.has(record.dictionary)) continue;
				data.set(record.dictionary, structuredClone(record.snapshot));
				imported += 1;
			}
			return imported;
		},
	};
}

let storageOverride: ImeLearningStorage | null = null;
let defaultStorage: ImeLearningStorage | null | undefined;

/** Test seam: replaces the browser storage for every consumer; pass null to restore it. */
export function setLearningStorageForTests(storage: ImeLearningStorage | null): void {
	storageOverride = storage;
}

/** The storage the IME uses: the test override, else IndexedDB, else null. */
export function resolveLearningStorage(): ImeLearningStorage | null {
	if (storageOverride) return storageOverride;
	if (defaultStorage === undefined) defaultStorage = createIndexedDbLearningStorage();
	return defaultStorage;
}

/** localStorage "on"/"off"; learning is on unless the person turned it off. */
export const PINYIN_LEARNING_ENABLED_KEY = "flybots.web-ime.pinyin-learning.v1";

export function readPinyinLearningEnabled(): boolean {
	try {
		return window.localStorage.getItem(PINYIN_LEARNING_ENABLED_KEY) !== "off";
	} catch {
		return true;
	}
}

export type PinyinLearningEvent = { type: "enabled"; enabled: boolean } | { type: "clear" };

const listeners = new Set<(event: PinyinLearningEvent) => void>();

export function subscribePinyinLearning(listener: (event: PinyinLearningEvent) => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function publish(event: PinyinLearningEvent): void {
	for (const listener of [...listeners]) listener(event);
}

export function writePinyinLearningEnabled(enabled: boolean): void {
	try {
		window.localStorage.setItem(PINYIN_LEARNING_ENABLED_KEY, enabled ? "on" : "off");
	} catch {
		// Best effort: the choice still applies to this page.
	}
	publish({ type: "enabled", enabled });
}

export function requestClearPinyinLearning(): void {
	publish({ type: "clear" });
}

export interface DebouncedSaver {
	/** Queue a save; a function is evaluated when the save actually runs. */
	schedule(snapshot: unknown | (() => unknown)): void;
	/** Runs a pending save now. */
	flush(): Promise<void>;
	/** Drops a pending save. */
	cancel(): void;
}

export function createDebouncedSaver(storage: ImeLearningStorage, dictionary: string, delayMs = 500): DebouncedSaver {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let pending: { snapshot: unknown | (() => unknown) } | null = null;
	const run = async () => {
		timer = null;
		const job = pending;
		pending = null;
		if (!job) return;
		try {
			await storage.save(dictionary, typeof job.snapshot === "function" ? (job.snapshot as () => unknown)() : job.snapshot);
		} catch {
			// Best effort.
		}
	};
	return {
		schedule(snapshot) {
			pending = { snapshot };
			if (timer === null) timer = setTimeout(() => void run(), delayMs);
		},
		async flush() {
			if (timer !== null) clearTimeout(timer);
			await run();
		},
		cancel() {
			if (timer !== null) clearTimeout(timer);
			timer = null;
			pending = null;
		},
	};
}

export interface PinyinLearningBinding {
	readonly store: PinyinLearningStore;
	/** Clears the store and its persisted copy. */
	clear(): Promise<void>;
	/** Flushes a pending save and stops listening. */
	dispose(): Promise<void>;
}

/** Loads (or starts empty) the learning store of one dictionary and keeps it persisted. */
export async function openPinyinLearning(dictionary: string, storage: ImeLearningStorage | null): Promise<PinyinLearningBinding> {
	let json: unknown = null;
	try {
		json = storage ? await storage.load(dictionary) : null;
	} catch {
		json = null;
	}
	const store = PinyinLearningStore.fromJSON(json, { dictionary });
	const saver = storage ? createDebouncedSaver(storage, dictionary, 500) : null;
	const unsubscribe = saver ? store.subscribe(() => saver.schedule(() => store.toJSON())) : () => {};
	return {
		store,
		async clear() {
			saver?.cancel();
			store.clear();
			saver?.cancel();
			await storage?.clear(dictionary);
		},
		async dispose() {
			unsubscribe();
			await saver?.flush();
		},
	};
}
