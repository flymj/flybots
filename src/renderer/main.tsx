import "katex/contrib/copy-tex" // copying a formula copies its LaTeX
import { createRoot } from "react-dom/client"
import { App } from "./app.tsx"

createRoot(document.getElementById("root")!).render(<App />)
