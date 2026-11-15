import { createRoot } from "react-dom/client"
import { SecureApp } from "./secure-app.tsx"

document.body.classList.add("secure-body")
createRoot(document.getElementById("root")!).render(<SecureApp />)
