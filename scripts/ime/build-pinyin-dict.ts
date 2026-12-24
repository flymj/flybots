// @ts-nocheck
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { encodePinyinDictionary, parseRimeDictionary } from "../../vendor/ime-core/src/index";
import type { PinyinDictEntryInput } from "../../vendor/ime-core/src/index";

const repository = resolve(import.meta.dir, "../..");
const MANIFEST_SCHEMA = "aerie.pinyin-dict-manifest.v1";
const SOURCE_SCHEMA = "aerie.pinyin-dict-source.v2";
const GENERATOR_PATH = "scripts/ime/build-pinyin-dict.ts";

interface ManifestInput {
	path: string;
	sha256: string;
	default_weight: number;
}
interface Manifest {
	schema_version: string;
	dictionary: Record<string, unknown> & { id: string; title: string };
	upstream: Record<string, unknown>;
	inputs: ManifestInput[];
}

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: {
		manifest: { type: "string" },
		"source-root": { type: "string" },
		"expect-sha256": { type: "string" },
		help: { type: "boolean" },
	},
	strict: true,
});
if (values.help || !values.manifest || !values["source-root"]) {
	console.log("Usage: bun scripts/ime/build-pinyin-dict.ts --manifest DIR/dict.manifest.json --source-root UPSTREAM_CHECKOUT [--expect-sha256 HEX]");
	process.exit(values.help ? 0 : 2);
}

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const manifestPath = resolve(values.manifest);
const outputDir = dirname(manifestPath);
const sourceRoot = realpathSync(resolve(values["source-root"]));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
if (manifest.schema_version !== MANIFEST_SCHEMA) throw new Error(`Unsupported manifest schema ${String(manifest.schema_version)}`);
if (!Array.isArray(manifest.inputs) || manifest.inputs.length === 0) throw new Error("Manifest has no inputs");

const entries: PinyinDictEntryInput[] = [];
const inputRecords = [];
for (const input of manifest.inputs) {
	if (!/^[0-9a-f]{64}$/.test(input.sha256)) throw new Error(`Manifest input ${input.path} has an invalid sha256`);
	if (!Number.isInteger(input.default_weight) || input.default_weight < 0) throw new Error(`Manifest input ${input.path} has an invalid default_weight`);
	const candidate = resolve(sourceRoot, input.path);
	const lexical = relative(sourceRoot, candidate);
	if (lexical === "" || lexical === ".." || lexical.startsWith(`..${sep}`) || resolve(lexical) === lexical) {
		throw new Error(`Manifest input ${input.path} escapes the source root`);
	}
	const actualPath = realpathSync(candidate);
	const actualRelation = relative(sourceRoot, actualPath);
	if (actualRelation === ".." || actualRelation.startsWith(`..${sep}`)) throw new Error(`Manifest input ${input.path} resolves outside the source root`);
	const bytes = readFileSync(actualPath);
	const actual = sha256(bytes);
	if (actual !== input.sha256) throw new Error(`Input ${input.path} sha256 mismatch: expected ${input.sha256}, got ${actual}`);
	const parsed = parseRimeDictionary(new TextDecoder("utf-8", { fatal: true }).decode(bytes), { defaultWeight: input.default_weight });
	for (const entry of parsed.entries) entries.push(entry);
	inputRecords.push({
		path: input.path,
		sha256: input.sha256,
		default_weight: input.default_weight,
		name: parsed.name ?? null,
		version: parsed.version ?? null,
		entries: parsed.entries.length,
		skipped: parsed.skipped,
	});
}

const output = encodePinyinDictionary(entries, { title: manifest.dictionary.title });
const digest = sha256(output);
if (values["expect-sha256"] && values["expect-sha256"] !== digest) {
	throw new Error(`Output sha256 mismatch: expected ${values["expect-sha256"]}, got ${digest}`);
}
const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
const entryCount = view.getUint32(8, true);
const syllableCount = view.getUint32(12, true);
const manifestRelative = relative(repository, manifestPath).split(sep).join("/");
const source = {
	schema_version: SOURCE_SCHEMA,
	dictionary: manifest.dictionary,
	upstream: manifest.upstream,
	inputs: inputRecords,
	generator: {
		path: GENERATOR_PATH,
		command: `bun ${GENERATOR_PATH} --manifest ${manifestRelative} --source-root <checkout of upstream at revision> --expect-sha256 ${digest}`,
	},
	output: { path: "pinyin.dict", format: "aerie.pinyin-dict.v2", sha256: digest, bytes: output.byteLength, entries: entryCount, syllables: syllableCount },
};
mkdirSync(outputDir, { recursive: true });
writeFileSync(resolve(outputDir, "pinyin.dict"), output);
writeFileSync(resolve(outputDir, "SOURCE.dict.json"), `${JSON.stringify(source, null, 2)}\n`);
console.log(digest);
console.log(`${manifest.dictionary.id}: ${entries.length} parsed -> ${entryCount} entries, ${syllableCount} syllables, ${output.byteLength} bytes`);
