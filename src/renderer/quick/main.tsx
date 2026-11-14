import { createRoot } from "react-dom/client"
import { QuickApp } from "./quick-app.tsx"

document.body.classList.add("quick-body")
createRoot(document.getElementById("root")!).render(<QuickApp />)
