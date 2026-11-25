// The inputs of the secure-input window, drawn from the host-written fields of the one request. An ordinary field is a masked line. A
// field of kind `file` (a credential file: multi-line, up to 64 KiB) is a masked multi-line box and a "Choose file..." button: the file is
// read by the main process, so once it is loaded the page shows only its name and size and holds none of its bytes. Typing into the box
// is the other way to fill it; a field has exactly one of the two.
import { useState } from "react"
import type { ChangeFieldView, LoadedFileView } from "../../shared/model.ts"
import { FILE_VALUE_MAX_BYTES } from "../../shared/ipc.ts"
import { FILE_LIMIT_TEXT, formatBytes, typedBytes } from "../state/secure-input.ts"

export interface SecureFieldsProps {
  fields: readonly ChangeFieldView[]
  values: Readonly<Record<string, string>>
  files: Readonly<Record<string, LoadedFileView>>
  working: boolean
  onEdit(name: string, value: string): void
  onChooseFile(name: string): void
  onClearFile(name: string): void
}

function FileField({ field, value, file, working, autoFocus, onEdit, onChooseFile, onClearFile }: { field: ChangeFieldView; value: string; file: LoadedFileView | undefined; working: boolean; autoFocus: boolean; onEdit(value: string): void; onChooseFile(): void; onClearFile(): void }) {
  const [shown, setShown] = useState(false)
  const bytes = typedBytes(value)
  const over = bytes > FILE_VALUE_MAX_BYTES
  return (
    <div className="field file-field" data-field-kind="file" data-field={field.name}>
      <span>{field.label}</span>
      {file !== undefined ? (
        <div className="file-loaded" data-testid="file-loaded">
          <span className="chip">{file.name} · {formatBytes(file.bytes)} loaded</span>
          <button type="button" className="quiet" disabled={working} onClick={onClearFile}>Clear</button>
        </div>
      ) : (
        <>
          <textarea
            name={field.name} rows={6} wrap="off" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} disabled={working}
            className={shown ? "secret-file-text" : "secret-file-text masked"} value={value} {...(autoFocus ? { autoFocus: true } : {})}
            aria-label={`${field.label} (paste the file content)`} aria-invalid={over}
            onChange={(event) => onEdit(event.target.value)}
          />
          <div className="choices">
            <button type="button" disabled={working} onClick={onChooseFile}>Choose file…</button>
            <button type="button" className="quiet" disabled={working} aria-pressed={shown} onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button>
            <span className={over ? "muted warn" : "muted"} data-testid="byte-counter">{formatBytes(bytes)} / {FILE_LIMIT_TEXT}</span>
          </div>
        </>
      )}
    </div>
  )
}

export function SecureFields({ fields, values, files, working, onEdit, onChooseFile, onClearFile }: SecureFieldsProps) {
  return (
    <>
      {fields.map((field, index) => field.kind === "file" ? (
        <FileField key={field.name} field={field} value={values[field.name] ?? ""} file={files[field.name]} working={working} autoFocus={index === 0}
          onEdit={(value) => onEdit(field.name, value)} onChooseFile={() => onChooseFile(field.name)} onClearFile={() => onClearFile(field.name)} />
      ) : (
        <label key={field.name} className="field">
          <span>{field.label}</span>
          <input
            type="password" name={field.name} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} disabled={working}
            value={values[field.name] ?? ""} {...(index === 0 ? { autoFocus: true } : {})}
            onChange={(event) => onEdit(field.name, event.target.value)}
          />
        </label>
      ))}
    </>
  )
}
